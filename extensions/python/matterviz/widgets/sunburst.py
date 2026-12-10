"""Zoomable sunburst and icicle charts for Jupyter notebooks."""

from __future__ import annotations

from matterviz.widgets._schema_traits import SunburstTraits
from matterviz.widgets._traits import HierarchyNodeTraits
from matterviz.widgets.base import MatterVizWidget


class SunburstWidget(HierarchyNodeTraits, SunburstTraits, MatterVizWidget):
    """Show a hierarchy as concentric rings or stacked icicle rows.

    Set ``data`` to a node or list of root nodes. Nodes support ``id``,
    ``label``, ``value``, ``children``, ``color``, ``pattern`` and ``metadata``.
    Clicking a branch updates ``zoom_root_id``; assign an ID to zoom from Python.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.sunburst(data=[{"label": "Fe-O", "value": 4}], shape="icicle")
    """
