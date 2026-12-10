"""Render every widget type in headless Chromium with the real MatterViz bundle.

Python-side tests can't see what only fails in the browser (a bundle rejecting a
payload, a blank canvas, an SVG export missing its size), so each widget type gets
one realistic instance that must render, paint and export. Runs against the bundle
matterviz pins (matterviz main's docs-site build while that is "main") unless
MATTERVIZ_ANYWIDGET_DIR points at a local build.
"""

from __future__ import annotations

import asyncio
import contextlib
import functools
import importlib.util
import os
import re
import threading
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from typing import TYPE_CHECKING, Any

import numpy as np
import pytest

import matterviz as mv
import matterviz.widgets._headless as headless
from matterviz.widgets import (
    BandsAndDosWidget,
    BandStructureWidget,
    BarPlotWidget,
    BinnedScatterPlotWidget,
    BoxPlotWidget,
    BrillouinZoneWidget,
    ChemPotDiagramWidget,
    CohpWidget,
    CompositionWidget,
    ConvexHullWidget,
    CoordinationBarPlotWidget,
    CoordinationCutoffPlotWidget,
    DosWidget,
    EosPlotWidget,
    FermiSurfaceWidget,
    HeatmapMatrixWidget,
    HistogramWidget,
    NebPlotWidget,
    PeriodicTableWidget,
    PhaseDiagramWidget,
    PhononModeExplorerWidget,
    PourbaixDiagramWidget,
    RdfPlotWidget,
    SankeyWidget,
    ScatterPlot3DWidget,
    ScatterPlotWidget,
    SpacegroupBarPlotWidget,
    SpacegroupSunburstWidget,
    StructureDiffWidget,
    StructureWidget,
    SunburstWidget,
    TernaryPhaseDiagramWidget,
    TernaryPlotWidget,
    TrajectoryWidget,
    TreemapWidget,
    WulffShapeWidget,
    XrdWidget,
)
from matterviz.widgets.base import MATTERVIZ_ANYWIDGET_VERSION, _cdn_url
from tests.conftest import FCC_SITES, cubic_structure, rocksalt


if TYPE_CHECKING:
    from collections.abc import Callable, Coroutine

    from playwright.async_api import Page

    from matterviz.widgets.base import MatterVizWidget

TIMEOUT = 60  # seconds per render, generous for slow CI runners
SVG_NS = "{http://www.w3.org/2000/svg}"
pytestmark = pytest.mark.skipif(
    importlib.util.find_spec("playwright") is None, reason="needs playwright"
)


NACL = rocksalt(5.6)
FE_O = cubic_structure(3, ["Fe", "O"], [[0, 0, 0], [0.5, 0.5, 0.5]])
RNG = np.random.default_rng(seed=0)
XS, YS = RNG.normal(size=(2, 300))
NACL_SPECIES = ["Na"] * 4 + ["Cl"] * 4
NACL_FRAC = np.vstack([FCC_SITES, (FCC_SITES + 0.5) % 1])
RATTLED_NACL = cubic_structure(
    5.6, NACL_SPECIES, NACL_FRAC + RNG.normal(0, 0.01, (8, 3))
)
# Zn Pourbaix entries in pymatgen's PourbaixEntry.as_dict() layout (MPRester's)
ZN_POURBAIX = [
    {"entry_type": "Solid", "entry": {"composition": comp, "energy": energy}}
    for comp, energy in (({"Zn": 1}, 0.0), ({"Zn": 1, "O": 1}, -3.322))
] + [
    {"entry_type": "Ion", "entry": {"ion": ion, "energy": energy}}
    for ion, energy in (
        ({"Zn": 1, "charge": 2}, -1.524),
        ({"H": 1, "Zn": 1, "O": 2, "charge": -1}, -4.809),
        ({"Zn": 1, "O": 2, "charge": -2}, -3.982),
    )
]
HULL_ENTRIES = [
    {"composition": {"Li": 1}, "energy": -1.9},
    {"composition": {"O": 1}, "energy": -3.0},
    {"composition": {"Li": 2, "O": 1}, "energy": -14.3},
    {"composition": {"Li": 1, "O": 1}, "energy": -9.0},
]


def _free_electron_bands() -> dict[str, Any]:
    """One parabolic band on an 8^3 k-grid, cut by the Fermi level into a sphere."""
    k_axis = np.linspace(-0.5, 0.5, 8)
    kx, ky, kz = np.meshgrid(k_axis, k_axis, k_axis, indexing="ij")
    return {
        "energies": [[(kx**2 + ky**2 + kz**2).tolist()]],
        "k_grid": [8, 8, 8],
        "k_lattice": np.eye(3).tolist(),
        "fermi_energy": 0.15,
    }


def _binary_phase_diagram() -> dict[str, Any]:
    """Liquid over a two-solid field: the smallest diagram MatterViz accepts."""
    phases = [
        {"id": id_, "model_phase": id_, "label": id_, "kind": kind}
        for id_, kind in (("L", "liquid"), ("a", "solid"), ("b", "solid"))
    ]
    lists = ("boundaries", "invariants", "congruent_points", "critical_points")
    return {
        "format": "binary-phase-diagram/2",
        "components": ["A", "B"],
        "pressure_gpa": 0.0001,
        "temperature_range": [300, 1500],
        "phases": phases,
        "regions": [
            {"phases": ["L"], "vertices": [[0, 900], [1, 900], [1, 1500], [0, 1500]]},
            {
                "phases": ["a", "b"],
                "vertices": [[0, 300], [1, 300], [1, 900], [0, 900]],
            },
        ],
        **{key: [] for key in lists},
        "unary_transitions": [],
        "polymorphic_transitions": [],
        "provenance": {"kind": "sketch"},
    }


def _cohpcar() -> dict[str, str]:
    """A spin-restricted one-pair COHPCAR: bonding below E_F, antibonding above."""
    energies = np.linspace(-6, 4, 101)
    cohp = 0.5 * np.exp(-((energies - 2) ** 2)) - np.exp(-((energies + 3) ** 2))
    icohp = np.cumsum(cohp) * (energies[1] - energies[0])
    header = ["COHPCAR", "2 1 101 -6.0 4.0 5.0", "Average", "No.1:Na1->Cl2(2.82)"]
    rows = [
        f"{energy:.5f} {value:.5f} {integral:.5f} {value:.5f} {integral:.5f}"
        for energy, value, integral in zip(energies, cohp, icohp, strict=True)
    ]
    return {"COHPCAR.lobster": "\n".join(header + rows)}


def _phonons(request: pytest.FixtureRequest, key: str) -> dict[str, Any]:
    """DFT and MACE phonon ``bands`` or ``doses`` of mp-2758 (conftest fixture)."""
    return request.getfixturevalue("phonon_bands_doses_mp_2758")[key]


# One atom in a cubic cell with its three acoustic modes at Gamma and X
_PHONON_MODES = {
    "n_atoms": 1,
    "atoms": [{"symbol": "Si", "mass": 28.09, "coordinates": [0, 0, 0]}],
    "lattice": (np.eye(3) * 4).tolist(),
    "qpoints": [
        {
            "q_position": q_pos,
            "distance": dist,
            "modes": [
                {
                    "frequency": freq,
                    "eigenvector": [[[float(ax == dim), 0.0] for ax in range(3)]],
                }
                for dim, freq in enumerate(freqs)
            ],
        }
        for q_pos, dist, freqs in (
            ([0, 0, 0], 0.0, (0, 0, 0)),
            ([0.5, 0, 0], 0.6, (4, 4, 7)),
        )
    ],
    "path_segments": [
        {"start_index": 0, "end_index": 1, "start_label": "G", "end_label": "X"}
    ],
}

# widget class -> (factory, whether the figure has a vector form). Factories take the
# test request for conftest fixtures. WebGL viewers and 3D plots have no vector form,
# so their SVG export must fail with MatterViz's reason.
WIDGET_CASES: dict[
    type[MatterVizWidget],
    tuple[Callable[[pytest.FixtureRequest], MatterVizWidget], bool],
] = {
    BandStructureWidget: (
        lambda req: BandStructureWidget(band_structs=_phonons(req, "bands")),
        True,
    ),
    BandsAndDosWidget: (
        lambda req: BandsAndDosWidget(
            band_structs=_phonons(req, "bands"), doses=_phonons(req, "doses")
        ),
        True,
    ),
    BarPlotWidget: (lambda _: mv.elements_hist(["Fe2O3", "NaCl", "LiFePO4"]), True),
    BinnedScatterPlotWidget: (
        lambda _: BinnedScatterPlotWidget(series=[{"x": XS, "y": YS}]),
        True,
    ),
    BoxPlotWidget: (
        lambda _: BoxPlotWidget(series=[{"y": XS, "label": "a"}, {"y": YS + 1}]),
        True,
    ),
    BrillouinZoneWidget: (lambda _: BrillouinZoneWidget(structure=NACL), False),
    ChemPotDiagramWidget: (
        lambda _: ChemPotDiagramWidget(
            entries=[
                {"name": name, "energy": energy, "composition": comp}
                for name, energy, comp in (
                    ("Li", -1.9, {"Li": 1}),
                    ("O2", -9.9, {"O": 2}),
                    ("Li2O", -14.3, {"Li": 2, "O": 1}),
                )
            ]
        ),
        True,
    ),
    CohpWidget: (lambda _: CohpWidget(_cohpcar()), True),
    CompositionWidget: (lambda _: CompositionWidget(composition="LiFePO4"), True),
    ConvexHullWidget: (lambda _: ConvexHullWidget(entries=HULL_ENTRIES), True),
    CoordinationBarPlotWidget: (
        lambda _: CoordinationBarPlotWidget({"NaCl": NACL, "FeO": FE_O}),
        True,
    ),
    CoordinationCutoffPlotWidget: (
        lambda _: CoordinationCutoffPlotWidget({"NaCl": NACL, "FeO": FE_O}),
        True,
    ),
    DosWidget: (lambda req: DosWidget(doses=_phonons(req, "doses")), True),
    FermiSurfaceWidget: (
        lambda _: FermiSurfaceWidget(band_data=_free_electron_bands()),
        False,
    ),
    HeatmapMatrixWidget: (
        lambda _: HeatmapMatrixWidget(
            x_items=["Fe", "O", "Na"],
            y_items=["Fe", "O"],
            values=[[1, 0.5, 0.1], [0.5, 1, 0.3]],
        ),
        True,
    ),
    HistogramWidget: (
        lambda _: HistogramWidget(series=[{"values": XS}, {"values": YS}]),
        True,
    ),
    PeriodicTableWidget: (
        lambda _: mv.ptable_heatmap({"Fe": 3, "O": 7, "Na": 1, "Cl": 2}),
        True,
    ),
    PhaseDiagramWidget: (
        lambda _: PhaseDiagramWidget(data=_binary_phase_diagram()),
        True,
    ),
    PourbaixDiagramWidget: (lambda _: PourbaixDiagramWidget(ZN_POURBAIX), True),
    RdfPlotWidget: (lambda _: RdfPlotWidget(structures=NACL), True),
    SankeyWidget: (
        lambda _: SankeyWidget(
            {
                "nodes": [{"label": "a"}, {"label": "b"}, {"label": "c"}],
                "links": [
                    {"source": 0, "target": 1, "value": 3},
                    {"source": 0, "target": 2, "value": 1},
                ],
            }
        ),
        True,
    ),
    ScatterPlotWidget: (lambda _: mv.density_scatter(XS, YS), True),
    ScatterPlot3DWidget: (
        lambda _: ScatterPlot3DWidget(series=[{"x": XS, "y": YS, "z": XS * YS}]),
        False,
    ),
    # structures' space groups come from moyo in the browser, so their bars only
    # show once aria-busy clears
    SpacegroupBarPlotWidget: (
        lambda _: mv.spacegroup_bar_plot([225, 194, 62], structures={"NaCl": NACL}),
        True,
    ),
    SpacegroupSunburstWidget: (
        lambda _: mv.spacegroup_sunburst([225, "P6_3/mmc"], structures=[NACL]),
        True,
    ),
    StructureDiffWidget: (lambda _: StructureDiffWidget(NACL, RATTLED_NACL), False),
    StructureWidget: (lambda _: StructureWidget(structure=NACL), False),
    SunburstWidget: (
        lambda _: mv.chem_sys_hierarchy(["Fe2O3", "NaCl", "Fe"], kind="sunburst"),
        True,
    ),
    TrajectoryWidget: (lambda _: TrajectoryWidget(trajectory=[NACL, FE_O]), False),
    TreemapWidget: (
        lambda _: mv.chem_sys_hierarchy(["Fe2O3", "NaCl", "Fe"], kind="treemap"),
        True,
    ),
    EosPlotWidget: (
        lambda _: EosPlotWidget(
            volumes=[36, 38, 40, 42, 44], energies=[-8.1, -8.35, -8.42, -8.38, -8.25]
        ),
        True,
    ),
    NebPlotWidget: (
        lambda _: NebPlotWidget(
            paths=[
                {"energy": energy, "structure": cubic_structure(3, ["H"], [[x, 0, 0]])}
                for x, energy in ((0, 0), (0.25, 0.55), (0.5, -0.1))
            ]
        ),
        True,
    ),
    PhononModeExplorerWidget: (
        lambda _: PhononModeExplorerWidget(phonons={"modes": _PHONON_MODES}),
        False,
    ),
    TernaryPhaseDiagramWidget: (
        lambda _: TernaryPhaseDiagramWidget(
            entries=[*HULL_ENTRIES, {"composition": {"Fe": 1}, "energy": -8.3}],
            temperature=300,
        ),
        False,  # the composition section draws on a canvas
    ),
    TernaryPlotWidget: (
        lambda _: TernaryPlotWidget(
            series=[{"points": [[1, 0, 0], [0.2, 0.5, 0.3]]}], labels=["Li", "Fe", "O"]
        ),
        True,
    ),
    WulffShapeWidget: (
        lambda _: WulffShapeWidget(
            {"lattice": np.eye(3) * 3.84, "miller_list": [[1, 0, 0], [1, 1, 1]]}
            | {"e_surf_list": [2.2, 1.9]}
        ),
        False,
    ),
    XrdWidget: (lambda _: XrdWidget(structures=NACL), True),
}


def test_cases_cover_every_widget_class() -> None:
    """Every exported MatterVizWidget subclass has a render case."""
    import inspect

    import matterviz.widgets as widgets_mod
    from matterviz.widgets.base import MatterVizWidget

    widget_classes = {
        cls.__name__
        for _, cls in inspect.getmembers(widgets_mod, inspect.isclass)
        if issubclass(cls, MatterVizWidget) and cls is not MatterVizWidget
    }
    assert widget_classes == {cls.__name__ for cls in WIDGET_CASES}


@pytest.mark.parametrize(
    "widget_cls",
    list(WIDGET_CASES),
    ids=lambda cls: cls.__name__,
)
def test_widget_renders_and_exports(
    widget_cls: type[MatterVizWidget], request: pytest.FixtureRequest
) -> None:
    """The widget mounts without error, paints, and exports SVG iff it is vector."""
    factory, vector = WIDGET_CASES[widget_cls]
    widget = factory(request)
    # by name: other tests reload widget modules, which swaps the class objects
    assert type(widget).__name__ == widget_cls.__name__

    report = widget.render_report(timeout=TIMEOUT)
    assert report.error is None, report.error
    assert not report.is_blank, f"{widget_cls.__name__} rendered blank: {report}"

    if not vector:
        with pytest.raises(RuntimeError, match="no vector form"):
            widget.to_img(fmt="svg", timeout=TIMEOUT)
        return
    markup = widget.to_img(fmt="svg", timeout=TIMEOUT).decode()
    svg = ET.fromstring(markup)  # ruff: ignore[suspicious-xml-element-tree-usage] (our own export)
    assert svg.tag == f"{SVG_NS}svg"
    # sized like the live figure, else an <img> falls back to 300x150
    assert float(svg.get("width", 0)) > 100, svg.attrib
    assert float(svg.get("height", 0)) > 100, svg.attrib
    # scales to its container by a rule on its id (CairoSVG blanks inline height: auto)
    rule = f"@media all{{#{svg.get('id')}{{width:100%;height:auto}}}}"
    styles = [node.text for node in svg.iter(f"{SVG_NS}style")]
    assert rule in styles, markup[:300]
    # real content, not just a background: labels and marks
    tags = {node.tag.removeprefix(SVG_NS) for node in svg.iter()}
    assert "text" in tags, f"{widget_cls.__name__} exported no text: {tags}"
    assert tags & {"path", "rect", "circle", "line", "polygon", "polyline"}, tags
    # every panel of multi-panel figures (bands + DOS: root plus both plots)
    min_svgs = 3 if widget_cls.__name__ == "BandsAndDosWidget" else 1
    assert markup.count("<svg") >= min_svgs
    # the page's sans font (on the root, or per text of redrawn HTML figures), not
    # the browser's serif default
    assert "system-ui" in markup
    assert "Times" not in markup
    # static files drop keyboard/pointer wiring and keep 0.01 px coordinates
    assert not re.search(r' (tabindex|role|data-[\w-]+)="', markup)
    assert not re.search(r' (d|x|y|cx|cy|points)="[^"]*\d\.\d{3}', markup)


def test_spacegroups_of_structures_count_in_browser() -> None:
    """Space groups of structures come from moyo in the browser and the export waits
    for them: rocksalt NaCl and KCl add to the given Fm-3m, and a CsCl-type cell
    whose corner Fe is split into two half-occupied sites (merged by their Cartesian
    coordinates, which the synced structures must keep) is Pm-3m.
    """
    split = cubic_structure(2.87, ["Fe", "Fe", "Ni"], [[0] * 3, [0] * 3, [0.5] * 3])
    for site in split["sites"][:2]:
        site["species"] = [{"element": "Fe", "occu": 0.5}]
    widget = mv.spacegroup_sunburst(
        [225, "P6_3/mmc"],
        structures={"NaCl": NACL, "KCl": rocksalt(6.3), "FeNi": split},
    )
    labels = re.findall(r">([^<>]+)</text>", widget.to_img(fmt="svg").decode())
    expected = {"Fm-3m 3", "Pm-3m 1", "P6_3/mmc 1", "cubic 4", "hexagonal 1"}
    assert expected <= set(labels), labels


def test_event_loops_work_around_sync_export() -> None:
    """Sync exports leave no loop behind and work inside a running loop."""
    widget = mv.elements_hist(["Fe2O3", "NaCl"])
    assert b"<svg" in widget.to_img(fmt="svg", timeout=TIMEOUT)
    with pytest.raises(RuntimeError, match="no running event loop"):
        asyncio.get_running_loop()
    assert asyncio.run(asyncio.sleep(0, result="ran")) == "ran"

    async def export_in_loop() -> bytes:
        """Export synchronously while this thread's loop runs, as a notebook cell."""
        return widget.to_img(fmt="png", dpi=72, timeout=TIMEOUT)

    assert asyncio.run(export_in_loop()).startswith(b"\x89PNG")


def test_webgl_pdf_rasterized_past_page_width() -> None:
    """WebGL widgets print as one lossless screenshot at the export scale, keeping a
    requested width past the 1024px page.
    """
    widget = StructureWidget(structure=NACL)
    pdf = widget.to_img(fmt="pdf", dpi=144, width=1300, timeout=TIMEOUT)
    assert pdf.startswith(b"%PDF")
    assert pdf.count(b"/Subtype /Image") == 1
    assert b"/Width 2600" in pdf
    assert b"/DCTDecode" not in pdf


def _in_bundle_page[T](use: Callable[[Page], Coroutine[Any, Any, T]]) -> T:
    """Run ``use`` on a warm page with the bundle loaded, as exports get."""
    esm = ScatterPlotWidget()._resolve_esm()

    async def run() -> T:
        page = await headless._open_warm_page(esm, 1.0, TIMEOUT)
        try:
            return await use(page)
        finally:
            await page.close()

    return headless._run_in_browser_thread(run(), 3 * TIMEOUT)


_RECT = '<rect x="20" y="30" width="10" height="5"/>'
# an exported root: its viewBox at twice the size, scaling to its container
_ROOT = 'id="fig" viewBox="0 0 100 100" width="200" height="200"'
_STYLE = "<style>@media all{#fig{width:100%;height:auto}}</style>"


@pytest.mark.parametrize(
    ("attrs", "content", "expected"),
    [
        # the 10x5 rect at (20, 30) plus the 4 unit pad, the size scaled along
        (
            _ROOT,
            _RECT + _STYLE,
            f'viewBox="16 26 18 13" width="36" height="26">{_RECT}{_STYLE}',
        ),
        (_ROOT, _STYLE, "Error: transparent export painted no pixels"),
        ('viewBox="0 0 100 100"', _RECT, "Error: exported SVG has no numeric width"),
        ('width="200" height="200"', _RECT, "Error: exported SVG has no viewBox"),
    ],
)
def test_transparent_svg_trims_to_painted_pixels(
    attrs: str, content: str, expected: str
) -> None:
    """Transparent SVGs trim to painted pixels, keeping their style; unmeasurable
    ones error.
    """
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" {attrs}>{content}</svg>'
    trim = "([svg, pad]) => matterviz.trim_svg(svg, pad).catch(String)"
    trimmed = _in_bundle_page(lambda page: page.evaluate(trim, [svg, 4]))
    assert expected in trimmed


def test_png_pixels_decoded_exactly() -> None:
    """PNGs decode to exact RGBA, nearly transparent pixels included."""
    rgba = np.random.default_rng(0).integers(0, 256, (30, 50, 4), dtype=np.uint8)
    rgba[..., 3] |= 1  # premultiplying would lose most of the low-alpha colors
    png = headless._encode_png(rgba)
    decoded = _in_bundle_page(lambda page: headless._png_pixels(page, png))
    np.testing.assert_array_equal(decoded, rgba)


class _QuietHandler(SimpleHTTPRequestHandler):
    """Static file server for the split bundle, without request logs."""

    def log_message(self, format: str, *args: object) -> None:  # ruff: ignore[builtin-argument-shadowing]
        """Drop request logs."""


class _ChunkServer(ThreadingHTTPServer):
    """Server whose listen backlog takes the browser's parallel chunk requests."""

    request_queue_size = 256


@pytest.mark.parametrize(
    ("widget_cls", "loads_three"),
    [(ScatterPlotWidget, False), (ScatterPlot3DWidget, True)],
)
def test_split_bundle_loads_only_its_widget_chunks(
    widget_cls: type[MatterVizWidget],
    loads_three: bool,
    request: pytest.FixtureRequest,
) -> None:
    """The split build loads only each widget's chunks: three.js only for 3D."""
    from playwright.sync_api import sync_playwright

    widget = WIDGET_CASES[widget_cls][0](request)
    with contextlib.ExitStack() as stack:
        if build_dir := os.environ.get("MATTERVIZ_ANYWIDGET_DIR"):
            handler = functools.partial(_QuietHandler, directory=build_dir)
            server = stack.enter_context(_ChunkServer(("127.0.0.1", 0), handler))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            stack.callback(server.shutdown)
            origin = f"http://127.0.0.1:{server.server_port}"
        else:  # the pinned remote split build (CI has no local one)
            esm_url = _cdn_url(MATTERVIZ_ANYWIDGET_VERSION, "split/matterviz.js")
            origin = esm_url.removesuffix("/split/matterviz.js")
            try:
                urllib.request.urlopen(esm_url, timeout=10).close()  # ruff: ignore[suspicious-url-open-usage]
            except urllib.error.HTTPError:  # reachable but missing: a real failure
                raise
            except OSError as exc:
                pytest.skip(f"split bundle unreachable (offline?): {exc}")
        html = widget.to_html(esm_url=f"{origin}/split/matterviz.js")
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            page = browser.new_page()
            errors: list[str] = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            fetched: list[str] = []
            page.on("request", lambda req: fetched.append(req.url))
            # same origin as the bundle, so its module imports need no CORS
            page.route(f"{origin}/page.html", lambda route: route.fulfill(body=html))
            page.goto(f"{origin}/page.html")
            page.wait_for_selector(
                ".matterviz-widget svg, .matterviz-widget canvas",
                timeout=TIMEOUT * 1000,
            )
            page.wait_for_load_state("networkidle")
            browser.close()
    assert errors == []
    chunks = [url.removeprefix(f"{origin}/") for url in fetched if url.endswith(".js")]
    assert chunks[0] == "split/matterviz.js"
    assert all(chunk.startswith("split/") for chunk in chunks), chunks
    component = widget_cls.__name__.removesuffix("Widget")
    assert any(chunk.startswith(f"split/{component}-") for chunk in chunks), chunks
    assert any("three" in chunk for chunk in chunks) == loads_three, chunks
