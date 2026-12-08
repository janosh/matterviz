"""Tests for scatter plots."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np
import pandas as pd
import pytest

import matterviz as mv
from matterviz.widgets.binned_scatter_plot import BinnedScatterPlotWidget
from matterviz.widgets.scatter_plot import ScatterPlotWidget
from tests.conftest import df_regr, np_rng


if TYPE_CHECKING:
    from collections.abc import Callable
    from typing import Any

    from tests.conftest import DfOrArrays


X_COL, Y_COL, *_ = df_regr


def test_density_scatter(df_or_arrays: DfOrArrays) -> None:
    """Density scatter sends raw points and turns on point density and parity."""
    df, x, y = df_or_arrays
    widget = mv.density_scatter(x, y, df=df)
    assert isinstance(widget, ScatterPlotWidget)
    assert widget.x_axis == {"label": x if isinstance(x, str) else "Actual"}
    assert widget.y_axis == {"label": y if isinstance(y, str) else "Predicted"}
    (srs,) = widget.series
    np.testing.assert_array_equal(srs["x"], df_regr[X_COL])
    np.testing.assert_array_equal(srs["y"], df_regr[Y_COL])
    assert srs["markers"] == "points"
    # MatterViz's defaults: Scott bandwidth; y = x, auto fit, MAE and R²
    assert widget.point_density == widget.parity == {}


@pytest.mark.parametrize("plot_func", [mv.density_scatter, mv.density_hexbin])
def test_density_plots_use_series_names_and_drop_nan(
    plot_func: Callable[..., Any],
) -> None:
    """Series names become axis labels and NaN rows are dropped."""
    x_vals = pd.Series([*np_rng.random(5), np.nan], name="x")
    y_vals = pd.Series([*np_rng.random(5), 1.0], name="y")
    widget = plot_func(x_vals, y_vals, xlabel=None, ylabel="custom", parity=None)
    assert widget.parity is None
    assert widget.x_axis == {"label": "x"}
    assert widget.y_axis == {"label": "custom"}
    assert len(widget.series[0]["x"]) == 5
    unnamed = plot_func(pd.Series(x_vals.to_numpy()), y_vals.rename(None))
    assert (unnamed.x_axis, unnamed.y_axis) == (
        {"label": "Actual"},
        {"label": "Predicted"},
    )
    # integer df column labels name the axes too
    df_int_cols = pd.DataFrame({0: x_vals, 1: y_vals})
    int_cols = plot_func(0, 1, df=df_int_cols)
    assert (int_cols.x_axis, int_cols.y_axis) == ({"label": "0"}, {"label": "1"})


@pytest.mark.parametrize(
    "hist_kwargs",
    [
        {},
        {"marginal_bins": 100},
        {"marginal_bins": np.int64(100), "bin_px": 1.5},  # numpy ints are ints too
    ],
)
def test_binned_density_plots(
    df_or_arrays: DfOrArrays, hist_kwargs: dict[str, Any]
) -> None:
    """Binned density plots send raw points, overlays and marginal histograms."""
    df, x, y = df_or_arrays
    parity = {"fit_line": True}
    widget = mv.density_hexbin(x, y, df=df, parity=parity, **hist_kwargs)
    assert isinstance(widget, BinnedScatterPlotWidget)
    np.testing.assert_array_equal(widget.series[0]["x"], df_regr[X_COL])
    np.testing.assert_array_equal(widget.series[0]["y"], df_regr[Y_COL])
    assert widget.x_axis == {"label": x if isinstance(x, str) else "Actual"}
    assert widget.parity == parity
    with_hist = "marginal_bins" in hist_kwargs
    assert bool(widget.marginals) == with_hist
    if with_hist:
        assert widget.marginals["top"] == {"type": "histogram", "bins": 100}
        assert type(widget.marginals["top"]["bins"]) is int
    assert widget.density.get("bin_px") == hist_kwargs.get("bin_px")
    if with_hist:  # user marginals merge per side over the marginal_bins histograms
        custom = mv.density_hexbin(
            x, y, df=df, marginals={"right": None}, **hist_kwargs
        )
        assert custom.marginals == {
            "top": {"type": "histogram", "bins": 100},
            "right": None,
        }


@pytest.mark.parametrize(
    ("plot_func", "kwargs", "match"),
    [
        (mv.density_hexbin, {"x": [], "y": []}, "at least one finite"),
        (mv.density_hexbin, {"x": [np.nan, 1], "y": [1, np.nan]}, "at least one"),
        (mv.density_hexbin, {"x": [np.nan], "y": [1]}, "at least one finite"),
        (mv.density_scatter, {"x": [np.nan], "y": [1]}, "at least one finite"),
        (mv.density_scatter, {"x": [1, 2], "y": [1]}, "equal length"),
        (
            mv.density_hexbin,
            {"x": [1, 2], "y": [1, 2], "marginal_bins": 0},
            "marginal_bins=0 must be a positive int",
        ),
        (
            mv.density_hexbin,
            {"x": [1, 2], "y": [1, 2], "marginal_bins": True},
            "marginal_bins=True must be a positive int",
        ),
    ],
)
def test_density_plots_invalid_inputs(
    plot_func: Callable[..., Any], kwargs: dict[str, Any], match: str
) -> None:
    """Empty, non-finite or mismatched inputs and bad marginal bins raise."""
    with pytest.raises(ValueError, match=match):
        plot_func(**kwargs)


def test_density_scatter_kwargs() -> None:
    """Extra kwargs go to the widget, overriding defaults."""
    parity = {"metrics": ["RMSE"], "format": ".2f", "identity_line": False}
    widget = mv.density_scatter(
        [1, 2, 3],
        [1, 2, 4],
        point_density={"bandwidth": 0.1},
        color_scale={"type": "log"},
        parity=parity,
    )
    assert widget.point_density == {"bandwidth": 0.1}
    assert widget.color_scale == {"type": "log"}
    assert widget.parity == parity


@pytest.mark.parametrize("plot_func", [mv.density_scatter, mv.density_hexbin])
def test_density_plots_align_series_by_index(plot_func: Callable[..., Any]) -> None:
    """Two Series pair by index label, not position; disjoint indexes raise."""
    xs = pd.Series([1.0, 2.0, 3.0, 4.0], index=list("abcd"))
    shuffled = pd.Series([40.0, 10.0, 30.0, 20.0], index=list("dacb"))
    widget = plot_func(xs, shuffled)
    pairs = sorted(zip(widget.series[0]["x"], widget.series[0]["y"], strict=True))
    assert pairs == [(1, 10), (2, 20), (3, 30), (4, 40)]
    with pytest.raises(ValueError, match="share no index labels"):
        plot_func(xs, shuffled.set_axis(list("wxyz")))
    with pytest.raises(ValueError, match="must be unique"):
        plot_func(xs, shuffled.set_axis(list("aabc")))
