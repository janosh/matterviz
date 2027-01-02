"""Grid layout of several titled widgets."""

from __future__ import annotations

import html
import itertools
import math
import numbers
import os
import re
import string
import uuid
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal

import ipywidgets as ipw


if TYPE_CHECKING:
    from collections.abc import Iterator, Sequence

    from matterviz.widgets._schema_traits import SharedLegendWidget
    from matterviz.widgets.base import MatterVizWidget


# A cell's title, centered above its widget in every form of the grid: live, static
# and exported
TITLE_HTML = "<b style='display:block;text-align:center'>{}</b>"
# With a panel letter at the cell's left edge, leaving the title centered
LETTERED_HTML = (
    "<div style='display:grid;grid-template-columns:1fr auto 1fr;gap:4px'>"
    "<b>{}</b>{}</div>"
)


class WidgetGrid(ipw.GridBox):
    """GridBox of titled widget cells that, with the ``MATTERVIZ_STATIC`` env var set,
    displays as a PNG (like single widgets do) instead of live widgets.
    """

    n_cols = 1
    # The legend all panels share, in a row below them
    legend: SharedLegendWidget | None = None

    def _cells(self) -> Iterator[tuple[ipw.HTML, Any]]:
        """Title and content of each cell."""
        for cell in self.children:
            if cell is not self.legend:
                yield cell.children

    def _panels(self, *, keep_legends: bool = False) -> Iterator[tuple[ipw.HTML, Any]]:
        """Title and widget of each panel, nested grids' included, in reading order.
        With ``keep_legends``, those of nested grids with a legend of their own are not.
        """
        for title, content in self._cells():
            if not isinstance(content, WidgetGrid):
                yield title, content
            elif not (keep_legends and content.legend):
                yield from content._panels(keep_legends=keep_legends)

    def _display_(self) -> Any:
        """Live grid in marimo, which displays anywidgets but no ipywidgets boxes."""
        import marimo as mo

        cells = ""
        for title, widget in self._cells():
            cells += f"<div>{title.value}{mo.as_html(widget).text}</div>"
        if self.legend:
            legend = mo.as_html(self.legend).text
            cells += f"<div style='grid-column:1/-1'>{legend}</div>"
        return mo.Html(self._html(cells))

    def _html(self, cells: str) -> str:
        """Cells' HTML in a grid with this one's columns."""
        cols = self.layout.grid_template_columns
        style = f"display:grid;gap:8px;grid-template-columns:{cols}"
        return f"<div style='{style}'>{cells}</div>"

    def _markup(self) -> tuple[str, list[MatterVizWidget]]:
        """HTML of the grid and those nested in it, whose ``.panel`` elements take the
        returned widgets in order. Only MatterViz widgets have standalone renderers.
        """
        from matterviz.widgets.base import MatterVizWidget

        figures = ""
        widgets: list[MatterVizWidget] = []
        fixed = []  # cells whose widget sets its own height
        for title, content in self._cells():
            height = None
            if isinstance(content, WidgetGrid):
                panel, nested = content._markup()
                widgets += nested
            elif isinstance(content, MatterVizWidget):
                height = re.search(r"(?:^|;)\s*(height\s*:[^;]+)", content.css or "")
                style = f"min-height:0;{html.escape(height[1])}" if height else ""
                panel = f"<div class='panel' style='{style}'></div>"
                widgets.append(content)
            else:
                invalid = {title.value: type(content).__name__}
                raise TypeError(
                    f"Grid export requires MatterViz widgets, got {invalid}"
                )
            caption = f"<figcaption>{title.value}</figcaption>"
            if isinstance(content, WidgetGrid) and title.value == TITLE_HTML.format(""):
                caption = ""  # its panels' titles line up with the ones beside it
            figures += f"<figure>{caption}{panel}</figure>"
            fixed.append(height is not None)
        if not widgets:
            raise ValueError("Cannot export an empty widget grid")
        # the other rows, nested grids' included, share the height left
        rows = " ".join(
            f"min-content {'auto' if all(row) else 'minmax(0, 1fr)'}"
            for row in itertools.batched(fixed, self.n_cols)
        )
        if self.legend:
            figures += "<div class='panel' style='grid-column:1/-1;min-height:0'></div>"
            widgets.append(self.legend)
            rows += " min-content"
        style = f"grid-template:{rows} / {self.layout.grid_template_columns}"
        return f"<div class='grid' style='{style}'>{figures}</div>", widgets

    def _render_job(self, **options: Any) -> dict[str, Any]:
        """Headless render job of the whole grid, as ``MatterVizWidget._render_job``."""
        from matterviz.widgets._headless import render_options

        if options.get("width") is None:
            options["width"] = 400 * self.n_cols
        options = render_options(**options)
        body, widgets = self._markup()
        if len({widget._esm for widget in widgets}) > 1:
            raise ValueError("Grid widgets use different bundles")
        return {
            **options,
            "widgets": [widget._frontend_state() for widget in widgets],
            "body": body,
            "esm_content": widgets[0]._resolve_esm(),
        }

    def to_img(
        self,
        filename: str | None = None,
        fmt: Literal["png", "jpeg", "svg", "pdf"] | None = None,
        **options: Any,
    ) -> bytes:
        """Capture all panels as one image, with ``widget.to_img()``'s options, e.g.
        ``grid.to_img("fig.pdf", width=810, height=420)``. SVG and PDF figures are
        vector but for 3D panels, which they hold as images.

        Without ``width``, a column is 400 px wide. ``height`` is shared out among the
        rows, without it each has its plots' default height. Widgets whose ``css`` sets
        a height keep it either way.
        """
        from matterviz.widgets.base import export_image

        return export_image(self, filename, fmt, **options)

    def to_html(
        self,
        filename: str | None = None,
        *,
        inline: bool = False,
        esm_url: str | None = None,
    ) -> str:
        """Export interactive panels with one shared bundle, as in widget.to_html()."""
        from matterviz.widgets._headless import build_interactive_html
        from matterviz.widgets.base import html_loader

        body, widgets = self._markup()
        if esm_url is None and len({widget._esm for widget in widgets}) > 1:
            raise ValueError(
                "Grid widgets use different bundles. Pass one esm_url, since an "
                "inline export embeds only one"
            )
        return build_interactive_html(
            [widget._frontend_state() for widget in widgets],
            filename=filename,
            loader=html_loader(widgets, inline=inline, esm_url=esm_url),
            body=body,
        )

    def _repr_mimebundle_(self, **kwargs: Any) -> dict[str, Any] | None:
        """Live grid, or a static PNG of it under MATTERVIZ_STATIC."""
        if not os.environ.get("MATTERVIZ_STATIC"):
            return super()._repr_mimebundle_(**kwargs)
        from matterviz.widgets.base import static_png_bundle

        # cells share the notebook width, so small renders keep the output light
        return static_png_bundle(self, width=360 * self.n_cols, dpi=96)


def widget_grid(
    widgets: Mapping[Any, ipw.DOMWidget] | Sequence[ipw.DOMWidget],
    n_cols: int | Sequence[float] = 3,
    *,
    shared_legend: bool = False,
    letters: bool = False,
) -> WidgetGrid:
    """Lay out widgets in a grid, e.g. several structures:
    ``widget_grid({key: StructureWidget(structure=struct) for key, struct in ...})``,
    and save it as one figure with ``grid.to_img("fig.pdf")``.
    Each cell holds a title (plain text, in which ``<sub>`` and ``<sup>`` typeset a
    formula) and the widget, so
    ``grid.children[idx].children[1]`` is the idx-th widget. Cells of a row are equally
    tall and their figures fill them, unless a widget's own ``css`` sets a height.

    A cell can hold another grid. This puts one tall plot beside three stacked ones:
    ``widget_grid([tall, widget_grid([top, middle, bottom], n_cols=1)], n_cols=[5, 4])``

    Args:
        widgets: Cell titles mapped to their widgets, or untitled widgets.
        n_cols: Number of equally wide columns, capped at the number of widgets, or the
            relative width of each column.
        shared_legend: Draw one legend below the grid in place of each plot's own, by
            setting ``shared`` in the plots' ``legend``. Entries alike in label and look
            list once, and clicking one toggles it in every plot. Plots with
            ``show_legend=False``, widgets without a ``legend`` trait and nested grids
            with a shared legend stay out of it.
        letters: Mark the panels, nested grids' included, (a), (b), ... at the top left,
            which relabels the nested grids themselves.

    Raises:
        TypeError: If n_cols is a bool, a float like 2.5 or a string.
        ValueError: If n_cols or a width is not positive, widgets is empty, there are
            more than 26 panels to letter or none has a legend to share.
    """
    if isinstance(n_cols, str | bool | float):
        raise TypeError(f"{n_cols=} must be an int or a sequence of column widths")
    if isinstance(n_cols, int | numbers.Integral):
        if n_cols < 1:
            raise ValueError(f"{n_cols=} must be positive")
        n_cols = min(int(n_cols), len(widgets))
        columns = f"repeat({n_cols}, minmax(0, 1fr))"
    else:
        if not len(n_cols) or not all(0 < width < math.inf for width in n_cols):
            raise ValueError(f"{n_cols=} must be positive column widths")
        # fr tracks summing to under 1 leave space empty
        columns = " ".join(f"minmax(0, {width / min(n_cols)}fr)" for width in n_cols)
        n_cols = len(n_cols)
    if not widgets:  # repeat(0, ...) is invalid CSS
        raise ValueError("widget_grid needs at least one widget")
    # widget-css.ts hides ipywidgets' no-kernel icon by this class: it would take each
    # grid's first cell
    classes = ("matterviz-grid",)
    one_col = "minmax(0, 1fr)"
    cell_layout = {"grid_template_rows": "auto 1fr", "grid_template_columns": one_col}
    cells = []
    titled = (
        widgets.items()
        if isinstance(widgets, Mapping)
        else (("", one) for one in widgets)
    )
    for label, widget in titled:
        # escaped but for sub- and superscripts, which formulas need
        markup = re.sub(r"&lt;(/?su[bp])&gt;", r"<\1>", html.escape(str(label)))
        title = ipw.HTML(TITLE_HTML.format(markup), _dom_classes=classes)
        cell = ipw.GridBox([title, widget], layout=cell_layout, _dom_classes=classes)
        cells.append(cell)
    grid = WidgetGrid(
        cells, layout={"grid_template_columns": columns}, _dom_classes=classes
    )
    grid.n_cols = n_cols
    if letters:
        panels = list(grid._panels())
        if len(panels) > 26:
            raise ValueError(f"Cannot letter {len(panels)} panels")
        for letter, (title, _) in zip(string.ascii_lowercase, panels, strict=False):
            # a nested grid may come lettered
            centered = re.sub(r"^<div.*?</b>|</div>$", "", title.value)
            title.value = LETTERED_HTML.format(f"({letter})", centered)
    if shared_legend:
        from matterviz.widgets._schema_traits import SharedLegendWidget

        name = uuid.uuid4().hex
        sharing = False
        for _, widget in grid._panels(keep_legends=True):
            trait = widget.traits().get("legend")
            if not trait or getattr(widget, "show_legend", None) is False:
                continue
            if widget.legend is None and trait.default() is not None:
                continue  # None hides a legend that is {} by default
            widget.legend = {**(widget.legend or {}), "shared": name}
            sharing = True
        if not sharing:
            raise ValueError("No widget has a legend to share")
        grid.legend = SharedLegendWidget(name, layout={"grid_column": "1 / -1"})
        grid.children = (*grid.children, grid.legend)
    return grid
