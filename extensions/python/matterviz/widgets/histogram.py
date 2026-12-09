"""Histogram visualization widget for Jupyter notebooks."""

from __future__ import annotations

from typing import Any

import numpy as np
import traitlets as tl

from matterviz.widgets._normalize import normalize_plot_json
from matterviz.widgets._schema_traits import HistogramTraits
from matterviz.widgets._traits import (
    JsonInt,
    JsonList,
    JsonUnion,
    checked_position,
    clamped_position,
    df_series,
    validator,
)
from matterviz.widgets.base import MatterVizWidget, SeriesPlotMixin
from matterviz.widgets.periodic_table import float_array


# TS's MAX_BINS (src/lib/plot/histogram/histogram.ts): the most bins the browser draws
MAX_BINS = 1_000_000


def is_log_axis(axis: dict[str, Any] | None) -> bool:
    """Whether an axis config is log scaled, its ``scale_type`` a name or a
    ``{"type": name}`` dict, as TS's ``get_scale_type_name`` reads it.
    """
    scale_type = (axis or {}).get("scale_type")
    if isinstance(scale_type, dict):
        scale_type = scale_type.get("type")
    return scale_type == "log"


def check_log_edges(edges: Any, x_axis: dict[str, Any] | None) -> None:
    """Reject bin edges reaching 0 or below on a log x axis, which can't show them.

    Raises:
        ValueError: If x_axis is log scaled and the first of edges is <= 0.
    """
    if edges is not None and is_log_axis(x_axis) and edges[0] <= 0:
        raise ValueError(
            f"a log x axis needs positive bin edges, got {float(edges[0])}"
        )


class HistogramWidget(SeriesPlotMixin, HistogramTraits, MatterVizWidget):
    """MatterViz widget wrapper for histogram visualizations. Each series holds the
    raw samples to bin in ``values``; binning happens in the frontend. Or every series
    is pre-binned: ``counts`` between shared ascending ``edges``, which the frontend's
    bin count coarsens by merging whole bins.

    Assign a new ``series`` to update the data. Samples are normalized to numeric
    lists; invalid updates raise ``traitlets.TraitError`` and preserve prior data.
    """

    # a bin count, ascending bin edges, or None for NumPy's "auto" count
    bins = JsonUnion(
        [
            JsonInt(min=1, max=MAX_BINS),
            JsonList(tl.Float(), minlen=2, maxlen=MAX_BINS + 1),
        ],
        default_value=None,
        allow_none=True,
    ).tag(sync=True)
    # Two-way synced index of the active series in single-mode controls, in range of
    # the series (replacing them with fewer clamps it to the last one)
    selected_series_idx = JsonInt(default_value=0, min=0).tag(sync=True)

    _series_keys = ("values",)  # raw samples (optional "weights" ride along)

    @validator("series")
    def _validate_series(self, proposal: tl.Bunch) -> list[dict[str, Any]] | None:
        """Sampled series as SeriesPlotMixin normalizes them, or pre-binned ones
        checked here (as JSON: a few thousand bins need no binary transport), since
        the browser would only show a blank widget.
        """
        entries = proposal["value"]
        if not any(
            isinstance(entry, dict) and "edges" in entry for entry in entries or ()
        ):
            return super()._validate_series(proposal)
        normalized = normalize_plot_json(list(entries), "Histogram.series")
        if isinstance(self.bins, list):
            raise TypeError("pre-binned series take a bin count, not bin edges")
        if not all(
            isinstance(entry, dict)
            and {"edges", "counts"} <= entry.keys()
            and not entry.keys() & {"values", "weights"}
            for entry in normalized
        ):
            raise ValueError(
                "Histogram can't mix pre-binned (edges + counts) and sampled series"
            )
        edges = float_array(normalized[0]["edges"], "Histogram.series[0].edges")
        if not 2 <= len(edges) <= MAX_BINS + 1 or not (np.diff(edges) > 0).all():
            raise ValueError(
                f"pre-binned edges must be 2 to {MAX_BINS + 1} strictly ascending "
                "numbers"
            )
        check_log_edges(edges, self.x_axis)
        for idx, entry in enumerate(normalized):
            name = f"Histogram.series[{idx}]"
            if entry.get("x_axis") == "x2":
                raise ValueError(f"{name} is pre-binned, so bins on x")
            if entry["edges"] != normalized[0]["edges"]:
                raise ValueError(f"{name} edges differ from series[0]'s")
            counts = float_array(entry["counts"], f"{name}.counts")
            if len(counts) != len(edges) - 1:
                raise ValueError(
                    f"{name} needs one count per bin: {len(edges) - 1}, "
                    f"got {len(counts)}"
                )
            if not (counts >= 0).all():  # NaN (from None) fails too
                raise ValueError(f"{name}.counts must be numbers >= 0, got {counts}")
        return normalized

    @validator("selected_series_idx")
    def _check_series_idx(self, proposal: dict[str, Any]) -> int:
        """Reject indices beyond the series (clamping frontend ones)."""
        n_series = len(self.series or [])
        return checked_position(
            self, "selected_series_idx", proposal["value"], n_series, "series"
        )

    @validator("bins")
    def _check_bins(self, proposal: tl.Bunch) -> Any:
        """Reject bin edges for pre-binned series, whose bins they would split, and
        edges <= 0 on a log x axis.
        """
        value = proposal["value"]
        if isinstance(value, list):
            if any("edges" in entry for entry in self.series or ()):
                raise TypeError("pre-binned series take a bin count, not bin edges")
            check_log_edges(value, self.x_axis)
        return value

    @validator("x_axis")
    def _check_x_axis(self, proposal: tl.Bunch) -> Any:
        """Reject a log x axis under bin edges (explicit or pre-binned) <= 0."""
        edges = next(
            (srs["edges"] for srs in self.series or () if "edges" in srs), None
        )
        check_log_edges(
            self.bins if isinstance(self.bins, list) else edges, proposal["value"]
        )
        return proposal["value"]

    @tl.observe("series")
    def _clamp_series_idx(self, change: dict[str, Any]) -> None:
        """Move the active series to the last of fewer new series."""
        self.selected_series_idx = clamped_position(
            self.selected_series_idx, len(change["new"] or [])
        )

    def __init__(
        self,
        series: Any = None,
        *,
        x: str | None = None,
        color: str | None = None,
        **kwargs: Any,
    ) -> None:
        """Initialize a histogram widget.

        Args:
            series: Series dicts ``{"values": [...], "label", "color", ...}`` with
                the raw samples in ``values``, pre-binned ``{"edges", "counts", ...}``
                dicts sharing their edges, or a DataFrame whose columns ``x`` and
                ``color`` name.
            x: DataFrame column of the values to bin.
            color: DataFrame column to split into one series per value.
            **kwargs: Widget traits, e.g. ``bins``, ``mode`` (``single`` or
                ``overlay``), ``selected_series_idx``, axis/range configs (``x_axis``
                dicts, ``[min, max]`` ``x_range`` lists), ``bar``.
        """
        series = df_series(series, color, kwargs, values=x)
        super().__init__(series=series, **kwargs)
