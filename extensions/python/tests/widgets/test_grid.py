"""Tests for the widget grid layout."""

from __future__ import annotations

import re
import sys
from types import SimpleNamespace

import ipywidgets as ipw
import numpy as np
import pytest

from matterviz.widgets._schema_traits import PhaseDiagramWidget
from matterviz.widgets.bar_plot import BarPlotWidget
from matterviz.widgets.grid import TITLE_HTML, WidgetGrid, widget_grid


@pytest.mark.parametrize(
    ("n_widgets", "n_cols", "expected_cols"),
    [(2, 3, 2), (5, 2, 2), (5, np.int64(4), 4)],  # numpy ints are ints too
)
def test_widget_grid(n_widgets: int, n_cols: int, expected_cols: int) -> None:
    """Cells pair a title, escaped but for sub- and superscripts, with their widget;
    columns cap at the count.
    """
    sub = "H<sub>2</sub>O<sup>+</sup>"
    widgets = {f"<s>{idx}{sub}": ipw.Label(str(idx)) for idx in range(n_widgets)}
    grid = widget_grid(widgets, n_cols)
    expected_template = f"repeat({expected_cols}, minmax(0, 1fr))"
    assert grid.layout.grid_template_columns == expected_template

    titles = [cell.children[0].value for cell in grid.children]
    escaped = [f"&lt;s&gt;{idx}{sub}" for idx in range(n_widgets)]
    assert titles == list(map(TITLE_HTML.format, escaped))
    assert [cell.children[1] for cell in grid.children] == list(widgets.values())

    # by this class the bundle hides the no-kernel icon, which took up a grid cell
    own_widgets = [grid, *grid.children, *(cell.children[0] for cell in grid.children)]
    assert {widget._dom_classes for widget in own_widgets} == {("matterviz-grid",)}

    with pytest.raises(ValueError, match="n_cols=0 must be positive"):
        widget_grid(widgets, 0)
    with pytest.raises(ValueError, match="n_cols=-1 must be positive"):
        widget_grid(widgets, -1)
    # non-int n_cols made invalid CSS like repeat(2.5, ...)
    for bad_n_cols in (2.5, True, "2"):
        with pytest.raises(TypeError, match=f"n_cols={bad_n_cols!r} must be an int"):
            widget_grid(widgets, bad_n_cols)  # ty: ignore[invalid-argument-type]
    for bad_widths in ([], [1, 0], [1, float("nan")]):
        with pytest.raises(ValueError, match="must be positive column widths"):
            widget_grid(widgets, bad_widths)
    with pytest.raises(ValueError, match="needs at least one widget"):
        widget_grid({})


def test_widget_grid_static_repr(monkeypatch: pytest.MonkeyPatch) -> None:
    """Static grids show their cells' PNGs; non-MatterViz cells raise TypeError."""
    grid = widget_grid({label: BarPlotWidget(css=label) for label in "ab"}, n_cols=2)
    live_bundle = grid._repr_mimebundle_()
    assert live_bundle is not None
    assert "application/vnd.jupyter.widget-view+json" in live_bundle
    monkeypatch.setenv("MATTERVIZ_STATIC", "1")
    monkeypatch.setattr(
        "matterviz.widgets.base.static_png_bundle",
        lambda widget, **img_kwargs: {"image/png": (widget, img_kwargs)},
    )
    bundle = grid._repr_mimebundle_()
    assert bundle == {"image/png": (grid, {"width": 720, "dpi": 96})}
    # used to crash with AttributeError: 'Label' object has no attribute 'to_img'
    mixed_grid = widget_grid({"plot": BarPlotWidget(), "note": ipw.Label("hi")})
    for export in (mixed_grid.to_html, mixed_grid.to_img):
        with pytest.raises(
            TypeError, match=r"got \{\"<b style=.*>note</b>\": 'Label'\}"
        ):
            export()


def test_grid_export_markup() -> None:
    """Nested grids become nested markup whose panels take the widgets in order. Columns
    keep their relative widths; a row is as tall as its panel where css sets a height.
    """
    plots = [
        BarPlotWidget(css=css)
        for css in ("", "height: 9em; color: red", "max-height: 1px", "")
    ]
    stack = widget_grid(plots[1:], n_cols=1)
    grid = widget_grid({"a<b": plots[0], "": stack}, n_cols=[450, 300])
    body, widgets = grid._markup()
    assert [id(one) for one in widgets] == list(map(id, plots))
    cols = "minmax(0, 1.5fr) minmax(0, 1.0fr)"
    assert f"style='grid-template:min-content minmax(0, 1fr) / {cols}'" in body
    assert body.count("class='panel' style=''") == 3
    assert "class='panel' style='min-height:0;height: 9em'" in body
    rows = ["auto", "minmax(0, 1fr)", "minmax(0, 1fr)"]
    stacked = " ".join(f"min-content {row}" for row in rows)
    assert f"style='grid-template:{stacked} / repeat(1, minmax(0, 1fr))'" in body
    assert f"<figcaption>{TITLE_HTML.format('a&lt;b')}</figcaption>" in body
    with pytest.raises(ValueError, match="empty widget grid"):
        WidgetGrid().to_html()
    with pytest.raises(ValueError, match="width must be positive, got 0"):
        grid.to_img(width=0)


def test_grid_letters() -> None:
    """Letters follow reading order into nested grids and leave titles centered."""
    stack = widget_grid([BarPlotWidget(), BarPlotWidget()], n_cols=1, letters=True)
    plots = {"<i>": BarPlotWidget(), "": stack, "last": BarPlotWidget()}
    for _ in range(2):  # running a notebook cell again letters a nested grid again
        grid = widget_grid(plots, letters=True)
        body = grid._markup()[0]
        marks = re.findall(r"<figcaption><div style='[^']*'><b>([^<]*)</b>", body)
        assert marks == ["(a)", "(b)", "(c)", "(d)"]
        assert body.count("</b>") == 4 + 4  # the letters and the panels' titles
        assert TITLE_HTML.format("&lt;i&gt;") in grid.children[0].children[0].value
        assert grid.children[1].children[0].value == TITLE_HTML.format("")
    with pytest.raises(ValueError, match="Cannot letter 27 panels"):
        widget_grid([ipw.Label() for _ in range(27)], letters=True)


def test_grid_shared_legend() -> None:
    """Every panel with a legend joins the one below the grid, keeping its other
    options, unless it hides its own.
    """
    nested = BarPlotWidget(legend={"wrap": True})
    hides = BarPlotWidget(show_legend=False)
    first = BarPlotWidget()
    plots = [first, widget_grid([nested], 1), hides, ipw.Label()]
    grid = widget_grid(plots, n_cols=2, shared_legend=True)
    assert grid.legend is not None
    name = grid.legend.name
    assert first.legend == {"shared": name}
    assert nested.legend == {"wrap": True, "shared": name}
    assert hides.legend is None
    assert len(grid.children) == 5
    assert grid.children[-1] is grid.legend
    assert grid.legend.layout.grid_column == "1 / -1"

    grid = widget_grid([first], shared_legend=True)  # again, as when a cell reruns
    body, widgets = grid._markup()
    assert grid.legend is not None
    assert widgets[-1] is grid.legend
    assert "grid-template:min-content minmax(0, 1fr) min-content / repeat(1" in body
    # a nested grid keeps the legend it has
    outer = widget_grid([grid, BarPlotWidget()], shared_legend=True)
    assert outer.legend is not None
    assert outer.legend.name != grid.legend.name
    assert first.legend == {"shared": grid.legend.name}
    for no_legend in (hides, PhaseDiagramWidget(legend=None), ipw.Label()):
        with pytest.raises(ValueError, match="No widget has a legend to share"):
            widget_grid([no_legend], shared_legend=True)


def test_widget_grid_in_marimo(monkeypatch: pytest.MonkeyPatch) -> None:
    """Marimo shows no ipywidgets boxes, so a grid embeds its widgets in HTML there."""
    # a stand-in: the real one hooks into every widget made after its first display
    marimo = SimpleNamespace(
        Html=lambda text: SimpleNamespace(text=text),
        as_html=lambda widget: SimpleNamespace(text=f"<live-{widget.css}>"),
    )
    monkeypatch.setitem(sys.modules, "marimo", marimo)
    grid = widget_grid({label: BarPlotWidget(css=label) for label in "ab"}, n_cols=2)
    live_html = grid._display_().text
    title_a, title_b = (TITLE_HTML.format(label) for label in "ab")
    assert "grid-template-columns:repeat(2, minmax(0, 1fr))" in live_html
    assert f"<div>{title_a}<live-a></div><div>{title_b}<live-b></div>" in live_html


def test_grid_html_bundle() -> None:
    """A grid imports one bundle and never interprets a title or a URL as markup."""
    grid = widget_grid({"</script>": BarPlotWidget(), "next": BarPlotWidget()})
    page = grid.to_html(esm_url="https://example.org/</script>")
    assert page.count("</script>") == page.count("import(esm_url)") == 1
    assert TITLE_HTML.format("&lt;/script&gt;") in page
    assert "minmax(0, 1fr) / repeat(2, minmax(0, 1fr))'" in page
    with pytest.raises(ValueError, match="not both"):
        grid.to_html(inline=True, esm_url="https://example.org/test.js")
