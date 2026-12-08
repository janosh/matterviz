"""Tests for widget describe()/short_summary/check_inputs (pure Python, no browser)."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pytest

import matterviz as mv
from matterviz.widgets._describe import (
    _minmax,
    check_inputs,
    describe_widget,
    short_summary,
)
from tests.conftest import SI2_STRUCT, cubic_structure, rocksalt


@pytest.mark.parametrize(
    ("widget", "expected"),
    [
        (
            mv.scatter_plot(series=[{"x": [0, 1, 2], "y": [1, 2, 3], "label": "a"}]),
            {
                "n_series": 1,
                "n_points": 3,
                "x_range": [0.0, 2.0],
                "y_range": [1.0, 3.0],
            },
        ),
        (mv.bar_plot(series=[{"x": [0, 1], "y": [2, 3]}]), {"n_series": 1}),
        # Histogram samples use `values` (binned on x); counts are not a y_range.
        (
            mv.widgets.HistogramWidget(
                series=[{"values": [1, 5, 3], "label": "a"}, {"values": [7, 2]}]
            ),
            {"n_series": 2, "n_points": 5, "series_labels": ["a"]}
            | {"x_range": [1.0, 7.0], "y_range": None},
        ),
        (
            mv.scatter_plot_3d(series=[{"x": [1, 2], "y": [2, 3], "z": [3, 4]}]),
            {"n_series": 1, "z_range": [3.0, 4.0]},
        ),
        (
            mv.structure(structure=SI2_STRUCT),
            {"n_sites": 2, "formula": "Si2", "elements": ["Si"]},
        ),
        (
            mv.structure(
                structure=cubic_structure(3, [{"Fe": 0.1}] * 10, [[0, 0, 0]] * 10)
            ),
            {"n_sites": 10, "formula": "Fe", "elements": ["Fe"]},
        ),
        (
            mv.periodic_table(heatmap_values={"Fe": 42, "O": 100}),
            {"n_elements": 2, "value_range": [42.0, 100.0]},
        ),
        (  # elements count_elements fills with NaN (synced as None) don't count
            mv.periodic_table(heatmap_values=mv.count_elements(["Fe2O3"])),
            {"n_elements": 2, "value_range": [2.0, 3.0]},
        ),
        (
            mv.heatmap_matrix(x_items=["A", "B"], y_items=["A"], values=[[1.0, 0.5]]),
            {"shape": [2, 1], "value_range": [0.5, 1.0]},
        ),
        (
            mv.composition(composition="Fe2O3"),
            {"formula": "Fe2O3", "elements": ["Fe", "O"]},
        ),
        (
            mv.convex_hull(
                entries=[
                    {"composition": {"Li": 1}, "energy": -1.9},
                    {"composition": {"O": 1, "H": 0}, "energy": -3.0},  # no H
                ]
            ),
            {"n_entries": 2, "chemical_system": ["Li", "O"]},
        ),
        (
            mv.widgets.SpacegroupBarPlotWidget(
                data=[225, 225, 166], structures=[rocksalt(), rocksalt()]
            ),
            {"n_entries": 3, "n_structures": 2},
        ),
        (
            mv.widgets.XrdWidget(patterns={"x": [10, 20, 30], "y": [100, 50, 75]}),
            {"n_peaks": 3, "two_theta_range": [10.0, 30.0]},
        ),
        # {label: pattern} overlays sum peaks across patterns
        (
            mv.widgets.XrdWidget(
                patterns={
                    "computed": {"x": [10, 20], "y": [100, 50]},
                    "measured": {"x": [15, 40, 60], "y": [1, 2, 3]},
                }
            ),
            {"n_peaks": 5, "two_theta_range": [10.0, 60.0]},
        ),
        (
            mv.dos(doses={"energies": [-1, 0, 1], "extra": {"energies": [-2, 2]}}),
            {"n_energies": 3, "energy_range": [-1.0, 1.0]},
        ),
        (  # phonon DOS: frequency grid
            mv.dos(doses={"frequencies": [0, 1, 2], "densities": [0, 1, 0]}),
            {"n_frequencies": 3, "frequency_range": [0.0, 2.0]},
        ),
        (mv.band_structure(band_structs={"bands": [[-1, 0, 1]]}), {"n_bands": 1}),
        (
            mv.bands_and_dos(
                band_structs={
                    "first": {"bands": [[-1, 0, 1]]},
                    "second": {"bands": [[-2, -1, 0], [0, 1, 2]]},
                },
                doses={
                    "first": {"energies": [-2, -1, 0]},
                    "second": {"energies": [1, 2]},
                },
            ),
            {"n_bands": 3, "n_energies": 5, "energy_range": [-2.0, 2.0]},
        ),
        (
            mv.treemap(data={"children": [{"children": [{"value": 2}]}, {"value": 1}]}),
            {"n_nodes": 4, "n_leaves": 2, "max_depth": 3},
        ),
        # pymatgen band structure dicts key bands by spin: lines summed over spins
        (
            mv.band_structure(
                band_structs={"bands": {"1": [[-1, 0], [1, 2]], "-1": [[0, 1]]}}
            ),
            {"n_bands": 3},
        ),
        (
            mv.band_structure(
                band_structs={
                    "PBE": {"bands": {"1": [[-1]], "-1": [[0]]}},
                    "HSE": {"bands": [[1], [2]]},
                }
            ),
            {"n_bands": 4},
        ),
        (mv.band_structure(band_structs={"bands": {"1": "bad"}}), {"n_bands": None}),
        (mv.dos(doses={"energies": {"up": [-1], "down": [0]}}), {"n_energies": None}),
        # binary series (>= 10k points) are decoded
        (
            mv.scatter_plot(series=[{"x": np.arange(10_000), "y": -np.arange(10_000)}]),
            {"n_points": 10_000, "x_range": [0, 9999], "y_range": [-9999, 0]},
        ),
        # empty/None data is tolerated
        (mv.scatter_plot(), {"n_series": 0, "n_points": 0, "x_range": None}),
        (mv.periodic_table(), {"n_elements": 0, "value_range": None}),
        (
            mv.periodic_table(tile_plots={"Fe": {"values": [1]}}),
            {"n_elements": 0, "n_tile_plots": 1, "value_range": None},
        ),
        (mv.heatmap_matrix(), {"shape": [0, 0], "value_range": None}),
        (mv.widgets.XrdWidget(), {"n_peaks": None, "two_theta_range": None}),
        # types that used to report only their widget_type
        (
            mv.widgets.BoxPlotWidget(series=[{"y": [3, 1, 2]}, {"y": [5]}]),
            {"n_series": 2, "n_points": 4, "y_range": [1.0, 5.0], "x_range": None},
        ),
        (
            mv.widgets.BinnedScatterPlotWidget(series=[{"x": [0, 2], "y": [1, 3]}]),
            {"n_series": 1, "n_points": 2, "x_range": [0.0, 2.0]},
        ),
        (
            mv.widgets.SankeyWidget(
                {"nodes": [{"label": "a"}, {"label": "b"}], "links": [{}]}
            ),
            {"n_nodes": 2, "n_links": 1},
        ),
        (
            mv.widgets.CoordinationBarPlotWidget([SI2_STRUCT, SI2_STRUCT]),
            {"n_structures": 2},
        ),
        (
            mv.widgets.CoordinationBarPlotWidget(SI2_STRUCT),
            {"n_structures": 1, "formula": "Si2"},
        ),
    ],
)
def test_describe_widget(widget: Any, expected: dict[str, Any]) -> None:
    """describe() reports expected facts; None means the key is absent."""
    report = widget.describe()
    assert report["widget_type"] == widget.widget_type
    for key, value in expected.items():
        if value is None:
            assert key not in report
        else:
            assert report[key] == value, f"{key}: {report.get(key)!r} != {value!r}"


@pytest.mark.parametrize(
    ("data", "n_nodes", "n_leaves"),
    [
        # children with no valid node dicts count as a leaf, not a branch
        ({"label": "root", "children": [1, "bad", None]}, 1, 1),
        ({"label": "root", "children": []}, 1, 1),
        (None, 0, 0),
        ("not-a-node", 0, 0),
    ],
)
def test_describe_treemap_malformed_data(
    data: Any, n_nodes: int, n_leaves: int
) -> None:
    """_describe_treemap tolerates malformed/empty hierarchies without raising."""
    report = describe_widget({"widget_type": "treemap", "data": data})
    assert (report["n_nodes"], report["n_leaves"]) == (n_nodes, n_leaves)


def test_describe_treemap_cyclic_data_and_unknown_widget_type() -> None:
    """Cyclic nodes don't hang; unknown widget types describe as their type."""
    node: dict[str, Any] = {"label": "root"}
    node["children"] = [node]
    assert describe_widget({"widget_type": "treemap", "data": node})["n_nodes"] == 1
    assert describe_widget({"widget_type": "mystery"}) == {"widget_type": "mystery"}


@pytest.mark.parametrize(
    ("report", "expected"),
    [
        (
            {"widget_type": "structure", "formula": "Si2", "n_sites": 2},
            "structure: Si2 (2 sites)",
        ),
        ({"widget_type": "scatter_plot", "n_series": 3}, "scatter_plot: 3 series"),
        ({"widget_type": "convex_hull", "n_entries": 5}, "convex_hull: 5 entries"),
        ({"widget_type": "treemap", "n_nodes": 4}, "treemap: 4 nodes"),
        (
            {"widget_type": "periodic_table", "n_elements": 0, "n_tile_plots": 3},
            "periodic_table: 3 tile plots",
        ),
        ({"widget_type": "xrd"}, "xrd"),
        (
            {"widget_type": "coordination_bar_plot", "n_structures": 2},
            "coordination_bar_plot: 2 structures",
        ),
    ],
)
def test_short_summary(report: dict[str, Any], expected: str) -> None:
    """short_summary builds a one-line label from a describe report."""
    assert short_summary(report) == expected


@pytest.mark.parametrize(
    ("widget", "expect_warning"),
    [
        (mv.scatter_plot(), True),
        (mv.scatter_plot(series=[{"x": [0, 1], "y": [1, 2]}]), False),
        (mv.scatter_plot(series=[{"x": np.ones(10**4), "y": np.ones(10**4)}]), False),
        # Histogram blank-state detection uses sample arrays.
        (mv.widgets.HistogramWidget(), True),
        (mv.widgets.HistogramWidget(series=[{"values": [1, 2, 3]}]), False),
        (mv.widgets.HistogramWidget(series=[{"values": []}, {"values": []}]), True),
        # structures load from strings and URLs too; a structure without sites is empty
        (mv.structure(), True),
        (mv.structure({"sites": [], "lattice": SI2_STRUCT["lattice"]}), True),
        (mv.structure(structure_string="Si\n1.0\n..."), False),
        (mv.widgets.TrajectoryWidget(data_url="/a.xyz"), False),
        (mv.periodic_table(), True),
        (mv.periodic_table(heatmap_values={"Fe": 1}), False),
        (mv.periodic_table(tile_plots={"Fe": {"x": [1], "y": [2]}}), False),
        (mv.dos(), True),
        (mv.dos(doses={"energies": [0]}), False),
        (mv.band_structure(), True),
        (mv.band_structure(band_structs={"bands": [[0]]}), False),
        (mv.bands_and_dos(), True),
        (mv.bands_and_dos(doses={"energies": [0]}), False),
        # rdf_plot warns when neither source given, incl. empty (not just None)
        (mv.widgets.RdfPlotWidget(), True),
        (mv.widgets.RdfPlotWidget(structures=[]), True),
        (mv.widgets.RdfPlotWidget(patterns=[]), True),
        (
            mv.widgets.RdfPlotWidget(patterns=[{"label": "a", "x": [1.0], "y": [2.0]}]),
            False,
        ),
        # xrd computes patterns from structures in the browser
        (mv.widgets.XrdWidget(), True),
        (mv.widgets.XrdWidget(structures=SI2_STRUCT), False),
        (mv.sunburst(), True),
        (mv.treemap(), True),
        (mv.treemap(data={"label": "root", "value": 1}), False),
        # box plots summarize y samples
        (mv.widgets.BoxPlotWidget(), True),
        (mv.widgets.BoxPlotWidget(series=[{"y": []}]), True),
        (mv.widgets.BoxPlotWidget(series=[{"y": [1]}]), False),
        (mv.widgets.BinnedScatterPlotWidget(series=[{"x": [], "y": []}]), True),
        (mv.widgets.SankeyWidget(), True),
        (mv.widgets.CoordinationBarPlotWidget(), True),
        (mv.widgets.PhaseDiagramWidget(), True),
    ],
)
def test_check_inputs(widget: Any, expect_warning: bool) -> None:
    """check_inputs flags empty primary data, stays quiet for populated widgets."""
    assert bool(check_inputs(widget.to_dict())) is expect_warning


@pytest.mark.parametrize(
    ("values", "expected"),
    [
        ([1.0, 2.0, 3.0], [1.0, 3.0]),
        ([float("nan"), 2.0, float("inf"), 1.0], [1.0, 2.0]),  # NaN/inf dropped
        ([float("nan"), float("inf"), float("-inf")], None),  # all non-finite
        ([[1, 2], {"a": 3}], [1.0, 3.0]),  # nested flattened
        ([True, False, 5], [5.0, 5.0]),  # bools ignored
        # numpy scalars count (np.int64 and np.float32 aren't int/float subclasses)
        ([np.int64(-3), np.float32(1.5), np.True_], [-3.0, 1.5]),
        ([10**1000, -(10**1000), 2], [2.0, 2.0]),
        ([0.0, -0.0], [-0.0, -0.0]),
        ([-0.0, 0.0], [0.0, 0.0]),
        ([], None),
    ],
)
def test_minmax_filters_non_finite(values: Any, expected: list[float] | None) -> None:
    """_minmax flattens numbers, dropping NaN/inf and bools."""
    result = _minmax(values)
    assert result == expected
    if result is not None and expected is not None:
        result_signs = [math.copysign(1, val) for val in result]
        expected_signs = [math.copysign(1, val) for val in expected]
        assert result_signs == expected_signs


def test_describe_pymatgen_trajectory_dict() -> None:
    """A pymatgen Trajectory dict (synced as is) reports frame and site counts."""
    pmg_core = pytest.importorskip("pymatgen.core")
    from pymatgen.core.trajectory import Trajectory

    struct = pmg_core.Structure(
        pmg_core.Lattice.cubic(3), ["Na", "Cl", "Cl"], [[0] * 3, [0.5] * 3, [0.2] * 3]
    )
    traj_dict = Trajectory.from_structures([struct] * 4).as_dict()
    report = mv.widgets.TrajectoryWidget(trajectory=traj_dict).describe()
    assert report == {"widget_type": "trajectory", "n_frames": 4, "n_sites": 3}
