"""Sankey diagram for comparing the values of two columns."""

from __future__ import annotations

from typing import TYPE_CHECKING

import pandas as pd

from matterviz.utils import align_series, series_name
from matterviz.widgets.sankey import SankeyWidget


if TYPE_CHECKING:
    from typing import Any, Literal

    from numpy.typing import ArrayLike


def sankey(
    source: ArrayLike,
    target: ArrayLike,
    *,
    labels_with_counts: bool | Literal["percent"] = True,
    **kwargs: Any,
) -> SankeyWidget:
    """Plot the co-occurrence of values in two columns as a Sankey diagram.

    Each distinct source value becomes a node on the left, each target value a node
    on the right. Links carry the number of rows holding each (source, target)
    pair. A value present in both columns gets one node per side. Node metadata
    records the column each node comes from.

    Args:
        source (ArrayLike): Values whose distinct ones become the left-side nodes,
            e.g. ``df["col"]``. pandas Series pair with target by index label.
        target (ArrayLike): Values whose distinct ones become the right-side nodes.
        labels_with_counts (bool | "percent", optional): Whether to append value
            counts (or percentages of rows with values in both columns) to node
            labels. Rows missing either value are left out. Defaults to True.
        **kwargs: SankeyWidget traits, e.g. ``orientation``, ``node_align``,
            ``link_color_mode``, ``value_format``, ``style``.

    Returns:
        SankeyWidget: The Sankey diagram.

    Raises:
        ValueError: If no row has values in both columns.
    """
    flow_data = sankey_flow_data(source, target, labels_with_counts=labels_with_counts)
    if not flow_data["links"]:
        raise ValueError("No rows with values in both source and target to link")
    return SankeyWidget(flow_data, **kwargs)


def sankey_flow_data(
    source: ArrayLike,
    target: ArrayLike,
    *,
    labels_with_counts: bool | Literal["percent"] = True,
) -> dict[str, list[dict[str, Any]]]:
    """Count (source, target) value pairs as Sankey data.

    Only rows with values in both columns form links. Node counts (and percentage
    denominators) come from those same rows, so each node's label matches the total
    flow through it.

    Args:
        source (ArrayLike): Source (left side) values, as in sankey.
        target (ArrayLike): Target (right side) values of equal length.
        labels_with_counts (bool | "percent"): Whether to append counts to labels.
            If "percent", shows percentages of linked rows instead. Defaults to True.

    Returns:
        dict[str, list[dict]]: SankeyWidget data with keys
            - "nodes": ``{"id", "label", "metadata": {"column"}}`` per distinct value,
              source nodes first, column being the Series name (else "source" or
              "target"). A value in both columns gets one node per side, so no link
              is a self-loop.
            - "links": ``{"source", "target", "value"}`` with node ids and row counts.

    Raises:
        ValueError: If source and target differ in length or labels_with_counts is
            invalid.
    """
    if labels_with_counts not in (True, False, "percent"):
        raise ValueError(f"{labels_with_counts=} must be True, False or 'percent'")
    source, target = align_series(source, target)
    columns = (series_name(source, "source"), series_name(target, "target"))
    # .array pairs values by position and keeps each column's dtype (e.g.
    # categories, which observed=True keeps from forming zero-count links), so
    # index levels keep it too (to_numpy would not); rows with NaN drop out
    pairs = pd.DataFrame(
        {"source": pd.Series(source).array, "target": pd.Series(target).array}
    )
    grouped = pairs.dropna().groupby(["source", "target"], observed=True, sort=False)
    flows = pd.Series(grouped.size()).sort_values(ascending=False, kind="stable")
    n_linked_rows = flows.sum()
    # one node per value per side (a value in both columns gets two), in order of
    # first appearance in the flows
    side_counts = [
        flows.groupby(level=lvl, observed=True, sort=False).sum() for lvl in (0, 1)
    ]
    node_ids: list[dict[Any, int]] = [{}, {}]
    nodes: list[dict[str, Any]] = []
    for col, counts, ids in zip(columns, side_counts, node_ids, strict=True):
        for val, count in counts.items():
            suffix = ""
            if labels_with_counts == "percent":
                suffix = f": {count / n_linked_rows:.1%}"
            elif labels_with_counts:
                suffix = f": {count:d}"
            ids[val] = len(nodes)
            nodes.append(
                {
                    "id": len(nodes),
                    "label": f"{val}{suffix}",
                    "metadata": {"column": col},
                }
            )

    links = [
        {"source": node_ids[0][src_val], "target": node_ids[1][tgt_val], "value": count}
        for (src_val, tgt_val), count in zip(flows.index, flows, strict=True)
    ]
    return {"nodes": nodes, "links": links}
