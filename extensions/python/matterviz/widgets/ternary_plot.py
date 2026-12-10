"""Ternary (three-component) scatter and line plots for Jupyter notebooks."""

from __future__ import annotations

from matterviz.widgets._schema_traits import TernaryPlotTraits
from matterviz.widgets.base import MatterVizWidget


class TernaryPlotWidget(TernaryPlotTraits, MatterVizWidget):
    """Plot points on a ternary triangle.

    Each ``series`` dict has ``points``, a list of ``[a, b, c]`` amounts normalized
    to fractions, plus optional ``label``, ``color``, ``markers`` and
    ``color_values``. ``labels`` names the three corners.

    Examples:
        >>> import matterviz as mv
        >>> series = [{"points": [[1, 0, 0], [0.2, 0.5, 0.3]], "label": "samples"}]
        >>> widget = mv.ternary_plot(series=series, labels=["Li", "Fe", "O"])
    """
