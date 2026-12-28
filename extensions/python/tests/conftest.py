"""Shared pytest fixtures for the matterviz test suite."""

from __future__ import annotations

import dataclasses
import functools
import json
import lzma
import os
from concurrent.futures import ThreadPoolExecutor
from glob import glob
from typing import TYPE_CHECKING, Any, TypedDict

import numpy as np
import pandas as pd
import pytest

from matterviz.interop import make_structure
from matterviz.widgets import _headless


if TYPE_CHECKING:
    from collections.abc import Iterator, Sequence

    from matterviz.widgets.base import MatterVizWidget


ROOT: str = os.path.dirname(os.path.dirname(__file__))  # extensions/python
TEST_FILES: str = f"{ROOT}/tests/files"
# Widgets load the bundle built from this checkout (vp run build:anywidget), never a
# published one: a missing build raises FileNotFoundError instead of testing main's
os.environ.setdefault(
    "MATTERVIZ_ANYWIDGET_DIR", f"{os.path.dirname(ROOT)}/anywidget/build"
)

# Share of a screenshot's (base64 PNG) pixels that have its most common color
_BLANK_FRACTION_JS = """async (png) => {
  const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0))
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }))
  const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")
  ctx.drawImage(bitmap, 0, 0)
  const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height)
  const counts = new Map()
  let most = 0
  for (const pixel of new Uint32Array(data.buffer)) {
    const count = (counts.get(pixel) ?? 0) + 1
    counts.set(pixel, count)
    most = Math.max(most, count)
  }
  return most / (data.length / 4)
}"""

# Content kind, size and overflow of the mounted widget's root. Canvases under 50 px
# and SVGs under 20 px are decorations, as in the bundle's export_svg
_MEASURE_JS = """() => {
  const root = document.querySelector("#widget-root")
  const sized = (selector, px) =>
    [...root.querySelectorAll(selector)].some((node) => {
      const { width, height } = node.getBoundingClientRect()
      return width >= px && height >= px
    })
  const rect = root.getBoundingClientRect()
  const [width, height] = [Math.round(rect.width), Math.round(rect.height)]
  const content_type = sized("canvas", 50)
    ? "canvas"
    : sized("svg", 20)
      ? "svg"
      : root.textContent.trim()
        ? "html"
        : "empty"
  const clipped =
    (width > 0 && root.scrollWidth > width + 4) ||
    (height > 0 && root.scrollHeight > height + 4) ||
    [...root.querySelectorAll("table")].some(
      (table) => table.scrollHeight > table.clientHeight + 1)
  // how far the figure (canvases and what svgs draw, unless clipped) reaches past the
  // content box of the element the widget's css sits on
  const padded = [...root.querySelectorAll("*")].find((node) => node.style.padding)
  const styled = padded ?? root
  const [box, css] = [styled.getBoundingClientRect(), getComputedStyle(styled)]
  const inset = (side) =>
    parseFloat(css[`padding${side}`]) + parseFloat(css[`border${side}Width`])
  const inner = {
    left: box.left + inset("Left"),
    right: box.right - inset("Right"),
    top: box.top + inset("Top"),
    bottom: box.bottom - inset("Bottom"),
  }
  let overflow = 0
  for (const node of styled.querySelectorAll("canvas, svg, svg *")) {
    const rect = node.getBoundingClientRect()
    const drawn = rect.width >= 2 && rect.height >= 2
    if (!drawn || node.closest("[clip-path], defs")) continue
    const shown = getComputedStyle(node).visibility === "visible"
    if (!shown || !node.checkVisibility({ opacityProperty: true })) continue
    overflow = Math.max(
      overflow,
      inner.left - rect.left,
      rect.right - inner.right,
      inner.top - rect.top,
      rect.bottom - inner.bottom,
    )
  }
  // the text a reader sees: not controls, hidden or faded-out chrome, or SVG metadata
  const unseen =
    "[data-export-exclude], button, input, select, textarea, option, .sr-only, " +
    "title, desc, style, script, defs"
  const texts = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode
    const text = node.textContent.replace(/\\s+/g, " ").trim()
    const parent = node.parentElement
    if (!text || !parent || parent.closest(unseen)) continue
    const shown = { opacityProperty: true, visibilityProperty: true }
    if (!parent.checkVisibility(shown)) continue
    let faded = false
    for (let el = parent; el && el !== root; el = el.parentElement)
      faded ||= Number(getComputedStyle(el).opacity) === 0
    const range = document.createRange()
    range.selectNodeContents(node)
    const box = range.getBoundingClientRect()
    if (!faded && box.width >= 1 && box.height >= 1) texts.push(text)
  }
  return { content_type, width, height, clipped, overflow: Math.round(overflow), texts }
}"""


# Blank fraction from which a render counts as a blank frame (1.0 when nothing is
# painted). The sparsest figure of the examples, a one-row composition bar in an
# 800x600 box, is 0.987 blank
BLANK_FRAME = 0.99


@dataclasses.dataclass(frozen=True)
class RenderReport:
    """What one headless render of a widget showed (see ``render_report``).

    Attributes:
        content_type: ``"canvas"``, ``"svg"``, ``"html"`` or ``"empty"``.
        width/height: Size of the widget root in CSS pixels.
        blank_fraction: Share of the screenshot's pixels with its most common
            color: about 0.99 for a lone spinner, 1.0 for a blank frame.
        clipped: Content overflows the widget root, or rows their table.
        overflow: How many px the figure reaches past the content box of the
            element the widget's css sits on (into or past its padding).
        texts: The text a reader sees in the widget (labels, titles, legends), not
            that of controls or hidden chrome.
        error: The widget's render error, or None.
    """

    content_type: str
    width: int
    height: int
    blank_fraction: float
    clipped: bool
    overflow: int
    texts: list[str]
    error: str | None


def render_report(widget: MatterVizWidget, timeout: float = 30.0) -> RenderReport:
    """Render widget once in headless Chromium and measure the result, so tests
    can tell a painted figure from a blank, failed or cut-off one. Asset, browser
    and timeout failures raise.
    """
    inputs = _headless._RenderInputs(**widget._render_job(timeout=timeout, dpi=72))

    async def measure() -> RenderReport:
        async with _headless._mounted_widget(inputs) as (page, error):
            measured = await page.evaluate(_MEASURE_JS)
            png = await page.locator("#widget-root").screenshot(type="png")
            blank = await page.evaluate(_BLANK_FRACTION_JS, _headless._b64(png))
        return RenderReport(**measured, blank_fraction=blank, error=error)

    return _headless._run_in_browser_thread(
        measure(),
        _headless._call_budget(timeout),
    )


def undrawn(
    widgets: Sequence[MatterVizWidget], timeout: float = 60.0
) -> dict[str, RenderReport]:
    """Reports of the widgets that drew no figure in headless Chromium (a render
    error, nothing mounted or a blank frame), by position and class. Empty when all
    drew.
    """
    # side by side, one warm page each
    with ThreadPoolExecutor(_headless._MAX_WARM_PAGES) as pool:
        reports = pool.map(functools.partial(render_report, timeout=timeout), widgets)
    return {
        f"{idx}: {type(widget).__name__}": report
        for idx, (widget, report) in enumerate(zip(widgets, reports, strict=True))
        if report.error is not None
        or report.content_type == "empty"
        or report.blank_fraction >= BLANK_FRAME
    }


@pytest.fixture
def created_widgets() -> Iterator[list[MatterVizWidget]]:
    """Every MatterViz widget constructed during the test, in creation order, for
    tests of code that builds widgets without returning them (examples, readme).
    """
    import ipywidgets as ipw

    from matterviz.widgets.base import MatterVizWidget

    widgets: list[MatterVizWidget] = []

    def record(widget: ipw.Widget) -> None:
        """Keep MatterViz widgets, not the boxes and labels of widget grids."""
        if isinstance(widget, MatterVizWidget):
            widgets.append(widget)

    ipw.Widget.on_widget_constructed(record)
    yield widgets
    ipw.Widget.on_widget_constructed(None)


# random regression data
np_rng = np.random.default_rng(seed=0)
xs = np_rng.random(100)
y_pred = xs + 0.1 * np_rng.normal(size=100)
y_true = xs + 0.1 * np_rng.normal(size=100)

df_regr = pd.DataFrame(dict(y_true=y_true, y_pred=y_pred))  # regression
ArraysOrSeries = tuple[np.ndarray, np.ndarray] | tuple[pd.Series, pd.Series]


@pytest.fixture(params=[(y_true, y_pred), (df_regr.y_true, df_regr.y_pred)])
def arrays_or_series(request: pytest.FixtureRequest) -> ArraysOrSeries:
    """Regression data as (y_true, y_pred) arrays or Series named after them."""
    return request.param


FCC_SITES = np.array([[0, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]])


def cubic_structure(
    a_len: float, species: Sequence[Any], frac_coords: Any
) -> dict[str, Any]:
    """Cubic structure dict from fractional coordinates."""
    return make_structure(np.eye(3) * a_len, species, frac_coords)


def rocksalt(a_len: float = 5.64) -> dict[str, Any]:
    """Conventional 8-site rocksalt NaCl cell (every site octahedral)."""
    return cubic_structure(
        a_len, ["Na"] * 4 + ["Cl"] * 4, [*FCC_SITES, *(FCC_SITES + 0.5) % 1]
    )


SI2_STRUCT = make_structure(
    [[3.8, 0, 0], [1.9, 3.3, 0], [0, -2.2, 3.1]],
    ["Si", "Si"],
    [[0, 0, 0], [0.75, 0.5, 0.75]],
)
SI_STRUCTS = (  # Si2 and Pr2Ru2Si2
    SI2_STRUCT,
    make_structure(
        np.diag([4.192, 4.192, 6.88]),
        ["Si", "Si", "Ru", "Ru", "Pr", "Pr"],
        [
            [0.25, 0.25, 0.173],
            [0.75, 0.75, 0.827],
            [0.75, 0.25, 0],
            [0.25, 0.75, 0],
            [0.25, 0.25, 0.676],
            [0.75, 0.75, 0.324],
        ],
    ),
)


@pytest.fixture
def structures() -> tuple[dict[str, Any], dict[str, Any]]:
    """Two silicon-containing structure dicts (Si2, Pr2Ru2Si2)."""
    return SI_STRUCTS


@pytest.fixture
def ase_atoms() -> tuple[Any, Any]:
    """SI_STRUCTS as ASE Atoms, for tests of ASE inputs."""
    from ase import Atoms

    si2, pr2_ru2_si2 = (
        Atoms(
            [site["species"][0]["element"] for site in struct["sites"]],
            scaled_positions=[site["abc"] for site in struct["sites"]],
            cell=struct["lattice"]["matrix"],
            pbc=True,
        )
        for struct in SI_STRUCTS
    )
    return si2, pr2_ru2_si2


@pytest.fixture
def pmg_structures() -> tuple[Any, Any]:
    """SI_STRUCTS as pymatgen Structures, for tests of pymatgen inputs."""
    from pymatgen.core import Structure

    si2, pr2_ru2_si2 = map(Structure.from_dict, SI_STRUCTS)
    return si2, pr2_ru2_si2


@pytest.fixture
def df_float() -> pd.DataFrame:
    """Seeded 30x5 DataFrame of random floats in [0, 1)."""
    np_rng = np.random.default_rng(seed=0)
    return pd.DataFrame(np_rng.random(size=(30, 5)), columns=pd.Index([*"ABCDE"]))


@pytest.fixture(scope="session")
def phonopy_nacl() -> Any:
    """Phonopy NaCl 2x2x2 with unsymmetrized fc2, only for phonopy input tests."""
    import phonopy

    return phonopy.load(
        f"{TEST_FILES}/phonons/NaCl/phonopy_disp.yaml.xz",
        force_sets_filename=f"{TEST_FILES}/phonons/NaCl/force_sets.dat",
        symmetrize_fc=False,
        produce_fc=True,
    )


@pytest.fixture
def fe3co4_disordered() -> dict[str, Any]:
    """Disordered Fe3C-O2 structure (Fe:C 3:1 on the first site)."""
    from matterviz.data import fe3co4_disordered

    return fe3co4_disordered


class BandsDoses(TypedDict):
    """Phonon band structure and DOS dicts (pymatgen layout) by label."""

    bands: dict[str, dict[str, Any]]
    doses: dict[str, dict[str, Any]]


def load_phonon_doc(path: str) -> dict[str, Any]:
    """Phonon DB doc (xz-compressed JSON) holding pymatgen-layout dicts under
    ``phonon_bandstructure`` and ``phonon_dos``.
    """
    with lzma.open(path, mode="rt") as file:
        return json.load(file)


@pytest.fixture
def phonon_bands_doses_mp_2758() -> BandsDoses:
    """DFT and MACE phonon bands and DOS for mp-2758."""
    docs = {
        label: load_phonon_doc(f"{TEST_FILES}/phonons/mp-2758-Sr4Se4-{model}.json.xz")
        for label, model in (("DFT", "pbe"), ("MACE", "mace-y7uhwpje"))
    }
    return {
        "bands": {label: doc["phonon_bandstructure"] for label, doc in docs.items()},
        "doses": {label: doc["phonon_dos"] for label, doc in docs.items()},
    }


@pytest.fixture
def phonon_doses() -> dict[str, dict[str, Any]]:
    """PBE phonon DOS dicts for all mp-*-pbe test files."""
    paths = glob(f"{TEST_FILES}/phonons/mp-*-pbe.json.xz")
    assert len(paths) >= 2
    return {
        path.split("/")[-1].split("-pbe")[0]: load_phonon_doc(path)["phonon_dos"]
        for path in paths
    }


@pytest.fixture
def complete_phonon_dos() -> dict[str, Any]:
    """Synthetic site-projected NaCl phonon DOS as a CompletePhononDos dict."""
    struct = cubic_structure(5.64, ["Na", "Cl"], [[0, 0, 0], [0.5, 0.5, 0.5]])
    rng = np.random.default_rng(seed=0)
    site_densities = rng.random((2, 100))
    return {
        "@module": "pymatgen.phonon.dos",
        "@class": "CompletePhononDos",
        "frequencies": np.linspace(0, 10, 100).tolist(),
        "densities": site_densities.sum(axis=0).tolist(),
        "pdos": site_densities.tolist(),
        "structure": struct,
    }
