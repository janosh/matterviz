"""Heatmap matrix widget for Jupyter notebooks."""

from __future__ import annotations

from functools import partial
from typing import TYPE_CHECKING, Any

import pandas as pd
import traitlets as tl

from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._normalize import normalize_plot_json
from matterviz.widgets._traits import JsonUnion, normalized_trait, validator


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


class HeatmapMatrixWidget(schema.HeatmapMatrixWidget):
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
    values = normalized_trait(
        partial(normalize_plot_json, label="HeatmapMatrix.values", gaps=True),
        tl.Union([tl.Dict(), tl.List()]),
    )
    # Values shown on purpose (the component hides them): notebook matrices are
    # mostly small (confusion, correlation), where values are the point
    show_values = JsonUnion([tl.Bool(), tl.Unicode()], default_value=True).tag(
        sync=True
    )

    @validator("values")
    def _validate_values(self, proposal: dict[str, Any]) -> Any:
        """Values by key are of existing rows and columns, others draw nothing."""
        if isinstance(values := proposal["value"], dict):
            x_keys, y_keys = (
                {str(item["key"]) for item in items}
                for items in (self.x_items, self.y_items)
            )
            x_given = {key for row in values.values() for key in row or ()}
            for axis, unknown in (("y", {*values} - y_keys), ("x", x_given - x_keys)):
                if unknown:
                    raise ValueError(f"values of no {axis}_items: {sorted(unknown)}")
        return values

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
            values = x_items.to_numpy(dtype=object).tolist()
            x_items, y_items = list(map(str, x_items)), list(map(str, x_items.index))
        super().__init__(
            x_items=[] if x_items is None else x_items,
            y_items=[] if y_items is None else y_items,
            values=values,
            **kwargs,
        )
