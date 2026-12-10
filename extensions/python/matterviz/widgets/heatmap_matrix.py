"""Heatmap matrix widget for Jupyter notebooks."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import pandas as pd
import traitlets as tl

from matterviz.widgets._normalize import normalize_plot_json
from matterviz.widgets._schema_traits import HeatmapMatrixTraits
from matterviz.widgets._traits import (
    JsonUnion,
    color_bar_trait,
    color_scale_trait,
    normalized_trait,
)
from matterviz.widgets.base import MatterVizWidget


if TYPE_CHECKING:
    from collections.abc import Sequence


def _normalize_axis_items(
    items: str | Sequence[str | dict[str, Any]],
) -> list[dict[str, Any]]:
    """Axis items as the ``{key, label}`` dicts the JS component reads: non-dict
    items (a single string is one item) as ``{"key": s, "label": s}``, dicts
    JSON-normalized with a missing key or label filled from the other.
    """
    result: list[dict[str, Any]] = []
    for item in [items] if isinstance(items, str) else items:
        if not isinstance(item, dict):
            result.append({"key": str(item), "label": str(item)})
            continue
        normalized = normalize_plot_json(item, "HeatmapMatrix.axis_item")
        key, label = normalized.get("key"), normalized.get("label")
        if key is None and label is None:
            raise ValueError("HeatmapMatrix axis-item dicts need a 'key' or 'label'")
        key = str(label) if key is None else key
        result.append(
            normalized | {"key": key, "label": str(key) if label is None else label}
        )
    # MatterViz keys its rows and columns by them: duplicates fail to render
    keys = [str(item["key"]) for item in result]
    if dupes := sorted({key for key in keys if keys.count(key) > 1}):
        raise ValueError(
            f"HeatmapMatrix axis keys must be unique, got duplicates {dupes}"
        )
    return result


class HeatmapMatrixWidget(HeatmapMatrixTraits, MatterVizWidget):
    """MatterViz widget for 2D heatmap/matrix visualizations.

    Supports element-vs-element matrices, confusion matrices, and general
    labeled grids with color scaling.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.heatmap_matrix(
        ...     x_items=["Fe", "O", "Li"],
        ...     y_items=["Fe", "O", "Li"],
        ...     values=[[1, 0.5, 0.2], [0.5, 1, 0.3], [0.2, 0.3, 1]],
        ... )
    """

    x_items = normalized_trait(_normalize_axis_items, tl.List())
    y_items = normalized_trait(_normalize_axis_items, tl.List())
    color_scale = color_scale_trait()
    color_bar = color_bar_trait()
    # Values shown on purpose (the component hides them): notebook matrices are
    # mostly small (confusion, correlation), where values are the point
    show_values = JsonUnion([tl.Bool(), tl.Unicode()], default_value=True).tag(
        sync=True
    )

    def __init__(
        self,
        x_items: str | Sequence[str | dict[str, Any]] | pd.DataFrame | None = None,
        y_items: str | Sequence[str | dict[str, Any]] | None = None,
        values: list[list[float]] | dict[str, dict[str, float]] | None = None,
        **kwargs: Any,
    ) -> None:
        """Initialize a heatmap matrix widget.

        Args:
            x_items: Column labels (strings, which become ``{"key": s, "label": s}``,
                or ``{key, label}`` dicts), or a DataFrame whose columns, index and
                cells become x_items, y_items and values.
            y_items: Row labels, like x_items.
            values: 2D list of values or nested dict keyed by item keys.
            **kwargs: Additional widget properties.
        """
        if isinstance(x_items, pd.DataFrame):
            if y_items is not None or values is not None:
                raise ValueError("pass y_items and values in the DataFrame, not both")
            # missing cells as None (NaN is rejected as a non-finite value)
            values = x_items.to_numpy(dtype=object, na_value=None).tolist()
            x_items, y_items = list(map(str, x_items)), list(map(str, x_items.index))
        super().__init__(
            x_items=[] if x_items is None else x_items,
            y_items=[] if y_items is None else y_items,
            values=values,
            **kwargs,
        )
