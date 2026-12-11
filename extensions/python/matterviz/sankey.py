"""Sankey diagram for comparing the values of two columns."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pandas as pd

from matterviz.utils import align_series, series_name
from matterviz.widgets.sankey import SankeyWidget


if TYPE_CHECKING:
    from typing import Any

    from numpy.typing import ArrayLike


def sankey(source: ArrayLike, target: ArrayLike, **kwargs: Any) -> SankeyWidget:
    """Plot the co-occurrence of values in two columns as a Sankey diagram.

    Each distinct source value becomes a node on the left, each target value a node
    on the right, in order of their largest flow. Links carry the number of rows
    holding each (source, target) pair. A value present in both columns gets one
    node per side, so no link is a self-loop. Node metadata records the column each
    node comes from: the Series name, else "source" or "target".

    Args:
        source (ArrayLike): Values whose distinct ones become the left-side nodes,
            e.g. ``df["col"]``. pandas Series pair with target by index label.
        target (ArrayLike): Values whose distinct ones become the right-side nodes.
        **kwargs: SankeyWidget traits, e.g. ``label_text`` ("label+value" or
            "label+percent" append each node's row count or share of all rows to
            its label), ``orientation``, ``node_align``, ``link_color_mode``,
            ``value_format``, ``style``.

    Returns:
        SankeyWidget: The Sankey diagram.

    Raises:
        ValueError: If source and target differ in length or hold missing values.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.sankey(["a", "a", "b"], ["x", "y", "x"], label_text="percent")
        >>> [node["label"] for node in widget.data["nodes"]]
        ['a', 'b', 'x', 'y']
        >>> [tuple(link.values()) for link in widget.data["links"]]
        [(0, 2, 1), (0, 3, 1), (1, 2, 1)]
    """
    source, target = align_series(source, target)
    columns = (series_name(source, "source"), series_name(target, "target"))
    # .array pairs values by position and keeps each column's dtype (e.g.
    # categories, which observed=True keeps from forming zero-count links), so
    # index levels keep it too (to_numpy would not)
    pairs = pd.DataFrame(
        {"source": pd.Series(source).array, "target": pd.Series(target).array}
    )
    if n_missing := int(pairs.isna().any(axis=1).sum()):
        raise ValueError(
            f"source and target have {n_missing} rows with missing values of "
            f"{len(pairs)}. Drop or replace them before plotting."
        )
    grouped = pairs.groupby(["source", "target"], observed=True, sort=False)
    flows = pd.Series(grouped.size()).sort_values(ascending=False, kind="stable")
    # one node per value per side (a value in both columns gets two), in order of
    # first appearance in the flows
    node_ids: list[dict[Any, int]] = [{}, {}]
    nodes: list[dict[str, Any]] = []
    for side, column in enumerate(columns):
        for val in flows.index.unique(level=side):
            node_ids[side][val] = len(nodes)
            node = {"id": len(nodes), "label": str(val), "metadata": {"column": column}}
            nodes.append(node)
    links = [
        {"source": node_ids[0][src_val], "target": node_ids[1][tgt_val], "value": count}
        for (src_val, tgt_val), count in zip(flows.index, flows, strict=True)
    ]
    return SankeyWidget({"nodes": nodes, "links": links}, **kwargs)
