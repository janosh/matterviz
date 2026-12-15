"""Grid layout of several titled widgets."""

from __future__ import annotations

import html
import numbers
import os
from typing import TYPE_CHECKING, Any

import ipywidgets as ipw


if TYPE_CHECKING:
    from collections.abc import Mapping


class WidgetGrid(ipw.GridBox):
    """GridBox of titled widget cells that, with the ``MATTERVIZ_STATIC`` env var set,
    displays as an HTML grid of the cells' PNGs (like single widgets do) instead of
    live widgets.
    """

    def _display_(self) -> Any:
        """The same grid in marimo, which displays anywidgets but no other ipywidgets,
        such as the boxes a grid is made of.
        """
        import marimo as mo

        if os.environ.get("MATTERVIZ_STATIC"):
            return mo.Html(self._static_html())
        cells = ""
        for title, widget in (cell.children for cell in self.children):
            cells += f"<div>{title.value}{mo.as_html(widget).text}</div>"
        cols = self.layout.grid_template_columns
        style = f"display:grid;gap:8px;grid-template-columns:{cols}"
        return mo.Html(f"<div style='{style}'>{cells}</div>")

    def _repr_mimebundle_(self, **kwargs: Any) -> dict[str, Any] | None:
        """Live grid, or a static HTML grid of PNGs under ``MATTERVIZ_STATIC``."""
        if not os.environ.get("MATTERVIZ_STATIC"):
            return super()._repr_mimebundle_(**kwargs)
        return {"text/html": self._static_html(), "text/plain": "<WidgetGrid>"}

    def _static_html(self) -> str:
        """The grid as HTML with a PNG per cell.

        Raises:
            TypeError: If a cell holds no MatterViz widget, which has no PNG.
        """
        from matterviz.widgets.base import MatterVizWidget, static_png_bundle

        if non_matterviz := {
            title.value: type(widget).__name__
            for title, widget in (cell.children for cell in self.children)
            if not isinstance(widget, MatterVizWidget)
        }:
            raise TypeError(
                "MATTERVIZ_STATIC renders only MatterViz widgets as PNGs, got "
                f"{non_matterviz} (cell title: widget type)"
            )
        figures = ""
        for title, widget in (cell.children for cell in self.children):
            # cells share the notebook width, so small renders keep the output light
            png = static_png_bundle(widget, width=360, dpi=96)["image/png"]
            figures += (
                f"<figure style='margin:0'><figcaption>{title.value}</figcaption>"
                f"<img src='data:image/png;base64,{png}' style='width:100%'></figure>"
            )
        cols = self.layout.grid_template_columns
        style = f"display:grid;gap:8px;grid-template-columns:{cols}"
        return f"<div style='{style}'>{figures}</div>"


def widget_grid(widgets: Mapping[Any, ipw.DOMWidget], n_cols: int = 3) -> WidgetGrid:
    """Lay out labeled widgets in a grid with n_cols columns, e.g. several structures:
    ``widget_grid({key: StructureWidget(structure=struct) for key, struct in ...})``.
    Each cell holds an HTML title and the widget, so
    ``grid.children[idx].children[1]`` is the idx-th widget. Cells of a row are equally
    tall and their figures fill them, unless a widget's own ``css`` sets a height.

    Args:
        widgets: Cell titles mapped to their widgets.
        n_cols: Number of grid columns, capped at the number of widgets.

    Raises:
        TypeError: If n_cols is not an int (bools and floats like 2.5 aren't).
        ValueError: If n_cols is not positive or widgets is empty.
    """
    # n_cols goes into CSS repeat(), which needs a positive integer
    if isinstance(n_cols, bool) or not isinstance(n_cols, numbers.Integral):
        raise TypeError(f"{n_cols=} must be an int")
    if n_cols < 1:
        raise ValueError(f"{n_cols=} must be positive")
    if not widgets:  # repeat(0, ...) is invalid CSS
        raise ValueError("widget_grid needs at least one widget")
    # the class widget-css.ts hides ipywidgets' no-kernel icon by, which would take the
    # first cell of each grid
    classes = ("matterviz-grid",)
    cell_layout = {
        "grid_template_rows": "auto 1fr",
        "grid_template_columns": "minmax(0, 1fr)",
    }
    cells = []
    for label, widget in widgets.items():
        title = ipw.HTML(f"<b>{html.escape(str(label))}</b>", _dom_classes=classes)
        cell = ipw.GridBox([title, widget], layout=cell_layout, _dom_classes=classes)
        cells.append(cell)
    n_cols = min(int(n_cols), len(cells))
    return WidgetGrid(
        cells,
        layout={"grid_template_columns": f"repeat({n_cols}, minmax(0, 1fr))"},
        _dom_classes=classes,
    )
