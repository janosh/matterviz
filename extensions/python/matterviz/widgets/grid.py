"""Grid layout of several titled widgets."""

from __future__ import annotations

import html
import numbers
import os
import re
from typing import TYPE_CHECKING, Any

import ipywidgets as ipw


if TYPE_CHECKING:
    from collections.abc import Mapping

    from matterviz.widgets.base import MatterVizWidget


# A cell's title, centered above its widget in every form of the grid: live, static
# and exported
TITLE_HTML = "<b style='display:block;text-align:center'>{}</b>"


class WidgetGrid(ipw.GridBox):
    """GridBox of titled widget cells that, with the ``MATTERVIZ_STATIC`` env var set,
    displays as an HTML grid of the cells' PNGs (like single widgets do) instead of
    live widgets.
    """

    def _display_(self) -> Any:
        """Live grid in marimo, which displays anywidgets but no ipywidgets boxes."""
        import marimo as mo

        cells = ""
        for title, widget in (cell.children for cell in self.children):
            cells += f"<div>{title.value}{mo.as_html(widget).text}</div>"
        return mo.Html(self._html(cells))

    def _html(self, cells: str) -> str:
        """Cells' HTML in a grid with this one's columns."""
        cols = self.layout.grid_template_columns
        style = f"display:grid;gap:8px;grid-template-columns:{cols}"
        return f"<div style='{style}'>{cells}</div>"

    def _export_cells(self) -> list[tuple[str, MatterVizWidget]]:
        """Only MatterViz widgets have standalone renderers."""
        from matterviz.widgets.base import MatterVizWidget

        cells = []
        for cell in self.children:
            title, widget = cell.children
            if not isinstance(widget, MatterVizWidget):
                invalid = {title.value: type(widget).__name__}
                raise TypeError(
                    f"Grid export requires MatterViz widgets, got {invalid}"
                )
            cells.append((title.value, widget))
        if not cells:
            raise ValueError("Cannot export an empty widget grid")
        return cells

    def to_html(
        self,
        filename: str | None = None,
        *,
        inline: bool = False,
        esm_url: str | None = None,
    ) -> str:
        """Export interactive panels with one shared bundle, as in widget.to_html()."""
        from matterviz.widgets._headless import build_interactive_html

        cells = self._export_cells()
        first = cells[0][1]
        if esm_url is None and any(widget._esm != first._esm for _, widget in cells):
            raise ValueError(
                "Grid widgets use different bundles. Pass one esm_url, since an "
                "inline export embeds only one"
            )
        return build_interactive_html(
            ((title, widget._frontend_state()) for title, widget in cells),
            filename=filename,
            loader=first._html_loader(inline=inline, esm_url=esm_url),
            columns=self.layout.grid_template_columns or "1fr",
        )

    def _repr_mimebundle_(self, **kwargs: Any) -> dict[str, Any] | None:
        """Live grid, or a static HTML grid of PNGs under MATTERVIZ_STATIC."""
        if not os.environ.get("MATTERVIZ_STATIC"):
            return super()._repr_mimebundle_(**kwargs)
        from matterviz.widgets.base import static_png_bundle

        figures = ""
        for title, widget in self._export_cells():
            # cells share the notebook width, so small renders keep the output light
            png = static_png_bundle(widget, width=360, dpi=96)["image/png"]
            figures += (
                f"<figure style='margin:0'><figcaption>{title}</figcaption>"
                f"<img src='data:image/png;base64,{png}' style='width:100%'></figure>"
            )
        return {"text/html": self._html(figures), "text/plain": "<WidgetGrid>"}


def widget_grid(widgets: Mapping[Any, ipw.DOMWidget], n_cols: int = 3) -> WidgetGrid:
    """Lay out labeled widgets in a grid with n_cols columns, e.g. several structures:
    ``widget_grid({key: StructureWidget(structure=struct) for key, struct in ...})``.
    Each cell holds a title (plain text, in which ``<sub>`` and ``<sup>`` typeset a
    formula) and the widget, so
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
    # widget-css.ts hides ipywidgets' no-kernel icon by this class: it would take each
    # grid's first cell
    classes = ("matterviz-grid",)
    one_col = "minmax(0, 1fr)"
    cell_layout = {"grid_template_rows": "auto 1fr", "grid_template_columns": one_col}
    cells = []
    for label, widget in widgets.items():
        # escaped but for sub- and superscripts, which formulas need
        markup = re.sub(r"&lt;(/?su[bp])&gt;", r"<\1>", html.escape(str(label)))
        title = ipw.HTML(TITLE_HTML.format(markup), _dom_classes=classes)
        cell = ipw.GridBox([title, widget], layout=cell_layout, _dom_classes=classes)
        cells.append(cell)
    n_cols = min(int(n_cols), len(cells))
    return WidgetGrid(
        cells,
        layout={"grid_template_columns": f"repeat({n_cols}, minmax(0, 1fr))"},
        _dom_classes=classes,
    )
