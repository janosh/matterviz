"""Tests for phonon inputs to the band structure and DOS widgets and the phonopy
conversion in matterviz.phonons.
"""

from __future__ import annotations

import copy
import re
from typing import TYPE_CHECKING, Any, Literal

import numpy as np
import pytest
import traitlets as tl
from pymatgen.phonon.bandstructure import PhononBandStructureSymmLine
from pymatgen.phonon.dos import CompletePhononDos

import matterviz as mv
from matterviz.data import load_nacl_phonons
from matterviz.phonons import phonopy_bands_dict, phonopy_dos_dict
from tests.conftest import render_report


if TYPE_CHECKING:
    from tests.conftest import BandsDoses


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
def test_dos_widget_phonons(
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
    widget = mv.dos(phonon_doses, stack=stack, sigma=sigma, normalize=normalize)
    assert (widget.stack, widget.sigma, widget.normalize) == (stack, sigma, normalize)
    assert widget.doses == phonon_doses
    single = next(iter(phonon_doses.values()))
    assert mv.dos(single).doses == single  # an unlabeled DOS is passed as is


@pytest.mark.parametrize(
    ("kwargs", "match"),
    [
        (dict(doses="invalid"), "Unsupported type for DOS: <class 'str'>"),
        (dict(normalize="invalid"), "'normalize' trait"),
        (dict(project="atom"), "'project' trait"),
        (
            dict(
                doses={"a": GRID_012, "b": GRID_012 | {"frequencies": [0, 2, 4]}},
                stack=True,
            ),
            r"one grid, but \['b'\] differ from 'a'",
        ),
    ],
)
def test_dos_widget_phonons_raise(
    phonon_doses: dict[str, dict[str, Any]], kwargs: dict[str, Any], match: str
) -> None:
    """Reject invalid DOS inputs and options."""
    with pytest.raises(tl.TraitError, match=match):
        mv.dos(**{"doses": phonon_doses} | kwargs)


def test_dos_projection(complete_phonon_dos: dict[str, Any]) -> None:
    """A phonon DOS keeps its site projections, which MatterViz splits by ``project``
    into element or site curves beside the total (left out when stacked).
    """
    pdos_array = {
        **complete_phonon_dos,
        "pdos": np.asarray(complete_phonon_dos["pdos"]),
    }
    widget = mv.dos({"A": pdos_array, "B": complete_phonon_dos}, project="site")
    assert widget.project == "site"
    assert widget.doses == dict.fromkeys("AB", complete_phonon_dos)
    assert mv.dos(complete_phonon_dos).project is None

    def curve_labels(doses: Any, **kwargs: Any) -> set[str]:
        svg = mv.dos(doses, show_legend=True, **kwargs).to_img(fmt="svg").decode()
        return set(re.findall(r">([^<>]+)</text>", svg))

    nacl_dos = load_nacl_phonons()["dos"]
    curves = {"Na", "Cl", "Total", "Na1", "Cl2"}
    assert curve_labels(nacl_dos, project="element") & curves == {"Na", "Cl", "Total"}
    assert curve_labels(nacl_dos, project="site", stack=True) & curves == {"Na1", "Cl2"}
    labeled = {
        f"{label} - {curve}" for label in "AB" for curve in ("Na", "Cl", "Total")
    }
    assert labeled <= curve_labels({"A": nacl_dos, "B": nacl_dos}, project="element")
    # a total DOS has nothing to project: the render fails with the reason
    total = {key: nacl_dos[key] for key in ("frequencies", "densities")}
    report = render_report(mv.dos(total, project="element"))
    assert "has no site projections to project" in str(report.error)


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
    phonopy_nacl.run_mesh([5, 5, 5])
    phonopy_nacl.run_total_dos(freq_pitch=1, use_tetrahedron_method=False)
    total_dos = phonopy_nacl.total_dos
    phonopy_nacl.run_band_structure(
        paths=[np.linspace([0, 0, 0], [1 / 2, 0, 0], 11)], labels=["Γ", "X"]
    )
    band_structure = phonopy_nacl.band_structure

    widget = mv.dos({"DFT": total_dos, "ML": total_dos})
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
    assert mv.dos(phonopy_nacl, project="element").doses == dos_dict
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
