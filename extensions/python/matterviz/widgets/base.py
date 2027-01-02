"""MatterVizWidget base class with image/HTML/JSON export, and loading of the
MatterViz bundle from its CDN, the disk cache or ``MATTERVIZ_ANYWIDGET_DIR``.
"""

from __future__ import annotations

import base64
import gzip
import inspect
import json
import math
import numbers
import os
import re
import shutil
import subprocess  # ruff: ignore[suspicious-subprocess-import] (runs FFmpeg)
import unicodedata
import urllib.request
import uuid
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import lru_cache, partial
from typing import TYPE_CHECKING, Any, ClassVar

import numpy as np
import traitlets as tl
from anywidget import AnyWidget

from matterviz.widgets._normalize import normalize_plot_series
from matterviz.widgets._traits import optional_trait, validator


if TYPE_CHECKING:
    from collections.abc import Callable, Mapping, Sequence
    from typing import Literal

    from numpy.typing import ArrayLike

    from matterviz.widgets.grid import WidgetGrid


# Bundle matching the Python traits (test_js_prop_parity.py). publish.yml stamps the
# release version into wheels, which then load that npm release from jsDelivr. In the
# repo it is "main": the source of a checkout (see _bundle_dir).
MATTERVIZ_ANYWIDGET_VERSION = "main"
# where `vp run build:anywidget` puts the bundle of the checkout this file is in
_CHECKOUT_BUILD = os.path.normpath(f"{__file__}/../../../../anywidget/build")
_NPM_CDN = "https://cdn.jsdelivr.net/npm"
# matterviz's gh-pages workflow deploys main's bundle here on every push to main
_ANYWIDGET_MAIN_URL = "https://matterviz.org/anywidget"
_CACHE_ROOT = "~/.cache/matterviz"
# (mtime of a local file else None, text) of the bundle files read, by source
_asset_texts: dict[str, tuple[int | None, str]] = {}


def _is_url(src: str) -> bool:
    """Whether an asset source is an HTTP(S) URL rather than a local path."""
    return src.startswith(("http://", "https://"))


def _bundle_dir() -> str:
    """Local dir or URL of the ``matterviz-anywidget`` ``build/`` new widgets load.

    The ``MATTERVIZ_ANYWIDGET_DIR`` env var if set: a local build, or a URL serving
    a copy of ``build/`` (a self-hosted mirror, another release on a CDN). Else a
    release loads its own npm release from jsDelivr. Unreleased source
    (``MATTERVIZ_ANYWIDGET_VERSION`` ``"main"``) loads the bundle built from it: the
    build of the checkout it runs from if there is one, else (installed from git)
    the bundle matterviz main deploys on its docs site. Both hosts serve with CORS
    and a JavaScript MIME type, which cross-origin ``import()`` (notebooks,
    ``to_html`` pages) needs of a custom URL too. A bundle that doesn't read a
    widget's traits says so in place of the widget.
    """
    env_dir = os.path.expanduser(os.environ.get("MATTERVIZ_ANYWIDGET_DIR", ""))
    if bundle_dir := env_dir.rstrip("/"):
        return bundle_dir
    if MATTERVIZ_ANYWIDGET_VERSION != "main":
        return f"{_NPM_CDN}/matterviz-anywidget@{MATTERVIZ_ANYWIDGET_VERSION}/build"
    if os.path.isfile(f"{_CHECKOUT_BUILD}/matterviz.js"):
        return _CHECKOUT_BUILD
    return _ANYWIDGET_MAIN_URL


def _download_asset(url: str) -> str:
    """Text at a bundle file URL. The stamped npm release never changes, so its
    files are kept in ``~/.cache/matterviz/matterviz-anywidget@<version>/``; main's
    bundle changes with every matterviz deploy (as may a custom URL's) and is never
    written to disk.
    """
    cache_path = None
    if url.startswith(f"{_NPM_CDN}/matterviz-anywidget@{MATTERVIZ_ANYWIDGET_VERSION}/"):
        cache_path = os.path.expanduser(_CACHE_ROOT + url.removeprefix(_NPM_CDN))
        if os.path.isfile(cache_path):
            with open(cache_path, encoding="utf-8") as file:
                return file.read()
    try:
        # timeout so a stalled connection fails fast instead of hanging
        with urllib.request.urlopen(url, timeout=30) as response:  # ruff: ignore[suspicious-url-open-usage]
            content = response.read().decode("utf-8")
    except Exception as exc:
        raise FileNotFoundError(
            f"Could not load {url}. Check connectivity and that this "
            "matterviz-anywidget version is on npm, or point MATTERVIZ_ANYWIDGET_DIR "
            "at a local build dir or a URL serving one."
        ) from exc
    if cache_path:
        # Write to a temp file and atomically rename so an interrupted write never
        # leaves a partial file that later cache-hits and serves a broken bundle.
        tmp_path = f"{cache_path}.{os.getpid()}.tmp"
        try:
            _write_file(tmp_path, content)
            os.replace(tmp_path, cache_path)
        except Exception:
            if os.path.isfile(tmp_path):
                os.unlink(tmp_path)
            raise
    return content


def fetch_widget_asset(filename: str, bundle_dir: str | None = None) -> str:
    """Text of a ``matterviz-anywidget`` ``build/`` file, e.g. ``matterviz.js``, in
    ``bundle_dir`` (default: ``_bundle_dir()``). Read once per process, a local
    file once per modification, so a rebuild loads afresh.

    Raises:
        FileNotFoundError: If a local dir lacks the file (e.g. a mistyped or unbuilt
            ``MATTERVIZ_ANYWIDGET_DIR``) or the download fails.
    """
    source = f"{bundle_dir or _bundle_dir()}/{filename}"
    if is_url := _is_url(source):
        mtime = None
    elif os.path.isfile(source):
        mtime = os.stat(source).st_mtime_ns
    else:
        raise FileNotFoundError(f"MATTERVIZ_ANYWIDGET_DIR has no {filename}: {source}")
    if (cached := _asset_texts.get(source)) is None or cached[0] != mtime:
        if is_url:
            text = _download_asset(source)
        else:
            with open(source, encoding="utf-8") as file:
                text = file.read()
        cached = _asset_texts[source] = (mtime, text)
    return cached[1]


def _write_file(path: str, content: str | bytes) -> None:
    """Write text (UTF-8) or bytes to path, creating parent dirs."""
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "wb") as file:
        file.write(content.encode() if isinstance(content, str) else content)


def static_png_bundle(
    widget: MatterVizWidget | WidgetGrid, **img_kwargs: Any
) -> dict[str, str]:
    """MIME bundle of the widget or grid as a base64 PNG (img_kwargs go to to_img, e.g.
    width, dpi) plus a plain-text fallback.
    """
    png = base64.b64encode(widget.to_img(fmt="png", **img_kwargs)).decode("ascii")
    return {"image/png": png, "text/plain": f"<{type(widget).__name__}>"}


def export_image(
    widget: MatterVizWidget | WidgetGrid,
    filename: str | None,
    fmt: str | None,
    **options: Any,
) -> bytes:
    """Render a widget or grid with ``render_options``, in ``fmt``, else the format of
    the file name's extension, else PNG, and write the image to ``filename`` if set.
    """
    from matterviz.widgets._headless import render_widgets_headless

    if fmt is None and filename:
        ext = os.path.splitext(filename)[1].lower().lstrip(".")
        if not ext:
            raise ValueError(
                f"Cannot infer format from {filename=!r} "
                "(no extension). Pass fmt= explicitly."
            )
        fmt = {"jpg": "jpeg"}.get(ext, ext)
    (image,) = render_widgets_headless(
        [widget._render_job(fmt=fmt or "png", **options)]
    )
    if filename:
        _write_file(filename, image)
    return image


# Local widgets sync a gzipped bundle loaded from a blob.
# `marimo export html` imports _esm from a data URL, where the uncompressed
# bundle takes Chromium about 10 GB and crashes the tab.
def _gunzip_script(
    raw: bytes,
    before: str,
    after: str,
    *,
    level: int = 1,
    parallel: bool = True,
    limit: float = math.inf,
) -> str:
    """Insert a decoder defining ``bytes`` between two JS fragments, in one join."""
    workers = 8 if parallel else 1
    chunk = max(96 * 1024, math.ceil(len(raw) / workers))
    compress = partial(gzip.compress, compresslevel=level, mtime=0)
    if len(raw) <= chunk:
        packed = [compress(raw)]
    else:
        view = memoryview(raw)
        parts = (view[pos : pos + chunk] for pos in range(0, len(raw), chunk))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            packed = list(pool.map(compress, parts))

    start = f"{before}\nconst bytes = new Uint8Array({len(raw)})\nawait Promise.all(["
    decode = f"""].map(async (text, idx) => {{
  const binary = atob(text)
  const packed = new Uint8Array(binary.length)
  for (let pos = 0; pos < binary.length; pos++) packed[pos] = binary.charCodeAt(pos)
  const gunzip = new DecompressionStream("gzip")
  const unpacked = new Blob([packed]).stream().pipeThrough(gunzip)
  bytes.set(new Uint8Array(await new Response(unpacked).arrayBuffer()), idx * {chunk})
}}))
{after}"""
    # Each padded base64 chunk adds two quotes and a comma.
    size = sum(4 * ((len(part) + 2) // 3) + 3 for part in packed)
    if len(start) + size + len(decode) >= limit:
        return ""
    chunks = [f'"{base64.b64encode(part).decode()}",' for part in packed]
    return "".join((start, *chunks, decode))


@lru_cache(maxsize=1)
def _local_bundle_esm(text: str) -> str:
    """The same text for the same bundle, which marimo then serves as one file."""
    # A module-level bytes binding retains the full viewer after import.
    return _gunzip_script(
        text.encode(),
        "const bundle = await (async () => {",
        """\
const esm_url = URL.createObjectURL(new Blob([bytes], { type: "text/javascript" }))
try { return await import(esm_url) }
finally { URL.revokeObjectURL(esm_url) }
})()
export default bundle.default
""",
        level=6,
    )


@lru_cache(maxsize=4)
def _inline_viewer(names: tuple[str, ...], texts: tuple[str, ...]) -> str:
    """Loader of a page embedding these files of the split build, for a classic script:
    some browsers take no import map once a module script ran.
    """
    # blob: modules can't import each other by relative path, but by mapped names. Other
    # "./*.js" strings aren't files, like the import name moyo's WebAssembly looks up.
    files = "|".join(map(re.escape, names))
    own = re.compile(rf"""(["'`])\./(?=(?:{files})\1)""")
    chunks = {
        f"matterviz/{name}": own.sub(r"\1matterviz/", text)
        for name, text in zip(names, texts, strict=True)
    }
    return _gunzip_script(
        json.dumps(chunks).encode(),
        "const imports = await (async () => {",
        """\
const chunks = Object.entries(JSON.parse(new TextDecoder().decode(bytes)))
return Object.fromEntries(chunks.map(([name, text]) =>
  [name, URL.createObjectURL(new Blob([text], { type: "text/javascript" }))]))
})()
const import_map = document.createElement("script")
import_map.type = "importmap"
import_map.textContent = JSON.stringify({ imports })
document.head.append(import_map)
const bundle = await import("matterviz/matterviz.js")
""",
        level=6,
    )


def html_loader(
    widgets: Sequence[MatterVizWidget], *, inline: bool, esm_url: str | None
) -> str:
    """Script defining a page's ``bundle``: the viewer by URL or, for local builds and
    offline exports, the parts of it these widgets can load.
    """
    if inline and esm_url is not None:
        raise ValueError("pass either inline=True or esm_url=..., not both")
    bundle_dir = widgets[0]._bundle_dir
    if not inline and esm_url is None and _is_url(bundle_dir):
        esm_url = widgets[0]._esm
    if esm_url is not None:
        url = json.dumps(esm_url).replace("<", r"\u003c")
        return f"const esm_url = {url};\nconst bundle = await import(esm_url);"

    def fetch(name: str) -> str:
        return fetch_widget_asset(f"split/{name}", bundle_dir)

    chunks = json.loads(fetch("widget-chunks.json"))
    names = sorted({name for wid in widgets for name in chunks[wid.widget_type]})
    with ThreadPoolExecutor(max_workers=16) as pool:  # many small downloads
        return _inline_viewer(tuple(names), tuple(pool.map(fetch, names)))


def _is_transparent(color: str | None) -> bool:
    """Whether a CSS color is the keyword ``transparent`` (case-insensitive)."""
    return color is not None and color.strip().lower() == "transparent"


@dataclass(frozen=True, eq=False)  # its array fields compare elementwise
class FrameCamera:
    """The camera that filmed a frame of ``to_frames``, in the widget's own coordinates:
    a structure's Cartesian Å, also when the ``rotation`` trait turns the view.

    Attributes:
        position: Where the camera is.
        direction: Unit vector it looks along.
        up: Unit vector pointing up the frame.
        projection: ``"perspective"`` or ``"orthographic"``.
        fov: Vertical field of view in degrees (0 for orthographic cameras).
        zoom: The camera's zoom factor.
        view_matrix: 4x4 matrix taking a point to the camera's space.
        projection_matrix: 4x4 matrix taking the camera's space to clip space (with any
            pan of the view).
        width: Frame width in px.
        height: Frame height in px.
    """

    position: np.ndarray
    direction: np.ndarray
    up: np.ndarray
    projection: Literal["perspective", "orthographic"]
    fov: float
    zoom: float
    view_matrix: np.ndarray
    projection_matrix: np.ndarray
    width: int
    height: int

    def project(self, points: ArrayLike) -> tuple[np.ndarray, np.ndarray]:
        """Where points land in the frame, e.g. to draw labels or arrows over it.

        Args:
            points: Positions in the widget's coordinates, shape (3,) or (n, 3).

        Returns:
            Pixel coordinates from the frame's top-left corner, x right and y down, of
            shape (n, 2), and the pixels per unit length (Å) at each point, of shape
            (n,), e.g. to size a ring around an atom (the same everywhere for
            orthographic cameras). Both are NaN for points behind a perspective
            camera.
        """
        xyz = np.atleast_2d(np.asarray(points, dtype=float))
        homogeneous = np.column_stack([xyz, np.ones(len(xyz))])
        clip = homogeneous @ self.view_matrix.T @ self.projection_matrix.T
        weight = np.where(clip[:, 3] > 0, clip[:, 3], np.nan)  # NaN behind the camera
        pixels = np.column_stack(
            [
                (1 + clip[:, 0] / weight) * self.width / 2,
                (1 - clip[:, 1] / weight) * self.height / 2,
            ]
        )
        return pixels, self.projection_matrix[1, 1] * self.height / 2 / weight


@dataclass(frozen=True)
class FilmFrame:
    """A frame ``to_frames`` wrote: its image file and the camera that filmed it."""

    path: str
    camera: FrameCamera


class MatterVizWidget(AnyWidget):
    """Base widget class that lazily loads and caches MatterViz widget assets."""

    _esm: str
    # the _bundle_dir() at construction and its bundle text for headless rendering
    # and inline HTML export, loaded on first use: both kept, so a widget exports the
    # bundle it synced whatever MATTERVIZ_ANYWIDGET_DIR is by then
    _bundle_dir: str
    _esm_text: str | None
    # every other synced trait is generated per widget from the bundle's schema
    # (_schema_traits.py), so a widget has exactly the traits its component reads:
    # e.g. no show_controls without a controls pane
    widget_type = optional_trait(tl.Unicode)
    # This widget's public synced traits, which the anywidget model can't enumerate.
    # The bundle's render() checks them against what its widget spec reads, so a
    # bundle older than this package names the traits it would silently drop.
    _synced_keys = tl.List(tl.Unicode(), read_only=True).tag(sync=True)
    # written by the bundle, read through render_error
    _render_error = tl.Unicode(None, allow_none=True).tag(sync=True)
    # Dict/List/Union traits whose @validator converts numpy values itself (e.g.
    # series to binary buffers) instead of the JSON normalization others get first,
    # unioned along the MRO
    _raw_json_traits: ClassVar[frozenset[str]] = frozenset()
    # Traits the constructor takes positionally, in order, e.g. ScatterPlotWidget's
    # series. Those not passed are set to None, which runs their validators.
    _positional_traits: ClassVar[tuple[str, ...]] = ()

    def __init_subclass__(cls, **kwargs: Any) -> None:
        """Check that ``_positional_traits`` are traits and, for classes using this
        ``__init__``, expose them in ``inspect.signature``.
        """
        super().__init_subclass__(**kwargs)
        names, param = cls._positional_traits, inspect.Parameter
        # traits aren't set up yet (no class_trait_names()), but class access
        # returns their TraitType descriptors
        if not all(isinstance(getattr(cls, nm, None), tl.TraitType) for nm in names):
            raise TypeError(f"{cls.__name__}._positional_traits {names} must be traits")
        # None lets inspect read a custom __init__ instead of an inherited signature
        cls.__signature__ = None
        if cls.__init__ is MatterVizWidget.__init__:
            kind = param.POSITIONAL_OR_KEYWORD
            cls.__signature__ = inspect.Signature(
                [
                    *(param(name, kind, default=None) for name in names),
                    param("kwargs", param.VAR_KEYWORD),
                ]
            )

    @property
    def render_error(self) -> str | None:
        """The error a notebook shows in place of this widget, else None (also
        before any frontend displayed it). Some inputs only the browser can check,
        e.g. a DOS ``project`` needs site projections and neutron XRD a wavelength.
        ``to_img`` raises the same error.
        """
        return self._render_error

    @tl.default("_synced_keys")
    def _default_synced_keys(self) -> list[str]:
        """Public synced trait names of this widget class."""
        return type(self).public_trait_names()

    @classmethod
    def public_trait_names(cls) -> list[str]:
        """Sorted names of the synced traits MatterViz widget classes declare, i.e.
        the props the frontend reads. Leaves out private traits and those inherited
        from anywidget/ipywidgets (``layout``, ``_model_name``, ...).
        """
        matterviz_classes = cls.__mro__[: cls.__mro__.index(MatterVizWidget) + 1]
        return sorted(
            name
            for name, trait in cls.class_traits(sync=True).items()
            if not name.startswith("_") and trait.this_class in matterviz_classes
        )

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        """Initialize with lazy-loaded widget assets.

        Args:
            *args: Values of the class's ``_positional_traits``, in order.
            **kwargs: Widget traits, passed through to AnyWidget.

        Raises:
            TypeError: For more positional args than ``_positional_traits``, a trait
                passed both ways, or kwargs that aren't traits of this widget (typos
                or unsupported options would otherwise be silently dropped).
        """
        names, cls_name = type(self)._positional_traits, type(self).__name__
        if len(args) > len(names):
            raise TypeError(f"{cls_name} takes positional {names}, got {len(args)}")
        if twice := sorted(kwargs.keys() & set(names[: len(args)])):
            raise TypeError(f"{cls_name} got {twice} positionally and as keywords")
        kwargs = dict.fromkeys(names) | dict(zip(names, args, strict=False)) | kwargs
        # this widget's own traits plus ipywidgets' layout and model_id. Its other
        # inherited traits are no options: tooltip is ignored, _model_name breaks
        options = {*type(self).public_trait_names(), "layout", "model_id"}
        if unknown := kwargs.keys() - options:
            raise TypeError(f"Unknown {cls_name} options: {sorted(unknown)}")
        self._bundle_dir = _bundle_dir()
        self._esm_text = None
        # A remote bundle syncs as the URL of its code-split entry, whose chunks load
        # per component (~0.8 MB for a 2D plot vs ~5.4 MB), and which anywidget
        # imports: construction fetches nothing (works offline) and saved notebooks
        # carry a short URL per widget, not a bundle copy
        self._esm = (
            f"{self._bundle_dir}/split/matterviz.js"
            if _is_url(self._bundle_dir)
            else _local_bundle_esm(self._resolve_esm())
        )

        super().__init__(**kwargs)

    def __setattr__(self, name: str, value: Any) -> None:
        """Set a trait, class or private attribute.

        Raises:
            AttributeError: For other names, e.g. typos, which no frontend reads.
        """
        if not name.startswith("_") and not hasattr(type(self), name):
            raise AttributeError(f"Unknown {type(self).__name__} option: {name!r}")
        super().__setattr__(name, value)

    def _repr_mimebundle_(
        self, **kwargs: Any
    ) -> tuple[dict[str, Any], dict[str, Any]] | None:
        """Notebook display: the live widget, or with the ``MATTERVIZ_STATIC`` env var
        set a PNG rendered in headless Chromium, for executed notebooks viewed
        without a widget frontend (GitHub, nbconvert HTML on the docs site).
        """
        if os.environ.get("MATTERVIZ_STATIC"):
            return static_png_bundle(self), {}
        return super()._repr_mimebundle_(**kwargs)

    def show(self) -> None:
        """Display this widget in notebook environments (a static PNG when
        ``MATTERVIZ_STATIC`` is set). Returns None, so as a cell's last expression
        Jupyter doesn't display a second copy.
        """
        from IPython.display import display as ipython_display

        ipython_display(self)

    def to_dict(self) -> dict[str, Any]:
        """Return all public synced traitlet values as a plain dict."""
        return {name: getattr(self, name) for name in self.public_trait_names()}

    def to_json(self, filename: str | None = None) -> str:
        """This widget's public synced traits as JSON (binary array buffers
        base64-encoded), which ``from_json`` turns back into an equal widget.

        Args:
            filename: Optional path to also write the JSON to (parent dirs created).

        Returns:
            The JSON text.
        """
        from matterviz.widgets._binary import json_default

        text = json.dumps(self.to_dict(), default=json_default)
        if filename:
            _write_file(filename, text)
        return text

    def _frontend_state(self) -> dict[str, Any]:
        """``to_dict()`` plus ``_synced_keys``: the model a headless or exported
        render hands the bundle, which checks the keys like a live one.
        """
        return {**self.to_dict(), "_synced_keys": self._synced_keys}

    def to_img(
        self,
        filename: str | None = None,
        fmt: Literal["png", "jpeg", "svg", "pdf"] | None = None,
        dpi: int = 150,
        timeout: float = 30.0,
        width: int | None = None,
        height: int | None = None,
        quality: int = 90,
        *,
        transparent: bool = False,
        gpu: bool = False,
        fonts: Mapping[str, str] | None = None,
    ) -> bytes:
        """Capture the widget as image bytes in headless Chromium (a browser reused
        across calls; no notebook frontend needed). Requires ``playwright``
        (``uv pip install playwright && playwright install chromium``).

        SVG export is only available for 2D widgets: canvas layers inside the chart
        (e.g. scatter markers with ``marker_renderer="canvas"``, the default above
        1000 points) are embedded as PNG ``<image>`` elements. PDFs are vector with
        selectable text, except WebGL widgets (Structure, Trajectory, ...), which
        get a rasterized PDF and have no SVG.

        Args:
            filename: Optional file path to write the image to. Without ``fmt``,
                its extension sets the format (``.jpg`` and ``.jpeg`` are JPEG).
            fmt: ``"png"`` (default), ``"jpeg"``, ``"svg"`` or ``"pdf"``.
            dpi: Device scale factor of the browser (72 = 1x, 144 = 2x) for
                PNG/JPEG and canvas pixels in SVG/PDF exports.
            timeout: Seconds allowed per render step (mount, paint, capture). The
                whole call raises ``TimeoutError`` after a few times this.
            width: Container width in px, overriding the widget's ``css``
                (default: the css's width or 800).
            height: Container height in px, overriding the widget's ``css``
                (default: the css's height or 600).
            quality: JPEG compression quality (1-100).
            transparent: PNG or SVG without backgrounds, with theme text in a mid
                gray and trimmed to the painted content, so the image reads on light
                and dark pages alike (e.g. READMEs).
            gpu: Render on the GPU where the machine has one: a 3D widget takes about
                0.2 s instead of 0.9 s, most of which the software renderer spends
                compiling shaders. The default renders in software, with the same
                pixels on every machine.
            fonts: Font files by the family name the widget's ``css`` or its plot's
                font settings use, e.g. ``fonts={"Inter": "Inter.woff2"}`` with
                ``css="font-family: Inter"``. SVG and PDF files embed them.

        Raises:
            ValueError: For an unsupported format or invalid render options.
            OSError: If a font file can't be read.
            TimeoutError: If the widget does not finish rendering in time.
            RuntimeError: If the widget fails to render or has no SVG form.
            ImportError: If ``playwright`` is not installed.
        """
        return export_image(
            self, filename, fmt, dpi=dpi, timeout=timeout, width=width, height=height,
            quality=quality, transparent=transparent, gpu=gpu, fonts=fonts,
        )  # fmt: skip

    def to_frames(
        self,
        directory: str,
        *,
        duration: float = 3.0,
        fps: float = 30,
        width: int = 1920,
        height: int = 1080,
        camera: Mapping[str, Any] | None = None,
        fit: float | None = None,
        background: str | None = None,
        fmt: Literal["png", "jpeg"] = "jpeg",
        quality: int = 90,
        gpu: bool = True,
        timeout: float = 30.0,
    ) -> list[FilmFrame]:
        """Film the widget's 3D scene along a camera path in headless Chromium and
        write its frames as ``frame_00000.jpg``, ``frame_00001.jpg``, ... (or ``.png``)
        to ``directory``, overwriting frames of those names. The widget mounts once, so
        a frame costs far less than a ``to_img`` call. Only the scene is filmed, without
        legends, panes or controls. Each frame comes with the camera that filmed it,
        whose ``project`` places points of the scene in the frame. A trajectory holds
        its current step. Requires ``playwright`` (see ``to_img``).

        Args:
            directory: Folder the frames are written to (created if missing).
            duration: Length of the film in seconds: ``duration * fps`` frames,
                rounded half up.
            fps: Frames per second.
            width: Frame width in px (even).
            height: Frame height in px (even).
            camera: The camera's path, starting from the view the widget's camera
                traits give (``camera_direction``, ``camera_position``, ...):
                ``{"preset": "turntable", "turns": 1, "up": [0, 1, 0]}`` (the default)
                turns that view about ``up`` through the camera target (negative
                ``turns`` reverse it, 0 holds the view), ``{"preset": "orbit",
                "turns": 1, "elevation_deg": 25, "azimuth_deg": 35, "up": [0, 1, 0]}``
                circles the target from those angles (both take a ``distance_scale``,
                and their frames split the turns evenly, the last one a step short of
                the end, so whole turns loop), and a camera flight ``{"interpolation":
                "smooth" | "linear", "keyframes": [{"time", "position", "target",
                "quaternion", "projection", "zoom", "fov", "pan"}, ...]}`` is followed
                as is, its times stretched to ``duration``. Paths are in the viewer's
                coordinates, frame cameras in the widget's own: they differ where the
                ``rotation`` trait turns the view.
            fit: Scale every pose's distance from its target (zoom for orthographic
                cameras) by one factor, so that the scene's farthest drawn pixel from
                the frame's center, over the whole film, lies this share (0-1], at most
                0.98, of the way to the frame's edge. Measured on the scene as it is at
                the first frame. Pass it or a preset's ``distance_scale``, not both.
            background: CSS color behind the scene, blended over what ``to_img``
                shows there (the widget's background over the page's), so frames are
                opaque. ``"transparent"`` keeps PNG frames transparent instead (JPEGs
                have no alpha to keep it in).
            fmt: ``"jpeg"`` (default) or ``"png"``.
            quality: JPEG compression quality (1-100).
            gpu: Render on the GPU where the machine has one, over 10x faster per
                frame than the software renderer ``to_img`` uses. ``False`` renders
                in software, with the same pixels on every machine.
            timeout: Seconds allowed to mount the widget, plus a few per frame.

        Returns:
            The frames in order: each one's path and camera.

        Raises:
            ValueError: For invalid render options.
            RuntimeError: If the widget fails to render, has no 3D scene, or the
                camera or video settings are invalid.
            TimeoutError: If the widget or a frame does not render in time.
            ImportError: If ``playwright`` is not installed.
        """
        ext = {"jpeg": "jpg"}.get(fmt, fmt)
        frames: list[FilmFrame] = []

        def write_frame(image: bytes, camera: FrameCamera) -> None:
            """Write one frame under the next index (creating the folder)."""
            path = f"{directory.rstrip('/')}/frame_{len(frames):05d}.{ext}"
            _write_file(path, image)
            frames.append(FilmFrame(path, camera))

        self._film(
            write_frame, duration=duration, fps=fps, width=width, height=height,
            camera=camera, fit=fit, background=background, fmt=fmt,
            quality=quality, gpu=gpu, timeout=timeout,
        )  # fmt: skip
        return frames

    def to_video(
        self,
        filename: str,
        *,
        duration: float = 3.0,
        fps: float = 30,
        width: int = 1920,
        height: int = 1080,
        camera: Mapping[str, Any] | None = None,
        fit: float | None = None,
        background: str | None = None,
        crf: int | np.integer = 18,
        gpu: bool = True,
        timeout: float = 30.0,
    ) -> str:
        """Film the widget's 3D scene along a camera path (see ``to_frames``) and
        encode it with FFmpeg, which must be on the ``PATH``: H.264 for ``.mp4``, VP9
        for ``.webm``. Frames reach the encoder as lossless PNGs.

        Args:
            filename: Video path ending in ``.mp4`` or ``.webm`` (overwritten once the
                new film is complete).
            duration: Length of the film in seconds.
            fps: Frames per second.
            width: Frame width in px (even).
            height: Frame height in px (even).
            camera: The camera's path (see ``to_frames``).
            fit: Share of the frame the scene fills at its widest (see ``to_frames``).
            background: CSS color behind the scene, blended over what ``to_img``
                shows there (see ``to_frames``).
            crf: Constant rate factor of the encoder (lower is better; 0-51 for
                H.264, 0-63 for VP9).
            gpu: Render on the GPU where the machine has one (see ``to_frames``).
            timeout: Seconds allowed to mount the widget, plus a few per frame.

        Returns:
            ``filename``.

        Raises:
            ValueError: For another file extension or invalid render options.
            RuntimeError: Without FFmpeg, if it fails, or as for ``to_frames``.
            TimeoutError: If the widget or a frame does not render in time.
            ImportError: If ``playwright`` is not installed.
        """
        codecs = {
            ".mp4": ["-c:v", "libx264", "-movflags", "+faststart"],
            ".webm": ["-c:v", "libvpx-vp9", "-b:v", "0"],
        }
        if (ext := os.path.splitext(filename)[1].lower()) not in codecs:
            raise ValueError(f"{filename=!r} must end in one of {sorted(codecs)}")
        max_crf = {".mp4": 51, ".webm": 63}[ext]
        integer = isinstance(crf, numbers.Integral) and not isinstance(crf, bool)
        if not (integer and 0 <= crf <= max_crf):
            raise ValueError(
                f"crf must be an integer in 0-{max_crf} for {ext}, got {crf}"
            )
        if _is_transparent(background):
            raise ValueError("Videos can't be transparent: pass an opaque background")
        if (ffmpeg := shutil.which("ffmpeg")) is None:
            raise RuntimeError("to_video needs FFmpeg on the PATH to encode the frames")
        folder = os.path.dirname(filename) or "."
        partial = f"{folder}/.{uuid.uuid4().hex}{ext}"
        # FFmpeg's default is the SD color matrix, untagged, which players read as HD.
        # Frames are sRGB: tagged with BT.709's transfer, Apple's players brighten them
        color = "colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1"
        command = [
            ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-f", "image2pipe",
            "-framerate", str(fps), "-i", "pipe:0", "-an", *codecs[ext],
            "-crf", str(crf), "-pix_fmt", "yuv420p",
            "-vf", f"scale=out_color_matrix=bt709:out_range=tv,setparams={color}",
            f"file:{partial}",  # else a colon in the name reads as a protocol
        ]  # fmt: skip
        encoder: subprocess.Popen[bytes] | None = None

        def encode_frame(frame: bytes, _camera: FrameCamera) -> None:
            """Pipe one frame to FFmpeg, started with the first frame."""
            nonlocal encoder
            if encoder is None:
                os.makedirs(folder, exist_ok=True)
                if os.path.isfile(filename):  # it may be private: hide its successor
                    os.close(os.open(partial, os.O_CREAT | os.O_EXCL, 0o600))
                encoder = subprocess.Popen(  # ruff: ignore[subprocess-without-shell-equals-true]
                    command, stdin=subprocess.PIPE, stderr=subprocess.PIPE
                )
            if encoder.stdin is not None:
                encoder.stdin.write(frame)

        try:
            try:
                self._film(
                    encode_frame, duration=duration, fps=fps, width=width,
                    height=height, camera=camera, fit=fit, background=background,
                    fmt="png", quality=100, gpu=gpu, timeout=timeout,
                )  # fmt: skip
            except Exception as exc:
                # FFmpeg quitting early (bad encoder, unwritable path) shows up here
                # as a broken pipe, a moment before it has quit: report its own error
                # below instead
                broken = isinstance(exc.__cause__ or exc, BrokenPipeError)
                if encoder is None or not broken or not encoder.wait(timeout=10):
                    raise
            if encoder is None:
                raise RuntimeError("The widget rendered no frames to encode")
            _, errors = encoder.communicate()
            if encoder.returncode:
                raise RuntimeError(f"FFmpeg failed: {errors.decode(errors='replace')}")
            if os.path.isfile(filename):
                shutil.copymode(filename, partial)
            os.replace(partial, filename)
        finally:
            if encoder is not None and encoder.poll() is None:
                encoder.kill()
                encoder.communicate()
            if os.path.isfile(partial):
                os.remove(partial)
        return filename

    def _film(
        self,
        on_frame: Callable[[bytes, FrameCamera], None],
        *,
        duration: float,
        fps: float,
        camera: Mapping[str, Any] | None,
        fit: float | None,
        background: str | None,
        **options: Any,
    ) -> None:
        """Film the widget at ``options`` (``render_options``; width and height are
        the frame size), handing each frame's image bytes and camera to ``on_frame``.
        """
        from matterviz.widgets._binary import json_default
        from matterviz.widgets._headless import film_widget_headless

        for name, val in dict(duration=duration, fps=fps).items():
            if not (math.isfinite(val) and val > 0):
                raise ValueError(f"{name} must be positive and finite, got {val}")
        if fit is not None and not 0 < fit <= 1:
            raise ValueError(f"fit must be in (0, 1], got {fit}")
        if _is_transparent(background) and options["fmt"] == "jpeg":
            raise ValueError("JPEG frames can't be transparent: use fmt='png'")
        if options["fmt"] not in ("png", "jpeg"):
            raise ValueError(f"Unsupported fmt={options['fmt']!r} for film frames")
        size = {"width": options["width"], "height": options["height"]}
        video = {
            **size,
            "fps": fps,
            "duration_s": duration,
            **({"background": background} if background else {}),
        }
        film = {
            "video": video,
            "camera": camera or {"preset": "turntable"},
            **({"fit": fit} if fit is not None else {}),
            "format": options["fmt"],
            "quality": options["quality"],
        }
        # numpy arrays and scalars (camera positions, turns) as the plain values
        # Playwright can pass to the page
        film = json.loads(json.dumps(film, default=json_default))

        def hand_over(image: bytes, camera: dict[str, Any]) -> None:
            """Pass on a frame with its camera (the bundle's FrameCamera) as a
            FrameCamera, its vectors and matrices as arrays.
            """
            fields: dict[str, Any] = {
                key: np.array(val, dtype=float) if isinstance(val, list) else val
                for key, val in camera.items()
            }
            on_frame(image, FrameCamera(**fields, **size))

        # 72 DPI: one device pixel per CSS pixel, so the scene mounts at the frame size
        film_widget_headless(self._render_job(dpi=72, **options), film, hand_over)

    def _render_job(self, **options: Any) -> dict[str, Any]:
        """Headless render job (``_RenderInputs`` fields) exporting this widget with
        ``render_options``, which are validated before the bundle loads.
        """
        from matterviz.widgets._headless import render_options

        return {
            **render_options(**options),
            "widgets": [self._frontend_state()],
            "esm_content": self._resolve_esm(),
        }

    def _resolve_esm(self) -> str:
        """Text of the bundle selected at construction (the single file), loaded
        on first use.
        """
        if self._esm_text is None:
            self._esm_text = fetch_widget_asset("matterviz.js", self._bundle_dir)
        return self._esm_text

    def to_html(
        self,
        filename: str | None = None,
        *,
        inline: bool = False,
        esm_url: str | None = None,
    ) -> str:
        """Standalone, interactive HTML page of this widget (client-side
        interactions work, controls that round-trip through a Python kernel don't).

        Args:
            filename: Optional path to write the HTML to (parent dirs created).
            inline: Embed the parts of the viewer this widget can load, gzipped, so
                the file opens offline via ``file://``. By default the page references
                the bundle URL the widget loads (small file, needs internet; a local
                ``MATTERVIZ_ANYWIDGET_DIR`` build is inlined instead).
            esm_url: Explicit URL to load the bundle from (a host serving it with
                CORS and a JavaScript MIME type). Mutually exclusive with ``inline``.

        Raises:
            ValueError: If both ``inline=True`` and ``esm_url`` are given.
        """
        return self._write_html(
            self._frontend_state(), filename, inline=inline, esm_url=esm_url
        )

    def _write_html(
        self,
        state: dict[str, Any],
        filename: str | None,
        *,
        inline: bool,
        esm_url: str | None,
    ) -> str:
        """Render an export-only copy of the widget state."""
        from matterviz.widgets._headless import build_interactive_html

        return build_interactive_html(
            [state],
            filename=filename,
            loader=html_loader([self], inline=inline, esm_url=esm_url),
            title=type(self).__name__.removesuffix("Widget"),
        )


def _revive_buffers(value: Any) -> Any:
    """Decode the base64 array buffers of binary envelopes anywhere in value."""
    from matterviz.widgets._binary import BINARY_FORMAT

    if isinstance(value, list):
        return [_revive_buffers(item) for item in value]
    if not isinstance(value, dict):
        return value
    if value.get("format") == BINARY_FORMAT:
        arrays = {
            name: spec | {"data": memoryview(base64.b64decode(spec["data"]))}
            for name, spec in value["arrays"].items()
        }
        return value | {"arrays": arrays}
    return {key: _revive_buffers(val) for key, val in value.items()}


def widget_classes() -> dict[str, type[MatterVizWidget]]:
    """The class ``matterviz.widgets`` exports for each ``widget_type``: the
    hand-written subclass of a generated class where there is one.
    """
    import matterviz.widgets

    return {
        cls.class_traits()["widget_type"].default_value: cls
        for cls in vars(matterviz.widgets).values()
        if isinstance(cls, type) and issubclass(cls, MatterVizWidget)
    }


def from_json(source: str) -> MatterVizWidget:
    """Widget saved with ``MatterVizWidget.to_json``.

    Args:
        source: A path to a JSON file, or the JSON text itself.

    Returns:
        A widget of the saved type with the saved traits.

    Raises:
        ValueError: If the JSON names no known widget_type.
    """
    if os.path.isfile(source):
        with open(source, encoding="utf-8") as file:
            source = file.read()
    traits = _revive_buffers(json.loads(source))
    widget_type = traits.pop("widget_type", None)
    if (widget_cls := (classes := widget_classes()).get(widget_type)) is None:
        raise ValueError(f"Unknown {widget_type=}, expected one of {sorted(classes)}")
    # read-only outputs (WulffShapeWidget.wulff_data) are recomputed once rendered
    outputs = {
        name for name, trait in widget_cls.class_traits().items() if trait.read_only
    }
    return widget_cls(**{key: val for key, val in traits.items() if key not in outputs})


class SeriesPlotMixin(tl.HasTraits):
    """Validator of plot widgets' ``series``: entries with equal-length
    ``_series_keys`` arrays, sent as binary envelopes when large unless
    ``_binary_series`` is False.
    """

    _raw_json_traits: ClassVar[frozenset[str]] = frozenset({"series"})
    _series_keys: ClassVar[tuple[str, ...]] = ("x", "y")
    _binary_series: ClassVar[bool] = True

    @validator("series")
    def _validate_series(self, proposal: tl.Bunch) -> list[dict[str, Any]] | None:
        """Normalized ``series``, with errors naming the widget class that mixes in
        this validator (not a user subclass), without its ``Widget`` suffix.
        """
        owner = next(
            cls for cls in type(self).__mro__ if SeriesPlotMixin in cls.__bases__
        )
        return normalize_plot_series(
            proposal["value"],
            component_name=owner.__name__.removesuffix("Widget"),
            keys=self._series_keys,
            binary=self._binary_series,
        )


def export_widgets(
    widgets: Mapping[str, MatterVizWidget],
    out_dir: str,
    *,
    fmt: Literal["png", "jpeg", "svg", "pdf"] = "png",
    dpi: int = 150,
    timeout: float = 30.0,
    width: int | None = None,
    height: int | None = None,
    quality: int = 90,
    transparent: bool = False,
    fonts: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """Export ``{file name (no extension): widget}`` as ``{out_dir}/{name}.{fmt}``
    images in headless Chromium, rendering up to 4 at once (``to_img`` renders one
    at a time), with ``to_img``'s options for every widget. ``out_dir`` is created
    if missing.

    Returns:
        Map of the widget names to the written file paths.

    Raises:
        ValueError: For a name that isn't a plain file name (empty, ``.``, ``..`` or
            with a path separator), checked before rendering since such a name
            would write outside ``out_dir`` or into a missing subdirectory, or for
            names differing only in case or Unicode normalization form, which
            overwrite each other on case-insensitive filesystems.
    """
    from matterviz.widgets._headless import render_options, render_widgets_headless

    options = render_options(
        fmt, dpi, timeout, width, height, quality, transparent=transparent, fonts=fonts
    )
    if bad_names := [
        name
        for name in widgets
        if name in ("", ".", "..") or os.path.basename(name) != name
    ]:
        raise ValueError(
            f"export_widgets names must be plain file names, got {bad_names}"
        )
    # names differing only in case write the same file on case-insensitive
    # filesystems (macOS, Windows default), so one would silently overwrite another.
    # macOS also equates Unicode normalization forms (precomposed é and e + U+0301)
    names_by_folded: defaultdict[str, list[str]] = defaultdict(list)
    for name in widgets:
        names_by_folded[unicodedata.normalize("NFD", name).casefold()].append(name)
    if clashes := [names for names in names_by_folded.values() if len(names) > 1]:
        raise ValueError(
            f"export_widgets names must differ in more than case, got {clashes}"
        )
    out_dir = os.path.normpath(out_dir)  # no "figures//name.png" from "figures/"
    os.makedirs(out_dir, exist_ok=True)  # fail before rendering if unwritable
    options["fonts"] = fonts  # validated above, read again by each job
    jobs = [widget._render_job(**options) for widget in widgets.values()]
    paths = {}
    for name, img_bytes in zip(widgets, render_widgets_headless(jobs), strict=True):
        paths[name] = f"{out_dir}/{name}.{'jpg' if fmt == 'jpeg' else fmt}"
        _write_file(paths[name], img_bytes)
    return paths
