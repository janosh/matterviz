"""Scatter plot visualization widget for Jupyter notebooks."""

from __future__ import annotations

from typing import Any

from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._normalize import normalize_plot_json
from matterviz.widgets._traits import df_series, validator
from matterviz.widgets.base import SeriesPlotMixin


class ScatterPlotWidget(SeriesPlotMixin, schema.ScatterPlotWidget):
    """MatterViz widget wrapper for 2D scatter/line plots.

    The payload follows matterviz `ScatterPlot` props with a Python-friendly API.
    """

    _raw_json_traits = frozenset({"heatmap"})  # NaN to None

    @validator("heatmap")
    def _validate_heatmap(self, proposal: dict[str, Any]) -> dict[str, Any] | None:
        """Heatmap as JSON, its NaN, ±inf and NA values as None (empty cells)."""
        if (heatmap := proposal["value"]) and "values" in heatmap:
            label = "ScatterPlot.heatmap.values"
            values = normalize_plot_json(heatmap["values"], label, gaps=True)
            heatmap = heatmap | {"values": values}
        return normalize_plot_json(heatmap, "ScatterPlot.heatmap")

    @validator("error_bands", "fill_regions")
    def _validate_series_refs(self, proposal: dict[str, Any]) -> list[dict[str, Any]]:
        """Error bands and fill regions whose series exist, others draw nothing."""
        series = self.series or []
        ids = [srs["id"] for srs in series if "id" in srs]
        for idx, item in enumerate(proposal["value"] or []):
            for side in ("series", "upper", "lower"):
                ref = item.get(side)
                is_ref = isinstance(ref, dict) and ref.get("type", side) == "series"
                if not is_ref or ref.get("series_idx") in range(len(series)):
                    continue
                if ref.get("series_idx") is not None or ref.get("series_id") not in ids:
                    where = f"{proposal['trait'].name}[{idx}].{side}"
                    raise ValueError(f"{where} names no series: {ref}")
        return proposal["value"]

    def __init__(
        self,
        series: Any = None,
        *,
        x: str | None = None,
        y: str | None = None,
        color: str | None = None,
        **kwargs: Any,
    ) -> None:
        """Initialize a scatter plot widget.

        Args:
            series: Plot series dicts with finite ``x`` and ``y`` arrays, or a DataFrame
                whose columns ``x``, ``y`` and ``color`` name. Per-point
                ``color_values`` and ``size_values`` have the same length and may
                hold NaN for points without one.
            x: DataFrame column of the x values.
            y: DataFrame column of the y values.
            color: DataFrame column to split into one series per value.
            **kwargs: Widget traits, e.g. axis/range configs (``x_axis``
                dicts, ``[min, max]`` ``x_range`` lists), ``styles``, ``color_scale``,
                ``fill_regions`` (``upper`` and ``lower`` curves or a ``polygon`` of
                points), ``heatmap`` (``{"x", "y", "values"}`` with one row of values
                per y, None or NaN for empty cells, and optional ``contours`` like
                ``[{"level": 0.5}]``), ``error_bands``, ``density_contours``
                (True or a dict of levels, bandwidth, filled, fill_opacity,
                stroke_width), ``point_density`` (True or ``{"bandwidth"}`` to color
                points by KDE),
                ``marker_renderer`` (``"auto"``, ``"svg"`` or ``"canvas"``) or
                ``selected_point``
                (``{"series_idx", "point_idx"}`` to highlight; observe
                ``active_point`` to react to clicks).
        """
        series = df_series(series, color, kwargs, x=x, y=y)
        super().__init__(series=series, **kwargs)
