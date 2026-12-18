"""Tests for the helper modules of examples/crystal_defects."""

from __future__ import annotations

import gzip
import importlib
import json
import sys
from typing import TYPE_CHECKING

import ase.io
import numpy as np
import pandas as pd
import pytest
from ase import Atoms
from ase.calculators.emt import EMT
from ase.geometry import get_distances
from ase.spacegroup import crystal

from matterviz.interop import structure_dict
from tests.conftest import ROOT


if TYPE_CHECKING:
    from pathlib import Path

for module in ("matscipy", "moyopy", "requests"):  # what the examples need
    pytest.importorskip(module)
moyopy = importlib.import_module("moyopy")
neighbour_list = importlib.import_module("matscipy.neighbours").neighbour_list
sys.path.insert(0, f"{ROOT}/examples/crystal_defects")
curation = importlib.import_module("curation")
builders = importlib.import_module("defect_builders")

BULKS = curation.bulk_library()
AL, FE, SI, MGO = (BULKS.structure[name] for name in ("Al", "Fe", "Si", "MgO"))
A_AL, A_FE, A_SI = (cell.cell.lengths()[0] for cell in (AL, FE, SI))


def records_by_label(records: list[dict]) -> dict[str, Atoms]:
    """Structures of builder records by their label."""
    return {record["label"]: record["structure"] for record in records}


def periodic_distances(
    atoms: Atoms, points: np.ndarray, others: np.ndarray
) -> np.ndarray:
    """Distances (n_points, n_others) between positions in the cell of atoms."""
    return get_distances(points, others, cell=atoms.cell, pbc=True)[1]


def density(atoms: Atoms) -> float:
    """Atoms per Å³."""
    return len(atoms) / atoms.get_volume()


def environment_gap(
    atoms: Atoms, reference: Atoms, mask: np.ndarray | None = None
) -> float:
    """Largest distance of an atom's environment descriptor from the nearest one of
    the reference (largest absolute component), over the atoms in the mask.
    """
    descriptors = curation.environment_descriptors(atoms)
    if mask is not None:
        descriptors = descriptors[mask]
    others = curation.environment_descriptors(reference)
    return np.abs(descriptors[:, None] - others[None]).max(axis=-1).min(axis=1).max()


# === curation ===


def test_bulk_library() -> None:
    """Every crystal has the space group and band-gap class it is declared with."""
    assert BULKS["class"].value_counts().to_dict() == {
        "metal": 17,
        "semiconductor": 16,
        "insulator": 12,
    }
    found = {
        name: moyopy.SpaceGroupType(curation.symmetry(cell).number).hm_short
        for name, cell in BULKS.structure.items()
    }
    assert pd.Series(found).str.replace(" ", "").equals(BULKS.spacegroup)
    assert (BULKS.band_gap[BULKS["class"] == "metal"] == 0).all()
    assert BULKS.min_dist_ratio.between(0.8, 1.3).all()
    for cell in BULKS.structure:  # plain cells: nothing but atoms goes to the export
        assert set(cell.arrays) == {"numbers", "positions"}
        assert cell.pbc.all()
        assert not cell.info


@pytest.mark.parametrize(
    ("name", "n_atoms"), [("Al", 1), ("Fe", 1), ("Si", 2), ("Fe2O3", 10), ("HfO2", 12)]
)
def test_primitive_cell(name: str, n_atoms: int) -> None:
    """The primitive cell holds the same crystal in the same place as the cell it was
    reduced from, also with atoms a hair below the cell's faces.
    """
    for shift in (0, -1e-7):
        cell = BULKS.structure[name].copy()
        cell.positions += shift
        primitive = curation.primitive_cell(cell)
        assert len(primitive) == n_atoms
        assert np.linalg.det(primitive.cell.array) > 0
        assert density(primitive) == pytest.approx(density(cell), rel=1e-12)
        assert environment_gap(primitive, cell) < 1e-9
        gaps = periodic_distances(cell, primitive.positions, cell.positions)
        assert gaps.min(axis=1).max() < 1e-9
    with pytest.raises(ValueError, match="atoms in a cell that holds"):
        curation.recut(cell, 1.01 * cell.cell.array)


N2_CRYSTAL = Atoms("N2", positions=[[0, 0, 0], [1.1, 0, 0]], cell=[6, 6, 6], pbc=True)


@pytest.mark.parametrize(
    ("cell", "expected"),
    [
        (BULKS.structure["Cu"], 3),
        (BULKS.structure["SiO2"], 3),
        (BULKS.structure["graphite"], 2),
        (BULKS.structure["MoS2"], 2),
        (N2_CRYSTAL, 0),
    ],
)
def test_bond_dimensionality(cell: Atoms, expected: int) -> None:
    """Frameworks are bonded in 3 directions, layered crystals in 2, molecules in 0."""
    assert curation.bond_dimensionality(cell) == expected


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("Cu", [(1, 1, 1), (1, 0, 0)]),  # fcc: a/sqrt(3), a/2, not (100) at a
        ("GaAs", [(1, 1, 1), (1, 0, 0)]),  # no inversion: (-1-1-1) is the other face
        ("Fe", [(1, 1, 0), (1, 0, 0)]),  # bcc: a/sqrt(2), a/2
        ("CsPbBr3", [(1, 0, 0), (1, 1, 0)]),  # primitive cubic: a, a/sqrt(2)
        ("Mg", [(0, 0, 1), (1, 0, 0)]),  # hexagonal: c, sqrt(3)/2 a
    ],
)
def test_low_index_surfaces(name: str, expected: list[tuple]) -> None:
    """Symmetry-distinct planes are ranked by their true spacing, which centering
    reduces.
    """
    assert curation.low_index_surfaces(BULKS.structure[name]) == expected


def test_materials_project_library(tmp_path: Path) -> None:
    """Materials Project records extend the library; unsuitable ones are dropped."""
    assert {"P", "Bi"} <= curation.MP_ELEMENTS
    assert not curation.MP_ELEMENTS & {"Tc", "Pm", "Xe", "Po", "U"}

    def cubic(formula: str, spacegroup: int, edge: float, *coords: list) -> Atoms:
        cellpar = curation.cubic(edge)
        return crystal(formula, coords, spacegroup=spacegroup, cellpar=cellpar)

    crystals = {
        "KBr": (cubic("KBr", 225, 6.6, [0, 0, 0], [0.5] * 3), 4.4),
        "ZnTe": (cubic("ZnTe", 216, 6.1, [0, 0, 0], [0.25] * 3), 1.1),
        "Pd": (cubic("Pd", 225, 3.89, [0, 0, 0]), 0),
        "N2": (N2_CRYSTAL, 7.0),  # molecular
        "Xe": (cubic("Xe", 225, 6.2, [0, 0, 0]), 6.0),  # noble gas
        "Cu": (BULKS.structure["Cu"], 0),  # in the curated library
    }
    assert not {"KBr", "ZnTe", "Pd"} & set(BULKS.formula)
    records = [
        {
            "material_id": f"mp-{idx}",
            "formula_pretty": name,
            "structure": structure_dict(curation.primitive_cell(cell)),
            "band_gap": band_gap,
            "symmetry": {"symbol": "P1"},
        }
        for idx, (name, (cell, band_gap)) in enumerate(crystals.items())
    ]
    records.append(records[0] | {"material_id": "mp-9"})  # a second KBr
    cache_path = f"{tmp_path}/mp.json.gz"
    with gzip.open(cache_path, "wt") as file:
        json.dump(records, file)

    pool = curation.materials_project_crystals(cache_path, set(BULKS.formula))
    struct = structure_dict(MGO)
    struct["sites"][0]["species"].append({"element": "Na", "occu": 0.5})
    with pytest.raises(ValueError, match="too many values to unpack"):
        curation.to_atoms(struct)  # sites hold one element each
    assert pool["class"].to_dict() == {
        "KBr": "insulator",
        "ZnTe": "semiconductor",
        "Pd": "metal",
    }
    assert pool.source.tolist() == ["mp-0", "mp-1", "mp-2"]
    assert pool.structure.map(len).tolist() == [8, 8, 4]  # conventional cells
    assert pool.surfaces["KBr"] == [(1, 1, 1), (1, 0, 0)]

    library = curation.bulk_library(2, cache_path=cache_path)
    assert list(library.columns) == list(BULKS.columns)
    assert library.index[:45].tolist() == BULKS.index.tolist()
    assert (library.source[:45] == "curated").all()
    added = library.iloc[45:]
    assert len(added) == 2
    assert set(added.index) < set(pool.index)
    assert added["class"].nunique() == 2  # classes take turns


def test_geometry_checks() -> None:
    """Geometry checks of fcc Al match their closed forms, and a sheared cell keeps
    its face separations.
    """
    checks = curation.geometry_checks(AL)
    radius = 1.21  # Cordero covalent radius of Al in Å
    expected = {
        "n_atoms": 4,
        "min_dist_ratio": A_AL / np.sqrt(2) / (2 * radius),
        "min_cell_height": A_AL,
    }
    assert checks == pytest.approx(expected, rel=1e-12)

    sheared = AL.cell.array.copy()
    sheared[2] += [1.3, -0.7, 0]  # c tilted within the ab plane
    heights = curation.cell_heights(sheared)
    assert heights[2] == pytest.approx(A_AL)
    assert (heights[:2] < A_AL).all()
    # two lattice vectors: the widths of their mesh, whatever the third one does
    assert curation.cell_heights(sheared[:2]) == pytest.approx([A_AL, A_AL])
    hexagonal = BULKS.structure["Mg"].cell.array
    widths = curation.cell_heights(hexagonal[:2])
    assert widths == pytest.approx(curation.cell_heights(hexagonal)[:2], rel=1e-12)
    assert widths == pytest.approx([np.sqrt(0.75) * hexagonal[0, 0]] * 2, rel=1e-12)


def test_perturbed() -> None:
    """Displacements have the requested spread, strain changes the cell by about
    its size, per-atom arrays survive and the input stays as it was.
    """
    cell = AL * (4, 4, 4)
    cell.set_array("order", np.arange(len(cell)))
    before = cell.copy()
    rng = np.random.default_rng(seed=0)
    moved = curation.perturbed(cell, rng, displacement_std=0.05, strain_std=0)
    np.testing.assert_array_equal(moved.cell.array, cell.cell.array)
    assert (moved.positions - cell.positions).std() == pytest.approx(0.05, rel=0.1)
    np.testing.assert_array_equal(moved.arrays["order"], cell.arrays["order"])

    strained = curation.perturbed(cell, rng, displacement_std=0, strain_std=0.01)
    strain = strained.cell.array @ np.linalg.inv(cell.cell.array) - np.eye(3)
    assert 0.001 < abs(strain).max() < 0.05
    np.testing.assert_allclose(strain, strain.T, atol=1e-12)  # no rotation
    np.testing.assert_allclose(
        strained.get_scaled_positions(wrap=False),
        cell.get_scaled_positions(wrap=False),
        atol=1e-12,
    )
    assert cell == before


@pytest.mark.parametrize(
    "change", ["rotation", "translation", "permutation", "supercell"]
)
def test_environment_descriptors_invariance(change: str) -> None:
    """Descriptors do not change under rotation, translation, atom reordering or a
    change of periodic cell.
    """
    rng = np.random.default_rng(seed=1)
    cell = curation.perturbed(
        BULKS.structure["GaN"] * (2, 2, 1), rng, displacement_std=0.1, strain_std=0
    )
    reference = curation.environment_descriptors(cell)
    assert reference.shape == (len(cell), 99)
    other = cell.copy()
    if change == "rotation":
        rotation, _ = np.linalg.qr(rng.normal(size=(3, 3)))
        other.set_cell(cell.cell.array @ rotation, scale_atoms=True)
    elif change == "translation":  # past the cell's faces, without wrapping back
        other.positions += np.array([0.3, 0.6, 0.9]) @ cell.cell.array
    elif change == "permutation":
        order = rng.permutation(len(cell))
        other = cell[order]
        reference = reference[order]
    else:
        other = cell * (2, 1, 1)
    descriptors = curation.environment_descriptors(other)
    if change == "supercell":  # the same environments, each twice
        gaps = np.abs(descriptors[:, None] - reference[None]).max(axis=-1)
        assert gaps.min(axis=1).max() < 1e-10
        assert ((gaps < 1e-10).sum(axis=0) == 2).all()
    else:
        np.testing.assert_allclose(descriptors, reference, atol=1e-10)


def test_fit_projection() -> None:
    """The first component of stretched data carries its variance."""
    rng = np.random.default_rng(seed=0)
    features = rng.normal(size=(500, 3)) + np.outer(rng.normal(size=500), [5, 5, 0])
    project, explained = curation.fit_projection(features, n_components=2)
    assert explained[0] > 0.6 > explained[1]
    assert project(features).shape == (500, 2)
    np.testing.assert_allclose(project(features).mean(axis=0), 0, atol=1e-12)


def test_select_by_coverage() -> None:
    """Picks go to the structure with the farthest uncovered environment, groups
    take turns and the selection stops once everything is covered.
    """
    envs = np.array([[1.0], [2], [10], [20], [20.5]])
    owners = np.array([0, 0, 1, 2, 2])
    covered = np.array([[0.0]])
    picks, radii = curation.select_by_coverage(
        envs, owners, 2, covered=covered, groups=[np.arange(3)]
    )
    assert (picks, radii) == ([2, 1], [20.5, 10])  # env 10 is as far from 20 as from 0

    groups = [np.array([0]), np.array([1, 2])]
    picks, radii = curation.select_by_coverage(
        envs, owners, 5, covered=covered, groups=groups
    )
    # env 10 is 8 from env 2 once structure 0 is in; then nothing is left to cover
    assert (picks, radii) == ([0, 2, 1], [2, 18.5, 8])

    # a structure whose environments another pick holds already adds nothing
    envs = np.random.default_rng(seed=0).normal(size=(400, 16)) + 7
    owners = np.repeat(np.arange(4), 100)
    envs[200:300] = envs[:100][::-1]  # structure 2 holds those of structure 0
    picks, radii = curation.select_by_coverage(
        envs, owners, 4, covered=envs[300:] + 1e-9, groups=[np.arange(4)]
    )
    assert sorted(picks) in ([0, 1], [1, 2])  # structure 3 is covered from the start
    assert min(radii) > 1


def test_mlip_helpers() -> None:
    """With EMT as the calculator: forces vanish in fcc Cu and a relaxation lowers
    the largest force while keeping per-atom arrays. No structure keeps the calculator.
    """
    copper = BULKS.structure["Cu"].copy()
    double = copper * (2, 1, 1)
    screen = curation.mlip_screen([copper, double], EMT())
    assert screen.f_max.max() < 1e-6
    assert double.arrays["force_mlip"].shape == (8, 3)
    assert np.ptp(screen.energy_per_atom) < 1e-6
    assert copper.calc is None

    rng = np.random.default_rng(seed=0)
    rattled = curation.perturbed(
        copper * (2, 2, 2), rng, displacement_std=0.1, strain_std=0
    )
    rattled.set_array("order", np.arange(len(rattled)))
    before = rattled.copy()
    result = curation.relax(rattled, EMT(), max_steps=10)
    relaxed = result["relaxed"]
    assert result["f_max_built"] > 1 > result["f_max_relaxed"]
    for atoms, key in ((rattled, "f_max_built"), (relaxed, "f_max_relaxed")):
        found = curation.mlip_screen([atoms.copy()], EMT()).f_max[0]
        assert found == pytest.approx(result[key], rel=1e-9)
    assert 0 < result["relax_steps"] <= 10
    assert 0 < result["max_moved"] <= 0.1 * result["relax_steps"]
    np.testing.assert_array_equal(relaxed.arrays["order"], rattled.arrays["order"])
    np.testing.assert_array_equal(relaxed.cell.array, rattled.cell.array)
    assert relaxed.calc is None
    assert rattled.calc is None
    assert rattled == before


def test_explorer() -> None:
    """Each point of the explorer selects the structure it was computed from."""
    cells = [AL, MGO, FE, SI]
    dataset = pd.DataFrame(
        {"structure": cells, "family": ["metal", "oxide", "metal", "other"]}
    )
    dataset["n_atoms"] = [4, 8, 2, 8]
    envs = np.vstack(list(map(curation.environment_descriptors, cells)))
    project, _ = curation.fit_projection(envs)
    widget = curation.explorer(
        dataset, project, color="family", tooltip_keys=["n_atoms"]
    )
    points = {srs["label"]: srs["point_ids"] for srs in widget.series}
    assert points == {"metal": [0, 2], "oxide": [1], "other": [3]}


def test_write_extxyz(tmp_path: Path) -> None:
    """Metadata and per-atom arrays come back from the extended XYZ file."""
    cells = [AL.copy(), MGO.copy()]
    for cell in cells:
        cell.set_array("defect_dist", np.arange(len(cell), dtype=float))
    info = pd.DataFrame({"host": ["Al", "MgO"], "f_max": [0.5, 1.5]})
    path = f"{tmp_path}/cells.extxyz"
    curation.write_extxyz(path, cells, info)
    assert not cells[0].info  # the metadata goes to the file, not to the input
    frames = ase.io.read(path, index=":")
    assert [frame.info["host"] for frame in frames] == ["Al", "MgO"]
    assert [frame.info["f_max"] for frame in frames] == [0.5, 1.5]
    assert [len(frame) for frame in frames] == [4, 8]
    per_atom = [frame.arrays["defect_dist"] for frame in frames]
    np.testing.assert_allclose(per_atom[1], np.arange(8))


# === defect_builders ===


@pytest.mark.parametrize(
    ("name", "max_atoms", "n_atoms", "min_height"),
    [
        ("Al", 200, 108, 3 * 4.05),  # 3x3x3 conventional beat 5x5x5 primitive cells
        ("Fe", 200, 125, 5 * 2.866 / np.sqrt(2)),  # 5x5x5 primitive beat 4x4x4
        ("HfO2", 200, 96, 2 * 5.117 * np.sin(np.radians(99.22))),
        # too tight a budget for 10 Å: the smallest of the thickest cells that fit
        ("Al", 20, 8, 2 * 4.05 / np.sqrt(3)),
        ("graphite", 199, 128, 4 * 2.461 * np.sqrt(3) / 2),  # 5x4x2 is no thicker
    ],
)
def test_supercell(name: str, max_atoms: int, n_atoms: int, min_height: float) -> None:
    """Supercells are the smallest with 10 Å between opposite faces, or the thickest
    that fit.
    """
    cell = builders.supercell(BULKS.structure[name], max_atoms=max_atoms)
    heights = curation.cell_heights(cell.cell.array)
    assert (len(cell), heights.min()) == (n_atoms, pytest.approx(min_height))


@pytest.mark.parametrize(
    ("symbol", "expected"),
    [
        ("Si", {"C", "Ge", "Al", "P"}),
        ("O", {"N", "F", "S"}),
        ("Fe", {"Mn", "Co", "Ru"}),
        ("Li", {"Na", "Be"}),  # no hydrogen
        ("Cs", {"Rb", "Ba"}),  # no francium
        ("Br", {"Cl", "I", "Se"}),  # no krypton
        ("Ce", {"Y", "Ba", "Hf"}),  # the f-block counts as group 3
        ("Hf", {"Zr", "Ta"}),  # no lanthanoid as a substituent
    ],
)
def test_dopants(symbol: str, expected: set[str]) -> None:
    """Dopants are the periodic-table neighbors of an element."""
    assert set(builders.dopants(symbol)) == expected


@pytest.mark.parametrize(
    ("cell", "radii"),
    [
        (AL, [A_AL / 2, A_AL * np.sqrt(3) / 4]),  # octahedral, tetrahedral
        (FE, [A_FE * np.sqrt(5) / 4, A_FE / 2]),  # tetrahedral, octahedral
        (SI, [A_SI * np.sqrt(3) / 4, A_SI * np.sqrt(11) / 8]),  # tetrahedral, hexagonal
    ],
)
def test_void_sites(cell: Atoms, radii: list[float]) -> None:
    """The largest voids of fcc, bcc and diamond are the textbook interstitial
    sites with all their symmetry images, whatever the atom order.
    """
    voids = builders.void_sites(cell)
    assert len(voids) == 2
    for images, radius in zip(voids, radii, strict=True):
        from_atoms = periodic_distances(cell, images, cell.positions).min(axis=1)
        np.testing.assert_allclose(from_atoms, radius, rtol=1e-9)
    for images, others in zip(voids, builders.void_sites(cell[::-1]), strict=True):
        np.testing.assert_allclose(images[0], others[0], atol=1e-9)


@pytest.mark.parametrize(
    ("counts", "formula_unit", "expected"),
    [
        ({"Mg": 4, "O": 4}, {"Mg": 1, "O": 1}, 0),
        ({"Mg": 3, "O": 4}, {"Mg": 1, "O": 1}, 1),
        ({"Mg": 3, "O": 4, "Ca": 1}, {"Mg": 1, "O": 1}, 2),  # one missing, one foreign
        ({"Al": 7, "O": 12}, {"Al": 2, "O": 3}, 1),
        ({"Al": 6, "O": 9}, {"Al": 2, "O": 3}, 0),
        ({"Si": 7}, {"Si": 1}, 0),
    ],
)
def test_off_stoichiometry(
    counts: dict[str, int], formula_unit: dict[str, float], expected: int
) -> None:
    """Counts the atoms a cell is away from whole formula units."""
    species = [symbol for symbol, count in counts.items() for _ in range(count)]
    coords = np.random.default_rng(seed=0).random((len(species), 3))
    cell = Atoms(species, scaled_positions=coords, cell=[10, 10, 10], pbc=True)
    assert builders.off_stoichiometry(cell, formula_unit) == expected


@pytest.mark.parametrize(
    ("name", "formula_unit_size", "labels"),
    [
        ("Si", 1, "v_Si v_Si+v_Si Ge_Si P_Si+v_Si v_Si+Si_i v4_Si Si_db001 Si_i1 H_i2"),
        ("GaAs", 2, "v_Ga v_As As_Ga Ga_As Al_Ga v_Ga+v_As schottky Ga_i1 Li_i2"),
        ("MgO", 2, "v_Mg v_O schottky Ca_Mg H_i1"),
        ("Al2O3", 5, "v_Al v_O schottky v_Al+Al_i"),
        ("SiC", 2, "v_Si v_C C_Si Si_C Ge_Si C_Si+v_C Si_C+v_Si"),
    ],
)
def test_point_defects(name: str, formula_unit_size: int, labels: str) -> None:
    """Point defects change the atom count by what their kind says, sit at
    defect_dist zero and keep away from their periodic images.
    """
    atoms_added = builders.ATOMS_ADDED | {"Schottky defect": -formula_unit_size}
    pristine = builders.supercell(BULKS.structure[name], max_atoms=199)
    records = builders.point_defects(BULKS.structure[name], max_atoms=200)
    found_labels = {record["label"] for record in records}
    assert len(found_labels) == len(records)
    assert found_labels >= set(labels.split())
    has_antisites = "antisite" in {record["kind"] for record in records}
    assert has_antisites == (name in {"GaAs", "SiC"})
    for record in records:
        defective = record["structure"]
        from_defect = defective.arrays["defect_dist"]
        assert len(defective) - len(pristine) == atoms_added[record["kind"]]
        assert set(defective.arrays) == {"numbers", "positions", "defect_dist"}
        if record["kind"] in (
            "substitution",
            "antisite",
            "interstitial",
            "self-interstitial",
        ):
            assert from_defect.min() == pytest.approx(0, abs=1e-8)
            assert (from_defect < 1e-8).sum() == 1
        elif record["kind"] == "vacancy":  # nearest atoms are the first shell
            assert from_defect.min() == pytest.approx(
                pristine.get_all_distances(mic=True)[0][1:].min()
            )
        assert from_defect.max() > 5


def test_defect_positions() -> None:
    """Interstitials land in the void of the supercell that was found in the
    conventional cell, dumbbell atoms straddle the site they replace, a Frenkel pair
    uses the nearest void past the first shell and vacancy clusters and Schottky
    defects are compact.
    """

    def pair_distances(record: dict) -> list[float]:
        """Sorted distances between the defect centers of a record."""
        centers = record["centers"]
        between = periodic_distances(record["structure"], centers, centers)
        return np.sort(between[np.triu_indices(len(centers), k=1)]).tolist()

    records = builders.point_defects(AL, max_atoms=200)
    records = {record["label"]: record for record in records}
    for label, radius in (("H_i1", A_AL / 2), ("H_i2", A_AL * np.sqrt(3) / 4)):
        hydrogen = records[label]["structure"]
        assert hydrogen.symbols[-1] == "H"
        from_host = hydrogen.get_distances(-1, range(len(hydrogen) - 1), mic=True)
        assert from_host.min() == pytest.approx(radius, rel=1e-9)
    dumbbell = records["Al_db001"]["structure"]
    assert dumbbell.get_distance(-1, -2, mic=True) == pytest.approx(
        0.85 * A_AL / np.sqrt(2)
    )
    frenkel = records["v_Al+Al_i"]["structure"]  # the atom moved to an octahedral void
    from_host = frenkel.get_distances(-1, range(len(frenkel) - 1), mic=True)
    assert from_host.min() == pytest.approx(A_AL / 2, rel=1e-9)
    assert frenkel.arrays["defect_dist"][-1] == 0  # the moved atom is a defect center
    assert frenkel.symbols[-1] == "Al"
    # octahedral voids are a/2, sqrt(3)/2 a and sqrt(5)/2 a from an atom: the first two
    # lie within 1.5 bond lengths, where the pair would recombine
    assert pair_distances(records["v_Al+Al_i"]) == pytest.approx(
        [A_AL * np.sqrt(5) / 2]
    )
    # four vacancies on a tetrahedron of nearest neighbors, not three around one
    assert pair_distances(records["v4_Al"]) == pytest.approx([A_AL / np.sqrt(2)] * 6)

    fluorite = BULKS.structure["CaF2"]
    edge = fluorite.cell.lengths()[0]
    (schottky,) = (
        record
        for record in builders.point_defects(fluorite, max_atoms=200)
        if record["label"] == "schottky"
    )
    # Ca and two neighboring F, not two on opposite sides of it
    bond = edge * np.sqrt(3) / 4
    assert pair_distances(schottky) == pytest.approx([bond, bond, edge / 2])


@pytest.mark.parametrize("factor", [0.9, 1.0, 1.1])
@pytest.mark.parametrize(
    ("label", "n_own", "n_neighbors"),
    [
        ("v_Al", 0, 12),
        ("v_Al+v_Al", 0, 18),  # 4 of them next to both vacancies
        ("Si_Al+v_Al", 1, 18),
        ("Al_db001", 2, 12),
        ("H_i1", 1, 6),
    ],
)
def test_distorted(label: str, n_own: int, n_neighbors: int, factor: float) -> None:
    """The nearest neighbors of an fcc defect move radially to or from the nearest
    defect center. Nothing else does, also not the defect's own atoms 0.5 Å off their
    centers.
    """
    records = builders.point_defects(AL, max_atoms=200)
    (defect,) = (record for record in records if record["label"] == label)
    before, centers, own_atoms = (
        defect[key] for key in ("structure", "centers", "own_atoms")
    )
    assert len(own_atoms) == n_own
    before.positions[own_atoms] += [0.3, 0, 0.4]
    after = builders.distorted(before, centers, own_atoms, factor)
    moved = np.linalg.norm(after.positions - before.positions, axis=1) > 1e-9
    assert moved.sum() == (n_neighbors if factor != 1 else 0)
    assert not moved[own_atoms].any()
    was, now = (
        periodic_distances(atoms, atoms.positions[moved], centers)
        for atoms in (before, after)
    )
    steps = np.linalg.norm(after.positions - before.positions, axis=1)[moved]
    np.testing.assert_allclose(steps, abs(factor - 1) * was.min(axis=1), rtol=1e-9)
    radial = np.isclose(now, factor * was.min(axis=1, keepdims=True), rtol=1e-9)
    assert radial.any(axis=1).all()


@pytest.mark.parametrize(
    ("name", "plane", "cos_angle"),
    [("Fe", (1, 0, 1), 1 / 3), ("Mg", (0, 0, 1), 1 / 2), ("Al", (1, 0, 0), 0)],
)
def test_coincidence_cell(name: str, plane: tuple, cos_angle: float) -> None:
    """The vectors a and b lie in the plane at 90° or less (bcc (101) is found at
    109.5° first), the cell is right-handed, n_steps stacks c without changing a and
    b, and the lattice constant does not change which equally long vectors are a and b.
    """
    atoms = BULKS.structure[name]
    cell, rotation = builders.coincidence_cell(atoms, plane)
    np.testing.assert_allclose(rotation, np.eye(3), atol=1e-12)
    a_vec, b_vec, c_vec = cell
    np.testing.assert_allclose(
        cell[:2] @ np.linalg.inv(atoms.cell.array) @ plane, 0, atol=1e-9
    )
    cos = a_vec @ b_vec / np.linalg.norm(a_vec) / np.linalg.norm(b_vec)
    assert cos == pytest.approx(cos_angle, abs=1e-9)
    assert np.cross(a_vec, b_vec) @ c_vec > 0
    stacked = builders.coincidence_cell(atoms, plane, n_steps=3)[0]
    np.testing.assert_allclose(stacked[:2], cell[:2], atol=1e-12)
    heights = [curation.cell_heights(lattice)[2] for lattice in (cell, stacked)]
    assert heights[1] == pytest.approx(3 * heights[0], rel=1e-12)
    for scale in np.linspace(0.97, 1.03, 30):
        scaled = atoms.copy()
        scaled.set_cell(atoms.cell.array * scale, scale_atoms=True)
        found = builders.coincidence_cell(scaled, plane)[0] / scale
        np.testing.assert_allclose(found[:2], cell[:2], atol=1e-9)


def test_stacking_faults(monkeypatch: pytest.MonkeyPatch) -> None:
    """A zero shift gives back fcc Al, the intrinsic fault keeps 12 nearest
    neighbors per atom and every fault keeps the density.
    """
    silicon = builders.stacking_faults(SI, (1, 1, 1), max_atoms=200)
    assert len(silicon) == 2 * len(builders.FAULT_SHIFTS)
    # the shuffle cut halves bonds along [111], the glide cut the spacing between them
    spacings = {"1": A_SI * np.sqrt(3) / 4, "2": A_SI * np.sqrt(3) / 12}
    for record in silicon:
        cut = record["label"].removeprefix("sf(111) cut ").split()[0]
        spacing = 2 * record["structure"].arrays["defect_dist"].min()
        assert spacing == pytest.approx(spacings[cut], rel=1e-9)

    # fcc (100): a square mesh of a/sqrt(2) repeated to 5.5 Å, layers a/2 apart to 12 Å.
    # The stack's c stays upright, so widening goes by the in-plane widths alone
    for name, lattice_parameter in (("Al", A_AL), ("Cu", 3.615)):
        mesh = lattice_parameter / np.sqrt(2)
        n_mesh, n_layers = np.ceil([5.5 / mesh, 12 / (lattice_parameter / 2)])
        (fault, *_) = builders.stacking_faults(
            BULKS.structure[name], (1, 0, 0), max_atoms=200
        )
        assert len(fault["structure"]) == n_mesh**2 * n_layers, name
    # SrTiO3 (110): each step up shifts by half of the 5.52 Å mesh vector, which tilts c
    # and brings the cell faces closer than 5.5 Å. The mesh itself is wide enough along
    # it, so only the 3.9 Å vector is doubled: 2 meshes of 5 layers of 5 atoms
    titanate = builders.stacking_faults(
        BULKS.structure["SrTiO3"], (1, 1, 0), max_atoms=200
    )
    assert {len(record["structure"]) for record in titanate} == {50}
    cells = [record["structure"].cell.array for record in titanate]
    assert min(curation.cell_heights(cell).min() for cell in cells) < 5.5
    assert min(curation.cell_heights(cell[:2]).min() for cell in cells) >= 5.5

    # hcp (001), whose cell has a 60° angle: one hollow-site shift puts a layer on top
    # of its like (c/2 apart), the other keeps every bond at full length
    edge, height = BULKS.structure["Mg"].cell.lengths()[[0, 2]]
    magnesium = records_by_label(
        builders.stacking_faults(BULKS.structure["Mg"], (0, 0, 1), max_atoms=200)
    )
    shortest = [
        neighbour_list("d", magnesium[f"sf(001) cut 1 shift {shift}"], 4).min()
        for shift in ("0.33,0.33", "0.67,0.67")
    ]
    expected = [height / 2, np.sqrt(edge**2 / 3 + height**2 / 4)]
    assert sorted(shortest) == pytest.approx(expected, rel=1e-9)

    shifts = [(0, 0), *builders.FAULT_SHIFTS]
    monkeypatch.setattr(builders, "FAULT_SHIFTS", shifts)
    records = builders.stacking_faults(AL, (1, 1, 1), max_atoms=200)
    assert len(records) == len(shifts)  # one layer spacing, so one cut
    perfect, *faults = (record["structure"] for record in records)
    assert environment_gap(perfect, AL) < 1e-9
    bond = A_AL / np.sqrt(2)
    n_bonds = []
    for fault in faults:
        assert density(fault) == pytest.approx(density(AL))
        assert curation.cell_heights(fault.cell.array[:2]).min() >= 5.5
        from_plane = fault.arrays["defect_dist"]
        assert from_plane.min() == pytest.approx(A_AL / np.sqrt(3) / 2)  # half a layer
        assert from_plane.max() <= curation.cell_heights(fault.cell.array)[2] / 2
        dists = neighbour_list("d", fault, 1.01 * bond)
        n_bonds.append((len(dists) / len(fault), dists.min() / bond))
    # the shift to one hollow site, a Shockley partial, makes the intrinsic fault: all
    # 12 bonds at full length. The other one stacks a layer right on top of its like.
    on_top, intrinsic = sorted(n_bonds[:2])
    assert intrinsic == pytest.approx((12, 1))
    assert on_top[1] == pytest.approx(np.sqrt(2 / 3))
    assert all(count < 12 and shortest < 0.9 for count, shortest in n_bonds[2:])


@pytest.mark.parametrize("name", ["Al", "Fe", "Si", "MgO"])
def test_bicrystal(name: str) -> None:
    """Each boundary cell holds as many atoms as its volume says, split evenly over
    two grains that are both the perfect crystal away from the boundaries, and the
    sigma of its label.
    """
    cell = BULKS.structure[name]
    for label, (plane, angle) in builders.GRAIN_BOUNDARIES.items():
        boundary = builders.bicrystal(cell, plane, angle, n_periods=2)
        assert density(boundary) == pytest.approx(density(cell), rel=1e-9)
        grain = boundary.arrays["grain"]
        assert (grain == 0).sum() == (grain == 1).sum()
        frac_c = boundary.get_scaled_positions(wrap=False)[:, 2]
        assert (frac_c[grain == 0] < 0.5 - 1e-9).all()
        assert (frac_c[grain == 1] > 0.5 - 1e-9).all()
        normal = np.linalg.inv(cell.cell.array) @ plane
        np.testing.assert_allclose(boundary.cell.array[:2] @ normal, 0, atol=1e-9)
        # two periods of a primitive cell of the coincidence lattice in each grain, with
        # sigma lattice points of the crystal in each
        n_lattice_points = len(boundary) / len(curation.primitive_cell(cell))
        assert label.startswith(f"sigma{n_lattice_points / 4:.0f} "), label
        # thick enough for crystal past the descriptor cutoff from both boundaries
        height = curation.cell_heights(boundary.cell.array)[2] / 2
        n_periods = int(np.ceil(32 / height))
        thick = builders.bicrystal(cell, plane, angle, n_periods=n_periods)
        assert len(thick) == n_periods * len(boundary) / 2
        inner = builders.plane_distances(thick, [0, 0.5]) > 6.5
        assert inner.any(), label
        assert environment_gap(thick, cell, inner) < 1e-6, label


def test_grain_boundaries() -> None:
    """Grain boundaries of fcc Al fit the atom limit, the coherent twin keeps every
    atom's 12 nearest neighbors, both boundary planes are found and no two atoms of
    different grains stay closer than 0.7 of a bond, at the cost of few atoms.
    """
    boundaries = records_by_label(builders.grain_boundaries(AL, max_atoms=200))
    assert list(boundaries) == list(builders.GRAIN_BOUNDARIES)
    # atoms taken out where the two grains would overlap
    removed = {
        "sigma3 (112) twin": 4,
        "sigma5 (120) tilt": 8,
        "sigma5 (310) tilt": 4,
        "sigma9 (221) tilt": 4,
    }
    bond = A_AL / np.sqrt(2)
    for label, boundary in boundaries.items():
        assert 100 < len(boundary) <= 200, label
        assert set(boundary.arrays) == {"numbers", "positions", "defect_dist"}, label
        assert curation.cell_heights(boundary.cell.array[:2]).min() >= 5.5, label
        n_missing = boundary.get_volume() * density(AL) - len(boundary)
        assert n_missing == pytest.approx(removed.get(label, 0), abs=1e-6), label
        from_plane = boundary.arrays["defect_dist"]
        thickness = curation.cell_heights(boundary.cell.array)[2]
        assert thickness > 25, label  # each grain is at least 12 Å thick
        assert from_plane.max() <= thickness / 4 + 1e-9, label  # two planes per cell
        assert from_plane.min() < 1.5, label
        assert neighbour_list("d", boundary, bond).min() >= 0.7 * bond - 1e-9, label
    twin = boundaries["sigma3 (111) twin"]
    dists = neighbour_list("d", twin, 1.01 * bond)
    assert len(dists) == 12 * len(twin)
    np.testing.assert_allclose(dists, bond, atol=1e-10, rtol=0)
    assert environment_gap(twin, AL) > 0.01  # hcp-like stacking at the twin planes
    # a tight atom budget leaves out the boundaries whose thinnest cell does not fit
    assert 0 < len(builders.grain_boundaries(AL, max_atoms=40)) < len(boundaries)


def test_uncrowded() -> None:
    """Of two grains' atoms that crowd each other, the atom in the most pairs is
    removed, the upper grain's on a tie, and atoms of one grain are left alone.
    """
    positions = [
        [0, 0, 0],
        [1.0, 0, 0],
        [0, 1.0, 0],
        [5, 5, 5],
        [5.5, 5, 5],
        [8, 0, 0],
        [8, 0.5, 0],
    ]
    atoms = Atoms("Al7", positions=positions, cell=[12, 12, 12], pbc=True)
    atoms.set_array("grain", np.array([0, 1, 1, 0, 1, 0, 0]))
    radius = 1.21  # Cordero covalent radius of Al in Å
    kept = builders.uncrowded(atoms, 1.2 / (2 * radius))
    # atom 0 crowds 1 and 2, atom 4 crowds 3, atoms 5 and 6 belong to one grain
    np.testing.assert_array_equal(kept.positions, atoms.positions[[1, 2, 3, 5, 6]])
    assert len(atoms) == 7  # the input keeps its atoms


@pytest.mark.parametrize("name", ["Al", "Fe", "Si"])
def test_dislocation_quadrupoles(name: str) -> None:
    """Dislocation quadrupoles keep the density and the formula, fit the atom limit
    and put atoms near and far from the cores.
    """
    cell = BULKS.structure[name]
    kinds = builders.DISLOCATIONS[BULKS.spacegroup[name]]
    records = builders.dislocation_quadrupoles(
        cell, builders.ELASTIC_CONSTANTS[name], kinds, max_atoms=200
    )
    assert len(records) == len(kinds) == 4
    for record in records:
        quadrupole = record["structure"]
        assert len(quadrupole) <= 200, record["label"]
        assert density(quadrupole) == pytest.approx(density(cell), rel=1e-6)
        assert set(quadrupole.symbols) == set(cell.symbols)
        assert set(quadrupole.arrays) == {"numbers", "positions", "defect_dist"}
        assert not quadrupole.info
        from_core = quadrupole.arrays["defect_dist"]
        assert from_core.min() < 2.5, record["label"]
        assert from_core.max() > 4, record["label"]
        lattice = quadrupole.cell.array
        np.testing.assert_allclose(lattice[2, :2], 0, atol=1e-9)  # lines along z
        np.testing.assert_allclose(lattice[:2, 2], 0, atol=1e-9)
