"""Density-binned scatter plot widget for large point clouds."""

from __future__ import annotations

import traitlets as tl

from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._traits import optional_trait
from matterviz.widgets.base import SeriesPlotMixin


class BinnedScatterPlotWidget(SeriesPlotMixin, schema.BinnedScatterPlotWidget):
    """MatterViz ``BinnedScatterPlot``: bins points into a screen-space density map
    and switches to individual points when zoomed in far enough.

    ``series`` entries hold required ``x`` and ``y`` arrays and optional
    ``label``, ``color``, ``point_ids``, ``metadata``, ``size_values``. Options
    include ``density`` (``{"bin_px": 4}``), ``marginals`` (True, "histogram",
    "kde", "cdf", "rug" or a per-side ``{top, right, ...}`` map of those or
    MarginalConfig dicts), ``overlays`` and ``annotation``.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.binned_scatter_plot(
        ...     series=[{"x": [1, 2, 3], "y": [1, 2, 4]}],
        ...     marginals={"top": "histogram", "right": "histogram"},
        ... )
    """

    selected_point_id = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Int()])
