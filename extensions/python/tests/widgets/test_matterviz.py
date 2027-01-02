"""Tests for MatterVizWidget bundle loading, display and batch export."""

from __future__ import annotations

import base64
import io
import json
import os
import re
from typing import TYPE_CHECKING, Any
from unittest.mock import Mock, patch
from urllib.error import URLError

import ipywidgets
import pytest

import matterviz as mv
from matterviz.widgets import base as widget_base
from matterviz.widgets.base import MatterVizWidget, fetch_widget_asset
from tests.widgets.conftest import decode_gzip_script


if TYPE_CHECKING:
    from pathlib import Path

ENV_VAR = "MATTERVIZ_ANYWIDGET_DIR"
MAIN_URL = "https://matterviz.org/anywidget"
NPM_URL = "https://cdn.jsdelivr.net/npm/matterviz-anywidget"
MIRROR_URL = "https://mirror.example/build"


@pytest.fixture(autouse=True)
def urlopen(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Mock:
    """Isolate bundle loading: no bundle dir override or checkout build, empty
    in-process cache, disk cache in tmp_path/cache, and downloads answered by this
    mock with the URL, or for JSON a treemap's files.
    """
    monkeypatch.delenv(ENV_VAR, raising=False)
    monkeypatch.setattr(widget_base, "_CHECKOUT_BUILD", f"{tmp_path}/no-checkout")
    monkeypatch.setattr(widget_base, "_asset_texts", {})
    monkeypatch.setattr(widget_base, "_CACHE_ROOT", f"{tmp_path}/cache")

    def answer(url: str, **_kwargs: Any) -> io.BytesIO:
        """A bundle file's content."""
        chunks = '{"treemap": ["matterviz.js"]}'
        return io.BytesIO((chunks if url.endswith(".json") else f"// {url}").encode())

    mock = Mock(side_effect=answer)
    monkeypatch.setattr(widget_base.urllib.request, "urlopen", mock)
    return mock


def _cache_files(tmp_path: Path) -> list[str]:
    """Files in the fixture's disk cache, relative to its root."""
    root = tmp_path / "cache"
    return sorted(
        str(path.relative_to(root)) for path in root.rglob("*") if path.is_file()
    )


# === bundle selection ===


def test_version_stamp_line() -> None:
    """The source has the one line publish.yml's sed stamps the release version on."""
    with open(widget_base.__file__, encoding="utf-8") as file:
        assert file.read().count('\nMATTERVIZ_ANYWIDGET_VERSION = "main"\n') == 1


@pytest.mark.parametrize(
    ("version", "env_dir", "checkout_build", "expected"),
    [
        ("main", None, False, MAIN_URL),
        ("main", "", False, MAIN_URL),
        # unreleased source in a checkout runs the bundle built from that checkout
        ("main", None, True, "{checkout}"),
        ("0.11.1", None, True, f"{NPM_URL}@0.11.1/build"),
        ("1.2.3-rc.1", None, False, f"{NPM_URL}@1.2.3-rc.1/build"),
        ("0.11.1", "/some/build/", True, "/some/build"),
        ("main", "~/build", True, os.path.expanduser("~/build")),
        ("main", f"{MIRROR_URL}/", True, MIRROR_URL),
    ],
)
def test_bundle_dir(
    version: str,
    env_dir: str | None,
    checkout_build: bool,
    expected: str,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Any,
) -> None:
    """MATTERVIZ_ANYWIDGET_DIR (a dir or URL) beats a release's CDN dir and, for
    unreleased source, the checkout's build, which beats main's deployed bundle.
    """
    monkeypatch.setattr(widget_base, "MATTERVIZ_ANYWIDGET_VERSION", version)
    monkeypatch.setattr(widget_base, "_CHECKOUT_BUILD", str(tmp_path))
    if checkout_build:
        (tmp_path / "matterviz.js").write_text("")
    if env_dir is not None:
        monkeypatch.setenv(ENV_VAR, env_dir)
    assert widget_base._bundle_dir() == expected.format(checkout=tmp_path)


@pytest.mark.parametrize(
    ("version", "env_dir", "bundle_dir"),
    [
        ("main", None, MAIN_URL),
        ("0.11.1", None, f"{NPM_URL}@0.11.1/build"),
        ("0.11.1", MIRROR_URL, MIRROR_URL),
    ],
)
def test_remote_bundle_syncs_as_url(
    version: str,
    env_dir: str | None,
    bundle_dir: str,
    urlopen: Mock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Remote bundles sync as the split entry's URL, fetching nothing until a
    inline export downloads the widget's chunks and a headless one the single file,
    once per process.
    """
    monkeypatch.setattr(widget_base, "MATTERVIZ_ANYWIDGET_VERSION", version)
    if env_dir:
        monkeypatch.setenv(ENV_VAR, env_dir)
    widgets = [mv.chem_sys_hierarchy(["Fe-O"], kind="treemap") for _ in range(3)]
    state = ipywidgets.Widget.get_manager_state(widgets=widgets)["state"]
    split_url = f"{bundle_dir}/split/matterviz.js"
    for widget in widgets:
        model_state = state[widget.model_id]["state"]
        assert model_state["_esm"] == split_url
        assert "_css" not in model_state  # the bundle styles itself
    html = widgets[0].to_html()
    assert f"const esm_url = {json.dumps(split_url)};" in html
    assert "<title>Treemap</title>" in html
    urlopen.assert_not_called()

    # widgets keep the bundle they synced whatever the env var is by then
    monkeypatch.setenv(ENV_VAR, "https://other.example")
    for widget in widgets:
        assert '"matterviz/matterviz.js"' in widget.to_html(inline=True)
        assert widget._resolve_esm() == f"// {bundle_dir}/matterviz.js"
        assert widget._esm == split_url
    assert [call.args[0] for call in urlopen.call_args_list] == [
        f"{bundle_dir}/split/widget-chunks.json",
        split_url,
        f"{bundle_dir}/matterviz.js",
    ]


def test_local_bundle_syncs_gzipped(
    tmp_path: Path, urlopen: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A local build syncs gzipped, read once per modification: new widgets load a
    rebuild, existing ones keep theirs, and a dir without the bundle raises.
    """

    def packed_text(widget: MatterVizWidget) -> str:
        return decode_gzip_script(widget._esm).decode()

    bundle = tmp_path / "matterviz.js"
    bundle.write_text("/* build 1 */")
    monkeypatch.setenv(ENV_VAR, f"{tmp_path}/")
    old_widget = MatterVizWidget()
    build_1 = fetch_widget_asset("matterviz.js")
    assert packed_text(old_widget) == build_1 == "/* build 1 */"
    assert fetch_widget_asset("matterviz.js") is build_1  # not read again

    bundle.write_text("/* build 2 */")
    os.utime(bundle, ns=(0, bundle.stat().st_mtime_ns + 1))
    assert packed_text(MatterVizWidget()) == "/* build 2 */"
    # the rebuild replaced the cached text instead of piling up beside it
    assert list(widget_base._asset_texts) == [f"{tmp_path}/matterviz.js"]

    # an unbuilt or mistyped dir fails instead of loading the remote bundle
    monkeypatch.setenv(ENV_VAR, f"{tmp_path}/missing")
    missing = f"{ENV_VAR} has no matterviz.js: {tmp_path}/missing/matterviz.js"
    with pytest.raises(FileNotFoundError, match=f"^{re.escape(missing)}$"):
        MatterVizWidget()

    monkeypatch.delenv(ENV_VAR)
    assert packed_text(old_widget) == "/* build 1 */"
    assert old_widget._resolve_esm() == "/* build 1 */"
    urlopen.assert_not_called()


# === fetch_widget_asset downloads ===


def test_fetch_widget_asset_caches_downloads(
    tmp_path: Path, urlopen: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every URL downloads once per process; only the stamped release (immutable
    on npm) is also kept on disk, for later processes.
    """
    monkeypatch.setattr(widget_base, "MATTERVIZ_ANYWIDGET_VERSION", "0.11.1")
    release_url = f"{NPM_URL}@0.11.1/build"
    bundle_dirs = (release_url, MAIN_URL, f"{NPM_URL}@0.11.0/build", MIRROR_URL)
    for bundle_dir in (None, *bundle_dirs):  # None is the stamped release
        text = fetch_widget_asset("matterviz.js", bundle_dir)
        assert text == f"// {bundle_dir or release_url}/matterviz.js"
    urls = [call.args[0] for call in urlopen.call_args_list]
    assert urls == [f"{bundle_dir}/matterviz.js" for bundle_dir in bundle_dirs]
    cache_file = "matterviz-anywidget@0.11.1/build/matterviz.js"
    assert _cache_files(tmp_path) == [cache_file]

    # a new process reads the release from disk and downloads the others again
    widget_base._asset_texts.clear()
    (tmp_path / "cache" / cache_file).write_text("from disk")
    assert fetch_widget_asset("matterviz.js") == "from disk"
    assert fetch_widget_asset("matterviz.js", MAIN_URL) == f"// {urls[1]}"
    assert [call.args[0] for call in urlopen.call_args_list] == [*urls, urls[1]]
    assert _cache_files(tmp_path) == [cache_file]


def test_fetch_widget_asset_errors(
    tmp_path: Path, urlopen: Mock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A failed download names the URL and its cause; a failed cache write raises
    and leaves no partial file a later run would load.
    """
    monkeypatch.setattr(widget_base, "MATTERVIZ_ANYWIDGET_VERSION", "0.11.1")
    url = f"{NPM_URL}@0.11.1/build/matterviz.js"
    with (
        patch.object(widget_base.os, "replace", side_effect=OSError("disk full")),
        pytest.raises(OSError, match=r"^disk full$"),
    ):
        fetch_widget_asset("matterviz.js")
    urlopen.assert_called_once_with(url, timeout=30)

    urlopen.side_effect = offline = URLError("offline")
    message = re.escape(f"Could not load {url}. ")
    with pytest.raises(FileNotFoundError, match=message) as exc_info:
        fetch_widget_asset("matterviz.js")
    assert exc_info.value.__cause__ is offline
    assert (_cache_files(tmp_path), widget_base._asset_texts) == ([], {})


# === MatterVizWidget methods ===


@pytest.mark.parametrize("set_after_init", [False, True])
def test_matterviz_widget_to_dict(set_after_init: bool) -> None:
    """to_dict exports exactly the public synced traits, set at or after init."""
    values: dict[str, Any] = {"css": "height: 300px", "show_controls": False}
    widget = mv.widgets.XrdWidget(**({} if set_after_init else values))
    for key, value in values.items() if set_after_init else ():
        setattr(widget, key, value)
    unset = ("controls_open", "controls_pane_props", "controls_toggle_props")
    unset += ("patterns", "radiation", "structures", "wavelength", "annotate_peaks")
    unset += ("hkl_format", "show_angles", "peak_width", "show_legend", "title")
    unset += ("x_axis", "y_axis", "display", "legend", "padding")
    assert widget.to_dict() == dict.fromkeys(unset) | values | {"widget_type": "xrd"}


@pytest.mark.parametrize("static_val", ["", None])
def test_show_interactive(
    static_val: str | None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """show() displays the widget interactively when MATTERVIZ_STATIC is unset/empty."""
    monkeypatch.delenv("MATTERVIZ_STATIC", raising=False)
    if static_val is not None:
        monkeypatch.setenv("MATTERVIZ_STATIC", static_val)
    widget = MatterVizWidget()
    with patch("IPython.display.display") as mock_display:
        widget.show()

    mock_display.assert_called_once_with(widget)


@pytest.mark.parametrize("static_val", ["1", "0"], ids=["val_1", "val_0"])
def test_static_png_repr(static_val: str, monkeypatch: pytest.MonkeyPatch) -> None:
    """Any non-empty MATTERVIZ_STATIC displays widgets as PNGs."""
    fake_png = b"\x89PNG fake image bytes"
    monkeypatch.setenv("MATTERVIZ_STATIC", static_val)
    widget = MatterVizWidget()
    with patch.object(widget, "to_img", return_value=fake_png) as mock_to_img:
        bundle = widget._repr_mimebundle_()

    mock_to_img.assert_called_once_with(fmt="png")
    assert bundle == (
        {
            "image/png": base64.b64encode(fake_png).decode("ascii"),
            "text/plain": "<MatterVizWidget>",
        },
        {},
    )


def _widget_type_bytes(jobs: list[dict[str, Any]]) -> list[bytes]:
    """Fake render_widgets_headless: each job's widget type as its image bytes."""
    return [job["widgets"][0]["widget_type"].encode() for job in jobs]


@pytest.mark.parametrize(
    ("fmt", "ext"), [("png", "png"), ("jpeg", "jpg"), ("svg", "svg")]
)
def test_export_widgets(fmt: str, ext: str, tmp_path: Any) -> None:
    """export_widgets renders all widgets in one batch and writes their files."""
    widgets = {"a": mv.bar_plot([{"x": [1], "y": [2]}]), "b": mv.structure()}
    out_dir = f"{tmp_path}/out"
    with (
        patch.object(MatterVizWidget, "_resolve_esm", return_value="esm"),
        patch(
            "matterviz.widgets._headless.render_widgets_headless",
            side_effect=_widget_type_bytes,
        ) as render,
    ):
        paths = mv.export_widgets(widgets, out_dir, fmt=fmt, dpi=300)  # ty: ignore[invalid-argument-type]
        # names that would escape out_dir or need a missing subdirectory fail before
        # rendering
        for bad_name in ("../escaped", "sub/name", "", "..", "."):
            with pytest.raises(ValueError, match=r"must be plain file names, got \["):
                mv.export_widgets({"ok": widgets["a"], bad_name: widgets["b"]}, out_dir)
        # names differing only in case are one file on macOS and Windows
        with pytest.raises(ValueError, match=r"more than case, got \[\['A', 'a'\]\]"):
            mv.export_widgets(
                {"A": widgets["a"], "b": widgets["b"], "a": widgets["b"]}, out_dir
            )
        # macOS also folds full case mappings (ß as SS) and Unicode normalization
        # forms (precomposed é as e + combining acute)
        for name_pair in (("straße", "STRASSE"), ("café", "cafe\u0301")):
            with pytest.raises(ValueError, match="must differ in more than case"):
                mv.export_widgets(dict.fromkeys(name_pair, widgets["a"]), out_dir)
    assert render.call_count == 1
    assert not os.path.isfile(f"{tmp_path}/escaped.png")
    assert paths == {name: f"{out_dir}/{name}.{ext}" for name in widgets}
    with patch(
        "matterviz.widgets._headless.render_widgets_headless",
        side_effect=_widget_type_bytes,
    ):  # a trailing slash on out_dir doubled the separator in the returned paths
        assert mv.export_widgets(widgets, f"{out_dir}/", fmt=fmt) == paths  # ty: ignore[invalid-argument-type]
    for path, widget_type in zip(
        paths.values(), ("bar_plot", "structure"), strict=True
    ):
        with open(path, "rb") as file:
            assert file.read() == widget_type.encode()
    ((jobs,), _) = render.call_args
    options = {(job["fmt"], job["dpi"], job["esm_content"]) for job in jobs}
    assert options == {(fmt, 300, "esm")}
    with pytest.raises(ValueError, match="dpi must be positive"):
        mv.export_widgets(widgets, out_dir, dpi=0)
