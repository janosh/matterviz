"""3D scatter plot widget for Jupyter notebooks."""

from __future__ import annotations

from matterviz.widgets._schema_traits import ScatterPlot3dTraits
from matterviz.widgets._traits import color_scale_trait
from matterviz.widgets.base import MatterVizWidget, SeriesPlotMixin


class ScatterPlot3DWidget(SeriesPlotMixin, ScatterPlot3dTraits, MatterVizWidget):
    """MatterViz widget for 3D scatter/surface plots with camera controls.

    ``series`` entries hold ``x``, ``y``, ``z`` arrays and optional ``label``,
    ``color``, ``size`` fields.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.scatter_plot_3d(
        ...     series=[{"x": [1, 2], "y": [3, 4], "z": [5, 6], "label": "pts"}],
        ... )
    """

    color_scale = color_scale_trait()

    _series_keys = ("x", "y", "z")
    _positional_traits = ("series",)
