"""Tests for BoxPlotWidget, SankeyWidget and CoordinationBarPlotWidget."""

from __future__ import annotations

import json
from typing import Any, get_args

import numpy as np
import pytest
import traitlets as tl

from matterviz.coordination import CnSplitMode
from matterviz.widgets.box_plot import BoxPlotWidget
from matterviz.widgets.coordination_bar_plot import CoordinationBarPlotWidget
from matterviz.widgets.sankey import SankeyWidget
from tests.conftest import cubic_structure


@pytest.mark.parametrize(
    ("widget_cls", "widget_type"),
    [
        (BoxPlotWidget, "box_plot"),
        (SankeyWidget, "sankey"),
        (CoordinationBarPlotWidget, "coordination_bar_plot"),
    ],
)
def test_widget_type_and_defaults(widget_cls: type, widget_type: str) -> None:
    """Widgets construct empty, defer display defaults to the frontend."""
    widget = widget_cls()
    assert widget.widget_type == widget_type
    state = widget.to_dict()
    unset = {"orientation", "show_legend", "padding", "legend"}
    assert all(state[key] is None for key in unset & set(state))


def test_box_plot_series_normalized() -> None:
    """Numpy samples become JSON lists on init and on reassignment."""
    widget = BoxPlotWidget(
        [{"y": np.array([1, 2, 3]), "label": "a"}], kde_clip=[np.float64(0), None]
    )
    assert widget.series == [{"y": [1, 2, 3], "label": "a"}]
    assert widget.kde_clip == [0, None]
    widget.series = [{"y": np.arange(2.0)}]
    assert widget.series == [{"y": [0, 1]}]


@pytest.mark.parametrize(
    ("series", "match"),
    [
        ([{"x": [1]}], "key 'y'"),
        ([{"y": [1, float("nan")]}], "finite"),
        ({"y": [1]}, "list"),
    ],
)
def test_box_plot_rejects_invalid_series(series: Any, match: str) -> None:
    """Invalid series raise on init and leave assigned series unchanged."""
    with pytest.raises(tl.TraitError, match=match):
        BoxPlotWidget(series)
    widget = BoxPlotWidget([{"y": [1, 2]}])
    with pytest.raises(tl.TraitError, match=match):
        widget.series = series
    assert widget.series == [{"y": [1, 2]}]


@pytest.mark.parametrize(
    ("trait", "valid", "invalid"),
    # hand-written bandwidth only: test_js_prop_parity pins the generated enums
    [("bandwidth", "scott", "auto"), ("bandwidth", 0.3, "0.3")],
)
def test_box_plot_enum_traits(trait: str, valid: Any, invalid: Any) -> None:
    """The bandwidth trait takes MatterViz rule names or a number, nothing else."""
    widget = BoxPlotWidget(**{trait: valid})
    assert getattr(widget, trait) == valid
    with pytest.raises(tl.TraitError, match=f"The '{trait}' trait of a BoxPlotWidget"):
        setattr(widget, trait, invalid)


def test_sankey_data() -> None:
    """Sankey data needs nodes and links lists; numpy values are normalized."""
    data = {
        "nodes": [{"label": "a"}, {"label": "b"}],
        "links": [{"source": 0, "target": 1, "value": np.int64(3)}],
    }
    widget = SankeyWidget(data, link_color_mode="gradient")
    assert widget.data["links"][0]["value"] == 3
    assert type(widget.data["links"][0]["value"]) is int
    widget.data = {"nodes": ({"label": "a"},), "links": ()}  # tuples sync as lists
    assert widget.data == {"nodes": [{"label": "a"}], "links": []}
    with pytest.raises(tl.TraitError, match="'nodes' and 'links'"):
        widget.data = {"nodes": []}
    with pytest.raises(tl.TraitError, match="finite"):
        widget.data = {"nodes": [], "links": [{"value": float("nan")}]}
    with pytest.raises(tl.TraitError, match=r"'link_color_mode' trait.*'rainbow'"):
        widget.link_color_mode = "rainbow"


def test_coordination_structure_inputs() -> None:
    """Structures reach JS as a bare dict or {label: dict}, as MatterViz reads."""
    struct = cubic_structure(3, ["Si"], [0, 0, 0])
    assert CoordinationBarPlotWidget(struct).structures == struct
    for seq in ([struct, struct], np.array([struct, struct], dtype=object)):
        assert CoordinationBarPlotWidget(seq).structures == {
            "Structure 1": struct,
            "Structure 2": struct,
        }
    widget = CoordinationBarPlotWidget({1: struct}, strategy="explicit_only")
    assert widget.structures == {"1": struct}
    assert widget.strategy == "explicit_only"
    assert widget.mode is None  # the component's default (grouped)
    for split_mode in get_args(CnSplitMode):  # matterviz and MatterViz share names
        widget.split_mode = split_mode
    with pytest.raises(tl.TraitError, match="'split_mode' trait"):
        widget.split_mode = "by_structure_and_element"
    pmg_struct = pytest.importorskip("pymatgen.core").Structure.from_dict(struct)
    widget.structures = pmg_struct  # assignment converts too, keeping JSON syncable
    assert widget.structures == json.loads(json.dumps(pmg_struct.as_dict()))
    with pytest.raises(tl.TraitError, match="Expected a pymatgen Structure"):
        CoordinationBarPlotWidget(["not a structure"])
