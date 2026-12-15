"""MatterVizWidget base class with image/HTML/JSON export, and loading of the
MatterViz bundle from its CDN, the disk cache or ``MATTERVIZ_ANYWIDGET_DIR``.
"""

from __future__ import annotations

import base64
import gzip
import inspect
import json
import os
import sys
import unicodedata
import urllib.request
from collections import defaultdict
from functools import lru_cache
from typing import TYPE_CHECKING, Any, ClassVar

import traitlets as tl
from anywidget import AnyWidget
from ipywidgets import Widget, widget_serialization

from matterviz.widgets._normalize import normalize_plot_series
from matterviz.widgets._traits import optional_trait, validator


if TYPE_CHECKING:
    from collections.abc import Mapping
    from typing import Literal


# Bundle matching the Python traits (test_js_prop_parity.py). publish.yml stamps the
# release version into wheels, which then load that npm release from jsDelivr. In the
# repo it is "main": the source of a checkout (see _bundle_dir).
MATTERVIZ_ANYWIDGET_VERSION = "main"
# where `pnpm build:anywidget` puts the bundle of the checkout this file is in
_CHECKOUT_BUILD = os.path.normpath(f"{__file__}/../../../../anywidget/build")
_NPM_CDN = "https://cdn.jsdelivr.net/npm"
# matterviz's gh-pages workflow deploys main's bundle here on every push to main
_ANYWIDGET_MAIN_URL = "https://matterviz.janosh.dev/anywidget"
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


def static_png_bundle(widget: MatterVizWidget, **img_kwargs: Any) -> dict[str, str]:
    """MIME bundle of the widget as a base64 PNG (img_kwargs go to to_img, e.g.
    width, dpi) plus a plain-text fallback.
    """
    png = base64.b64encode(widget.to_img(fmt="png", **img_kwargs)).decode("ascii")
    return {"image/png": png, "text/plain": f"<{type(widget).__name__}>"}


def in_marimo_notebook() -> bool:
    """Whether code runs in a marimo notebook (marimo's public check). Merely having
    imported marimo (a script, a test) doesn't count.
    """
    marimo = sys.modules.get("marimo")
    return marimo is not None and marimo.running_in_notebook()


class _SharedBundle(Widget):
    """Text of a local bundle build, which a browser can't load from its path: one
    model per kernel that all its widgets import, so notebooks hold one ~6 MB copy and
    pages run one module (and one set of stylesheets) instead of one per widget.
    """

    text = tl.Unicode(read_only=True).tag(sync=True)

    def __init__(self, text: str) -> None:
        """Open the model with its text, so frontends never see it empty."""
        self.set_trait("text", text)
        super().__init__()


# the shared bundle new widgets load, by source (a rebuild replaces it)
_shared_bundles: dict[str, _SharedBundle] = {}

# _esm of widgets with a _SharedBundle: imports its text once per page, keeping the
# module on its model under a symbol (ipywidgets' models have their own `module`)
_SHARED_BUNDLE_ESM = """\
const imported = Symbol.for("matterviz.bundle")
const load_bundle = async (model) => {
  const bundle_id = model.get("_bundle").replace("IPY_MODEL_", "")
  const bundle = await model.widget_manager.get_model(bundle_id)
  bundle[imported] ??= (async () => {
    const url = URL.createObjectURL(
      new Blob([bundle.get("text")], { type: "text/javascript" }),
    )
    try {
      return await import(url)
    } finally {
      URL.revokeObjectURL(url)
    }
  })()
  return (await bundle[imported]).default
}
export default {
  render: async (context) => (await load_bundle(context.model)).render(context),
}
"""


# _esm of widgets with a local build in marimo: the bundle gzipped, imported from a
# blob. `marimo export html` pages import _esm from a data: URL, where the plain ~6 MB
# bundle takes Chromium about 10 GB (a crash), while this loader takes 0.2 GB. As plain
# text instead of gzipped, the bundle would crash the loader too.
_PACKED_BUNDLE_ESM = """\
const packed = await fetch("data:application/gzip;base64,%s")
const script = new Response(
  packed.body.pipeThrough(new DecompressionStream("gzip")),
  { headers: { "content-type": "text/javascript" } },
)
const url = URL.createObjectURL(await script.blob())
const bundle = await import(url)
URL.revokeObjectURL(url)
export default bundle.default
"""


@lru_cache(maxsize=1)
def _packed_bundle_esm(text: str) -> str:
    """The same text for the same bundle, which marimo then serves as one file."""
    return _PACKED_BUNDLE_ESM % base64.b64encode(
        gzip.compress(text.encode(), mtime=0)
    ).decode("ascii")


def _shared_bundle(bundle_dir: str) -> _SharedBundle:
    """The kernel's model of a local build's text, new after a rebuild or once closed
    (``Widget.close_all()``).
    """
    text = fetch_widget_asset("matterviz.js", bundle_dir)
    bundle = _shared_bundles.get(bundle_dir)
    if bundle is None or bundle.comm is None or bundle.text != text:
        bundle = _shared_bundles[bundle_dir] = _SharedBundle(text)
    return bundle


class MatterVizWidget(AnyWidget):
    """Base widget class that lazily loads and caches MatterViz widget assets."""

    _esm: str
    # the _bundle_dir() at construction and its bundle text for headless rendering
    # and inline HTML export, loaded on first use: both kept, so a widget exports the
    # bundle it synced whatever MATTERVIZ_ANYWIDGET_DIR is by then
    _bundle_dir: str
    _esm_text: str | None
    # the local build _esm imports, None where _esm loads the bundle itself
    _bundle = tl.Instance(_SharedBundle, allow_none=True).tag(
        sync=True, **widget_serialization
    )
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
        # carry a short URL per widget, not a ~6 MB bundle copy. The browser can't load
        # a local build's path, so its widgets share one model with the single file's
        # text. marimo closes a model when the cell that made it reruns, which would
        # break the other cells' widgets, but serves equal _esm texts as one file
        if _is_url(self._bundle_dir):
            self._esm = f"{self._bundle_dir}/split/matterviz.js"
        elif in_marimo_notebook():
            self._esm = _packed_bundle_esm(self._resolve_esm())
        else:
            self._esm = _SHARED_BUNDLE_ESM
            self._bundle = bundle = _shared_bundle(self._bundle_dir)
            self._esm_text = bundle.text

        super().__init__(**kwargs)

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

        Raises:
            ValueError: For an unsupported format or invalid render options.
            TimeoutError: If the widget does not finish rendering in time.
            RuntimeError: If the widget fails to render or has no SVG form.
            ImportError: If ``playwright`` is not installed.
        """
        from matterviz.widgets._headless import render_widgets_headless

        if fmt is None and filename:
            ext = os.path.splitext(filename)[1].lower().lstrip(".")
            if not ext:
                raise ValueError(
                    f"Cannot infer format from {filename=!r} "
                    "(no extension). Pass fmt= explicitly."
                )
            fmt = {"jpg": "jpeg"}.get(ext, ext)  # ty: ignore[invalid-assignment]
        job = self._render_job(
            fmt=fmt or "png", dpi=dpi, timeout=timeout, width=width, height=height,
            quality=quality, transparent=transparent,
        )  # fmt: skip
        (img_bytes,) = render_widgets_headless([job])
        if filename:
            _write_file(filename, img_bytes)
        return img_bytes

    def _render_job(self, **options: Any) -> dict[str, Any]:
        """Headless render job (``_RenderInputs`` fields) exporting this widget with
        ``render_options``, which are validated before the bundle loads.
        """
        from matterviz.widgets._headless import render_options

        return {
            **render_options(**options),
            "widget_data": self._frontend_state(),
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
            inline: Embed the ~6 MB ESM bundle, so the file opens offline via
                ``file://``. By default the page references the bundle URL the
                widget loads (small file, needs internet; a local
                ``MATTERVIZ_ANYWIDGET_DIR`` build is inlined instead).
            esm_url: Explicit URL to load the bundle from (a host serving it with
                CORS and a JavaScript MIME type). Mutually exclusive with ``inline``.

        Raises:
            ValueError: If both ``inline=True`` and ``esm_url`` are given.
        """
        from matterviz.widgets._headless import build_interactive_html

        if inline and esm_url is not None:
            raise ValueError("pass either inline=True or esm_url=..., not both")

        # reference the widget's own bundle (_esm is its URL); a local build has no
        # public URL, so it is inlined instead
        if not inline and esm_url is None and _is_url(self._esm):
            esm_url = self._esm
        esm_content = self._resolve_esm() if esm_url is None else None

        html = build_interactive_html(
            self._frontend_state(),
            esm_url=esm_url,
            esm_content=esm_content,
            title=type(self).__name__.removesuffix("Widget"),
        )
        if filename:
            _write_file(filename, html)
        return html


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
        fmt, dpi, timeout, width, height, quality, transparent=transparent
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
    jobs = [widget._render_job(**options) for widget in widgets.values()]
    paths = {}
    for name, img_bytes in zip(widgets, render_widgets_headless(jobs), strict=True):
        paths[name] = f"{out_dir}/{name}.{'jpg' if fmt == 'jpeg' else fmt}"
        _write_file(paths[name], img_bytes)
    return paths
