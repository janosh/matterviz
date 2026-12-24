"""Builders of defective crystals for ``defects.py``: point defects, defect
complexes, stacking faults, grain boundaries and dislocation quadrupoles.

Every builder returns records with the defect's ``kind``, a ``label`` and its
``structure`` (ASE ``Atoms``), whose ``defect_dist`` array is each atom's distance as
built in Å from the nearest defect: a point, a boundary plane or a dislocation line.
Point defects and complexes also have the positions of their ``centers`` in Å, the
indices of their ``own_atoms``, those they add or change, the ``charges`` they can take
(see ``charge_states``) and ``n_sites``, the size of the perfect supercell they are in.
"""

from __future__ import annotations

import itertools
import math
from collections import Counter
from typing import TYPE_CHECKING, Any

import numpy as np
from ase import Atoms
from ase.data import covalent_radii
from ase.geometry import get_distances
from curation import (
    ELEMENT_GROUPS,
    cell_heights,
    environment_descriptors,
    geometry_checks,
    nearest_distance,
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
# Å between two planar defects: a stacking fault and its image, two grain boundaries
MIN_THICKNESS = 12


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


def smaller_supercells(atoms: Atoms, *, max_atoms: int) -> list[Atoms]:
    """The distinct ones of the thickest supercells with at most a half, a quarter and
    an eighth of the atoms ``supercell`` takes, largest first. Those with less than 15
    atoms or 5 Å between opposite faces are left out: little but defect is left of them.
    """
    n_atoms = len(supercell(atoms, max_atoms=max_atoms))
    budgets = [n_atoms // share for share in (2, 4, 8)]
    n_primitive = len(primitive_cell(atoms))
    cells = [supercell(atoms, max_atoms=n) for n in budgets if n >= n_primitive]
    return [
        cell
        for cell in {len(cell): cell for cell in cells}.values()
        if len(cell) >= 15 and cell_heights(cell.cell.array).min() >= 5
    ]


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


DUMBBELL_AXES = ((0, 0, 1), (1, 1, 0), (1, 1, 1))  # conventional lattice directions


def dopants(symbol: str) -> list[str]:
    """The up to eight elements around an element in the periodic table: at most one
    period and one group away. No hydrogen, noble gases, f-block elements or elements
    past bismuth.
    """
    period_steps = abs(element_data.period - element_data.period[symbol])
    group_steps = abs(ELEMENT_GROUPS - ELEMENT_GROUPS[symbol])
    is_candidate = element_data.number.between(3, 83) & ~element_data.category.isin(
        ["noble gas", "lanthanide"]
    )
    is_neighbor = np.maximum(period_steps, group_steps) == 1
    return element_data.index[is_candidate & is_neighbor].tolist()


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


def distinct_sites(atoms: Atoms, host: Atoms) -> dict[int, str]:
    """The index in a supercell ``host`` of one site per orbit of the crystal ``atoms``
    (with unequal repeats the supercell's own symmetry would split orbits). Each comes
    with its name: the element, numbered like O1 and O2 where it has several orbits.
    """
    orbit_positions = atoms.positions[np.unique(symmetry(atoms).orbits)]
    _, dists = get_distances(orbit_positions, host.positions, cell=host.cell, pbc=True)
    sites = dists.argmin(axis=1).tolist()
    symbols = [host.symbols[idx] for idx in sites]
    return {
        idx: f"{symbol}{symbols[: rank + 1].count(symbol)}"
        if symbols.count(symbol) > 1
        else symbol
        for rank, (idx, symbol) in enumerate(zip(sites, symbols, strict=True))
    }


def widest_hop(atoms: Atoms, vacancy: int) -> tuple[int, np.ndarray]:
    """The atom with the most room to hop into a vacated site and the position in Å
    halfway there: of the site's neighbors of its own element within 1.5 times the
    nearest one's distance, the one whose midpoint is farthest from all other atoms.
    """
    alike = np.flatnonzero(atoms.numbers == atoms.numbers[vacancy])
    alike = alike[alike != vacancy]
    steps = atoms.get_distances(vacancy, alike, mic=True, vector=True)
    lengths = np.linalg.norm(steps, axis=1)
    near = lengths < 1.5 * lengths.min()
    midpoints = atoms.positions[vacancy] + steps[near] / 2
    _, clearances = get_distances(midpoints, atoms.positions, cell=atoms.cell, pbc=True)
    clearances[:, vacancy] = clearances[range(near.sum()), alike[near]] = np.inf
    widest = clearances.min(axis=1).round(6).argmax()
    return int(alike[near][widest]), midpoints[widest]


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


# the family of each kind of defect
FAMILIES = {
    "vacancy": "point",
    "split vacancy": "point",
    "substitution": "point",
    "antisite": "point",
    "interstitial": "point",
    "self-interstitial": "point",
    "split interstitial": "point",
    "divacancy": "complex",
    "dopant-vacancy": "complex",
    "Frenkel pair": "complex",
    "Schottky defect": "complex",
    "vacancy cluster": "complex",
    "stacking fault": "planar",
    "grain boundary": "planar",
    "dislocation": "line",
    "polaron": "polaron",
    "perfect crystal": "perfect",
}


# eV: only crystals with a larger band gap get charged defects. A functional can close a
# smaller one, which leaves no gap for a carrier to be trapped in
MIN_CHARGE_GAP = 1
# e: largest total charge. The periodic images of a charge interact with its square
MAX_CHARGE = 3
# charged states trap at most as many carriers as fit into one level
MAX_TRAPPED = 2
# largest electronegativity difference in a covalent compound: Si3N4 (1.14) is the most
# ionic of them, GaN (1.23) the least ionic of the others
MAX_COVALENT_SPREAD = 1.2

# ionic charge of each element in the compounds above ``MIN_CHARGE_GAP`` that hold it
FORMAL_CHARGES = {
    **dict.fromkeys(("Li", "Na", "Cs", "Cu"), 1),
    **dict.fromkeys(("Mg", "Ca", "Sr", "Ba", "Zn", "Cd", "Pb"), 2),
    **dict.fromkeys(("B", "Al", "Ga", "In", "Y", "Fe", "Co"), 3),
    **dict.fromkeys(("Si", "Ti", "Hf", "Mo"), 4),
    **dict.fromkeys(("F", "Cl", "Br", "C"), -1),  # each C of a C2 unit in BaC2
    **dict.fromkeys(("O", "S", "Te"), -2),
    **dict.fromkeys(("N", "P", "As"), -3),
}


# light elements that occupy interstitial sites (hydrides, battery intercalation,
# carburizing, nitriding and internal oxidation) and the charges they bring there:
# donors, acceptors and those that can be both
GUEST_CHARGES = {"H": (-1, 1), "Li": (1,), "C": (-2, 2), "N": (-1, 1), "O": (-2,)}


def charge_states(
    host_elements: set[str],
    *,
    removed: Sequence[str] = (),
    replaced: Sequence[tuple[str, str]] = (),
    inserted: Sequence[str] = (),
) -> dict[int, int]:
    """Total charges in e worth trying for a point defect of a crystal whose band gap is
    above ``MIN_CHARGE_GAP``, each with the number of electrons or holes the defect then
    traps.

    With no trapped carrier every atom has its ionic charge (``FORMAL_CHARGES``):

    - a vacancy takes out that of its site. In a covalent compound an anion's neighbors
      keep an electron pair in it: +1 for N in BN and Si3N4, 0 for S in MoS2
    - an interstitial adds its own or ``GUEST_CHARGES``. An anion can also give up
      electrons and bond to an anion of the crystal: O at -2 or +2, N at -3 or +1
    - a substituent adds the difference of the two groups in the periodic table (P on
      Si: +1), between elements more than two groups apart and for groups 8 to 10 its
      common oxidation states up to 3 from the site's charge, or else the nearest one
    - atoms of group 14 crystals count with -2 and +2

    The charges run from 0 to those ionic ones and with a vacancy, unless only cations
    are missing, one past 0 on the other side (that of S in MoS2 takes up an electron).
    They end at 2 in group 14 crystals, whose vacancies get all from -2, and at
    ``MAX_CHARGE`` in others.
    Charged states that trap more than ``MAX_TRAPPED`` carriers are left out: the next
    one would likely end up in a band.
    """
    is_group14 = all(ELEMENT_GROUPS[symbol] == 14 for symbol in host_elements)
    # an atom moved within the crystal takes its charge along
    vacated = Counter(removed) - Counter(inserted)
    added = Counter(inserted) - Counter(removed)

    vacated_charges = [FORMAL_CHARGES.get(symbol, 0) for symbol in vacated]
    spread = np.ptp(element_data.electronegativity[list(host_elements)])
    # a cation taken out along with an anion takes up the electron pair
    keeps_pair = spread < MAX_COVALENT_SPREAD and max(vacated_charges, default=0) < 0

    def interstitial(symbol: str) -> Sequence[int]:
        if symbol not in host_elements:
            return GUEST_CHARGES[symbol]
        if is_group14:
            return (-2, 2)
        charge = FORMAL_CHARGES[symbol]
        return (charge,) if charge > 0 else (charge, 2 - charge % 2)

    def substituent(old: str, new: str) -> list[int]:
        groups = ELEMENT_GROUPS[[old, new]]
        step = int(groups[new] - groups[old])
        if abs(step) <= 2 and not groups.between(8, 10).any():
            return [step]
        states = element_data.common_oxidation_states[new]
        steps = [state - FORMAL_CHARGES[old] for state in states]
        return [step for step in steps if abs(step) <= 3] or [min(steps, key=abs)]

    options: list[Sequence[int]] = [
        (-2, 2) if is_group14 else (-FORMAL_CHARGES[symbol] - 2 * keeps_pair,)
        for symbol in vacated.elements()
    ]
    options += [substituent(old, new) for old, new in replaced]
    options += [interstitial(symbol) for symbol in added.elements()]
    ionic = {sum(charges) for charges in itertools.product(*options)}
    limit = 2 if is_group14 else MAX_CHARGE
    reach = [0, *ionic]
    if is_group14 and vacated and not added:
        reach += [-limit, limit]
    elif removed and not added and min(vacated_charges, default=-1) < 0:
        reach += [-1, 1]
    charges = range(max(min(reach), -limit), min(max(reach), limit) + 1)
    trapped = {
        charge: min(abs(charge - total) for total in ionic) for charge in charges
    }
    return {
        charge: count
        for charge, count in trapped.items()
        if count <= MAX_TRAPPED or charge == 0
    }


def defect_record(
    host: Atoms,
    kind: str,
    label: str,
    *,
    remove: Sequence[int] = (),
    replace: dict[int, str] | None = None,
    insert: Atoms | None = None,
    can_charge: bool,
) -> dict:
    """Record of a perfect supercell with the atoms ``remove`` taken out, others
    replaced by another element and new ones inserted, neutral unless it
    ``can_charge``.
    """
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
    # inserted atoms come after the remaining ones of the host
    is_own = [idx in replace for idx in range(len(host)) if idx not in remove]
    return {
        "kind": kind,
        "label": label,
        "structure": defective,
        "centers": centers,
        "own_atoms": np.flatnonzero(is_own + [True] * len(insert)),
        "charges": charge_states(
            set(host.symbols),
            removed=[host.symbols[idx] for idx in remove],
            replaced=[(host.symbols[idx], new) for idx, new in replace.items()],
            inserted=list(insert.symbols),
        )
        if can_charge
        else {0: 0},
        "n_sites": len(host),
    }


def point_defects(atoms: Atoms, *, max_atoms: int, can_charge: bool) -> list[dict]:
    """Point defects and small complexes of a crystal (conventional cell), each in
    the supercell of ``supercell``.

    Each symmetry-distinct site gets

    - a vacancy, and a split one with the atom of ``widest_hop`` halfway into it: the
      saddle point of a vacancy's hop in close-packed metals and the stable cation
      vacancy of corundum-type oxides
    - substitutions by ``dopants``, which are antisites if the compound holds the
      element, and antisites of its other elements whose electronegativities differ by
      less than 1
    - divacancies and dopant-vacancy pairs with the nearest neighbor and with the
      nearest one of the same element
    - a Frenkel pair with the nearest largest void (any of its symmetry images) past
      the first neighbors
    - split interstitials (dumbbells) along ``DUMBBELL_AXES``
    - in elemental crystals a tetravacancy

    Compounds add a Schottky defect, one formula unit of vacancies. Where that is two
    atoms, it stands in for the divacancy of nearest neighbors. Each of the crystal's
    own elements and of ``GUEST_CHARGES`` is placed in the two ``void_sites``.
    ``can_charge`` gives them their ``charge_states``.
    """
    host = supercell(atoms, max_atoms=max_atoms - 1)  # room for an interstitial
    symbols = host.get_chemical_symbols()
    elements = sorted(set(symbols))
    formula_unit = reduced_composition(Counter(symbols))
    dists = host.get_all_distances(mic=True)
    np.fill_diagonal(dists, np.inf)
    voids = void_sites(atoms)
    records = []

    def add(kind: str, label: str, **changes: Any) -> None:
        records.append(
            defect_record(host, kind, label, can_charge=can_charge, **changes)
        )

    sites = distinct_sites(atoms, host)
    for idx, site in sites.items():
        symbol, bond = symbols[idx], dists[idx].min()
        add("vacancy", f"v_{site}", remove=[idx])
        hopping, midpoint = widest_hop(host, idx)
        halfway = Atoms(symbol, positions=[midpoint])
        label = f"v_{site}+{symbol}_i+v_{symbol}"
        add("split vacancy", label, remove=[idx, hopping], insert=halfway)
        alike_dists = np.where(host.symbols == symbol, dists[idx], np.inf)
        neighbors = {
            int(row.round(6).argmin()): None for row in (dists[idx], alike_dists)
        }
        for neighbor in neighbors:
            if symbols[neighbor] == symbol or sum(formula_unit.values()) > 2:
                label = f"v_{site}+v_{symbols[neighbor]}"
                add("divacancy", label, remove=[idx, neighbor])
        for dopant in dopants(symbol):
            kind = "antisite" if dopant in elements else "substitution"
            add(kind, f"{dopant}_{site}", replace={idx: dopant})
            for neighbor in neighbors:
                label = f"{dopant}_{site}+v_{symbols[neighbor]}"
                add("dopant-vacancy", label, replace={idx: dopant}, remove=[neighbor])
        for other in elements:
            gap = np.ptp(element_data.electronegativity[[symbol, other]])
            if other not in (symbol, *dopants(symbol)) and gap < 1:
                add("antisite", f"{other}_{site}", replace={idx: other})
        # nearest largest void past the first shell, so the pair does not recombine
        _, (to_voids,) = get_distances(
            host.positions[[idx]], voids[0], cell=host.cell, pbc=True
        )
        far_enough = np.where(to_voids < 1.5 * bond, np.inf, to_voids).round(6)
        moved = Atoms(symbol, positions=voids[0][[far_enough.argmin()]])
        add("Frenkel pair", f"v_{site}+{symbol}_i", remove=[idx], insert=moved)
        # two atoms a single bond apart, or less where their element sits that close
        split = min(0.85 * alike_dists.min(), 2 * covalent_radii[host.numbers[idx]])
        for axis in DUMBBELL_AXES:
            half = axis @ atoms.cell.array
            half *= split / 2 / np.linalg.norm(half)
            pair = Atoms([symbol] * 2, positions=host.positions[idx] + [half, -half])
            label = f"{site}_db{''.join(map(str, axis))}"
            add("split interstitial", label, remove=[idx], insert=pair)
        if len(elements) == 1:
            cluster = compact_cluster(host, idx, {symbol: 4})
            add("vacancy cluster", f"v4_{site}", remove=cluster)

    if len(elements) > 1:
        cluster = compact_cluster(host, next(iter(sites)), formula_unit)
        add("Schottky defect", "schottky", remove=cluster)

    for rank, void in enumerate(voids, start=1):
        for guest in dict.fromkeys([*elements, *GUEST_CHARGES]):
            kind = "self-interstitial" if guest in elements else "interstitial"
            add(kind, f"{guest}_i{rank}", insert=Atoms(guest, positions=void[:1]))
    return records


def smaller_vacancies(atoms: Atoms, label: str, *, max_atoms: int) -> list[dict]:
    """The vacancy called ``label`` in ``point_defects`` in each of the
    ``smaller_supercells``, closer to its periodic images.
    """
    return [
        defect_record(host, "vacancy", label, remove=[idx], can_charge=True)
        for host in smaller_supercells(atoms, max_atoms=max_atoms)
        for idx, site in distinct_sites(atoms, host).items()
        if label == f"v_{site}"
    ]


def distorted(
    atoms: Atoms, centers: np.ndarray, own_atoms: np.ndarray, factors: np.ndarray
) -> Atoms:
    """Copy of a structure with the host atoms within 1.2 times the nearest distance of
    each defect center (positions in Å), the first shell (in bcc also the second, 15 %
    farther), each moved radially to its own one of ``factors`` (one per atom) times
    its distance from the center, the nearest one if there are several: 0.9 pulls a
    neighbor in by 10 %, 1.1 pushes it out. The defect's ``own_atoms`` stay in place.
    """
    vectors, dists = get_distances(centers, atoms.positions, cell=atoms.cell, pbc=True)
    dists[:, own_atoms] = np.inf
    in_shell = dists <= 1.2 * dists.min(axis=1, keepdims=True)
    nearest = dists.round(6).argmin(axis=0), np.arange(len(atoms))
    moved = atoms.copy()
    steps = (factors - 1) * in_shell[nearest]
    moved.positions += steps[:, None] * vectors[nearest]
    return moved


def bond_factors(
    atoms: Atoms,
    center: np.ndarray,
    own_atoms: np.ndarray,
    n_trapped: int,
    rng: np.random.Generator,
) -> np.ndarray:
    """Random ``factors`` for ``distorted`` that break the symmetry around a defect: 0.9
    to 1.1 for each atom, and one common stronger factor for ``n_trapped`` of the atoms
    nearest to ``center`` (Å), the first of the defect's centers: a vacancy if it has
    one. An electron or hole a defect traps often sits on one neighbor and changes the
    length of that bond.

    The strong factor is 1.1 to 1.3, and around an empty site as often 0.7 to 0.9.
    Bonds to an atom are only stretched, since most have no room to shrink that much.
    """
    _, (dists,) = get_distances(
        center[None], atoms.positions, cell=atoms.cell, pbc=True
    )
    from_own = dists[own_atoms].min(initial=np.inf)
    dists[own_atoms] = np.inf
    is_empty = from_own > 0.9 * dists.min()
    factors = rng.uniform(0.9, 1.1, size=len(atoms))
    stretch = rng.uniform(0.1, 0.3) * (rng.choice([-1, 1]) if is_empty else 1)
    nearest_first = np.lexsort((rng.random(len(atoms)), dists.round(1)))
    factors[nearest_first[:n_trapped]] = 1 + stretch
    return factors


def polarons(atoms: Atoms, *, max_atoms: int) -> list[dict]:
    """Extra electrons and holes, each on one site of a perfect compound (conventional
    cell) with a band gap.

    The lattice around each is moved the way that would trap it there:

    - an electron on a transition metal that has an oxidation state one lower, whose
      neighbors of other elements move out by 4 % of their distance
    - a hole on one that has an oxidation state one higher, with neighbors 4 % closer
    - a hole on oxygen, whose neighbors move out by 4 %
    - a hole shared by two neighboring halides, pulled together to 0.7 of their distance
      (a V_k center)

    Whether the carrier stays on its site is for DFT to find out. Semilocal functionals
    spread out many that hybrid ones trap.
    """
    host = supercell(atoms, max_atoms=max_atoms)
    records = []
    for idx, site in distinct_sites(atoms, host).items():
        symbol = host.symbols[idx]
        states = element_data.oxidation_states[symbol]
        own_atoms = [idx]
        trapped = []  # carrier, charge and factor of the bond lengths around it
        if ELEMENT_GROUPS[symbol] in range(4, 12):
            formal = FORMAL_CHARGES[symbol]
            trapped += [("electron", -1, 1.04)] if formal - 1 in states else []
            trapped += [("hole", 1, 0.96)] if formal + 1 in states else []
        elif symbol == "O":
            trapped = [("hole", 1, 1.04)]
        elif ELEMENT_GROUPS[symbol] == 17:
            others = np.setdiff1d(np.flatnonzero(host.symbols == symbol), idx)
            own_atoms.append(others[host.get_distances(idx, others, mic=True).argmin()])
            trapped = [("hole", 1, 1)]
        place = f"{site} pair" if len(own_atoms) == 2 else site
        for carrier, charge, factor in trapped:
            structure = host.copy()
            if len(own_atoms) == 2:
                step = host.get_distance(*own_atoms, mic=True, vector=True)
                structure.positions[own_atoms] += np.outer([0.15, -0.15], step)
            centers = structure.positions[own_atoms]
            factors = np.where(host.symbols == symbol, 1, factor)  # only other ions
            structure = distorted(structure, centers, np.array(own_atoms), factors)
            _, dists = get_distances(
                centers, structure.positions, cell=host.cell, pbc=True
            )
            structure.set_array("defect_dist", dists.min(axis=0))
            structure.wrap()
            records.append(
                {
                    "kind": "polaron",
                    "label": f"{carrier} on {place}",
                    "structure": structure,
                    "charges": {charge: 1},
                    "n_sites": len(host),
                }
            )
    return records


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
    "sigma3 (112) twin": ((1, 1, 2), math.pi),  # coherent in bcc: its deformation twin
    "sigma5 (001) twist": ((0, 0, 1), 2 * math.atan(1 / 3)),  # 36.9 degrees
    "sigma5 (120) tilt": ((1, 2, 0), math.pi),
    "sigma5 (310) tilt": ((3, 1, 0), math.pi),
    "sigma7 (111) twist": ((1, 1, 1), 2 * math.atan(math.sqrt(3) / 5)),  # 38.2 degrees
    "sigma9 (221) tilt": ((2, 2, 1), math.pi),
    "sigma11 (113) tilt": ((1, 1, 3), math.pi),
}
# planes other crystals grow or deform into twins on
TWIN_PLANES = {
    **dict.fromkeys(("Ti", "Mg", "Co"), ((1, 0, 1), (1, 0, 2))),
    **dict.fromkeys(("TiO2", "RuO2"), ((1, 0, 1),)),
    **dict.fromkeys(("Al2O3", "Fe2O3"), ((0, 0, 1), (0, 1, 2))),
    "LiCoO2": ((0, 0, 1), (1, 0, 4)),
    "SiO2": ((0, 0, 1),),
    "HfO2": ((0, 0, 1), (1, 0, 0), (1, 1, 0)),
}


def slab_cell(
    atoms: Atoms, plane: Sequence[int], angle: float = 0, *, n_steps: int = 1
) -> tuple[np.ndarray, np.ndarray]:
    """Periodic cell (rows) of a crystal with two lattice vectors in its (hkl)
    ``plane``: a and b are the two shortest there that the crystal shares with its copy
    turned about the plane's normal by ``angle`` (radians), at 90° or less (60° in a
    hexagonal plane); c is ``n_steps`` times the lattice vector that rises least out of
    the plane, less the in-plane vectors that bring it closest to the normal.

    Returns:
        The cell and the rotation matrix (of column vectors).
    """
    normal = np.linalg.inv(atoms.cell.array) @ plane  # reciprocal lattice vector
    normal /= np.linalg.norm(normal)
    rotation = Rotation.from_rotvec(angle * normal).as_matrix()
    lattice = primitive_lattice(atoms) @ atoms.cell.array
    vectors = np.array(list(itertools.product(range(-8, 9), repeat=3))) @ lattice
    # shortest first, equally long ones by their coordinates: the order of the search
    # follows the primitive cell, which round-off in the lattice can change
    lengths = np.linalg.norm(vectors, axis=1)
    vectors = vectors[np.lexsort([*-vectors.T.round(6), lengths.round(6)])]
    heights = vectors @ normal
    flat = vectors[abs(heights) < 1e-6][1:]  # without the zero vector
    rotated_back = flat @ rotation @ np.linalg.inv(lattice)  # in lattice units
    flat = flat[abs(rotated_back - np.rint(rotated_back)).max(axis=1) < 1e-6]
    areas = np.linalg.norm(np.cross(flat[0], flat), axis=1)
    in_plane = np.array([flat[0], flat[areas > 1e-6][0]])
    if in_plane[0] @ in_plane[1] < -1e-6:  # not for round-off at 90°
        in_plane[1] *= -1
    if np.cross(*in_plane) @ normal < 0:
        in_plane = in_plane[::-1]
    lowest = heights[heights > 1e-6].min()
    rise = n_steps * vectors[np.isclose(heights, lowest, atol=1e-6)][0]
    # rounded first, so round-off does not decide where it lies halfway between two
    rise -= np.rint((rise @ np.linalg.pinv(in_plane)).round(6)) @ in_plane
    return np.vstack([in_plane, rise]), rotation


def stacking_faults(
    atoms: Atoms, miller: tuple[int, ...], *, max_atoms: int
) -> list[dict]:
    """Generalized stacking faults on a lattice plane: the crystal above the plane
    is shifted rigidly along it by each of ``FAULT_SHIFTS``, one fault per periodic
    cell of at least ``MIN_THICKNESS`` and no free surface.

    The crystal is cut between atomic layers, at the widest and at the second
    widest distinct layer spacing (in diamond: the shuffle and the glide set).
    Adding the shift to the c lattice vector displaces each periodic image of the
    cell against the one below it. Shifts by a lattice translation give back the
    perfect crystal. Empty if that takes more than ``max_atoms``.
    """
    in_plane = slab_cell(atoms, miller)[0]
    n_repeats = math.ceil(MIN_THICKNESS / cell_heights(in_plane)[2])
    # stacked in one cell, whose c then stays closest to the normal: a repeated tilted
    # step would tilt c ever more and shrink the face separations widening goes by
    stacked = recut(atoms, slab_cell(atoms, miller, n_steps=n_repeats)[0])
    if len(stacked) > max_atoms:
        return []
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
    atoms: Atoms,
    plane: Sequence[int],
    angle: float,
    *,
    n_steps: int = 1,
    shift: Sequence[float] = (0, 0),
) -> Atoms:
    """Two grains of a crystal that meet on one of its lattice planes, the upper
    grain rotated about the plane's normal by ``angle`` (radians) and moved along the
    plane by ``shift`` (in units of the cell's a and b): a twist boundary, or at half
    a turn the symmetric tilt boundary (twin) of that plane. The per-atom array
    ``grain`` is 0 in the lower and 1 in the upper grain.

    Each grain is a ``slab_cell`` of ``n_steps``, the upper one rotated. They only have
    to share the lattice vectors in the plane, so any crystal has a twin on any
    plane. The cell is periodic with one boundary at the origin and another halfway up.
    """
    slab, rotation = slab_cell(atoms, plane, angle, n_steps=n_steps)
    lower = recut(atoms, slab)
    upper = lower.copy()  # turned as a whole, then given the lower grain's a and b
    upper.set_cell(slab @ rotation.T, scale_atoms=True)
    upper = recut(upper, np.vstack([slab[:2], upper.cell[2]]))
    upper.positions += slab[2] + shift @ slab[:2]
    both = lower + upper
    both.set_array("grain", np.repeat([0, 1], len(lower)))
    rise = slab[2] + rotation @ slab[2]
    rise -= np.rint((rise @ np.linalg.pinv(slab[:2])).round(6)) @ slab[:2]
    both.set_cell(np.vstack([slab[:2], rise]))
    both.wrap()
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


def grain_boundaries(
    atoms: Atoms,
    boundaries: dict[str, tuple[Sequence[int], float]],
    *,
    max_atoms: int,
) -> list[dict]:
    """Grain boundaries of a crystal (conventional cell), each given by its label,
    plane and rotation as in ``GRAIN_BOUNDARIES``: two boundaries per periodic cell
    and no free surface. Each is repeated in the plane to ``MIN_WIDTH`` with grains of
    ``MIN_THICKNESS``, or as thick as ``max_atoms`` allows, and left out if not even its
    thinnest cell fits.

    Atoms of different grains closer than 0.7 of the crystal's own closest pair, both
    measured in units of the pair's covalent radii sum, are removed (see
    ``uncrowded``), which can leave a compound off-stoichiometric. The grains of a real
    boundary settle where they fit best. Built are the cells with the boundary through
    the origin and through each symmetry-distinct atom, each with the upper grain
    shifted by four combinations of half lattice vectors. Kept is the one whose atomic
    environments are closest to the crystal's own in sum, out of the stoichiometric ones
    if there are any: in an ionic crystal a missing ion leaves its charge behind.
    """
    formula = reduced_composition(Counter(atoms.symbols))
    min_ratio = 0.7 * geometry_checks(atoms)["min_dist_ratio"]
    bulk_envs = environment_descriptors(atoms)
    sites = atoms.positions[np.unique(symmetry(atoms).orbits)].round(6)
    origins = []
    for site in np.unique([[0, 0, 0], *sites], axis=0):
        origins.append(atoms.copy())
        origins[-1].positions -= site
    records = []
    for label, (plane, angle) in boundaries.items():
        thinnest = bicrystal(atoms, plane, angle)
        width_a, width_b = cell_heights(thinnest.cell.array[:2])
        repeats = [math.ceil(MIN_WIDTH / width - 1e-9) for width in (width_a, width_b)]
        n_fitting = max_atoms // (len(thinnest) * math.prod(repeats))
        if n_fitting == 0:
            continue
        grain_height = cell_heights(thinnest.cell.array)[2] / 2
        n_steps = min(n_fitting, math.ceil(MIN_THICKNESS / grain_height))
        options = [
            uncrowded(
                bicrystal(origin, plane, angle, n_steps=n_steps, shift=shift), min_ratio
            )
            for origin in origins
            for shift in itertools.product((0, 0.5), repeat=2)
        ]
        options = [
            cell
            for cell in options
            if reduced_composition(Counter(cell.symbols)) == formula
        ] or options
        misfits = [
            nearest_distance(environment_descriptors(cell), bulk_envs).sum()
            for cell in options
        ]
        boundary = options[np.round(misfits, 6).argmin()]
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
# dislocations per space group: label with the Burgers vector or, on the glide planes of
# tetrahedral crystals, its angle to the line, matscipy class and the distance between
# the partials of a dissociated dislocation in glide steps (0: not dissociated)
TETRAHEDRAL_DISLOCATIONS = (
    ("glide 60 degree", dislocation.DiamondGlide60Degree, 0),
    ("glide screw", dislocation.DiamondGlideScrew, 0),
    ("glide 30 degree partial", dislocation.DiamondGlide30degreePartial, 0),
    ("glide 90 degree partial", dislocation.DiamondGlide90degreePartial, 0),
)
DISLOCATIONS = {
    "Fm-3m": (
        ("screw 1/2[110]", dislocation.FCCScrew110Dislocation, 0),
        ("screw 1/2[110] dissociated", dislocation.FCCScrew110Dislocation, 2),
        ("edge 1/2[110]", dislocation.FCCEdge110Dislocation, 0),
        ("edge 1/2[110] dissociated", dislocation.FCCEdge110Dislocation, 2),
    ),
    "Im-3m": (
        ("screw 1/2[111]", dislocation.BCCScrew111Dislocation, 0),
        ("edge 1/2[111]", dislocation.BCCEdge111Dislocation, 0),
        ("edge [100]", dislocation.BCCEdge100Dislocation, 0),
        ("mixed 1/2[111]", dislocation.BCCMixed111Dislocation, 0),
    ),
    "Fd-3m": TETRAHEDRAL_DISLOCATIONS,
    "F-43m": TETRAHEDRAL_DISLOCATIONS,
}


def dislocation_quadrupoles(
    atoms: Atoms,
    elastic_constants: tuple[float, float, float],
    kinds: Sequence[tuple[str, type, int]],
    *,
    max_atoms: int,
) -> list[dict]:
    """Dislocation quadrupoles of a cubic crystal (conventional cell): two straight
    dislocations of opposite Burgers vector per cell, which makes the cell fully
    periodic with no free surface. The cores are four glide steps apart, or as many
    more as leave the cell a line ``MIN_WIDTH`` long within ``max_atoms``. ``kinds``
    is one of the entries of ``DISLOCATIONS``.

    Atoms are displaced by anisotropic linear elasticity, summed over the periodic
    images of the cores. Two corrections make that a pair of dislocations at rest in
    a periodic cell (Cai et al., Philos. Mag. 83, 539, 2003): the sum leaves a term
    linear in position, which does not repeat with the cell and is removed, and the
    pair's slip shears the crystal, which cell and atoms have to follow. Without the
    first, atoms are up to an Å out of place across the cell's faces. Without the
    second, the cell holds a shear stress under which the two cores run into each
    other. matscipy 1.3.1 makes neither. Its next release makes both
    (https://github.com/libAtoms/matscipy/pull/354), so everything after the choice
    of the reference cell can then go.
    """
    cutoff = 1.5 * neighbour_list("d", atoms, MIN_WIDTH).min()
    n_bonds = len(neighbour_list("d", atoms, cutoff)) / len(atoms)
    records = []
    for label, kind, partial_distance in kinds:
        builder = dislocation.Quadrupole(kind, atoms, *elastic_constants)
        reference = None
        for separation in itertools.count(4):
            crystal, built = builder.build_quadrupole(
                glide_separation=separation,
                partial_distance=partial_distance,
                method="adsl",  # matscipy's own elasticity solver
                verbose=False,
            )
            n_long = len(crystal) * math.ceil(MIN_WIDTH / crystal.cell.lengths()[2])
            if len(crystal) > max_atoms or (reference and n_long > max_atoms):
                break
            # some separations give a cell the crystal does not fit into
            if len(neighbour_list("d", crystal, cutoff)) == n_bonds * len(crystal):
                reference, info = crystal, built.info
        if reference is None:
            continue
        lattice, sites = reference.cell.array, reference.positions
        cores = np.array(info["core_positions"])
        # matscipy lists the two partials of an undissociated dislocation as one core
        n_solvers = len(builder.get_solvers("adsl"))
        moved, *shifted = np.split(
            builder.periodic_displacements(
                np.concatenate([sites, sites + lattice[0], sites + lattice[1]]),
                *lattice[:2],
                np.repeat(cores, n_solvers // len(cores), axis=0),
                method="adsl",
                verbose=False,
            ),
            3,
        )
        # the linear term: what the summed field changes by from one cell to the next
        jumps = [np.median(beyond - moved, axis=0) for beyond in shifted]
        gradient = np.linalg.solve(lattice[:2, :2], jumps).T
        # shear of the crystal by the slip between the cores: the dipole moment of
        # their Burgers vectors (given along the crystal's axes) over the cell's area
        axes = np.array(builder.left_dislocation.axes, dtype=float)
        burgers = np.array(info["burgers_vectors"]) @ axes.T
        burgers /= np.linalg.norm(axes, axis=1)
        shear = np.eye(3)
        shear[:, 1] += burgers.T @ cores[:, 0] / abs(np.linalg.det(lattice[:2, :2]))
        from_center = sites - cores.mean(axis=0)
        # matscipy's cell is left-handed, which swapping two lattice vectors mends
        quadrupole = Atoms(
            reference.numbers,
            positions=(sites + moved - from_center[:, :2] @ gradient.T) @ shear.T,
            cell=(lattice @ shear.T)[[1, 0, 2]],
            pbc=True,
        )
        quadrupole.wrap()
        # the lines run along z, so distances to them are measured in the xy plane
        in_plane = quadrupole.cell.array * [[1, 1, 0], [1, 1, 0], [1, 1, 1]]
        _, from_cores = get_distances(
            quadrupole.positions * [1, 1, 0],
            cores * [1, 1, 0],  # they lie on y = 0, which the shear leaves in place
            cell=in_plane,
            pbc=True,
        )
        quadrupole.set_array("defect_dist", from_cores.min(axis=1))
        structure = widened(quadrupole, axes=(2,), max_atoms=max_atoms)
        records.append({"kind": "dislocation", "label": label, "structure": structure})
    return records
