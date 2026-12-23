"""Tests for spectral and reciprocal-space widgets: DOS, band structure, Brillouin
zone, Fermi surface, XRD, RDF and LOBSTER COHP.
"""

from __future__ import annotations

import gzip
import json
from typing import TYPE_CHECKING, Any

import numpy as np
import pandas as pd
import pytest
import traitlets as tl
from pymatgen.analysis.diffraction.core import DiffractionPattern
from pymatgen.io.vasp import Vasprun

import matterviz as mv
from matterviz.widgets._normalize import structure_to_dict
from matterviz.widgets._schema_traits import StructureDiffWidget
from matterviz.widgets.bands_and_dos import BandsAndDosWidget
from matterviz.widgets.brillouin_zone import BrillouinZoneWidget
from matterviz.widgets.cohp import CohpWidget
from matterviz.widgets.dos import DosWidget
from matterviz.widgets.fermi_surface import FermiSurfaceWidget
from matterviz.widgets.rdf_plot import RdfPlotWidget
from matterviz.widgets.wulff_shape import WulffShapeWidget
from matterviz.widgets.xrd import XrdWidget
from tests.conftest import TEST_FILES, cubic_structure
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
        props = widget_cls(sigma=sigma, show_raw=True).to_dict()
        assert (props["sigma"], props["show_raw"]) == (expected, True)


@pytest.mark.parametrize(
    ("widget_cls", "trait"),
    [
        (RdfPlotWidget, "structures"),
        (BandsAndDosWidget, "structure"),
        (BrillouinZoneWidget, "structure"),
        (StructureDiffWidget, "reference"),
        (StructureDiffWidget, "target"),
        (WulffShapeWidget, "structure"),
        (XrdWidget, "structures"),
    ],
)
def test_widgets_accept_structure(
    widget_cls: type, trait: str, pmg_structures: tuple[Any, Any]
) -> None:
    """Structure traits sync a structure dict as is, pymatgen's as its as_dict()."""
    synced = getattr(widget_cls(**{trait: SI_STRUCT}), trait)
    assert synced == SI_STRUCT
    pmg_struct = pmg_structures[1]
    synced = getattr(widget_cls(**{trait: pmg_struct}), trait)
    # as JSON: pymatgen's as_dict() has pbc as a tuple
    assert synced == json.loads(json.dumps(pmg_struct.as_dict()))


H2_MOLECULE = {
    "sites": [
        {"species": [{"element": "H", "occu": 1}], "xyz": xyz, "label": "H"}
        for xyz in ([0, 0, 0], [0, 0, 0.74])
    ],
    "properties": {},
}


EMPTY_STRUCT = {**SI_STRUCT, "sites": []}
SI_SLAB = SI_STRUCT | {"lattice": {**SI_STRUCT["lattice"], "pbc": [True, True, False]}}
XRD_SCAN = {"x": [5], "y": [1]}  # a measured scan: no hkls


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
        # an RDF counts site pairs per cell volume, as a PDF does
        (RdfPlotWidget, {"structures": EMPTY_STRUCT}, r"\['structure'\] contain no"),
        (mv.pdf_plot, {"structures": EMPTY_STRUCT}, r"\['structure'\] contain no"),
        (mv.pdf_plot, {"structures": SI_SLAB}, "periodic along a, b and c"),
        (RdfPlotWidget, {"structures": {"x": EMPTY_STRUCT}}, r"\[.x.\] contain no"),
        (
            RdfPlotWidget,
            {"structures": [H2_MOLECULE]},
            "This plot needs structures periodic along a, b and c",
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
        # molecules have no reciprocal lattice
        (
            XrdWidget,
            {"structures": {"H2": H2_MOLECULE}},
            r"XRD needs structures periodic along a, b and c, got \['H2'\]",
        ),
        (XrdWidget, {"radiation": "gamma"}, "'radiation' trait"),
        # MatterViz can't diffract with them
        (XrdWidget, {"wavelength": -1.0}, "positive number of Å, got -1.0"),
        (XrdWidget, {"wavelength": 0}, "positive number of Å, got 0"),
        (XrdWidget, {"wavelength": float("inf")}, "non-finite float value: inf"),
        (XrdWidget, {"patterns": "invalid"}, "Unsupported type for XRD pattern"),
        (XrdWidget, {"patterns": {}}, "patterns mapping must not be empty"),
        (
            XrdWidget,
            {"patterns": pd.Series([], dtype=object)},
            "patterns mapping must not be empty",
        ),
        # labels colliding as strings raise instead of dropping a pattern
        (
            XrdWidget,
            {"patterns": {1: XRD_SCAN, "1": XRD_SCAN}},
            r"labels must be unique as strings, got \[1, '1'\]",
        ),
        (
            XrdWidget,
            {"patterns": pd.Series([XRD_SCAN] * 2, index=["a", "a"])},
            r"labels must be unique as strings, got \['a', 'a'\]",
        ),
        # MatterViz scales patterns to their shared maximum intensity
        *[
            (XrdWidget, {"patterns": patterns}, "At least one XRD intensity must be")
            for patterns in (
                {"x": [], "y": []},
                {"x": [10], "y": [0]},
                {"a": {"x": [10], "y": [0]}, "b": {"x": [], "y": []}},
            )
        ],
        *[
            (XrdWidget, {"patterns": {"x": [10], "y": [val]}}, match)
            for val, match in [
                (-1, "XRD intensities must be numbers >= 0$"),
                (None, "XRD intensities must be numbers >= 0$"),
                (np.nan, "non-finite"),
                (np.inf, "non-finite"),
            ]
        ],
        (
            XrdWidget,
            {"patterns": {"ok": XRD_SCAN, "bad": {"x": [10], "y": [-1]}}},
            r"XRD intensities must be numbers >= 0 \(patterns \['bad'\]\)",
        ),
    ],
)
def test_widgets_reject_invalid_data_sources(
    widget_cls: type, kwargs: dict[str, Any], match: str
) -> None:
    """Molecules, siteless structures and bad data sources raise."""
    with pytest.raises(tl.TraitError, match=match):
        widget_cls(**kwargs)


def test_xrd_widget_patterns() -> None:
    """One pattern syncs unlabeled, mappings and pd.Series of them by label."""
    hkls = [[{"hkl": (1, 0, 0), "multiplicity": 6}]] * 2
    computed = {"x": [10, 20], "y": [100, 50], "d_hkls": [2, 1], "hkls": hkls}
    arrays = [np.array(computed[key]) for key in ("x", "y", "d_hkls")]
    pmg_pattern = DiffractionPattern(arrays[0], arrays[1], hkls, arrays[2])
    widget = XrdWidget({"computed": computed, "scan": XRD_SCAN}, wavelength="MoKa1")
    assert (widget.wavelength, widget.radiation, widget.structures) == (
        "MoKa1",
        None,
        None,
    )
    assert list(widget.patterns) == ["computed", "scan"]
    first_hkls = widget.patterns["computed"]["hkls"][0]
    assert first_hkls == [{"hkl": [1, 0, 0], "multiplicity": 6}]
    assert widget.patterns["scan"] == {"x": [5], "y": [1], "kind": "profile"}
    # pymatgen DiffractionPatterns sync like their dicts, alone or labeled
    assert XrdWidget(pmg_pattern).patterns == widget.patterns["computed"]
    assert XrdWidget({"computed": pmg_pattern, "scan": XRD_SCAN}).patterns == (
        widget.patterns
    )
    # one pattern of pandas Series
    single = XrdWidget({key: pd.Series(computed[key]) for key in "xy"})
    assert single.patterns == {"x": [10, 20], "y": [100, 50], "kind": "profile"}
    # labels sync as strings (JSON object keys); an all-zero pattern may sit beside
    # a positive one
    zero = {"x": [10], "y": [0]}
    series = XrdWidget(pd.Series([XRD_SCAN, zero], index=[3, "zero"]))
    assert series.patterns == {
        "3": {**XRD_SCAN, "kind": "profile"},
        "zero": {**zero, "kind": "profile"},
    }
    # labels named x and y hold patterns
    assert list(XrdWidget({"x": computed, "y": XRD_SCAN}).patterns) == ["x", "y"]


@pytest.mark.parametrize("labeled", [False, True])
def test_pymatgen_vasprun_objects(labeled: bool) -> None:
    """Vasprun band structures and DOS sync as as_dict() without projections."""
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
