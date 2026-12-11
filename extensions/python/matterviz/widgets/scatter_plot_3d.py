"""3D scatter plot widget for Jupyter notebooks."""

from __future__ import annotations

from matterviz.widgets import _schema_traits as schema
from matterviz.widgets.base import SeriesPlotMixin


class ScatterPlot3DWidget(SeriesPlotMixin, schema.ScatterPlot3dWidget):
    """MatterViz widget for 3D scatter/surface plots with camera controls.

    ``series`` entries hold ``x``, ``y``, ``z`` arrays and optional ``label``,
    ``color``, ``size`` fields.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.scatter_plot_3d(
        ...     series=[{"x": [1, 2], "y": [3, 4], "z": [5, 6], "label": "pts"}],
        ... )
    """

    _series_keys = ("x", "y", "z")
