"""Tests for periodic table heatmaps and tile plots as PeriodicTableWidgets."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

import numpy as np
import pandas as pd
import pytest
import traitlets as tl

import matterviz as mv
from matterviz.widgets.periodic_table import PeriodicTableWidget


if TYPE_CHECKING:
    from matterviz.typing import ElemCountMode


def test_ptable_heatmap_values_and_defaults() -> None:
    """Finite values pass through, NaN/inf are dropped, color bar shown by default."""
    widget = mv.ptable_heatmap({"Fe": 2, "O": 0.0, "Li": np.nan, "Na": np.inf})
    assert isinstance(widget, PeriodicTableWidget)
    assert widget.heatmap_values == {"Fe": 2.0, "O": 0.0}
    assert widget.color_scale == "interpolateViridis"
    assert widget.color_bar == {}
    assert widget.labels == {}


@pytest.mark.parametrize(
    ("count_mode", "expected"),
    [
        ("composition", {"Fe": 3.0, "O": 4.0, "Li": 1.0}),
        ("occurrence", {"Fe": 2.0, "O": 2.0, "Li": 1.0}),
        ("reduced_composition", {"Fe": 3.0, "O": 4.0, "Li": 1.0}),
    ],
)
def test_ptable_heatmap_count_mode(
    count_mode: ElemCountMode, expected: dict[str, float]
) -> None:
    """Compositions are counted per count_mode."""
    widget = mv.ptable_heatmap(["Fe2O3", "FeO", "Li"], count_mode=count_mode)
    assert widget.heatmap_values == expected


@pytest.mark.parametrize(
    ("heat_mode", "scale", "title"),
    [
        ("value", 1, "Count"),
        ("fraction", 1 / 4, "Count (fraction)"),
        ("percent", 25, "Count (%)"),
    ],
)
def test_ptable_heatmap_heat_mode(heat_mode: Any, scale: float, title: str) -> None:
    """Fraction/percent normalize by the finite sum, Series name titles color bar."""
    srs = pd.Series({"Fe": 1.0, "O": 3.0, "Li": np.nan}, name="Count")
    widget = mv.ptable_heatmap(srs, heat_mode=heat_mode)
    expected = {"Fe": 1 * scale, "O": 3 * scale}
    np.testing.assert_allclose(
        [widget.heatmap_values[key] for key in expected],
        list(expected.values()),
        rtol=1e-15,
        atol=0,
    )
    assert widget.color_bar == {"title": title}


def test_ptable_heatmap_color_bar_kwargs() -> None:
    """User color bar props override the Series-name title; None hides the bar."""
    srs = pd.Series({"Fe": 1}, name="Count")
    assert mv.ptable_heatmap(srs, color_bar={"title": "N"}).color_bar == {"title": "N"}
    assert mv.ptable_heatmap(srs, color_bar=None).color_bar is None


@pytest.mark.parametrize(
    ("color_scale", "expected"),
    [
        ("interpolateMagma", {"scheme": "interpolateMagma", "type": "log"}),
        (
            {"scheme": "interpolatePlasma", "value_range": [1, None]},
            {"scheme": "interpolatePlasma", "value_range": [1, None], "type": "log"},
        ),
    ],
)
def test_ptable_heatmap_log(color_scale: Any, expected: dict[str, Any]) -> None:
    """log=True turns the color scale into a log-type config."""
    widget = mv.ptable_heatmap({"Fe": 10, "O": 1000}, log=True, color_scale=color_scale)
    assert widget.color_scale == expected


def test_ptable_heatmap_exclude_and_fill() -> None:
    """Excluded elements are dropped and labeled, fill_value covers absent elements."""
    widget = mv.ptable_heatmap(
        {"Fe": 2, "O": 5, "N": 1},
        exclude_elements=["O", "N"],
        fill_value=0,
        labels={"Li": "x", "N": "user"},
    )
    assert "O" not in widget.heatmap_values
    assert widget.heatmap_values["Fe"] == 2
    excl_str = mv.ptable_heatmap({"Fe": 1, "O": 2}, exclude_elements="O")
    assert "O" not in excl_str.heatmap_values
    assert widget.heatmap_values["Na"] == 0
    assert len(widget.heatmap_values) == 116
    assert widget.labels == {"O": "excl.", "N": "user", "Li": "x"}  # user label wins


@pytest.mark.parametrize(
    ("srs", "title"),
    [
        (pd.Series(["Fe2O3", "FeO"], name="composition"), "Share (%)"),  # not numeric
        (pd.Series({"Fe": 1.0}, name=0), "0 (%)"),  # falsy name kept
        (pd.Series({"Fe": 1.0}), "Share (%)"),  # unnamed
        ({"Fe": 1.0}, "Share (%)"),
    ],
)
def test_ptable_heatmap_series_title(srs: Any, title: str) -> None:
    """A named numeric Series titles the color bar, percent mode always shows (%)."""
    assert mv.ptable_heatmap(srs, heat_mode="percent").color_bar == {"title": title}
    plain = mv.ptable_heatmap(srs).color_bar
    assert plain == ({"title": "0"} if title == "0 (%)" else {})


@pytest.mark.parametrize(
    ("kwargs", "err_msg"),
    [
        (dict(log=True, heat_mode="percent"), "Combining log color scale"),
        (dict(heat_mode="bogus"), "heat_mode='bogus' must be"),
        (
            dict(log=True, color_scale={"type": "arcsinh"}),
            "log=True conflicts with color scale type arcsinh",
        ),
        (dict(values={"Fe": 0, "O": 0}, heat_mode="percent"), "nonzero sum"),
        (dict(values={"Fe": -1, "O": 1}, heat_mode="fraction"), "nonzero sum"),
        (dict(values={"Fe": np.nan}), "no finite values"),
        (dict(values={}), "no finite values"),
        (dict(heat_mode="fraction", fill_value=0), "would count toward the fraction"),
    ],
)
def test_ptable_heatmap_raises(kwargs: dict[str, Any], err_msg: str) -> None:
    """Invalid option combinations and data without colorable values raise."""
    values = kwargs.pop("values", {"Fe": 1})
    with pytest.raises(ValueError, match=re.escape(err_msg)):
        mv.ptable_heatmap(values, **kwargs)


@pytest.mark.parametrize("n_splits", [2, 3, 4])
def test_ptable_heatmap_splits(n_splits: int) -> None:
    """Split values become per-element lists with NaN as None."""
    data = {"Fe": np.arange(n_splits, dtype=float), "O": [np.nan] * n_splits}
    widget = mv.ptable_heatmap_splits(data, color_bar={"title": "E"})
    assert widget.heatmap_values == {
        "Fe": list(map(float, range(n_splits))),
        "O": [None] * n_splits,
    }
    assert widget.color_bar == {"title": "E"}
    assert widget.color_scale == "interpolateViridis"


@pytest.mark.parametrize(
    ("n_splits", "split_layout"),
    [(2, "diagonal"), (3, "vertical"), (4, "triangular"), (4, None)],
)
def test_ptable_heatmap_splits_layout_and_tile_props(
    n_splits: int, split_layout: str | None
) -> None:
    """split_layout valid for the value count and tile_props pass to the widget."""
    widget = mv.ptable_heatmap_splits(
        {"Fe": list(range(n_splits))},
        split_layout=split_layout,
        tile_props={"float_fmt": ".2f", "show_number": False},
    )
    assert widget.split_layout == split_layout
    assert widget.tile_props == {"float_fmt": ".2f", "show_number": False}


@pytest.mark.parametrize(
    ("tile_props", "match"),
    [
        ({"show_symbol": np.False_}, None),  # numpy values normalized
        ({"role": "img", "tabindex": -1, "style": "opacity: 0.5"}, None),
        ({"aria-hidden": "true", "data-x": 1, "float_fmt": ".1f"}, None),
        *[
            ({key: "x"}, f"tile_props can't set \\['{key}'\\]")
            for key in [
                "active",
                "backdrop",
                "badge",
                "element",
                "href",
                "label",
                "segments",
                "split_layout",
            ]
        ],
        ({"show_nmae": False}, r"tile_props: unknown keys \['show_nmae'\]"),
        ({"onclick": "x"}, r"unknown keys \['onclick'\]"),
    ],
)
def test_tile_props_validation(tile_props: dict[str, Any], match: str | None) -> None:
    """tile_props allows ElementTile/HTML props, rejects table-set and unknown keys."""
    widget = PeriodicTableWidget()
    if match is None:
        widget.tile_props = tile_props
        assert widget.tile_props == tile_props
        assert not any(
            isinstance(val, np.generic) for val in widget.tile_props.values()
        )
        return
    with pytest.raises(tl.TraitError, match=match):
        widget.tile_props = tile_props
    assert widget.tile_props is None


def test_split_layout_rejects_unknown() -> None:
    """split_layout must be a layout matterviz knows."""
    with pytest.raises(tl.TraitError):
        PeriodicTableWidget(split_layout="grid")


def test_ptable_heatmap_splits_dataframe_and_series() -> None:
    """DataFrame rows (index = elements) and Series of lists give the same values."""
    df_splits = pd.DataFrame(
        {"a": [1.0, 2.0], "b": [3.0, 4.0]}, index=pd.Index(["Fe", "O"])
    )
    srs = pd.Series({"Fe": [1.0, 3.0], "O": [2.0, 4.0]})
    expected = {"Fe": [1.0, 3.0], "O": [2.0, 4.0]}
    assert mv.ptable_heatmap_splits(df_splits).heatmap_values == expected
    assert mv.ptable_heatmap_splits(srs).heatmap_values == expected


@pytest.mark.parametrize(
    ("data", "err_msg"),
    [
        ({}, "must not be empty"),
        ({"Fe": [1]}, "Number of splits 1 must be 2, 3, or 4"),
        ({"Fe": [1, 2, 3, 4, 5]}, "Number of splits 5 must be 2, 3, or 4"),
        ({"Fe": [1, 2], "O": [1, 2, 3]}, "O: got 3 values, expected 2"),
        ({"Fe": [1, 2], "Xx": [1, 2]}, "keys must be elements, got ['Xx']"),
        ({"Fe": [[1, 2]]}, "ptable_heatmap_splits: Fe must be a 1D numeric array"),
        # repeated keys were silently dropped by dict conversion
        (
            pd.DataFrame([[1, 2], [3, 4]], index=pd.Index(["Fe", "Fe"])),
            "element keys must be unique, got duplicates ['Fe']",
        ),
        (
            pd.Series([[1, 2], [3, 4]], index=["O", "O"]),
            "element keys must be unique, got duplicates ['O']",
        ),
    ],
)
def test_ptable_heatmap_splits_raises(data: Any, err_msg: str) -> None:
    """Empty data, bad split counts and unknown elements raise ValueError."""
    with pytest.raises(ValueError, match=re.escape(err_msg)):
        mv.ptable_heatmap_splits(data)


@pytest.mark.parametrize(
    "data",
    [
        {"Fe": [1.0, 2.0, np.nan], "O": np.array([3.0])},
        pd.Series({"Fe": [1.0, 2.0, np.nan], "O": [3.0]}),
        pd.DataFrame({"Fe": [1.0, 2.0, np.nan], "O": [3.0, np.nan, np.inf]}),
    ],
)
def test_ptable_hists_data(data: Any) -> None:
    """Dicts, Series and DataFrames send finite values for MatterViz to bin."""
    widget = mv.ptable_hists(data)
    assert widget.tile_plots == {"Fe": {"values": [1, 2]}, "O": {"values": [3]}}
    assert widget.tile_plot_config == {
        "bins": 20,
        "log_y": False,
        "color_scale": "interpolateRdBu",
    }
    assert widget.heatmap_values is None


def test_ptable_hists_config_and_labels() -> None:
    """bins, x_range, log_y, color_scale and labels map onto widget props."""
    data = {"Fe": [1, 2, 3], "O": [4.0]}
    widget = mv.ptable_hists(
        data,
        bins=7,
        x_range=(None, 3.5),
        log_y=True,
        color_scale=None,
        labels=lambda vals: f"n={len(vals)}" if len(vals) > 1 else None,
        color_bar={"title": "E"},
    )
    # MatterViz fills the None end from the finite data
    assert widget.tile_plot_config == {"bins": 7, "log_y": True, "x_range": [None, 3.5]}
    # 4.0 lies outside x_range, so MatterViz counts it toward no bin
    assert widget.tile_plots == {"Fe": {"values": [1, 2, 3]}, "O": {"values": [4]}}
    widget.tile_plot_config = widget.tile_plot_config | {"bins": 3}  # rebins in place
    assert widget.labels == {"Fe": "n=3"}
    assert widget.color_bar == {"title": "E"}
    assert mv.ptable_hists(data, labels={"Fe": "a"}).labels == {"Fe": "a"}


@pytest.mark.parametrize(
    ("data", "err_type", "err_msg"),
    [
        (
            {"Fe": [[1, 2], [3, 4]]},
            ValueError,
            "ptable_hists: Fe must be a 1D numeric array",
        ),
        ({"Fe": 3}, ValueError, "ptable_hists: Fe must be a 1D numeric array"),
        (
            pd.DataFrame([[1, 2], [3, 4]], columns=pd.Index(["Fe", "Fe"])),
            ValueError,
            "element keys must be unique, got duplicates ['Fe']",
        ),
    ],
)
def test_ptable_hists_raises(
    data: Any, err_type: type[Exception], err_msg: str
) -> None:
    """2D or scalar values and duplicate elements raise instead of being coerced."""
    with pytest.raises(err_type, match=re.escape(err_msg)):
        mv.ptable_hists(data)


@pytest.mark.parametrize("mode", ["markers", "line", "line+markers"])
def test_ptable_scatter_modes_and_series(mode: Any) -> None:
    """(x, y[, color]) tuples become x/y series; mode passes to tile_plot_config."""
    data = {
        "Fe": ([1, 2], [3.0, np.nan]),
        "O": (np.array([1.0, 2.0]), np.array([4.0, 5.0]), [0.1, 0.2]),
    }
    widget = mv.ptable_scatter(
        data, mode=mode, x_range=(0, None), y_range=(None, 9), color="red"
    )
    assert widget.tile_plots == {
        "Fe": {"x": [1.0, 2.0], "y": [3.0, None]},
        "O": {"x": [1.0, 2.0], "y": [4.0, 5.0], "color_values": [0.1, 0.2]},
    }
    assert widget.tile_plot_config == {
        "mode": mode,
        "color_scale": "interpolateViridis",
        "x_range": [0, None],  # MatterViz fills None ends from the data
        "y_range": [None, 9],
        "color": "red",
    }


def test_ptable_scatter_named_series_and_labels() -> None:
    """Named series share per-name colors across elements unless colored by values."""
    data = {
        "Fe": {"b": ([1], [2]), "a": ([1], [3])},
        "O": {"a": ([1], [4], [0.5])},
    }
    widget = mv.ptable_scatter(data, labels=lambda elem: f"{len(elem)} lines")
    fe_b, fe_a = widget.tile_plots["Fe"]
    assert fe_a["color"] == "#66c2a5"  # names are sorted: a first
    assert fe_b["color"] == "#fc8d62"
    assert "color" not in widget.tile_plots["O"][0]  # color_values win
    assert widget.labels == {"Fe": "2 lines", "O": "1 lines"}
    # names of mixed types sort by str instead of raising TypeError
    mixed_names = {"Fe": {1: ([1], [2]), "a": ([1], [3])}}
    mixed = mv.ptable_scatter(mixed_names)  # ty: ignore[invalid-argument-type]
    assert [srs["color"] for srs in mixed.tile_plots["Fe"]] == ["#66c2a5", "#fc8d62"]


def test_ptable_scatter_without_color_values() -> None:
    """Heat values work beside series without color_values."""
    data = {
        "Fe": np.array([[1.0, 2.0], [3.0, 4.0]]),
        "O": {"b": ([1], [2]), "a": ([1], [3])},
    }
    widget = mv.ptable_scatter(data, heatmap_values={"Fe": 1})
    assert "color_scale" not in widget.tile_plot_config
    assert widget.heatmap_values == {"Fe": 1}
    hists = mv.ptable_hists({"Fe": [1]}, color_scale=None, heatmap_values={"Fe": 1})
    assert hists.heatmap_values == {"Fe": 1}
    assert widget.tile_plots["Fe"] == {"x": [1.0, 2.0], "y": [3.0, 4.0]}
    assert [srs["color"] for srs in widget.tile_plots["O"]] == ["#fc8d62", "#66c2a5"]


def test_ptable_scatter_raises() -> None:
    """Tuples of neither (x, y) nor (x, y, color_values) raise."""
    with pytest.raises(
        ValueError, match=re.escape("must be an (x, y) or (x, y, color")
    ):
        mv.ptable_scatter({"Fe": ([1],)})  # ty: ignore[invalid-argument-type]


def test_tile_plots_sync_as_json() -> None:
    """Tile plots and their config sync as JSON on every assignment (numpy arrays,
    non-finite to None) and pass to the table as given: it checks their shape and
    shows any error in place (Python's copy of those checks rejected dumbbell series
    and lane_colors).
    """
    plots = {
        "Fe": {"values": np.array([1, np.nan, np.inf]), "color": "red"},
        "O": [{"values": [2]}, {"values": (3.5,)}],
    }
    widget = PeriodicTableWidget(tile_plots=plots)
    assert widget.tile_plots == {
        "Fe": {"values": [1.0, None, None], "color": "red"},
        "O": [{"values": [2]}, {"values": [3.5]}],
    }
    widget.tile_plots = {"Fe": {"x": np.arange(2), "y": [np.nan, 1]}}
    assert widget.tile_plots == {"Fe": {"x": [0, 1], "y": [None, 1]}}
    widget.tile_plot_config = {"bins": np.int64(5), "x_range": (np.float32(0), None)}
    assert widget.tile_plot_config == {"bins": 5, "x_range": [0.0, None]}
    dumbbells = {"Fe": {"anchor": 1.0, "values": [1.2, 0.9]}}
    widget = PeriodicTableWidget(
        tile_plots=dumbbells, tile_plot_config={"lane_colors": ["red", "blue"]}
    )
    assert widget.tile_plots == dumbbells
    widget.heatmap_values = {"Fe": np.int64(2)}  # normalized to JSON on assignment
    assert type(widget.heatmap_values["Fe"]) is int


def test_default_style() -> None:
    """Width-capped default style keeps tile rows from overlapping in wide cells."""
    widget = PeriodicTableWidget()
    assert widget.style == "width: 100%; max-width: 900px; aspect-ratio: 18/10;"
    assert PeriodicTableWidget(style="height: 300px").style == "height: 300px"
