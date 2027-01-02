"""Headless widget rendering via Playwright for image export.

Renders MatterViz widgets in headless Chromium with the ESM bundle (which carries
its CSS) the notebook frontend uses, and captures them as PNG, JPEG, SVG or PDF. The
bundle's standalone module (``extensions/anywidget/standalone.ts``) mounts, themes,
probes and exports the widget and inspects its screenshots' pixels; this module
drives it with Playwright.

All Playwright calls run on one daemon thread with its own event loop, so sync
callers (scripts, and Jupyter kernels whose loop is already running) just block on a
future: no loop is left running in the caller's thread and no ``nest_asyncio`` is
needed. Each (bundle, DPI, fonts) combination keeps a warm page with the bundle
loaded; exports mount into it and unmount afterwards. Films (``film_widget_headless``)
mount once and step the mounted scene, the page handing over its frames in order.
"""

from __future__ import annotations

import asyncio
import atexit
import base64
import contextlib
import dataclasses
import html as html_mod
import json
import math
import os
import threading
from typing import TYPE_CHECKING, Any

from matterviz.widgets._binary import BINARY_FORMAT, json_default
from matterviz.widgets.base import _gunzip_script, _write_file


if TYPE_CHECKING:
    from collections.abc import AsyncGenerator, Callable, Coroutine, Mapping, Sequence
    from concurrent.futures import Future

    from playwright.async_api import Browser, Page, Playwright

try:
    from playwright.async_api import TimeoutError as PlaywrightTimeout

    _TIMEOUT_ERRORS: tuple[type[Exception], ...] = (TimeoutError, PlaywrightTimeout)
except ImportError:  # optional: without playwright, _get_browser raises first
    _TIMEOUT_ERRORS = (TimeoutError,)

_CAPTURE_FORMATS = ("png", "jpeg", "svg", "pdf")
_MAX_WARM_PAGES = 4  # idle warm pages kept open at once
# Seconds a mount may run past the render timeout (resize nudge, settle delays), and
# an unmount or shutdown step may take before the page or browser counts as stuck
_STEP_GRACE = 10.0
_PLAYWRIGHT_DEFAULT_TIMEOUT = 30.0  # browser launch, screenshots, PDF
_FRAME_GRACE = 5.0  # seconds one film frame may take to render, encode and hand over


@dataclasses.dataclass
class _WarmPage:
    """A page with the bundle loaded, reused by later exports with the same key."""

    # bundle, device scale factor, GPU rendering, font files
    key: tuple[str, float, bool, tuple[tuple[str, str], ...]]
    page: Page
    users: int = 0  # the export using it (0 or 1): never evicted while in use


@dataclasses.dataclass
class _BrowserThread:
    """Event loop on a daemon thread that owns Playwright, the browser and its locks."""

    loop: asyncio.AbstractEventLoop
    thread: threading.Thread
    launch_lock: asyncio.Lock = dataclasses.field(default_factory=asyncio.Lock)
    pages_lock: asyncio.Lock = dataclasses.field(default_factory=asyncio.Lock)
    playwright: Playwright | None = None
    # the software-rendering browser (False) and the GPU one films use (True)
    browsers: dict[bool, Browser] = dataclasses.field(default_factory=dict)
    # most recently used last, several per key for concurrent exports. Only touched
    # from this thread
    warm_pages: list[_WarmPage] = dataclasses.field(default_factory=list)
    exports: set[Future[Any]] = dataclasses.field(default_factory=set)  # running ones


_browser_thread: _BrowserThread | None = None
_browser_thread_lock = threading.Lock()
# Who takes the frames of the film a page is rendering (see film_widget_headless). Only
# touched from the browser thread.
_frame_sinks: dict[Page, Callable[[bytes, dict[str, Any]], None]] = {}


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


if hasattr(os, "register_at_fork"):  # absent on Windows
    os.register_at_fork(after_in_child=_reset_after_fork)


def _call_budget(timeout: float) -> float:
    """Upper bound in seconds on one export once its warm page is free: browser
    launch, page open (content + bundle load), mount, capture and unmount.
    """
    return 3 * timeout + 2 * _PLAYWRIGHT_DEFAULT_TIMEOUT + 2 * _STEP_GRACE


def _run_in_browser_thread[T](coro: Coroutine[Any, Any, T], budget: float) -> T:
    """Run ``coro`` on the browser thread and block until it finishes.

    Safe from any caller's thread, including one whose event loop is running
    (Jupyter): that loop is merely blocked, never re-entered. Waits at most
    ``budget`` seconds; on timeout or interrupt the coroutine is cancelled, which
    unmounts and retires its page.
    """
    state = _get_browser_thread()
    future = asyncio.run_coroutine_threadsafe(coro, state.loop)
    state.exports.add(future)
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
    except KeyboardInterrupt:
        # Ctrl-C reaches Playwright's driver process too and kills it: start afresh
        future.cancel()
        _shutdown_browser()
        raise
    except BaseException:
        future.cancel()
        raise
    finally:
        state.exports.discard(future)


async def _get_browser(*, gpu: bool = False) -> Browser:
    """Return the cached headless Chromium browser, launching it if needed: the one
    rendering in software (the same pixels on every machine), or with ``gpu`` the one
    rendering on the GPU where there is one (over 10x faster per film frame).
    """
    state = _get_browser_thread()
    async with state.launch_lock:
        if (browser := state.browsers.get(gpu)) is not None and browser.is_connected():
            return browser
        try:
            from playwright.async_api import async_playwright
        except ImportError:
            raise ImportError(
                "playwright is required for headless widget export.\nInstall it "
                "with:  uv pip install playwright && playwright install chromium"
            ) from None

        if state.playwright is None:
            state.playwright = await async_playwright().start()
        state.browsers[gpu] = await state.playwright.chromium.launch(
            headless=True,
            # Playwright adds --no-sandbox itself (its chromium_sandbox defaults off)
            args=[
                f"--{'enable' if gpu else 'disable'}-gpu",
                "--disable-dev-shm-usage",
                # a page keeps 16 by default, blanking a grid's first 3D panels
                "--max-active-webgl-contexts=256",
            ],
        )
        return state.browsers[gpu]


@atexit.register
def _shutdown_browser() -> None:
    """Cancel running exports, close the browser and stop its thread (atexit; safe to
    call twice).
    """
    global _browser_thread
    with _browser_thread_lock:
        state, _browser_thread = _browser_thread, None
    if state is None:
        return
    for export in list(state.exports):
        export.cancel()  # else its caller would wait out its budget

    async def close() -> None:
        """Close the browser (and with it the warm pages) and Playwright."""
        # each step on its own, so one that fails or hangs doesn't skip the rest
        for browser in state.browsers.values():
            with contextlib.suppress(Exception):
                await asyncio.wait_for(browser.close(), _STEP_GRACE)
        if state.playwright is not None:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(state.playwright.stop(), _STEP_GRACE)

    future = asyncio.run_coroutine_threadsafe(close(), state.loop)
    with contextlib.suppress(Exception):
        future.result(timeout=3 * _STEP_GRACE)
    state.loop.call_soon_threadsafe(state.loop.stop)
    state.thread.join(timeout=_STEP_GRACE)
    if not state.thread.is_alive():
        state.loop.close()


def render_options(
    fmt: str = "png",
    dpi: float = 150,
    timeout: float = 30.0,
    width: int | None = None,
    height: int | None = None,
    quality: int = 90,
    *,
    transparent: bool = False,
    gpu: bool = False,
    fonts: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """Validated headless render options, as ``_RenderInputs`` keyword arguments.

    Raises:
        ValueError: For an unsupported format, a non-positive size, dpi or timeout,
            quality outside [1, 100], or a transparent format other than PNG/SVG.
        OSError: If a font file can't be read.
    """
    options = dict(
        fmt=fmt, dpi=dpi, timeout=timeout, width=width, height=height,
        quality=quality, transparent=transparent, gpu=gpu,
    )  # fmt: skip
    font_files = []
    for family, path in (fonts or {}).items():
        with open(path, mode="rb") as file:
            font_files.append((family, _b64(file.read())))
    for name, val in dict(dpi=dpi, timeout=timeout, width=width, height=height).items():
        if val is not None and val <= 0:
            raise ValueError(f"{name} must be positive, got {val}")
    if not 1 <= quality <= 100:
        raise ValueError(f"quality must be between 1 and 100, got {quality}")
    if fmt not in _CAPTURE_FORMATS:
        raise ValueError(f"Unsupported {fmt=}, expected one of {_CAPTURE_FORMATS}")
    if transparent and fmt not in ("png", "svg"):
        raise ValueError(f"transparent export supports png and svg, got {fmt=}")
    return options | {"fonts": tuple(font_files)}


@dataclasses.dataclass(frozen=True)
class _RenderInputs:
    """One headless render job: a widget, or a grid of them, and its ``render_options``.

    Attributes:
        widgets: Traitlet values of each widget (from ``widget._frontend_state()``).
        esm_content: ESM bundle text (``matterviz.js``, its CSS included).
        fmt: ``"png"``, ``"jpeg"``, ``"svg"`` or ``"pdf"``.
        dpi: 72 times the browser's ``device_scale_factor`` (72 DPI = 1x, 36 = 0.5x).
            Applies to PNG/JPEG and canvas pixels in SVG/PDF, not to vector content.
        timeout: Max seconds to wait for the widget to render.
        width/height: Override container size in pixels.
        quality: JPEG quality (1-100), ignored for other formats.
        transparent: Transparent background, gray theme text, trimmed to the
            painted content (PNG and SVG only).
        gpu: Render in the browser that uses the GPU (see ``_get_browser``).
        fonts: Family name and base64 font file of each font to load.
        body: HTML whose ``.panel`` elements the widgets fill in order (a grid's,
            see ``WidgetGrid._markup``). Empty for a single widget.
    """

    widgets: list[dict[str, Any]]
    esm_content: str
    fmt: str
    dpi: float
    timeout: float
    width: int | None
    height: int | None
    quality: int
    transparent: bool
    gpu: bool
    fonts: tuple[tuple[str, str], ...] = ()
    body: str = ""


async def _capture_page(page: Page, inputs: _RenderInputs) -> bytes:
    """Capture the mounted widgets as ``inputs.fmt`` (png, jpeg, svg or pdf) bytes.

    In PDFs, widgets showing WebGL are images (Chromium's print pipeline can't
    see WebGL), others are vector with selectable text. That is decided from the
    rendered DOM since some widgets render SVG or canvas depending on their data.
    Transparent PNGs and SVGs are trimmed to their painted content.
    """
    fmt = inputs.fmt
    if fmt == "svg":
        result = await page.evaluate(_SVG_EXPORT_JS, [inputs.dpi, inputs.transparent])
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
        # the page finds the painted region, which a second screenshot captures
        if (clip := await page.evaluate(_PAINTED_CLIP_JS, _b64(png))) is None:
            raise RuntimeError("Transparent export captured no painted pixels")
        return await page.screenshot(
            type="png", omit_background=True, clip=clip, full_page=True
        )
    # print screenshots of 3D widgets, which Chromium embeds losslessly
    await page.evaluate(_MARK_WEBGL_JS)
    for panel in await page.locator("[data-webgl]").all():
        await panel.evaluate(_SHOW_IMAGE_JS, _b64(await panel.screenshot(type="png")))
    if (bbox := await root.bounding_box()) is None:
        raise RuntimeError("Widget root has no bounding box for PDF export")
    await page.emulate_media(media="screen")
    return await page.pdf(
        # whole px: a fraction more content than page would start a second one
        width=f"{math.ceil(bbox['width'])}px",
        height=f"{math.ceil(bbox['height'])}px",
        margin={"top": "0", "bottom": "0", "left": "0", "right": "0"},
        print_background=True,
    )


async def _open_warm_page(
    esm_content: str,
    scale_factor: float,
    gpu: bool,  # ruff: ignore[boolean-annotated-positional-parameter] (a page key)
    fonts: tuple[tuple[str, str], ...],
    wait_s: float,
) -> Page:
    """Open a page with the bundle's standalone module loaded as ``matterviz``,
    allowing ``wait_s`` seconds each for the page and the bundle to load.
    """
    page = await (await _get_browser(gpu=gpu)).new_page(
        viewport={"width": 1024, "height": 768}, device_scale_factor=scale_factor
    )
    try:
        await page.set_content(_WARM_PAGE_HTML, timeout=wait_s * 1000)
        # a film's frames arrive in order as data URLs with their cameras; the page
        # draws at most eight ahead of the one being written
        await page.expose_function(
            "matterviz_frame",
            lambda data_url, camera: _frame_sinks[page](
                base64.b64decode(data_url.partition(",")[2]), camera
            ),
        )
        load = page.evaluate(_LOAD_JS, [esm_content, fonts])
        if error := await asyncio.wait_for(load, wait_s):
            raise RuntimeError(f"Widget bundle or font failed to load: {error}")  # ruff: ignore[raise-within-try]
    except BaseException:
        with contextlib.suppress(Exception):
            await page.close()
        raise
    return page


@contextlib.asynccontextmanager
async def _mounted_widget(
    inputs: _RenderInputs,
) -> AsyncGenerator[tuple[Page, str | None]]:
    """Yield ``(page, render_error)`` with the widget mounted on a warm page.

    Each export checks out an idle page with its key or opens one, so concurrent
    exports render side by side. Idle pages beyond ``_MAX_WARM_PAGES`` close, least
    recently used first. A page whose mount errored, timed out or failed to unmount,
    or whose caller timed out or was cancelled, is retired; other errors raised by the
    caller leave it in service.
    """
    key = (inputs.esm_content, inputs.dpi / 72, inputs.gpu, inputs.fonts)
    state = _get_browser_thread()
    warm_pages = state.warm_pages
    async with state.pages_lock:
        warm = next(
            (
                old
                for old in reversed(warm_pages)
                if old.key == key and not old.users and not old.page.is_closed()
            ),
            None,
        )
        if warm is None:
            page = await _open_warm_page(*key, inputs.timeout)
            warm = _WarmPage(key, page)
        else:
            warm_pages.remove(warm)  # re-appended as most recently used
        warm_pages.append(warm)
        warm.users += 1  # no await until the try below releases it in any case
    healthy = False
    try:
        options = {
            "max_wait": int(inputs.timeout * 1000),
            "width": inputs.width,
            "height": inputs.height,
            "transparent": inputs.transparent,
            "body": inputs.body,
        }
        mount = warm.page.evaluate(
            _MOUNT_JS, [_widget_data_json(inputs.widgets), options]
        )
        render_error = await asyncio.wait_for(mount, inputs.timeout + _STEP_GRACE)
        gave_up = False
        try:
            yield warm.page, render_error
        except (*_TIMEOUT_ERRORS, asyncio.CancelledError):
            # the page may still be at work for a caller that gave up on it: a
            # film's late frames would reach the next film on it
            gave_up = True
            raise
        finally:
            await asyncio.wait_for(warm.page.evaluate(_UNMOUNT_JS), _STEP_GRACE)
            healthy = render_error is None and not gave_up
    finally:
        # release and uncache before any await, so a cancellation can't leave the
        # page checked out and no checkout picks up a page being retired
        warm.users -= 1
        if not healthy and warm in warm_pages:
            warm_pages.remove(warm)
        # close the least recently used idle pages beyond _MAX_WARM_PAGES
        idle = [old for old in warm_pages if old.users == 0]
        evicted = idle[: max(0, len(warm_pages) - _MAX_WARM_PAGES)]
        warm_pages[:] = [old for old in warm_pages if old not in evicted]
        for old in evicted if healthy else [warm, *evicted]:
            with contextlib.suppress(Exception):
                await old.page.close()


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


def film_widget_headless(
    job: Mapping[str, Any],
    film: Mapping[str, Any],
    on_frame: Callable[[bytes, dict[str, Any]], None],
) -> None:
    """Mount a widget once in headless Chromium and film its 3D scene along a camera
    path, calling ``on_frame`` (on the browser thread) with each frame's image bytes in
    order. Only the scene is filmed, without legends, panes or controls.

    Args:
        job: ``_RenderInputs`` fields; its width and height size the mounted widget.
        film: ``capture_frames`` options of the bundle's standalone module: ``video``
            (``width``, ``height``, ``fps``, ``duration_s``, optional ``background``),
            ``camera`` (a camera flight or preset), optional ``fit``, ``format`` and
            ``quality``.
        on_frame: Receives one frame's PNG or JPEG bytes and its camera (the bundle's
            ``FrameCamera``). Up to eight frames wait while it runs.

    Raises:
        RuntimeError: If the widget fails to render, has no 3D scene, the film options
            are invalid or ``on_frame`` raises (chained as the cause).
        TimeoutError: If the widget or a frame does not render in time.
    """
    inputs = _RenderInputs(**job)
    video = film["video"]
    # as plan_movie counts them: JS Math.round rounds halves up, Python's round to even
    n_frames = max(1, math.floor(video["duration_s"] * video["fps"] + 0.5))
    wait_s = inputs.timeout + n_frames * _FRAME_GRACE
    failure: Exception | None = None

    def sink(frame: bytes, camera: dict[str, Any]) -> None:
        """Hand over one frame, keeping the receiver's exception for the caller. Frames
        already on their way when one fails are dropped.
        """
        nonlocal failure
        if failure:
            return
        try:
            on_frame(frame, camera)
        except Exception as exc:
            failure = exc
            raise

    async def send_frames(page: Page) -> None:
        """Let the mounted page render and send every frame."""
        _frame_sinks[page] = sink
        try:
            error = await asyncio.wait_for(
                page.evaluate(_FRAMES_JS, dict(film)), wait_s
            )
        finally:
            del _frame_sinks[page]
        if error:
            raise RuntimeError(f"Widget filming failed: {error}") from failure

    async def run() -> None:
        """Mount the widget and film it."""
        try:
            async with _mounted_widget(inputs) as (page, render_error):
                if render_error:
                    raise RuntimeError(f"Widget render failed: {render_error}")
                await send_frames(page)
        except _TIMEOUT_ERRORS as exc:
            raise TimeoutError(
                f"Widget did not finish filming {n_frames} frames in time"
            ) from exc

    _run_in_browser_thread(run(), _call_budget(inputs.timeout) + wait_s)


def _widget_data_json(
    widget_data: Mapping[str, Any] | Sequence[Mapping[str, Any]],
    *,
    allow_nan: bool = False,
) -> str:
    """Widget data as JSON safe to embed in a ``<script>``, with binary arrays
    base64-encoded for the bundle's standalone mount (see ``json_default``). Every
    ``<`` is unicode-escaped: besides ``</script>``, a ``<!--<script>`` in a label puts
    the HTML parser in a state where the real closing tag doesn't end the script.

    Raises:
        TypeError: For any other non-JSON value, instead of stringifying it.
    """
    return json.dumps(widget_data, default=json_default, allow_nan=allow_nan).replace(
        "<", r"\u003c"
    )


def _binary_payload(widget_data: Mapping[str, Any]) -> tuple[bytes, int, str] | None:
    """Pack buffers and metadata, returning bytes, original JSON size and mount code."""
    state = dict(widget_data)
    buffers: list[memoryview] = []
    targets = []
    size = extra = 0

    def store(data: Any) -> str | tuple[int, int]:
        nonlocal size, extra
        if isinstance(data, str):
            return data  # Already base64
        buf = memoryview(data)
        ref = (size, buf.nbytes)
        # Length of the quoted base64 this reference replaces, minus the reference.
        extra += 4 * ((buf.nbytes + 2) // 3) + 2 - len(json.dumps(ref))
        buffers.append(buf)
        size += buf.nbytes
        return ref

    # Only emit paths built from these fixed trait names and integer indices.
    for key in ("volumetric_data", "trajectory", "series", "structures"):
        field = state.get(key)
        if field is None:
            continue
        many = isinstance(field, list)
        entries = field.copy() if many else [field]
        for idx, entry in enumerate(entries):
            if not isinstance(entry, dict) or entry.get("format") != BINARY_FORMAT:
                continue
            arrays = {
                name: spec | {"data": store(spec["data"])}
                for name, spec in entry["arrays"].items()
            }
            entries[idx] = entry | {"arrays": arrays}
            targets.append(f"state.{key}[{idx}]" if many else f"state.{key}")
        state[key] = entries if many else entries[0]
    if size < 48 * 1024:
        return None

    # Compress metadata too. A large structure can dwarf its fields.
    meta = _widget_data_json(state)
    mount = f"""\
const state = JSON.parse(new TextDecoder().decode(bytes.subarray({size})))
for (const entry of [{",".join(targets)}])
  for (const spec of Object.values(entry.arrays))
    if (Array.isArray(spec.data)) spec.data = new DataView(bytes.buffer, ...spec.data)
mount(el, state)"""
    return b"".join([*buffers, meta.encode()]), len(meta) + extra, mount


def _mount_script(widget_data: Mapping[str, Any]) -> str:
    """Compress only when the complete script beats the literal."""

    def literal(data: str) -> str:
        # JS object literals treat this name as a prototype unless the key is computed.
        data = data.replace('"__proto__":', '["__proto__"]:')
        return f"mount(el, {data});"

    try:
        binary = _binary_payload(widget_data)
        data = "" if binary else _widget_data_json(widget_data)
    except ValueError:
        # JS literals support NaN and Infinity, JSON.parse does not.
        return literal(_widget_data_json(widget_data, allow_nan=True))

    if binary:
        raw, plain_size, mount = binary
    elif len(data) >= 64 * 1024:
        raw, plain_size = data.encode(), len(data)
        mount = "mount(el, JSON.parse(new TextDecoder().decode(bytes)));"
    else:
        return literal(data)

    # Keep one gzip dictionary for repetitive JSON. Release bytes after mounting.
    script = _gunzip_script(
        raw,
        "await (async () => {",
        f"{mount}\n}})()",
        parallel=bool(binary),
        limit=plain_size + len("mount(el, );"),
    )
    del raw, binary  # Free the packed copy before encoding a literal.
    return script or literal(data or _widget_data_json(widget_data))


# Calls into the bundle's standalone module (extensions/anywidget/standalone.ts), which
# the warm page loads as window.matterviz. Loading, mounting and SVG export return their
# errors as data, so Playwright needn't translate them. Screenshots go to the page as
# base64 PNGs for the pixel inspection.
_LOAD_JS = """async ([source, fonts]) => {
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  try {
    window.matterviz = await (await import(url)).standalone();
    await matterviz.load_fonts(fonts);
  }
  catch (err) { return String(err); }
}"""
_MOUNT_JS = "([traits, options]) => matterviz.capture(JSON.parse(traits), options)"
_UNMOUNT_JS = "() => matterviz.unmount()"
_MARK_WEBGL_JS = "() => matterviz.mark_webgl()"
_SHOW_IMAGE_JS = "(panel, png) => matterviz.show_image(panel, png)"
_SVG_EXPORT_JS = "([dpi, trim]) => matterviz.capture_svg(dpi, trim)"
_FRAMES_JS = "(film) => matterviz.capture_frames(film)"
_PAINTED_CLIP_JS = "(png) => matterviz.painted_clip(png)"


def _b64(data: bytes) -> str:
    """ASCII base64 of ``data``, e.g. to pass a PNG into the page."""
    return base64.b64encode(data).decode()


def _html_page(head: str, style: str = "", *script: str, body: str = "") -> str:
    """Build the page in one join so inline exports never copy the full loader twice."""
    prefix = f"""\
<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="color-scheme" content="light dark">{head}
</head><body style="margin: 0; padding: 0; font-family: system-ui, sans-serif;">
<div id="widget-root" style="{style}">{body}</div>"""
    if script:
        # classic, since a module script would rule out the loader's import map
        script = ("\n<script>\n(async () => {\n", *script, "\n})()\n</script>")
    return "".join((prefix, *script, "\n</body></html>"))


# WidgetGrid's markup (nested grids included): the titles of a row are equally tall, its
# panels too
_GRID_CSS = (
    ".grid {display:grid;gap:8px;height:100%;min-height:0}"
    ".grid > figure {display:grid;grid-row:span 2;grid-template-rows:subgrid;"
    "margin:0;min-width:0;min-height:0;row-gap:0}"
    "figure > .grid:only-child {grid-row:1 / -1}"
    "figcaption {overflow-wrap:anywhere} .panel {min-width:0}"
    ".matterviz-widget > * {box-sizing:border-box}"
)

# the bundle caps a mounted widget at its parent's width (inline max-width: 100%), here
# the 1024px page: exports keep their requested width
_WARM_PAGE_HTML = _html_page(
    f"<style>#widget-root {{ max-width: none !important }} {_GRID_CSS}"
    # a grid without a height gives each panel 300 px, one with a height divides it
    ".panel { min-height: 300px } #widget-root:not([style*='height: auto']) .panel "
    "{ min-height: 0 }"
    # a static periodic table enlarges no tile plot: its color bar takes the space
    ".tile-zoom { display: none } .tile-zoom ~ .colorbar { grid-column: span 2 }"
    "</style>"
)


def build_interactive_html(
    states: Sequence[Mapping[str, Any]],
    *,
    filename: str | None,
    loader: str,
    title: str = "MatterViz",
    body: str = "",
) -> str:
    """Mount a single widget, or those of a grid (in the ``.panel`` elements of its
    markup, ``body``), with one shared viewer.
    """
    head = (
        '\n<meta name="viewport" content="width=device-width, initial-scale=1">'
        f"\n<title>{html_mod.escape(title)}</title>"
    )
    script = [
        loader,
        "\nconst { mount } = await bundle.standalone();\n",
        'const root = document.getElementById("widget-root");\n',
    ]
    style = ""
    if body:
        head += (
            f"<style>{_GRID_CSS}@media (width < 640px) {{ .grid {{ "
            "grid-template:none / 1fr !important } }</style>"
        )
    elif not states[0].get("css"):
        style = "width: 100%; height: 600px;"
    for idx, state in enumerate(states):
        target = f'root.querySelectorAll(".panel")[{idx}]' if body else "root"
        script += (f"{{\nconst el = {target};\n", _mount_script(state), "\n}\n")
    html = _html_page(head, style, *script, body=body)
    if filename:
        _write_file(filename, html)
    return html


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
