"""pymatgen, ASE and phonopy objects convert to the structure dicts MatterViz reads
(checked against pymatgen's own as_dict() where that is the ground truth) and reach
the plot functions and widgets taking them. Dict inputs are tested with each module.
"""

from __future__ import annotations

import copy
import json
import lzma
from collections.abc import Mapping
from types import MappingProxyType
from typing import Any, get_args

import numpy as np
import pandas as pd
import pytest
import traitlets as tl
from ase import Atoms
from ase.calculators.singlepoint import SinglePointCalculator
from ase.spacegroup import Spacegroup
from phonopy.structure.atoms import PhonopyAtoms
from pymatgen.analysis.diffraction.xrd import XRDCalculator
from pymatgen.analysis.phase_diagram import (
    CompoundPhaseDiagram,
    GrandPotentialPhaseDiagram,
    PDEntry,
    PhaseDiagram,
)
from pymatgen.core import (
    Composition,
    DummySpecies,
    Element,
    IMolecule,
    IStructure,
    Lattice,
    Molecule,
    Species,
    Structure,
)
from pymatgen.core.trajectory import Trajectory
from pymatgen.entries.computed_entries import ComputedEntry
from pymatgen.io.ase import MSONAtoms
from pymatgen.io.vasp.outputs import Chgcar, VolumetricData
from pymatgen.phonon.bandstructure import PhononBandStructureSymmLine
from pymatgen.phonon.dos import CompletePhononDos, PhononDos

import matterviz as mv
from matterviz.compositions import count_elements, count_formulas
from matterviz.interop import (
    make_structure,
    site_occupancies,
    structure_composition,
    structure_dict,
)
from matterviz.structures import structure_formula
from matterviz.typing import ElemCountMode
from matterviz.widgets import (
    ChemPotDiagramWidget,
    ConvexHullWidget,
    PeriodicTableWidget,
    ScatterPlotWidget,
    StructureWidget,
    TrajectoryWidget,
)
from matterviz.widgets._normalize import normalize_convex_hull_entries
from tests.conftest import SI_STRUCTS, TEST_FILES
from tests.widgets.conftest import decode_envelope


TRICLINIC = [[3.8, 0, 0], [1.9, 3.3, 0], [0, -2.2, 3.1]]
BCC_COORDS = [[0, 0, 0], [0.5, 0.5, 0.5]]
H2_COORDS = [[0, 0, 0], [0, 0, 0.7]]
SR_SE_DOC = f"{TEST_FILES}/phonons/mp-2758-Sr4Se4-pbe.json.xz"


def pmg_cubic(species: list[Any], a_len: float = 3.0, **kwargs: Any) -> Structure:
    """Pymatgen Structure in a cubic cell with sites at the origin and body center."""
    coords = BCC_COORDS[: len(species)]
    return Structure(Lattice.cubic(a_len), species, coords, **kwargs)


def pmg_li_o_entries() -> list[Any]:
    """Li-O pymatgen PDEntries plus a ComputedEntry with an energy correction."""
    formula_energies = [("Li", -1.9), ("O", -4.2), ("Li2O", -14.3), ("Li2O2", -16.0)]
    entries = [PDEntry(Composition(form), energy) for form, energy in formula_energies]
    return [*entries, ComputedEntry("Li3O", -16.0, correction=-0.3, entry_id="mp-3")]


def flatten(obj: Any, path: str = "") -> dict[str, Any]:
    """Leaves of nested dicts and sequences by path, e.g. ``.lattice.matrix.0.1``."""
    if isinstance(obj, Mapping):
        items: Any = obj.items()
    elif isinstance(obj, list | tuple):
        items = enumerate(obj)
    else:
        return {path: obj}
    leaves = [flatten(child, f"{path}.{name}") for name, child in items]
    return {key: leaf for child in leaves for key, leaf in child.items()} or {path: obj}


def assert_structs_close(struct: Any, expected: Any) -> None:
    """Structure dicts share keys and non-float values, floats agree to round-off."""
    got, want = flatten(struct), flatten(expected)
    assert got.keys() == want.keys()
    floats = [key for key, val in want.items() if isinstance(val, float)]
    # lengths, volumes and coordinates of 0 to 40 A(^3) that differ by the round-off
    # of one matrix product or solve: measured <= 1.5e-14 absolute, 3.7e-16 relative
    np.testing.assert_allclose(
        [got[key] for key in floats],
        [want[key] for key in floats],
        rtol=1e-15,
        atol=1e-15,
    )
    exact = got.keys() - set(floats)
    assert {key: got[key] for key in exact} == {key: want[key] for key in exact}


# === matterviz.interop: structure dicts ===


@pytest.mark.parametrize(
    ("lattice", "species", "coords", "kwargs", "labels"),
    [
        (TRICLINIC, ["Si", "O"], [[0, 0, 0], [0.75, 0.5, 0.75]], {}, None),
        # a left-handed cell (negative determinant) has a positive volume too
        (TRICLINIC[::-1], ["Si", "O"], [[0, 0, 0], [0.75, 0.5, 0.75]], {}, None),
        (
            TRICLINIC,
            ["Si", "O"],
            [[0, 0, 0], [1.2, 0.4, 2.1]],
            {"cartesian": True},
            None,
        ),
        (
            TRICLINIC,
            ["Fe2+", "O2-"],
            BCC_COORDS,
            {"pbc": (True, True, False), "properties": {"energy": -1.5}},
            None,
        ),
        # disordered sites are labeled by their species, in pymatgen with amounts
        (
            TRICLINIC,
            [{"Fe": 0.5, "Co": 0.5}, {"Fe3+": 0.25}],
            BCC_COORDS,
            {},
            ["Fe,Co", "Fe3+"],
        ),
    ],
    ids=[
        "fractional",
        "left_handed",
        "cartesian",
        "species_pbc_properties",
        "disordered",
    ],
)
def test_make_structure_matches_pymatgen(
    lattice: list[list[float]],
    species: list[Any],
    coords: list[list[float]],
    kwargs: dict[str, Any],
    labels: list[str] | None,
) -> None:
    """make_structure gives the lattice, sites and properties of Structure.as_dict()."""
    struct = make_structure(lattice, species, coords, **kwargs)
    pmg_struct = Structure(
        Lattice(lattice, pbc=kwargs.get("pbc", (True, True, True))),
        species,
        coords,
        coords_are_cartesian=kwargs.get("cartesian", False),
        properties=kwargs.get("properties"),
    )
    expected = pmg_struct.as_dict()
    assert expected.keys() - struct.keys() == {"@module", "@class", "charge"}
    for idx, site in enumerate(expected["sites"]):
        for entry in site["species"]:  # pymatgen Species also have a spin (None)
            entry.pop("spin", None)
        if labels:
            site["label"] = labels[idx]
    assert_structs_close(struct, {key: expected[key] for key in struct})


@pytest.mark.parametrize(
    ("species", "match"),
    [(["Si"], "got 1 species for 2 sites"), (["Si", "Xx"], "element symbol 'Xx'")],
)
def test_make_structure_raises(species: list[str], match: str) -> None:
    """Species must be elements (with an optional charge), one per site."""
    with pytest.raises(ValueError, match=match):
        make_structure(TRICLINIC, species, BCC_COORDS)


def test_structure_dict_pymatgen(pmg_structures: tuple[Structure, Structure]) -> None:
    """Pymatgen structures and molecules (immutable or subclassed) keep as_dict()."""

    class DerivedStructure(Structure):
        """Caller-defined subclass, recognized by its base class's name."""

    oxidized = pmg_structures[0].add_oxidation_state_by_element({"Si": 4})
    molecule = Molecule(["H", "H"], H2_COORDS)
    for obj in (
        oxidized,
        IStructure.from_sites(oxidized),
        DerivedStructure.from_sites(pmg_structures[1]),
        molecule,
        IMolecule.from_sites(molecule),
    ):
        assert structure_dict(obj) == obj.as_dict()
    assert structure_dict(oxidized)["sites"][0]["species"][0]["oxidation_state"] == 4


@pytest.mark.parametrize("left_out", ["pbc", "xyz", "abc"])
def test_structure_dict_completes_dicts(left_out: str) -> None:
    """A dict without pbc, xyz or abc gets what MatterViz derives for JSON files."""
    full = make_structure(TRICLINIC, ["Fe", "Fe"], BCC_COORDS)
    lattice = {key: val for key, val in full["lattice"].items() if key != left_out}
    first, second = full["sites"]
    partial = {key: val for key, val in first.items() if key != left_out}
    struct = {**full, "lattice": lattice, "sites": [partial, second]}
    given = copy.deepcopy(struct)
    assert_structs_close(structure_dict(struct), full)
    assert struct == given  # not filled in place


@pytest.mark.parametrize(
    ("cell", "completed"),
    [
        ([[3, 0, 0], [0, 4, 0], [0, 0, 0]], [[3, 0, 0], [0, 4, 0], [0, 0, 1]]),
        ([[0, 0, 0], [0, 4, 0], [0, 1, 5]], [[1, 0, 0], [0, 4, 0], [0, 1, 5]]),
        ([[0, 0, 0], [0, 2, 0], [0, 0, 0]], [[-1, 0, 0], [0, 2, 0], [0, 0, -1]]),
    ],
    ids=["sheet", "sheet-zero-a", "chain"],
)
def test_structure_dict_completes_zero_cell_vectors(
    cell: list[list[float]], completed: list[list[float]]
) -> None:
    """Zero vectors of sheets and chains become unit normals, as for JSON files."""
    site = {"species": [{"element": "C", "occu": 1}], "xyz": [1, 2, 3]}
    struct = {"lattice": {"matrix": cell, "pbc": [True, True, False]}, "sites": [site]}
    out = structure_dict(struct)
    np.testing.assert_allclose(out["lattice"]["matrix"], completed, rtol=0, atol=1e-15)
    assert out["lattice"]["pbc"] == [True, True, False]
    abc = np.array(out["sites"][0]["abc"])
    np.testing.assert_allclose(abc @ np.array(completed), site["xyz"], rtol=1e-14)


@pytest.mark.parametrize(
    ("struct", "match"),
    [
        (
            {"lattice": {"matrix": TRICLINIC}, "sites": [{}]},
            r"sites\[0\] needs abc or xyz",
        ),
        ({"sites": [{"xyz": [0, 0, 0]}, {"abc": [0, 0, 0]}]}, r"sites\[1\] needs xyz"),
        (
            {"lattice": {"matrix": np.ones((3, 3))}, "sites": [{"xyz": [0, 0, 0]}]},
            r"sites\[0\] needs abc: .* has no volume",
        ),
    ],
)
def test_structure_dict_rejects_sites_without_position(
    struct: dict[str, Any], match: str
) -> None:
    """A site needs Cartesian coordinates, or fractional ones in a lattice."""
    with pytest.raises(ValueError, match=match):
        structure_dict(struct)


def test_structure_dict_ase(ase_atoms: tuple[Atoms, Atoms]) -> None:
    """ASE Atoms become crystals (any periodic axis or a cell) or molecules, with
    moments, charges, velocities and custom per-atom arrays as site properties and
    info as properties.
    """
    for atoms, expected in zip(ase_atoms, SI_STRUCTS, strict=True):
        assert_structs_close(structure_dict(atoms), expected)

    atoms = ase_atoms[0].copy()
    atoms.pbc = [True, True, False]
    atoms.info = {"energy": -3.5, "spacegroup": Spacegroup(225)}  # as ASE's CIF reader
    atoms.set_initial_magnetic_moments([1, -1])
    atoms.set_initial_charges([0.5, 0])
    atoms.set_velocities([[1, 0, 0], [0, 0, 0]])
    atoms.set_tags([1, 2])  # ASE's own per-atom arrays are no site properties
    atoms.set_masses(atoms.get_masses())
    atoms.set_array("force_mlip", np.array([[0.0, 0.5, 0], [0, -0.5, 0]]))
    # string columns are object arrays when ase.io reads them from extended XYZ
    atoms.set_array("side", np.array(["film", "substrate"], dtype=object))
    atoms.set_array("energy_std", np.array([0.1, np.nan]))  # NaN: a site without it
    struct = structure_dict(atoms)
    assert struct["lattice"]["pbc"] == [True, True, False]
    assert struct["properties"] == {"energy": -3.5, "spacegroup": 225}
    # ASE's CIF reader keeps partial occupancies in info, per kind of each atom: the
    # atoms alone are each site's main element, fully occupied
    occupancy = {"0": {"Si": 0.6, "Ge": 0.4}, "1": {"Si": 1.0}}
    atoms.info = atoms.info | {"occupancy": occupancy}
    atoms.set_array("spacegroup_kinds", np.array([1, 0]))
    disordered = structure_dict(atoms)
    assert [site["species"] for site in disordered["sites"]] == [
        [{"element": "Si", "occu": 1.0}],
        [{"element": "Si", "occu": 0.6}, {"element": "Ge", "occu": 0.4}],
    ]
    assert disordered["properties"] == struct["properties"]  # now the sites' species
    substituted = atoms.copy()  # keeps the occupancies of the elements read
    substituted.symbols[1] = "K"
    assert [site["species"] for site in structure_dict(substituted)["sites"]] == [
        [{"element": "Si", "occu": 1.0}],
        [{"element": "K", "occu": 1}],
    ]
    isotopes = atoms.copy()
    isotopes.set_masses([29, None])  # None: ASE's standard mass
    masses = [site["properties"]["mass"] for site in structure_dict(isotopes)["sites"]]
    assert masses == [29, 28.085]
    velocities = [site["properties"].pop("velocity") for site in struct["sites"]]
    # ASE's time unit is 10.1805 fs, so 1 A per ASE time is 0.0982269 A/fs
    np.testing.assert_allclose(velocities, [[0.0982269, 0, 0], [0, 0, 0]], rtol=1e-6)
    assert [site["properties"] for site in struct["sites"]] == [
        {"magmom": 1.0, "charge": 0.5, "force_mlip": [0, 0.5, 0], "side": "film"}
        | {"energy_std": 0.1},
        {"magmom": -1, "charge": 0, "force_mlip": [0, -0.5, 0], "side": "substrate"},
    ]

    site = {"species": [{"element": "H", "occu": 1}], "label": "H", "properties": {}}
    hydrogen = {"sites": [site | {"xyz": [0.0, 0.0, 0.7]}], "properties": {}}
    assert structure_dict(Atoms("H", positions=[H2_COORDS[1]])) == hydrogen
    boxed = structure_dict(Atoms("H", positions=[H2_COORDS[1]], cell=[2, 2, 2]))
    assert boxed["lattice"]["pbc"] == [False] * 3  # a cell without periodicity
    assert boxed["sites"] == [site | {"xyz": [0.0, 0.0, 0.7], "abc": [0.0, 0.0, 0.35]}]


def test_structure_dict_phonopy_atoms() -> None:
    """PhonopyAtoms convert like make_structure, magnetic moments as site magmoms."""
    atoms = PhonopyAtoms(
        symbols=["Si", "Si"],
        cell=TRICLINIC,
        scaled_positions=[[0, 0, 0], [0.75, 0.5, 0.75]],
    )
    assert_structs_close(structure_dict(atoms), SI_STRUCTS[0])
    atoms.magnetic_moments = [1, -1]
    magmoms = [site["properties"] for site in structure_dict(atoms)["sites"]]
    assert magmoms == [{"magmom": 1.0}, {"magmom": -1.0}]


@pytest.mark.parametrize(
    ("cell", "pbc", "match"),
    [
        ([3, 3, 0], True, r"cell with volume.*\['c'\].*atoms\.center\(vacuum"),
        ([np.nan, 3, 3], False, "non-finite lattice"),  # not read as a molecule
        ([np.inf, 3, 3], True, "non-finite lattice"),
    ],
)
def test_structure_dict_rejects_bad_ase_cells(
    cell: list[float], pbc: bool, match: str
) -> None:
    """ASE Atoms with a volumeless periodic cell or a non-finite cell raise."""
    atoms = Atoms("Si2", positions=[[0, 0, 0], [1, 1, 1]], cell=cell, pbc=pbc)
    with pytest.raises(ValueError, match=match):
        structure_dict(atoms)
    with pytest.raises(tl.TraitError, match=match):  # before a frame syncs
        TrajectoryWidget(trajectory=atoms)


def test_site_occupancies_and_composition() -> None:
    """Oxidation states sum per element; dummy species and bad occupancies raise."""
    site_species = [{Species("Fe", 2): 0.25, Species("Fe", 3): 0.5}, "O"]
    struct = structure_dict(IStructure(Lattice.cubic(3), site_species, BCC_COORDS))
    assert site_occupancies(struct) == [{"Fe": 0.75}, {"O": 1}]
    assert structure_composition(struct) == {"Fe": 0.75, "O": 1}
    # 0.1 + 0.2 sums to 0.30000000000000004
    split = make_structure(TRICLINIC, [{"Fe": 0.1}, {"Fe": 0.2}], BCC_COORDS)
    assert structure_composition(split) == {"Fe": 0.3}
    zero_fe = {"sites": [{"species": [{"element": "Fe", "occu": 0}, {"element": "O"}]}]}
    assert structure_composition(zero_fe) == {"O": 1}  # zero occupancy: no Fe

    dummy = IStructure(Lattice.cubic(3), [DummySpecies("X"), "Fe"], BCC_COORDS)
    with pytest.raises(ValueError, match="X is not an element"):
        site_occupancies(structure_dict(dummy))
    for bad_occu in (None, -0.5, float("nan"), True, "1"):
        sites = [{"species": [{"element": "Fe", "occu": bad_occu}], "xyz": [0] * 3}]
        with pytest.raises(ValueError, match="occu must be a finite number >= 0"):
            site_occupancies({"sites": sites})


# === Structures, compositions and phonons in plot functions ===


@pytest.mark.parametrize("kind", ["pymatgen", "ase", "ase_subclass"])
def test_spacegroup_widgets_take_pymatgen_ase(
    kind: str, ase_atoms: tuple[Any, Any], pmg_structures: tuple[Any, Any]
) -> None:
    """Pymatgen and ASE structures (caller-defined ASE subclasses too) sync as the
    structure dicts MatterViz finds space groups of, keyed by a Series' index.
    """

    class DerivedAtoms(Atoms):
        """Exercise adapter-free conversion of caller-defined ASE subclasses."""

    structures = {
        "pymatgen": pmg_structures,
        "ase": ase_atoms,
        "ase_subclass": tuple(DerivedAtoms(atoms) for atoms in ase_atoms),
    }[kind]
    series = pd.Series(list(structures), index=["sample-a", "sample-b"])
    for widget in (
        mv.spacegroup_bar_plot(structures=series),
        mv.spacegroup_sunburst(structures=series),
    ):
        assert list(widget.structures) == ["sample-a", "sample-b"]
        formulas = [structure_formula(struct) for struct in widget.structures.values()]
        assert formulas == ["Si2", "Si2 Ru2 Pr2"]
    # ASE's default pbc=False is rejected with how to fix it
    with pytest.raises(tl.TraitError, match=r"periodic along a, b and c.*atoms\.pbc"):
        mv.spacegroup_sunburst(structures=[*structures, Atoms("Si", cell=[3, 3, 3])])


@pytest.mark.parametrize("count_mode", get_args(ElemCountMode))
def test_count_elements_pymatgen_compositions(count_mode: ElemCountMode) -> None:
    """Pymatgen Compositions, charged species included, count like formula strings."""
    formulas = ["Fe2O3"] * 5 + ["Fe4P4O16"] * 3
    pd.testing.assert_series_equal(
        count_elements(list(map(Composition, formulas)), count_mode=count_mode),
        count_elements(formulas, count_mode=count_mode),
    )
    pd.testing.assert_series_equal(
        count_elements([Composition({"Fe3+": 2, "O2-": 3})], count_mode=count_mode),
        count_elements(["Fe2O3"], count_mode=count_mode),
    )


def test_count_formulas_and_chem_sys_hierarchy_pymatgen() -> None:
    """Pymatgen Compositions and Structures group like formulas."""
    df_out = count_formulas(["Fe2O3", Composition("Fe4O6"), Composition("FeO")])
    assert list(df_out.itertuples(index=False, name=None)) == [("Fe-O", 3)]
    df_out = count_formulas([Composition("Fe2O3")], group_by="formula")
    assert df_out["formula"].tolist() == ["Fe2 O3"]  # str(Composition) has amounts

    structure = pmg_cubic(["Fe", "O"])
    widget = mv.chem_sys_hierarchy([structure, Composition("LiPO4"), "FeO"])
    assert widget.chem_sys_counts == [
        {"chem_sys": "Fe-O", "count": 2},
        {"chem_sys": "Li-O-P", "count": 1},
    ]


def test_pymatgen_phonon_dos(complete_phonon_dos: dict[str, Any]) -> None:
    """PhononDos syncs its total, CompletePhononDos its site projections too."""
    keys = ("frequencies", "densities", "pdos")
    freqs, total, site_densities = (complete_phonon_dos[key] for key in keys)
    pmg_struct = pmg_cubic(["Na", "Cl"], a_len=5.64)
    total_dos = PhononDos(freqs, total)
    site_dos = dict(zip(pmg_struct, site_densities, strict=True))
    complete_dos = CompletePhononDos(pmg_struct, total_dos, site_dos)
    doses = mv.dos({"total": total_dos, "complete": complete_dos}).doses
    assert doses == {
        "total": json.loads(json.dumps(total_dos.as_dict())),
        "complete": json.loads(json.dumps(complete_dos.as_dict())),
    }
    assert doses["total"].keys() == {"@module", "@class", "frequencies", "densities"}
    synced = {key: doses["complete"][key] for key in keys}
    assert synced == {key: complete_phonon_dos[key] for key in keys}
    struct_json = json.loads(json.dumps(pmg_struct.as_dict()))
    assert doses["complete"]["structure"] == struct_json


def test_pymatgen_phonon_bands_skip_eigendisplacements() -> None:
    """Band structures sync their bands without serializing eigendisplacements."""
    with lzma.open(SR_SE_DOC, mode="rt") as file:
        raw = json.load(file)
    bands = PhononBandStructureSymmLine.from_dict(raw["phonon_bandstructure"])
    pmg_dos = PhononDos.from_dict(raw["phonon_dos"])

    class Unserializable:
        """Eigendisplacements that fail when as_dict() splits them into lists."""

        @property
        def real(self) -> None:
            """Raise like a (slow) list conversion would happen."""
            raise AssertionError("eigendisplacements were serialized")

    bands.eigendisplacements = sentinel = Unserializable()  # ty: ignore[invalid-assignment]
    widget = mv.band_structure(band_structs=bands)
    assert "eigendisplacements" not in widget.band_structs
    np.testing.assert_array_equal(widget.band_structs["bands"], bands.bands)
    assert bands.eigendisplacements is sentinel  # input not mutated
    combined = mv.bands_and_dos(band_structs=bands, doses=pmg_dos)
    assert "eigendisplacements" not in combined.band_structs
    np.testing.assert_array_equal(combined.band_structs["bands"], bands.bands)
    np.testing.assert_array_equal(combined.doses["densities"], pmg_dos.densities)


def test_xrd_pymatgen_calculator_pattern() -> None:
    """XRDCalculator patterns sync their reflections with hkls and d spacings."""
    pattern = XRDCalculator().get_pattern(pmg_cubic(["Cs", "Cl"], a_len=4.12))
    widget = mv.xrd(pattern)
    assert widget.structures is None
    assert widget.patterns == {
        "x": pattern.x.tolist(),
        "y": pattern.y.tolist(),
        "hkls": [
            [peak | {"hkl": list(peak["hkl"])} for peak in peaks]
            for peaks in pattern.hkls
        ],
        "d_hkls": list(pattern.d_hkls),
    }
    assert widget.patterns["hkls"][:2] == [
        [{"hkl": [1, 0, 0], "multiplicity": 6}],
        [{"hkl": [1, 1, 0], "multiplicity": 12}],
    ]
    assert widget.patterns["d_hkls"][0] == 4.12  # (100) spacing of the 4.12 A cell


# === Widgets ===


def test_structure_widget_pymatgen_site_properties(
    fe3co4_disordered: dict[str, Any],
) -> None:
    """Disordered structures with site properties sync as plain-JSON as_dict()."""
    site_props = {
        "magmom": [[0, 0, 1], [0, 0, -1]],
        "force": [[1.0, 1.0, 1.0], [-1.0, -1.0, -1.0]],
    }
    struct = IStructure.from_dict(fe3co4_disordered).copy(site_properties=site_props)
    synced = StructureWidget(structure=struct).structure
    assert synced == json.loads(json.dumps(struct.as_dict()))
    assert [site["properties"] for site in synced["sites"]] == [
        {"magmom": [0, 0, 1], "force": [1.0, 1.0, 1.0]},
        {"magmom": [0, 0, -1], "force": [-1.0, -1.0, -1.0]},
    ]


def test_link_selection_pymatgen_structures() -> None:
    """Scatter clicks highlight the elements of linked pymatgen structures."""
    frames = [pmg_cubic(["Fe", "O"]), pmg_cubic(["Li", "O"])]
    scatter = ScatterPlotWidget(
        series=[{"x": [0, 1], "y": [0, 1], "point_ids": [0, 1]}]
    )
    ptable = PeriodicTableWidget()
    mv.link_selection(scatter, ptable, structures=frames)
    assert ptable.active_elements == ["Fe", "O"]
    scatter.active_point = {"series_idx": 0, "point_idx": 1}
    assert ptable.active_elements == ["Li", "O"]


def test_widget_volumetric_data_from_pymatgen() -> None:
    """VolumetricData gives one envelope per key, Chgcar values per cell volume."""
    struct = pmg_cubic(["Na"], a_len=2.0)
    rng = np.random.default_rng(seed=0)
    data = {"total": rng.random((2, 2, 3)), "diff": rng.random((2, 2, 3))}
    total, diff = StructureWidget(
        volumetric_data=[Chgcar(struct, data)]
    ).volumetric_data
    assert (diff["id"], diff["label"]) == ("diff", "diff")
    envelope_keys = ("format", "kind", "arrays")  # binary arrays and tags
    assert {key: val for key, val in total.items() if key not in envelope_keys} == {
        "id": "total",
        "lattice": struct.lattice.matrix.tolist(),
        "origin": [0.0, 0.0, 0.0],
        "periodic": True,
        "label": "total",
    }
    # float64 densities over the 8 A^3 cell volume, sent as float32 (eps 1.2e-7)
    np.testing.assert_allclose(
        decode_envelope(total)["values"], data["total"] / 8.0, rtol=6e-8, atol=0
    )
    # generic VolumetricData (ELFCAR, LOCPOT, ...) is passed through unscaled
    volume = VolumetricData(struct, {"total": data["total"]})
    (raw,) = StructureWidget(volumetric_data=[volume]).volumetric_data
    np.testing.assert_array_equal(
        decode_envelope(raw)["values"], data["total"].astype(np.float32)
    )

    # colliding data keys ("total" twice) load side by side via a prefix mapping
    payloads = StructureWidget(
        volumetric_data={"relaxed": Chgcar(struct, data), "initial": volume}
    ).volumetric_data
    assert [(pl["id"], pl["label"]) for pl in payloads] == [
        ("relaxed/total", "relaxed/total"),
        ("relaxed/diff", "relaxed/diff"),
        ("initial/total", "initial/total"),
    ]
    assert payloads[0]["arrays"] == total["arrays"]
    with pytest.raises(tl.TraitError, match=r"duplicates \['total'\].*prefix: volume"):
        StructureWidget(volumetric_data=[Chgcar(struct, data), volume])


@pytest.mark.parametrize("as_phase_diagram", [True, False])
def test_convex_hull_entries_from_pymatgen(as_phase_diagram: bool) -> None:
    """Phase diagrams and entries give composition, corrected energy and ID."""
    entries = pmg_li_o_entries()
    phase_diag = PhaseDiagram(entries)
    obj = phase_diag if as_phase_diagram else entries
    if as_phase_diagram:  # in PhaseDiagram.all_entries order
        entries = phase_diag.all_entries
    result = normalize_convex_hull_entries(obj)
    assert result == [
        {"composition": entry.composition.as_dict(), "energy": entry.energy}
        | ({"entry_id": "mp-3"} if getattr(entry, "entry_id", None) else {})
        for entry in entries
    ]
    corrected = {"composition": {"Li": 3, "O": 1}, "energy": -16.3, "entry_id": "mp-3"}
    assert corrected in result
    # sibling widgets take the same entries (the chemical potential one raised)
    for widget_cls in (ConvexHullWidget, ChemPotDiagramWidget):
        assert widget_cls(obj).entries == result


def test_convex_hull_entries_reject_transformed_entries() -> None:
    """Grand-potential and compound phase diagrams raise."""
    entries = pmg_li_o_entries()
    for phase_diag in (
        GrandPotentialPhaseDiagram(entries, {Element("O"): -5}),
        CompoundPhaseDiagram(entries, [Composition("Li"), Composition("Li2O2")]),
    ):
        with pytest.raises(
            TypeError, match=r"original entries \(entry\.original_entry"
        ):
            normalize_convex_hull_entries(phase_diag)


# === Trajectories ===


H2_CATION = Molecule(["H", "H"], H2_COORDS, charge=1, spin_multiplicity=2)
H2_TRIPLET = Molecule(["H", "H"], H2_COORDS, spin_multiplicity=3)
DUMMY = pmg_cubic([DummySpecies("X"), "Si"])
FE2_MAGNETIC = pmg_cubic(["Fe", "Fe"], site_properties={"magmom": [1, -1]})


@pytest.mark.parametrize(
    "frames",
    [
        # frames convert to structure dicts, which fall back as in test_binary.py
        [pmg_cubic([{"Fe": 0.5, "Co": 0.5}])],  # disordered
        [H2_CATION],
        [Atoms("H2", H2_COORDS, cell=[0.009] * 3, pbc=True)],  # 7e-7 A^3 cell
        # pymatgen Trajectories are read from their arrays instead
        Trajectory.from_structures([DUMMY, DUMMY]),
        Trajectory.from_structures([pmg_cubic([Species("Fe", 2), Species("O", -2)])]),
        Trajectory.from_structures([FE2_MAGNETIC]),  # no 3-vector site property
        Trajectory.from_molecules([H2_CATION]),
        Trajectory.from_molecules([H2_TRIPLET]),
    ],
)
def test_unsupported_pymatgen_ase_frames_fall_back_to_json(frames: Any) -> None:
    """Frames binary can't hold losslessly sync as JSON MatterViz reads."""
    payload = TrajectoryWidget(trajectory=frames).trajectory
    assert "format" not in payload
    if isinstance(frames, Trajectory):
        assert payload["@class"] == "Trajectory"
        assert len(payload["coords"]) == len(frames)
    else:
        synced = [frame["structure"] for frame in payload["frames"]]
        expected = [json.loads(json.dumps(structure_dict(frame))) for frame in frames]
        assert synced == expected


@pytest.mark.parametrize("step", [0, -1, np.nan, np.inf, True, "2"])
def test_invalid_pymatgen_time_step(step: Any) -> None:
    """Live and serialized trajectories reject invalid time steps before encoding."""
    cell = np.eye(3) * 10
    traj = Trajectory(["Si"], np.zeros((1, 1, 3)), lattice=cell, time_step=step)
    for value in (traj, traj.as_dict()):
        with pytest.raises(
            tl.TraitError, match="time_step value must be finite and > 0"
        ):
            TrajectoryWidget(trajectory=value)


@pytest.mark.parametrize("monty_coords", [False, True])
def test_serialized_pymatgen_trajectory(monty_coords: bool) -> None:
    """Serialized pymatgen Trajectories sync as JSON."""
    coords: Any = [[[0, 0, 0]] * 4] * 3
    if monty_coords:
        coords = {"@module": "numpy", "@class": "array", "dtype": "float64"} | {
            "data": coords
        }
    ferric = {"element": "Fe", "oxidation_state": 3, "occu": 0.5}
    serialized = {
        "@class": "Trajectory",
        "coords": coords,
        "lattice": np.eye(3) * 3,
        "species": ["O", 26, "Fe2+", ferric],
    }
    widget = mv.trajectory(trajectory=serialized)
    assert widget.trajectory == {
        "@class": "Trajectory",
        "coords": coords,
        "lattice": (np.eye(3) * 3).tolist(),
        "species": ["O", 26, "Fe2+", ferric],
    }
    molecule = {"@class": "Trajectory", "coords": [[[0, 0, 0]]], "species": ["H"]}
    assert TrajectoryWidget(trajectory=molecule | {"lattice": None}).trajectory == (
        molecule | {"lattice": None}
    )


def test_pymatgen_structure_sequence_trajectory() -> None:
    """Lists of pymatgen structures and pymatgen Trajectories sync as binary frames."""
    structures = [pmg_cubic(["Fe", "Fe"], 3.0 + idx * 0.1) for idx in range(3)]
    arrays = decode_envelope(TrajectoryWidget(trajectory=structures).trajectory)
    traj = Trajectory.from_structures(structures, constant_lattice=False)
    traj_arrays = decode_envelope(TrajectoryWidget(trajectory=traj).trajectory)
    expected = {
        "positions": np.array([struct.cart_coords for struct in structures], "f4"),
        "numbers": [26, 26],
        "lattice": [struct.lattice.matrix for struct in structures],
    }
    assert traj_arrays.keys() == arrays.keys() == expected.keys()
    for name, values in expected.items():
        np.testing.assert_array_equal(arrays[name], values)
        np.testing.assert_array_equal(traj_arrays[name], values)


@pytest.mark.parametrize("shape", [(6,), (3, 3)])
def test_ase_stress_transfer(shape: tuple[int, ...]) -> None:
    """ASE stress (Voigt or 3x3) arrives as binary frame_stress in given order."""
    frames = [Atoms("H", positions=[[idx, 0, 0]]) for idx in range(2)]
    tensors = np.random.default_rng(seed=0).normal(size=(len(frames), *shape))
    for atoms, stress in zip(frames, tensors, strict=True):
        atoms.calc = SinglePointCalculator(atoms, stress=stress)

    widget = TrajectoryWidget(trajectory=frames)
    wire = decode_envelope(widget.trajectory)["frame_stress"]
    assert wire.dtype == np.dtype("<f8")
    np.testing.assert_array_equal(wire, tensors.reshape(2, -1))


@pytest.mark.parametrize(
    ("symbols", "positions", "cell", "energy"),
    [
        pytest.param(
            "H2O", [[0, 0, 0], [0, 0, 1], [0, 1, 0]], None, -1.5, id="molecule"
        ),
        pytest.param(
            "Fe2", [[0, 0, 0], [0.5, 0.5, 0.5]], [3, 3, 3], -2.0, id="periodic"
        ),
    ],
)
@pytest.mark.parametrize("atoms_cls", [Atoms, MSONAtoms])
def test_trajectory_widget_with_ase_atoms(
    symbols: str,
    positions: list[list[float]],
    cell: list[int] | None,
    energy: float,
    atoms_cls: type[Atoms],
) -> None:
    """ASE frames keep info and calculator results, with or without a cell."""
    atoms = atoms_cls(symbols, positions=positions, cell=cell, pbc=cell is not None)
    atoms.info = {"temperature": 300}
    forces = np.zeros((len(atoms), 3))
    forces[0] = [0.0, 0.0, 2.0]
    atoms.calc = SinglePointCalculator(atoms, energy=energy, forces=forces)
    payload = TrajectoryWidget(trajectory=atoms).trajectory
    arrays = decode_envelope(payload)
    # positions sync as float32 (eps 1.2e-7)
    np.testing.assert_allclose(arrays["positions"][0], positions, rtol=0, atol=1e-7)
    assert arrays["numbers"].tolist() == atoms.numbers.tolist()
    # a molecule has no cell (and so no pbc); a periodic frame keeps its cell
    assert ("lattice" in arrays) == (cell is not None)
    assert payload.get("pbc") == (atoms.pbc.tolist() if cell else None)
    assert arrays["temperature"].tolist() == [300]
    assert arrays["energy"].tolist() == [energy]
    assert arrays["force"][0].tolist() == forces.tolist()

    step_frame = {"structure": atoms, "step": 7}
    step_arrays = decode_envelope(TrajectoryWidget(trajectory=[step_frame]).trajectory)
    assert step_arrays["steps"].tolist() == [7]
    assert step_arrays["energy"].tolist() == [energy]
    assert "metadata" not in payload
    atoms.set_velocities(np.eye(len(atoms), 3))
    # 1 A per ASE time unit (10.1805 fs) is 0.0982269 A/fs, synced as float32
    expected_vel = 0.0982269 * np.eye(len(atoms), 3)
    # the unit labels VACF and hotspot values
    mapping_frame = MappingProxyType(step_frame)
    for frames in (atoms, [step_frame], [mapping_frame], {"frames": [step_frame]}):
        payload = TrajectoryWidget(trajectory=frames).trajectory
        assert payload["metadata"] == {"velocity_unit": "A/fs"}
        if isinstance(frames, dict):  # syncs as JSON
            sites = payload["frames"][0]["structure"]["sites"]
            velocities = [[site["properties"]["velocity"] for site in sites]]
        else:
            velocities = decode_envelope(payload)["velocity"]
        np.testing.assert_allclose(velocities[0], expected_vel, rtol=1e-6)
    moving, at_rest = atoms.copy(), atoms.copy()
    at_rest.set_velocities(np.zeros((len(atoms), 3)))
    # alone they show no velocities, which would recolor its magmom arrows
    assert "velocity" not in structure_dict(at_rest)["sites"][0]["properties"]
    for frames in ([at_rest, moving], [moving, at_rest], [at_rest, at_rest]):
        payload = TrajectoryWidget(trajectory=frames).trajectory
        expected = [expected_vel * (frame is moving) for frame in frames]
        velocities = decode_envelope(payload)["velocity"]
        np.testing.assert_allclose(velocities, expected, rtol=1e-6)
