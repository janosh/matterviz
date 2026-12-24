"""Machinery of the crystal defect notebook ``defects.py``: a library of bulk
crystals, geometry checks, descriptors of atomic environments, coverage-driven
selection, MLIP screening and export. Structures are ASE ``Atoms`` throughout, with
per-atom data in ``atoms.arrays``.
"""

from __future__ import annotations

import itertools
import math
import os
from typing import TYPE_CHECKING, Any

import ase.io
import moyopy
import numpy as np
import pandas as pd
from ase import Atoms
from ase.data import covalent_radii
from ase.geometry import get_distances, minkowski_reduce
from ase.optimize import LBFGS
from ase.spacegroup import crystal
from matscipy.neighbours import neighbour_list
from scipy.sparse import csr_matrix
from scipy.spatial import KDTree
from scipy.special import sph_harm_y

import matterviz as mv
from matterviz.utils import element_data


if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Sequence

    from ase.calculators.calculator import Calculator


# === Bulk crystal library ===

INSULATOR_GAP = 4.0  # eV: experimental gaps from here on count as insulators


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
# Wyckoff representatives, experimental band gap in eV, planes it slips or faults on).
# The gaps of YN (HSE) and BaC2 (PBE) are calculated, as is the C-C distance of BaC2
# (relaxed with MatterSim).
# Lattice parameters are room-temperature experimental values (CsPbBr3: its cubic phase
# above 130 °C). Before DFT, swap in cells relaxed with the functional in use so
# defects carry no spurious strain.
# ruff: disable[line-too-long]
CRYSTALS: dict[str, tuple[str, tuple, list[str], list[list[float]], float, list]] = {
    # fcc, bcc and hcp metals
    "Al": ("Fm-3m", cubic(4.050), ["Al"], [[0, 0, 0]], 0, [(1, 1, 1), (1, 0, 0)]),
    "Cu": ("Fm-3m", cubic(3.615), ["Cu"], [[0, 0, 0]], 0, [(1, 1, 1), (1, 0, 0)]),
    "Ag": ("Fm-3m", cubic(4.086), ["Ag"], [[0, 0, 0]], 0, [(1, 1, 1), (1, 0, 0)]),
    "Au": ("Fm-3m", cubic(4.078), ["Au"], [[0, 0, 0]], 0, [(1, 1, 1), (1, 0, 0)]),
    "Ni": ("Fm-3m", cubic(3.524), ["Ni"], [[0, 0, 0]], 0, [(1, 1, 1), (1, 0, 0)]),
    "Pt": ("Fm-3m", cubic(3.924), ["Pt"], [[0, 0, 0]], 0, [(1, 1, 1), (1, 0, 0)]),
    "Li": ("Im-3m", cubic(3.510), ["Li"], [[0, 0, 0]], 0, [(1, 1, 0), (1, 1, 2)]),
    "Fe": ("Im-3m", cubic(2.866), ["Fe"], [[0, 0, 0]], 0, [(1, 1, 0), (1, 1, 2)]),
    "Mo": ("Im-3m", cubic(3.147), ["Mo"], [[0, 0, 0]], 0, [(1, 1, 0), (1, 1, 2)]),
    "W": ("Im-3m", cubic(3.165), ["W"], [[0, 0, 0]], 0, [(1, 1, 0), (1, 1, 2)]),
    "Ti": ("P6_3/mmc", hexagonal(2.951, 4.684), ["Ti"], [[third, two_thirds, 0.25]], 0, [(0, 0, 1), (1, 0, 0)]),
    "Mg": ("P6_3/mmc", hexagonal(3.209, 5.211), ["Mg"], [[third, two_thirds, 0.25]], 0, [(0, 0, 1), (1, 0, 0)]),
    "Co": ("P6_3/mmc", hexagonal(2.507, 4.069), ["Co"], [[third, two_thirds, 0.25]], 0, [(0, 0, 1), (1, 0, 0)]),
    # metallic compounds: nitride and silicide contacts, dicarbides, oxide electrode,
    # semimetal
    "TiN": ("Fm-3m", cubic(4.240), ["Ti", "N"], [[0, 0, 0], [0.5, 0.5, 0.5]], 0, [(1, 1, 0), (1, 1, 1)]),
    "LaC2": ("I4/mmm", tetragonal(3.937, 6.580), ["La", "C"], [[0, 0, 0], [0, 0, 0.4010]], 0, []),
    "YC2": ("I4/mmm", tetragonal(3.677, 6.188), ["Y", "C"], [[0, 0, 0], [0, 0, 0.3970]], 0, []),
    "CoSi2": ("Fm-3m", cubic(5.364), ["Co", "Si"], [[0, 0, 0], [0.25, 0.25, 0.25]], 0, [(1, 0, 0), (1, 1, 1)]),
    "RuO2": ("P4_2/mnm", tetragonal(4.492, 3.107), ["Ru", "O"], [[0, 0, 0], [0.3058, 0.3058, 0]], 0, [(1, 0, 1), (1, 1, 0)]),
    "graphite": ("P6_3/mmc", hexagonal(2.461, 6.708), ["C", "C"], [[0, 0, 0.25], [third, two_thirds, 0.25]], 0, [(0, 0, 1)]),
    # semiconductors: diamond, zincblende, wurtzite, rocksalt
    "Si": ("Fd-3m", cubic(5.431), ["Si"], [[0, 0, 0]], 1.12, [(1, 1, 1), (1, 0, 0)]),
    "Ge": ("Fd-3m", cubic(5.658), ["Ge"], [[0, 0, 0]], 0.66, [(1, 1, 1), (1, 0, 0)]),
    "GaAs": ("F-43m", cubic(5.653), ["Ga", "As"], [[0, 0, 0], [0.25, 0.25, 0.25]], 1.42, [(1, 1, 1), (1, 1, 0)]),
    "InP": ("F-43m", cubic(5.869), ["In", "P"], [[0, 0, 0], [0.25, 0.25, 0.25]], 1.34, [(1, 1, 1), (1, 1, 0)]),
    "SiC": ("F-43m", cubic(4.360), ["Si", "C"], [[0, 0, 0], [0.25, 0.25, 0.25]], 2.36, [(1, 1, 1), (1, 1, 0)]),
    "CdTe": ("F-43m", cubic(6.482), ["Cd", "Te"], [[0, 0, 0], [0.25, 0.25, 0.25]], 1.5, [(1, 1, 1), (1, 1, 0)]),
    "GaN": ("P6_3mc", hexagonal(3.189, 5.185), ["Ga", "N"], [[third, two_thirds, 0], [third, two_thirds, 0.377]], 3.4, [(0, 0, 1), (1, 1, 0)]),
    "ZnO": ("P6_3mc", hexagonal(3.250, 5.207), ["Zn", "O"], [[third, two_thirds, 0], [third, two_thirds, 0.382]], 3.37, [(0, 0, 1), (1, 1, 0)]),
    "PbS": ("Fm-3m", cubic(5.936), ["Pb", "S"], [[0, 0, 0], [0.5, 0.5, 0.5]], 0.41, [(1, 1, 0), (1, 0, 0)]),
    "ScN": ("Fm-3m", cubic(4.501), ["Sc", "N"], [[0, 0, 0], [0.5, 0.5, 0.5]], 0.9, [(1, 1, 0), (1, 1, 1)]),
    "YN": ("Fm-3m", cubic(4.894), ["Y", "N"], [[0, 0, 0], [0.5, 0.5, 0.5]], 1.08, [(1, 1, 0), (1, 1, 1)]),
    "LaN": ("Fm-3m", cubic(5.301), ["La", "N"], [[0, 0, 0], [0.5, 0.5, 0.5]], 0.82, [(1, 1, 0), (1, 1, 1)]),
    # semiconductors: oxides, dicarbide, layered and perovskite compounds
    "BaC2": ("I4/mmm", tetragonal(4.360, 7.177), ["Ba", "C"], [[0, 0, 0], [0, 0, 0.4119]], 2.2, []),
    "TiO2": ("P4_2/mnm", tetragonal(4.594, 2.959), ["Ti", "O"], [[0, 0, 0], [0.305, 0.305, 0]], 3.0, [(1, 0, 1), (1, 1, 0)]),
    "SrTiO3": ("Pm-3m", cubic(3.905), ["Sr", "Ti", "O"], [[0, 0, 0], [0.5, 0.5, 0.5], [0.5, 0.5, 0]], 3.2, [(1, 1, 0), (1, 0, 0)]),
    "Cu2O": ("Pn-3m", cubic(4.270), ["Cu", "O"], [[0.25, 0.25, 0.25], [0, 0, 0]], 2.17, [(1, 0, 0), (1, 1, 1)]),
    "Fe2O3": ("R-3c", hexagonal(5.035, 13.750), ["Fe", "O"], [[0, 0, 0.3553], [0.3059, 0, 0.25]], 2.2, [(0, 0, 1), (1, 1, 0)]),
    "MoS2": ("P6_3/mmc", hexagonal(3.160, 12.295), ["Mo", "S"], [[third, two_thirds, 0.25], [third, two_thirds, 0.621]], 1.29, [(0, 0, 1)]),
    "LiCoO2": ("R-3m", hexagonal(2.816, 14.050), ["Li", "Co", "O"], [[0, 0, 0.5], [0, 0, 0], [0, 0, 0.26]], 2.7, [(0, 0, 1)]),
    "CsPbBr3": ("Pm-3m", cubic(5.874), ["Cs", "Pb", "Br"], [[0, 0, 0], [0.5, 0.5, 0.5], [0.5, 0.5, 0]], 2.3, [(1, 1, 0), (1, 0, 0)]),
    # insulators: rocksalt, (anti)fluorite, diamond, layered and wurtzite
    "MgO": ("Fm-3m", cubic(4.212), ["Mg", "O"], [[0, 0, 0], [0.5, 0.5, 0.5]], 7.8, [(1, 1, 0), (1, 0, 0)]),
    "LiF": ("Fm-3m", cubic(4.027), ["Li", "F"], [[0, 0, 0], [0.5, 0.5, 0.5]], 13.6, [(1, 1, 0), (1, 0, 0)]),
    "NaCl": ("Fm-3m", cubic(5.640), ["Na", "Cl"], [[0, 0, 0], [0.5, 0.5, 0.5]], 8.7, [(1, 1, 0), (1, 0, 0)]),
    "CaF2": ("Fm-3m", cubic(5.463), ["Ca", "F"], [[0, 0, 0], [0.25, 0.25, 0.25]], 12.1, [(1, 0, 0), (1, 1, 1)]),
    "Li2O": ("Fm-3m", cubic(4.619), ["O", "Li"], [[0, 0, 0], [0.25, 0.25, 0.25]], 8.0, [(1, 1, 0), (1, 1, 1)]),
    "diamond": ("Fd-3m", cubic(3.567), ["C"], [[0, 0, 0]], 5.47, [(1, 1, 1), (1, 0, 0)]),
    "BN": ("P6_3/mmc", hexagonal(2.504, 6.661), ["B", "N"], [[third, two_thirds, 0.25], [two_thirds, third, 0.25]], 6.0, [(0, 0, 1)]),
    "AlN": ("P6_3mc", hexagonal(3.112, 4.982), ["Al", "N"], [[third, two_thirds, 0], [third, two_thirds, 0.382]], 6.2, [(0, 0, 1), (1, 1, 0)]),
    # insulators: corundum, quartz, baddeleyite, beta silicon nitride
    "Al2O3": ("R-3c", hexagonal(4.759, 12.991), ["Al", "O"], [[0, 0, 0.3522], [0.3064, 0, 0.25]], 8.8, [(0, 0, 1), (1, 1, 0)]),
    "SiO2": ("P3_221", hexagonal(4.913, 5.405), ["Si", "O"], [[0.4697, 0, two_thirds], [0.4135, 0.2669, 0.7858]], 9.0, [(0, 0, 1), (1, 0, 0)]),
    "HfO2": ("P2_1/c", (5.117, 5.175, 5.292, 90, 99.22, 90), ["Hf", "O", "O"], [[0.276, 0.040, 0.208], [0.074, 0.332, 0.347], [0.449, 0.758, 0.480]], 5.8, [(0, 0, 1), (1, 0, 0)]),
    "Si3N4": ("P6_3/m", hexagonal(7.606, 2.909), ["Si", "N", "N"], [[0.1733, 0.7694, 0.25], [0.3323, 0.0314, 0.25], [third, two_thirds, 0.25]], 5.0, [(1, 0, 0), (0, 0, 1)]),
}  # fmt: skip
# ruff: enable[line-too-long]


def symmetry(atoms: Atoms, *, symprec: float = 0.01) -> moyopy.MoyoDataset:
    """Space group, symmetry operations (in fractional coordinates of the cell of
    ``atoms``), site orbits and standardized cells of a crystal. Atoms within
    ``symprec`` Å of each other count as mapped onto each other.
    """
    cell = moyopy.Cell(
        atoms.cell.array.tolist(),
        atoms.get_scaled_positions().tolist(),
        atoms.numbers.tolist(),
    )
    return moyopy.MoyoDataset(cell, symprec=symprec)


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


def bulk_library() -> pd.DataFrame:
    """One row per crystal of ``CRYSTALS``: its conventional cell as ``structure``,
    experimental band gap, class (metal, semiconductor or insulator), space group,
    ``fault_planes``, ``bond`` (its shortest interatomic distance in Å) and
    ``min_dist_ratio`` (see ``geometry_checks``).
    """
    rows = {}
    for name, (spacegroup, cellpar, species, coords, gap, planes) in CRYSTALS.items():
        built = crystal(
            species, coords, spacegroup=spacegroup.replace("_", ""), cellpar=cellpar
        )
        # without the space group ase.spacegroup keeps in info and a per-atom array
        structure = Atoms(
            built.numbers, positions=built.positions, cell=built.cell, pbc=True
        )
        insulating = "insulator" if gap >= INSULATOR_GAP else "semiconductor"
        rows[name] = {
            "structure": structure,
            "class": insulating if gap else "metal",
            "band_gap": gap,
            "spacegroup": spacegroup,
            "fault_planes": planes,
            "bond": neighbour_list("d", structure, 4.0).min(),
            "min_dist_ratio": geometry_checks(structure)["min_dist_ratio"],
        }
    return pd.DataFrame.from_dict(rows, orient="index")


# === Geometry ===


def cell_heights(cell: np.ndarray) -> np.ndarray:
    """Distance in Å between each pair of opposite faces of a cell (rows: lattice
    vectors), in the order of the lattice vector that crosses them. Two lattice
    vectors give the distances between opposite sides of the mesh they span.
    """
    return 1 / np.linalg.norm(np.linalg.pinv(cell), axis=0)


def isotropy(cell: np.ndarray) -> float:
    """Distance between nearest periodic images of a cell (rows: lattice vectors)
    over the edge of a cube of its volume: 1 for a cube, 1.12 for the fcc primitive
    cell, which no cell beats, and less the flatter or longer the cell.
    """
    reduced, _ = minkowski_reduce(cell)  # holds a shortest lattice vector
    shortest = np.linalg.norm(reduced, axis=1).min()
    return float(shortest / abs(np.linalg.det(cell)) ** (1 / 3))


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
    component) and a random symmetric cell strain (std of its diagonal components).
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
    most 0.1 Å per atom until the largest force is below 0.1 eV/Å or ``max_steps`` are
    taken.

    Returns:
        The ``relaxed`` copy, whose ``moved`` array is the distance in Å each atom
        moved, the largest force in eV/Å before and after (``f_max_built``,
        ``f_max_relaxed``), ``relax_steps`` taken and the largest of the distances
        moved (``max_moved``).
    """
    atoms = structure.copy()
    atoms.calc = calculator
    f_max_built = np.linalg.norm(atoms.get_forces(), axis=1).max()
    optimizer = LBFGS(atoms, logfile=None, maxstep=0.1)
    optimizer.run(fmax=0.1, steps=max_steps)
    f_max_relaxed = np.linalg.norm(atoms.get_forces(), axis=1).max()
    atoms.calc = None
    moved = np.linalg.norm(atoms.positions - structure.positions, axis=1)
    atoms.set_array("moved", moved)
    return {
        "relaxed": atoms,
        "f_max_built": f_max_built,
        "f_max_relaxed": f_max_relaxed,
        "relax_steps": optimizer.nsteps,
        "max_moved": moved.max(),
    }


# === Relaxed defects ===


def site_occupancy(atoms: Atoms, pristine: Atoms) -> dict[str, int]:
    """Point defects of a structure counted against the perfect supercell it was
    made from (Wigner-Seitz analysis): each atom goes to the site of ``pristine``
    nearest to it, in fractional coordinates, so a strained cell compares too. Empty
    sites are ``vacancies``, every atom past the first on a site is one of the
    ``interstitials`` and sites without an atom of their own element are
    ``substitutions``.
    """
    positions = atoms.get_scaled_positions() @ pristine.cell.array
    _, dists = get_distances(
        positions, pristine.positions, cell=pristine.cell, pbc=True
    )
    sites = dists.argmin(axis=1)
    is_own = atoms.numbers == pristine.numbers[sites]
    n_atoms = np.bincount(sites, minlength=len(pristine))
    n_own = np.bincount(sites[is_own], minlength=len(pristine))
    return {
        "vacancies": int((n_atoms == 0).sum()),
        "interstitials": int((n_atoms - 1).clip(min=0).sum()),
        "substitutions": int(((n_atoms > 0) & (n_own == 0)).sum()),
    }


def matched_distance(atoms: Atoms, other: Atoms, pristine: Atoms) -> float:
    """How far apart in Å two defects made from the same perfect supercell are: the
    largest distance of an atom from the atom of ``other`` nearest to it, under the
    symmetry operation of ``pristine`` that brings the two closest. 0 for the same
    defect built in two equivalent places, infinite if no operation pairs up all
    atoms one to one with atoms of their own element.
    """
    cell, operations = other.cell.array, symmetry(pristine).operations
    nearby = np.array(list(itertools.product((-1, 0, 1), repeat=3)))
    images = (other.get_scaled_positions() + nearby[:, None]).reshape(-1, 3) @ cell
    rotations = np.array(operations.rotations).transpose(0, 2, 1)
    translations = np.array(operations.translations)[:, None]
    mapped = atoms.get_scaled_positions() @ rotations + translations
    dists, nearest = KDTree(images).query((mapped % 1) @ cell, workers=-1)
    nearest %= len(other)
    is_pairing = (other.numbers[nearest] == atoms.numbers).all(axis=1) & (
        np.sort(nearest, axis=1) == np.arange(len(other))
    ).all(axis=1)
    return dists[is_pairing].max(axis=1).min(initial=np.inf)


def point_group(atoms: Atoms, *, symprec: float = 0.1) -> str:
    """Hermann-Mauguin symbol of the point group of a cell holding one defect: the
    symmetry of the crystal the defect keeps. The default ``symprec`` in Å is loose
    enough for a relaxed structure. It is the symmetry of the periodic cell, so a
    supercell less symmetric than its crystal lowers it.
    """
    number = symmetry(atoms, symprec=symprec).number
    return moyopy.SpaceGroupType(number).geometric_crystal_class


# === Explorer and export ===


def defect_centered(atoms: Atoms) -> Atoms:
    """Copy of a cell shifted so the atom nearest its defect (smallest ``defect_dist``)
    sits at the cell's center, which shows a defect built at a cell face whole instead
    of split over opposite faces.
    """
    nearest = atoms.positions[atoms.arrays["defect_dist"].argmin()]
    shifted = atoms.copy()
    shifted.translate(atoms.cell.array.sum(axis=0) / 2 - nearest)
    shifted.wrap()
    return shifted


# What tooltips, tables and legends call the columns and per-atom arrays (HTML, units
# in brackets)
LABELS = {
    "crystal": "Crystal",
    "defect": "Defect",
    "n_atoms": "N<sub>atoms</sub>",
    "novelty": "Novelty",
    "displacement_std": "Displacements (Å)",
    "charge": "Charge (e)",
    "f_max": "F<sub>max</sub> (eV/Å)",
    "f_max_built": "F<sub>max</sub> as built (eV/Å)",
    "f_max_relaxed": "F<sub>max</sub> relaxed (eV/Å)",
    "relax_steps": "Relaxation steps",
    "sites_built": "Sites as built",
    "sites": "Sites relaxed",
    "point_group_built": "Point group as built",
    "point_group": "Point group relaxed",
    "twin_dist": "Distance from its twin (Å)",
    "defect_dist": "Distance from the defect as built (Å)",
    "moved": "Distance moved (Å)",
    "force_mlip": "MLIP force (eV/Å)",
}


def defect_names(defects: pd.DataFrame) -> pd.Series:
    """HTML name of each defect from its ``kind``, ``label`` and ``host``, with the site
    after each underscore of the label and the numbers of the host as subscripts:
    vacancy v<sub>Al</sub> in Al<sub>2</sub>O<sub>3</sub>.
    """
    labels = defects.label.str.replace(r"_([A-Za-z0-9]+)", r"<sub>\1</sub>", regex=True)
    hosts = defects.host.str.replace(r"(\d+)", r"<sub>\1</sub>", regex=True)
    return defects.kind + " " + labels + " in " + hosts


def colored_by(key: str) -> dict[str, str]:
    """Viewer option that colors atoms by their per-atom array ``key``."""
    return {"mode": "property", "property_key": key, "label": LABELS[key]}


def explorer(
    dataset: pd.DataFrame,
    x: str,
    y: str,
    *,
    color: str,
    title: str,
    tooltip_keys: list[str],
    **kwargs: Any,
) -> mv.widgets.StructureExplorerWidget:
    """Scatter plot of the columns ``x`` and ``y`` of ``dataset`` linked to a structure
    viewer: clicking a point shows the structure of its row (at most 1000 rows, drawn
    at random). The column ``color`` sets each point's series. The column ``title``
    names each structure, in the corner of the viewer and at the top of its point's
    tooltip, which the columns ``tooltip_keys`` follow under their ``LABELS``.
    ``kwargs`` go to ``mv.structure_explorer`` (axis labels, ``ref_lines``,
    ``show_elements``, ``atom_color_config``, ...).
    """
    shown = dataset.sample(n=min(len(dataset), 1000), random_state=0)
    shown = shown.sort_index().reset_index(drop=True)
    tooltips = shown[[title, *tooltip_keys]].round(3).rename(columns=LABELS.__getitem__)
    series = [
        {
            "label": label,
            "x": group[x],
            "y": group[y],
            "point_ids": group.index,
            "metadata": tooltips.loc[group.index],
        }
        for label, group in shown.groupby(color)
    ]
    titles = shown[title].tolist()
    return mv.structure_explorer(shown.structure, series, titles=titles, **kwargs)


def write_extxyz(path: str, structures: Iterable[Atoms], info: pd.DataFrame) -> None:
    """Write structures to an extended XYZ file, each with its row of ``info`` as
    metadata next to its per-atom arrays. A path ending in ``.gz`` or ``.xz`` is
    compressed, and its folder is made if missing.
    """
    frames = [structure.copy() for structure in structures]
    for frame, metadata in zip(frames, info.to_dict("records"), strict=True):
        frame.info = metadata
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    ase.io.write(path, frames, format="extxyz")
