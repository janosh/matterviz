"""Tests for Sankey diagrams."""

from __future__ import annotations

from typing import Any

import pandas as pd
import pytest

import matterviz as mv


def nodes_and_links(
    widget: mv.widgets.SankeyWidget,
) -> tuple[list[tuple[str, str]], list[tuple[int, int, int]]]:
    """(label, column) per node and (source, target, value) per link of a widget."""
    nodes, links = widget.data["nodes"], widget.data["links"]
    assert [node["id"] for node in nodes] == list(range(len(nodes)))
    return (
        [(node["label"], node["metadata"]["column"]) for node in nodes],
        [(link["source"], link["target"], link["value"]) for link in links],
    )


@pytest.mark.parametrize(
    ("source", "target", "nodes", "links"),
    [
        # a value in both columns gets one node per side, so no link is a self-loop
        (
            pd.Series(["A", "A", "A", "B"], name="src"),
            pd.Series(["C", "C", "A", "C"], name="tgt"),
            [("A", "src"), ("B", "src"), ("C", "tgt"), ("A", "tgt")],
            [(0, 2, 2), (0, 3, 1), (1, 2, 1)],
        ),
        # Series pair by index label: a-x, b-x and b-y, not a-y, b-x twice
        (
            pd.Series(["a", "b", "b"], index=[0, 1, 2]),
            pd.Series(["y", "x", "x"], index=[2, 1, 0]),
            [("a", "source"), ("b", "source"), ("x", "target"), ("y", "target")],
            [(0, 2, 1), (1, 2, 1), (1, 3, 1)],
        ),
        # largest flows first; values keep their column's type (2**53 + 1 would
        # round as a float next to 1.5)
        (
            [221, 2**53 + 1, 221, ("A",)],
            [1.5, 2.5, 1.5, "B"],
            [
                ("221", "source"),
                (f"{2**53 + 1}", "source"),
                ("('A',)", "source"),
                ("1.5", "target"),
                ("2.5", "target"),
                ("B", "target"),
            ],
            [(0, 3, 2), (1, 4, 1), (2, 5, 1)],
        ),
        # categorical columns link only observed pairs
        (
            pd.Categorical(["a", "a"], categories=["a", "b"]),
            pd.Categorical(["x", "x"], categories=["x", "y"]),
            [("a", "source"), ("x", "target")],
            [(0, 1, 2)],
        ),
        ([], [], [], []),  # no rows: an empty diagram
    ],
)
def test_sankey(
    source: Any,
    target: Any,
    nodes: list[tuple[str, str]],
    links: list[tuple[int, int, int]],
) -> None:
    """Rows reduce to one node per value per side and one link per value pair."""
    widget = mv.sankey(source, target, node_align="left", label_text="label+percent")
    assert isinstance(widget, mv.widgets.SankeyWidget)
    assert nodes_and_links(widget) == (nodes, links)
    # other arguments are widget traits, e.g. count or percent label suffixes
    assert (widget.node_align, widget.label_text) == ("left", "label+percent")
    assert mv.sankey(source, target).label_text is None  # MatterViz's default: names


def test_sankey_links_cover_every_row(df_float: pd.DataFrame) -> None:
    """Link values sum to the row count and to each node's count in its column."""
    binned = (df_float[["A", "B"]] * 3).astype(int)
    widget = mv.sankey(binned.A, binned.B)
    nodes, links = nodes_and_links(widget)
    assert sum(value for *_, value in links) == len(df_float) == 30
    for idx, (label, column) in enumerate(nodes):
        through = sum(val for src, tgt, val in links if idx in (src, tgt))
        assert through == (binned[column] == int(label)).sum()


@pytest.mark.parametrize(
    ("source", "target", "match"),
    [
        ([1, 2], [3], "same length"),
        (
            pd.Series([1, 2], index=[0, 1]),
            pd.Series([3, 4], index=[5, 6]),
            "share 0 of their 2 and 2 index labels",
        ),
        *[
            (source, target, f"have {n_missing} rows with missing values of 3")
            for source, target, n_missing in [
                (["a", None, "b"], ["x", "y", "z"], 1),
                ([1.0, float("nan"), 2.0], [float("nan"), 1.0, 2.0], 2),
                (pd.Categorical(["a", None, None]), ["x", "y", None], 2),
            ]
        ],
    ],
)
def test_sankey_invalid_inputs(source: Any, target: Any, match: str) -> None:
    """Unequal or disjoint columns and missing values raise instead of dropping."""
    with pytest.raises(ValueError, match=match):
        mv.sankey(source, target)
