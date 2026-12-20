"""Tests for the widget grid layout."""

from __future__ import annotations

import sys
from types import SimpleNamespace

import ipywidgets as ipw
import numpy as np
import pytest

from matterviz.widgets.bar_plot import BarPlotWidget
from matterviz.widgets.grid import TITLE_HTML, widget_grid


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
        lambda widget, **_img_kwargs: {"image/png": widget.css * 3},
    )
    bundle = grid._repr_mimebundle_()
    assert bundle is not None
    assert bundle["text/plain"] == "<WidgetGrid>"
    html_grid = bundle["text/html"]
    assert "grid-template-columns:repeat(2, minmax(0, 1fr))" in html_grid
    for label in "ab":
        assert f"<figcaption>{TITLE_HTML.format(label)}</figcaption>" in html_grid
        assert f"data:image/png;base64,{label * 3}'" in html_grid
    # used to crash with AttributeError: 'Label' object has no attribute 'to_img'
    mixed_grid = widget_grid({"plot": BarPlotWidget(), "note": ipw.Label("hi")})
    with pytest.raises(TypeError, match="Label"):
        mixed_grid.to_html()
    with pytest.raises(TypeError, match=r"got \{\"<b style=.*>note</b>\": 'Label'\}"):
        mixed_grid._repr_mimebundle_()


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
    assert "grid-template-columns:repeat(2, minmax(0, 1fr))" in page
    with pytest.raises(ValueError, match="not both"):
        grid.to_html(inline=True, esm_url="https://example.org/test.js")
