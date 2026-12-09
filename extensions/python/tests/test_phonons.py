"""Tests for matterviz.phonons: PhononDBDoc, phonopy conversion and phonon_dos."""

from __future__ import annotations

import copy
import json
import lzma
from typing import TYPE_CHECKING, Any, Literal

import numpy as np
import pytest
import traitlets as tl

import matterviz as mv
from matterviz.data import TEST_FILES
from matterviz.phonons import PhononDBDoc, phonopy_bands_dict, phonopy_dos_dict


if TYPE_CHECKING:
    from tests.conftest import BandsDoses


def test_phonon_db_doc_deserialization() -> None:
    """from_dict and MontyDecoder keep raw dicts and drop unknown keys."""
    with lzma.open(f"{TEST_FILES}/phonons/mp-2758-Sr4Se4-pbe.json.xz", "rt") as source:
        raw = json.load(source)
    doc = PhononDBDoc.from_dict(raw)
    for key in ("structure", "phonon_bandstructure", "phonon_dos", "primitive"):
        assert getattr(doc, key) == raw[key]
    assert isinstance(doc.supercell, np.ndarray)
    assert doc.supercell.dtype == np.int32
    np.testing.assert_array_equal(doc.supercell, 2 * np.eye(3, dtype=int))
    assert doc.free_energies == raw["free_energies"]
    assert doc.formula is None
    assert not hasattr(doc, "builder_meta")
    with pytest.raises(TypeError, match="required positional arguments"):
        PhononDBDoc.from_dict({})

    monty_json = pytest.importorskip("monty.json")
    monty_doc = monty_json.MontyDecoder().process_decoded(raw)
    assert type(monty_doc) is PhononDBDoc
    assert monty_doc.phonon_dos == doc.phonon_dos


GRID_012 = {"frequencies": [0, 1, 2], "densities": [1, 2, 1]}


@pytest.mark.parametrize("labeled", [False, True])
def test_band_structure_widget_phonons(
    phonon_bands_doses_mp_2758: BandsDoses, labeled: bool
) -> None:
    """Band structures pass unlabeled or labeled, without eigendisplacements."""
    bands = phonon_bands_doses_mp_2758["bands"]
    widget = mv.band_structure(
        band_structs=bands if labeled else bands["DFT"], fermi_level=None
    )
    docs = widget.band_structs if labeled else {"DFT": widget.band_structs}
    assert set(docs) == ({"DFT", "MACE"} if labeled else {"DFT"})
    for label, doc in docs.items():
        assert doc["bands"] == bands[label]["bands"]
        assert "eigendisplacements" not in doc

    widget = mv.band_structure(
        band_structs=bands["DFT"], reference_frequency=1.5, style="height:9em"
    )
    assert (widget.reference_frequency, widget.style) == (1.5, "height:9em")
    assert "eigendisplacements" in bands["DFT"]  # input not mutated
    assert "eigendisplacements" not in widget.band_structs

    with pytest.raises(tl.TraitError, match="Unsupported type for band structure"):
        mv.band_structure(band_structs="invalid")


@pytest.mark.parametrize(
    ("stack", "sigma", "normalize"),
    [(False, 0, None), (True, 0.1, "max"), (False, 0.2, "integral"), (True, 0, "sum")],
)
def test_phonon_dos(
    phonon_doses: dict[str, dict[str, Any]],
    stack: bool,
    sigma: float,
    normalize: Literal["max", "sum", "integral"] | None,
) -> None:
    """Raw DOS data goes to the widget, smearing and normalization as traits."""
    if stack:  # MatterViz stacks by index, so stacked DOS must share a grid
        freqs = next(iter(phonon_doses.values()))["frequencies"]
        phonon_doses = {
            label: {**dos, "frequencies": freqs} for label, dos in phonon_doses.items()
        }
    widget = mv.phonon_dos(phonon_doses, stack=stack, sigma=sigma, normalize=normalize)
    assert isinstance(widget, mv.widgets.DosWidget)
    assert (widget.stack, widget.sigma, widget.normalize) == (stack, sigma, normalize)
    assert list(widget.doses) == list(phonon_doses)
    for label, dos in phonon_doses.items():
        assert widget.doses[label]["densities"] == dos["densities"]
        assert widget.doses[label]["frequencies"] == dos["frequencies"]

    single = mv.phonon_dos(next(iter(phonon_doses.values())))
    assert "densities" in single.doses  # unlabeled DOS is passed as is


@pytest.mark.parametrize(
    ("kwargs", "err_type", "match"),
    [
        (dict(doses={}), ValueError, "Empty DOS dict"),
        (
            dict(doses="invalid"),
            TypeError,
            r"phonon_dos takes pymatgen PhononDos.*got str for key ''",
        ),
        (dict(normalize="invalid"), tl.TraitError, "'normalize' trait"),
        (dict(project="invalid"), ValueError, "Invalid project='invalid'"),
        (dict(project="element"), TypeError, "project='element' needs a DOS with site"),
        (
            dict(
                doses={"a": GRID_012, "b": GRID_012 | {"frequencies": [0, 2, 4]}},
                stack=True,
            ),
            tl.TraitError,
            r"one grid, but \['b'\] differ from 'a'",
        ),
    ],
)
def test_phonon_dos_raises(
    phonon_doses: dict[str, dict[str, Any]],
    kwargs: dict[str, Any],
    err_type: type[Exception],
    match: str,
) -> None:
    """Reject invalid DOS inputs and options."""
    options = dict(kwargs)  # copy: don't mutate the shared parametrize dict
    doses = options.pop("doses", phonon_doses)
    with pytest.raises(err_type, match=match):
        mv.phonon_dos(doses, **options)


@pytest.mark.parametrize(
    ("project", "show_total", "labeled", "expected_names"),
    [
        ("element", True, False, {"Na", "Cl", "Total"}),
        ("site", False, False, {"Na1", "Cl2"}),
        ("element", True, True, {"Na", "Cl", "Total"}),  # prefixed with "A - " etc.
        ("site", False, True, {"Na1", "Cl2"}),
        (None, True, False, None),  # total DOS only, passed unlabeled
    ],
)
def test_phonon_dos_projection(
    complete_phonon_dos: dict[str, Any],
    project: Literal["element", "site"] | None,
    show_total: bool,
    labeled: bool,
    expected_names: set[str] | None,
) -> None:
    """Element/site projection plots each partial DOS (and optionally the total)."""
    doses = {"A": complete_phonon_dos, "B": complete_phonon_dos}
    # unlabeled, pdos comes as an array (checking it for truth used to raise)
    pdos_array = np.asarray(complete_phonon_dos["pdos"])
    array_pdos = {**complete_phonon_dos, "pdos": pdos_array}
    widget = mv.phonon_dos(
        doses if labeled else array_pdos,
        project=project,
        show_total=show_total,
    )
    if expected_names is None:
        assert widget.doses["densities"] == complete_phonon_dos["densities"]
        assert "pdos" not in widget.doses  # projected DOS reduced to its total
        return
    if labeled:
        expected_names = {f"{lbl} - {name}" for lbl in "AB" for name in expected_names}
    assert set(widget.doses) == expected_names
    na_dos, cl_dos = complete_phonon_dos["pdos"]
    projected = (
        {"Na": na_dos, "Cl": cl_dos}
        if project == "element"
        else {"Na1": na_dos, "Cl2": cl_dos}
    )
    expected = projected | {"Total": complete_phonon_dos["densities"]}
    for name, doc in widget.doses.items():
        np.testing.assert_array_equal(doc["densities"], expected[name.split(" - ")[-1]])


def test_bands_and_dos_widget_phonons(phonon_bands_doses_mp_2758: BandsDoses) -> None:
    """Bands and DOS share labels; stacked DOS need one frequency grid."""
    bands = phonon_bands_doses_mp_2758["bands"]
    doses = phonon_bands_doses_mp_2758["doses"]
    widget = mv.bands_and_dos(band_structs=bands, doses=doses, sigma=0.1, stack=False)
    assert set(widget.band_structs) == set(widget.doses) == {"DFT", "MACE"}
    assert (widget.sigma, widget.stack) == (0.1, False)
    # DFT and MACE DOS use different frequency grids, which MatterViz can't stack
    with pytest.raises(tl.TraitError, match=r"one grid, but \['MACE'\]"):
        mv.bands_and_dos(band_structs=bands, doses=doses, stack=True)
    with pytest.raises(tl.TraitError, match=r"one grid, but \['MACE'\]"):
        mv.dos(doses=doses, stack=True)
    list_and_tuple = {  # equal grids in different containers stack
        label: {"frequencies": grid, "densities": [1, 2]}
        for label, grid in (("list", [0, 1]), ("tuple", (0, 1)))
    }
    assert mv.dos(doses=list_and_tuple, stack=True).stack is True
    shared_grid = dict.fromkeys(doses, doses["DFT"])
    widget = mv.bands_and_dos(band_structs=bands, doses=shared_grid, stack=True)
    assert widget.stack is True

    widget = mv.bands_and_dos(band_structs=bands["DFT"], doses=doses["DFT"])
    assert "bands" in widget.band_structs
    assert "eigendisplacements" not in widget.band_structs
    assert "densities" in widget.doses

    for mismatched in ({"DFT": doses["DFT"]}, doses["DFT"]):
        with pytest.raises(tl.TraitError, match="must be identical"):
            mv.bands_and_dos(band_structs=bands, doses=mismatched)


def test_phonopy_inputs(phonopy_nacl: Any) -> None:
    """Phonopy band structures and DOS convert to dicts pymatgen reads back."""
    pytest.importorskip("pymatgen")
    from pymatgen.phonon.bandstructure import PhononBandStructureSymmLine
    from pymatgen.phonon.dos import CompletePhononDos

    phonopy_nacl.run_mesh([5, 5, 5])
    phonopy_nacl.run_total_dos(freq_pitch=1, use_tetrahedron_method=False)
    total_dos = phonopy_nacl.total_dos
    phonopy_nacl.run_band_structure(
        paths=[np.linspace([0, 0, 0], [1 / 2, 0, 0], 11)], labels=["Γ", "X"]
    )
    band_structure = phonopy_nacl.band_structure

    widget = mv.phonon_dos({"DFT": total_dos, "ML": total_dos})
    assert widget.doses["DFT"]["frequencies"] == total_dos.frequency_points.tolist()
    assert widget.doses["ML"]["densities"] == total_dos.dos.tolist()
    widget = mv.band_structure(band_structs={"NaCl": band_structure})
    assert np.shape(widget.band_structs["NaCl"]["bands"]) == (6, 11)
    widget = mv.bands_and_dos(band_structs=band_structure, doses=total_dos)
    assert widget.doses["densities"] == total_dos.dos.tolist()
    bands = widget.band_structs  # exact frequencies, no YAML round trip
    assert bands["bands"] == np.concatenate(band_structure.frequencies).T.tolist()
    assert bands["labels_dict"] == {"Γ": [0, 0, 0], "X": [0.5, 0, 0]}
    assert bands["branches"] == [{"start_index": 0, "end_index": 10, "name": "Γ-X"}]
    assert bands["has_nac"] is False
    # pymatgen's 2π reciprocal lattice of the primitive cell
    pmg_bands = PhononBandStructureSymmLine.from_dict(
        phonopy_bands_dict(band_structure)
        | {"eigendisplacements": {"real": [], "imag": []}}
    )
    np.testing.assert_allclose(
        pmg_bands.lattice_rec.matrix,
        2 * np.pi * np.linalg.inv(phonopy_nacl.primitive.cell).T,
        rtol=0,
        atol=0,
    )
    assert pmg_bands.structure is not None
    assert pmg_bands.structure.formula == "Na1 Cl1"
    assert [qpt.label for qpt in pmg_bands.qpoints[::10]] == ["Γ", "X"]

    with pytest.raises(ValueError, match="no total DOS: call run_total_dos first"):
        phonopy_dos_dict(type(phonopy_nacl)(phonopy_nacl.unitcell))
    phonopy_nacl.run_mesh([5, 5, 5], with_eigenvectors=True, is_mesh_symmetry=False)
    phonopy_nacl.run_total_dos(freq_pitch=1, use_tetrahedron_method=False)
    phonopy_nacl.run_projected_dos(freq_pitch=1, use_tetrahedron_method=False)
    dos_dict = phonopy_dos_dict(phonopy_nacl)
    pmg_dos = CompletePhononDos.from_dict(dos_dict)
    assert len(pmg_dos.structure) == len(phonopy_nacl.primitive)  # not the supercell
    projected = phonopy_nacl.projected_dos.projected_dos
    np.testing.assert_array_equal(list(pmg_dos.pdos.values()), projected)
    widget = mv.phonon_dos(phonopy_nacl, project="element")
    for idx, element in enumerate(("Na", "Cl")):
        assert widget.doses[element]["densities"] == projected[idx].tolist()
    assert "pdos" not in mv.dos(phonopy_nacl).doses
    # per-axis projections sum per atom; phonopy sums axes before smearing, so they
    # differ by a few ulp (measured 2e-15 at max DOS 2.6)
    phonopy_nacl.run_projected_dos(
        freq_pitch=1, use_tetrahedron_method=False, xyz_projection=True
    )
    np.testing.assert_allclose(
        phonopy_dos_dict(phonopy_nacl)["pdos"], projected, rtol=1e-14, atol=1e-14
    )

    # NAC: phonopy's dynamical matrix with Born charges (Gonze-Lee subclass)
    with_nac = copy.deepcopy(phonopy_nacl)
    born = np.array([np.eye(3), -np.eye(3)])
    with_nac.nac_params = {"born": born, "dielectric": 2 * np.eye(3), "factor": 14.4}
    # unlabeled disconnected paths: the break is a branch boundary, not a drawn line
    with_nac.run_band_structure(
        paths=[
            np.linspace([0, 0, 0], [1 / 2, 0, 0], 11),
            np.linspace([0.5] * 3, [0] * 3, 6),
        ],
        path_connections=[False, False],
    )
    nac_bands = phonopy_bands_dict(with_nac.band_structure)
    assert nac_bands["has_nac"] is True
    assert nac_bands["labels_dict"] == {}
    assert nac_bands["branches"] == [
        {"start_index": 0, "end_index": 10, "name": "?-?"},
        {"start_index": 11, "end_index": 16, "name": "?-?"},
    ]


@pytest.mark.parametrize(
    ("labeled", "show_total"), [(False, True), (True, False), (True, True)]
)
def test_phonon_dos_stack_projection_raises(
    complete_phonon_dos: dict[str, Any], labeled: bool, show_total: bool
) -> None:
    """Stacking partials with their total or another DOS's partials raises."""
    doses = {"A": complete_phonon_dos, "B": complete_phonon_dos}
    with pytest.raises(ValueError, match="needs show_total=False and a single DOS"):
        mv.phonon_dos(
            doses if labeled else complete_phonon_dos,
            project="element",
            stack=True,
            show_total=show_total,
        )
    widget = mv.phonon_dos(
        complete_phonon_dos, project="element", stack=True, show_total=False
    )
    assert set(widget.doses) == {"Na", "Cl"}
