"""Tests for hierarchy widgets: SunburstWidget and TreemapWidget."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, Literal

import numpy as np
import pytest
import traitlets as tl

import matterviz as mv
from matterviz.widgets.sunburst import SunburstWidget
from matterviz.widgets.treemap import TreemapWidget


if TYPE_CHECKING:
    from matterviz.widgets.base import MatterVizWidget


@pytest.mark.parametrize("widget_cls", [TreemapWidget, SunburstWidget])
def test_hierarchy_config_defaults(widget_cls: type) -> None:
    """The renderer picks defaults, with None reserved for hiding the color bar."""
    base_traits = {"widget_type", "css", "show_controls", "controls_open"}
    state = widget_cls().to_dict()
    assert state.pop("color_bar") == {}
    non_none = {key for key, val in state.items() if val is not None} - base_traits
    assert not non_none, f"expected None defaults, got non-None for {sorted(non_none)}"


@pytest.mark.parametrize(
    ("widget_cls", "geometry", "enum_key"),
    [
        (
            TreemapWidget,
            {
                "label_fit": "shrink",
                "label_min_font_size": 7,
                "label_max_font_size": 14,
                "parent_label_font_size": 16,
                "metric_labels": "auto",
                "value_labels": 2,
                "value_unit": "LOC",
            },
            "label_fit",
        ),
        (
            SunburstWidget,
            {
                "shape": "icicle",
                "inner_radius": 0.2,
                "pad_angle": 0.1,
                "label_rotation": "radial",
            },
            "shape",
        ),
    ],
)
def test_hierarchy_widget_traits(
    widget_cls: type, geometry: dict[str, Any], enum_key: str
) -> None:
    """Both charts normalize hierarchy updates, validate chart options and sync zoom."""
    data = {"label": "root", "children": [{"label": "a", "value": np.float64(2.5)}]}
    config = {
        **geometry,
        "value_mode": "total",
        "label_text": "label+value",
        "color_values": {"key": "energy"},
        "color_scale": {"scheme": "interpolateViridis", "value_range": [0, 1]},
        "color_bar": None,
        "max_children": 3,
        "export_formats": ["png", "webp", "jpeg", "svg", "csv"],
        "zoom_root_id": "root/a",
    }
    widget = widget_cls(data=data, **config)
    leaf_value = widget.data["children"][0]["value"]
    assert leaf_value == 2.5
    assert type(leaf_value) is float  # numpy scalar normalized
    state = widget.to_dict()
    for key, expected in config.items():
        assert state[key] == expected

    # zoom_root_id is two-way synced: assignment after construction must work
    widget.zoom_root_id = None
    assert widget.zoom_root_id is None
    # ids are strings or numbers (numpy ones as Python numbers); anything else, NaN
    # included, used to be accepted and break syncing
    widget.zoom_root_id = np.int64(3)
    assert type(widget.zoom_root_id) is int
    for bad_id in (np.nan, {"id": 1}, ["root"]):
        with pytest.raises(tl.TraitError):
            widget.zoom_root_id = bad_id
    assert widget.zoom_root_id == 3

    for bad_key in ("value_mode", "label_text", enum_key):
        with pytest.raises(tl.TraitError, match=f"'{bad_key}' trait.*'not-an-option'"):
            widget_cls(data=data, **{bad_key: "not-an-option"})
    # one cap for every level, or one per depth
    for max_children in (0, 5, [0, 5], []):
        assert widget_cls(data=data, max_children=max_children).max_children == (
            max_children
        )
    for bad_cap in (-1, 1.5, "3", {"depth": 3}):
        with pytest.raises(tl.TraitError, match="'max_children' trait"):
            widget_cls(data=data, max_children=bad_cap)
    # the export pane has figure images, CSV and JSON, none of the other export formats
    for bad_format in ("jpg", "pdf", "tsv", "md", "tex"):
        with pytest.raises(tl.TraitError, match=f"'export_formats'.*'{bad_format}'"):
            widget_cls(data=data, export_formats=["png", bad_format])
    with pytest.raises(TypeError, match="show_counts"):
        widget_cls(data=data, show_counts="value")
    assert widget_cls(data=data, export_formats=[]).export_formats == []

    widget.data = [{"label": "x", "value": np.int64(1)}, {"label": "y", "value": 2}]
    assert type(widget.to_dict()["data"][0]["value"]) is int
    # a lone leaf syncs as given: MatterViz draws it as the chart's one cell
    widget.data = {"label": "Fe-O", "value": np.int64(4)}
    assert widget.data == {"label": "Fe-O", "value": 4}
    for bad_data, match in (
        ("Fe-O", "'data' trait.*expected a dict or a list"),
        ({1: "a", "1": "b"}, r"\.data has keys that collide as strings"),
        ([{"value": np.nan}], r"\.data\.value contains non-finite float value: nan"),
    ):
        with pytest.raises(tl.TraitError, match=match):
            widget.data = bad_data


@pytest.mark.parametrize("mode", [0, -1, 1.5, True, "sometimes"])
def test_invalid_treemap_label_mode(mode: object) -> None:
    """Only explicit modes or positive integer depths enable label details."""
    for key in ("metric_labels", "value_labels"):
        with pytest.raises(tl.TraitError):
            TreemapWidget(**{key: mode})


@pytest.mark.parametrize("kind", ["treemap", "sunburst"])
def test_hierarchy_charts_render(kind: Literal["treemap", "sunburst"]) -> None:
    """MatterViz names arities, caps each depth on its own and draws a lone leaf."""

    def labels(widget: MatterVizWidget) -> set[str]:
        widget.set_trait("label_text", "label+value")
        widget.set_trait("css", "width: 700px; height: 480px;")
        svg = widget.to_img(fmt="svg").decode()
        # a sunburst writes the total in its center
        texts = re.findall(r">([^<>]+)</(?:text|tspan)>", svg)
        return {text for text in texts if " " in text}

    samples = ["Li2O"] * 3 + ["Fe2O3", "Fe4O6", "FeO", "Na2O", "MgO"]
    samples += ["Fe", "O", "O", "Cu"]
    widget = mv.chem_sys_hierarchy(samples, kind=kind, group_by="formula")
    systems = {"unary 4", "O 2", "Fe 1", "Cu 1", "binary 8", "Fe-O 3"}
    formulas = {"Fe2O3 1", "Fe4O6 1", "FeO 1", "Li2O 3", "MgO 1", "Na2O 1"}
    binaries = {"Li-O 3", "Mg-O 1", "Na-O 1"}
    assert labels(widget) == systems | formulas | binaries
    # one system per arity (ties keep the alphabetically first): the others fold into
    # an "Other" holding their formulas, and the formula level stays uncapped
    widget.max_children = [0, 1]
    assert labels(widget) == systems | formulas | {"Other 2", "Other 5"}
    assert labels(getattr(mv, kind)({"label": "Fe-O", "value": 4})) == {"Fe-O 4"}
