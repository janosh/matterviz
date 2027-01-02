"""Tests for headless widget rendering: browser thread, warm pages and capture."""

from __future__ import annotations

import asyncio
import contextlib
import json
import math
import os
import re
import subprocess
import sys
import threading
from concurrent.futures import CancelledError
from typing import TYPE_CHECKING, Any, Literal
from unittest.mock import AsyncMock, MagicMock, Mock, call, patch

import numpy as np
import pytest

import matterviz.widgets._headless as headless_mod
from matterviz.widgets._binary import BINARY_FORMAT
from matterviz.widgets._headless import (
    _FRAMES_JS,
    _MARK_WEBGL_JS,
    _MOUNT_JS,
    _PAINTED_CLIP_JS,
    _SHOW_IMAGE_JS,
    _SVG_EXPORT_JS,
    _UNMOUNT_JS,
    _b64,
    _widget_data_json,
    film_widget_headless,
    render_options,
    render_widgets_headless,
)
from matterviz.widgets.base import (
    FrameCamera,
    MatterVizWidget,
    _bundle_dir,
    export_widgets,
    fetch_widget_asset,
)
from matterviz.widgets.scatter_plot import ScatterPlotWidget
from tests.widgets.conftest import decode_gzip_script


if TYPE_CHECKING:
    from collections.abc import Generator, Iterator

HEADLESS_PATH = "matterviz.widgets._headless"

DUMMY_WIDGET_DATA: dict[str, Any] = {"widget_type": "scatter_plot", "css": ""}
DUMMY_ESM = "export default { render() {} }"
CLIP = {"x": 1.5, "y": 2, "width": 8.5, "height": 9}  # mock pages' painted region


def _job(esm_content: str = DUMMY_ESM, **options: Any) -> dict[str, Any]:
    """Render job of the dummy widget with ``render_options(**options)``."""
    job = dict(widgets=[DUMMY_WIDGET_DATA], esm_content=esm_content)
    return job | render_options(**options)


def _render(**job_kwargs: Any) -> bytes:
    """Render one ``_job``."""
    (img_bytes,) = render_widgets_headless([_job(**job_kwargs)])
    return img_bytes


@pytest.fixture(autouse=True)
def _isolated_warm_pages() -> Iterator[None]:
    """Hide warm pages of real renders from mocked ones (and vice versa)."""
    with patch.object(headless_mod._get_browser_thread(), "warm_pages", []):
        yield


def _warm_pages() -> list[Any]:
    """Warm pages of the current browser thread."""
    return headless_mod._get_browser_thread().warm_pages


def _mock_page(
    *,
    svg_result: dict[str, str] | None = None,
    webgl: bool = False,
    render_error: str | None = None,
    on_mount: Any = None,
    on_film: Any = None,
) -> MagicMock:
    """Mock async Playwright page answering the probes, running on_mount per mount
    and on_film(send_frame) per film, whose result is the film's error.
    """

    async def evaluate(js: str, *_args: object) -> object:
        if page.is_closed():
            raise RuntimeError("Target page, context or browser has been closed")
        if js == _MOUNT_JS:
            if on_mount is not None:
                await on_mount()
            return render_error
        if js == _FRAMES_JS:
            return await on_film(page.expose_function.await_args.args[1])
        responses = {
            _SVG_EXPORT_JS: svg_result,
            _PAINTED_CLIP_JS: CLIP,
        }
        return responses.get(js)

    page = MagicMock()
    page.evaluate = AsyncMock(side_effect=evaluate)
    page.emulate_media = AsyncMock()
    page.is_closed.return_value = False

    async def close() -> None:
        page.is_closed.return_value = True

    page.close = AsyncMock(side_effect=close)
    page.pdf = AsyncMock(return_value=b"%PDF-vector")
    page.screenshot = AsyncMock(return_value=b"PNG clipped")
    page.set_content = AsyncMock()
    page.expose_function = AsyncMock()
    root = page.locator.return_value
    root.all = AsyncMock(return_value=[root] * webgl)  # the panels marked WebGL
    root.evaluate = AsyncMock()
    root.screenshot = AsyncMock(return_value=b"PNGDATA")
    root.bounding_box = AsyncMock(return_value={"width": 100, "height": 80})
    return page


@contextlib.contextmanager
def _serve_pages(*pages: MagicMock) -> Generator[MagicMock]:
    """Patch in a mock browser whose new_page() hands out ``pages`` in order."""
    browser = MagicMock()
    browser.new_page = AsyncMock(side_effect=list(pages))
    with patch(f"{HEADLESS_PATH}._get_browser", AsyncMock(return_value=browser)):
        yield browser


def _evaluations(page: MagicMock, js: str) -> list[Any]:
    """Arguments of a mock page's evaluate(js, arg) calls."""
    calls = page.evaluate.await_args_list
    return [call.args[1:] for call in calls if call.args[0] == js]


def _mount_count(page: MagicMock) -> int:
    """Number of widgets mounted on a mock page."""
    return len(_evaluations(page, _MOUNT_JS))


@pytest.mark.parametrize(
    ("options", "webgl", "expected"),
    [
        ({"fmt": "png", "dpi": 72}, False, b"root shot"),
        # sub-72 DPI scales down (was clamped to 1x), sizes go to the page's mount
        ({"fmt": "png", "dpi": 36, "width": 300, "height": 200}, False, b"root shot"),
        ({"fmt": "jpeg", "dpi": 216, "quality": 75}, False, b"root shot"),
        ({"fmt": "svg", "dpi": 144}, False, b"<svg>dpi</svg>"),  # canvas layers at DPI
        ({"fmt": "pdf", "dpi": 72}, False, b"%PDF-vector"),  # SVG/HTML/2D canvas
        ({"fmt": "pdf", "dpi": 216}, True, b"%PDF-vector"),  # print can't see WebGL
        # a second screenshot of the region the page found painted in the first
        ({"fmt": "png", "dpi": 144, "transparent": True}, False, b"PNG clipped"),
        ({"fmt": "svg", "dpi": 72, "transparent": True}, False, b"<svg>trimmed</svg>"),
    ],
)
def test_render_widget_headless_formats_and_dpi(
    options: dict[str, Any], webgl: bool, expected: bytes
) -> None:
    """DPI scales every format; PDFs print WebGL as images; transparent exports trim."""
    fmt, dpi = options["fmt"], options["dpi"]
    transparent = options.get("transparent", False)
    svg_result = {"svg": expected.decode()} if fmt == "svg" else None
    page = _mock_page(svg_result=svg_result, webgl=webgl)
    root = page.locator.return_value
    root.screenshot.return_value = b"root shot"

    with _serve_pages(page) as browser:
        assert _render(**options) == expected

    mount_options = {
        "max_wait": 30_000,
        "width": options.get("width"),
        "height": options.get("height"),
        "transparent": transparent,
        "body": "",
    }
    data_json = _widget_data_json([DUMMY_WIDGET_DATA])
    assert _evaluations(page, _MOUNT_JS) == [([data_json, mount_options],)]
    warm_page = call(
        viewport={"width": 1024, "height": 768}, device_scale_factor=dpi / 72
    )
    assert browser.new_page.await_args_list == [warm_page]
    root_shots = {
        "png": [call(type="png", omit_background=transparent)],
        "jpeg": [call(type="jpeg", quality=75)],
        "svg": [],
        "pdf": [call(type="png")] * webgl,
    }[fmt]
    assert root.screenshot.await_args_list == root_shots
    is_clipped = fmt == "png" and transparent
    clip_shot = call(type="png", omit_background=True, clip=CLIP, full_page=True)
    assert page.screenshot.await_args_list == [clip_shot] * is_clipped
    assert _evaluations(page, _PAINTED_CLIP_JS) == [(_b64(b"root shot"),)] * is_clipped
    # MatterViz embeds canvas layers at the export DPI and trims transparent SVGs
    svg_exports = [([dpi, transparent],)] * (fmt == "svg")
    assert _evaluations(page, _SVG_EXPORT_JS) == svg_exports
    shown = [call(_SHOW_IMAGE_JS, _b64(b"root shot"))] * webgl
    assert root.evaluate.await_args_list == shown
    assert _evaluations(page, _MARK_WEBGL_JS) == [()] * (fmt == "pdf")
    if fmt == "pdf":
        margin = dict.fromkeys(("top", "bottom", "left", "right"), "0")
        page.pdf.assert_awaited_once_with(
            width="100px", height="80px", margin=margin, print_background=True
        )


def test_transparent_png_without_painted_pixels_raises() -> None:
    """A transparent PNG export of a widget that painted nothing raises."""
    page = _mock_page()
    page.evaluate = AsyncMock(return_value=None)  # mounts fine, no painted region
    with (
        _serve_pages(page),
        pytest.raises(RuntimeError, match="captured no painted pixels"),
    ):
        _render(transparent=True)
    page.screenshot.assert_not_awaited()


# === Warm page reuse ===


def test_warm_page_reused_per_bundle_and_dpi() -> None:
    """Exports sharing bundle and DPI reuse one page; others get their own."""
    pages = [_mock_page(svg_result={"error": "no vector form"}) for _ in range(3)]
    with _serve_pages(*pages) as browser:
        for _ in range(3):
            _render(dpi=72)
        with pytest.raises(RuntimeError, match="SVG export failed: no vector form"):
            _render(fmt="svg", dpi=72)
        _render(dpi=144)
        _render(esm_content=f"{DUMMY_ESM};", dpi=72)

    assert browser.new_page.await_count == 3
    assert [_mount_count(page) for page in pages] == [4, 1, 1]
    assert len(_evaluations(pages[0], _UNMOUNT_JS)) == 4
    for page in pages:
        page.close.assert_not_awaited()


def test_failed_render_retires_its_page() -> None:
    """A failing export retires its page; a concurrent one stays warm."""
    mounting = threading.Event()

    async def on_mount() -> None:
        """Let the queued export enqueue while this mount is in flight."""
        mounting.set()
        await asyncio.sleep(0.2)

    broken = _mock_page(render_error="boom", on_mount=on_mount)
    fresh = _mock_page()
    results: dict[str, object] = {}

    def export(name: str) -> None:
        """Export from a worker thread, recording the result or error."""
        try:
            results[name] = _render()
        except RuntimeError as exc:
            results[name] = str(exc)

    with _serve_pages(broken, fresh):
        failing = threading.Thread(target=export, args=("failing",))
        failing.start()
        assert mounting.wait(5)
        queued = threading.Thread(target=export, args=("queued",))
        queued.start()
        failing.join()
        queued.join()
    assert results == {"failing": "Widget render failed: boom", "queued": b"PNGDATA"}
    assert (_mount_count(broken), _mount_count(fresh)) == (1, 1)
    (warm,) = _warm_pages()
    assert warm.page is fresh
    broken.close.assert_awaited_once()
    fresh.close.assert_not_awaited()


def test_release_does_not_wait_on_pages_lock() -> None:
    """Releasing a page takes no lock, so cancellation can't strand it."""
    inputs = headless_mod._RenderInputs(**_job())

    async def export_holding_lock() -> None:
        """Hold pages_lock, like a concurrent checkout, while the page is released."""
        lock = headless_mod._get_browser_thread().pages_lock
        async with headless_mod._mounted_widget(inputs):
            await lock.acquire()
        lock.release()

    with _serve_pages(_mock_page()):
        headless_mod._run_in_browser_thread(export_holding_lock(), 5)
    assert [warm.users for warm in _warm_pages()] == [0]


def test_run_in_browser_thread_bounds_wait() -> None:
    """A stuck export times out and is cancelled."""
    cancelled = threading.Event()

    async def stuck() -> None:
        """Never finish unless cancelled."""
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            cancelled.set()
            raise

    with pytest.raises(TimeoutError, match=r"did not finish within 0\.1s"):
        headless_mod._run_in_browser_thread(stuck(), 0.1)
    assert cancelled.wait(5)


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs os.fork")
def test_forked_child_starts_own_browser_thread() -> None:
    """A forked child starts its own browser thread instead of a dead one."""
    parent_thread = headless_mod._get_browser_thread().thread
    _warm_pages().append(MagicMock())
    pid = os.fork()
    if pid == 0:  # child: exit code reports the outcome, never return into pytest

        def child_ok() -> bool:
            if _warm_pages() != []:
                return False
            if headless_mod._get_browser_thread().thread is parent_thread:
                return False
            coro = asyncio.sleep(0, result=42)
            return headless_mod._run_in_browser_thread(coro, 5) == 42

        try:
            ok = child_ok()
        except BaseException:  # ruff: ignore[catch-exception-or-base-exception]
            ok = False
        os._exit(0 if ok else 1)
    _, status = os.waitpid(pid, 0)
    assert os.waitstatus_to_exitcode(status) == 0
    assert len(_warm_pages()) == 1  # the parent's cache is untouched


def test_idle_warm_pages_evicted_lru() -> None:
    """Beyond _MAX_WARM_PAGES idle pages, the least recently used one closes."""
    n_pages = headless_mod._MAX_WARM_PAGES + 1
    pages = [_mock_page() for _ in range(n_pages)]
    with _serve_pages(*pages):
        for dpi in range(72, 72 * (n_pages + 1), 72):
            _render(dpi=dpi)
        assert [warm.page for warm in _warm_pages()] == pages[1:]
    assert [page.close.await_count for page in pages] == [1, *[0] * (n_pages - 1)]


def test_overlapping_exports_trim_idle_pages_on_release() -> None:
    """Overlapping exports open extra pages, trimmed to the limit after."""
    n_exports = headless_mod._MAX_WARM_PAGES + 2
    barrier = threading.Barrier(n_exports)

    async def on_mount() -> None:
        """Hold each mount until every export has checked out its own page."""
        await asyncio.to_thread(barrier.wait, 5)

    pages = [_mock_page(on_mount=on_mount) for _ in range(n_exports)]

    with _serve_pages(*pages) as browser:
        threads = [threading.Thread(target=_render) for _ in range(n_exports)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
    assert browser.new_page.await_count == n_exports
    assert len(_warm_pages()) == headless_mod._MAX_WARM_PAGES
    assert sum(page.close.await_count for page in pages) == 2


def test_batch_exports_render_concurrently_on_capped_pages() -> None:
    """Batch exports render concurrently on at most _MAX_WARM_PAGES pages."""
    active, peak = 0, 0

    async def on_mount() -> None:
        """Record how many mounts overlap."""
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        await asyncio.sleep(0.05)
        active -= 1

    n_slots = headless_mod._MAX_WARM_PAGES
    pages = [_mock_page(on_mount=on_mount) for _ in range(n_slots)]
    jobs = [_job()] * (n_slots + 2)
    with _serve_pages(*pages) as browser:
        results = render_widgets_headless(jobs)
    assert results == [b"PNGDATA"] * len(jobs)
    assert (peak, browser.new_page.await_count) == (n_slots, n_slots)
    assert sum(map(_mount_count, pages)) == len(jobs)


def test_batch_failure_cancels_sibling_renders() -> None:
    """A failing job cancels the batch's other renders before the error surfaces."""
    cancelled: list[bool] = []

    async def slow_mount() -> None:
        """Mount that only ends by cancellation."""
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            cancelled.append(True)
            raise

    n_slow = headless_mod._MAX_WARM_PAGES - 1
    pages = [_mock_page(render_error="boom")]
    pages += [_mock_page(on_mount=slow_mount) for _ in range(n_slow)]
    with (
        _serve_pages(*pages),
        pytest.raises(RuntimeError, match="Widget render failed: boom"),
    ):
        render_widgets_headless([_job()] * (n_slow + 1))
    assert cancelled == [True] * n_slow


def test_batch_budget_covers_full_waves() -> None:
    """A batch may take one full single-export budget per wave of renders."""
    n_jobs = 5 * headless_mod._MAX_WARM_PAGES
    with patch(f"{HEADLESS_PATH}._run_in_browser_thread") as run:
        render_widgets_headless([_job(timeout=1)] * n_jobs)
    (coro, budget), _ = run.call_args
    coro.close()
    assert budget == 5 * headless_mod._call_budget(1)


def test_bundle_load_error_surfaces() -> None:
    """A bundle that fails to import reports its error and leaves no page behind."""
    page = _mock_page()
    page.evaluate = AsyncMock(return_value="TypeError: standalone is not a function")
    with (
        _serve_pages(page),
        pytest.raises(RuntimeError, match="failed to load: TypeError: standalone"),
    ):
        _render()
    page.close.assert_awaited_once()
    assert _warm_pages() == []


@pytest.mark.parametrize("first_close_fails", [False, True])
def test_shutdown_browser_closes_once(first_close_fails: bool) -> None:
    """_shutdown_browser closes browser, Playwright and loop, also past a browser
    that fails to close; a second call no-ops.
    """
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    state = headless_mod._BrowserThread(loop=loop, thread=thread)
    browsers = {False: AsyncMock(), True: AsyncMock()}
    if first_close_fails:
        browsers[False].close.side_effect = RuntimeError("browser crashed")
    state.playwright = AsyncMock()
    for gpu, browser in browsers.items():
        state.browsers[gpu] = browser
    with patch.object(headless_mod, "_browser_thread", state):
        headless_mod._shutdown_browser()
        headless_mod._shutdown_browser()
        assert headless_mod._browser_thread is None
    for browser in browsers.values():
        browser.close.assert_awaited_once()
    state.playwright.stop.assert_awaited_once()
    assert (thread.is_alive(), loop.is_closed()) == (False, True)


def test_get_browser_import_error() -> None:
    """_get_browser raises ImportError with install instructions."""
    state = headless_mod._get_browser_thread()
    blocked = {"playwright": None, "playwright.async_api": None}
    with (
        patch.object(state, "browsers", {}),
        patch.dict("sys.modules", blocked),
        pytest.raises(ImportError, match="playwright is required"),
    ):
        headless_mod._run_in_browser_thread(headless_mod._get_browser(), 10)


# === to_html (browser-free) ===


def test_widget_data_json_numpy_scalars_and_unknown_types() -> None:
    """Widget data JSON encodes numpy, escapes <, and rejects other objects."""
    data: dict[str, Any] = {"idx": np.int64(141), "val": np.float32(0.5)}
    data |= {"flag": np.bool_(1)}
    data |= {"arr": np.arange(2), "buf": memoryview(b"ab"), "tag": "</script>"}
    data |= {"label": "<!--<script>"}
    assert json.loads(_widget_data_json(data)) == {
        "idx": 141, "val": 0.5, "flag": True, "arr": [0, 1], "buf": "YWI=",
        "tag": "</script>", "label": "<!--<script>",
    }  # fmt: skip
    assert "<" not in _widget_data_json(data)
    with pytest.raises(TypeError, match="object is not JSON serializable"):
        _widget_data_json({"bad": object()})
    with pytest.raises(ValueError, match="JSON"):
        _widget_data_json({"bad": float("nan")})


@pytest.mark.parametrize(
    ("local_build", "html_kwargs", "esm_url"),
    [
        # the widget's own bundle URL (the code-split entry), unless it is a local
        # build, which has no URL and is inlined like inline=True
        (False, {}, "{bundle_dir}/split/matterviz.js"),
        (False, {"esm_url": "https://example.com/mv.js"}, "https://example.com/mv.js"),
        (False, {"inline": True}, None),
        (True, {}, None),
    ],
)
def test_to_html(
    local_build: bool,
    html_kwargs: dict[str, Any],
    esm_url: str | None,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Any,
) -> None:
    """to_html pages import the bundle by URL or inline it, mount the widget's data
    through the standalone module, and are written to the given file.
    """
    build_dir = os.environ["MATTERVIZ_ANYWIDGET_DIR"]
    if not local_build:  # as installed from git: no env var, no checkout around it
        monkeypatch.delenv("MATTERVIZ_ANYWIDGET_DIR")
        monkeypatch.setattr("matterviz.widgets.base._CHECKOUT_BUILD", str(tmp_path))
    css = 'height: 300px; font-family: "x"'
    widget = ScatterPlotWidget(series=[{"x": [0, 1], "y": [1, 2]}], css=css)
    if not local_build:  # the remote bundle's files, were they downloaded
        monkeypatch.setattr(
            "matterviz.widgets.base.fetch_widget_asset",
            lambda name, _bundle_dir: fetch_widget_asset(name, build_dir),
        )
    out_path = f"{tmp_path}/sub/widget.html"
    html = widget.to_html(out_path, **html_kwargs)
    with open(out_path, encoding="utf-8") as file:
        assert file.read() == html

    assert "<title>ScatterPlot</title>" in html
    # the css goes to the widget alone (in the mounted traits): a root with it too
    # applied padding and borders twice
    assert '<div id="widget-root" style=""></div>' in html
    assert "stylesheet" not in html  # the bundle styles itself
    loader, mount = html.split("const { mount } = await bundle")
    mounted = re.fullmatch(
        r'\.standalone\(\);\nconst root = document\.getElementById\("widget-root"\);\n'
        r"\{\nconst el = root;\nmount\(el, (.+)\);\n\}\n\n\}\)\(\)\n</script>\n"
        r"</body></html>",
        mount,
    )
    assert mounted is not None
    assert mounted.group(1) == _widget_data_json(widget._frontend_state())
    if esm_url is None:
        # only the files this widget can load, which import each other by mapped name
        chunks = json.loads(decode_gzip_script(loader, parallel=True))
        names = {name.removeprefix("matterviz/").split("-")[0] for name in chunks}
        assert {"matterviz.js", "anywidget", "ScatterPlot"} <= names
        assert names.isdisjoint({"BarPlot", "Structure", "trajectory"})
        imports = re.compile(r"""(?:from|import)["'`]([^"'`]+\.js)["'`]""")
        imported = {*imports.findall("".join(chunks.values()))}
        assert imported
        assert imported <= chunks.keys()
    else:  # hosted bundle
        esm_url = esm_url.format(bundle_dir=_bundle_dir())
        assert loader.endswith(
            f'<script>\n(async () => {{\nconst esm_url = "{esm_url}";\n'
            "const bundle = await import(esm_url);\n"
        )


def test_large_html_state() -> None:
    """Restore the same script-safe JSON, including binary data."""
    state = {"label": "水</script><!--<script>", "buffer": bytes(range(256)) * 512}
    script = headless_mod._mount_script(state)
    assert "</script>" not in script
    literal = _widget_data_json(state)
    assert len(script) < len(literal)
    assert decode_gzip_script(script).decode() == literal

    # Saving 100 bytes on the payload alone cannot pay for the decoder.
    with patch("gzip.compress", return_value=bytes((len(literal) - 100) * 3 // 4)):
        assert headless_mod._mount_script(state) == f"mount(el, {literal});"


@pytest.mark.parametrize(
    "state",
    [
        {"buffer": np.random.default_rng(0).bytes(100_000)},
        {
            "trajectory": {
                "format": BINARY_FORMAT,
                "arrays": {"coords": {"data": np.random.default_rng(0).bytes(100_000)}},
            }
        },
        {"data": "x" * 100_000, "missing": [np.nan, np.inf, -np.inf]},
    ],
    ids=["incompressible", "incompressible-binary", "nonfinite"],
)
def test_large_html_literals(state: dict[str, Any]) -> None:
    """Keep incompressible data and JS numbers that JSON cannot parse as literals."""
    assert (
        headless_mod._mount_script(state)
        == f"mount(el, {_widget_data_json(state, allow_nan=True)});"
    )


@pytest.mark.parametrize(
    "field", ["volumetric_data", "series", "trajectory", "structures"]
)
def test_binary_chunks(field: str) -> None:
    """Preserve offsets, live state and script-safe metadata across chunks."""
    first = np.random.default_rng(42).bytes(200_003)
    second = np.arange(60_000, dtype="<f4").tobytes()
    arrays = {
        "first": {"data": memoryview(first)},
        "second": {"data": memoryview(second)},
    }
    entry = {"format": BINARY_FORMAT, "arrays": arrays}
    many = field in {"volumetric_data", "series"}
    state = {field: [entry] if many else entry, "label": "水</script>" * 25_000}
    original = _widget_data_json(state)
    script = headless_mod._mount_script(state)
    assert _widget_data_json(state) == original
    assert "</script>" not in script
    assert len(script) < len(original) // 2
    raw = decode_gzip_script(script, parallel=True)
    total = len(first) + len(second)
    assert raw[:total] == first + second
    meta = json.loads(raw[total:])
    assert meta["label"] == state["label"]
    restored = meta[field][0] if many else meta[field]
    assert restored["arrays"]["first"]["data"] == [0, len(first)]
    assert restored["arrays"]["second"]["data"] == [len(first), len(second)]


def test_to_html_defaults_and_rejects_inline_with_url() -> None:
    """A widget without css gets a 600px high root; inline and esm_url conflict."""
    widget = ScatterPlotWidget()
    root = '<div id="widget-root" style="width: 100%; height: 600px;"></div>'
    assert root in widget.to_html(esm_url="https://x/y.js")
    with pytest.raises(ValueError, match="not both"):
        widget.to_html(inline=True, esm_url="https://x/y.js")


# === to_img options ===


_FAKE_PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 50


@pytest.fixture
def mock_render() -> Iterator[Mock]:
    """Patch the headless renderer to return fake PNG bytes."""
    with patch(
        f"{HEADLESS_PATH}.render_widgets_headless", return_value=[_FAKE_PNG]
    ) as mock:
        yield mock


@pytest.mark.parametrize(
    ("img_kwargs", "expected"),
    [
        ({}, {}),
        ({"filename": "sub/dir/plot.svg"}, {"fmt": "svg"}),  # parent dirs created
        ({"filename": "plot.jpg"}, {"fmt": "jpeg"}),
        ({"filename": "plot.JPEG"}, {"fmt": "jpeg"}),
        ({"filename": "plot.png", "fmt": "pdf"}, {"fmt": "pdf"}),  # fmt wins
        ({"fmt": "svg", "transparent": True}, {"fmt": "svg", "transparent": True}),
        (
            {"fmt": "jpeg", "quality": 75, "dpi": 200, "timeout": 5, "width": 1200},
            {"fmt": "jpeg", "quality": 75, "dpi": 200, "timeout": 5, "width": 1200},
        ),
        ({"height": 900, "gpu": True}, {"height": 900, "gpu": True}),
    ],
)
def test_to_img_infers_format_and_forwards_options(
    img_kwargs: dict[str, Any],
    expected: dict[str, Any],
    tmp_path: Any,
    mock_render: Mock,
) -> None:
    """to_img renders its widget and bundle with the given options over the
    defaults, inferring the format from the file name, and writes the bytes.
    """
    if filename := img_kwargs.get("filename"):
        img_kwargs = img_kwargs | {"filename": f"{tmp_path}/{filename}"}
    widget = ScatterPlotWidget(series=[{"x": [0, 1], "y": [1, 2]}])
    widget._esm = "./@file/virtual-esm-url.js"  # as marimo rewrites it
    assert widget.to_img(**img_kwargs) == _FAKE_PNG
    bundle_path = f"{os.environ['MATTERVIZ_ANYWIDGET_DIR']}/matterviz.js"
    with open(bundle_path, encoding="utf-8") as file:
        bundle = file.read()
    defaults = dict(
        fmt="png", dpi=150, timeout=30.0, width=None, height=None, quality=90,
        transparent=False, gpu=False, fonts=(),
    )  # fmt: skip
    job = dict(widgets=[widget._frontend_state()], esm_content=bundle)
    mock_render.assert_called_once_with([job | defaults | expected])
    if filename:
        with open(img_kwargs["filename"], "rb") as file:
            assert file.read() == _FAKE_PNG


@pytest.mark.parametrize(
    ("img_kwargs", "match"),
    [
        ({"filename": "plot.tiff"}, "Unsupported fmt='tiff'"),
        ({"fmt": "tiff"}, "Unsupported fmt='tiff'"),
        ({"filename": "plot"}, "Cannot infer format"),
        ({"dpi": 0}, "dpi must be positive, got 0"),
        ({"timeout": -1}, "timeout must be positive, got -1"),
        ({"width": -1}, "width must be positive, got -1"),
        ({"height": 0}, "height must be positive, got 0"),
        ({"quality": 0}, "quality must be between 1 and 100, got 0"),
        ({"quality": 101}, "quality must be between 1 and 100, got 101"),
        ({"fmt": "jpeg", "transparent": True}, "supports png and svg, got fmt='jpeg'"),
        ({"fmt": "pdf", "transparent": True}, "supports png and svg, got fmt='pdf'"),
    ],
)
def test_to_img_rejects_invalid_args(
    tmp_path: Any, img_kwargs: dict[str, Any], match: str
) -> None:
    """to_img and export_widgets reject bad formats and settings before the bundle
    loads.
    """
    widget = MatterVizWidget(widget_type="scatter_plot")
    with patch.object(
        MatterVizWidget, "_resolve_esm", side_effect=RuntimeError("assets")
    ):
        if filename := img_kwargs.get("filename"):
            img_kwargs = {**img_kwargs, "filename": f"{tmp_path}/{filename}"}
        else:
            with pytest.raises(ValueError, match=match):
                export_widgets({"plot": widget}, str(tmp_path), **img_kwargs)
        with pytest.raises(ValueError, match=match):
            widget.to_img(**img_kwargs)


@pytest.mark.parametrize(
    ("method", "kwargs", "error", "match"),
    [
        ("to_frames", {"duration": 0}, ValueError, "duration must be positive and"),
        ("to_frames", {"fps": math.inf}, ValueError, "finite, got inf"),
        ("to_frames", {"width": 0}, ValueError, "width must be positive, got 0"),
        ("to_frames", {"fmt": "svg"}, ValueError, "Unsupported fmt='svg'"),
        ("to_frames", {"fit": 0}, ValueError, r"fit must be in \(0, 1\], got 0"),
        ("to_video", {"fit": 1.5}, ValueError, r"fit must be in \(0, 1\], got 1.5"),
        ("to_video", {"fps": 0}, ValueError, "fps must be positive and finite, got 0"),
        ("to_video", {"filename": "film.gif"}, ValueError, r"\['.mp4', '.webm'\]"),
        ("to_video", {"ffmpeg": None}, RuntimeError, "needs FFmpeg on the PATH"),
        ("to_frames", {"background": " Transparent"}, ValueError, "JPEG frames can't"),
        ("to_video", {"background": "transparent"}, ValueError, "can't be transparent"),
        (
            "to_video",
            {"crf": 52},
            ValueError,
            "crf must be an integer in 0-51 for .mp4",
        ),
        (
            "to_video",
            {"crf": -1, "filename": "film.webm"},
            ValueError,
            "crf must be an integer in 0-63 for .webm, got -1",
        ),
        ("to_video", {"crf": True}, ValueError, "crf must be an integer"),
    ],
)
def test_films_reject_invalid_args(
    tmp_path: Any,
    method: str,
    kwargs: dict[str, Any],
    error: type[Exception],
    match: str,
) -> None:
    """to_frames and to_video reject bad settings and a missing FFmpeg before the
    bundle loads, leaving no video file.
    """
    widget = MatterVizWidget(widget_type="structure")
    ffmpeg = kwargs.pop("ffmpeg", "/usr/bin/ffmpeg")
    target = f"{tmp_path}/{kwargs.pop('filename', 'film.mp4')}"
    with (
        patch.object(MatterVizWidget, "_resolve_esm", side_effect=AssertionError),
        patch("shutil.which", return_value=ffmpeg),
        pytest.raises(error, match=match),
    ):
        getattr(widget, method)(target, **kwargs)
    assert not os.path.isfile(target)


def test_film_passes_numpy_settings_as_plain_values() -> None:
    """Camera paths, turns and rates given as numpy values reach the page as the plain
    JSON values Playwright can serialize.
    """
    widget = MatterVizWidget(widget_type="structure")
    camera = {"preset": "turntable", "turns": np.int64(2), "up": np.array([0, 0, 1.0])}
    with (
        patch.object(MatterVizWidget, "_render_job", return_value={}),
        patch.object(headless_mod, "film_widget_headless") as film,
    ):
        widget.to_frames(
            "frames", camera=camera, fps=np.float64(24), fit=np.float64(0.8)
        )
    sent = film.call_args.args[1]
    assert sent["camera"] == {"preset": "turntable", "turns": 2, "up": [0, 0, 1]}
    assert type(sent["camera"]["turns"]) is int
    assert (type(sent["video"]["fps"]), type(sent["fit"])) == (float, float)


def _fake_ffmpeg(tmp_path: Any, script: str) -> Any:
    """Patches that make to_video pipe up to 100 frames into a shell script."""
    ffmpeg = tmp_path / "ffmpeg"
    ffmpeg.write_text(f"#!/bin/sh\n{script}\n")
    ffmpeg.chmod(0o755)

    def film(_self: MatterVizWidget, on_frame: Any, **_options: Any) -> None:
        try:
            for _ in range(100):  # more than a pipe buffers: a write breaks
                on_frame(b"\0" * 65536, None)
        except OSError as exc:  # as film_widget_headless wraps it
            raise RuntimeError("Widget filming failed") from exc

    return patch.multiple(MatterVizWidget, _film=film), patch(
        "shutil.which", return_value=str(ffmpeg)
    )


def test_to_video_reports_ffmpeg_quitting_early(tmp_path: Any) -> None:
    """When FFmpeg quits before taking every frame, to_video raises its error, not
    the broken pipe the next frame runs into, and leaves the folder as it was. A numpy
    crf reaches it as ``-crf 18``.
    """
    film, which = _fake_ffmpeg(
        tmp_path, 'echo "Unknown encoder libx264 $*" >&2\nexit 1'
    )
    (tmp_path / "film.mp4").write_text("earlier film")
    widget = MatterVizWidget(widget_type="structure")
    message = r"Unknown encoder libx264 .* -crf 18 "
    with film, which, pytest.raises(RuntimeError, match=message):
        widget.to_video(f"{tmp_path}/film.mp4", crf=np.int64(18))
    assert (tmp_path / "film.mp4").read_text() == "earlier film"
    assert sorted(os.listdir(tmp_path)) == ["ffmpeg", "film.mp4"]


def test_to_video_replaces_a_private_film(tmp_path: Any) -> None:
    """A new film keeps the permissions of the one it replaces, which nobody else can
    read while it is encoded, also under the longest name a folder can hold.
    """
    script = 'for last; do :; done\ncat > "${last#file:}"\nls -l "${last#file:}"'
    film, which = _fake_ffmpeg(tmp_path, f"{script} > {tmp_path}/mode")
    path = tmp_path / f"{'x' * 251}.mp4"
    path.write_text("earlier film")
    path.chmod(0o640)
    with film, which:
        MatterVizWidget(widget_type="structure").to_video(str(path))
    assert path.stat().st_size == 100 * 65536
    assert (tmp_path / "mode").read_text().startswith("-rw-------")
    assert path.stat().st_mode & 0o777 == 0o640
    assert len(os.listdir(tmp_path)) == 3


def test_to_video_interrupted_while_encoding(tmp_path: Any) -> None:
    """Ctrl-C while FFmpeg finishes the file stops it and leaves no partial film."""
    film, which = _fake_ffmpeg(
        tmp_path, 'for last; do :; done\ncat > "${last#file:}"\nexec sleep 60'
    )
    encoders = []

    class Encoder(subprocess.Popen):
        """FFmpeg whose first wait for its output is interrupted."""

        def communicate(self, *args: Any, **kwargs: Any) -> tuple[Any, Any]:
            """Interrupt the first call."""
            encoders.append(self)
            if len(encoders) == 1:
                raise KeyboardInterrupt
            return super().communicate(*args, **kwargs)

    popen = patch("matterviz.widgets.base.subprocess.Popen", Encoder)
    with film, which, popen, pytest.raises(KeyboardInterrupt):
        MatterVizWidget(widget_type="structure").to_video(f"{tmp_path}/film.mp4")
    assert encoders[0].poll() is not None
    assert os.listdir(tmp_path) == ["ffmpeg"]


@pytest.mark.parametrize("projection", ["perspective", "orthographic"])
def test_frame_camera_projects_points_into_the_frame(
    projection: Literal["perspective", "orthographic"],
) -> None:
    """FrameCamera.project maps points through the view and projection matrices to
    pixels from the top-left corner, with the pixels per Å at each point.
    """
    # camera at z = 10 looking down -z: camera space is the world shifted by -10 in z
    view = np.eye(4)
    view[2, 3] = -10
    if projection == "perspective":  # 90° vertical field of view, square frame
        near, far = 0.1, 100
        proj = np.array(
            [[1, 0, 0, 0], [0, 1, 0, 0],
             [0, 0, -(far + near) / (far - near), -2 * far * near / (far - near)],
             [0, 0, -1, 0]],
        )  # fmt: skip
    else:  # 8 Å tall view
        proj = np.diag([0.25, 0.25, -0.02, 1.0])
    camera = FrameCamera(
        position=np.array([0, 0, 10.0]), direction=np.array([0, 0, -1.0]),
        up=np.array([0, 1.0, 0]), projection=projection, fov=90, zoom=1,
        view_matrix=view, projection_matrix=proj, width=200, height=200,
    )  # fmt: skip
    assert {camera: 1}[
        camera
    ] == 1  # hashable, by identity: arrays don't compare as one
    pixels, scale = camera.project([[0, 0, 0], [2, 1, 0], [2, 1, 5]])
    # perspective: 100 px per tan(45°) at depth 10 and 5; orthographic: 25 px per Å
    per_angstrom = [10, 10, 20] if projection == "perspective" else [25, 25, 25]
    expected = [[100, 100], [100 + 2 * per_angstrom[1], 100 - per_angstrom[1]],
                [100 + 2 * per_angstrom[2], 100 - per_angstrom[2]]]  # fmt: skip
    # a few f64 products of values near 100: well under 1e-12 px
    np.testing.assert_allclose(pixels, expected, rtol=0, atol=1e-12)
    np.testing.assert_allclose(scale, per_angstrom, rtol=1e-14, atol=0)
    # behind a perspective camera nothing lands in the frame (no mirror image)
    behind = camera.project([2, 1, 20])
    assert all(np.isnan(part).all() for part in behind) == (projection == "perspective")


FILM: dict[str, Any] = {
    "video": {"width": 64, "height": 48, "fps": 4, "duration_s": 0.5},
    "camera": {"preset": "turntable"},
    "format": "png",
    "quality": 90,
}


@pytest.mark.parametrize(("duration_s", "n_frames"), [(0.625, 3), (0.5, 2)])
def test_film_budget_covers_every_wait(duration_s: float, n_frames: int) -> None:
    """A film's budget covers an export's waits, the frames' own timeout and a grace
    per frame, counted as the page counts them (2.5 frames round up to 3).
    """
    video = FILM["video"] | {"duration_s": duration_s}
    with patch.object(headless_mod, "_run_in_browser_thread") as run:
        film_widget_headless(_job(timeout=10), FILM | {"video": video}, Mock())
    (coro, budget), _ = run.call_args
    coro.close()
    frames_wait = 10 + n_frames * headless_mod._FRAME_GRACE
    assert budget == headless_mod._call_budget(10) + frames_wait


def test_interrupted_export_restarts_the_browser() -> None:
    """Ctrl-C kills Playwright's driver too, so the next export starts a new one."""
    with (
        patch.object(asyncio, "run_coroutine_threadsafe") as run,
        patch.object(headless_mod, "_shutdown_browser") as shutdown,
    ):
        run.return_value.result.side_effect = KeyboardInterrupt
        with pytest.raises(KeyboardInterrupt):
            headless_mod._run_in_browser_thread(Mock(), 1)
    run.return_value.cancel.assert_called_once_with()
    shutdown.assert_called_once_with()


def test_shutdown_cancels_running_exports_and_leaves_their_pages_behind() -> None:
    """An export in another thread ends at once when the browser shuts down instead of
    waiting out its budget, and the next one opens a page of the new browser.
    """
    mounting = threading.Event()

    async def hang() -> None:
        """Mount that never finishes."""
        mounting.set()
        await asyncio.sleep(3600)

    old, new = _mock_page(on_mount=hang), _mock_page()
    errors: list[BaseException] = []

    def export() -> None:
        """Export, recording how it ends."""
        try:
            _render()
        except BaseException as exc:  # ruff: ignore[catch-exception-or-base-exception]
            errors.append(exc)

    with patch.object(headless_mod, "_browser_thread", None), _serve_pages(old, new):
        thread = threading.Thread(target=export)
        thread.start()
        assert mounting.wait(5)
        headless_mod._shutdown_browser()
        thread.join(5)
        assert [type(error) for error in errors] == [CancelledError]
        assert _warm_pages() == []
        assert _render() == b"PNGDATA"
        assert [warm.page for warm in _warm_pages()] == [new]
        headless_mod._shutdown_browser()


def test_film_hands_over_frames_in_order() -> None:
    """A film mounts the widget once at the job's size, passes its options to the
    page and decodes each data URL the page sends with its camera, in order, then
    unmounts.
    """

    async def film(send_frame: Any) -> None:
        for idx, frame in enumerate((b"first", b"second")):
            send_frame(f"data:image/png;base64,{_b64(frame)}", {"zoom": idx})

    page = _mock_page(on_film=film)
    frames: list[tuple[bytes, dict[str, Any]]] = []
    with _serve_pages(page):
        job = _job(width=64, height=48, dpi=72)
        film_widget_headless(job, FILM, lambda *frame: frames.append(frame))
    assert frames == [(b"first", {"zoom": 0}), (b"second", {"zoom": 1})]
    assert len(_evaluations(page, _MOUNT_JS)) == 1
    assert _evaluations(page, _FRAMES_JS) == [(FILM,)]
    assert len(_evaluations(page, _UNMOUNT_JS)) == 1
    assert headless_mod._frame_sinks == {}


@pytest.mark.parametrize(
    ("page_kwargs", "error", "match", "cause", "retired"),
    [
        ({"render_error": "bad"}, RuntimeError, "render failed: bad", None, True),
        ({"film_error": "no 3D"}, RuntimeError, "filming failed: no 3D", None, False),
        (
            {"sink_error": OSError("full")},
            RuntimeError,
            "filming failed",
            OSError,
            False,
        ),
        # 3.12's run_coroutine_threadsafe rebuilds a TimeoutError without its cause
        (
            {"hang": True},
            TimeoutError,
            "did not finish filming",
            TimeoutError if sys.version_info >= (3, 13) else None,
            True,
        ),
    ],
)
def test_film_reports_failures(
    page_kwargs: dict[str, Any],
    error: type[Exception],
    match: str,
    cause: type | None,
    retired: bool,
) -> None:
    """A failed mount, a film the page rejects and a frame receiver that raises
    surface as RuntimeError (the receiver's exception as its cause, dropping later
    frames), a film that hangs as TimeoutError, each after unmounting. A failed mount
    and a hung film, which may still send frames, retire their page.
    """
    sink_error = page_kwargs.pop("sink_error", None)
    film_error = page_kwargs.pop("film_error", None)
    hang = page_kwargs.pop("hang", False)

    async def film(send_frame: Any) -> str | None:
        if hang:
            await asyncio.sleep(3600)
        try:
            send_frame(f"data:image/png;base64,{_b64(b'frame')}", {})
        except OSError as exc:  # the page reports the rejected binding call
            # one already on its way
            send_frame(f"data:image/png;base64,{_b64(b'late')}", {})
            return str(exc)
        return film_error

    page = _mock_page(on_film=film, **page_kwargs)
    on_frame = Mock(side_effect=sink_error)
    job = _job(width=64, height=48, dpi=72, timeout=0.05)
    with (
        _serve_pages(page),
        patch.object(headless_mod, "_FRAME_GRACE", 0.01),
        pytest.raises(error, match=match) as exc_info,
    ):
        film_widget_headless(job, FILM, on_frame)
    assert type(exc_info.value.__cause__) is (cause or type(None))
    assert on_frame.call_count == (not hang and "render_error" not in page_kwargs)
    assert headless_mod._frame_sinks == {}
    assert len(_evaluations(page, _UNMOUNT_JS)) == 1
    # a retired page is closed and uncached, a kept one stays warm
    assert (_warm_pages() == []) is retired
    assert page.close.await_count == retired
