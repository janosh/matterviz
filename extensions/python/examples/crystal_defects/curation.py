"""Machinery of the crystal defect notebook ``defects.py``: a library of bulk
crystals, geometry checks, descriptors of atomic environments, coverage-driven
selection, MLIP screening and export. Structures are ASE ``Atoms`` throughout, with
per-atom data in ``atoms.arrays``.
"""

from __future__ import annotations

import gzip
import itertools
import json
import math
import os
from collections import Counter
from typing import TYPE_CHECKING, Any

import ase.io
import moyopy
import numpy as np
import pandas as pd
import requests
from ase import Atoms
from ase.data import covalent_radii
from ase.geometry import minkowski_reduce
from ase.geometry.dimensionality import analyze_dimensionality
from ase.optimize import LBFGS
from ase.spacegroup import crystal
from matscipy.neighbours import neighbour_list
from scipy.sparse import csr_matrix
from scipy.spatial import KDTree
from scipy.special import sph_harm_y

import matterviz as mv
from matterviz.formula import reduced_formula
from matterviz.utils import element_data


if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Sequence

    from ase.calculators.calculator import Calculator


# === Bulk crystal library ===

INSULATOR_GAP = 4.0  # eV: experimental gaps from here on count as insulators
# the same boundary for the PBE gaps of Materials Project, which come out about 40 %
# below experiment
INSULATOR_GAP_PBE = 2.5
MP_URL = "https://api.materialsproject.org/materials/summary/"
MP_MAX_SITES = 12  # atoms in the primitive cell of a Materials Project crystal
MP_MAX_CELL = 40  # atoms in its conventional cell
# no noble gases and nothing radioactive
is_stable = (element_data.number <= 83) & ~element_data.index.isin(["Tc", "Pm"])
MP_ELEMENTS = set(
    element_data.index[is_stable & (element_data.category != "noble gas")]
)


def cubic(edge: float) -> tuple[float, ...]:
    """Lengths (Å) and angles (degrees) of a cubic cell."""
    return edge, edge, edge, 90, 90, 90


def tetragonal(edge: float, height: float) -> tuple[float, ...]:
    """Lengths (Å) and angles (degrees) of a tetragonal cell."""
    return edge, edge, height, 90, 90, 90


def hexagonal(edge: float, height: float) -> tuple[float, ...]:
    """Lengths (Å) and angles (degrees) of a hexagonal cell."""
    return edge, edge, height, 90, 90, 120


third, two_thirds = 1 / 3, 2 / 3

# name: (space group, cell lengths and angles, species, fractional coords of the
# Wyckoff representatives, experimental band gap in eV, low-energy surfaces). Lattice
# parameters are room-temperature experimental values. Before DFT, swap in cells relaxed
# with the functional in use so defects carry no spurious strain.
# ruff: disable[line-too-long]
CRYSTALS: dict[str, tuple[str, tuple, list[str], list[list[float]], float, list]] = {
    # fcc, bcc and hcp metals
    "Al": ("Fm-3m", cubic(4.050), ["Al"], [[0, 0, 0]], 0, [(1, 1, 1), (1, 0, 0)]),
    "Cu": ("Fm-3m", cubic(3.615), ["Cu"], [[0, 0, 0]], 0, [(1, 1, 1), (1, 0, 0)]),
    "Ag": ("Fm-3m", cubic(4.086), ["Ag"], [[0, 0, 0]], 0, [(1, 1, 1), (1, 0, 0)]),
    "Au": ("Fm-3m", cubic(4.078), ["Au"], [[0, 0, 0]], 0, [(1, 1, 1), (1, 0, 0)]),
    "Ni": ("Fm-3m", cubic(3.524), ["Ni"], [[0, 0, 0]], 0, [(1, 1, 1), (1, 0, 0)]),
    "Pt": ("Fm-3m", cubic(3.924), ["Pt"], [[0, 0, 0]], 0, [(1, 1, 1), (1, 0, 0)]),
    "Li": ("Im-3m", cubic(3.510), ["Li"], [[0, 0, 0]], 0, [(1, 0, 0), (1, 1, 0)]),
    "Fe": ("Im-3m", cubic(2.866), ["Fe"], [[0, 0, 0]], 0, [(1, 1, 0), (1, 0, 0)]),
    "Mo": ("Im-3m", cubic(3.147), ["Mo"], [[0, 0, 0]], 0, [(1, 1, 0), (1, 0, 0)]),
    "W": ("Im-3m", cubic(3.165), ["W"], [[0, 0, 0]], 0, [(1, 1, 0), (1, 0, 0)]),
    "Ti": ("P6_3/mmc", hexagonal(2.951, 4.684), ["Ti"], [[third, two_thirds, 0.25]], 0, [(0, 0, 1), (1, 0, 0)]),
    "Mg": ("P6_3/mmc", hexagonal(3.209, 5.211), ["Mg"], [[third, two_thirds, 0.25]], 0, [(0, 0, 1), (1, 0, 0)]),
    "Co": ("P6_3/mmc", hexagonal(2.507, 4.069), ["Co"], [[third, two_thirds, 0.25]], 0, [(0, 0, 1), (1, 0, 0)]),
    # metallic compounds: nitride and silicide contacts, oxide electrode, semimetal
    "TiN": ("Fm-3m", cubic(4.240), ["Ti", "N"], [[0, 0, 0], [0.5, 0.5, 0.5]], 0, [(1, 0, 0), (1, 1, 1)]),
    "CoSi2": ("Fm-3m", cubic(5.364), ["Co", "Si"], [[0, 0, 0], [0.25, 0.25, 0.25]], 0, [(1, 1, 1), (1, 0, 0)]),
    "RuO2": ("P4_2/mnm", tetragonal(4.492, 3.107), ["Ru", "O"], [[0, 0, 0], [0.3058, 0.3058, 0]], 0, [(1, 1, 0), (1, 0, 0)]),
    "graphite": ("P6_3/mmc", hexagonal(2.461, 6.708), ["C", "C"], [[0, 0, 0.25], [third, two_thirds, 0.25]], 0, [(0, 0, 1)]),
    # semiconductors: diamond, zincblende, wurtzite, rocksalt
    "Si": ("Fd-3m", cubic(5.431), ["Si"], [[0, 0, 0]], 1.12, [(1, 0, 0), (1, 1, 1)]),
    "Ge": ("Fd-3m", cubic(5.658), ["Ge"], [[0, 0, 0]], 0.66, [(1, 0, 0), (1, 1, 1)]),
    "GaAs": ("F-43m", cubic(5.653), ["Ga", "As"], [[0, 0, 0], [0.25, 0.25, 0.25]], 1.42, [(1, 1, 0), (1, 0, 0)]),
    "InP": ("F-43m", cubic(5.869), ["In", "P"], [[0, 0, 0], [0.25, 0.25, 0.25]], 1.34, [(1, 1, 0), (1, 0, 0)]),
    "SiC": ("F-43m", cubic(4.360), ["Si", "C"], [[0, 0, 0], [0.25, 0.25, 0.25]], 2.36, [(1, 1, 0), (1, 1, 1)]),
    "CdTe": ("F-43m", cubic(6.482), ["Cd", "Te"], [[0, 0, 0], [0.25, 0.25, 0.25]], 1.5, [(1, 1, 0), (1, 0, 0)]),
    "GaN": ("P6_3mc", hexagonal(3.189, 5.185), ["Ga", "N"], [[third, two_thirds, 0], [third, two_thirds, 0.377]], 3.4, [(0, 0, 1), (1, 0, 0)]),
    "ZnO": ("P6_3mc", hexagonal(3.250, 5.207), ["Zn", "O"], [[third, two_thirds, 0], [third, two_thirds, 0.382]], 3.37, [(1, 0, 0), (0, 0, 1)]),
    "PbS": ("Fm-3m", cubic(5.936), ["Pb", "S"], [[0, 0, 0], [0.5, 0.5, 0.5]], 0.41, [(1, 0, 0)]),
    # semiconductors: oxides, layered and perovskite compounds
    "TiO2": ("P4_2/mnm", tetragonal(4.594, 2.959), ["Ti", "O"], [[0, 0, 0], [0.305, 0.305, 0]], 3.0, [(1, 1, 0), (1, 0, 0)]),
    "SrTiO3": ("Pm-3m", cubic(3.905), ["Sr", "Ti", "O"], [[0, 0, 0], [0.5, 0.5, 0.5], [0.5, 0.5, 0]], 3.2, [(1, 0, 0), (1, 1, 0)]),
    "Cu2O": ("Pn-3m", cubic(4.270), ["Cu", "O"], [[0.25, 0.25, 0.25], [0, 0, 0]], 2.17, [(1, 1, 1), (1, 0, 0)]),
    "Fe2O3": ("R-3c", hexagonal(5.035, 13.750), ["Fe", "O"], [[0, 0, 0.3553], [0.3059, 0, 0.25]], 2.2, [(0, 0, 1)]),
    "MoS2": ("P6_3/mmc", hexagonal(3.160, 12.295), ["Mo", "S"], [[third, two_thirds, 0.25], [third, two_thirds, 0.621]], 1.29, [(0, 0, 1)]),
    "LiCoO2": ("R-3m", hexagonal(2.816, 14.050), ["Li", "Co", "O"], [[0, 0, 0.5], [0, 0, 0], [0, 0, 0.26]], 2.7, [(1, 0, 4), (0, 0, 1)]),
    "CsPbBr3": ("Pm-3m", cubic(5.874), ["Cs", "Pb", "Br"], [[0, 0, 0], [0.5, 0.5, 0.5], [0.5, 0.5, 0]], 2.3, [(1, 0, 0)]),
    # insulators: rocksalt, (anti)fluorite, diamond, layered and wurtzite
    "MgO": ("Fm-3m", cubic(4.212), ["Mg", "O"], [[0, 0, 0], [0.5, 0.5, 0.5]], 7.8, [(1, 0, 0), (1, 1, 0)]),
    "LiF": ("Fm-3m", cubic(4.027), ["Li", "F"], [[0, 0, 0], [0.5, 0.5, 0.5]], 13.6, [(1, 0, 0)]),
    "NaCl": ("Fm-3m", cubic(5.640), ["Na", "Cl"], [[0, 0, 0], [0.5, 0.5, 0.5]], 8.7, [(1, 0, 0)]),
    "CaF2": ("Fm-3m", cubic(5.463), ["Ca", "F"], [[0, 0, 0], [0.25, 0.25, 0.25]], 12.1, [(1, 1, 1), (1, 1, 0)]),
    "Li2O": ("Fm-3m", cubic(4.619), ["O", "Li"], [[0, 0, 0], [0.25, 0.25, 0.25]], 8.0, [(1, 1, 1), (1, 1, 0)]),
    "diamond": ("Fd-3m", cubic(3.567), ["C"], [[0, 0, 0]], 5.47, [(1, 1, 1), (1, 0, 0)]),
    "BN": ("P6_3/mmc", hexagonal(2.504, 6.661), ["B", "N"], [[third, two_thirds, 0.25], [two_thirds, third, 0.25]], 6.0, [(0, 0, 1)]),
    "AlN": ("P6_3mc", hexagonal(3.112, 4.982), ["Al", "N"], [[third, two_thirds, 0], [third, two_thirds, 0.382]], 6.2, [(0, 0, 1), (1, 0, 0)]),
    # insulators: corundum, quartz, baddeleyite, beta silicon nitride
    "Al2O3": ("R-3c", hexagonal(4.759, 12.991), ["Al", "O"], [[0, 0, 0.3522], [0.3064, 0, 0.25]], 8.8, [(0, 0, 1)]),
    "SiO2": ("P3_221", hexagonal(4.913, 5.405), ["Si", "O"], [[0.4697, 0, two_thirds], [0.4135, 0.2669, 0.7858]], 9.0, [(0, 0, 1), (1, 0, 0)]),
    "HfO2": ("P2_1/c", (5.117, 5.175, 5.292, 90, 99.22, 90), ["Hf", "O", "O"], [[0.276, 0.040, 0.208], [0.074, 0.332, 0.347], [0.449, 0.758, 0.480]], 5.8, [(0, 0, 1), (-1, 1, 1)]),
    "Si3N4": ("P6_3/m", hexagonal(7.606, 2.909), ["Si", "N", "N"], [[0.1733, 0.7694, 0.25], [0.3323, 0.0314, 0.25], [third, two_thirds, 0.25]], 5.0, [(0, 0, 1), (1, 0, 0)]),
}  # fmt: skip
# ruff: enable[line-too-long]


def material_class(band_gap: float, insulator_gap: float) -> str:
    """Metal, semiconductor or insulator by band gap in eV."""
    if band_gap == 0:
        return "metal"
    return "insulator" if band_gap >= insulator_gap else "semiconductor"


def materials_project_records(cache_path: str) -> list[dict]:
    """Summary records of every Materials Project crystal that is on the convex hull,
    experimentally observed and has at most ``MP_MAX_SITES`` atoms in its primitive
    cell. Downloaded once to ``cache_path`` with the API key in the ``MP_API_KEY``
    environment variable.
    """
    if os.path.isfile(cache_path):
        with gzip.open(cache_path, "rt") as file:
            return json.load(file)
    query = {
        "energy_above_hull_max": 0,
        "nsites_max": MP_MAX_SITES,
        "theoretical": "false",
        "deprecated": "false",
        "_fields": "material_id,formula_pretty,structure,band_gap,symmetry",
        "_limit": 1000,
    }
    records: list[dict] = []
    while True:
        response = requests.get(
            MP_URL,
            params=query | {"_skip": len(records)},
            headers={"X-API-KEY": os.environ["MP_API_KEY"]},
            timeout=300,
        )
        response.raise_for_status()
        page = response.json()["data"]
        records += page
        if len(page) < query["_limit"]:
            break
    with gzip.open(cache_path, "wt") as file:
        json.dump(records, file)
    return records


def to_atoms(structure: dict[str, Any]) -> Atoms:
    """ASE Atoms of a structure dict (as matterviz and the Materials Project use
    them) whose sites hold one element each.
    """
    sites = structure["sites"]
    symbols = []
    for site in sites:
        (species,) = site["species"]
        symbols.append(species["element"])
    return Atoms(
        symbols,
        scaled_positions=[site["abc"] for site in sites],
        cell=structure["lattice"]["matrix"],
        pbc=True,
    )


def symmetry(atoms: Atoms) -> moyopy.MoyoDataset:
    """Space group, symmetry operations (in fractional coordinates of the cell of
    ``atoms``), site orbits and standardized cells of a crystal.
    """
    cell = moyopy.Cell(
        atoms.cell.array.tolist(),
        atoms.get_scaled_positions().tolist(),
        atoms.numbers.tolist(),
    )
    return moyopy.MoyoDataset(cell, symprec=0.01)


def conventional_cell(atoms: Atoms) -> Atoms:
    """The crystal in the conventional cell of its space group's standard setting."""
    cell = symmetry(atoms).std_cell
    return Atoms(
        cell.numbers, scaled_positions=cell.positions, cell=cell.basis, pbc=True
    )


def recut(atoms: Atoms, cell: np.ndarray) -> Atoms:
    """The same crystal in the same place, described in another of its periodic cells
    (rows: lattice vectors in Å).
    """
    to_old = cell @ np.linalg.inv(atoms.cell.array)
    corners = np.array(list(itertools.product((0, 1), repeat=3))) @ to_old
    limits = zip(np.floor(corners.min(0)) - 1, np.ceil(corners.max(0)) + 1, strict=True)
    repeats = np.array(list(itertools.product(*(np.arange(*ends) for ends in limits))))
    images = (atoms.get_scaled_positions()[:, None] + repeats).reshape(-1, 3)
    frac = images @ np.linalg.inv(to_old)
    inside = ((frac > -1e-6) & (frac < 1 - 1e-6)).all(axis=1)
    n_expected = len(atoms) * abs(np.linalg.det(to_old))
    if not math.isclose(inside.sum(), n_expected, rel_tol=1e-6):
        raise ValueError(f"{inside.sum()} atoms in a cell that holds {n_expected:.6f}")
    numbers = np.repeat(atoms.numbers, len(repeats))[inside]
    return Atoms(numbers, scaled_positions=frac[inside], cell=cell, pbc=True)


def primitive_lattice(atoms: Atoms) -> np.ndarray:
    """Rows: lattice vectors of a smallest periodic cell of a crystal in units of
    its own cell vectors, e.g. halves for a centered conventional cell.
    """
    # moyopy's transformation matrix holds the new basis vectors as columns
    return np.array(symmetry(atoms).prim_std_linear).T


def primitive_cell(atoms: Atoms) -> Atoms:
    """The crystal in a smallest periodic cell, spanned by its shortest vectors."""
    cell, _ = minkowski_reduce(primitive_lattice(atoms) @ atoms.cell.array)
    return recut(atoms, cell * np.sign(np.linalg.det(cell)))  # right-handed


def low_index_surfaces(atoms: Atoms) -> list[tuple[int, ...]]:
    """The two symmetry-distinct lattice planes with Miller indices up to 1 that are
    farthest apart, which are the most densely packed and usually the lowest in
    energy. In a centered cell the planes lie closer than the Miller indices say:
    the (100) planes of an fcc cell are half a lattice constant apart.
    """
    rotations = np.array(symmetry(atoms).operations.rotations)
    to_primitive = primitive_lattice(atoms)
    reciprocal = np.linalg.inv(atoms.cell.array)  # columns: reciprocal lattice vectors
    spacings: dict[tuple[int, ...], float] = {}
    seen: set[tuple[int, ...]] = {(0, 0, 0)}
    for plane in itertools.product((1, 0, -1), repeat=3):
        if plane in seen:
            continue
        # a slab has both (hkl) and (-h-k-l) as its faces, so they count as one
        images = np.array(plane) @ rotations
        seen |= set(map(tuple, np.vstack([images, -images]).tolist()))
        # indices in the primitive cell, where they are multiples of 1/2 or 1/3. As
        # whole numbers without common divisor they give the true spacing
        sixths = np.rint(6 * to_primitive @ plane).astype(int)
        divisor = math.gcd(*sixths.tolist()) / 6
        spacings[plane] = divisor / float(np.linalg.norm(reciprocal @ plane))
    return sorted(spacings, key=spacings.__getitem__, reverse=True)[:2]


def bond_dimensionality(atoms: Atoms) -> int:
    """Number of directions in which the bonded network of a crystal is infinite (the
    largest of its components): 3 for a framework, 2 for layers, 1 for chains, 0 for
    molecules. Atoms count as bonded up to 1.2 times the sum of their covalent radii.
    """
    # components of each dimensionality, over the ranges of that factor they persist in
    (n_components,) = (
        interval.h
        for interval in analyze_dimensionality(atoms, merge=False)
        if interval.a <= 1.2 < interval.b
    )
    return int(np.flatnonzero(n_components).max())


def materials_project_crystals(
    cache_path: str, known_formulas: set[str]
) -> pd.DataFrame:
    """Rows like those of ``bulk_library`` for the Materials Project crystals of
    ``materials_project_records`` made of ``MP_ELEMENTS``, with at most
    ``MP_MAX_CELL`` atoms in the conventional cell, a formula not in
    ``known_formulas`` and bonds that connect into layers or a framework (no
    molecular or chain crystals). Band gaps are PBE gaps.
    """
    rows = {}
    for record in materials_project_records(cache_path):
        structure = to_atoms(record["structure"])
        formula = reduced_formula(Counter(structure.symbols))
        if formula in known_formulas or not set(structure.symbols) <= MP_ELEMENTS:
            continue
        structure = conventional_cell(structure)
        if len(structure) > MP_MAX_CELL or bond_dimensionality(structure) < 2:
            continue
        known_formulas = known_formulas | {formula}
        rows[record["formula_pretty"]] = {
            "structure": structure,
            "formula": formula,
            "class": material_class(record["band_gap"], INSULATOR_GAP_PBE),
            "band_gap": record["band_gap"],
            "spacegroup": record["symmetry"]["symbol"],
            "surfaces": low_index_surfaces(structure),
            "source": record["material_id"],
        }
    return pd.DataFrame.from_dict(rows, orient="index")


def bulk_library(
    n_mp_crystals: int = 0, *, cache_path: str = "mp_crystals.json.gz"
) -> pd.DataFrame:
    """One row per crystal: its conventional cell as ``structure``, band gap, class,
    space group, low-energy surfaces, ``source`` and ``min_dist_ratio`` (see
    ``geometry_checks``).

    The crystals of ``CRYSTALS`` come first, with experimental band gaps and
    surfaces from the literature. ``n_mp_crystals`` more are picked from the
    Materials Project by farthest-point selection on atomic environments (see
    ``select_by_coverage``), in turns over metals, semiconductors and insulators, so
    each added crystal is the one least like those already in the library.
    """
    rows = {}
    for name, (spacegroup, cellpar, species, coords, gap, surfaces) in CRYSTALS.items():
        built = crystal(
            species, coords, spacegroup=spacegroup.replace("_", ""), cellpar=cellpar
        )
        # without the space group ase.spacegroup keeps in info and a per-atom array
        structure = Atoms(
            built.numbers, positions=built.positions, cell=built.cell, pbc=True
        )
        rows[name] = {
            "structure": structure,
            "formula": reduced_formula(Counter(structure.symbols)),
            "class": material_class(gap, INSULATOR_GAP),
            "band_gap": gap,
            "spacegroup": spacegroup,
            "surfaces": surfaces,
            "source": "curated",
        }
    library = pd.DataFrame.from_dict(rows, orient="index")
    if n_mp_crystals:
        pool = materials_project_crystals(cache_path, set(library.formula))
        library_envs = np.vstack([*map(unique_environments, library.structure)])
        pool_envs = [*map(unique_environments, pool.structure)]
        project, _ = fit_projection(np.vstack([library_envs, *pool_envs]))
        picks, _ = select_by_coverage(
            project(np.vstack(pool_envs)),
            np.repeat(np.arange(len(pool)), [*map(len, pool_envs)]),
            n_mp_crystals,
            covered=project(library_envs),
            groups=[
                np.flatnonzero(pool["class"] == cls)
                for cls in library["class"].unique()
            ],
        )
        library = pd.concat([library, pool.iloc[picks]])
    library["min_dist_ratio"] = [
        geometry_checks(structure)["min_dist_ratio"] for structure in library.structure
    ]
    return library


# === Geometry ===


def cell_heights(cell: np.ndarray) -> np.ndarray:
    """Distance in Å between each pair of opposite faces of a cell (rows: lattice
    vectors), in the order of the lattice vector that crosses them. Two lattice
    vectors give the distances between opposite sides of the mesh they span.
    """
    return 1 / np.linalg.norm(np.linalg.pinv(cell), axis=0)


def geometry_checks(atoms: Atoms) -> dict[str, float]:
    """Numbers every structure is filtered on.

    - ``n_atoms``: DFT cost.
    - ``min_dist_ratio``: smallest interatomic distance over the sum of the pair's
      covalent radii (Cordero 2008), about 1 for a bond and well below it for
      overlapping atoms.
    - ``min_cell_height``: smallest distance between opposite cell faces in Å, the
      shortest separation of an atom from its periodic image planes.
    """
    radii = covalent_radii[atoms.numbers]
    centers, neighbors, dists = neighbour_list("ijd", atoms, 2.4 * radii.max())
    ratios = dists / (radii[centers] + radii[neighbors])
    heights = cell_heights(atoms.cell.array)
    return {
        "n_atoms": len(atoms),
        "min_dist_ratio": float(ratios.min(initial=np.inf)),
        "min_cell_height": float(heights.min()),
    }


def perturbed(
    atoms: Atoms,
    rng: np.random.Generator,
    *,
    displacement_std: float,
    strain_std: float,
) -> Atoms:
    """Copy of atoms with Gaussian displacements (std in Å per Cartesian
    component) and a random symmetric cell strain (std per tensor component).
    """
    strain = rng.normal(scale=strain_std, size=(3, 3))
    strain = (strain + strain.T) / 2
    moved = atoms.copy()
    moved.set_cell(atoms.cell.array @ (np.eye(3) + strain), scale_atoms=True)
    moved.positions += rng.normal(scale=displacement_std, size=(len(atoms), 3))
    return moved


# === Atomic environments ===

# group of each element, where the f-block counts as group 3 (element_data.column
# numbers it along the block instead)
ELEMENT_GROUPS = element_data.column.mask(
    element_data.category.isin(["lanthanide", "actinide"]), 3
)
# weights that tell elements apart in the neighbor density (rows: elements), each
# scaled to about [0, 1]: 1 (plain density), electronegativity, period and group
ELEMENT_WEIGHTS = np.column_stack(
    [
        np.ones(len(element_data)),
        element_data.electronegativity / 4,
        element_data.period / 7,
        ELEMENT_GROUPS / 18,
    ]
)


def environment_descriptors(atoms: Atoms) -> np.ndarray:
    """Rotation-invariant descriptor of each atom's surroundings within 5.5 Å, one
    row per atom.

    The neighbor density is expanded in Gaussian radial shells times spherical
    harmonics, once per element weight (see ``ELEMENT_WEIGHTS``), as in SOAP. The
    features are the norms over m of the expansion coefficients of each (l, radial
    shell, element weight), followed by the central atom's element weights.
    """
    r_cut = 5.5
    centers, neighbors, dists, vecs = neighbour_list("ijdD", atoms, r_cut)
    shells = np.linspace(1, r_cut, 6)
    radial = np.exp(-0.5 * ((dists[:, None] - shells) / (shells[1] - shells[0])) ** 2)
    radial *= 0.5 * (1 + np.cos(np.pi * dists / r_cut))[:, None]  # smooth cutoff
    weights = ELEMENT_WEIGHTS[atoms.numbers - 1]
    # (n_pairs, n_shells * n_weights) radial-chemical basis values of each neighbor
    basis = (radial[:, :, None] * weights[neighbors][:, None]).reshape(len(dists), -1)
    sum_neighbors = csr_matrix(
        (np.ones(len(dists)), (centers, np.arange(len(dists)))),
        shape=(len(atoms), len(dists)),
    )
    polar = np.arccos(np.clip(vecs[:, 2] / dists, -1, 1))
    azimuth = np.arctan2(vecs[:, 1], vecs[:, 0])
    features = []
    for degree in range(4):
        power = np.zeros((len(atoms), basis.shape[1]))
        for order in range(degree + 1):
            harmonic = sph_harm_y(degree, order, polar, azimuth)
            coefficients = sum_neighbors @ (basis * harmonic[:, None])
            # orders m and -m have the same norm
            power += (2 if order else 1) * np.abs(coefficients) ** 2
        features.append(np.sqrt(power))
    return np.hstack([*features, weights[:, 1:]])


def unique_environments(atoms: Atoms) -> np.ndarray:
    """Descriptors of the distinct atomic environments of a structure: atoms that
    symmetry maps onto each other share one.
    """
    return np.unique(environment_descriptors(atoms).round(2), axis=0)


def fit_projection(
    features: np.ndarray, *, n_components: int = 16
) -> tuple[Callable[[np.ndarray], np.ndarray], np.ndarray]:
    """Fit z-scoring and a principal component analysis on descriptors.

    Returns:
        The function that projects any descriptors on the leading components and
        the fraction of the variance each of those components explains.
    """
    mean, spread = features.mean(axis=0), features.std(axis=0)
    spread[spread == 0] = 1
    scaled = (features - mean) / spread
    variances, components = np.linalg.eigh(scaled.T @ scaled / len(scaled))
    order = np.argsort(variances)[::-1][:n_components]
    axes = components[:, order]
    return (
        lambda descriptors: ((descriptors - mean) / spread) @ axes,
        variances[order] / variances.sum(),
    )


def nearest_distance(points: np.ndarray, reference: np.ndarray) -> np.ndarray:
    """Euclidean distance of each point to its nearest reference point."""
    return KDTree(reference).query(points, workers=-1)[0]


def select_by_coverage(
    envs: np.ndarray,
    owners: np.ndarray,
    n_select: int,
    *,
    covered: np.ndarray,
    groups: Sequence[np.ndarray],
) -> tuple[list[int], list[float]]:
    """Greedy farthest-point selection of structures by the atomic environments
    they add.

    Each step picks the structure owning the environment farthest (in descriptor
    space) from everything covered so far, then marks all of its environments as
    covered. Starting from ``covered`` (e.g. the environments of the perfect crystals)
    keeps the budget for what is new. The steps take turns
    picking from one of ``groups`` each, so every group (e.g. the structures holding
    one crystal) gets picks however close its environments are to another group's,
    while coverage is shared across groups.

    Args:
        envs: (n_envs, dim) descriptors of all candidate atoms.
        owners: Index of the structure each environment belongs to.
        n_select: Number of structures to pick.
        covered: (n_covered, dim) descriptors that count as covered from the start.
        groups: Index arrays of the structures eligible on each group's turn.

    Returns:
        The picked structure indices in pick order, and for each pick the distance
        of its farthest environment from the coverage before it, a radius that
        shrinks as the selection saturates.
    """
    groups = list(groups)
    gaps = nearest_distance(envs, covered)  # each env's distance to the coverage
    picks: list[int] = []
    radii: list[float] = []
    turn = 0
    while len(picks) < n_select and groups:
        turn %= len(groups)
        open_gaps = np.where(np.isin(owners, groups[turn]), gaps, 0)
        farthest = int(open_gaps.argmax())
        # the group is covered, up to the round-off of projecting equal descriptors
        if open_gaps[farthest] < 1e-6:
            del groups[turn]
            continue
        turn += 1
        pick = int(owners[farthest])
        picks.append(pick)
        radii.append(float(gaps[farthest]))
        gaps = np.minimum(gaps, nearest_distance(envs, envs[owners == pick]))
    return picks, radii


# === MLIP screen ===


def mlip_screen(structures: Iterable[Atoms], calculator: Calculator) -> pd.DataFrame:
    """Energy per atom (eV) and largest force norm ``f_max`` (eV/Å) of each structure
    from any ASE calculator. The forces go into the structures' ``force_mlip`` array.
    """
    rows = []
    for structure in structures:
        energy = calculator.get_potential_energy(structure)
        forces = calculator.get_forces(structure)
        structure.set_array("force_mlip", forces)
        f_max = np.linalg.norm(forces, axis=1).max()
        rows.append({"energy_per_atom": energy / len(structure), "f_max": f_max})
    return pd.DataFrame(rows)


def relax(structure: Atoms, calculator: Calculator, *, max_steps: int) -> dict:
    """Move atoms down the MLIP energy surface at fixed cell: L-BFGS steps of at
    most 0.1 Å per atom until the largest force is below 1 eV/Å or ``max_steps`` are
    taken. Enough to pull crowded atoms apart, not a converged relaxation.

    Returns:
        The ``relaxed`` copy, the largest force in eV/Å before and after
        (``f_max_built``, ``f_max_relaxed``), ``relax_steps`` taken and the distance
        in Å of the atom that moved farthest (``max_moved``).
    """
    atoms = structure.copy()
    atoms.calc = calculator
    f_max_built = np.linalg.norm(atoms.get_forces(), axis=1).max()
    optimizer = LBFGS(atoms, logfile=None, maxstep=0.1)
    optimizer.run(fmax=1, steps=max_steps)
    f_max_relaxed = np.linalg.norm(atoms.get_forces(), axis=1).max()
    atoms.calc = None
    moved = np.linalg.norm(atoms.positions - structure.positions, axis=1)
    return {
        "relaxed": atoms,
        "f_max_built": f_max_built,
        "f_max_relaxed": f_max_relaxed,
        "relax_steps": optimizer.nsteps,
        "max_moved": moved.max(),
    }


# === Explorer and export ===


def explorer(
    dataset: pd.DataFrame,
    project: Callable[[np.ndarray], np.ndarray],
    *,
    color: str,
    tooltip_keys: list[str],
) -> mv.widgets.StructureExplorerWidget:
    """Scatter plot linked to a structure viewer, with one point per structure (at
    most 1000, drawn at random) at the mean of its atoms' environments in the
    ``project`` space, reduced to two principal components. The columns ``color`` and
    ``tooltip_keys`` of ``dataset`` set each point's series and tooltip.
    """
    shown = dataset.sample(n=min(len(dataset), 1000), random_state=0)
    shown = shown.sort_index().reset_index(drop=True)
    mean_envs = np.array(
        [
            project(environment_descriptors(atoms)).mean(axis=0)
            for atoms in shown.structure
        ]
    )
    map_points = fit_projection(mean_envs, n_components=2)[0](mean_envs)
    series = [
        {
            "label": label,
            "x": map_points[group.index, 0],
            "y": map_points[group.index, 1],
            "point_ids": group.index,
            "metadata": group[tooltip_keys].round(3),
        }
        for label, group in shown.groupby(color)
    ]
    return mv.structure_explorer(
        shown.structure,
        series,
        show_elements=True,
        x_axis={"label": "Mean environment, component 1"},
        y_axis={"label": "Mean environment, component 2"},
    )


def write_extxyz(path: str, structures: Iterable[Atoms], info: pd.DataFrame) -> None:
    """Write structures to an extended XYZ file, each with its row of ``info`` as
    metadata next to its per-atom arrays.
    """
    frames = [structure.copy() for structure in structures]
    for frame, metadata in zip(frames, info.to_dict("records"), strict=True):
        frame.info = metadata
    ase.io.write(path, frames, format="extxyz")
