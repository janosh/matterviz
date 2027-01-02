"""Tests for PeriodicTableWidget: element heatmaps and per-element tile plots."""

from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd
import pytest
import traitlets as tl

import matterviz as mv
from matterviz.widgets.periodic_table import PeriodicTableWidget


@pytest.mark.parametrize(
    ("count_mode", "expected"),
    [
        ("composition", {"Li": 1.0, "O": 4.0, "Fe": 3.0}),
        ("occurrence", {"Li": 1.0, "O": 2.0, "Fe": 2.0}),
    ],
)
def test_periodic_table_of_element_counts(
    count_mode: Any, expected: dict[str, float]
) -> None:
    """Counted elements become heat values, all others draw as missing tiles."""
    counts = mv.count_elements(["Fe2O3", "FeO", "Li"], count_mode)
    widget = mv.periodic_table(counts, labels={"H": "n/a"})
    assert isinstance(widget, PeriodicTableWidget)
    assert widget.heatmap_values == expected
    assert widget.labels == {"H": "n/a"}
    # shares of the total, shown as percentages by a d3 format
    shares = mv.periodic_table(counts / counts.sum(), tile_props={"float_fmt": ".1%"})
    assert shares.heatmap_values == {
        elem: val / sum(expected.values()) for elem, val in expected.items()
    }


@pytest.mark.parametrize(
    ("tile_props", "match"),
    [
        ({"show_symbol": np.False_, "split_lines": np.True_}, None),  # numpy normalized
        ({"role": "img", "tabindex": -1, "style": "opacity: 0.5"}, None),
        ({"aria-hidden": "true", "data-x": 1, "float_fmt": ".1f"}, None),
        *[
            # set by the table on each tile, no prop of it, or a callback
            ({key: "x"}, f"tile_props: unknown key '{key}'")
            for key in [
                "active",
                "backdrop",
                "badge",
                "element",
                "href",
                "label",
                "segments",
                "split_layout",
                "show_nmae",
                "onclick",
            ]
        ],
        # names the own keys, not those of any HTML element
        ({"zzz": 1}, r"'zzz', use one of \['float_fmt', .+ or an HTML attribute"),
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


@pytest.mark.parametrize(
    ("trait", "fe_value", "message"),
    [
        ("heatmap_values", [1, 2], r"^heatmap_values: \['Xx', 'fe'\] are not element"),
        ("tile_plots", {"values": [1]}, "tile_plots: unknown key 'fe', .+ 'Fe'"),
    ],
)
def test_element_keys_validation(trait: str, fe_value: Any, message: str) -> None:
    """Element-keyed traits reject keys that are no element symbol."""
    values = {"Fe": fe_value}
    assert getattr(PeriodicTableWidget(**{trait: values}), trait) == values
    with pytest.raises(tl.TraitError, match=message):
        PeriodicTableWidget(**{trait: values | {"fe": fe_value, "Xx": fe_value}})


def test_split_layout_rejects_unknown() -> None:
    """split_layout must be a layout matterviz knows."""
    with pytest.raises(tl.TraitError):
        PeriodicTableWidget(split_layout="grid")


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
    # a Series with a repeated element kept only the last of its values
    repeated = pd.Series([1.0, 2.0, 3.0], index=["Fe", "O", "Fe"])
    for assign in (
        lambda: PeriodicTableWidget(heatmap_values=repeated),
        lambda: setattr(widget, "heatmap_values", repeated),
    ):
        with pytest.raises(
            (ValueError, tl.TraitError),
            match=r"must be unique, got duplicates \['Fe'\]",
        ):
            assign()


def test_default_style() -> None:
    """Width-capped default css keeps tile rows from overlapping in wide cells."""
    widget = PeriodicTableWidget()
    assert widget.css == "width: 100%; max-width: 900px; aspect-ratio: 18/10;"
    assert PeriodicTableWidget(css="height: 300px").css == "height: 300px"
