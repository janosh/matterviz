"""Tests for raincloud plots."""

from __future__ import annotations

from typing import Any

import pandas as pd
import pytest
import traitlets as tl

import matterviz as mv


RAINCLOUD_DEFAULTS = {
    "orientation": "horizontal",
    "kind": "violin+box",
    "side": "positive",
    "points": "strip",
    "point_side": "negative",
    "violin_width": 0.6,
    "violin_style": {"opacity": 0.7},
    "sample_style": {"radius": 2, "opacity": 0.5},
    # left to MatterViz, which draws no outlier markers over drawn samples
    "show_outliers": None,
    "bandwidth": None,
}


@pytest.mark.parametrize(
    "kwargs",
    [
        {},
        {"orientation": "vertical", "bandwidth": 0.3},
        {"points": "none", "show_outliers": False, "bandwidth": "scott"},
        {"points": "swarm", "side": "negative", "kind": "box", "violin_width": 0.5},
    ],
)
def test_rainclouds(kwargs: dict[str, Any]) -> None:
    """One series of raw samples per dataset; kwargs are traits over the defaults."""
    srs_in = pd.Series([1.0, 2.0, 4.0], index=[7, 8, 9])
    data = {"series": srs_in, "list": [3, 5], "tuple": (6, 7)}
    widget = mv.rainclouds(data, **kwargs)
    assert isinstance(widget, mv.widgets.BoxPlotWidget)
    assert widget.series == [
        {"y": [1, 2, 4], "label": "series"},
        {"y": [3, 5], "label": "list"},
        {"y": [6, 7], "label": "tuple"},
    ]
    for trait, value in (RAINCLOUD_DEFAULTS | kwargs).items():
        assert getattr(widget, trait) == value, trait


def test_rainclouds_style_dicts_merge_over_defaults() -> None:
    """User style dicts keep the default keys they don't set."""
    styles = {"violin_style": {"stroke_width": 2}, "sample_style": {"radius": 5}}
    widget = mv.rainclouds({"a": [1, 2]}, **styles)
    assert widget.violin_style == {"opacity": 0.7, "stroke_width": 2}
    assert widget.sample_style == {"radius": 5, "opacity": 0.5}


@pytest.mark.parametrize(
    ("data", "kwargs", "err", "match"),
    [
        ({"a": [1, 2]}, {"kind": "strip"}, tl.TraitError, "'kind' trait"),
        ({"a": [1, 2]}, {"bandwidth": 0}, tl.TraitError, "bandwidth must be > 0"),
        ({"a": [[1, 2]]}, {}, tl.TraitError, "values must be numeric"),
        (
            {"a": [1, 2], "b": [1, float("nan"), float("inf")]},
            {},
            ValueError,
            r"rainclouds data 'b' has 2 non-finite \(NaN/inf\) of 3 values",
        ),
        ({1: [1, 2], "1": [3, 4]}, {}, ValueError, "labels must be unique as strings"),
    ],
)
def test_rainclouds_invalid(
    data: dict[Any, Any], kwargs: dict[str, Any], err: type[Exception], match: str
) -> None:
    """Invalid traits, non-finite samples and colliding labels raise."""
    with pytest.raises(err, match=match):
        mv.rainclouds(data, **kwargs)
