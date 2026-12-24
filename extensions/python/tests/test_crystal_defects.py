"""Tests for the helper modules of examples/crystal_defects."""

from __future__ import annotations

import importlib
import os
import sys
from typing import TYPE_CHECKING

import ase.io
import moyopy
import numpy as np
import pandas as pd
import pytest
from ase import Atoms
from ase.calculators.emt import EMT
from ase.geometry import get_distances
from ase.units import GPa
from matscipy.neighbours import neighbour_list

from tests.conftest import ROOT, undrawn


if TYPE_CHECKING:
    from pathlib import Path

    from matterviz.widgets.base import MatterVizWidget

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


def get_distances_paired(atoms: Atoms, other: Atoms) -> np.ndarray:
    """Distance of each atom from the same atom of another structure in its cell."""
    return periodic_distances(atoms, atoms.positions, other.positions).diagonal()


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
        "metal": 19,
        "semiconductor": 20,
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

    # nearest image distance over the edge of a cube of the cell's volume, whichever
    # lattice vectors describe the cell
    skewed = AL.cell.array.copy()
    skewed[2] += 2 * skewed[0] - skewed[1]
    shapes = {
        1: [AL.cell.array, skewed],
        2 ** (1 / 6): [curation.primitive_cell(AL).cell.array],
        np.sqrt(3) / 2 * 2 ** (1 / 3): [curation.primitive_cell(FE).cell.array],
        2 ** (-1 / 3): [(AL * (1, 1, 2)).cell.array],  # a rod
        4 ** (-1 / 3): [(AL * (2, 2, 1)).cell.array],  # a plate
    }
    for expected, cells in shapes.items():
        for cell in cells:
            assert curation.isotropy(cell) == pytest.approx(expected, rel=1e-12)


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


def test_environment_descriptors_tell_neighbor_elements_apart() -> None:
    """Replacing an atom's neighbors by another element changes its descriptor."""
    cell = SI.copy()
    cell.symbols[1:] = "C"
    before, after = map(curation.environment_descriptors, (SI, cell))
    assert np.linalg.norm(after[0] - before[0]) > 0.1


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

    groups = [np.array([1, 2]), np.array([0])]
    picks, radii = curation.select_by_coverage(
        envs, owners, 5, covered=covered, groups=groups
    )
    # the second pick is structure 0, though env 10 of structure 1 is farther away. It
    # is 8 from env 2 once that is in; then nothing is left to cover
    assert (picks, radii) == ([2, 0, 1], [20.5, 2, 8])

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
    assert relaxed.arrays["moved"].max() == result["max_moved"]
    assert "moved" not in rattled.arrays
    np.testing.assert_array_equal(relaxed.arrays["order"], rattled.arrays["order"])
    np.testing.assert_array_equal(relaxed.cell.array, rattled.cell.array)
    assert relaxed.calc is None
    assert rattled.calc is None
    assert rattled == before


AL_PRISTINE = builders.supercell(AL, max_atoms=199)
AL_DEFECTS = {
    record["label"]: record
    for record in builders.point_defects(AL, max_atoms=200, can_charge=False)
}


@pytest.mark.parametrize(
    ("label", "sites", "point_group"),
    [  # vacancies, interstitials, substitutions
        ("v_Al", (1, 0, 0), "m-3m"),
        ("v4_Al", (4, 0, 0), "-43m"),
        ("Al_db001", (0, 1, 0), "4/mmm"),  # two atoms share the emptied site
        ("Al_db111", (0, 1, 0), "-3m"),
        ("Si_Al+v_Al", (1, 0, 1), "mm2"),
        ("v_Al+Al_i", (1, 1, 0), "m"),
        ("H_i1", (0, 1, 0), "m-3m"),  # a foreign atom, but its site keeps its own
    ],
)
def test_defect_sites_and_symmetry(
    label: str, sites: tuple[int, int, int], point_group: str
) -> None:
    """Wigner-Seitz counts of a defect hold in a strained and rattled cell and vanish
    once a Frenkel pair has recombined. Its point group holds up to displacements
    within the tolerance.
    """
    built = AL_DEFECTS[label]["structure"]
    rng = np.random.default_rng(seed=0)
    shaken = curation.perturbed(built, rng, displacement_std=0.1, strain_std=0.03)
    for structure in (built, shaken):
        counts = curation.site_occupancy(structure, AL_PRISTINE)
        assert tuple(counts.values()) == sites, counts
    if label == "v_Al+Al_i":
        healed = built.copy()
        healed.positions[-1] = AL_DEFECTS[label]["centers"][0]  # back on its site
        assert set(curation.site_occupancy(healed, AL_PRISTINE).values()) == {0}

    rattled = curation.perturbed(built, rng, displacement_std=0.005, strain_std=0)
    for structure in (built, rattled):
        assert curation.point_group(structure) == point_group
    assert curation.point_group(rattled, symprec=1e-4) == "1"


def test_matched_distance() -> None:
    """The same defect on two sites is 0 Å apart whatever its atom order, a rattled
    copy at most as far as it was rattled, and structures no symmetry operation maps
    onto each other infinitely far.
    """
    vacancy = AL_DEFECTS["v_Al"]["structure"]
    elsewhere = AL_PRISTINE.copy()
    del elsewhere[57]  # another site, which also reorders the atoms
    apart = curation.matched_distance(vacancy, elsewhere, AL_PRISTINE)
    assert apart == pytest.approx(0, abs=1e-9)
    # without the supercell's symmetry the two vacancies do not match
    assert curation.matched_distance(vacancy, elsewhere, elsewhere) == np.inf

    rattled = vacancy.copy()
    steps = np.random.default_rng(seed=0).normal(scale=0.02, size=(len(vacancy), 3))
    rattled.positions += steps
    apart = curation.matched_distance(rattled, vacancy, AL_PRISTINE)
    assert 0.01 < apart <= np.linalg.norm(steps, axis=1).max()

    dumbbells = [AL_DEFECTS[f"Al_db{axis}"]["structure"] for axis in ("001", "110")]
    assert 0.5 < curation.matched_distance(*dumbbells, AL_PRISTINE) < np.inf
    different = AL_DEFECTS["Si_Al"]["structure"], AL_PRISTINE
    assert curation.matched_distance(*different, AL_PRISTINE) == np.inf


def test_explorer() -> None:
    """Each point of the explorer selects and names its row's structure, and a centered
    cell holds the same crystal with its defect in the middle.
    """
    cells = [AL, MGO, FE, SI]
    dataset = pd.DataFrame(
        {"structure": cells, "family": ["metal", "oxide", "metal", "other"]}
    )
    dataset["n_atoms"] = [4, 8, 2, 8]
    dataset["kind"] = ["vacancy", "antisite", "dopant-vacancy", "dislocation"]
    dataset["label"] = ["v_Al", "Mg_O", "Si_Fe+v_Fe", "screw"]
    dataset["host"] = ["Al", "MgO", "Fe", "SiO2"]
    dataset["defect"] = names = curation.defect_names(dataset)
    assert names.tolist() == [
        "vacancy v<sub>Al</sub> in Al",
        "antisite Mg<sub>O</sub> in MgO",
        "dopant-vacancy Si<sub>Fe</sub>+v<sub>Fe</sub> in Fe",
        "dislocation screw in SiO<sub>2</sub>",
    ]
    dataset["volume"] = [cell.get_volume() for cell in cells]
    widget = curation.explorer(
        dataset,
        "n_atoms",
        "volume",
        color="family",
        title="defect",
        tooltip_keys=["n_atoms"],
        x_axis={"label": "Atoms"},
        atom_color_config=curation.colored_by("moved"),
    )
    assert widget.titles == names.tolist()
    assert widget.atom_color_config == {
        "mode": "property",
        "property_key": "moved",
        "label": "Distance moved (Å)",
    }
    by_label = {srs["label"]: srs for srs in widget.series}
    assert {label: srs["point_ids"] for label, srs in by_label.items()} == {
        "metal": [0, 2],
        "oxide": [1],
        "other": [3],
    }
    assert by_label["metal"]["x"] == [4, 2]
    assert by_label["metal"]["y"] == pytest.approx(dataset.volume[[0, 2]])
    oxide = {"Defect": names[1], "N<sub>atoms</sub>": 8}  # no raw column names
    assert by_label["oxide"]["metadata"] == [oxide]
    with pytest.raises(KeyError, match="volume"):  # a column without a label
        curation.explorer(
            dataset,
            "n_atoms",
            "volume",
            color="family",
            title="defect",
            tooltip_keys=["volume"],
        )
    assert widget.x_axis == {"label": "Atoms"}

    supercell = MGO * (2, 2, 3)
    core_idx = 0  # an atom on the cell's corner
    offsets = supercell.get_distances(core_idx, range(len(supercell)), mic=True)
    supercell.set_array("defect_dist", offsets)
    before = supercell.copy()
    shown = curation.defect_centered(supercell)
    center = supercell.cell.array.sum(axis=0) / 2
    np.testing.assert_allclose(shown.positions[core_idx], center, atol=1e-12)
    # every atom moved by the same vector, up to lattice vectors
    moved = (shown.positions - supercell.positions) @ np.linalg.inv(supercell.cell)
    lattice_steps = moved - moved[core_idx]
    np.testing.assert_allclose(lattice_steps, np.round(lattice_steps), atol=1e-12)
    assert np.abs(lattice_steps).max() == 1
    scaled = shown.get_scaled_positions(wrap=False)
    assert (scaled > -1e-12).all()
    assert (scaled < 1 + 1e-12).all()
    np.testing.assert_array_equal(shown.arrays["defect_dist"], offsets)
    assert supercell == before


@pytest.mark.parametrize("name", ["cells.extxyz", "new_dir/cells.extxyz.gz"])
def test_write_extxyz(tmp_path: Path, name: str) -> None:
    """Metadata and per-atom arrays come back from the extended XYZ file, compressed
    by its suffix and in a folder made for it.
    """
    cells = [AL.copy(), MGO.copy()]
    for cell in cells:
        cell.set_array("defect_dist", np.arange(len(cell), dtype=float))
    info = pd.DataFrame({"host": ["Al", "MgO"], "f_max": [0.5, 1.5]})
    path = f"{tmp_path}/{name}"
    curation.write_extxyz(path, cells, info)
    with open(path, "rb") as file:  # gzip files start with these two bytes
        assert (file.read(2) == b"\x1f\x8b") == name.endswith(".gz")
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
        ("Si", {"B", "C", "N", "Al", "P", "Ga", "Ge", "As"}),
        ("O", {"N", "F", "P", "S", "Cl"}),
        ("Fe", {"Mn", "Co", "Tc", "Ru", "Rh"}),
        ("Li", {"Na", "Be", "Mg"}),  # no hydrogen
        ("Cs", {"Rb", "Sr", "Ba"}),  # no francium
        ("Br", {"S", "Cl", "Se", "Te", "I"}),  # no krypton
        ("Ce", {"Sr", "Y", "Zr", "Ba", "Hf"}),  # the f-block counts as group 3
        ("Hf", {"Y", "Zr", "Nb", "Ta"}),  # no lanthanoid as a substituent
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
    ("name", "formula_unit_size", "labels"),
    [
        ("Si", 1, "v_Si v_Si+v_Si B_Si P_Si+v_Si v_Si+Si_i v4_Si Si_db001 Si_i1 H_i2"),
        ("GaAs", 2, "v_Ga v_As As_Ga Ga_As Si_Ga v_Ga+v_Ga Si_Ga+v_Ga schottky Li_i2"),
        ("MgO", 2, "v_Mg v_O+v_O schottky Ca_Mg v_O+O_i+v_O O_db110 H_i1"),
        ("Al2O3", 5, "v_Al v_O v_Al+v_O v_O+v_O v_Al+Al_i+v_Al schottky v_Al+Al_i"),
        ("SiC", 2, "v_Si v_C C_Si Si_C Ge_Si C_Si+v_C Si_C+v_Si C_db001"),
    ],
)
def test_point_defects(name: str, formula_unit_size: int, labels: str) -> None:
    """Point defects change the atom count and the sites by what their kind says, sit
    at defect_dist zero and keep away from their periodic images.
    """
    changed_sites = {  # vacancies, interstitials, substitutions
        "vacancy": (1, 0, 0),
        "split vacancy": (1, 0, 0),
        "substitution": (0, 0, 1),
        "antisite": (0, 0, 1),
        "interstitial": (0, 1, 0),
        "self-interstitial": (0, 1, 0),
        "split interstitial": (0, 1, 0),
        "divacancy": (2, 0, 0),
        "dopant-vacancy": (1, 0, 1),
        "Frenkel pair": (1, 1, 0),
        "vacancy cluster": (4, 0, 0),
        "Schottky defect": (formula_unit_size, 0, 0),
    }
    pristine = builders.supercell(BULKS.structure[name], max_atoms=199)
    records = builders.point_defects(
        BULKS.structure[name], max_atoms=200, can_charge=True
    )
    assert set(changed_sites) < set(builders.FAMILIES)
    found_labels = {record["label"] for record in records}
    assert len(found_labels) == len(records)
    assert found_labels >= set(labels.split())
    # the pair of nearest neighbors of a 1:1 compound is its Schottky defect
    assert not {"v_Ga+v_As", "v_Mg+v_O", "v_Si+v_C"} & found_labels
    has_antisites = "antisite" in {record["kind"] for record in records}
    assert has_antisites == (name in {"GaAs", "SiC"})
    if name == "MgO":  # what was removed, replaced and inserted sets the charges
        charges = {record["label"]: list(record["charges"]) for record in records}
        assert charges["v_O+v_O"] == [0, 2, 3]
        assert charges["O_db110"] == charges["O_i1"] == [-2, -1, 0, 1, 2]
        assert charges["v_O+O_i+v_O"] == charges["v_O"] == [0, 1, 2]
        assert charges["N_O"] == [-1, 0]
        assert charges["v_O+O_i"] == charges["schottky"] == [-1, 0, 1]
    # without a gap every defect is neutral, with one the vacancies are not
    assert all(record["charges"] == {0: 0} for record in AL_DEFECTS.values())
    for record in records:
        assert 0 in record["charges"], record["label"]
        assert len(record["charges"]) > 1 or record["kind"] != "vacancy"
        defective = record["structure"]
        from_defect = defective.arrays["defect_dist"]
        vacancies, interstitials, _ = changed_sites[record["kind"]]
        assert len(defective) - len(pristine) == interstitials - vacancies
        # atoms of split defects sit between sites, often nearest to another element's
        if not record["kind"].startswith("split"):
            counts = curation.site_occupancy(defective, pristine)
            assert tuple(counts.values()) == changed_sites[record["kind"]]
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


def test_distinct_sites() -> None:
    """Sites of an element with several orbits are numbered, others are not."""
    for name, expected in (("HfO2", ["Hf", "O1", "O2"]), ("Al2O3", ["Al", "O"])):
        cell = BULKS.structure[name]
        host = builders.supercell(cell, max_atoms=200)
        sites = builders.distinct_sites(cell, host)
        assert sorted(sites.values()) == expected
        for idx, site in sites.items():
            assert host.symbols[idx] == site.rstrip("12")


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

    records = AL_DEFECTS
    for label, radius in (("H_i1", A_AL / 2), ("H_i2", A_AL * np.sqrt(3) / 4)):
        hydrogen = records[label]["structure"]
        assert hydrogen.symbols[-1] == "H"
        from_host = hydrogen.get_distances(-1, range(len(hydrogen) - 1), mic=True)
        assert from_host.min() == pytest.approx(radius, rel=1e-9)
    dumbbell = records["Al_db001"]["structure"]
    assert dumbbell.get_distance(-1, -2, mic=True) == pytest.approx(2 * 1.21)
    (nitrogens,) = (
        record["structure"]
        for record in builders.point_defects(
            BULKS.structure["GaN"], max_atoms=200, can_charge=True
        )
        if record["label"] == "N_db001"
    )
    # single bonds (Cordero radii: Al 1.21, N 0.71 Å), not 0.85 of the N-N distance
    assert nitrogens.get_distance(-1, -2, mic=True) == pytest.approx(2 * 0.71)
    split = records["v_Al+Al_i+v_Al"]["structure"]  # halfway between two sites
    from_host = split.get_distances(-1, range(len(split) - 1), mic=True)
    assert from_host.min() == pytest.approx(A_AL * np.sqrt(3 / 8), rel=1e-9)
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
        for record in builders.point_defects(fluorite, max_atoms=200, can_charge=True)
        if record["label"] == "schottky"
    )
    # Ca and two neighboring F, not two on opposite sides of it
    bond = edge * np.sqrt(3) / 4
    assert pair_distances(schottky) == pytest.approx([bond, bond, edge / 2])


def test_widest_hop() -> None:
    """In corundum the cation does not hop to its nearest neighbor through the shared
    octahedron face but past more open space.
    """
    corundum = BULKS.structure["Al2O3"] * (2, 2, 1)
    hopping, midpoint = builders.widest_hop(corundum, 0)
    length = corundum.get_distance(0, hopping, mic=True)
    assert str(corundum.symbols[[0, hopping]]) == "Al2"
    assert length == pytest.approx(3.84, abs=0.01)
    from_midpoint = np.sort(
        periodic_distances(corundum, midpoint[None], corundum.positions)
    )
    assert from_midpoint[0, :3] == pytest.approx(
        [length / 2, length / 2, 1.98], abs=0.01
    )


@pytest.mark.parametrize(
    ("host", "changes", "expected"),
    [
        ("MgO", {"removed": ["O"]}, {0: 2, 1: 1, 2: 0}),
        ("MgO", {"removed": ["Mg"]}, {-2: 0, -1: 1, 0: 2}),
        ("NaCl", {"removed": ["Cl"]}, {-1: 2, 0: 1, 1: 0}),  # F', F and F+ centers
        ("NaCl", {"removed": ["Na"]}, {-1: 0, 0: 1}),
        ("MgO", {"removed": ["Mg", "O"]}, {-1: 1, 0: 0, 1: 1}),
        ("Si", {"removed": ["Si"]}, {-2: 0, -1: 1, 0: 2, 1: 1, 2: 0}),
        ("Si", {"replaced": [("Si", "P")]}, {0: 1, 1: 0}),
        ("Si", {"replaced": [("Si", "Al")]}, {-1: 0, 0: 1}),
        ("Si", {"replaced": [("Si", "Ge")]}, {0: 0}),
        ("GaAs", {"replaced": [("Ga", "As")]}, {0: 2, 1: 1, 2: 0}),  # EL2
        ("GaAs", {"replaced": [("As", "Ga")]}, {-2: 0, -1: 1, 0: 2}),
        # more than two groups apart and iron: by oxidation states
        ("CdTe", {"replaced": [("Cd", "Te")]}, {0: 0, 1: 1, 2: 0}),
        ("Fe2O3", {"replaced": [("Fe", "Mn")]}, {-1: 0, 0: 1, 1: 0}),
        ("ZnO", {"inserted": ["H"]}, {-1: 0, 0: 1, 1: 0}),
        ("ZnO", {"inserted": ["O"]}, {-2: 0, -1: 1, 0: 2, 1: 1, 2: 0}),
        # the NV center: neutral, positive and the qubit's negative state
        (
            "diamond",
            {"removed": ["C"], "replaced": [("C", "N")]},
            {-2: 1, -1: 0, 0: 1, 1: 2, 2: 1},
        ),
        # an interstitial anion can also bond to an anion of the crystal
        ("GaN", {"inserted": ["N"]}, {-3: 0, -2: 1, -1: 2, 0: 1, 1: 0}),
        ("NaCl", {"inserted": ["Cl"]}, {-1: 0, 0: 1, 1: 0}),
        ("ZnO", {"inserted": ["Zn"]}, {0: 2, 1: 1, 2: 0}),
        ("CdTe", {"replaced": [("Te", "Cd")]}, {0: 4, 2: 2, 3: 1}),
        # no charge past 3, no charged state that traps more than two carriers
        ("TiO2", {"removed": ["Ti"]}, {-3: 1, -2: 2, 0: 4}),
        ("GaN", {"removed": ["N"]}, {0: 3, 1: 2, 2: 1, 3: 0}),
        # in covalent compounds an anion vacancy keeps an electron pair, unless a cation
        # is missing too
        ("BN", {"removed": ["N"]}, {-1: 2, 0: 1, 1: 0}),
        ("MoS2", {"removed": ["S"]}, {-1: 1, 0: 0, 1: 1}),
        ("BN", {"removed": ["B", "N"]}, {-1: 1, 0: 0, 1: 1}),
        ("BaC2", {"removed": ["C", "C"]}, {0: 2, 1: 1, 2: 0}),  # a whole C2 unit
    ],
)
def test_charge_states(host: str, changes: dict, expected: dict[int, int]) -> None:
    """Textbook defects get their known charges, each with the carriers it traps."""
    elements = set(BULKS.structure[host].symbols)
    assert builders.charge_states(elements, **changes) == expected


@pytest.mark.parametrize(
    ("name", "label", "sizes"),
    [
        ("MgO", "v_O", [64]),
        ("SiO2", "v_O", [72, 36]),
        ("HfO2", "v_O2", [48, 24]),
        ("CsPbBr3", "v_Br", []),  # its cells below 40 atoms hold 5
    ],
)
def test_smaller_vacancies(name: str, label: str, sizes: list[int]) -> None:
    """The vacancy of point_defects also comes in smaller cells, with the same charges
    and surroundings.
    """
    cell = BULKS.structure[name]
    full = {
        record["label"]: record
        for record in builders.point_defects(cell, max_atoms=200, can_charge=True)
    }[label]
    records = builders.smaller_vacancies(cell, label, max_atoms=199)
    assert [record["n_sites"] for record in records] == sizes
    hosts = builders.smaller_supercells(cell, max_atoms=199)
    for record, host in zip(records, hosts, strict=True):
        assert record["charges"] == full["charges"]
        assert len(record["structure"]) == record["n_sites"] - 1
        assert curation.cell_heights(host.cell.array).min() >= 5
        assert curation.site_occupancy(record["structure"], host)["vacancies"] == 1
        # the emptied site has the surroundings it has in the large cell
        nearest = [
            atoms.arrays["defect_dist"].min()
            for atoms in (record["structure"], full["structure"])
        ]
        assert nearest[0] == pytest.approx(nearest[1])


def test_smaller_supercells_large_primitive() -> None:
    """None if the primitive cell doesn't fit into a half of the supercell."""
    cell = BULKS.structure["MgO"] * (2, 2, 1)
    cell.rattle(seed=0)
    assert builders.smaller_supercells(cell, max_atoms=40) == []


@pytest.mark.parametrize(
    ("label", "pulls_in"),
    [("v_Al", True), ("Si_Al+v_Al", True), ("Si_Al", False), ("Al_db001", False)],
)
@pytest.mark.parametrize("n_trapped", [0, 2])
def test_bond_factors(label: str, pulls_in: bool, n_trapped: int) -> None:
    """As many neighbors as there are trapped carriers get one strong factor, different
    ones for each draw and of the vacancy rather than the dopant next to it. They are
    pulled in only where the center is empty.
    """
    record = AL_DEFECTS[label]
    atoms, own_atoms, center = (
        record[key] for key in ("structure", "own_atoms", "centers")
    )
    signs, chosen = set(), set()
    for seed in range(20):
        rng = np.random.default_rng(seed)
        factors = builders.bond_factors(atoms, center[0], own_atoms, n_trapped, rng)
        strong = np.flatnonzero(abs(factors - 1) > 0.1)
        assert len(strong) == n_trapped
        assert abs(factors - 1).max() < 0.3
        if n_trapped:
            assert len(set(factors[strong])) == 1
            assert not set(strong) & set(own_atoms)
            dists = periodic_distances(atoms, atoms.positions[strong], center[:1])
            np.testing.assert_allclose(dists, A_AL / np.sqrt(2), rtol=1e-9)
            signs.add(np.sign(factors[strong[0]] - 1))
            chosen.add(tuple(strong))
    assert signs == (set() if n_trapped == 0 else {-1, 1} if pulls_in else {1})
    assert len(chosen) > 5 * bool(n_trapped) - 1


@pytest.mark.parametrize(
    ("name", "expected"),
    [  # charge, neighbors moved and by which factor of the bond length
        ("TiO2", {"electron on Ti": (-1, 6, 1.04), "hole on O": (1, 3, 1.04)}),
        ("LiCoO2", {"hole on Co": (1, 6, 0.96), "electron on Co": (-1, 6, 1.04)}),
        ("NaCl", {"hole on Cl pair": (1, 0, 1)}),
        ("HfO2", {"electron on Hf": (-1, 7, 1.04), "hole on O2": (1, 4, 1.04)}),
        ("GaAs", {}),
    ],
)
def test_polarons(name: str, expected: dict[str, tuple]) -> None:
    """Carriers sit on the sites that can hold them, in a perfect supercell with only
    their neighbors moved, or for a hole on halides the pair that shares it.
    """
    cell = BULKS.structure[name]
    records = {
        record["label"]: record for record in builders.polarons(cell, max_atoms=200)
    }
    assert set(expected) <= set(records)
    assert bool(records) == bool(expected)
    host = builders.supercell(cell, max_atoms=200)
    for label, (charge, n_neighbors, factor) in expected.items():
        assert records[label]["charges"] == {charge: 1}, label
        atoms = records[label]["structure"]
        np.testing.assert_array_equal(atoms.numbers, host.numbers)
        steps = get_distances_paired(atoms, host)
        from_carrier = atoms.arrays["defect_dist"]
        carriers = np.flatnonzero(from_carrier < 1e-9)
        if "pair" in label:
            assert len(carriers) == 2
            pair = atoms.get_distance(*carriers, mic=True)
            assert pair == pytest.approx(0.7 * host.get_distance(*carriers, mic=True))
            assert (steps > 1e-9).sum() == 2
            continue
        (carrier,) = carriers
        moved = np.flatnonzero(steps > 1e-9)
        assert len(moved) == n_neighbors, label
        before = host.get_distances(carrier, moved, mic=True)
        np.testing.assert_allclose(from_carrier[moved], factor * before, rtol=1e-9)


@pytest.mark.parametrize("spread", [0, 0.1])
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
def test_distorted(label: str, n_own: int, n_neighbors: int, spread: float) -> None:
    """Each nearest neighbor of an fcc defect moves radially to or from the nearest
    defect center by its own factor. Nothing else does, also not the defect's own atoms
    0.5 Å off their centers.
    """
    centers, own_atoms = (AL_DEFECTS[label][key] for key in ("centers", "own_atoms"))
    before = AL_DEFECTS[label]["structure"].copy()
    assert len(own_atoms) == n_own
    before.positions[own_atoms] += [0.3, 0, 0.4]
    rng = np.random.default_rng(seed=0)
    factors = rng.uniform(1 - spread, 1 + spread, size=len(before))
    after = builders.distorted(before, centers, own_atoms, factors)
    moved = np.linalg.norm(after.positions - before.positions, axis=1) > 1e-9
    assert moved.sum() == (n_neighbors if spread else 0)
    assert not moved[own_atoms].any()
    was, now = (
        periodic_distances(atoms, atoms.positions[moved], centers)
        for atoms in (before, after)
    )
    steps = np.linalg.norm(after.positions - before.positions, axis=1)[moved]
    factors = factors[moved]
    np.testing.assert_allclose(steps, abs(factors - 1) * was.min(axis=1), rtol=1e-9)
    radial = np.isclose(now, (factors * was.min(axis=1))[:, None], rtol=1e-9)
    assert radial.any(axis=1).all()


@pytest.mark.parametrize(
    ("name", "plane", "cos_angle"),
    [("Fe", (1, 0, 1), 1 / 3), ("Mg", (0, 0, 1), 1 / 2), ("Al", (1, 0, 0), 0)],
)
def test_slab_cell(name: str, plane: tuple, cos_angle: float) -> None:
    """The vectors a and b lie in the plane at 90° or less (bcc (101) is found at
    109.5° first), the cell is right-handed, n_steps stacks c without changing a and
    b, and neither the lattice constant nor round-off changes which of several equally
    good cells it is.
    """
    atoms = BULKS.structure[name]
    cell, rotation = builders.slab_cell(atoms, plane)
    np.testing.assert_allclose(rotation, np.eye(3), atol=1e-12)
    a_vec, b_vec, c_vec = cell
    np.testing.assert_allclose(
        cell[:2] @ np.linalg.inv(atoms.cell.array) @ plane, 0, atol=1e-9
    )
    cos = a_vec @ b_vec / np.linalg.norm(a_vec) / np.linalg.norm(b_vec)
    assert cos == pytest.approx(cos_angle, abs=1e-9)
    assert np.cross(a_vec, b_vec) @ c_vec > 0
    stacked = builders.slab_cell(atoms, plane, n_steps=3)[0]
    np.testing.assert_allclose(stacked[:2], cell[:2], atol=1e-12)
    heights = [curation.cell_heights(lattice)[2] for lattice in (cell, stacked)]
    assert heights[1] == pytest.approx(3 * heights[0], rel=1e-12)
    rng = np.random.default_rng(seed=0)
    for scale in np.linspace(0.97, 1.03, 30):
        noise = 1 + 4e-16 * rng.integers(-2, 3, size=(3, 3))
        scaled = atoms.copy()
        scaled.set_cell(atoms.cell.array * scale * noise, scale_atoms=True)
        found = builders.slab_cell(scaled, plane)[0] / scale
        np.testing.assert_allclose(found, cell, atol=1e-9)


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

    # the narrowest slab of that thickness has 25 atoms
    for max_atoms, n_faults in ((24, 0), (25, len(titanate))):
        records = builders.stacking_faults(
            BULKS.structure["SrTiO3"], (1, 1, 0), max_atoms=max_atoms
        )
        assert len(records) == n_faults
        assert all(len(record["structure"]) == 25 for record in records)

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
        # and up to half the way to its periodic image
        half = curation.cell_heights(fault.cell.array)[2] / 2
        assert half - A_AL / np.sqrt(3) / 2 < from_plane.max() <= half
        dists = neighbour_list("d", fault, 1.01 * bond)
        n_bonds.append((len(dists) / len(fault), dists.min() / bond))
    # the shift to one hollow site, a Shockley partial, makes the intrinsic fault: all
    # 12 bonds at full length. The other one stacks a layer right on top of its like.
    on_top, intrinsic = sorted(n_bonds[:2])
    assert intrinsic == pytest.approx((12, 1))
    assert on_top[1] == pytest.approx(np.sqrt(2 / 3))
    assert all(count < 12 and shortest < 0.9 for count, shortest in n_bonds[2:])


@pytest.mark.parametrize("name", ["Al", "Si", "MgO", "Mg", "HfO2", "Al2O3", "LiCoO2"])
def test_bicrystal(name: str) -> None:
    """Boundary cells of cubic and other crystals hold as many atoms as their volume
    says, split evenly over two grains that are both the perfect crystal away from the
    boundaries, also with one of them shifted. Sigma of a twist boundary is the number
    of lattice points in its in-plane cell.
    """
    cell = BULKS.structure[name]
    twins = {str(plane): (plane, np.pi) for plane in builders.TWIN_PLANES.get(name, ())}
    for label, (plane, angle) in (twins or builders.GRAIN_BOUNDARIES).items():
        slab, _ = builders.slab_cell(cell, plane, angle)
        n_steps = int(np.ceil(16 / curation.cell_heights(slab)[2]))
        for shift in ((0, 0), (0.5, 0)):
            boundary = builders.bicrystal(
                cell, plane, angle, n_steps=n_steps, shift=shift
            )
            assert np.linalg.det(boundary.cell.array) > 0
            assert density(boundary) == pytest.approx(density(cell), rel=1e-9)
            grain = boundary.arrays["grain"]
            assert (grain == 0).sum() == (grain == 1).sum()
            from_plane = builders.plane_distances(boundary, [0, 0.5])
            inner = from_plane > 5.6
            assert set(grain[inner]) == {0, 1}, label
            assert environment_gap(boundary, cell, inner) < 1e-6, label
            near = environment_gap(boundary, cell, from_plane < 3)
            assert near > 0.01, label  # there is a boundary
        if "twist" in label:
            slabs = (slab, builders.slab_cell(cell, plane)[0])
            areas = [np.linalg.norm(np.cross(*vectors[:2])) for vectors in slabs]
            sigma = areas[0] / areas[1]
            assert label.startswith(f"sigma{sigma:.0f} "), label


def test_grain_boundaries() -> None:
    """Grain boundaries fit the atom limit, have grains at least 12 Å thick, keep atoms
    of different grains 0.7 of a bond apart at the cost of few atoms and the coherent
    fcc twin keeps every atom's 12 nearest neighbors.
    """
    boundaries = records_by_label(
        builders.grain_boundaries(AL, builders.GRAIN_BOUNDARIES, max_atoms=200)
    )
    assert list(boundaries) == list(builders.GRAIN_BOUNDARIES)
    bond = A_AL / np.sqrt(2)
    for label, boundary in boundaries.items():
        assert len(boundary) <= 200, label
        assert set(boundary.arrays) == {"numbers", "positions", "defect_dist"}, label
        assert curation.cell_heights(boundary.cell.array[:2]).min() >= 5.5, label
        assert density(boundary) > 0.94 * density(AL), label
        from_plane = boundary.arrays["defect_dist"]
        thickness = curation.cell_heights(boundary.cell.array)[2]
        assert 24 <= thickness < 29, label
        assert from_plane.max() <= thickness / 4 + 1e-9, label  # two planes per cell
        assert from_plane.min() < 1.5, label
        assert neighbour_list("d", boundary, bond).min() >= 0.7 * bond - 1e-9, label
    twin = boundaries["sigma3 (111) twin"]
    dists = neighbour_list("d", twin, 1.01 * bond)
    assert len(dists) == 12 * len(twin)
    np.testing.assert_allclose(dists, bond, atol=1e-10, rtol=0)
    assert environment_gap(twin, AL) > 0.01  # hcp-like stacking at the twin planes
    # a tight atom budget leaves out the boundaries whose thinnest cell does not fit
    tight = builders.grain_boundaries(AL, builders.GRAIN_BOUNDARIES, max_atoms=15)
    assert 0 < len(tight) < len(boundaries)
    # stoichiometric where that is possible, as the best fit of these two is not
    tilts = ("sigma5 (310) tilt", "sigma11 (113) tilt")
    planes = {label: builders.GRAIN_BOUNDARIES[label] for label in tilts}
    for record in builders.grain_boundaries(MGO, planes, max_atoms=200):
        symbols = record["structure"].symbols
        assert (symbols == "Mg").sum() == (symbols == "O").sum(), record["label"]
    # where the grains fit best: the hcp deformation twin keeps every atom and no bond
    # is more than 12 % short, and a boundary through the right atoms of baddeleyite
    # leaves their surroundings almost as they were (0.54 through the origin)
    twins = {"twin": ((1, 0, 2), np.pi)}, {"twin": ((1, 0, 0), np.pi)}
    for name, planes in zip(("Mg", "HfO2"), twins, strict=True):
        cell = BULKS.structure[name]
        (record,) = builders.grain_boundaries(cell, planes, max_atoms=200)
        twin = record["structure"]
        assert density(twin) == pytest.approx(density(cell))
        assert neighbour_list("d", twin, 4).min() > 0.88 * BULKS.bond[name]
    assert 0.01 < environment_gap(twin, cell) < 0.2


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
    and a right-handed cell, put atoms near and far from the cores, squeeze no bond
    and leave atoms close to their bulk environment, which a point defect leaves
    some in. The Al cells hold next to no shear stress.
    """
    cell = BULKS.structure[name]
    bulk_envs = curation.unique_environments(cell)
    bond = neighbour_list("d", cell, 3).min()

    def bulk_novelty(atoms: Atoms) -> float:
        """Descriptor distance of the least novel atom from the perfect crystal."""
        envs = curation.unique_environments(atoms)
        return curation.nearest_distance(envs, bulk_envs).min()

    for record in builders.point_defects(cell, max_atoms=200, can_charge=False)[:5]:
        assert bulk_novelty(record["structure"]) == 0, record["label"]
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
        assert from_core.max() > 6, record["label"]
        # matscipy's own cells: bonds down to 0.72 of the bulk bond in Al, no atom
        # within 0.27 of its bulk environment in two of the Fe cells
        assert neighbour_list("d", quadrupole, 3).min() > 0.75 * bond, record["label"]
        assert bulk_novelty(quadrupole) < 0.2, record["label"]
        lattice = quadrupole.cell.array
        assert np.linalg.det(lattice) > 0, record["label"]
        np.testing.assert_allclose(lattice[2, :2], 0, atol=1e-9)  # lines along z
        if name == "Al":  # matscipy's own cells hold 1.4 to 5 GPa of shear in EMT
            quadrupole.calc = EMT()
            shear_stress = quadrupole.get_stress()[3:] / GPa
            assert abs(shear_stress).max() < 0.7, record["label"]
        if name != "Fe":  # whose lines are too short to double within 200 atoms
            assert lattice[2, 2] >= builders.MIN_WIDTH, record["label"]
    if name == "Al":  # the two partials of a dissociated screw lie apart
        by_label = records_by_label(records)
        gap = environment_gap(
            by_label["screw 1/2[110] dissociated"], by_label["screw 1/2[110]"]
        )
        assert gap > 0.05


def test_notebook_runs_and_draws(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    created_widgets: list[MatterVizWidget],
) -> None:
    """The notebook runs with its MLIP on one crystal of each class and small limits,
    every widget draws and the structures it writes are within the limits.
    """
    if not os.getenv("CI"):  # which installs it, so a failed import is an error there
        pytest.importorskip("mattersim")
    crystals = {name: curation.CRYSTALS[name] for name in ("LaC2", "ScN", "NaCl")}
    monkeypatch.setattr(curation, "CRYSTALS", crystals)
    monkeypatch.chdir(tmp_path)  # the notebook writes its structures below it
    limits = {
        "MAX_ATOMS": 64,
        "MAX_BULK_NOVELTY": 1,
        "MAX_FORCE": 10,
        "MIN_DIST_BUILT": 0.5,
        "MIN_DIST_RATIO": 0.75,
        "N_SELECT": 20,
        "N_VARIANTS": 1,
        "RELAX_STEPS": 1,
    }
    importlib.import_module("defects").app.run(defs=limits)

    written = ase.io.read(next(tmp_path.rglob("*.extxyz.gz")), ":")
    assert {atoms.info["host"] for atoms in written} == set(crystals)
    assert len({atoms.info["kind"] for atoms in written}) > 10
    assert max(map(len, written)) <= limits["MAX_ATOMS"]
    changes = {
        (atoms.info["host"], atoms.info["label"], atoms.info["small_cell"])
        for atoms in written
    }
    set_picks = "LaC2 v_La, LaC2 v_C, LaC2 v_C+v_C, ScN v_Sc, ScN v_N, ScN O_N"
    for pick in f"{set_picks}, NaCl v_Na, NaCl v_Cl".split(", "):
        assert (*pick.split(), False) in changes
    # of the vacancies only the anion's that can be charged comes in a smaller cell
    assert {label for _, label, small in changes if small and "v_" in label} == {"v_Cl"}
    # every charged structure has its perfect crystal in the same cell to align it to
    perfect = {
        (atoms.info["host"], len(atoms)): atoms.cell.array
        for atoms in written
        if atoms.info["n_sites"] == len(atoms) and not atoms.info["strain_std"]
        if atoms.info["kind"] == "perfect crystal"
    }
    charged = [atoms for atoms in written if atoms.info["charge"]]
    assert {atoms.info["host"] for atoms in charged} == {"NaCl"}  # ScN's gap is small
    for atoms in charged:
        reference = perfect[atoms.info["host"], atoms.info["n_sites"]]
        np.testing.assert_allclose(atoms.cell.array, reference, atol=1e-6)
    assert created_widgets
    assert undrawn(created_widgets) == {}
