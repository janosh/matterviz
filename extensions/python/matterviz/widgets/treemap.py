"""Zoomable treemap visualization widget for Jupyter notebooks."""

from __future__ import annotations

from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._traits import HierarchyPlotTraits


class TreemapWidget(HierarchyPlotTraits, schema.TreemapWidget):
    """MatterViz widget for zoomable treemap charts of hierarchical data.

    Data is a nested node dict (or list of root nodes) like
    ``{"label": ..., "value": ..., "children": [...]}`` with
    optional ``id``, ``color``, ``pattern``, and ``metadata`` keys. Clicking a
    cell zooms into it (breadcrumb pathbar zooms back out); ``zoom_root_id``
    syncs both ways: zooming in the UI notifies Python and setting it from
    Python re-roots the view (None = data root).

    Examples:
        >>> import matterviz as mv
        >>> nodes = {"label": "systems", "children": [{"label": "Li-Fe-O", "value": 4}]}
        >>> widget = mv.treemap(data=nodes)
    """
