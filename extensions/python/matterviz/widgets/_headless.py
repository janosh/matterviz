"""Headless widget rendering via Playwright for image export.

Renders MatterViz widgets in headless Chromium with the ESM bundle (which carries
its CSS) the notebook frontend uses, and captures them as PNG, JPEG, SVG or PDF. The
bundle's standalone module (``extensions/anywidget/standalone.ts``) mounts, probes and
exports the widget; this module drives it with Playwright.

All Playwright calls run on one daemon thread with its own event loop, so sync
callers (scripts, and Jupyter kernels whose loop is already running) just block on a
future: no loop is left running in the caller's thread and no ``nest_asyncio`` is
needed. Each (bundle, DPI) combination keeps a warm page with the bundle
loaded; exports mount into it and unmount afterwards.
"""

from __future__ import annotations

import asyncio
import atexit
import base64
import contextlib
import dataclasses
import functools
import html as html_mod
import json
import math
import os
import re
import struct
import threading
import zlib
from typing import TYPE_CHECKING, Any

import numpy as np


if TYPE_CHECKING:
    from collections.abc import AsyncGenerator, Coroutine, Mapping, Sequence

    from playwright.async_api import Browser, Page, PdfMargins, Playwright

try:
    from playwright.async_api import Error as PlaywrightError
    from playwright.async_api import TimeoutError as PlaywrightTimeout

    _TIMEOUT_ERRORS: tuple[type[Exception], ...] = (TimeoutError, PlaywrightTimeout)
    # what a render can fail with (asset download, browser, page): render_report
    # reports these, while bad arguments and a missing playwright raise
    RENDER_ERRORS: tuple[type[Exception], ...] = (
        RuntimeError,
        OSError,
        PlaywrightError,
    )
except ImportError:  # optional: without playwright, _get_browser raises first
    _TIMEOUT_ERRORS = (TimeoutError,)
    RENDER_ERRORS = (RuntimeError, OSError)

_CAPTURE_FORMATS = ("png", "jpeg", "svg", "pdf")
# Transparent exports read on any background: no backdrops, and a mid gray for the
# theme's text (3.9:1 contrast on white, 4.8:1 on GitHub's dark #0d1117)
_TRANSPARENT_GRAY = "#808080"
_TRANSPARENT_STYLE = (
    f"background: transparent; color: {_TRANSPARENT_GRAY}; "
    f"--text-color: {_TRANSPARENT_GRAY}; --text-color-muted: {_TRANSPARENT_GRAY}; "
    f"--plot-legend-item-color: {_TRANSPARENT_GRAY}; "
    f"--text-muted: {_TRANSPARENT_GRAY}; "
    "--page-bg: transparent; --surface-bg: transparent; --scene-bg: transparent; "
    "--plot-legend-bg-color: transparent"
)
_TRIM_PAD_PX = 4  # CSS px of margin kept around trimmed content
_MAX_WARM_PAGES = 4  # idle warm pages kept open at once
# Seconds a mount may run past the render timeout (resize nudge, settle delays), and
# an unmount or shutdown step may take before the page or browser counts as stuck
_STEP_GRACE = 10.0
_PLAYWRIGHT_DEFAULT_TIMEOUT = 30.0  # browser launch, screenshots, PDF


@dataclasses.dataclass
class _BrowserThread:
    """Event loop on a daemon thread that owns Playwright, the browser and its locks."""

    loop: asyncio.AbstractEventLoop
    thread: threading.Thread
    launch_lock: asyncio.Lock = dataclasses.field(default_factory=asyncio.Lock)
    pages_lock: asyncio.Lock = dataclasses.field(default_factory=asyncio.Lock)
    playwright: Playwright | None = None
    browser: Browser | None = None


@dataclasses.dataclass
class _WarmPage:
    """A page with the bundle loaded, reused by later exports with the same key."""

    key: tuple[str, float]
    page: Page
    users: int = 0  # the export using it (0 or 1): never evicted while in use


_browser_thread: _BrowserThread | None = None
_browser_thread_lock = threading.Lock()
# Most recently used last, several per key for concurrent exports. Only touched from
# the browser thread.
_warm_pages: list[_WarmPage] = []


def _get_browser_thread() -> _BrowserThread:
    """Return the browser thread, starting it on first use."""
    global _browser_thread  # ruff: ignore[global-statement]
    with _browser_thread_lock:
        if _browser_thread is None:
            loop = asyncio.new_event_loop()
            thread = threading.Thread(
                target=loop.run_forever, name="matterviz-headless", daemon=True
            )
            thread.start()
            _browser_thread = _BrowserThread(loop, thread)
        return _browser_thread


def _reset_after_fork() -> None:
    """Forget the parent's browser thread in a forked child: the thread didn't survive
    the fork, so its loop never runs and the child would block on it forever.
    """
    global _browser_thread, _browser_thread_lock
    _browser_thread, _browser_thread_lock = None, threading.Lock()
    _warm_pages.clear()  # the parent's pages (and their asyncio locks) stay its own


if hasattr(os, "register_at_fork"):  # absent on Windows
    os.register_at_fork(after_in_child=_reset_after_fork)


def _call_budget(timeout: float) -> float:
    """Upper bound in seconds on one export once its warm page is free: browser
    launch, page open (content + bundle load), mount, capture and unmount.
    """
    return 3 * timeout + 2 * _PLAYWRIGHT_DEFAULT_TIMEOUT + 2 * _STEP_GRACE


def _run_in_browser_thread[T](coro: Coroutine[Any, Any, T], budget: float) -> T:
    """Run ``coro`` on the browser thread and block until it finishes.

    Safe from any thread but the browser thread, including one whose event loop is
    running (Jupyter): that loop is merely blocked, never re-entered. Waits at most
    ``budget`` seconds; on timeout or interrupt the coroutine is cancelled, which
    unmounts and retires its page.
    """
    state = _get_browser_thread()
    if threading.current_thread() is state.thread:
        coro.close()
        raise RuntimeError(
            "Headless export called from the browser thread would deadlock it; "
            "await the coroutine instead"
        )
    future = asyncio.run_coroutine_threadsafe(coro, state.loop)
    try:
        return future.result(timeout=budget)
    except TimeoutError as exc:
        if future.done():
            raise  # the coroutine itself raised TimeoutError
        future.cancel()
        raise TimeoutError(
            f"Headless export did not finish within {budget}s; "
            f"browser thread alive: {state.thread.is_alive()}"
        ) from exc
    except BaseException:
        future.cancel()
        raise


async def _get_browser() -> Browser:
    """Return the cached headless Chromium browser, launching it if needed."""
    state = _get_browser_thread()
    async with state.launch_lock:
        if state.browser is not None and state.browser.is_connected():
            return state.browser
        try:
            from playwright.async_api import async_playwright
        except ImportError:
            raise ImportError(
                "playwright is required for headless widget export.\nInstall it "
                "with:  uv pip install playwright && playwright install chromium"
            ) from None

        if state.playwright is None:
            state.playwright = await async_playwright().start()
        state.browser = await state.playwright.chromium.launch(
            headless=True,
            # Playwright adds --no-sandbox itself (its chromium_sandbox defaults off)
            args=["--disable-gpu", "--disable-dev-shm-usage"],
        )
        return state.browser


@atexit.register
def _shutdown_browser() -> None:
    """Close the browser and stop its thread (atexit; safe to call twice)."""
    global _browser_thread
    with _browser_thread_lock:
        state, _browser_thread = _browser_thread, None
    if state is None:
        return

    async def close() -> None:
        """Close the browser (and with it the warm pages) and Playwright."""
        _warm_pages.clear()
        with contextlib.suppress(Exception):
            if state.browser is not None:
                await asyncio.wait_for(state.browser.close(), _STEP_GRACE)
            if state.playwright is not None:
                await asyncio.wait_for(state.playwright.stop(), _STEP_GRACE)

    future = asyncio.run_coroutine_threadsafe(close(), state.loop)
    with contextlib.suppress(Exception):
        future.result(timeout=3 * _STEP_GRACE)
    state.loop.call_soon_threadsafe(state.loop.stop)
    state.thread.join(timeout=_STEP_GRACE)
    if not state.thread.is_alive():
        state.loop.close()


def render_options(
    fmt: str,
    dpi: float,
    timeout: float,
    width: int | None,
    height: int | None,
    quality: int,
    transparent: bool,  # ruff: ignore[boolean-type-hint-positional-argument]
) -> dict[str, Any]:
    """Headless render options as ``_RenderInputs`` keyword arguments, validated
    before any asset loading.

    Raises:
        ValueError: For an unsupported format, a non-positive size, dpi or timeout,
            quality outside [1, 100], or a transparent format other than PNG/SVG.
    """
    options = dict(
        fmt=fmt, dpi=dpi, timeout=timeout, width=width, height=height,
        quality=quality, transparent=transparent,
    )  # fmt: skip
    for name, val in dict(dpi=dpi, timeout=timeout, width=width, height=height).items():
        if val is not None and val <= 0:
            raise ValueError(f"{name} must be positive, got {val}")
    if not 1 <= quality <= 100:
        raise ValueError(f"quality must be between 1 and 100, got {quality}")
    if fmt not in _CAPTURE_FORMATS:
        raise ValueError(f"Unsupported {fmt=}, expected one of {_CAPTURE_FORMATS}")
    if transparent and fmt not in ("png", "svg"):
        raise ValueError(f"transparent export supports png and svg, got {fmt=}")
    return options


@dataclasses.dataclass(frozen=True)
class _RenderInputs:
    """One headless render job, with the widget's controls hidden.

    Attributes:
        widget_data: Traitlet values (from ``widget._frontend_state()``).
        esm_content: ESM bundle text (``matterviz.js``, its CSS included).
        fmt: ``"png"``, ``"jpeg"``, ``"svg"`` or ``"pdf"``.
        dpi: Browser ``device_scale_factor`` (72 DPI = 1x, 144 = 2x). Applies to
            PNG/JPEG and canvas pixels in SVG/PDF, not to vector content.
        timeout: Max seconds to wait for the widget to render.
        width/height: Override container size in pixels.
        quality: JPEG quality (1-100), ignored for other formats.
        transparent: Transparent background, gray theme text, trimmed to the
            painted content (PNG and SVG only).

    Raises:
        ValueError: For options ``render_options`` rejects.
    """

    widget_data: dict[str, Any]
    esm_content: str
    fmt: str = "png"
    dpi: int = 150
    timeout: float = 30.0
    width: int | None = None
    height: int | None = None
    quality: int = 90
    transparent: bool = False

    def __post_init__(self) -> None:
        """Validate the options and hide the widget's controls."""
        names = [field.name for field in dataclasses.fields(self)[2:]]
        render_options(**{name: getattr(self, name) for name in names})
        hidden_controls = {**self.widget_data, "show_controls": False}
        object.__setattr__(self, "widget_data", hidden_controls)

    @property
    def scale_factor(self) -> float:
        """Device scale factor for the DPI (72 DPI = 1x, 36 = 0.5x). Applies to all
        formats since SVG and PDF can embed raster canvas layers.
        """
        return self.dpi / 72


async def _capture_page(page: Page, inputs: _RenderInputs) -> bytes:
    """Capture the mounted widget as ``inputs.fmt`` (png, jpeg, svg or pdf) bytes.

    PDFs of widgets showing WebGL are rasterized (Chromium's print pipeline can't
    see WebGL), others are vector with selectable text. That is decided from the
    rendered DOM since some widgets render SVG or canvas depending on their data.
    Transparent PNGs and SVGs are trimmed to their painted content.
    """
    fmt, scale_factor = inputs.fmt, inputs.scale_factor
    if fmt == "svg":
        result = await page.evaluate(
            _SVG_EXPORT_JS,
            [scale_factor * 72, _TRIM_PAD_PX if inputs.transparent else 0],
        )
        if "error" in result:
            raise RuntimeError(f"SVG export failed: {result['error']}")
        return result["svg"].encode("utf-8")
    root = page.locator("#widget-root")
    if fmt == "jpeg":
        return await root.screenshot(type="jpeg", quality=inputs.quality)
    if fmt != "pdf":
        png = await root.screenshot(type="png", omit_background=inputs.transparent)
        if not inputs.transparent:
            return png
        rgba = await _png_pixels(page, png)
        return _encode_png(_trim(rgba, round(_TRIM_PAD_PX * scale_factor)))
    if (bbox := await root.bounding_box()) is None:
        raise RuntimeError("Widget root has no bounding box for PDF export")
    width, height = f"{bbox['width']}px", f"{bbox['height']}px"
    margin: PdfMargins = {"top": "0", "bottom": "0", "left": "0", "right": "0"}
    if not (await page.evaluate(_PROBE_JS))["webgl"]:
        await page.emulate_media(media="screen")
        return await page.pdf(
            width=width, height=height, margin=margin, print_background=True
        )
    # print a screenshot instead, which Chromium embeds losslessly at full resolution
    png = await root.screenshot(type="png")
    raster = await (await _get_browser()).new_page()
    try:
        img_style = f"display: block; width: {width}"
        await raster.set_content(
            f'<body style="margin: 0"><img src="data:image/png;base64,{_b64(png)}" '
            f'style="{img_style}"></body>'
        )
        return await raster.pdf(width=width, height=height, margin=margin)
    finally:
        await raster.close()


async def _open_warm_page(esm_content: str, scale_factor: float, wait_s: float) -> Page:
    """Open a page with the bundle's standalone module loaded as ``matterviz``,
    allowing ``wait_s`` seconds each for the page and the bundle to load.
    """
    page = await (await _get_browser()).new_page(
        viewport={"width": 1024, "height": 768}, device_scale_factor=scale_factor
    )
    try:
        await page.set_content(_WARM_PAGE_HTML, timeout=wait_s * 1000)
        load = page.evaluate(_LOAD_JS, esm_content)
        if error := await asyncio.wait_for(load, wait_s):
            raise RuntimeError(f"Widget bundle failed to load: {error}")  # ruff: ignore[raise-within-try]
    except BaseException:
        with contextlib.suppress(Exception):
            await page.close()
        raise
    return page


async def _retire(warm: _WarmPage) -> None:
    """Drop a warm page from the cache and close it."""
    if warm in _warm_pages:
        _warm_pages.remove(warm)
    with contextlib.suppress(Exception):
        await warm.page.close()


@contextlib.asynccontextmanager
async def _mounted_widget(
    inputs: _RenderInputs,
) -> AsyncGenerator[tuple[Page, str | None]]:
    """Yield ``(page, render_error)`` with the widget mounted on a warm page.

    Each export checks out an idle page with its key or opens one, so concurrent
    exports render side by side. Idle pages beyond ``_MAX_WARM_PAGES`` close, least
    recently used first. A page whose mount errored, timed out or failed to unmount
    is retired; errors raised by the caller's capture leave it in service.
    """
    key = (inputs.esm_content, inputs.scale_factor)
    pages_lock = _get_browser_thread().pages_lock
    async with pages_lock:
        warm = next(
            (
                old
                for old in reversed(_warm_pages)
                if old.key == key and not old.users and not old.page.is_closed()
            ),
            None,
        )
        if warm is None:
            page = await _open_warm_page(*key, inputs.timeout)
            warm = _WarmPage(key, page)
        else:
            _warm_pages.remove(warm)  # re-appended as most recently used
        _warm_pages.append(warm)
        warm.users += 1  # no await until the try below releases it in any case
    healthy = False
    try:
        render_error = await asyncio.wait_for(
            warm.page.evaluate(_MOUNT_JS, _mount_args(inputs)),
            inputs.timeout + _STEP_GRACE,
        )
        try:
            yield warm.page, render_error
        finally:
            await asyncio.wait_for(warm.page.evaluate(_UNMOUNT_JS), _STEP_GRACE)
            healthy = render_error is None
    finally:
        # release and uncache before any await, so a cancellation can't leave the
        # page checked out and no checkout picks up a page being retired
        warm.users -= 1
        if not healthy and warm in _warm_pages:
            _warm_pages.remove(warm)
        # close the least recently used idle pages beyond _MAX_WARM_PAGES
        idle = [old for old in _warm_pages if old.users == 0]
        evicted = idle[: max(0, len(_warm_pages) - _MAX_WARM_PAGES)]
        _warm_pages[:] = [old for old in _warm_pages if old not in evicted]
        for old in evicted if healthy else [warm, *evicted]:
            await _retire(old)


async def _render_widget(inputs: _RenderInputs) -> bytes:
    """Mount the widget on a warm page and capture it (on the browser thread)."""
    try:
        async with _mounted_widget(inputs) as (page, render_error):
            if render_error:
                raise RuntimeError(f"Widget render failed: {render_error}")
            return await _capture_page(page, inputs)
    except _TIMEOUT_ERRORS as exc:
        raise TimeoutError(
            f"Widget did not finish rendering within {inputs.timeout}s"
        ) from exc


def _widget_data_json(widget_data: Mapping[str, Any]) -> str:
    """Widget data as JSON safe to embed in a ``<script>``, with binary arrays
    base64-encoded for the bundle's standalone mount (see ``json_default``). Every
    ``<`` is unicode-escaped: besides ``</script>``, a ``<!--<script>`` in a label puts
    the HTML parser in a state where the real closing tag doesn't end the script.

    Raises:
        TypeError: For any other non-JSON value, instead of stringifying it.
    """
    from matterviz.widgets._binary import json_default

    return json.dumps(widget_data, default=json_default).replace("<", r"\u003c")


@functools.lru_cache(maxsize=_MAX_WARM_PAGES)  # base64 of a multi-MB bundle is slow
def _esm_blob_loader_js(esm_content: str) -> str:
    """JS defining ``esm_url``, a ``blob:`` URL of the base64-inlined bundle."""
    esm_b64 = base64.b64encode(esm_content.encode("utf-8")).decode("ascii")
    return (
        f'const esm_bytes = Uint8Array.from(atob("{esm_b64}"), c => c.charCodeAt(0));\n'
        'const esm_blob = new Blob([esm_bytes], { type: "application/javascript" });\n'
        "const esm_url = URL.createObjectURL(esm_blob);"
    )


# Calls into the bundle's standalone module (extensions/anywidget/standalone.ts), which
# the warm page loads as window.matterviz. Loading, mounting and SVG export return their
# errors as data, so Playwright needn't translate them.
_LOAD_JS = """async (source) => {
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  try { window.matterviz = await (await import(url)).standalone(); }
  catch (err) { return String(err); }
}"""
_MOUNT_JS = "([traits, options]) => matterviz.capture(JSON.parse(traits), options)"
_UNMOUNT_JS = "() => matterviz.unmount()"
_PROBE_JS = "() => matterviz.probe()"
_SVG_EXPORT_JS = "([dpi, pad]) => matterviz.capture_svg(dpi, pad)"
_PNG_RGBA_JS = "(png) => matterviz.png_rgba(png)"


def _b64(data: bytes) -> str:
    """ASCII base64 of ``data``, e.g. to pass a PNG into the page."""
    return base64.b64encode(data).decode()


async def _png_pixels(page: Page, png: bytes) -> np.ndarray:
    """(height, width, 4) uint8 RGBA array of a PNG, decoded in ``page``."""
    rgba, width, height = await page.evaluate(_PNG_RGBA_JS, _b64(png))
    return np.frombuffer(base64.b64decode(rgba), np.uint8).reshape(height, width, 4)


def _trim(rgba: np.ndarray, pad: int) -> np.ndarray:
    """Crop an RGBA array to its pixels with alpha > 0 plus ``pad`` pixels."""
    rows, cols = np.nonzero(rgba[..., 3])
    if rows.size == 0:
        raise RuntimeError("Transparent export captured no painted pixels")
    top, left = max(0, rows.min() - pad), max(0, cols.min() - pad)
    return rgba[top : rows.max() + 1 + pad, left : cols.max() + 1 + pad]


def _encode_png(rgba: np.ndarray) -> bytes:
    """8-bit RGBA PNG of a (height, width, 4) uint8 array. Rows use the Sub filter
    (each byte minus the one a pixel left, wrapping), which deflates screenshots
    about as small as Pillow's optimized PNGs.
    """
    height, width, _ = rgba.shape
    rows = rgba.reshape(height, -1)
    filtered = rows.copy()
    filtered[:, 4:] -= rows[:, :-4]
    idat = zlib.compress(np.insert(filtered, 0, 1, axis=1).tobytes(), 9)

    def chunk(tag: bytes, body: bytes) -> bytes:
        crc = zlib.crc32(tag + body)
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", crc)

    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + b"".join(
        (chunk(b"IHDR", header), chunk(b"IDAT", idat), chunk(b"IEND", b""))
    )


def _blank_fraction(rgba: np.ndarray) -> float:
    """Fraction of pixels in the most common color (1.0 == blank)."""
    _, counts = np.unique(rgba.view(np.uint32), return_counts=True)
    return float(counts.max() / counts.sum())


def _mount_args(inputs: _RenderInputs) -> tuple[str, dict[str, Any]]:
    """Arguments of the bundle's ``capture``: the widget data JSON and options.

    The root's inline ``style`` (later declarations win) is the transparent theme if
    requested, the widget's style, explicit sizes, then 800x600 defaults for missing
    dimensions. The widget's own ``style`` (which MatterViz applies to its wrapper)
    fills that root: a wrapper without a size shrinks charts to their 300 px minimum.
    """
    data, width, height = inputs.widget_data, inputs.width, inputs.height
    user_style = data.get("style") or ""
    parts = [_TRANSPARENT_STYLE] if inputs.transparent else []
    parts += [user_style] if user_style else []
    for name, value, default in (("width", width, 800), ("height", height, 600)):
        if value is not None:
            parts.append(f"{name}: {value}px")
        elif not re.search(rf"(?:^|;)\s*{name}\s*:", user_style, re.IGNORECASE):
            parts.append(f"{name}: {default}px")
    filling = {**data, "style": f"{user_style}; width: 100%; height: 100%"}
    options = {"style": "; ".join(parts), "max_wait": int(inputs.timeout * 1000)}
    return _widget_data_json(filling), options


def _html_page(head: str, style: str = "", script: str = "") -> str:
    """HTML page with an empty ``#widget-root`` and an optional module script. Its
    canvas and text follow the OS theme, as the widget's own color-scheme does on a
    page that declares none.
    """
    script = f'\n<script type="module">\n{script}\n</script>' if script else ""
    return f"""\
<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="color-scheme" content="light dark">{head}
</head><body style="margin: 0; padding: 0; font-family: system-ui, sans-serif;">
<div id="widget-root" style="{style}"></div>{script}
</body></html>"""


# the bundle caps a mounted widget at its parent's width (inline max-width: 100%), here
# the 1024px page: exports keep their requested width
_WARM_PAGE_HTML = _html_page(
    "<style>#widget-root { max-width: none !important }</style>"
)


def build_interactive_html(
    widget_data: dict[str, Any],
    *,
    esm_url: str | None = None,
    esm_content: str | None = None,
    title: str = "MatterViz widget",
    description: str = "",
) -> str:
    """Build a standalone, interactive HTML page rendering one widget with controls.

    Exactly one ESM source must be given: ``esm_url`` (imported by URL, so the host
    must serve it with CORS and a JS MIME type) or ``esm_content`` (inlined as a
    base64 ``blob:`` URL: self-contained, opens offline). The bundle styles itself.
    Client-side interactions work; controls that round-trip through a Python kernel
    don't (the bundle's standalone mount gives the widget a static model).
    """
    if (esm_url is None) == (esm_content is None):
        raise ValueError("provide exactly one of esm_url or esm_content")
    esm_loader = (
        f"const esm_url = {json.dumps(esm_url)};"
        if esm_content is None
        else _esm_blob_loader_js(esm_content)
    )
    head = (
        '\n<meta name="viewport" content="width=device-width, initial-scale=1">'
        f"\n<title>{html_mod.escape(title)}</title>"
        f'\n<meta name="description" content="{html_mod.escape(description)}">'
    )
    script = (
        f"{esm_loader}\n"
        "const { mount } = await (await import(esm_url)).standalone();\n"
        'const el = document.getElementById("widget-root");\n'
        f"mount(el, {_widget_data_json(widget_data)});"
    )
    style = html_mod.escape(widget_data.get("style") or "width: 100%; height: 600px;")
    return _html_page(head, style, script)


def render_widgets_headless(jobs: Sequence[Mapping[str, Any]]) -> list[bytes]:
    """Render widgets in headless Chromium and capture them as PNG, JPEG, SVG or PDF.

    Each job is a dict of ``_RenderInputs`` fields. Each widget mounts through the
    bundle's standalone module on a warm page, up to ``_MAX_WARM_PAGES`` concurrently.
    Blocks the calling thread, which may run an event loop (Jupyter):
    the browser lives on its own thread.

    Returns:
        The image bytes in job order.

    Raises:
        ValueError: For invalid job options (see ``_RenderInputs``).
        RuntimeError: If a widget fails to render or has no vector form for SVG.
        TimeoutError: If a widget does not finish rendering in time.
    """
    inputs = [_RenderInputs(**job) for job in jobs]

    async def render_all() -> list[bytes]:
        """Render every job, at most _MAX_WARM_PAGES at a time."""
        limit = asyncio.Semaphore(_MAX_WARM_PAGES)

        async def render(one: _RenderInputs) -> bytes:
            """Render one job once a slot frees up."""
            async with limit:
                return await _render_widget(one)

        tasks = [asyncio.ensure_future(render(one)) for one in inputs]
        try:
            return await asyncio.gather(*tasks)
        except BaseException:  # stop sibling renders before reporting the failure
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise

    # each wave of up to _MAX_WARM_PAGES renders gets a full single-export budget
    waves = max(1, math.ceil(len(inputs) / _MAX_WARM_PAGES))
    timeout = max((one.timeout for one in inputs), default=30.0)
    return _run_in_browser_thread(render_all(), _call_budget(timeout) * waves)


# === Render diagnostics (render_report) ===


@dataclasses.dataclass(frozen=True)
class RenderReport:
    """Result of a headless render health check (see ``render_report``).

    Attributes:
        ok: True if the widget rendered without error or timeout.
        summary: ``describe_widget`` facts about the widget's data.
        content_type: ``"canvas"``, ``"svg"``, ``"html"``, ``"empty"`` or None.
        width/height: Rendered widget-root size in CSS pixels.
        blank_fraction: Most-common-color pixel fraction (1.0 == uniform), None
            when the render failed.
        is_blank: True if ``blank_fraction`` exceeds 0.99.
        clipped: Heuristic: content overflows the widget root (may false-positive
            on intentional scroll areas).
        warnings: Cheap input warnings (empty/degenerate data).
        error: Render error or timeout message, or None.
    """

    ok: bool
    summary: dict[str, Any] = dataclasses.field(default_factory=dict)
    content_type: str | None = None
    width: int | None = None
    height: int | None = None
    blank_fraction: float | None = None
    is_blank: bool = False
    clipped: bool = False
    warnings: tuple[str, ...] = ()
    error: str | None = None


async def _diagnose(inputs: _RenderInputs) -> RenderReport:
    """Render once and return visual + DOM diagnostics."""
    async with _mounted_widget(inputs) as (page, render_error):
        probe = await page.evaluate(_PROBE_JS)
        png = await page.locator("#widget-root").screenshot(type="png")
        blank_fraction = _blank_fraction(await _png_pixels(page, png))
    return RenderReport(
        ok=render_error is None,
        error=render_error,
        content_type=probe["content_type"],
        width=probe["root_w"],
        height=probe["root_h"],
        blank_fraction=blank_fraction,
        is_blank=blank_fraction > 0.99,
        clipped=probe["clipped"],
    )


def render_diagnostics(job: Mapping[str, Any]) -> RenderReport:
    """Render a widget headlessly once and return visual + DOM diagnostics.

    ``job`` holds ``_RenderInputs`` fields. A widget's render error returns
    ``ok=False`` with ``error`` set (``summary``/``warnings`` are left for the
    caller); browser failures and timeouts raise.
    """
    inputs = _RenderInputs(**job)
    return _run_in_browser_thread(_diagnose(inputs), _call_budget(inputs.timeout))
