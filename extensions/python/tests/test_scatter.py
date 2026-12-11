"""Tests for parity scatter plots."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import numpy as np
import pandas as pd
import pytest
import traitlets as tl

import matterviz as mv
from tests.conftest import df_regr


if TYPE_CHECKING:
    from tests.conftest import ArraysOrSeries


def test_density_scatter(arrays_or_series: ArraysOrSeries) -> None:
    """Density scatter sends raw points and turns on point density and parity."""
    x, y = arrays_or_series
    widget = mv.density_scatter(x, y)
    assert isinstance(widget, mv.widgets.ScatterPlotWidget)
    assert widget.x_axis == {"label": getattr(x, "name", "Actual")}
    assert widget.y_axis == {"label": getattr(y, "name", "Predicted")}
    (srs,) = widget.series
    assert set(srs) == {"x", "y", "markers"}
    np.testing.assert_array_equal(srs["x"], df_regr.y_true)
    np.testing.assert_array_equal(srs["y"], df_regr.y_pred)
    assert srs["markers"] == "points"
    # MatterViz's defaults: Scott bandwidth; y = x, auto fit, MAE and R²
    assert widget.point_density == widget.parity == {}


@pytest.mark.parametrize(
    ("kwargs", "expected"),
    [
        # dict traits merge over the defaults at every depth, None replaces them
        ({"x_axis": {"scale_type": "log"}, "parity": None}, {"parity": None}),
        (
            {"y_axis": {"label": "custom"}, "point_density": {"bandwidth": 0.1}},
            {"y_axis": {"label": "custom"}, "point_density": {"bandwidth": 0.1}},
        ),
        (
            {"parity": {"metrics": ["RMSE"]}, "color_scale": {"type": "log"}},
            {"parity": {"metrics": ["RMSE"]}, "color_scale": {"type": "log"}},
        ),
        ({"marginals": "histogram"}, {"marginals": "histogram"}),
    ],
)
def test_density_scatter_kwargs(
    kwargs: dict[str, Any], expected: dict[str, Any]
) -> None:
    """Series names label the axes; kwargs are widget traits over the defaults."""
    x_vals = pd.Series([0.5, 1.0, 2.0], name=0)  # e.g. an int DataFrame column label
    widget = mv.density_scatter(x_vals, x_vals.rename("y"), **kwargs)
    defaults = {
        "x_axis": {"label": "0"} | kwargs.get("x_axis", {}),
        "y_axis": {"label": "y"},
        "point_density": {},
        "parity": {},
        "color_scale": None,
        "marginals": None,
    }
    for trait, value in (defaults | expected).items():
        assert getattr(widget, trait) == value, trait


def test_density_scatter_aligns_series_by_index() -> None:
    """Two Series pair by index label, not position; unshared labels raise."""
    xs = pd.Series([1.0, 2.0, 3.0, 4.0], index=list("abcd"))
    shuffled = pd.Series([40.0, 10.0, 30.0, 20.0], index=list("dacb"))
    (srs,) = mv.density_scatter(xs, shuffled).series
    assert (srs["x"], srs["y"]) == ([1, 2, 3, 4], [10, 20, 30, 40])
    # also when only some are: an inner join plotted fewer points without a word
    for labels, n_shared in (("wxyz", 0), ("abcz", 3)):
        with pytest.raises(ValueError, match=f"share {n_shared} of their 4 and 4"):
            mv.density_scatter(xs, shuffled.set_axis(list(labels)))
    with pytest.raises(ValueError, match="must be unique"):
        mv.density_scatter(xs, shuffled.set_axis(list("aabc")))


@pytest.mark.parametrize(
    ("x", "y", "err_cls", "match"),
    [
        ([np.nan, 1, 2], [1, 2, 3], ValueError, r"x has 1 non-finite \(NaN/inf\) of 3"),
        ([1, 2, 3], [np.inf, 2, np.nan], ValueError, "y has 2 non-finite"),
        (pd.Series([1, None]), pd.Series([1, 2]), ValueError, "x has 1 non-finite"),
        ([1, 2], [1], tl.TraitError, "columns must share one length"),
        ([[1, 2]], [[1, 2]], tl.TraitError, "values must be numeric"),
    ],
)
def test_density_scatter_invalid_inputs(
    x: Any, y: Any, err_cls: type[Exception], match: str
) -> None:
    """Non-finite values raise instead of dropping; so do mismatched shapes."""
    with pytest.raises(err_cls, match=match):
        mv.density_scatter(x, y)
