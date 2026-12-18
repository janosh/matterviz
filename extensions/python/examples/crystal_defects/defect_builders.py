"""Builders of defective crystals for ``defects.py``: point defects, defect
complexes, stacking faults, grain boundaries and dislocation quadrupoles.

Every builder returns records with the defect's ``kind``, a ``label`` and its
``structure`` (ASE ``Atoms``), whose ``defect_dist`` array is each atom's distance in
Å from the nearest defect: a point, a boundary plane or a dislocation line. Point
defects and complexes also have the positions of their ``centers`` in Å and the
indices of their ``own_atoms``, those they add or change.
"""

from __future__ import annotations

import itertools
import math
from collections import Counter
from typing import TYPE_CHECKING

import numpy as np
from ase import Atoms
from ase.data import covalent_radii
from ase.geometry import get_distances
from curation import (
    ELEMENT_GROUPS,
    cell_heights,
    geometry_checks,
    primitive_cell,
    primitive_lattice,
    recut,
    symmetry,
)
from matscipy import dislocation
from matscipy.neighbours import neighbour_list
from scipy.spatial import Voronoi
from scipy.spatial.distance import cdist
from scipy.spatial.transform import Rotation

from matterviz.formula import reduced_composition
from matterviz.utils import element_data


if TYPE_CHECKING:
    from collections.abc import Sequence


# === Cells ===

# Å between opposite faces of a point defect's cell, which its periodic images are at
# least as far apart as
MIN_HEIGHT = 10
# Å between opposite sides of the cell in a boundary plane or along a dislocation line:
# the cutoff of the environment descriptors
MIN_WIDTH = 5.5


def supercell(atoms: Atoms, *, max_atoms: int) -> Atoms:
    """Smallest diagonal supercell of the primitive or conventional cell whose
    opposite faces are at least ``MIN_HEIGHT`` apart. If none fits into
    ``max_atoms``, the one with the largest face separation that does.
    """
    options = []
    for cell in (primitive_cell(atoms), atoms):
        heights = cell_heights(cell.cell.array)
        for repeats in itertools.product(range(1, 9), repeat=3):
            n_atoms = len(cell) * math.prod(repeats)
            if n_atoms <= max_atoms:
                height = (heights * repeats).min().round(6)  # so equal ones tie
                options.append((n_atoms, height, cell, repeats))
    if thick := [option for option in options if option[1] >= MIN_HEIGHT]:
        *_, cell, repeats = min(thick, key=lambda option: option[0])
    else:
        *_, cell, repeats = max(options, key=lambda option: (option[1], -option[0]))
    return cell * repeats


def widened(atoms: Atoms, axes: Sequence[int], *, max_atoms: int) -> Atoms:
    """Repeat a cell along each of ``axes``, the lattice vectors of its boundary plane
    or dislocation line, that spans less than ``MIN_WIDTH`` of it, as often as
    ``max_atoms`` allows.
    """
    widths = cell_heights(atoms.cell.array[list(axes)])
    for axis, width in zip(axes, widths, strict=True):
        n_needed = math.ceil(MIN_WIDTH / width)
        repeats = [1, 1, 1]
        repeats[axis] = max(1, min(n_needed, max_atoms // len(atoms)))
        atoms = atoms * repeats
    return atoms


def plane_distances(atoms: Atoms, plane_heights: Sequence[float]) -> np.ndarray:
    """Distance in Å of each atom from the nearest of the planes that lie parallel
    to the a and b lattice vectors at fractional c coordinates ``plane_heights``.
    """
    offsets = atoms.get_scaled_positions()[:, 2, None] - plane_heights
    offsets -= np.rint(offsets)  # nearest periodic image of each plane
    return abs(offsets).min(axis=1) * cell_heights(atoms.cell.array)[2]


def off_stoichiometry(atoms: Atoms, formula_unit: dict[str, float]) -> int:
    """Fewest atoms to add or remove to turn a structure into whole formula units."""
    counts = Counter(atoms.symbols)
    return min(
        sum(
            abs(counts[element] - n_units * round(formula_unit.get(element, 0)))
            for element in {*counts, *formula_unit}
        )
        for n_units in range(len(atoms) + 1)
    )


# === Point defects and complexes ===

# light elements that occupy interstitial sites: hydrides, battery intercalation,
# carburizing, nitriding and internal oxidation
GUESTS = ("H", "Li", "C", "N", "O")
DUMBBELL_AXES = ((0, 0, 1), (1, 1, 0), (1, 1, 1))  # conventional lattice directions


def dopants(symbol: str) -> list[str]:
    """Substituents one step from an element in the periodic table: the same group
    one period up or down and the same period one group left or right. No hydrogen,
    noble gases, f-block elements or elements past bismuth.
    """
    period_steps = abs(element_data.period - element_data.period[symbol])
    group_steps = abs(ELEMENT_GROUPS - ELEMENT_GROUPS[symbol])
    is_candidate = element_data.number.between(3, 83) & ~element_data.category.isin(
        ["noble gas", "lanthanide"]
    )
    return element_data.index[is_candidate & (period_steps + group_steps == 1)].tolist()


def void_sites(atoms: Atoms) -> list[np.ndarray]:
    """The two largest symmetry-distinct voids of a crystal, each as the Cartesian
    positions of one site, which comes first, and of all its symmetry images within
    two cells of the crystal's cell.

    Candidates are the vertices of the atoms' Voronoi cells (equidistant from four
    atoms: tetrahedral and octahedral sites) and the centroids of the cells' faces
    (bond centers, hexagonal sites). They are taken largest first (equally large
    ones by their coordinates), skipping those that a symmetry operation of the
    crystal maps to within 0.5 Å of one already taken.
    """
    cell = atoms.cell.array
    nearby = np.array(list(itertools.product((-1, 0, 1), repeat=3)))
    positions = (atoms.get_scaled_positions() + nearby[:, None]).reshape(-1, 3) @ cell
    voronoi = Voronoi(positions)
    centroids = [
        voronoi.vertices[ridge].mean(axis=0)
        for ridge in voronoi.ridge_vertices
        if -1 not in ridge
    ]
    sites = np.vstack([voronoi.vertices, centroids])
    frac = sites @ np.linalg.inv(cell)
    in_cell = ((frac > -1e-6) & (frac < 1 - 1e-6)).all(axis=1)
    sites, frac = sites[in_cell], frac[in_cell]
    radii = cdist(sites, positions).min(axis=1)
    operations = symmetry(atoms).operations
    nearby = np.array(list(itertools.product(range(-2, 3), repeat=3)))
    voids: list[np.ndarray] = []
    for idx in np.lexsort((*frac.round(4).T, -radii.round(6))):
        orbit = np.array(operations.rotations) @ frac[idx] + operations.translations
        images = (orbit[:, None] + nearby).reshape(-1, 3) @ cell
        if all(cdist(images, taken[:1]).min() > 0.5 for taken in voids):
            voids.append(np.vstack([sites[idx], images]))
        if len(voids) == 2:
            break
    return voids


def compact_cluster(
    atoms: Atoms, center: int, composition: dict[str, float]
) -> list[int]:
    """A cluster of sites around a site that holds as many atoms of each element as
    ``composition`` says, as close together as possible: each next site is the one of
    its element with the smallest summed distance to those before it.
    """
    symbols = np.array(atoms.get_chemical_symbols())
    dists = atoms.get_all_distances(mic=True)
    np.fill_diagonal(dists, np.inf)
    cluster = [center]
    for symbol, count in composition.items():
        for _ in range(round(count) - int(symbol == symbols[center])):
            totals = np.where(symbols == symbol, dists[cluster].sum(axis=0), np.inf)
            cluster.append(int(totals.round(6).argmin()))
    return cluster


# atoms each kind of point defect adds to the supercell (Schottky defects remove a
# formula unit)
ATOMS_ADDED = {
    "vacancy": -1,
    "substitution": 0,
    "antisite": 0,
    "interstitial": 1,
    "self-interstitial": 1,
    "split interstitial": 1,
    "divacancy": -2,
    "dopant-vacancy": -1,
    "Frenkel pair": 0,
    "vacancy cluster": -4,
}


def point_defects(atoms: Atoms, *, max_atoms: int) -> list[dict]:
    """Point defects and small complexes of a crystal (conventional cell), each in
    the supercell of ``supercell``.

    For each symmetry-distinct site: a vacancy, substitutions by ``dopants``,
    antisites (compounds, where the two elements' electronegativities differ by less
    than 1), a divacancy and dopant-vacancy pairs with the nearest neighbor and a
    Frenkel pair with the nearest largest void (any of its symmetry images) past
    the first neighbors. Elemental crystals add a tetravacancy and split
    interstitials (dumbbells) along ``DUMBBELL_AXES``; compounds add a Schottky
    defect, one formula unit of vacancies. Each of the crystal's own elements and of
    ``GUESTS`` is placed in the two ``void_sites``.
    """
    host = supercell(atoms, max_atoms=max_atoms - 1)  # room for an interstitial
    symbols = host.get_chemical_symbols()
    elements = sorted(set(symbols))
    dists = host.get_all_distances(mic=True)
    np.fill_diagonal(dists, np.inf)
    voids = void_sites(atoms)
    records = []

    def add(
        kind: str,
        label: str,
        *,
        remove: Sequence[int] = (),
        replace: dict[int, str] | None = None,
        insert: Atoms | None = None,
    ) -> None:
        replace, insert = replace or {}, insert or Atoms()
        centers = np.vstack([host.positions[[*remove, *replace]], insert.positions])
        defective = host + insert
        for idx, symbol in replace.items():
            defective.symbols[idx] = symbol
        del defective[list(remove)]
        defective.wrap()
        _, from_centers = get_distances(
            defective.positions, centers, cell=host.cell, pbc=True
        )
        defective.set_array("defect_dist", from_centers.min(axis=1))
        records.append(
            {
                "kind": kind,
                "label": label,
                "structure": defective,
                "centers": centers,
                # inserted atoms come after the remaining ones of the host
                "own_atoms": np.flatnonzero(
                    [idx in replace for idx in range(len(host)) if idx not in remove]
                    + [True] * len(insert)
                ),
            }
        )

    # one site per orbit of the crystal: a supercell with unequal repeats has fewer
    # symmetry operations, which would split the orbits
    orbit_positions = atoms.positions[np.unique(symmetry(atoms).orbits)]
    _, from_orbits = get_distances(
        orbit_positions, host.positions, cell=host.cell, pbc=True
    )
    sites = from_orbits.argmin(axis=1).tolist()
    for idx in sites:
        symbol, bond = symbols[idx], dists[idx].min()
        neighbor = int(dists[idx].round(6).argmin())
        add("vacancy", f"v_{symbol}", remove=[idx])
        add("divacancy", f"v_{symbol}+v_{symbols[neighbor]}", remove=[idx, neighbor])
        for dopant in dopants(symbol):
            kind = "antisite" if dopant in elements else "substitution"
            add(kind, f"{dopant}_{symbol}", replace={idx: dopant})
            label = f"{dopant}_{symbol}+v_{symbols[neighbor]}"
            add("dopant-vacancy", label, replace={idx: dopant}, remove=[neighbor])
        for other in elements:
            gap = np.ptp(element_data.electronegativity[[symbol, other]])
            if other not in (symbol, *dopants(symbol)) and gap < 1:
                add("antisite", f"{other}_{symbol}", replace={idx: other})
        # nearest largest void past the first shell, so the pair does not recombine
        _, (from_site,) = get_distances(
            host.positions[[idx]], voids[0], cell=host.cell, pbc=True
        )
        from_site[from_site < 1.5 * bond] = np.inf
        moved = Atoms(symbol, positions=voids[0][[from_site.round(6).argmin()]])
        add("Frenkel pair", f"v_{symbol}+{symbol}_i", remove=[idx], insert=moved)
        if len(elements) > 1:
            continue
        cluster = compact_cluster(host, idx, {symbol: 4})
        add("vacancy cluster", f"v4_{symbol}", remove=cluster)
        for axis in DUMBBELL_AXES:
            direction = axis @ atoms.cell.array
            half = 0.425 * bond * direction / np.linalg.norm(direction)
            pair = Atoms([symbol] * 2, positions=host.positions[idx] + [half, -half])
            label = f"{symbol}_db{''.join(map(str, axis))}"
            add("split interstitial", label, remove=[idx], insert=pair)

    if len(elements) > 1:
        cluster = compact_cluster(host, sites[0], reduced_composition(Counter(symbols)))
        add("Schottky defect", "schottky", remove=cluster)

    for rank, void in enumerate(voids, start=1):
        for guest in dict.fromkeys([*elements, *GUESTS]):
            kind = "self-interstitial" if guest in elements else "interstitial"
            add(kind, f"{guest}_i{rank}", insert=Atoms(guest, positions=void[:1]))
    return records


def distorted(
    atoms: Atoms, centers: np.ndarray, own_atoms: np.ndarray, factor: float
) -> Atoms:
    """Copy of a structure with the host atoms within 1.2 times the nearest distance of
    each defect center (positions in Å), the first shell (in bcc also the second, 15 %
    farther), moved radially to ``factor`` times its distance from the center,
    the nearest one if there are several: 0.9 pulls the neighbors in by 10 %, 1.1
    pushes them out. The defect's ``own_atoms`` stay in place.
    """
    vectors, dists = get_distances(centers, atoms.positions, cell=atoms.cell, pbc=True)
    dists[:, own_atoms] = np.inf
    in_shell = dists <= 1.2 * dists.min(axis=1, keepdims=True)
    nearest = dists.round(6).argmin(axis=0), np.arange(len(atoms))
    moved = atoms.copy()
    moved.positions += (factor - 1) * vectors[nearest] * in_shell[nearest][:, None]
    return moved


# === Planar defects ===

# in-plane shifts of the upper half crystal, in fractions of the smallest surface cell:
# the hollow sites of a hexagonal plane (its cell has a 60 degree angle) and the bridge
# sites
FAULT_SHIFTS = ((1 / 3, 1 / 3), (2 / 3, 2 / 3), (1 / 2, 0), (0, 1 / 2), (1 / 2, 1 / 2))
# label: (boundary plane, rotation of the upper grain about the plane's normal in
# radians). Half a turn makes the symmetric tilt boundary on the plane. Sigma: every
# how many lattice sites of a cubic crystal are shared with its rotated copy
GRAIN_BOUNDARIES = {
    "sigma3 (111) twin": ((1, 1, 1), math.pi),  # coherent: the fcc annealing twin
    "sigma3 (112) twin": ((1, 1, 2), math.pi),  # incoherent: the bcc deformation twin
    "sigma5 (001) twist": ((0, 0, 1), 2 * math.atan(1 / 3)),  # 36.9 degrees
    "sigma5 (120) tilt": ((1, 2, 0), math.pi),
    "sigma5 (310) tilt": ((3, 1, 0), math.pi),
    "sigma7 (111) twist": ((1, 1, 1), 2 * math.atan(math.sqrt(3) / 5)),  # 38.2 degrees
    "sigma9 (221) tilt": ((2, 2, 1), math.pi),
    "sigma11 (113) tilt": ((1, 1, 3), math.pi),
}


def coincidence_cell(
    atoms: Atoms, plane: Sequence[int], angle: float = 0, *, n_steps: int = 1
) -> tuple[np.ndarray, np.ndarray]:
    """Cell (rows) of the coincidence site lattice: the lattice translations a crystal
    shares with its copy turned about the normal of its (hkl) ``plane`` by ``angle``
    (radians), all of them at 0. a and b are the two shortest in the plane, at 90° or
    less (60° in a hexagonal plane); c is ``n_steps`` times the one that rises least
    out of it, less the in-plane vectors that bring it closest to the normal.

    Returns:
        The cell and the rotation matrix (of column vectors).
    """
    normal = np.linalg.inv(atoms.cell.array) @ plane  # reciprocal lattice vector
    normal /= np.linalg.norm(normal)
    rotation = Rotation.from_rotvec(angle * normal).as_matrix()
    # lattice vectors of the crystal that its rotated copy has too, shortest first
    lattice = primitive_lattice(atoms) @ atoms.cell.array
    vectors = np.array(list(itertools.product(range(-8, 9), repeat=3))) @ lattice
    rotated_back = vectors @ rotation @ np.linalg.inv(lattice)  # in lattice units
    vectors = vectors[abs(rotated_back - np.rint(rotated_back)).max(axis=1) < 1e-6]
    lengths = np.linalg.norm(vectors, axis=1).round(6)  # ties broken by search order
    vectors = vectors[np.argsort(lengths, kind="stable")]
    heights = vectors @ normal
    flat = vectors[abs(heights) < 1e-6][1:]  # without the zero vector
    areas = np.linalg.norm(np.cross(flat[0], flat), axis=1)
    in_plane = np.array([flat[0], flat[areas > 1e-6][0]])
    if in_plane[0] @ in_plane[1] < 0:
        in_plane[1] *= -1
    if np.cross(*in_plane) @ normal < 0:
        in_plane = in_plane[::-1]
    lowest = heights[heights > 1e-6].min()
    rise = n_steps * vectors[np.isclose(heights, lowest, atol=1e-6)][0]
    rise -= np.rint(rise @ np.linalg.pinv(in_plane)) @ in_plane
    return np.vstack([in_plane, rise]), rotation


def stacking_faults(
    atoms: Atoms, miller: tuple[int, ...], *, max_atoms: int
) -> list[dict]:
    """Generalized stacking faults on a lattice plane: the crystal above the plane
    is shifted rigidly along it by each of ``FAULT_SHIFTS``, one fault per periodic
    cell of at least 12 Å thickness and no free surface.

    The crystal is cut between atomic layers, at the widest and at the second
    widest distinct layer spacing (in diamond: the shuffle and the glide set).
    Adding the shift to the c lattice vector displaces each periodic image of the
    cell against the one below it. Shifts by a lattice translation give back the
    perfect crystal.
    """
    in_plane = coincidence_cell(atoms, miller)[0]
    n_repeats = math.ceil(12 / cell_heights(in_plane)[2])
    # stacked in one cell, whose c then stays closest to the normal: a repeated tilted
    # step would tilt c ever more and shrink the face separations widening goes by
    stacked = recut(atoms, coincidence_cell(atoms, miller, n_steps=n_repeats)[0])
    stack = widened(stacked, axes=(0, 1), max_atoms=max_atoms)
    layer_heights = np.sort(stack.get_scaled_positions()[:, 2])
    gaps = np.diff(layer_heights, append=layer_heights[0] + 1)
    gap_sizes = np.sort(gaps)[::-1]  # widest first, then one of each set of equal ones
    gap_sizes = gap_sizes[np.diff(gap_sizes, prepend=np.inf) < -1e-3]
    gap_sizes = gap_sizes[gap_sizes * cell_heights(stack.cell.array)[2] > 0.3]
    records = []
    for rank, gap_size in enumerate(gap_sizes[:2], start=1):
        below = np.flatnonzero(np.isclose(gaps, gap_size, atol=1e-3))[0]
        lowered = stack.copy()  # the cut at the bottom of the cell
        lowered.positions -= (layer_heights[below] + gaps[below] / 2) * stack.cell[2]
        lowered.wrap()
        for shift in FAULT_SHIFTS:
            fault = lowered.copy()
            fault.cell[2] += shift @ in_plane[:2]
            fault.set_array("defect_dist", plane_distances(fault, [0]))
            label = f"sf({''.join(map(str, miller))}) cut {rank} "
            label += f"shift {shift[0]:.2f},{shift[1]:.2f}"
            records.append(
                {"kind": "stacking fault", "label": label, "structure": fault}
            )
    return records


def bicrystal(
    atoms: Atoms, plane: Sequence[int], angle: float, *, n_periods: int = 1
) -> Atoms:
    """Two grains of a crystal that meet on one of its lattice planes, the upper
    grain rotated about the plane's normal by ``angle`` (radians): a twist boundary,
    or at half a turn the symmetric tilt boundary of that plane. The per-atom array
    ``grain`` is 0 in the lower and 1 in the upper grain.

    The cell is the ``coincidence_cell`` with ``n_periods`` of its smallest rise per
    grain. Each grain fills half of it along c, so the cell is periodic with a
    boundary through the origin and another halfway up, both through sites the two
    lattices share. Atoms on a boundary plane belong to the grain above it.
    """
    cell, rotation = coincidence_cell(atoms, plane, angle, n_steps=2 * n_periods)
    rotated = atoms.copy()
    rotated.set_cell(atoms.cell.array @ rotation.T, scale_atoms=True)
    lower, upper = (recut(grain, cell) for grain in (atoms, rotated))
    halfway = 0.5 - 1e-6
    lower = lower[lower.get_scaled_positions(wrap=False)[:, 2] < halfway]
    upper = upper[upper.get_scaled_positions(wrap=False)[:, 2] >= halfway]
    both = lower + upper
    both.set_array("grain", np.repeat([0, 1], [len(lower), len(upper)]))
    return both


def uncrowded(atoms: Atoms, min_ratio: float) -> Atoms:
    """Copy of a ``bicrystal`` without the atoms that are closer to an atom of the
    other grain than ``min_ratio`` times the sum of the pair's covalent radii. Of the
    atoms in such pairs, the one in the most pairs goes first (ties: the upper
    grain's), until no pair is left, which removes about as few atoms as possible.
    """
    grain, radii = atoms.arrays["grain"], covalent_radii[atoms.numbers]
    lower, upper, dists = neighbour_list("ijd", atoms, 2 * min_ratio * radii.max())
    crowded = (grain[lower] < grain[upper]) & (
        dists < min_ratio * (radii[lower] + radii[upper])
    )
    pairs = set(zip(lower[crowded].tolist(), upper[crowded].tolist(), strict=True))
    removed = []
    while pairs:
        n_pairs = Counter(itertools.chain.from_iterable(pairs))
        worst = max(n_pairs, key=lambda idx: (n_pairs[idx], grain[idx], -idx))
        removed.append(worst)
        pairs = {pair for pair in pairs if worst not in pair}
    kept = atoms.copy()
    del kept[removed]
    return kept


def grain_boundaries(atoms: Atoms, *, max_atoms: int) -> list[dict]:
    """The ``GRAIN_BOUNDARIES`` of a cubic crystal (conventional cell): two boundaries
    per periodic cell and no free surface. Each is repeated in the plane to
    ``MIN_WIDTH`` and built as thick as ``max_atoms`` allows, and left out if not even
    its thinnest cell fits. Atoms of different grains closer than 0.7 of the crystal's
    own closest pair, both measured in units of the pair's covalent radii sum, are
    removed (see ``uncrowded``), which can leave a compound off-stoichiometric.
    """
    min_ratio = 0.7 * geometry_checks(atoms)["min_dist_ratio"]
    records = []
    for label, (plane, angle) in GRAIN_BOUNDARIES.items():
        thinnest = bicrystal(atoms, plane, angle)
        widths = cell_heights(thinnest.cell.array[:2])
        repeats = np.ceil(MIN_WIDTH / widths - 1e-9).astype(int).tolist()
        n_periods = max_atoms // (len(thinnest) * math.prod(repeats))
        if n_periods == 0:
            continue
        boundary = bicrystal(atoms, plane, angle, n_periods=n_periods)
        boundary = uncrowded(boundary, min_ratio)
        del boundary.arrays["grain"]
        # the two boundary planes are at fractional c of 0 and 0.5
        boundary.set_array("defect_dist", plane_distances(boundary, [0, 0.5]))
        boundary *= (*repeats, 1)
        records.append(
            {"kind": "grain boundary", "label": label, "structure": boundary}
        )
    return records


# === Dislocations ===

# experimental room-temperature cubic elastic constants C11, C12, C44 in GPa. They
# set the anisotropic displacement field around each core, not the core itself.
ELASTIC_CONSTANTS = {
    "Al": (108, 61, 28.5),
    "Cu": (168.4, 121.4, 75.4),
    "Ag": (124.0, 93.7, 46.1),
    "Au": (192.3, 163.1, 42.0),
    "Ni": (248.1, 154.9, 124.2),
    "Pt": (346.7, 250.7, 76.5),
    "Li": (13.5, 11.4, 8.8),
    "Fe": (230, 135, 117),
    "Mo": (463.7, 157.8, 109.2),
    "W": (522.4, 204.4, 160.6),
    "Si": (165.7, 63.9, 79.6),
    "Ge": (128.5, 48.3, 66.8),
    "diamond": (1079, 124, 578),
    "GaAs": (118.8, 53.8, 59.4),
    "InP": (101.1, 56.1, 45.6),
    "SiC": (390, 142, 256),
    "CdTe": (53.5, 36.8, 19.9),
}
# matscipy dislocation classes per space group, with the distance between the
# partials of a dissociated dislocation in glide steps (0: not dissociated)
TETRAHEDRAL_DISLOCATIONS = (
    (dislocation.DiamondGlide60Degree, 0),
    (dislocation.DiamondGlideScrew, 0),
    (dislocation.DiamondGlide30degreePartial, 0),
    (dislocation.DiamondGlide90degreePartial, 0),
)
DISLOCATIONS = {
    "Fm-3m": (
        (dislocation.FCCScrew110Dislocation, 0),
        (dislocation.FCCScrew110Dislocation, 2),
        (dislocation.FCCEdge110Dislocation, 0),
        (dislocation.FCCEdge110Dislocation, 2),
    ),
    "Im-3m": (
        (dislocation.BCCScrew111Dislocation, 0),
        (dislocation.BCCEdge111Dislocation, 0),
        (dislocation.BCCEdge100Dislocation, 0),
        (dislocation.BCCMixed111Dislocation, 0),
    ),
    "Fd-3m": TETRAHEDRAL_DISLOCATIONS,
    "F-43m": TETRAHEDRAL_DISLOCATIONS,
}


def dislocation_quadrupoles(
    atoms: Atoms,
    elastic_constants: tuple[float, float, float],
    kinds: Sequence[tuple[type, int]],
    *,
    max_atoms: int,
) -> list[dict]:
    """Dislocation quadrupoles of a cubic crystal (conventional cell): two straight
    dislocations of opposite Burgers vector per cell, four glide steps apart, which
    makes the cell fully periodic with no free surface. Atoms are displaced by
    anisotropic linear elasticity. ``kinds`` is one of the entries of
    ``DISLOCATIONS``.
    """
    records = []
    for kind, partial_distance in kinds:
        builder = dislocation.Quadrupole(kind, atoms, *elastic_constants)
        _, built = builder.build_quadrupole(
            partial_distance=partial_distance,
            method="adsl",  # matscipy's own elasticity solver
            verbose=False,
        )
        # without the metadata matscipy adds
        quadrupole = Atoms(
            built.numbers, positions=built.positions, cell=built.cell, pbc=True
        )
        # the lines run along z, so distances to them are measured in the xy plane
        _, from_cores = get_distances(
            built.positions * [1, 1, 0],
            built.info["core_positions"] * np.array([1, 1, 0]),
            cell=built.cell,
            pbc=True,
        )
        quadrupole.set_array("defect_dist", from_cores.min(axis=1))
        label = kind.__name__
        if partial_distance:
            label += f" partials {partial_distance} apart"
        structure = widened(quadrupole, axes=(2,), max_atoms=max_atoms)
        records.append({"kind": "dislocation", "label": label, "structure": structure})
    return records
