"""Tests for Sankey diagrams."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pandas as pd
import pytest

import matterviz as mv
from matterviz.sankey import sankey_flow_data
from matterviz.widgets.sankey import SankeyWidget


if TYPE_CHECKING:
    from typing import Any, Literal


@pytest.mark.parametrize("labels_with_counts", [True, "percent", False])
def test_sankey(
    df_float: pd.DataFrame, labels_with_counts: bool | Literal["percent"]
) -> None:
    """Widget data is sankey_flow_data and links cover every row."""
    cols = df_float.A, df_float.B
    widget = mv.sankey(*cols, labels_with_counts=labels_with_counts, node_align="left")
    assert isinstance(widget, SankeyWidget)
    assert widget.node_align == "left"
    flow = sankey_flow_data(*cols, labels_with_counts=labels_with_counts)
    assert widget.data == flow
    assert sum(lnk["value"] for lnk in widget.data["links"]) == len(df_float)


@pytest.mark.parametrize(
    ("source", "target", "kwargs", "match"),
    [
        ([1, 2], [None, None], {}, "No rows with values in both"),
        ([1, 2], [3], {}, "same length"),
        (
            pd.Series([1, 2], index=[0, 1]),
            pd.Series([3, 4], index=[5, 6]),
            {},
            "share no index labels",
        ),
        (
            [1, 2],
            [3, 4],
            {"labels_with_counts": "pct"},
            "labels_with_counts='pct' must be True, False or 'percent'",
        ),
    ],
)
def test_sankey_invalid_inputs(
    source: Any, target: Any, kwargs: dict[str, Any], match: str
) -> None:
    """Unlinked, unequal or disjoint columns and invalid label modes raise."""
    with pytest.raises(ValueError, match=match):
        mv.sankey(source, target, **kwargs)


def test_sankey_columns_pair_by_index() -> None:
    """Series pair by index label; unnamed arrays' nodes come from "source" and
    "target" columns, also for equal values.
    """
    src = pd.Series(["a", "b", "b"], index=[0, 1, 2])
    tgt = pd.Series(["y", "x", "x"], index=[2, 1, 0])
    flow = sankey_flow_data(src, tgt, labels_with_counts=False)
    links = [(lnk["source"], lnk["target"], lnk["value"]) for lnk in flow["links"]]
    assert [node["label"] for node in flow["nodes"]] == ["a", "b", "x", "y"]
    assert links == [(0, 2, 1), (1, 2, 1), (1, 3, 1)]  # a-x, b-x, b-y by label
    columns = [node["metadata"]["column"] for node in flow["nodes"]]
    assert columns == ["source", "source", "target", "target"]


SHARED = {"src": ["A", "A", "A", "B"], "tgt": ["C", "C", "A", "C"]}
WITH_NAN = {"src": ["a", "a", "a", "b", None], "tgt": ["x", "x", None, "y", "y"]}


@pytest.mark.parametrize(
    ("data", "labels_with_counts", "expected_labels", "expected_links"),
    [
        (
            SHARED,
            True,
            ["A: 3", "B: 1", "C: 3", "A: 1"],
            [(0, 2, 2), (0, 3, 1), (1, 2, 1)],
        ),
        (SHARED, "percent", ["A: 75.0%", "B: 25.0%", "C: 75.0%", "A: 25.0%"], None),
        (SHARED, False, ["A", "B", "C", "A"], None),
        # rows missing either value count toward neither labels nor links
        (WITH_NAN, True, ["a: 2", "b: 1", "x: 2", "y: 1"], [(0, 2, 2), (1, 3, 1)]),
        (WITH_NAN, "percent", ["a: 66.7%", "b: 33.3%", "x: 66.7%", "y: 33.3%"], None),
    ],
)
def test_sankey_flow_data(
    data: dict[str, list[Any]],
    labels_with_counts: bool | Literal["percent"],
    expected_labels: list[str],
    expected_links: list[tuple[int, int, int]] | None,
) -> None:
    """A value in both columns gets one node per side, so no link is a self-loop."""
    df_in = pd.DataFrame(data)
    flow = sankey_flow_data(df_in.src, df_in.tgt, labels_with_counts=labels_with_counts)
    assert [node["label"] for node in flow["nodes"]] == expected_labels
    node_columns = [node["metadata"]["column"] for node in flow["nodes"]]
    assert node_columns == ["src"] * 2 + ["tgt"] * 2
    if expected_links:
        links = [(lnk["source"], lnk["target"], lnk["value"]) for lnk in flow["links"]]
        assert links == expected_links


@pytest.mark.parametrize(
    ("source", "target", "expected_labels"),
    [
        ([2**53 + 1], [1.5], [f"{2**53 + 1}: 1", "1.5: 1"]),  # would round as float
        ([221, 221], [1.5, 2.5], ["221: 2", "1.5: 1", "2.5: 1"]),
        ([("A",)], ["B"], ["('A',): 1", "B: 1"]),
    ],
)
def test_sankey_flow_data_keeps_column_values(
    source: list[Any], target: list[Any], expected_labels: list[str]
) -> None:
    """Node values keep each column's own type."""
    nodes = sankey_flow_data(source, target)["nodes"]
    assert [node["label"] for node in nodes] == expected_labels


def test_sankey_flow_data_skips_unused_categories() -> None:
    """Categorical columns link only observed pairs, so all-NaN rows raise."""
    df_cat = pd.DataFrame(
        {
            "src": pd.Categorical(["a", None], categories=["a", "b"]),
            "tgt": pd.Categorical(["x", "x"], categories=["x", "y"]),
        }
    )
    flow = sankey_flow_data(df_cat.src, df_cat.tgt, labels_with_counts=False)
    assert [node["label"] for node in flow["nodes"]] == ["a", "x"]
    assert flow["links"] == [{"source": 0, "target": 1, "value": 1}]
    with pytest.raises(ValueError, match="No rows with values in both"):
        mv.sankey(df_cat.src.iloc[1:], df_cat.tgt.iloc[1:])
