"""Sankey flow diagram widget for Jupyter notebooks."""

from __future__ import annotations

from typing import Any

from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._traits import validator


class SankeyWidget(schema.SankeyWidget):
    """MatterViz widget for Sankey flow diagrams.

    ``data`` is ``{"nodes": [{"id", "label", "color"}, ...], "links": [{"source",
    "target", "value"}, ...]}`` where link ends are node ids or node indices.

    Examples:
        >>> from matterviz.widgets import SankeyWidget
        >>> widget = SankeyWidget(
        ...     {
        ...         "nodes": [{"label": "a"}, {"label": "b"}],
        ...         "links": [{"source": 0, "target": 1, "value": 3}],
        ...     }
        ... )
    """

    @validator("data")
    def _validate_data(self, proposal: dict[str, Any]) -> dict[str, Any] | None:
        """Require ``nodes`` and ``links`` lists (tuples are lists after JSON
        normalization).
        """
        data = proposal["value"]
        if data is not None and not all(
            isinstance(data.get(key), list) for key in ("nodes", "links")
        ):
            raise ValueError(
                f"Sankey data needs 'nodes' and 'links' lists, got keys={sorted(data)}"
            )
        return data
