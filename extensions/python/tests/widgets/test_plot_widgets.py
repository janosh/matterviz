"""Tests for plot widgets: scatter, bar, histogram, 3D scatter, heatmap matrix and
spacegroup bar plots.
"""

from __future__ import annotations

import json
from contextlib import nullcontext
from typing import Any
from unittest.mock import Mock, patch

import numpy as np
import pandas as pd
import pytest
import traitlets as tl

from matterviz.widgets._binary import BINARY_SERIES_MIN_POINTS
from matterviz.widgets.bar_plot import BarPlotWidget
from matterviz.widgets.box_plot import BoxPlotWidget
from matterviz.widgets.heatmap_matrix import HeatmapMatrixWidget
from matterviz.widgets.histogram import HistogramWidget
from matterviz.widgets.scatter_plot import ScatterPlotWidget
from matterviz.widgets.scatter_plot_3d import ScatterPlot3DWidget


def test_to_dict_reflects_constructor_values_and_mutations() -> None:
    """to_dict values match the constructor args and pick up later mutations."""
    series = [{"values": [2.0, 3.0], "label": "h"}, {"values": [1.0], "label": "g"}]
    options: dict[str, Any] = dict(
        series=series, bins=25, mode="overlay", selected_series_idx=1
    )
    widget = HistogramWidget(**options, x_axis={"label": "v"})
    state = widget.to_dict()
    assert {key: state[key] for key in options} == options
    assert state["x_axis"] == {"label": "v"}
    widget.x_axis, widget.style = {"label": "updated"}, "height: 999px;"
    state = widget.to_dict()
    assert (state["x_axis"], state["style"]) == ({"label": "updated"}, "height: 999px;")


def test_histogram_series_idx_follows_series() -> None:
    """selected_series_idx clamps frontend values and to fewer new series."""
    widget = HistogramWidget([{"values": [1]}] * 3, selected_series_idx=2)
    widget.set_state({"selected_series_idx": 5})  # racing a series update
    assert widget.selected_series_idx == 2
    widget.series = [{"values": [1]}] * 2
    assert widget.selected_series_idx == 1
    widget.series = None
    assert widget.selected_series_idx == 0


@pytest.mark.parametrize("n_points", [3, BINARY_SERIES_MIN_POINTS])  # JSON, binary
def test_scatter_selected_point_follows_series(n_points: int) -> None:
    """selected_point must address a point and resets to None when it can't."""
    xs = np.arange(n_points)
    last = {"series_idx": 0, "point_idx": n_points - 1}
    widget = ScatterPlotWidget([{"x": xs, "y": xs}], selected_point=last)
    assert widget.selected_point == last
    match = f"point_idx={n_points} is out of range for {n_points} points"
    with pytest.raises(tl.TraitError, match=match):
        widget.selected_point = {"series_idx": 0, "point_idx": n_points}
    widget.set_state({"selected_point": {"series_idx": 3, "point_idx": 0}})
    assert widget.selected_point is None
    widget.selected_point = last
    widget.series = [{"x": [*xs, n_points], "y": [*xs, 0]}]  # longer: kept
    assert widget.selected_point == last
    widget.series = [{"x": xs[:-1], "y": xs[:-1]}]
    assert widget.selected_point is None


@pytest.mark.parametrize(
    "samples", [[2, 1], (2, 1), np.array([2, 1]), pd.Series([2, 1])]
)
@pytest.mark.parametrize("hold_notifications", [False, True])
def test_histogram_series_updates_normalize(
    samples: Any, hold_notifications: bool
) -> None:
    """Updated samples match constructor normalization and produce JSON-safe state."""
    series: Any = ({"values": samples, "label": "updated", "opacity": np.float32(0.5)},)
    widget = HistogramWidget(series=[{"values": [0]}])
    with widget.hold_trait_notifications() if hold_notifications else nullcontext():
        widget.series = series

    expected = [{"values": [2.0, 1.0], "label": "updated", "opacity": 0.5}]
    assert widget.series == HistogramWidget(series=series).series == expected
    dict_json = json.dumps(widget.to_dict(), allow_nan=False)
    state_json = json.dumps(widget.get_state(), allow_nan=False)
    assert json.loads(dict_json)["series"] == expected
    assert json.loads(state_json)["series"] == expected


@pytest.mark.parametrize(
    ("series", "match"),
    [
        ([{"x": [0, 1], "y": [2, 3]}], "must include key 'values'"),
        ([{"values": [float("nan")]}], "non-finite"),
        ([{"values": [float("inf")]}], "non-finite"),
        ([{"values": ["bad"]}], "must be numeric"),
        ([{"values": 1}], "must be list-like"),
        ([1], "entries must be dicts"),
    ],
)
@pytest.mark.parametrize("hold_notifications", [False, True])
def test_histogram_series_updates_reject_invalid(
    series: Any, match: str, hold_notifications: bool
) -> None:
    """Invalid series fail on init; updates leave state intact and never notify."""
    with pytest.raises(tl.TraitError, match=match):
        HistogramWidget(series=series)
    widget = HistogramWidget(series=[{"values": [1, 2]}])
    old_state = widget.to_dict()
    observer = Mock()
    widget.observe(observer, names="series")
    with (
        pytest.raises(tl.TraitError, match=match),
        widget.hold_trait_notifications() if hold_notifications else nullcontext(),
    ):
        widget.series = series
    assert widget.to_dict() == old_state
    observer.assert_not_called()


@pytest.mark.parametrize(
    ("series", "expected"),
    [
        (
            ({"x": np.array([1, 2]), "y": pd.Series([3.0, 4.0]), "label": "b"},),
            [{"x": [1, 2], "y": [3.0, 4.0], "label": "b"}],
        ),
        ([{"x": [1, 2], "y": np.array([np.nan, 2.0])}], "non-finite"),
        ([{"x": [1, 2]}], "must include keys 'x' and 'y'"),
    ],
)
def test_bar_plot_series_updates_normalize(series: Any, expected: Any) -> None:
    """Reassigned BarPlotWidget series normalize like the constructor or raise."""
    widget = BarPlotWidget(series=[{"x": [0], "y": [1]}])
    if isinstance(expected, str):
        old_state = widget.to_dict()
        with pytest.raises(tl.TraitError, match=expected):
            widget.series = series
        assert widget.to_dict() == old_state
        return
    widget.series = series
    assert widget.series == BarPlotWidget(series=series).series == expected
    state_json = json.dumps(widget.get_state(), allow_nan=False)
    assert json.loads(state_json)["series"] == expected


@pytest.mark.parametrize("series", [None, [], [{"values": []}]])
def test_histogram_series_updates_clear(series: Any) -> None:
    """Clearing or providing an empty sample array stays valid after construction."""
    widget = HistogramWidget(series=[{"values": [1, 2]}])
    widget.series = series
    assert widget.series == HistogramWidget(series=series).series == series


@pytest.mark.parametrize(
    ("series", "match"),
    [
        ([{"x": [1], "y": [2], "label": "no-z"}], "keys 'x' and 'y' and 'z'"),
        (["not-a-dict"], "entries must be dicts"),
        ([{1: [0], "y": [1], "z": [2]}], "keys 'x' and 'y' and 'z'"),
        ([{"x": [1, 2], "y": [2], "z": [3]}], "x/y/z lengths must match"),
        ([{"x": np.array([1, np.nan]), "y": [2, 3], "z": [3, 4]}], "non-finite"),
        ([{"x": [1], "y": [2], "z": ["a"]}], "must be numeric"),
    ],
)
def test_scatter_plot_3d_rejects_invalid_series(series: list[Any], match: str) -> None:
    """Malformed 3D series raise and keep prior data; valid ones normalize."""
    with pytest.raises(tl.TraitError, match=match):
        ScatterPlot3DWidget(series=series)
    widget = ScatterPlot3DWidget(series=[{"x": [1], "y": [2], "z": [3]}])
    with pytest.raises(tl.TraitError, match=match):
        widget.series = series
    assert widget.series == [{"x": [1], "y": [2], "z": [3]}]
    widget.series = [
        {"x": np.array([1.5]), "y": (2,), "z": np.array([3], dtype=np.float32)}
    ]
    assert widget.series == [{"x": [1.5], "y": [2], "z": [3.0]}]


@pytest.mark.parametrize(
    "widget_cls",
    [ScatterPlotWidget, BarPlotWidget, HistogramWidget],
)
def test_show_not_shadowed_by_display_traitlet(widget_cls: type) -> None:
    """show() remains callable on widgets that define a 'display' traitlet."""
    widget = widget_cls(display={"x_grid": True})
    with patch("IPython.display.display") as mock_display:
        assert widget.show() is None
    mock_display.assert_called_once_with(widget)


DF_XY = pd.DataFrame(
    {"a": [1.0, 2.0, 3.0, np.nan], "b": [4.0, 5.0, 6.0, 7.0], "g": list("ppqq")}
)


@pytest.mark.parametrize(
    ("widget_cls", "columns", "series_key", "x_label"),
    [
        (ScatterPlotWidget, {"x": "a", "y": "b"}, "x", "a"),
        (BarPlotWidget, {"x": "a", "y": "b"}, "x", "a"),
        (BoxPlotWidget, {"y": "a"}, "y", None),
        (HistogramWidget, {"x": "a"}, "values", "a"),
    ],
)
def test_cartesian_widgets_take_dataframe_columns(
    widget_cls: type, columns: dict[str, str], series_key: str, x_label: str | None
) -> None:
    """DataFrame columns become series per color group and axis labels."""
    widget = widget_cls(DF_XY, color="g", y_axis={"scale_type": "log"}, **columns)
    assert [series_dict["label"] for series_dict in widget.series] == ["p", "q"]
    assert [list(series_dict[series_key]) for series_dict in widget.series] == [
        [1.0, 2.0],
        [3.0],
    ]
    y_label = {"label": columns["y"]} if "y" in columns else {}
    assert widget.y_axis == {"scale_type": "log"} | y_label
    assert (widget.x_axis or {}).get("label") == x_label
    assert len(widget_cls(DF_XY, **columns).series) == 1  # no color: one series


@pytest.mark.parametrize(
    ("data", "kwargs", "err", "match"),
    [
        ([{"x": [1], "y": [2]}], {"x": "a"}, TypeError, r"columns \['a', None\] need"),
        (DF_XY, {"x": "a"}, ValueError, r"column\(s\) for \['y'\]"),
        (DF_XY, {"x": "a", "y": "nope"}, KeyError, "nope"),
    ],
)
def test_cartesian_dataframe_errors(
    data: Any, kwargs: dict[str, str], err: type[Exception], match: str
) -> None:
    """Column names need a DataFrame that has them all."""
    with pytest.raises(err, match=match):
        ScatterPlotWidget(data, **kwargs)


def test_heatmap_matrix_takes_dataframe() -> None:
    """A DataFrame becomes x_items, y_items and values (NaN as None)."""
    df_matrix = pd.DataFrame({"c1": [1, 3], "c2": [2, 4]}, index=pd.Index(["r1", "r2"]))
    widget = HeatmapMatrixWidget(df_matrix)
    assert [item["key"] for item in widget.x_items] == ["c1", "c2"]
    assert [item["key"] for item in widget.y_items] == ["r1", "r2"]
    assert widget.values == [[1, 2], [3, 4]]  # ruff: ignore[pandas-use-of-dot-values]
    with pytest.raises(ValueError, match="in the DataFrame, not both"):
        HeatmapMatrixWidget(df_matrix, values=[[0]])
    # NaN cells become None (empty cells) instead of failing as non-finite
    widget = HeatmapMatrixWidget(pd.DataFrame({"a": [1.0, float("nan")]}))
    assert widget.values == [[1.0], [None]]  # ruff: ignore[pandas-use-of-dot-values]
    # reassigned items and values normalize like constructor ones
    widget.x_items, widget.y_items = "Fe", np.array(["O", "Li"])
    widget.values = np.eye(2)
    assert widget.x_items == [{"key": "Fe", "label": "Fe"}]
    assert [item["key"] for item in widget.y_items] == ["O", "Li"]
    assert widget.values == [[1.0, 0.0], [0.0, 1.0]]  # ruff: ignore[pandas-use-of-dot-values]
    assert type(widget.values) is list
    widget.show_values = np.False_  # syncs a plain bool
    assert widget.get_state(["show_values"]) == {"show_values": False}
    assert type(widget.show_values) is bool
    with pytest.raises(tl.TraitError, match="'show_values' trait"):
        widget.show_values = [1]


@pytest.mark.parametrize("orientation", ["horizontal", "HORIZONTAL"])
def test_bar_plot_dataframe_column_roles_and_orientation(orientation: str) -> None:
    """A column can be x and color; horizontal bars label y with x's column."""
    df_bars = pd.DataFrame({"c": ["a", "b"], "v": [1, 2], "": ["p", "q"]})
    for color, labels in (("c", ["a", "b"]), ("", ["p", "q"])):
        widget = BarPlotWidget(df_bars, x="c", y="v", color=color)
        assert [series_dict["label"] for series_dict in widget.series] == labels
    flipped = BarPlotWidget(df_bars, x="c", y="v", orientation=orientation)
    assert (flipped.y_axis, flipped.x_axis) == ({"label": "c"}, {"label": "v"})
