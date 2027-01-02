"""Real-browser exports per format (PNG, SVG, PDF, JPEG, inline HTML) and render
reports, using the matterviz bundle in headless Chromium.
"""

from __future__ import annotations

import base64
import dataclasses
import io
import re
from typing import TYPE_CHECKING, Any, Literal

import numpy as np
import pytest
from PIL import Image

import matterviz as mv
from matterviz.widgets import base
from matterviz.widgets._schema_traits import ChemPotDiagramWidget, ConvexHullWidget
from matterviz.widgets.bar_plot import BarPlotWidget
from matterviz.widgets.sankey import SankeyWidget
from matterviz.widgets.scatter_plot import ScatterPlotWidget
from matterviz.widgets.structure import StructureWidget
from matterviz.widgets.trajectory import TrajectoryWidget
from tests.conftest import RenderReport, cubic_structure, render_report, undrawn
from tests.widgets.conftest import SI_STRUCT


if TYPE_CHECKING:
    from collections.abc import Callable

    from matterviz.widgets.base import MatterVizWidget

BCC_COORDS = [[0, 0, 0], [0.5, 0.5, 0.5]]
FE_STRUCT = cubic_structure(2.87, ["Fe", "Fe"], BCC_COORDS)


@pytest.fixture
def bar_plot_widget() -> BarPlotWidget:
    """A minimal BarPlotWidget for integration tests."""
    return BarPlotWidget(
        series=[{"x": [0, 1], "y": [3.0, 5.0], "label": "test"}],
        css="height: 400px;",
    )


def _blank_fraction(png: bytes) -> float:
    """Most common color's share of pixels (1.0 == blank)."""
    pixels = np.asarray(Image.open(io.BytesIO(png)).convert("RGB")).reshape(-1, 3)
    return np.unique(pixels, axis=0, return_counts=True)[1].max() / len(pixels)


@pytest.mark.parametrize("chart", ["treemap", "sunburst"])
def test_hierarchy_vector_and_html_exports(
    chart: Literal["treemap", "sunburst"], tmp_path: Any
) -> None:
    """Chemical-system charts export vector SVG/PDF and interactive standalone HTML."""
    from playwright.sync_api import expect, sync_playwright

    widget = mv.chem_sys_hierarchy(
        ["Fe2O3", "Li2O", "Si"],
        kind=chart,
        label_text="label+value",
        show_controls=False,
        css="width: 700px; height: 480px;",
    )
    svg = widget.to_img(fmt="svg").decode()
    assert all(label in svg for label in ("Fe-O", "Li-O", "Si"))
    pdf = widget.to_img(fmt="pdf")
    assert pdf.startswith(b"%PDF-")
    assert b"/Font" in pdf

    html_path = tmp_path / f"{chart}.html"
    widget.to_html(str(html_path), inline=True)
    with sync_playwright() as pw, pw.chromium.launch().new_page() as page:
        page.goto(html_path.as_uri())
        chart_nodes = page.locator(f"[data-{chart}-node-idx][aria-label]")
        chart_nodes.first.wait_for()
        assert chart_nodes.count() == 5  # 2 arity groups + 3 chemical systems
        shapes = page.locator(
            'svg[role="application"] :is(path, rect, circle, text, tspan)'
        )
        # invisible hit targets and measuring text don't reach the file
        paint = """nodes => nodes.map(node => getComputedStyle(node))
            .filter(style =>
                style.fill !== 'rgba(0, 0, 0, 0)' || style.stroke !== 'none')
            .map(style => {
            return [style.fill, style.stroke, style.strokeWidth, style.fontFamily,
                    style.fontSize, style.fontWeight, style.textAnchor,
                    style.dominantBaseline];
        })"""
        live_styles = shapes.evaluate_all(paint)
        page.get_by_role("button", name="binary: 2", exact=True).press("Enter")
        page.locator(".breadcrumbs").get_by_text("binary", exact=True).wait_for()
        expect(chart_nodes).to_have_count(2)  # retries until zoom-out cells leave
        svg_path = tmp_path / f"{chart}.svg"
        svg_path.write_text(svg)
        page.goto(svg_path.as_uri())
        # the exported file drops the live chart's role, so match its shapes directly
        file_shapes = page.locator("svg :is(path, rect, circle, text, tspan)")
        assert file_shapes.evaluate_all(paint) == live_styles


def test_headless_bar_plot_svg(bar_plot_widget: BarPlotWidget) -> None:
    """BarPlotWidget.to_img(fmt='svg') returns a standalone-sized chart SVG."""
    svg_text = bar_plot_widget.to_img(fmt="svg", width=600, height=450).decode()
    assert svg_text.startswith("<?xml")
    assert svg_text.count("<path") == 2  # the two bars
    # CSS-sized charts get their rendered px size, else <img> shows them at 300x150
    root = re.search(r"<svg[^>]*>", svg_text)
    assert root is not None
    size = dict(re.findall(r' (width|height|viewBox)="([^"]+)"', root.group()))
    # the viewBox is padded by half the widest stroke so edge strokes aren't clipped
    # the chart fills the requested height too
    assert 600 <= float(size["width"]) <= 602
    assert 450 <= float(size["height"]) <= 452
    assert size["viewBox"].split()[2:] == [size["width"], size["height"]]
    assert "<title>Bar chart</title>" in svg_text  # the chart's aria-label


def test_ptable_histogram_export_fills_tiles_and_inset(tmp_path: Any) -> None:
    """Exported histograms fill their tiles, between split segments and outlined labels,
    and the color bar the inset's width: the panel enlarging a tile's plot is left out.
    """
    from playwright.sync_api import sync_playwright

    widget = mv.periodic_table(
        {"Fe": [1, 3]},
        tile_plots={"Fe": {"values": [1, 2, 2, 3]}},
        css="width: 900px; height: 500px",
    )
    svg_text = widget.to_img(fmt="svg").decode()
    plot = re.search(r'<svg class="tile-plot[^>]* width="([\d.]+)"', svg_text)
    bar_re = r'<rect[^>]* y="([\d.]+)" width="([\d.]+)"[^>]* fill="url\('
    color_bar = re.search(bar_re, svg_text)
    assert plot is not None
    assert color_bar is not None
    # a tile is 50 px wide including its gap and border, the inset 10 by 3 tiles
    assert 44 < float(plot[1]) < 50
    bar_top, bar_width = map(float, color_bar.groups())
    assert bar_top < 75  # centered with its labels, not pushed down by the panel
    assert 350 < bar_width < 500

    out_path = tmp_path / "ptable.html"
    widget.to_html(str(out_path), inline=True)
    with sync_playwright() as pw, pw.chromium.launch().new_page() as page:
        page.goto(out_path.as_uri(), wait_until="domcontentloaded")
        page.wait_for_selector(".tile-plot", timeout=20000)
        segment, bars, value, symbol = page.evaluate("""() =>
            ['.segment', '.tile-plot', '.multi-value', '.symbol'].map((selector) => {
                const tile = document.querySelector('[data-element-symbol=Fe]')
                const style = getComputedStyle(tile.querySelector(selector))
                return {
                    layer: Number(style.zIndex),
                    fill: style.backgroundColor,
                    halo: style.webkitTextStrokeColor,
                    halo_width: parseFloat(style.webkitTextStrokeWidth),
                    paint_order: style.paintOrder,
                }
            })
        """)
    assert segment["layer"] < bars["layer"] < min(value["layer"], symbol["layer"])
    assert value["halo"] == segment["fill"]
    for label in (value, symbol):
        assert label["halo_width"] > 1
        assert label["paint_order"].startswith("stroke")  # behind the letters


@pytest.mark.parametrize("marker_renderer", ["svg", "canvas"])
def test_headless_scatter_vector_export(marker_renderer: str) -> None:
    """SVG keeps SVG markers as elements, canvas markers as <image>; PDF is vector."""
    widget = ScatterPlotWidget(
        series=[{"x": [0, 1, 2], "y": [0, 1, 4], "label": "points"}],
        marker_renderer=marker_renderer,
        styles={"point": {"color": "#ff0000", "size": 8}},
        css="width: 500px; height: 350px;",
    )
    assert b"/Font" in widget.to_img(fmt="pdf"), "PDF rasterized, expected vector"
    svg_text = widget.to_img(fmt="svg", dpi=144).decode("utf-8")
    assert "<foreignObject" not in svg_text
    if marker_renderer == "svg":
        assert len(re.findall(r'<path [^>]*class="marker\b', svg_text)) == 3
        return
    data_uris = re.findall(
        r'<image [^>]*href="data:image/png;base64,([^"]+)"', svg_text
    )
    assert len(data_uris) == 1, "canvas markers not inlined as <image>"
    img = Image.open(io.BytesIO(base64.b64decode(data_uris[0]))).convert("RGB")
    assert img.size == (1000, 700), "embedded canvas should follow dpi"
    pixels = np.asarray(img)
    red_pixels = (pixels[..., 0] > 200) & (pixels[..., 1:] < 50).all(axis=-1)
    assert red_pixels.sum() > 50, "embedded canvas is missing the red markers"


@pytest.mark.parametrize(
    ("img_kwargs", "img_format", "size"),
    [
        ({"fmt": "png", "dpi": 72}, "PNG", (800, 400)),
        ({"fmt": "png", "dpi": 150}, "PNG", (1667, 833)),  # fractional device scale
        ({"dpi": 216, "width": 600, "height": 450}, "PNG", (1800, 1350)),
        ({"filename": "bar.jpg", "dpi": 72}, "JPEG", (800, 400)),  # by extension
    ],
)
def test_raster_export_size_and_format(
    bar_plot_widget: BarPlotWidget,
    tmp_path: Any,
    img_kwargs: dict[str, Any],
    img_format: str,
    size: tuple[int, int],
) -> None:
    """PNG and JPEG exports have the root's size times dpi / 72, on disk too."""
    if filename := img_kwargs.get("filename"):
        img_kwargs = img_kwargs | {"filename": f"{tmp_path}/{filename}"}
    img_bytes = bar_plot_widget.to_img(**img_kwargs)
    img = Image.open(io.BytesIO(img_bytes))
    assert (img.format, img.size) == (img_format, size)
    if filename:
        with open(img_kwargs["filename"], "rb") as file:
            assert file.read() == img_bytes


def _si_trajectory() -> TrajectoryWidget:
    """A 4-frame Si trajectory shown as structure beside its energy plot."""
    frames = [
        {
            "structure": cubic_structure(3 + 0.1 * idx, ["Si"], [0, 0, 0]),
            "step": idx,
            "metadata": {"energy": -float(idx)},
        }
        for idx in range(4)
    ]
    return TrajectoryWidget(
        trajectory={"frames": frames},
        display_mode="structure+plot",
        css="height: 400px;",
    )


@pytest.mark.parametrize(
    ("make_widget", "height"),
    [
        (_si_trajectory, 400),  # WebGL beside an SVG plot
        (
            lambda: ConvexHullWidget(  # ternary hulls render WebGL
                entries=[
                    {"composition": {"Li": 1}, "energy": -1.9},
                    {"composition": {"Fe": 1}, "energy": -4.2},
                    {"composition": {"O": 1}, "energy": -3.0},
                    {"composition": {"Li": 2, "O": 1}, "energy": -15.8},
                ],
                css="height: 500px;",
            ),
            500,
        ),
    ],
    ids=["trajectory_with_plot", "ternary_convex_hull"],
)
def test_headless_webgl_exports(
    make_widget: Callable[[], MatterVizWidget], height: int
) -> None:
    """Widgets with WebGL parts export PNG, one-image raster PDFs and no SVG."""
    widget = make_widget()
    png = Image.open(io.BytesIO(widget.to_img(fmt="png", dpi=72)))
    assert (png.format, png.size) == ("PNG", (800, height))
    pdf_bytes = widget.to_img(fmt="pdf", dpi=72)
    assert pdf_bytes[:5] == b"%PDF-"
    assert b"/Font" not in pdf_bytes, "expected raster PDF"
    assert (pdf_bytes.count(b"/Subtype /Image"), b"/Width 800" in pdf_bytes) == (
        1,
        True,
    )
    with pytest.raises(RuntimeError, match="no vector form"):
        widget.to_img(fmt="svg")


_SCATTER_SERIES = [{"x": [0, 1, 2], "y": [0, 1, 4], "label": "s"}]
_CHEM_POT_ENTRIES = [
    {"name": "Li", "energy": -1.9, "composition": {"Li": 1}},
    {"name": "Fe", "energy": -8.3, "composition": {"Fe": 1}},
    {"name": "O2", "energy": -4.9, "composition": {"O": 1}},
    {"name": "Li2O", "energy": -14.3, "composition": {"Li": 2, "O": 1}},
    {"name": "Fe2O3", "energy": -25.0, "composition": {"Fe": 2, "O": 3}},
]


@pytest.mark.parametrize(
    ("make_widget", "content_type", "size", "max_blank"),
    [
        # css sizes the root, property names in any case
        (
            lambda: ScatterPlotWidget(
                series=_SCATTER_SERIES, css="  width: 400px; HEIGHT:300px"
            ),
            "svg",
            (400, 300),
            0.97,
        ),
        (ScatterPlotWidget, "svg", (800, 600), 0.98),  # empty: renders axes
        (
            lambda: StructureWidget(structure=SI_STRUCT, css="height: 300px;"),
            "canvas",
            (800, 300),
            0.9,
        ),
        # computes in a Worker, whose sync fallback must finish: the diagram, not a
        # stuck "Computing..." spinner (~0.99 blank). Sized by css like the others:
        # at its own 600 px height it was cut off in a smaller box
        (
            lambda: ChemPotDiagramWidget(
                entries=_CHEM_POT_ENTRIES, css="width: 500px; height: 350px"
            ),
            "canvas",
            (500, 350),
            0.9,
        ),
    ],
    ids=["scatter", "empty_scatter", "structure", "chem_pot_diagram"],
)
def test_headless_render_content(
    make_widget: Callable[[], MatterVizWidget],
    content_type: str,
    size: tuple[int, int],
    max_blank: float,
) -> None:
    """A headless render has the expected content kind, root size and paint."""
    report = render_report(make_widget(), timeout=25)
    assert report.blank_fraction < max_blank
    measured = dataclasses.replace(report, blank_fraction=0, texts=[])
    assert measured == RenderReport(
        content_type, *size, 0, clipped=False, overflow=0, texts=[], error=None
    )


def test_undrawn_reports_errors_and_blank_frames() -> None:
    """A painted figure passes undrawn, a render error and a blank frame don't."""
    # the base class has no widget_type to mount, a Sankey without data draws nothing
    scatter = ScatterPlotWidget(series=_SCATTER_SERIES)
    failed = undrawn([scatter, base.MatterVizWidget(), SankeyWidget()], timeout=25)
    assert list(failed) == ["1: MatterVizWidget", "2: SankeyWidget"]
    assert "missing widget_type" in (failed["1: MatterVizWidget"].error or "")
    blank = failed["2: SankeyWidget"]
    assert (blank.error, blank.content_type) == (None, "svg")
    assert blank.blank_fraction > 0.99


@pytest.mark.parametrize(
    ("make_widget", "selector"),
    [
        (
            lambda: ScatterPlotWidget(
                series=_SCATTER_SERIES,
                # Exercise the JSON decoder in the same scope as the inline viewer.
                css="width: 500px; height: 350px; /*" + "水</script>" * 5000 + "*/",
            ),
            "svg",
        ),
        # default traits (no volumes, no isosurface settings) must not crash the scene
        (lambda: StructureWidget(structure=FE_STRUCT), "canvas"),
        # its symmetry analysis runs WebAssembly, downloaded, on the main thread
        (lambda: mv.xrd(structures=FE_STRUCT), "svg path"),
    ],
    ids=["scatter", "structure", "xrd"],
)
def test_to_html_inline_renders_offline(
    tmp_path: Any, make_widget: Callable[[], MatterVizWidget], selector: str
) -> None:
    """to_html(inline=True) writes a self-contained page that renders offline."""
    from playwright.sync_api import sync_playwright

    out_path = tmp_path / "widget.html"
    html = make_widget().to_html(str(out_path), inline=True)
    assert ("mount(el, JSON.parse(" in html) == (selector == "svg")

    with (
        sync_playwright() as pw,
        pw.chromium.launch().new_page(viewport={"width": 600, "height": 420}) as page,
    ):
        page_errors: list[str] = []
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        logs: list[str] = []
        page.on("console", lambda msg: logs.append(msg.text))
        page.goto(out_path.as_uri(), wait_until="domcontentloaded")
        page.wait_for_selector(f"#widget-root {selector}", timeout=20000)
        page.wait_for_timeout(1000)
        png_bytes = page.locator("#widget-root").screenshot(type="png")

    assert page_errors == []
    # Chromium refuses module workers on file:// pages, the bundle's classic ones start
    assert not [log for log in logs if "blob: workers refused" in log]
    assert png_bytes[:4] == b"\x89PNG"
    assert _blank_fraction(png_bytes) < 0.99  # real chart, not a blank frame


@pytest.mark.parametrize(
    "resolution", [32, 128, 256], ids=["literal", "gzip", "chunks"]
)
def test_snapshot_offline(
    tmp_path: Any, volume_snapshot: dict[str, Any], resolution: int
) -> None:
    """Render a colored mesh and slice offline, reporting an unsaved plane."""
    from playwright.sync_api import sync_playwright

    # Inline JS object literals reserve this key. It is still a valid field ID.
    volume_snapshot["volumes"][1]["id"] = "__proto__"
    colors = volume_snapshot["surfaces"][0]["colors"]
    colors["__proto__"] = colors.pop("esp")
    # NumPy and the viewer compute this (111) plane to different last digits.
    volume_snapshot["volumes"][0]["lattice"] = np.eye(3) * 5.43
    normal = np.ones(3) / np.sqrt(3)
    point = normal * 5.43 * np.sqrt(3) / 2 * (1 + 1e-12)
    volume_snapshot["slices"][0].update(
        plane=dict(point=point, normal=normal),
        resolution=[resolution, resolution],
        data=np.tile(np.linspace(0, 1, resolution), (resolution, 1)),
    )
    layer = dict(
        volume_id="chg",
        isovalue=0.5,
        visible=True,
        color="#f00",
        opacity=1,
        color_volume_id="__proto__",
    )
    widget = StructureWidget(
        structure=SI_STRUCT,
        display_mode="split",
        isosurface_settings={"layers": [layer]},
        slice_settings={
            "resolution": resolution,
            "show_plane": False,
            "miller_indices": [1, 1, 1],
        },
    )
    path = tmp_path / "snapshot.html"
    html = widget.to_html(str(path), snapshot=volume_snapshot, inline=True)
    assert ("new DataView(bytes.buffer" in html) == (resolution > 32)
    with sync_playwright() as pw, pw.chromium.launch().new_page() as page:
        errors = []
        page.context.set_offline(True)
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.on(
            "console",
            lambda msg: errors.append(msg.text) if msg.type == "error" else None,
        )
        page.on(
            "request",
            lambda req: errors.append(req.url) if req.url.startswith("http") else None,
        )
        page.goto(path.as_uri())
        plane = page.locator(
            f".volume-slice canvas[width='{resolution}'][height='{resolution}']"
        )
        plane.wait_for(timeout=20000)
        assert _blank_fraction(plane.screenshot()) < 0.99
        # Only the colored mesh has yellow pixels. Si is blue and the base layer red.
        canvas = page.locator("canvas:not(.volume-slice canvas)").first
        pixels = np.array(Image.open(io.BytesIO(canvas.screenshot())).convert("RGB"))
        red, green, blue = pixels.transpose(2, 0, 1)
        assert ((red > 180) & (green > 165) & (blue < 100)).sum() > 25
        page.get_by_label("Slice position on canvas").press("ArrowRight")
        page.get_by_text("Unavailable snapshot slice").wait_for(timeout=5000)
        assert not errors


@pytest.mark.parametrize(
    ("as_grid", "compressed"), [(False, False), (True, False), (True, True)]
)
def test_to_html_preserves_metric_keys(
    tmp_path: Any, as_grid: bool, compressed: bool
) -> None:
    """A metric named __proto__ stays a data property when the browser loads it."""
    from playwright.sync_api import expect, sync_playwright

    metadata = {"__proto__": 0.97, "note": "x" * 70_000 if compressed else ""}
    widget = mv.treemap(
        data=[{"label": "x", "value": 2, "metadata": metadata}],
        color_values={"key": "__proto__", "format": ".2%"},
    )
    path = tmp_path / "metric.html"
    chart = mv.widget_grid({"coverage": widget}) if as_grid else widget
    html = chart.to_html(str(path), inline=True)
    assert ("mount(el, JSON.parse(" in html) == compressed
    with sync_playwright() as pw, pw.chromium.launch().new_page(offline=True) as page:
        page.goto(path.as_uri())
        node = page.locator("[data-treemap-node-idx][aria-label]")
        expect(node).to_have_attribute("aria-label", "x: 2, __proto__: 97%")


def test_grid_to_html_offline(tmp_path: Any, bar_plot_widget: BarPlotWidget) -> None:
    """Two distinct offline plots share a bundle and stack on a narrow screen."""
    from playwright.sync_api import sync_playwright

    path = tmp_path / "sub" / "plots.html"
    scatter = ScatterPlotWidget(series=[{"x": [0, 1], "y": [2, 3]}])
    bar_plot_widget.css = "height: 500px"
    caption = "Points" * 30
    grid = mv.widget_grid({"Bars": bar_plot_widget, caption: scatter})
    assert grid.to_html(str(path), inline=True).count("atob(") == 1
    with sync_playwright() as playwright:
        page = playwright.chromium.launch().new_page(offline=True)
        errors: list[str] = []
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.goto(path.as_uri())
        for selector in (
            '.bar-plot svg[role="application"]',
            '.scatter svg[role="application"]',
        ):
            page.wait_for_selector(f"figure {selector}")
        assert page.locator("figcaption").all_text_contents() == ["Bars", caption]
        offsets = "cells => cells.map(cell => cell.offsetTop)"
        cells = page.locator("#widget-root > .grid > figure")
        assert len(set(cells.evaluate_all(offsets))) == 1
        heights = page.locator("figure > div").evaluate_all(
            "cells => cells.map(cell => cell.offsetHeight)"
        )
        assert heights == [500, 500]
        toggle = cells.nth(1).locator(".control-pane-toggle")
        toggle.click(timeout=5000)
        cells.nth(1).locator(".control-pane").first.wait_for(timeout=5000)
        assert not cells.first.locator(".control-pane").first.is_visible()
        toggle.click()
        page.set_viewport_size({"width": 375, "height": 700})
        assert len(set(cells.evaluate_all(offsets))) == 2
        assert page.evaluate("document.body.scrollWidth") == 375
        assert errors == []


@pytest.mark.parametrize("color_scheme", ["light", "dark"])
def test_to_html_text_follows_os_theme(
    tmp_path: Any, color_scheme: Literal["light", "dark"]
) -> None:
    """A to_html page's canvas, SVG and HTML text all follow the OS theme."""
    from playwright.sync_api import sync_playwright

    out_path = tmp_path / "widget.html"
    ScatterPlotWidget(
        series=[{"x": [0, 1, 2], "y": [0, 1, 4], "color_values": [1, 2, 3]}],
        annotation="badge",
        color_bar={"title": "c"},
        css="width: 500px; height: 350px;",
    ).to_html(str(out_path), inline=True)
    with (
        sync_playwright() as pw,
        pw.chromium.launch().new_page(color_scheme=color_scheme) as page,
    ):
        page.goto(out_path.as_uri(), wait_until="domcontentloaded")
        page.wait_for_selector("#widget-root .colorbar .label", timeout=20000)
        colors = page.evaluate("""() => {
            const style = (sel) => getComputedStyle(document.querySelector(sel))
            return {
                page: style('body').color,
                tick: style('#widget-root svg .tick text').fill,
                label: style('#widget-root .colorbar .label').color,
                badge: style('#widget-root .plot-annotation').color,
            }
        }""")
    # CanvasText: black on a light canvas, white on a dark one
    assert (
        colors["page"]
        == {"light": "rgb(0, 0, 0)", "dark": "rgb(255, 255, 255)"}[color_scheme]
    )
    assert colors["label"] == colors["badge"] == colors["tick"], colors
