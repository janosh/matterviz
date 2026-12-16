"""Tests for histogram and element histogram plots."""

from __future__ import annotations

import importlib
import re
from typing import Any

import numpy as np
import pandas as pd
import pytest
import traitlets as tl

from matterviz.histogram import elements_hist, histogram
from matterviz.widgets.bar_plot import BarPlotWidget
from matterviz.widgets.histogram import HistogramWidget
from tests.conftest import df_regr


@pytest.fixture
def python_bins(monkeypatch: pytest.MonkeyPatch) -> None:
    """Bin every histogram in Python, as for data too large for the browser."""
    # the matterviz.histogram attribute is the histogram function, not its module
    histogram_mod = importlib.import_module("matterviz.histogram")
    monkeypatch.setattr(histogram_mod, "MAX_BROWSER_HISTOGRAM_VALUES", 0)


@pytest.mark.parametrize(
    ("bins", "expected_bins"),
    [
        (np.int64(4), 4),  # NumPy ints as bins
        # ceil(log2(5)) + 1 = 4 bins, which 0 to 6 fill with 2 whole numbers each
        ("sturges", [-0.5, 1.5, 3.5, 5.5, 7.5]),
        ("auto", None),  # MatterViz runs NumPy's "auto" rule itself
        (np.array([0, 3, 6]), [0, 3, 6]),  # edges
    ],
)
def test_histogram_sends_raw_values(
    bins: Any, expected_bins: int | list[float] | None
) -> None:
    """Raw values and widget traits reach the browser, which bins and labels them."""
    values = {"a": [0.0, 1.0, 2.0], "b": [5.0, 6.0]}
    widget = histogram(values, bins=bins, normalize="density", y_axis={"format": "~s"})
    assert widget.bins == expected_bins
    assert widget.series == [
        {"values": [0, 1, 2], "label": "a"},
        {"values": [5, 6], "label": "b"},
    ]
    assert (widget.normalize, widget.y_axis) == ("density", {"format": "~s"})
    assert widget.x_axis == {"label": "Value"}
    # left to the component: count axis label, overlay mode, legend for > 1 series
    assert (widget.mode, widget.show_legend, widget.x_range) == (None, None, None)
    for option in ("density", "log_y", "bin_width"):  # no aliases of widget traits
        unknown: dict[str, Any] = {option: True}
        with pytest.raises(
            TypeError, match=rf"Unknown HistogramWidget options: \['{option}'\]"
        ):
            histogram([1, 2], **unknown)


def test_histogram_sends_large_series_as_binary() -> None:
    """Large values and weights travel as binary arrays the frontend decodes."""
    from matterviz.widgets._binary import BINARY_SERIES_MIN_POINTS, is_binary_envelope

    vals = np.arange(BINARY_SERIES_MIN_POINTS, dtype=float)
    widget = HistogramWidget([{"values": vals, "weights": vals, "label": "a"}])
    (srs,) = widget.series
    assert is_binary_envelope(srs, "plot-series")
    assert {"values", "weights"} <= set(srs["arrays"])


def test_histogram_browser_x_range_and_series() -> None:
    """A Series' name titles the x axis, grouped columns split into one distribution
    per group, x_range pins the range the browser bins (leaving out other values).
    """
    df_vals = pd.DataFrame({"v": [-1.0, 0.5, 2.0, 3.0], "g": list("ppqq")})
    widget = histogram(dict(list(df_vals.groupby("g")["v"])), x_range=(0, 2.5))
    assert [series_dict["label"] for series_dict in widget.series] == ["p", "q"]
    assert [list(series_dict["values"]) for series_dict in widget.series] == [
        [-1.0, 0.5],
        [2.0, 3.0],
    ]
    assert (widget.x_range, widget.x_axis) == ([0, 2.5], {"label": "Value"})
    x_range = np.array([0, 2.5])  # arrays work too, not just tuples
    named = histogram(df_vals["v"], x_range=x_range)  # ty: ignore[invalid-argument-type]
    assert (named.x_range, named.x_axis) == ([0, 2.5], {"label": "v"})
    with pytest.raises(ValueError, match="must be a non-empty 1D array"):
        histogram(df_vals[["v"]])  # a DataFrame is no 1D array


# as count_elements(["Fe2O3", "LiFePO4"]) gives them, plus a zero count
ELEM_COUNTS = {"Li": 1, "O": 7, "P": 1, "Fe": 3, "Zr": 0}


@pytest.mark.parametrize(
    ("kwargs", "expected_x", "expected_y", "expected_labels"),
    [
        ({}, ["O", "Fe", "Li", "P"], [7, 3, 1, 1], ["58%", "25%", "8%", "8%"]),
        # percent labels stay shares of all elements, not just the kept ones
        ({"max_elements": 2}, ["O", "Fe"], [7, 3], ["58%", "25%"]),
        (
            {"show_values": "count"},
            ["O", "Fe", "Li", "P"],
            [7, 3, 1, 1],
            ["7", "3", "1", "1"],
        ),
        ({"show_values": None}, ["O", "Fe", "Li", "P"], [7, 3, 1, 1], None),
        (  # a Series of fractional counts
            {"counts": pd.Series({"Fe": 2.5, "O": 1234}), "show_values": "count"},
            ["O", "Fe"],
            [1234, 2.5],
            ["1,234", "2.5"],
        ),
    ],
)
def test_elements_hist(
    kwargs: dict[str, Any],
    expected_x: list[str],
    expected_y: list[float],
    expected_labels: list[str] | None,
) -> None:
    """Positive counts sort descending (ties in input order), traits pass through."""
    call_kwargs: dict[str, Any] = {"counts": ELEM_COUNTS} | kwargs
    widget = elements_hist(
        **call_kwargs, y_axis={"scale_type": "log"}, bar={"opacity": 0.9}
    )
    assert isinstance(widget, BarPlotWidget)
    (series,) = widget.series
    assert series == {
        "x": expected_x,
        "y": expected_y,
        "label": "Element Count",
    } | ({} if expected_labels is None else {"labels": expected_labels})
    assert widget.x_axis == {"label": "Element"}
    assert widget.y_axis == {"label": "Element Count", "scale_type": "log"}
    assert (widget.bar, widget.show_legend) == ({"opacity": 0.9}, None)


@pytest.mark.parametrize(
    ("kwargs", "err_type", "match"),
    [
        ({"show_values": "fraction"}, ValueError, "Invalid show_values"),
        # [:-1] would silently drop the least common element
        ({"max_elements": -1}, ValueError, "max_elements=-1 must be a positive int"),
        ({"max_elements": 0}, ValueError, "max_elements=0 must be a positive int"),
        (
            {"counts": {"Fe": 3, "O": -2}},
            ValueError,
            "element counts must be >= 0, got {'O': -2}",
        ),
        (
            {"counts": {"Fe": 3, "O": np.nan, "Li": np.inf}},
            ValueError,
            "elements_hist counts has 2 non-finite (NaN/inf) of 3 values",
        ),
        *[
            ({"counts": vals}, ValueError, "no element with a positive count")
            for vals in ({}, {"Fe": 0})
        ],
        # formulas are counted explicitly: elements_hist(count_elements(formulas))
        ({"counts": ["Fe2O3", "NaCl"]}, TypeError, "takes counts by element"),
        ({"log_y": True}, TypeError, "Unknown BarPlotWidget options: ['log_y']"),
    ],
)
def test_elements_hist_invalid_args(
    kwargs: dict[str, Any], err_type: type[Exception], match: str
) -> None:
    """Bad options, negative, non-finite or no counts and uncounted formulas raise."""
    call_kwargs: dict[str, Any] = {"counts": ELEM_COUNTS} | kwargs
    with pytest.raises(err_type, match=re.escape(match)):
        elements_hist(**call_kwargs)


# values on round numbers sit on bin edges, where a 1-ulp edge difference miscounts
edge_values = np.round(np.random.default_rng(0).uniform(0, 10, 20_000), 1)


@pytest.mark.usefixtures("python_bins")
@pytest.mark.parametrize("log_x", [False, True])
@pytest.mark.parametrize(
    ("bins", "n_fine"),
    [(10, 8400), (20, 7200), (100, 6000), (37, 8880), (20_000, 20_000)],
)
@pytest.mark.parametrize("values", [edge_values, df_regr.y_true])
def test_python_histogram(values: Any, log_x: bool, bins: int, n_fine: int) -> None:
    """Fine counts merge into exactly np.histogram's (by decade on a log x axis)."""
    x_axis = {"scale_type": "log"} if log_x else {}
    widget = histogram(values, bins=bins, x_axis=x_axis)
    (series,) = widget.series
    assert widget.bins == bins
    assert len(series["edges"]) == n_fine + 1
    vals = np.asarray(values)
    positive = vals[vals > 0]  # all a log x axis shows
    coarse = (
        np.geomspace(positive.min(), positive.max(), bins + 1)
        if log_x
        else np.histogram_bin_edges(vals, bins)
    )
    # every step-th fine edge is bit-identical to the coarse ones, and whole fine bins
    # merge into exactly np.histogram's counts, as the browser merges them
    step = n_fine // bins
    np.testing.assert_array_equal(np.asarray(series["edges"])[::step], coarse)
    merged = np.add.reduceat(series["counts"], range(0, n_fine, step))
    np.testing.assert_array_equal(merged, np.histogram(vals, coarse)[0])
    if not log_x:
        np.testing.assert_array_equal(merged, np.histogram(vals, bins)[0])
    assert widget.x_axis == {"label": getattr(values, "name", None) or "Value"} | (
        x_axis
    )


@pytest.mark.usefixtures("python_bins")
def test_python_histogram_dict_shares_bin_edges() -> None:
    """Dict input bins every series on edges spanning all values, with a legend."""
    widget = histogram(
        {"a": [0, 1], "b": [9, 10]}, bins=[0, 2, 10], bar={"opacity": 0.3}
    )
    assert widget.bar == {"opacity": 0.3}
    assert widget.bins is None  # explicit edges show as given
    assert [srs["label"] for srs in widget.series] == ["a", "b"]
    assert widget.series[0]["edges"] == widget.series[1]["edges"] == [0, 2, 10]
    # uncolored so MatterViz cycles its palette across series
    assert all("color" not in srs for srs in widget.series)
    assert [srs["counts"] for srs in widget.series] == [[2, 0], [0, 2]]
    # values outside x_range count toward no bin
    in_out: dict[str, list[float]] = {"inside": [0.25], "outside": [10.0]}
    counts = histogram(in_out, bins=2, x_range=(0, 1))
    assert [sum(srs["counts"]) for srs in counts.series] == [1, 0]


@pytest.mark.usefixtures("python_bins")
def test_python_histogram_rules_and_log_axis() -> None:
    """Rules bin like their count; a log x axis bins positive values by decade."""
    values = np.random.default_rng(0).lognormal(size=500)
    widget = histogram(values, bins="fd")
    n_fd = len(np.histogram_bin_edges(values, "fd")) - 1
    step = (len(widget.series[0]["edges"]) - 1) // n_fd
    merged = np.add.reduceat(widget.series[0]["counts"], range(0, step * n_fd, step))
    assert widget.bins == n_fd
    np.testing.assert_array_equal(merged, np.histogram(values, "fd")[0])
    with_zeros = np.concatenate([values, [0, -1]])
    for scale_type in ("log", {"type": "log"}):
        log_widget = histogram(with_zeros, bins="fd", x_axis={"scale_type": scale_type})
        assert (
            log_widget.bins == len(np.histogram_bin_edges(np.log10(values), "fd")) - 1
        )
        edges = np.asarray(log_widget.series[0]["edges"])
        assert edges[0] == values.min()
        log_steps = np.diff(np.log10(edges))
        np.testing.assert_allclose(log_steps, log_steps[0], rtol=1e-9, atol=0)
        assert sum(log_widget.series[0]["counts"]) == len(values)

    log_x: dict[str, Any] = {"x_axis": {"scale_type": "log"}}
    const_edges = histogram(np.full(5, 0.3), bins=10, **log_x).series[0]["edges"]
    np.testing.assert_allclose(
        [const_edges[0], const_edges[-1]], [0.3 / 10**0.5, 0.3 * 10**0.5], rtol=1e-15
    )
    pinned = histogram(np.geomspace(5, 50, 9), bins=10, x_range=(1, 100), **log_x)
    assert pinned.x_range == [1, 100]
    assert pinned.series[0]["edges"][0] == 1
    with pytest.raises(ValueError, match="needs positive values"):
        histogram([-1.0, 0.0], **log_x)


@pytest.mark.parametrize(
    ("values", "x_range", "expected_width"),
    [
        (np.random.default_rng(0).poisson(5, 10_000), None, 1),  # fd: 54 bins
        (np.random.default_rng(0).poisson(5, 10_000), (1.5, 8.2), 1),  # shows 2 to 8
        # fd: 15 bins, so ceil(1000 / 15) whole numbers each
        (np.random.default_rng(0).integers(0, 1000, 3000), None, 67),
    ],
)
def test_integer_rule_bins(
    values: Any,
    x_range: tuple[float, float] | None,
    expected_width: int,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A rule bins whole numbers between half-integers, equally many per bin, whether
    the browser or Python bins them (fractional widths drew empty bins and spikes).
    """
    lo, hi = (values.min(), values.max()) if x_range is None else (2, 8)
    edges = np.asarray(histogram(values, bins="fd", x_range=x_range).bins)
    np.testing.assert_array_equal(np.diff(edges), expected_width)
    assert edges[0] == lo - 0.5
    assert edges[-2] < hi < edges[-1]

    histogram_mod = importlib.import_module("matterviz.histogram")
    monkeypatch.setattr(histogram_mod, "MAX_BROWSER_HISTOGRAM_VALUES", 0)
    widget = histogram(values, bins="fd", x_range=x_range)
    (series,) = widget.series
    assert widget.bins == len(edges) - 1
    fine = np.asarray(series["edges"])
    np.testing.assert_array_equal(fine % 1, 0.5)
    np.testing.assert_array_equal(fine[:: (len(fine) - 1) // widget.bins], edges)
    if expected_width == 1:  # one bin per whole number
        assert series["counts"] == np.bincount(values)[lo : hi + 1].tolist()
    # fractional values and other axis scales keep the rule's count
    assert histogram(values + 0.5, bins="fd").series[0]["edges"][0] == min(values) + 0.5
    time_axis = histogram(values, bins="fd", x_axis={"scale_type": "time"})
    assert time_axis.series[0]["edges"][0] == min(values)


@pytest.mark.parametrize("rule", ["fd", "sturges"])
def test_log_axis_rule_ignores_browser_cutoff(
    rule: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A rule gives one bin count on a log x axis whether the browser or Python bins
    (fd gave 3716 bins below the value cutoff, 44 above it).
    """
    values = np.random.default_rng(0).lognormal(size=5000)
    x_axis = {"scale_type": "log"}
    browser_bins = histogram(values, bins=rule, x_axis=x_axis).bins
    histogram_mod = importlib.import_module("matterviz.histogram")
    monkeypatch.setattr(histogram_mod, "MAX_BROWSER_HISTOGRAM_VALUES", 0)
    python_bins = histogram(values, bins=rule, x_axis=x_axis).bins
    expected = len(np.histogram_bin_edges(np.log10(values), rule)) - 1
    assert browser_bins == python_bins == expected


@pytest.mark.parametrize(
    ("series", "match"),
    [
        ([{"edges": [0, 1], "counts": [1]}, {"values": [1]}], "can't mix"),
        (
            [{"edges": [0, 1], "counts": [1]}, {"edges": [0, 2], "counts": [1]}],
            "differ",
        ),
        ([{"edges": [0, 1, 2], "counts": [1]}], "one count per bin: 2, got 1"),
        ([{"edges": [1, 0], "counts": [1]}], "strictly ascending"),
        ([{"edges": [0, np.inf], "counts": [1]}], "non-finite"),
        ([{"edges": [0, 1], "counts": [1], "x_axis": "x2"}], "so bins on x"),
        ([{"edges": [0, 1], "counts": [1], "values": [1]}], "can't mix"),
        ([{"edges": [[0, 1], [2, 3]], "counts": [1]}], "edges must be a 1D numeric"),
        ([{"edges": ["a", "b"], "counts": [1]}], "edges must be a 1D numeric"),
        ([{"edges": 5, "counts": [1]}], "edges must be a 1D numeric"),
        ([{"edges": [0, 1, 2], "counts": [1, "a"]}], "counts must be a 1D numeric"),
        ([{"edges": [0, 1, 2], "counts": [1, None]}], "counts must be numbers >= 0"),
        ([{"edges": [0, 1, 2], "counts": [1, -5]}], "counts must be numbers >= 0"),
    ],
)
def test_widget_rejects_bad_prebinned_series(series: Any, match: str) -> None:
    """Pre-binned series need shared 1D edges, one count >= 0 per bin, unmixed, on x."""
    with pytest.raises(tl.TraitError, match=match):
        HistogramWidget(series)


def test_prebinned_widget_rejects_bin_edges() -> None:
    """Splitting or non-positive log x edges raise, whichever trait is set last."""
    series = [{"edges": [0, 1, 2], "counts": [1, 2]}]
    with pytest.raises(tl.TraitError, match="take a bin count, not bin edges"):
        HistogramWidget(series, bins=[0, 2])
    widget = HistogramWidget(series, bins=1)
    with pytest.raises(tl.TraitError, match="take a bin count, not bin edges"):
        widget.bins = [0, 2]
    edges_widget = HistogramWidget([{"values": [1, 2]}], bins=[0, 2])
    with pytest.raises(tl.TraitError, match="take a bin count, not bin edges"):
        edges_widget.series = series
    log_x = {"scale_type": {"type": "log"}}
    for bad_widget in (widget, edges_widget):
        with pytest.raises(tl.TraitError, match=r"positive bin edges, got 0\.0"):
            bad_widget.x_axis = log_x
    with pytest.raises(tl.TraitError, match=r"positive bin edges, got 0\.0"):
        HistogramWidget(series, x_axis=log_x)
    log_widget = HistogramWidget([{"values": [1, 2]}], x_axis=log_x)
    with pytest.raises(tl.TraitError, match=r"positive bin edges, got 0\.0"):
        log_widget.bins = [0, 2]
    with pytest.raises(tl.TraitError, match=r"positive bin edges, got 0\.0"):
        log_widget.series = series
    with pytest.raises(tl.TraitError, match="expected an int or a list"):
        log_widget.bins = 1_000_001


@pytest.mark.usefixtures("python_bins")
@pytest.mark.parametrize(
    ("values", "match"),
    [
        ({}, "must not be empty"),
        ([], "non-empty 1D"),
        ([[1, 2], [3, 4]], "non-empty 1D"),
        ([1, np.nan, 3], r"for 'Value' has 1 non-finite \(NaN/inf\) of 3 values"),
        (
            {"ok": [1, 2], "bad": [np.inf, -np.inf]},
            r"for 'bad' has 2 non-finite \(NaN/inf\) of 2 values",
        ),
        # 1 and "1" would show as two legend entries both labeled "1"
        ({1: [1, 2], "1": [3, 4]}, "labels must be unique as strings"),
    ],
)
def test_python_histogram_rejects_invalid_values(values: Any, match: str) -> None:
    """Histogram rejects empty, non-1D and non-finite inputs, naming the series."""
    with pytest.raises(ValueError, match=match):
        histogram(values)


def test_histogram_auto_bins_stay_automatic() -> None:
    """bins="auto" leaves the count to MatterViz's NumPy "auto" rule. Bools raise."""
    values = np.random.default_rng(0).normal(size=300)
    widget = histogram(values)
    assert isinstance(widget, HistogramWidget)  # binned in the browser
    assert widget.bins is None
    assert isinstance(fd_widget := histogram(values, bins="fd"), HistogramWidget)
    assert fd_widget.bins == len(np.histogram_bin_edges(values, "fd")) - 1
    with pytest.raises(TypeError, match="bins must be a count, rule or edges"):
        histogram(values, bins=True)


@pytest.mark.parametrize("bins", [3, "auto"])  # a count or a rule
@pytest.mark.parametrize("x_range", [(3, 1), (5, None), (None, 0)])
def test_histogram_rejects_inverted_x_range(
    x_range: tuple[float | None, float | None], bins: int | str
) -> None:
    """x_range with lo > hi, or with bin edges, raises."""
    with pytest.raises(ValueError, match="need lo <= hi"):
        histogram([1, 2, 3], x_range=x_range, bins=bins)
    with pytest.raises(ValueError, match="x_range or bin edges, not both"):
        histogram([1, 2, 3], x_range=(1, 2), bins=[0, 1, 2, 3])


@pytest.mark.parametrize("prebin", [False, True])
@pytest.mark.parametrize(
    ("bins", "match", "kwargs"),
    [
        ([0, 2, 1], "increase strictly", {}),
        ([0, 1, 1], "increase strictly", {}),
        ([0, np.nan], "2 to 1000001 finite numbers", {}),
        ([1], "2 to 1000001 finite numbers", {}),
        ([-1, 0, 0.5, 3], "positive bin edges", {"x_axis": {"scale_type": "log"}}),
        (0, "bins=0 must be a count from 1", {}),
        (2_000_000, "bins=2000000 must be a count from 1", {}),
    ],
)
def test_histogram_rejects_bad_bins(
    bins: Any, match: str, kwargs: dict[str, Any], prebin: bool, request: Any
) -> None:
    """Bad bin counts and edges raise ValueError, binned in Python or browser."""
    if prebin:
        request.getfixturevalue("python_bins")
    with pytest.raises(ValueError, match=match):
        histogram([1, 2, 3], bins=bins, **kwargs)


@pytest.mark.usefixtures("python_bins")
def test_python_histogram_preserves_zero_x_range_boundary() -> None:
    """Zero x_range bounds stay; a few-ulp range still bins like NumPy."""
    widget = histogram([1, 2, 3], x_range=(0, None), bins=3)
    edges = widget.series[0]["edges"]
    assert (widget.bins, edges[:: (len(edges) - 1) // 3]) == (3, [0, 1, 2, 3])
    tiny_range = 1 + np.random.default_rng(0).normal(size=1000) * 1e-16
    tiny = histogram(tiny_range, bins=3)
    assert tiny.series[0]["counts"] == np.histogram(tiny_range, 3)[0].tolist()
