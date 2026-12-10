"""pymatgen, ASE and phonopy inputs convert to the dicts widgets sync (and match
pymatgen or phonopy references where those are the ground truth). Every
other test uses structure dicts. Optional libraries are imported inside each test
via pytest.importorskip, so this module runs with any subset of them installed.
"""

from __future__ import annotations

import json
import lzma
from typing import TYPE_CHECKING, Any, get_args

import numpy as np
import pandas as pd
import pytest
import traitlets as tl

import matterviz as mv
from matterviz import hierarchy
from matterviz.compositions import count_elements, count_formulas
from matterviz.data import TEST_FILES
from matterviz.interop import site_occupancies, structure_composition, structure_dict
from matterviz.structures import normalize_structures, structure_formula
from matterviz.typing import ElemCountMode
from matterviz.widgets import (
    BandsAndDosWidget,
    BrillouinZoneWidget,
    ChemPotDiagramWidget,
    CompositionWidget,
    ConvexHullWidget,
    PeriodicTableWidget,
    RdfPlotWidget,
    ScatterPlotWidget,
    StructureWidget,
    TrajectoryWidget,
    XrdWidget,
)
from matterviz.widgets._normalize import (
    normalize_convex_hull_entries,
    normalize_xrd_pattern,
    structure_to_dict,
)
from tests.conftest import SI_STRUCTS
from tests.widgets.conftest import decode_envelope


if TYPE_CHECKING:
    from collections.abc import Hashable
    from typing import Literal


H2O_SPECIES = ["H", "H", "O"]
H2O_COORDS = [[0, 0, 0], [0, 0, 1.5], [0, 0, 0.75]]
BCC_COORDS = [[0, 0, 0], [0.5, 0.5, 0.5]]
CELL = np.eye(3) * 10
SR_SE_DOC = f"{TEST_FILES}/phonons/mp-2758-Sr4Se4-pbe.json.xz"


def pmg_structure(struct: dict[str, Any]) -> Any:
    """Pymatgen Structure of a structure dict (skips without pymatgen)."""
    pmg_core = pytest.importorskip("pymatgen.core")
    return pmg_core.Structure.from_dict(struct)


def pmg_cubic(species: list[Any], a_len: float = 3.0, **kwargs: Any) -> Any:
    """Pymatgen Structure in a cubic cell with sites at the origin and body center."""
    pymatgen_core = pytest.importorskip("pymatgen.core")
    lattice = pymatgen_core.Lattice.cubic(a_len)
    coords = BCC_COORDS[: len(species)]
    return pymatgen_core.Structure(lattice, species, coords, **kwargs)


def pmg_diffraction_pattern(n_peaks: int = 5) -> Any:
    """Mock pymatgen DiffractionPattern with float64 arrays and n_peaks hkls."""
    xrd = pytest.importorskip("pymatgen.analysis.diffraction.xrd")
    hkls = [(1, 0, 0), (1, 1, 0), (1, 1, 1), (2, 0, 0), (2, 1, 0)][:n_peaks]
    return xrd.DiffractionPattern(
        x=np.array([10.0, 20.0, 30.0, 40.0, 50.0][:n_peaks]),
        y=np.array([100.0, 50.0, 75.0, 25.0, 60.0][:n_peaks]),
        hkls=[[{"hkl": hkl}] for hkl in hkls],
        d_hkls=np.array([2.5, 2.0, 1.8, 1.5, 1.3][:n_peaks]),
    )


def pmg_li_o_entries() -> list[Any]:
    """Li-O pymatgen PDEntries plus a ComputedEntry with an energy correction."""
    pytest.importorskip("pymatgen")
    from pymatgen.analysis.phase_diagram import PDEntry
    from pymatgen.core import Composition
    from pymatgen.entries.computed_entries import ComputedEntry

    formula_energies = [("Li", -1.9), ("O", -4.2), ("Li2O", -14.3), ("Li2O2", -16.0)]
    entries = [PDEntry(Composition(form), energy) for form, energy in formula_energies]
    return [*entries, ComputedEntry("Li3O", -16.0, correction=-0.3, entry_id="mp-3")]


# === Structures, compositions, symmetry, chemical environments ===


@pytest.mark.parametrize(
    ("kind", "expected_keys"),
    [
        ("structure", ["Si2"]),
        ("istructure", ["Si2"]),
        ("atoms", ["Si2"]),
        ("imolecule", ["H2 O1"]),
        ("list", ["1 Si2", "2 H2 O1"]),  # 1-based index and formula
        ("dict", ["si", "h2o"]),
        ("series", ["s"]),
    ],
)
def test_normalize_structures_pymatgen_ase(
    kind: str, expected_keys: list[Hashable], ase_atoms: tuple[Any, Any]
) -> None:
    """Pymatgen Structures/Molecules and ASE Atoms normalize to structure dicts."""
    pytest.importorskip("pymatgen")
    from pymatgen.core import IMolecule, IStructure, Molecule

    si_istruct = IStructure.from_sites(pmg_structure(SI_STRUCTS[0]))
    h2o = Molecule(H2O_SPECIES, H2O_COORDS)
    input_raw = {
        "structure": pmg_structure(SI_STRUCTS[0]),
        "istructure": si_istruct,
        "atoms": ase_atoms[0],
        "imolecule": IMolecule.from_sites(h2o),
        "list": [ase_atoms[0], h2o],
        "dict": {"si": ase_atoms[1], "h2o": h2o},
        "series": pd.Series([si_istruct], index=["s"]),
    }[kind]
    struct_dict = normalize_structures(input_raw)
    assert list(struct_dict) == expected_keys
    assert all(isinstance(struct["sites"], list) for struct in struct_dict.values())


@pytest.mark.parametrize("fixture", ["pmg_structures", "ase_atoms"])
def test_structure_dict_geometry(fixture: str, request: pytest.FixtureRequest) -> None:
    """Pymatgen and ASE inputs keep lattice, positions, species and pbc."""
    struct_dicts = normalize_structures(request.getfixturevalue(fixture))
    assert list(struct_dicts) == ["1 Si2", "2 Si2 Ru2 Pr2"]
    for struct, expected in zip(struct_dicts.values(), SI_STRUCTS, strict=True):
        lattice, expected_lattice = struct["lattice"], expected["lattice"]
        np.testing.assert_allclose(
            lattice["matrix"], expected_lattice["matrix"], rtol=0, atol=1e-12
        )
        np.testing.assert_allclose(
            [site["xyz"] for site in struct["sites"]],
            [site["xyz"] for site in expected["sites"]],
            rtol=0,
            atol=1e-12,
        )
        assert site_occupancies(struct) == site_occupancies(expected)
        assert list(lattice["pbc"]) == [True] * 3


def test_structure_dict_pymatgen_species_and_molecules() -> None:
    """Oxidation states sum per element; dummy species and bad occupancies raise."""
    pytest.importorskip("pymatgen")
    from pymatgen.core import DummySpecies, IStructure, Lattice, Molecule, Species

    site_species = [{Species("Fe", 2): 0.25, Species("Fe", 3): 0.5}, "O"]
    pmg_struct = IStructure(Lattice.cubic(3), site_species, [[0, 0, 0], [0.5] * 3])
    assert site_occupancies(structure_dict(pmg_struct)) == [{"Fe": 0.75}, {"O": 1}]

    h2o = Molecule(H2O_SPECIES, H2O_COORDS)
    mol = structure_dict(h2o)
    assert mol.get("lattice") is None
    np.testing.assert_allclose([site["xyz"] for site in mol["sites"]], h2o.cart_coords)

    dummy = IStructure(Lattice.cubic(3), [DummySpecies("X"), "Fe"], BCC_COORDS)
    with pytest.raises(ValueError, match="X is not an element"):
        site_occupancies(structure_dict(dummy))
    zero_fe = {"sites": [{"species": [{"element": "Fe", "occu": 0}, {"element": "O"}]}]}
    assert structure_composition(zero_fe) == {"O": 1}  # zero occupancy: no Fe
    for bad_occu in (None, -0.5, float("nan"), True, "1"):
        sites = [{"species": [{"element": "Fe", "occu": bad_occu}], "xyz": [0] * 3}]
        with pytest.raises(ValueError, match="occu must be a finite number >= 0"):
            site_occupancies({"sites": sites})


def test_structure_dict_pymatgen_ase(ase_atoms: tuple[Any, Any]) -> None:
    """Pymatgen objects keep their as_dict(), ASE Atoms become pymatgen-style dicts."""
    pmg_struct = pmg_structure(SI_STRUCTS[0]).add_oxidation_state_by_element({"Si": 4})
    assert structure_dict(pmg_struct) == pmg_struct.as_dict()  # keeps Si4+
    periodic = structure_dict(ase_atoms[0])
    assert periodic["lattice"]["pbc"] == [True, True, True]
    site_species = [site["species"] for site in periodic["sites"]]
    assert site_species == [[{"element": "Si", "occu": 1}]] * 2
    assert structure_to_dict(ase_atoms[0]) == periodic

    atoms_with_info = ase_atoms[0].copy()
    atoms_with_info.info = {"energy": -3.5, "source": "dft"}
    info_dict = structure_dict(atoms_with_info)
    assert info_dict["properties"] == {"energy": -3.5, "source": "dft"}
    widget_struct = mv.structure(atoms_with_info).structure
    assert widget_struct["properties"] == info_dict["properties"]
    # ASE's CIF reader stores a Spacegroup object, synced as its number
    from ase.spacegroup import Spacegroup

    from_cif = ase_atoms[0].copy()
    from_cif.info["spacegroup"] = Spacegroup(225)
    assert mv.structure(from_cif).structure["properties"]["spacegroup"] == 225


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
    ase = pytest.importorskip("ase")
    atoms = ase.Atoms("Si2", positions=[[0, 0, 0], [1, 1, 1]], cell=cell, pbc=pbc)
    with pytest.raises(ValueError, match=match):
        structure_dict(atoms)


@pytest.mark.parametrize("kind", ["pymatgen", "ase", "ase_subclass"])
def test_spacegroup_widgets_take_pymatgen_ase(
    kind: str, ase_atoms: tuple[Any, Any], pmg_structures: tuple[Any, Any]
) -> None:
    """Pymatgen and ASE structures (caller-defined ASE subclasses too) sync as the
    structure dicts MatterViz finds space groups of, keyed by a Series' index.
    """
    from ase import Atoms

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


def test_site_environments_chemenv_matches_pymatgen() -> None:
    """ChemEnv site environments keep pymatgen's symbols and CNs."""
    pytest.importorskip("pymatgen")
    from pymatgen.analysis.chemenv.coordination_environments import (
        chemenv_strategies,
        coordination_geometry_finder,
        structure_environments,
    )
    from pymatgen.core import Structure

    pmg_struct = Structure.from_file(
        f"{TEST_FILES}/structures/mp-1207297-Ac2Br2O1-tetragonal.json.gz"
    )
    finder = coordination_geometry_finder.LocalGeometryFinder()
    finder.setup_parameters(structure_refinement="none")
    finder.setup_structure(pmg_struct)
    lse = structure_environments.LightStructureEnvironments.from_structure_environments(
        chemenv_strategies.SimplestChemenvStrategy(),
        finder.compute_structure_environments(),
    )
    expected = [envs[0]["ce_symbol"] for envs in lse.coordination_environments or []]
    envs = hierarchy.site_environments(lse)
    assert [symbol for _, symbol in envs] == expected
    assert [cn for cn, _ in envs] == [int(sym.split(":")[1]) for sym in expected]


@pytest.mark.parametrize("count_mode", get_args(ElemCountMode))
def test_count_elements_pymatgen_compositions(count_mode: ElemCountMode) -> None:
    """Pymatgen Compositions, charged species included, count like formula strings."""
    pytest.importorskip("pymatgen")
    from pymatgen.core import Composition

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
    pytest.importorskip("pymatgen")
    from pymatgen.core import Composition

    df_out = count_formulas(["Fe2O3", Composition("Fe4O6"), Composition("FeO")])
    assert list(df_out.itertuples(index=False, name=None)) == [("binary", "Fe-O", 3)]
    df_out = count_formulas([Composition("Fe2O3")], group_by="formula")
    assert df_out["formula"].tolist() == ["Fe2 O3"]  # str(Composition) has amounts

    structure = pmg_cubic(["Fe", "O"])
    widget = mv.chem_sys_hierarchy([structure, Composition("LiPO4"), "FeO"])
    assert [(root["label"], root["children"]) for root in widget.data] == [
        ("binary", [{"id": "binary/Fe-O", "label": "Fe-O", "value": 2}]),
        ("ternary", [{"id": "ternary/Li-O-P", "label": "Li-O-P", "value": 1}]),
    ]


# === Phonons ===


@pytest.mark.parametrize("project", ["element", "site"])
def test_pymatgen_phonon_dos(
    complete_phonon_dos: dict[str, Any], project: Literal["element", "site"]
) -> None:
    """PhononDos plots its total, CompletePhononDos projects per element or site."""
    pytest.importorskip("pymatgen")
    from pymatgen.phonon.dos import CompletePhononDos, PhononDos

    freqs = complete_phonon_dos["frequencies"]
    total, site_densities = (
        complete_phonon_dos["densities"],
        complete_phonon_dos["pdos"],
    )
    pmg_struct = pmg_cubic(["Na", "Cl"], a_len=5.64)
    pmg_dos = CompletePhononDos(
        pmg_struct,
        PhononDos(freqs, total),
        dict(zip(pmg_struct, site_densities, strict=True)),
    )
    widget = mv.phonon_dos({"A": PhononDos(freqs, total), "B": pmg_dos})
    for label in "AB":
        np.testing.assert_array_equal(widget.doses[label]["densities"], total)
        assert "pdos" not in widget.doses[label]

    widget = mv.phonon_dos(pmg_dos, project=project)
    expected = mv.phonon_dos(complete_phonon_dos, project=project)
    expected_names = {"Na", "Cl"} if project == "element" else {"Na1", "Cl2"}
    assert set(widget.doses) == set(expected.doses) == expected_names | {"Total"}
    for name, doc in widget.doses.items():
        np.testing.assert_array_equal(
            doc["densities"], expected.doses[name]["densities"]
        )


def test_pymatgen_phonon_db_doc() -> None:
    """PhononDBDoc keeps plotted dicts; band structures convert without mutation."""
    pytest.importorskip("pymatgen")
    from pymatgen.phonon.bandstructure import PhononBandStructureSymmLine
    from pymatgen.phonon.dos import PhononDos

    from matterviz.phonons import PhononDBDoc

    with lzma.open(SR_SE_DOC, mode="rt") as file:
        raw = json.load(file)
    doc = PhononDBDoc.from_dict(raw)
    assert doc.structure == raw["structure"]
    assert doc.phonon_bandstructure == raw["phonon_bandstructure"]
    bands = PhononBandStructureSymmLine.from_dict(raw["phonon_bandstructure"])
    pmg_dos = PhononDos.from_dict(raw["phonon_dos"])
    widget = mv.bands_and_dos(
        band_structs=doc.phonon_bandstructure, doses=doc.phonon_dos
    )
    np.testing.assert_array_equal(widget.band_structs["bands"], bands.bands)
    np.testing.assert_array_equal(widget.doses["densities"], pmg_dos.densities)

    bands.eigendisplacements = np.ones((*bands.bands.shape, bands.nb_bands // 3, 3))
    assert "eigendisplacements" in bands.as_dict()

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


# === XRD ===


@pytest.fixture(scope="module")
def pymatgen_xrd_inputs() -> dict[str, Any]:
    """Pymatgen Bi2Zr2O7 structure, its XRDCalculator pattern and a mock pattern."""
    pytest.importorskip("pymatgen")
    from pymatgen.analysis.diffraction.xrd import XRDCalculator
    from pymatgen.core import Structure

    struct = Structure.from_file(f"{TEST_FILES}/xrd/Bi2Zr2O7-Fm3m-experimental-sqs.cif")
    xrd = XRDCalculator().get_pattern(struct)
    return {"struct": struct, "xrd": xrd, "mock": pmg_diffraction_pattern()}


@pytest.mark.parametrize(
    ("kind", "expected_key"),
    [
        ("mock", "mock"),
        ("xrd", "xrd"),
        ("struct", "struct"),
        ("istructure", "struct"),
        ("ase", "struct"),
    ],
)
def test_pymatgen_xrd_inputs(
    kind: str, expected_key: str, pymatgen_xrd_inputs: dict[str, Any]
) -> None:
    """DiffractionPatterns sync as patterns, structures as dicts for MatterViz."""
    inputs, expected = pymatgen_xrd_inputs, pymatgen_xrd_inputs[expected_key]
    if kind == "istructure":
        obj = pytest.importorskip("pymatgen.core").IStructure.from_sites(
            inputs["struct"]
        )
    elif kind == "ase":
        adaptor = pytest.importorskip("pymatgen.io.ase").AseAtomsAdaptor
        obj = adaptor.get_atoms(inputs["struct"])
    else:
        obj = inputs[kind]
    widget = mv.xrd_plot(obj, style="height: 300px")
    if kind in ("mock", "xrd"):
        assert widget.structures is None
        for key in ("x", "y"):
            np.testing.assert_array_equal(widget.patterns[key], getattr(expected, key))
        assert len(widget.patterns["hkls"]) == len(expected.hkls)
    else:
        assert widget.patterns is None
        assert site_occupancies(widget.structures) == site_occupancies(
            structure_dict(inputs["struct"])
        )


def test_pymatgen_xrd_raises() -> None:
    """Empty and invalid-intensity pymatgen DiffractionPatterns raise."""
    pytest.importorskip("pymatgen")
    from pymatgen.analysis.diffraction.xrd import DiffractionPattern

    with pytest.raises(ValueError, match="No intensities found"):
        mv.xrd_plot(DiffractionPattern([], [], [], []))
    with pytest.raises(ValueError, match="must be finite and non-negative"):
        mv.xrd_plot(DiffractionPattern([10], [-1], [[{"hkl": (1, 0, 0)}]], [1]))


# === Composition embeddings ===


def test_one_hot_encode_pymatgen_compositions() -> None:
    """Pymatgen Compositions (with oxidation states) encode like formula strings."""
    pytest.importorskip("pymatgen")
    from pymatgen.core import Composition

    from matterviz.cluster import one_hot_encode

    formulas = ["H2O", "CO2", "NaCl"]
    np.testing.assert_array_equal(
        one_hot_encode([Composition(formula) for formula in formulas]),
        one_hot_encode(formulas),
    )
    result = one_hot_encode(
        ["Fe2O3", Composition({"Fe3+": 2, "O2-": 3})],
        elements=["Fe", "O"],
        normalize=False,
    )
    np.testing.assert_array_equal(result, [[0.4, 0.6], [0.4, 0.6]])


def test_magpie_featurize_pymatgen_compositions() -> None:
    """Pymatgen Compositions, also of species, get their formulas' Magpie features."""
    from pymatgen.core import Composition

    from matterviz.cluster import magpie_featurize

    formulas = ["H2O", "CO2", "NaCl", "Fe2O3"]
    compositions = [*map(Composition, formulas[:3]), Composition({"Fe3+": 2, "O2-": 3})]
    np.testing.assert_array_equal(
        magpie_featurize(compositions), magpie_featurize(formulas)
    )


# === Widgets ===


def test_composition_widget_pymatgen_composition() -> None:
    """A pymatgen Composition syncs as its element amounts."""
    pytest.importorskip("pymatgen.core")
    from pymatgen.core import Composition

    comp = Composition(
        "Li0.1Na0.05K0.05Mg0.1Ca0.05Ba0.05Al0.1Si0.2Ti0.05V0.05Cr0.05"
        "Mn0.1Fe0.15Co0.05Ni0.05Cu0.05Zn0.05O1.0"
    )
    assert CompositionWidget(composition=comp).composition == comp.as_dict()


def test_structure_widget_pymatgen_site_properties(
    fe3co4_disordered: dict[str, Any],
) -> None:
    """Disordered structures with site properties sync as plain-JSON as_dict()."""
    pytest.importorskip("pymatgen.core")
    from pymatgen.core import IStructure

    site_props = {
        "magmom": [[0, 0, 1], [0, 0, -1]],
        "force": [[1.0, 1.0, 1.0], [-1.0, -1.0, -1.0]],
    }
    struct = IStructure.from_dict(fe3co4_disordered).copy(site_properties=site_props)
    widget = StructureWidget(structure=struct)
    assert widget.structure == json.loads(json.dumps(struct.as_dict()))
    sites = widget.structure["sites"]
    site_prop_keys = {key for site in sites for key in site["properties"]}
    assert site_prop_keys == {"magmom", "force"}


@pytest.mark.parametrize(
    ("widget_cls", "trait"),
    [
        (RdfPlotWidget, "structures"),
        (BandsAndDosWidget, "structure"),
        (BrillouinZoneWidget, "structure"),
    ],
)
def test_widgets_accept_pymatgen_structure(widget_cls: type, trait: str) -> None:
    """Structure traits take pymatgen Structures; Brillouin zones reject Molecules."""
    pytest.importorskip("pymatgen.core")
    from pymatgen.core import Molecule

    pmg_struct = pmg_cubic(["Si"])
    synced = getattr(widget_cls(**{trait: pmg_struct}), trait)
    # as JSON (RdfPlotWidget syncs pbc as a list, pymatgen's as_dict() a tuple)
    as_json = json.loads(json.dumps(pmg_struct.as_dict()))
    assert json.loads(json.dumps(synced)) == as_json
    if widget_cls is not RdfPlotWidget:
        with pytest.raises(tl.TraitError, match="periodic structure"):
            widget_cls(structure=Molecule(["H", "H"], [[0, 0, 0], [0, 0, 0.74]]))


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
    pytest.importorskip("pymatgen.core")
    from pymatgen.io.vasp.outputs import Chgcar, VolumetricData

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


# === Phase diagrams, XRD, vasprun ===


@pytest.mark.parametrize("source", ["pymatgen", "entries", "generator"])
def test_normalize_convex_hull_entries_pymatgen(source: str) -> None:
    """Phase diagrams and entries give composition, corrected energy and ID."""
    entries = pmg_li_o_entries()
    from pymatgen.analysis.phase_diagram import PhaseDiagram

    phase_diag = PhaseDiagram(entries)
    if source == "pymatgen":  # in PhaseDiagram.all_entries order
        entries = phase_diag.all_entries
    obj = {
        "pymatgen": phase_diag,
        "entries": entries,
        "generator": (entry for entry in entries),
    }[source]
    result = normalize_convex_hull_entries(obj)
    assert result == [
        {"composition": entry.composition.as_dict(), "energy": entry.energy}
        | ({"entry_id": "mp-3"} if getattr(entry, "entry_id", None) else {})
        for entry in entries
    ]
    if source != "generator":  # consumed above
        # sibling widgets take the same entries (the chemical potential one raised)
        for widget_cls in (ConvexHullWidget, ChemPotDiagramWidget):
            assert widget_cls(obj).entries == result


def test_normalize_convex_hull_entries_rejects_transformed_entries() -> None:
    """Grand-potential and compound phase diagrams raise."""
    pytest.importorskip("pymatgen")
    from pymatgen.analysis.phase_diagram import (
        CompoundPhaseDiagram,
        GrandPotentialPhaseDiagram,
    )
    from pymatgen.core import Composition, Element

    entries = pmg_li_o_entries()
    for phase_diag in (
        GrandPotentialPhaseDiagram(entries, {Element("O"): -5}),
        CompoundPhaseDiagram(entries, [Composition("Li"), Composition("Li2O2")]),
    ):
        with pytest.raises(
            TypeError, match=r"original entries \(entry\.original_entry"
        ):
            normalize_convex_hull_entries(phase_diag)


def test_normalize_xrd_pattern_diffraction_pattern() -> None:
    """DiffractionPatterns become sticks with hkls or profiles without."""
    pattern = pmg_diffraction_pattern(3)
    from pymatgen.analysis.diffraction.xrd import DiffractionPattern

    x_vals, y_vals, hkls = pattern.x, pattern.y, pattern.hkls
    profile = {"x": [10, 20, 30], "y": [100, 50, 75], "kind": "profile"}
    for no_hkls in (None, []):
        measured = DiffractionPattern(x_vals, y_vals, no_hkls, no_hkls)
        assert normalize_xrd_pattern(measured) == profile
    computed = normalize_xrd_pattern(DiffractionPattern(x_vals, y_vals, hkls, None))
    result = normalize_xrd_pattern(pattern)
    assert computed is not None
    assert result is not None
    assert "kind" not in computed
    assert "kind" not in result
    assert result["x"] == [10.0, 20.0, 30.0]
    assert result["d_hkls"] == [2.5, 2.0, 1.8]
    assert type(result["x"][0]) is float
    assert type(result["d_hkls"][0]) is float
    assert result["hkls"][0][0]["hkl"] == [1, 0, 0]
    assert type(result["hkls"][0][0]["hkl"][0]) is int


def test_xrd_widget_labeled_diffraction_patterns() -> None:
    """{label: pattern} mappings normalize patterns, keeping order and d_hkls."""
    computed = pmg_diffraction_pattern(2)
    widget = mv.xrd_plot({"pmg": computed, "dict": {"x": [10], "y": [1]}})
    assert widget.patterns["pmg"]["d_hkls"] == [2.5, 2.0]
    widget = XrdWidget(patterns={"computed": computed, "scan": {"x": [5], "y": [1]}})
    assert list(widget.patterns) == ["computed", "scan"]
    assert widget.patterns["computed"]["hkls"][0] == [{"hkl": [1, 0, 0]}]
    assert widget.patterns["scan"] == {"x": [5], "y": [1], "kind": "profile"}


# === trajectories ===


@pytest.mark.parametrize(
    ("key", "value"),
    [
        *((key, value) for key in ("positions", "force") for value in (np.nan, np.inf)),
        *(("lattice", value) for value in (np.nan, np.inf)),
        # positions and forces sync as float32, lattices as float64
        ("positions", 1e39),
        ("force", 1e39),
    ],
)
def test_invalid_ase_frame_arrays(key: str, value: float) -> None:
    """Non-finite data and float32 overflow in ASE frames fail before a frame syncs."""
    pytest.importorskip("ase")
    from ase import Atoms

    atoms = Atoms("H", positions=[[0, 0, 0]], cell=[2, 2, 2], pbc=True)
    if key == "positions":
        atoms.positions[0, 0] = value
    elif key == "force":
        atoms.info["force"] = [[value, 0, 0]]
    else:
        atoms.cell[0, 0] = value
    match = (
        f"{key} (has non-finite value|beyond float32 range)"
        f"|non-finite (coordinates|lattice)|singular lattice"
    )
    with pytest.raises(tl.TraitError, match=match):
        TrajectoryWidget(trajectory=atoms)


def _fallback_cases() -> list[Any]:
    """Pymatgen/ASE frame lists and Trajectories the binary format can't hold."""
    from ase import Atoms
    from pymatgen.core import DummySpecies, Molecule, Species
    from pymatgen.core.trajectory import Trajectory

    fe2 = pmg_cubic(["Fe", "Fe"])
    dummy = pmg_cubic([DummySpecies("X"), "Si"])
    fe_o_oxidized = pmg_cubic([Species("Fe", 2), Species("O", -2)])
    zeros = np.zeros((2, 3))
    with_force = pmg_cubic(["Fe", "Fe"], site_properties={"force": zeros})
    alpha = pmg_cubic(["Fe", "Fe"], properties={"phase": "alpha"})
    h2_pos = [[0, 0, 0], [0, 0, 0.7]]
    h2_bulk = Atoms("H2", h2_pos, cell=np.eye(3) * 5, pbc=True)
    return [
        [fe2, pmg_cubic(["Fe", "Co"])],  # varying species
        [{"structure": fe2, "label": "relaxed"}],  # string frame property
        [pmg_cubic([{"Fe": 0.5, "Co": 0.5}])],  # disordered
        [fe2.copy(site_properties={"aux": [[0, 1, 2], [3, 4]]})],
        [with_force.copy(site_properties={"force_max": zeros})],
        [{"structure": alpha, "energy": -1}],  # string structure property
        [dummy, dummy],
        Trajectory.from_structures([dummy, dummy]),
        [pmg_cubic([])] * 2,  # zero atoms
        [fe_o_oxidized],
        [structure_dict(pmg_cubic([Species("Fe", 2), "O"]))],  # dict frame
        Trajectory.from_structures([fe_o_oxidized] * 2),
        [pmg_cubic(["Fe", "Fe"], labels=["Fe1", "Fe2"])],
        [Molecule(["H", "H"], h2_pos, charge=1, spin_multiplicity=2)],
        [Molecule(["H", "H"], h2_pos, spin_multiplicity=3)],
        [pmg_cubic(["Fe", "Fe"], charge=1)],
        # singular cell (2D slab without c): the JSON path pads it with vacuum
        [Atoms("H2", h2_pos, cell=[0.009] * 3, pbc=True)],
        [with_force.copy(site_properties={"forces": zeros})],  # force and forces
        [{"structure": fe2, "n_evals": 2**53 + 1}],  # float64 would round it
        [h2_bulk, Atoms("H2", h2_pos, cell=np.eye(3) * 5, pbc=[1, 1, 0])],  # pbc
        [Atoms("H2", h2_pos), h2_bulk],  # cell in only some frames
        [with_force, fe2],  # vector keys differ between frames
        # scalar/vector clash
        [{"structure": with_force.copy(site_properties={"vel": zeros}), "vel": 1.0}],
        [{"structure": fe2, "steps": 1.0}],  # reserved name
    ]


@pytest.mark.parametrize("case_idx", range(24))
def test_unsupported_pymatgen_ase_frames_fall_back_to_json(case_idx: int) -> None:
    """Frames binary can't hold losslessly sync as JSON MatterViz reads."""
    pytest.importorskip("ase")
    pytest.importorskip("pymatgen.core")
    cases = _fallback_cases()
    assert len(cases) == 24
    traj = TrajectoryWidget(trajectory=cases[case_idx]).trajectory
    assert "format" not in traj
    assert "frames" in traj or traj["@class"] == "Trajectory"


@pytest.mark.parametrize("step", [0, -1, np.nan, np.inf, True, "2"])
def test_invalid_pymatgen_time_step(step: Any) -> None:
    """Live and serialized trajectories reject invalid time steps before encoding."""
    pytest.importorskip("pymatgen.core")
    from pymatgen.core.trajectory import Trajectory

    traj = Trajectory(["Si"], np.zeros((1, 1, 3)), lattice=CELL, time_step=step)
    for value in (traj, traj.as_dict()):
        with pytest.raises(
            tl.TraitError, match="time_step value must be finite and > 0"
        ):
            TrajectoryWidget(trajectory=value)


@pytest.mark.parametrize("monty_coords", [False, True])
def test_serialized_pymatgen_trajectory(monty_coords: bool) -> None:
    """Serialized pymatgen Trajectories sync as JSON and describe their frames."""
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
    assert widget.describe() == {
        "widget_type": "trajectory",
        "n_frames": 3,
        "n_sites": 4,
    }
    molecule = {"@class": "Trajectory", "coords": [[[0, 0, 0]]], "species": ["H"]}
    assert TrajectoryWidget(trajectory=molecule | {"lattice": None}).trajectory == (
        molecule | {"lattice": None}
    )


@pytest.mark.parametrize("n_frames", [1, 3])
def test_pymatgen_structure_sequence_trajectory(n_frames: int) -> None:
    """Lists of pymatgen structures and pymatgen Trajectories sync as binary frames."""
    structures = [pmg_cubic(["Fe", "Fe"], 3.0 + idx * 0.1) for idx in range(n_frames)]
    from pymatgen.core.trajectory import Trajectory

    arrays = decode_envelope(TrajectoryWidget(trajectory=structures).trajectory)
    expected_pos = np.array([struct.cart_coords for struct in structures])
    np.testing.assert_allclose(arrays["positions"], expected_pos, rtol=0, atol=1e-6)
    assert arrays["numbers"].tolist() == [26, 26]
    expected_cells = [struct.lattice.matrix for struct in structures]
    # one shared [3, 3] cell when all frames agree, else [n_frames, 3, 3]
    expected_cells = expected_cells[0] if n_frames == 1 else expected_cells
    np.testing.assert_array_equal(arrays["lattice"], expected_cells)

    traj = Trajectory.from_structures(structures, constant_lattice=False)
    traj_arrays = decode_envelope(TrajectoryWidget(trajectory=traj).trajectory)
    np.testing.assert_array_equal(
        traj_arrays["positions"], expected_pos.astype("float32")
    )
    np.testing.assert_array_equal(traj_arrays["lattice"], expected_cells)


@pytest.mark.parametrize("shape", [(6,), (3, 3)])
def test_ase_stress_transfer(shape: tuple[int, ...]) -> None:
    """ASE stress (Voigt or 3x3) arrives as binary frame_stress in given order."""
    pytest.importorskip("ase")
    from ase import Atoms
    from ase.calculators.singlepoint import SinglePointCalculator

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
@pytest.mark.parametrize("mson_atoms", [False, True], ids=["Atoms", "MSONAtoms"])
def test_trajectory_widget_with_ase_atoms(
    symbols: str,
    positions: list[list[float]],
    cell: list[int] | None,
    energy: float,
    mson_atoms: bool,
) -> None:
    """ASE frames keep info and calculator results, with or without a cell."""
    ase = pytest.importorskip("ase")
    from ase.calculators.singlepoint import SinglePointCalculator
    from ase.units import fs

    pbc = cell is not None
    if mson_atoms:
        pytest.importorskip("pymatgen.core")
        from pymatgen.io.ase import MSONAtoms

        atoms = MSONAtoms(symbols, positions=positions, cell=cell, pbc=pbc)
    else:
        atoms = ase.Atoms(symbols, positions=positions, cell=cell, pbc=pbc)
    atoms.info = {"temperature": 300}
    forces = np.zeros((len(atoms), 3))
    forces[0] = [0.0, 0.0, 2.0]
    atoms.calc = SinglePointCalculator(atoms, energy=energy, forces=forces)
    payload = TrajectoryWidget(trajectory=atoms).trajectory
    arrays = decode_envelope(payload)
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
    atoms.set_momenta(np.ones((len(atoms), 3)))
    arrays = decode_envelope(TrajectoryWidget(trajectory=atoms).trajectory)
    # ASE momenta become velocities in Å/fs, synced as float32
    expected_vel = atoms.get_velocities() * fs
    np.testing.assert_allclose(arrays["velocity"][0], expected_vel, rtol=1.2e-7)
