"""Bar plot visualization widget for Jupyter notebooks."""

from __future__ import annotations

from typing import Any

from matterviz.widgets._schema_traits import BarPlotTraits
from matterviz.widgets._traits import color_scale_trait, df_series
from matterviz.widgets.base import MatterVizWidget, SeriesPlotMixin


def bar_axis_defaults(
    kwargs: dict[str, Any], *, category: dict[str, Any], value: dict[str, Any]
) -> dict[str, dict[str, Any]]:
    """Category and value axis defaults keyed by the axis each lands on: the category
    axis is x for vertical bars and y for ``orientation="horizontal"`` in ``kwargs``.
    Merge the user's kwargs over them with ``with_defaults``.
    """
    horizontal = str(kwargs.get("orientation")).lower() == "horizontal"
    cat_key, val_key = ("y_axis", "x_axis") if horizontal else ("x_axis", "y_axis")
    return {cat_key: category, val_key: value}


class BarPlotWidget(SeriesPlotMixin, BarPlotTraits, MatterVizWidget):
    """MatterViz widget wrapper for grouped/stacked/overlay bar plots."""

    color_scale = color_scale_trait()

    _binary_series = False

    def __init__(
        self,
        series: Any = None,
        *,
        x: str | None = None,
        y: str | None = None,
        color: str | None = None,
        **kwargs: Any,
    ) -> None:
        """Initialize a bar plot widget.

        Args:
            series: Plot series dicts with ``x`` and ``y`` arrays, or a DataFrame whose
                columns ``x``, ``y`` and ``color`` name.
            x: DataFrame column of the bar positions.
            y: DataFrame column of the bar heights.
            color: DataFrame column to split into one series per value.
            **kwargs: Widget traits, e.g. ``orientation``, ``mode`` (``overlay``,
                ``stacked`` or ``grouped``), axis/range configs (``x_axis``
                dicts, ``[min, max]`` ``x_range`` lists), ``bar``, ``line``,
                ``color_scale``.
        """
        series = df_series(series, color, kwargs, x=x, y=y)
        super().__init__(series=series, **kwargs)
