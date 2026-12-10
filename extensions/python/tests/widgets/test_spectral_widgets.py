"""Tests for spectral and reciprocal-space widgets: DOS, band structure, Brillouin
zone, Fermi surface, XRD, RDF and LOBSTER COHP.
"""

from __future__ import annotations

import gzip
from typing import TYPE_CHECKING, Any

import numpy as np
import pytest
import traitlets as tl

import matterviz as mv
from matterviz.widgets._normalize import structure_to_dict
from matterviz.widgets.bands_and_dos import BandsAndDosWidget
from matterviz.widgets.brillouin_zone import BrillouinZoneWidget
from matterviz.widgets.cohp import CohpWidget
from matterviz.widgets.dos import DosWidget
from matterviz.widgets.fermi_surface import FermiSurfaceWidget
from matterviz.widgets.rdf_plot import RdfPlotWidget
from matterviz.widgets.structure_diff import StructureDiffWidget
from matterviz.widgets.wulff_shape import WulffShapeWidget
from matterviz.widgets.xrd import XrdWidget
from tests.conftest import cubic_structure
from tests.widgets.conftest import SI_STRUCT


if TYPE_CHECKING:
    from pathlib import Path

    from matterviz.widgets.base import MatterVizWidget


@pytest.mark.parametrize("widget_cls", [DosWidget, BandsAndDosWidget])
@pytest.mark.parametrize(
    ("sigma", "expected"), [(None, None), (0.0, 0.0), (0.2, 0.2), (-0.1, tl.TraitError)]
)
def test_dos_sigma_in_data_unit(
    widget_cls: type[MatterVizWidget],
    sigma: float | None,
    expected: float | type[Exception] | None,
) -> None:
    """DOS sigma syncs unconverted (THz/eV data unit) and rejects negatives."""
    if isinstance(expected, type):
        with pytest.raises(expected, match=r"sigma.*not be less than 0\.0"):
            widget_cls(sigma=sigma)
    else:
        assert widget_cls(sigma=sigma).to_dict()["sigma"] == expected


@pytest.mark.parametrize(
    ("widget_cls", "trait"),
    [
        (RdfPlotWidget, "structures"),
        (BandsAndDosWidget, "structure"),
        (BrillouinZoneWidget, "structure"),
        (StructureDiffWidget, "reference"),
        (StructureDiffWidget, "target"),
        (WulffShapeWidget, "structure"),
    ],
)
def test_widgets_accept_structure(widget_cls: type, trait: str) -> None:
    """Structure traits sync a structure dict as is."""
    synced = getattr(widget_cls(**{trait: SI_STRUCT}), trait)
    assert synced == SI_STRUCT


H2_MOLECULE = {
    "sites": [
        {"species": [{"element": "H", "occu": 1}], "xyz": xyz, "label": "H"}
        for xyz in ([0, 0, 0], [0, 0, 0.74])
    ],
    "properties": {},
}


EMPTY_STRUCT = {**SI_STRUCT, "sites": []}


@pytest.mark.parametrize("kind", ["dict", "pymatgen", "ase"])
def test_rdf_plot_structures(
    kind: str, pmg_structures: tuple[Any, Any], ase_atoms: tuple[Any, Any]
) -> None:
    """Structures sync as dicts, labeled by position or key; cutoff stays None."""
    nacl = cubic_structure(5.64, ["Na", "Cl"], [[0, 0, 0], [0.5, 0.5, 0.5]])
    objs = {"dict": (SI_STRUCT, nacl), "pymatgen": pmg_structures, "ase": ase_atoms}
    first, second = (structure_to_dict(obj) for obj in objs[kind])
    widget = mv.rdf_plot(list(objs[kind]), mode="full", n_bins=40)
    assert widget.structures == {"Structure 1": first, "Structure 2": second}
    assert (widget.mode, widget.n_bins, widget.cutoff) == ("full", 40, None)
    assert mv.rdf_plot(objs[kind][0], cutoff=4).structures == first
    assert mv.rdf_plot({1: objs[kind][1]}).structures == {"1": second}


@pytest.mark.parametrize(
    ("widget_cls", "kwargs", "match"),
    [
        # converted by the trait, not a TypeError from __init__ like before
        (
            BandsAndDosWidget,
            {"band_structs": "invalid"},
            "Unsupported type for band structure",
        ),
        # a Brillouin zone needs a lattice
        (BandsAndDosWidget, {"structure": H2_MOLECULE}, "periodic structure"),
        (BrillouinZoneWidget, {"structure": H2_MOLECULE}, "periodic structure"),
        (
            RdfPlotWidget,
            {"structures": SI_STRUCT, "patterns": [{"r": [1], "g_r": [1]}]},
            "not both",
        ),
        # an RDF counts site pairs per cell volume
        (RdfPlotWidget, {"structures": EMPTY_STRUCT}, r"\['structure'\] contain no"),
        (RdfPlotWidget, {"structures": {"x": EMPTY_STRUCT}}, r"\[.x.\] contain no"),
        (
            RdfPlotWidget,
            {"structures": [H2_MOLECULE]},
            "RDF needs structures periodic along a, b and c",
        ),
        (
            FermiSurfaceWidget,
            {"fermi_data": None, "band_data": None},
            "exactly one of fermi_data or band_data",
        ),
        (
            FermiSurfaceWidget,
            {"fermi_data": {"isosurfaces": []}, "band_data": {"energies": []}},
            "exactly one of fermi_data or band_data",
        ),
        # normalized values must still be the dict the frontend reads
        (
            FermiSurfaceWidget,
            {"fermi_data": [1, 2]},
            r"'fermi_data' trait of a FermiSurfaceWidget .* dict or None, not the list",
        ),
        (
            BrillouinZoneWidget,
            {"bz_data": [1]},
            r"'bz_data' trait of a BrillouinZoneWidget .* dict or None, not the list",
        ),
        (
            RdfPlotWidget,
            {"patterns": "abc"},
            r"'patterns' trait of a RdfPlotWidget .* a list, not the str 'abc'",
        ),
    ],
)
def test_widgets_reject_invalid_data_sources(
    widget_cls: type, kwargs: dict[str, Any], match: str
) -> None:
    """Molecules, siteless structures and bad data sources raise."""
    with pytest.raises(tl.TraitError, match=match):
        widget_cls(**kwargs)


def test_xrd_widget_labeled_patterns() -> None:
    """A {label: pattern} mapping normalizes each pattern, keeping label order."""
    hkls = [[{"hkl": (1, 0, 0), "multiplicity": 6}]] * 2
    computed = {"x": [10, 20], "y": [100, 50], "d_hkls": [2, 1], "hkls": hkls}
    widget = XrdWidget(patterns={"computed": computed, "scan": {"x": [5], "y": [1]}})
    assert list(widget.patterns) == ["computed", "scan"]
    first_hkls = widget.patterns["computed"]["hkls"][0]
    assert first_hkls == [{"hkl": [1, 0, 0], "multiplicity": 6}]
    assert widget.patterns["scan"] == {"x": [5], "y": [1], "kind": "profile"}
    with pytest.raises(tl.TraitError, match="patterns mapping must not be empty"):
        XrdWidget(patterns={})
    # labels sync as strings (JSON object keys)
    assert list(XrdWidget(patterns={1: {"x": [5], "y": [1]}}).patterns) == ["1"]


@pytest.mark.parametrize("labeled", [False, True])
def test_pymatgen_vasprun_objects(labeled: bool) -> None:
    """Vasprun band structures and DOS sync as as_dict() without projections."""
    pytest.importorskip("pymatgen")
    from pymatgen.io.vasp import Vasprun

    from matterviz.data import TEST_FILES

    path = f"{TEST_FILES}/vasprun/MgO.vasprun.xml.xz"
    vasprun = Vasprun(path, parse_projected_eigen=False)
    band_struct, complete_dos = vasprun.get_band_structure(), vasprun.complete_dos
    ref_bands, ref_dos = band_struct.as_dict(), complete_dos.as_dict()
    widget = mv.bands_and_dos(
        band_structs={"MgO": band_struct} if labeled else band_struct,
        doses={"MgO": complete_dos} if labeled else complete_dos,
    )
    bands = widget.band_structs["MgO"] if labeled else widget.band_structs
    doses = widget.doses["MgO"] if labeled else widget.doses
    assert bands["bands"]["1"] == np.asarray(ref_bands["bands"]["1"]).tolist()
    assert bands["kpoints"] == ref_bands["kpoints"]
    assert bands["efermi"] == ref_bands["efermi"]
    assert doses["energies"] == list(ref_dos["energies"])
    assert doses["densities"]["1"] == list(ref_dos["densities"]["1"])
    assert "pdos" in ref_dos
    assert "pdos" not in doses


@pytest.mark.parametrize("widget_cls", [DosWidget, BandsAndDosWidget])
def test_stack_checks_dos_grids_in_either_order(widget_cls: type) -> None:
    """stack=True rejects DOS on different grids whether doses or stack comes last."""
    doses = {
        "a": {"frequencies": [0, 1, 2], "densities": [0, 1, 0]},
        "b": {"frequencies": [0, 1, 3], "densities": [0, 1, 0]},
    }
    match = r"one grid, but \['b'\]"
    with pytest.raises(tl.TraitError, match=match):
        widget_cls(doses=doses, stack=True)
    with pytest.raises(tl.TraitError, match=match):
        widget_cls(doses=doses).stack = True
    widget = widget_cls(stack=True)
    with pytest.raises(tl.TraitError, match=match):
        widget.doses = doses
    # a single (unlabeled) DOS and DOS on one grid stack fine
    widget.set_trait("doses", doses["a"])
    assert widget.doses["frequencies"] == [0, 1, 2]
    widget.set_trait(
        "doses",
        {"a": doses["a"], "c": {"frequencies": [0, 1, 2], "densities": [1] * 3}},
    )
    assert list(widget.doses) == ["a", "c"]


def test_cohp_reads_lobster_output(tmp_path: Path) -> None:
    """lobster_files reads a run directory or paths and rejects empty dirs."""
    (tmp_path / "COHPCAR.lobster").write_text("cohp")
    with gzip.open(tmp_path / "ICOHPLIST.lobster.gz", "wt") as file:
        file.write("icohp")
    (tmp_path / "POSCAR").write_text("poscar")
    (tmp_path / "vasprun.xml").write_text("<ignored/>")
    expected = {"COHPCAR.lobster": "cohp", "ICOHPLIST.lobster": "icohp"}
    expected |= {"POSCAR": "poscar"}
    assert mv.cohp(tmp_path).lobster_files == expected
    assert mv.cohp(str(tmp_path)).lobster_files == expected
    single = CohpWidget([tmp_path / "COHPCAR.lobster"], kind="COOP")
    assert (single.lobster_files, single.kind) == ({"COHPCAR.lobster": "cohp"}, "COOP")
    assert mv.cohp({"COOPCAR.lobster": "coop"}).lobster_files == {
        "COOPCAR.lobster": "coop"
    }
    (empty_dir := tmp_path / "empty").mkdir()
    with pytest.raises(tl.TraitError, match="no LOBSTER output"):
        mv.cohp(empty_dir)
    with pytest.raises(tl.TraitError, match="kind"):
        mv.cohp(tmp_path, kind="DOS")
