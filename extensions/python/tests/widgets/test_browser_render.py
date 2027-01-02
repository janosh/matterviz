"""Render every widget type in headless Chromium with the real MatterViz bundle.

Python-side tests can't see what only fails in the browser (a bundle rejecting a
payload, a blank canvas, an SVG export missing its size), so each widget type gets
one realistic instance that must render, paint and export. Runs against the bundle
built from this checkout (conftest's MATTERVIZ_ANYWIDGET_DIR).
"""

from __future__ import annotations

import asyncio
import base64
import collections
import contextlib
import dataclasses
import functools
import io
import json
import os
import re
import shutil
import subprocess
import threading
import xml.etree.ElementTree as ET
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from typing import TYPE_CHECKING, Any

import numpy as np
import pytest
from PIL import Image, ImageColor

import matterviz as mv
import matterviz.widgets._headless as headless
from matterviz.widgets import CoordinationBarPlotWidget, HistogramWidget, SankeyWidget
from tests.conftest import (
    _BLANK_FRACTION_JS,
    FCC_SITES,
    ROOT,
    cubic_structure,
    render_report,
    rocksalt,
)


if TYPE_CHECKING:
    from collections.abc import Callable, Iterator, Sequence
    from pathlib import Path

    from matterviz.widgets.base import MatterVizWidget

TIMEOUT = 60  # seconds per render, generous for slow CI runners
# PseudoDojo's oxygen file of the demo page
_REPO = os.path.dirname(os.path.dirname(ROOT))
_OXYGEN_UPF = f"{_REPO}/src/site/pseudopotentials/O_std.upf.gz"
SVG_NS = "{http://www.w3.org/2000/svg}"


NACL = rocksalt(5.6)
FE_O = cubic_structure(3, ["Fe", "O"], [[0, 0, 0], [0.5, 0.5, 0.5]])
MANY_ELEMENTS = cubic_structure(
    5, list("HCNOFPS"), [[idx / 7, idx / 7, 0] for idx in range(7)]
)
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

MAGENTA = "#ff00ff"  # of the 3D scatter's markers: no axis, grid or label paints it

# widget class -> (factory, whether the figure has a vector form). Factories take the
# test request for conftest fixtures. WebGL viewers and 3D plots have no vector form,
# so their SVG export must fail with MatterViz's reason.
WIDGET_CASES: dict[
    type[MatterVizWidget],
    tuple[Callable[[pytest.FixtureRequest], MatterVizWidget], bool],
] = {
    mv.band_structure: (
        lambda req: mv.band_structure(band_structs=_phonons(req, "bands")),
        True,
    ),
    mv.bands_and_dos: (
        lambda req: mv.bands_and_dos(
            band_structs=_phonons(req, "bands"), doses=_phonons(req, "doses")
        ),
        True,
    ),
    mv.bar_plot: (lambda _: mv.elements_hist({"O": 7, "Fe": 3, "Na": 1}), True),
    mv.binned_scatter_plot: (
        lambda _: mv.binned_scatter_plot(series=[{"x": XS, "y": YS}]),
        True,
    ),
    mv.box_plot: (
        lambda _: mv.box_plot(series=[{"y": XS, "label": "a"}, {"y": YS + 1}]),
        True,
    ),
    mv.brillouin_zone: (lambda _: mv.brillouin_zone(structure=NACL), False),
    mv.chem_pot_diagram: (
        lambda _: mv.chem_pot_diagram(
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
    mv.cohp: (lambda _: mv.cohp(_cohpcar()), True),
    mv.composition: (lambda _: mv.composition(composition="LiFePO4"), True),
    mv.convex_hull: (lambda _: mv.convex_hull(entries=HULL_ENTRIES), True),
    CoordinationBarPlotWidget: (
        lambda _: CoordinationBarPlotWidget({"NaCl": NACL, "FeO": FE_O}),
        True,
    ),
    mv.coordination_cutoff_plot: (
        lambda _: mv.coordination_cutoff_plot({"NaCl": NACL, "FeO": FE_O}),
        True,
    ),
    mv.dos: (lambda req: mv.dos(doses=_phonons(req, "doses")), True),
    mv.fermi_surface: (
        lambda _: mv.fermi_surface(band_data=_free_electron_bands()),
        False,
    ),
    mv.heatmap_matrix: (
        lambda _: mv.heatmap_matrix(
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
    # fractions, which no tile shows as its atomic number
    mv.periodic_table: (
        lambda _: mv.periodic_table({"Fe": 3.5, "O": 7.5, "Na": 1.5, "Cl": 2.5}),
        True,
    ),
    mv.phase_diagram: (
        lambda _: mv.phase_diagram(data=_binary_phase_diagram()),
        True,
    ),
    mv.pourbaix_diagram: (lambda _: mv.pourbaix_diagram(ZN_POURBAIX), True),
    mv.rdf_plot: (lambda _: mv.rdf_plot(structures=NACL), True),
    mv.pdf_plot: (lambda _: mv.pdf_plot(NACL, cutoff=8, n_bins=200), True),
    mv.bond_angle_plot: (lambda _: mv.bond_angle_plot(NACL), True),
    mv.topology_plot: (lambda _: mv.topology_plot(NACL, depth=3), True),
    mv.saed_pattern: (
        lambda _: mv.saed_pattern(NACL, spot_radius_range=[5, 25]),
        True,
    ),
    mv.msd_plot: (lambda _: mv.msd_plot([NACL] * 9, show_summary=False), True),
    mv.vacf_plot: (lambda _: mv.vacf_plot([MANY_ELEMENTS] * 9), True),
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
    mv.scatter_plot: (lambda _: mv.density_scatter(XS, YS), True),
    mv.scatter_plot_3d: (
        lambda _: mv.scatter_plot_3d(
            series=[{"x": XS, "y": YS, "z": XS * YS, "point_style": {"fill": MAGENTA}}]
        ),
        False,
    ),
    # structures' space groups come from moyo in the browser, so their bars only
    # show once aria-busy clears
    mv.spacegroup_bar_plot: (
        lambda _: mv.spacegroup_bar_plot([225, 194, 62], structures={"NaCl": NACL}),
        True,
    ),
    mv.spacegroup_sunburst: (
        lambda _: mv.spacegroup_sunburst([225, "P6_3/mmc"], structures=[NACL]),
        True,
    ),
    mv.structure_diff: (lambda _: mv.structure_diff(NACL, RATTLED_NACL), False),
    mv.structure_explorer: (
        lambda _: mv.structure_explorer(
            [NACL, FE_O], [{"x": [0, 1], "y": [0, 1]}], show_elements=True
        ),
        False,
    ),
    mv.structure: (lambda _: mv.structure(structure=NACL), False),
    mv.sunburst: (
        lambda _: mv.chem_sys_hierarchy(["Fe2O3", "NaCl", "Fe"], kind="sunburst"),
        True,
    ),
    mv.trajectory: (lambda _: mv.trajectory(trajectory=[NACL, FE_O]), False),
    mv.treemap: (
        lambda _: mv.chem_sys_hierarchy(["Fe2O3", "NaCl", "Fe"], kind="treemap"),
        True,
    ),
    mv.eos_plot: (
        lambda _: mv.eos_plot(
            volumes=[36, 38, 40, 42, 44], energies=[-8.1, -8.35, -8.42, -8.38, -8.25]
        ),
        True,
    ),
    mv.neb_plot: (
        lambda _: mv.neb_plot(
            paths=[
                {"energy": energy, "structure": cubic_structure(3, ["H"], [[x, 0, 0]])}
                for x, energy in ((0, 0), (0.25, 0.55), (0.5, -0.1))
            ]
        ),
        True,
    ),
    mv.phonon_mode_explorer: (
        lambda _: mv.phonon_mode_explorer(phonons={"modes": _PHONON_MODES}),
        False,
    ),
    mv.ternary_phase_diagram: (
        lambda _: mv.ternary_phase_diagram(
            entries=[*HULL_ENTRIES, {"composition": {"Fe": 1}, "energy": -8.3}],
            temperature=300,
        ),
        False,  # the composition section draws on a canvas
    ),
    mv.pseudopotentials: (
        lambda _: mv.pseudopotentials(_OXYGEN_UPF, view="density"),
        False,
    ),
    mv.ternary_plot: (
        lambda _: mv.ternary_plot(
            series=[{"points": [[1, 0, 0], [0.2, 0.5, 0.3]]}], labels=["Li", "Fe", "O"]
        ),
        True,
    ),
    mv.wulff_shape: (
        lambda _: mv.wulff_shape(
            {"lattice": np.eye(3) * 3.84, "miller_list": [[1, 0, 0], [1, 1, 1]]}
            | {"e_surf_list": [2.2, 1.9]}
        ),
        False,
    ),
    mv.xrd: (lambda _: mv.xrd(structures=NACL), True),
}


@dataclasses.dataclass(frozen=True)
class Drawn:
    """What a figure shows only once its data is drawn.

    Attributes:
        marks: Number of elements by tag in the exported SVG, not counting those in
            ``<defs>`` and clip paths.
        texts: Texts in the exported SVG.
        magenta_px: Fewest ``MAGENTA`` pixels of a PNG export, for canvas figures.
    """

    marks: dict[str, int] = dataclasses.field(default_factory=dict)
    texts: frozenset[str] = frozenset()
    magenta_px: int = 0


# Without data these seven still draw a frame (axes, element tiles, a 3D box) that
# passes every other check of test_widget_renders_and_exports, so their cases name
# what only drawn data adds. The other classes can't be built without data, or
# their empty state fails those checks: a render error, no figure or a blank frame
DRAWN: dict[type[MatterVizWidget], Drawn] = {
    mv.bar_plot: Drawn({"path": 3}, frozenset({"64%", "27%", "9%"})),  # 3 bars
    mv.box_plot: Drawn({"rect": 2}),  # a box per series
    mv.periodic_table: Drawn(texts=frozenset({"3.5", "7.5", "1.5", "2.5"})),
    mv.scatter_plot: Drawn({"path": len(XS)}),  # a marker per point
    mv.scatter_plot_3d: Drawn(magenta_px=1000),  # 300 markers cover ~14,000 px
    # bars of the three given groups, NaCl's from moyo counted with Fm-3m
    mv.spacegroup_bar_plot: Drawn({"path": 3}, frozenset({"1 (25%)", "2 (50%)"})),
    mv.ternary_plot: Drawn({"path": 2}),  # a marker per point
}


def _svg_texts(svg: str | bytes) -> list[str]:
    """Each text an SVG draws."""
    root = ET.fromstring(svg)  # ruff: ignore[suspicious-xml-element-tree-usage] (our own export)
    return ["".join(node.itertext()).strip() for node in root.iter(f"{SVG_NS}text")]


def _drawn_marks(svg: ET.Element) -> collections.Counter[str]:
    """Number of elements by tag that an SVG draws: none in defs or clip paths."""
    unpainted = {
        node
        for parent in svg.iter()
        if parent.tag in (f"{SVG_NS}defs", f"{SVG_NS}clipPath")
        for node in parent.iter()
    }
    return collections.Counter(
        node.tag.removeprefix(SVG_NS) for node in svg.iter() if node not in unpainted
    )


def test_cases_cover_every_widget_class() -> None:
    """Every MatterVizWidget has a render case; grid exports draw the shared legend."""
    import inspect

    import matterviz.widgets as widgets_mod
    from matterviz.widgets.base import MatterVizWidget

    widget_classes = {
        cls.__name__
        for _, cls in inspect.getmembers(widgets_mod, inspect.isclass)
        if issubclass(cls, MatterVizWidget) and cls is not MatterVizWidget
    }
    assert widget_classes - {"SharedLegendWidget"} == {
        cls.__name__ for cls in WIDGET_CASES
    }


@pytest.mark.parametrize(
    "widget_cls",
    list(WIDGET_CASES),
    ids=lambda cls: cls.__name__,
)
def test_widget_renders_and_exports(
    widget_cls: type[MatterVizWidget], request: pytest.FixtureRequest
) -> None:
    """The widget mounts without error, paints its data (not only an empty frame),
    and exports SVG iff it is vector.
    """
    factory, vector = WIDGET_CASES[widget_cls]
    drawn = DRAWN.get(widget_cls, Drawn())
    widget = factory(request)
    # by name: other tests reload widget modules, which swaps the class objects
    assert type(widget).__name__ == widget_cls.__name__
    # a padding in the widget's css insets the figure: sized by a box that counted
    # its padding, plots ran 2 * padding past it
    own_css = widget.trait_values()["css"] or ""
    widget.set_trait("css", f"{own_css}; padding: 24px")

    report = render_report(widget, timeout=TIMEOUT)
    assert report.error is None
    assert report.overflow <= 2, report
    # painted, not a blank frame or a lone "Computing..." spinner (~0.99)
    assert report.blank_fraction < 0.98, report
    # and inside the box its root was given, not cut off at an edge
    assert not report.clipped, report
    # WebGL viewers and 3D plots draw on a canvas
    assert report.content_type != "empty"
    assert (report.content_type == "canvas") >= (not vector), report

    if drawn.magenta_px:
        png = widget.to_img(fmt="png", dpi=72, timeout=TIMEOUT)
        red, green, blue = np.asarray(Image.open(io.BytesIO(png)).convert("RGB")).T
        # shaded by the scene's lights, so not exactly MAGENTA
        n_magenta = ((red > 150) & (green < 100) & (blue > 150)).sum()
        assert n_magenta >= drawn.magenta_px, f"{n_magenta} magenta pixels"
    if not vector:
        assert not drawn.marks, "marks and texts are checked in the SVG export"
        assert not drawn.texts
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
    # every text the live widget shows, HTML laid over the plot included (legend, color
    # bar, metrics badge, titles): matched whole, or word by word where a line was split
    drawn_text = [
        " ".join("".join(node.itertext()).split()) for node in svg.iter(f"{SVG_NS}text")
    ]
    joined, words = (
        "".join(drawn_text).replace(" ", ""),
        set(" ".join(drawn_text).split()),
    )
    dropped = [
        text
        for text in report.texts
        if text.replace(" ", "") not in joined and not set(text.split()) <= words
    ]
    assert dropped == [], f"{widget_cls.__name__} SVG lacks text the widget shows"
    assert tags & {"path", "rect", "circle", "line", "polygon", "polyline"}, tags
    # the data itself, where the frame alone would pass
    marks = _drawn_marks(svg)
    assert {tag: marks[tag] for tag in drawn.marks} == drawn.marks
    assert drawn.texts <= set(drawn_text), sorted(drawn.texts - set(drawn_text))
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


# A canvas, SVG or HTML figure and no notice that one is still being computed. Brillouin
# zones draw before WebAssembly finds their k-path.
_OFFLINE_DRAWN_JS = """() => {
  const root = document.querySelector("#widget-root")
  const figures = [...root.querySelectorAll("canvas, svg, .periodic-table, .grid")]
  const figure = figures.some((node) => {
    const { width, height } = node.getBoundingClientRect()
    return Math.min(width, height) >= 50
  })
  const needs_path = location.pathname.includes("BrillouinZone")
  return figure && !/Computing|Loading/.test(root.innerText) &&
    (!needs_path || root.querySelector(".sym-label"))
}"""


def test_every_widget_draws_from_an_offline_page(
    request: pytest.FixtureRequest, tmp_path: Path
) -> None:
    """Each widget type's to_html(inline=True) page, which embeds only the parts of the
    bundle its type needs, draws without errors.
    """
    pages = {cls.__name__: f"{tmp_path}/{cls.__name__}.html" for cls in WIDGET_CASES}
    for widget_cls, (factory, _vector) in WIDGET_CASES.items():
        factory(request).to_html(pages[widget_cls.__name__], inline=True)

    async def problems(path: str, slots: asyncio.Semaphore) -> list[str]:
        async with slots, await (await headless._get_browser()).new_page() as page:
            errors: list[str] = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.on(
                "console",
                lambda msg: errors.append(msg.text) if msg.type == "error" else None,
            )
            await page.goto(f"file://{path}", wait_until="domcontentloaded")
            try:
                await page.wait_for_function(_OFFLINE_DRAWN_JS, timeout=20_000)
            except headless._TIMEOUT_ERRORS as exc:
                errors.append(str(exc))
            return errors

    async def check_all() -> list[list[str]]:
        slots = asyncio.Semaphore(4)
        return await asyncio.gather(*(problems(path, slots) for path in pages.values()))

    found = headless._run_in_browser_thread(check_all(), budget=5 * TIMEOUT)
    assert {name: errs for name, errs in zip(pages, found, strict=True) if errs} == {}


@pytest.mark.parametrize(
    "widget_cls",
    [
        cls
        for cls, (_, vector) in WIDGET_CASES.items()
        if vector and "title" in cls.class_trait_names()
    ],
    ids=lambda cls: cls.__name__,
)
def test_title_and_axis_label_show_in_figure(
    widget_cls: type[MatterVizWidget], request: pytest.FixtureRequest
) -> None:
    """A title and x-axis label set from Python show in the plot a widget wraps."""
    widget = WIDGET_CASES[widget_cls][0](request)
    widget.set_trait("title", "Some title")
    expected = {"Some title"}
    if widget.has_trait("x_axis"):
        widget.set_trait("x_axis", {"label": "Some axis"})
        expected.add("Some axis")
    texts = set(_svg_texts(widget.to_img(fmt="svg", timeout=TIMEOUT)))
    assert expected <= texts, sorted(expected - texts)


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
    widget = mv.elements_hist({"O": 3, "Fe": 2, "Na": 1, "Cl": 1})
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
    widget = mv.structure(structure=NACL)
    pdf = widget.to_img(fmt="pdf", dpi=144, width=1300, timeout=TIMEOUT)
    assert pdf.startswith(b"%PDF")
    assert pdf.count(b"/Subtype /Image") == 1
    assert b"/Width 2600" in pdf
    assert b"/DCTDecode" not in pdf


def _line_plot(color: str, **kwargs: Any) -> MatterVizWidget:
    """A plot whose background is ``color``."""
    css = f"background: {color}; {kwargs.pop('css', '')}"
    return mv.scatter_plot([{"x": [0, 1], "y": [0, 1]}], css=css, **kwargs)


def _color_boxes(png: bytes, colors: Sequence[str]) -> list[tuple[int, ...] | None]:
    """Bounding box of each color's pixels: left, top, right, bottom."""
    pixels = np.asarray(Image.open(io.BytesIO(png)).convert("RGB"))
    boxes: list[tuple[int, ...] | None] = []
    for color in colors:
        rows, cols = np.nonzero((pixels == ImageColor.getrgb(color)).all(axis=-1))
        box = (cols.min(), rows.min(), cols.max() + 1, rows.max() + 1)
        boxes.append(tuple(map(int, box)) if len(rows) else None)
    return boxes


def test_grid_to_img_lays_out_columns_of_stacks() -> None:
    """One tall panel beside two stacked ones, columns 2:1, share the given size.
    Without a height, rows are as tall as a plot is by default, or as its css says.
    """
    colors = ["#ff0000", "#00ff00", "#0000ff"]
    tall, top, bottom = map(_line_plot, colors)
    grid = mv.widget_grid([tall, mv.widget_grid([top, bottom], 1)], n_cols=[2, 1])
    png = grid.to_img(width=608, height=308, dpi=72, timeout=TIMEOUT)
    assert Image.open(io.BytesIO(png)).size == (608, 308)
    # 8 px between columns and rows. Above each panel, its empty title's half gaps
    expected = [(0, 4, 400, 308), (408, 4, 608, 150), (408, 162, 608, 308)]
    assert _color_boxes(png, colors) == expected

    plots = [_line_plot(colors[0]), _line_plot(colors[1], css="height: 90px")]
    png = mv.widget_grid(plots, 1).to_img(dpi=72, timeout=TIMEOUT)
    boxes = [box for box in _color_boxes(png, colors[:2]) if box]
    assert [box[3] - box[1] for box in boxes] == [350, 90]
    assert Image.open(io.BytesIO(png)).width == 400


def test_grid_exports_vector_panels_beside_3d_ones() -> None:
    """PDFs are one page holding a 3D panel's pixels and a plot's text, SVGs too."""
    plot = mv.scatter_plot([{"x": [0, 1], "y": [0, 1]}])
    grid = mv.widget_grid({"Salt": mv.structure(structure=NACL), "Plot": plot})
    export = functools.partial(grid.to_img, width=700, height=300, dpi=72)
    pdf = export(fmt="pdf")
    assert len(re.findall(rb"/Type /Page\b", pdf)) == 1
    assert pdf.count(b"/Subtype /Image") == 1
    assert b"/Font" in pdf
    svg = export(fmt="svg").decode()
    assert re.search(r'<svg[^>]* width="700" height="300"', svg)
    assert {"Salt", "Plot", "0", "1"} <= set(_svg_texts(svg))
    assert "<image" in svg


def test_grid_shared_legend_and_letters_export() -> None:
    """A grid's one legend lists each entry once, and letters mark the panels. A plot
    shown without the grid has its own legend again, and a grid of plots without entries
    has none.
    """

    def count(widget: Any, *texts: str) -> list[int]:
        svg = widget.to_img(fmt="svg", width=700, height=300, timeout=TIMEOUT)
        return [_svg_texts(svg).count(text) for text in texts]

    xy = {"x": [0, 1], "y": [0, 1]}
    both = mv.scatter_plot([{**xy, "label": "Ada"}, {**xy, "label": "Bob"}])
    plots = [both, mv.scatter_plot([{**xy, "label": "Ada"}])]
    grid = mv.widget_grid(plots, shared_legend=True, letters=True)
    assert count(grid, "Ada", "Bob", "(a)", "(b)") == [1, 1, 1, 1]
    assert count(both, "Ada", "Bob") == [1, 1]
    empty = mv.widget_grid([mv.scatter_plot([xy])], shared_legend=True, letters=True)
    assert count(empty, "(a)", "0") == [1, 2]


def test_font_files_draw_and_travel_with_svg(tmp_path: Path) -> None:
    """A font file draws the text in its family, is embedded in SVGs and stays out of
    later exports. An unreadable one raises.
    """
    matplotlib = pytest.importorskip("matplotlib")  # for a font file
    font_path = f"{matplotlib.get_data_path()}/fonts/ttf/cmtt10.ttf"
    title = {"text": "title", "font": {"font_family": "Typed"}}
    widget = mv.scatter_plot([{"x": [0, 1], "y": [0, 1]}], title=title)
    export = functools.partial(widget.to_img, dpi=72, timeout=TIMEOUT)
    plain = export()
    fonts = {"Typed": font_path}
    assert export(fonts=fonts) != plain
    assert export() == plain
    svg = export(fmt="svg", fonts=fonts).decode()
    assert svg.count("@font-face") == 1
    assert 'font-family:"Typed"' in svg
    (tmp_path / "bad.ttf").write_bytes(b"no font")
    with pytest.raises(RuntimeError, match="font failed to load"):
        export(fonts={"Typed": f"{tmp_path}/bad.ttf"})
    with pytest.raises(FileNotFoundError):
        export(fonts={"Typed": f"{tmp_path}/none.ttf"})


@pytest.fixture(scope="module")
def bundle_eval() -> Iterator[Callable[[str, Any], Any]]:
    """``evaluate(js, arg)`` on a warm 1x page with the bundle, as exports get."""
    run = functools.partial(headless._run_in_browser_thread, budget=3 * TIMEOUT)
    esm = mv.scatter_plot()._resolve_esm()
    page = run(headless._open_warm_page(esm, 1.0, gpu=False, fonts=(), wait_s=TIMEOUT))
    yield lambda js, arg: run(page.evaluate(js, arg))
    run(page.close())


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
    attrs: str, content: str, expected: str, bundle_eval: Callable[[str, Any], Any]
) -> None:
    """Transparent SVGs trim to painted pixels, keeping their style; unmeasurable
    ones error.
    """
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" {attrs}>{content}</svg>'
    trimmed = bundle_eval("(svg) => matterviz.trim_svg(svg).catch(String)", svg)
    assert expected in trimmed


def _png(rgba: np.ndarray) -> str:
    """Base64 PNG of an RGBA array, as screenshots go to the page."""
    buffer = io.BytesIO()
    Image.fromarray(rgba).save(buffer, "png")
    return headless._b64(buffer.getvalue())


@pytest.mark.parametrize(
    ("painted", "expected"),  # (left, top, right, bottom) and (x, y, width, height)
    [
        ((30, 20, 50, 45), (26, 16, 28, 33)),  # the painted box plus 4 px of margin
        ((2, 0, 99, 58), (0, 0, 100, 60)),  # which stays within the screenshot
        ((99, 59, 100, 60), (95, 55, 5, 5)),  # one corner pixel
        (None, None),  # nothing painted
    ],
)
def test_painted_clip(
    painted: tuple[int, int, int, int] | None,
    expected: tuple[int, int, int, int] | None,
    bundle_eval: Callable[[str, Any], Any],
) -> None:
    """painted_clip bounds a screenshot's pixels with alpha > 0 plus a margin."""
    rgba = np.zeros((60, 100, 4), np.uint8)
    rgba[..., :3] = 255  # colors don't count,
    if painted:
        left, top, right, bottom = painted
        rgba[top:bottom, left:right, 3] = 1  # any alpha does
    clip = bundle_eval("(png) => matterviz.painted_clip(png)", _png(rgba))
    names = ("x", "y", "width", "height")
    assert clip == (expected and dict(zip(names, expected, strict=True)))


def test_blank_fraction(bundle_eval: Callable[[str, Any], Any]) -> None:
    """render_report's blank fraction is the most common color's pixel share."""
    rgba = np.full((8, 8, 4), 255, np.uint8)
    rgba[:2, :3] = (1, 2, 3, 255)  # 6 of 64 pixels
    rgba[7, 7] = (255, 255, 254, 255)  # colors one level apart differ
    blank = bundle_eval(_BLANK_FRACTION_JS, _png(rgba))
    assert blank == 57 / 64


@pytest.mark.parametrize(
    ("dpi", "root_size"),
    [(72, (500, 350)), (100, (500, 350)), (150, (500, 350)), (72, (1300, 900))],
)
def test_transparent_export_trims_to_painted_pixels(
    dpi: int, root_size: tuple[int, int]
) -> None:
    """Transparent PNGs keep exactly the margin around their painted pixels at
    whole and fractional device scales and past the 1024x768 page, with gray theme
    text on no backdrop; the SVG trims to the same box.
    """
    root_width, root_height = root_size
    widget = mv.scatter_plot(series=[{"x": [0, 1, 2], "y": [0, 1, 4]}])
    export = functools.partial(
        widget.to_img,
        width=root_width,
        height=root_height,
        timeout=TIMEOUT,
        transparent=True,
    )
    png = export(dpi=dpi)
    rgba = np.asarray(Image.open(io.BytesIO(png)))
    height, width, n_channels = rgba.shape
    assert n_channels == 4
    assert root_width * dpi / 72 - 100 < width < root_width * dpi / 72  # trimmed
    assert root_height * dpi / 72 - 100 < height < root_height * dpi / 72
    rows, cols = np.nonzero(rgba[..., 3])
    margins = (rows.min(), cols.min(), height - 1 - rows.max(), width - 1 - cols.max())
    assert margins == (round(4 * dpi / 72),) * 4
    opaque = rgba[rgba[..., 3] == 255][:, :3]
    assert (opaque == 128).all(axis=1).any()  # theme text and axes in mid gray,
    assert not (opaque < 100).all(axis=1).any()  # not the light theme's dark gray
    if dpi == 72:  # one SVG unit per pixel
        markup = export(fmt="svg").decode()
        root = re.search(r"<svg[^>]*>", markup)
        assert root is not None
        attrs = dict(re.findall(r' ([\w-]+)="([^"]*)"', root.group()))
        assert attrs["fill"] == "rgb(128, 128, 128)"
        assert (float(attrs["width"]), float(attrs["height"])) == (width, height)
        assert attrs["viewBox"].split()[2:] == [attrs["width"], attrs["height"]]


def _png_pixels(png: bytes) -> np.ndarray:
    """RGBA pixels of a PNG or JPEG, as [height, width, 4]."""
    return np.asarray(Image.open(io.BytesIO(png)).convert("RGBA"))


def _read_frames(paths: list[str]) -> list[bytes]:
    """Bytes of the frame files at ``paths``."""
    frames = []
    for path in paths:
        with open(path, "rb") as file:
            frames.append(file.read())
    return frames


# NaCl whose sites carry numbers, which docks an `auto` site table in a wide viewer
NACL_MAGMOMS = {
    **NACL,
    "sites": [site | {"properties": {"magmom": 1.0}} for site in NACL["sites"]],
}


@pytest.mark.parametrize(
    ("traits", "n_legends", "n_site_tables"),
    [
        ({}, 1, 0),  # an `auto` site table stays closed in exports
        ({"show_legend": False}, 0, 0),
        ({"site_sidebar": True}, 1, 1),
    ],
)
def test_headless_structure_shows_legend_and_site_table_as_asked(
    traits: dict[str, Any], n_legends: int, n_site_tables: int
) -> None:
    """A wide headless structure draws its legend unless ``show_legend`` is off and
    docks its site table only when ``site_sidebar`` asks for it.
    """
    widget = mv.structure(NACL_MAGMOMS, **traits)
    job = widget._render_job(dpi=72, timeout=TIMEOUT, width=1100, height=500)

    async def count() -> list[int]:
        """Legends and docked site tables of the mounted widget."""
        inputs = headless._RenderInputs(**job)
        async with headless._mounted_widget(inputs) as (page, render_error):
            assert render_error is None
            selectors = (".atom-legend", ".docked-sidebar-row")
            return [await page.locator(css).count() for css in selectors]

    counts = headless._run_in_browser_thread(count(), 3 * TIMEOUT)
    assert counts == [n_legends, n_site_tables]


@functools.cache
def _view_pixels(traits_json: str) -> np.ndarray:
    """Pixels of a small scene-only PNG of rattled NaCl with camera traits (as JSON,
    so each view renders once).
    """
    traits = json.loads(traits_json)
    widget = mv.structure(RATTLED_NACL, show_legend=False, gizmo=False, **traits)
    return _png_pixels(widget.to_img(dpi=72, width=240, height=180, timeout=TIMEOUT))


@pytest.mark.parametrize(
    ("traits", "base"),
    [
        ({"camera_direction": [1, 0.2, 0.1]}, {}),
        ({"camera_up": [1, 0, 0]}, {"camera_direction": [0.3, 0.4, 1]}),
        ({"camera_target": [2.0, 3.5, 2.8]}, {"camera_position": [3, 14, 6]}),
        ({"camera_projection": "perspective"}, {}),
        ({"fov": 70}, {"camera_projection": "perspective"}),
        ({"initial_zoom": 0.4}, {}),
        ({"rotation": [0.4, 0.9, 0]}, {}),
    ],
    ids=lambda val: "+".join(val) or "default",
)
def test_camera_traits_set_the_exported_view(
    traits: dict[str, Any], base: dict[str, Any]
) -> None:
    """Each camera trait changes the exported image of a view differing only by it."""
    pixels = _view_pixels(json.dumps(base | traits))
    base_pixels = _view_pixels(json.dumps(base))
    assert pixels.shape == base_pixels.shape
    # a moved camera redraws the atoms elsewhere: over 2% of the pixels change
    assert (pixels != base_pixels).any(axis=-1).mean() > 0.02


def _frame_paths(frames: list[Any]) -> list[str]:
    """Paths of the frames to_frames wrote."""
    return [frame.path for frame in frames]


def test_to_frames_films_a_turntable(tmp_path: Path) -> None:
    """to_frames mounts once and writes the frames of a looping turntable: the same
    bytes on every run, the first frame the view ``to_img`` exports, on its backdrop.
    """
    traits = {"camera_direction": [0.3, 0.4, 1], "show_legend": False, "gizmo": False}
    widget = mv.structure(RATTLED_NACL, **traits)
    film = functools.partial(
        widget.to_frames, duration=0.5, fps=8, width=400, height=300, fmt="png",
        gpu=False, timeout=TIMEOUT,
    )  # fmt: skip
    paths = _frame_paths(film(f"{tmp_path}/turn"))
    assert paths == [f"{tmp_path}/turn/frame_{idx:05d}.png" for idx in range(4)]
    frames = _read_frames(paths)
    assert frames == _read_frames(_frame_paths(film(f"{tmp_path}/again")))
    first, quarter_turn, _, last = map(_png_pixels, frames)
    assert first.shape == (300, 400, 4)
    # the turn is split evenly and stops a step short of where it started, so it
    # loops: frame k of 4 is frame 2k of the same turn in 8 frames
    assert (first != last).any(axis=-1).mean() > 0.02
    finer = _read_frames(_frame_paths(film(f"{tmp_path}/finer", duration=1)))
    # the same pose sampled at other times: pixels differ only where f64 round-off
    # tips an edge pixel, under 0.1% of them
    for coarse, fine in ((quarter_turn, finer[2]), (last, finer[6])):
        assert (coarse != _png_pixels(fine)).any(axis=-1).mean() < 1e-3
    still = _png_pixels(widget.to_img(dpi=72, width=400, height=300, timeout=TIMEOUT))
    # the film redraws the scene on its backdrop: all but the viewer's rounded corners
    # (28 of 120,000 pixels when written) match the screenshot
    assert (first[20, 20] == still[20, 20]).all()
    assert first[20, 20, 3] == 255
    assert (first == still).all(axis=-1).mean() > 0.999
    # no turns hold the view, and a transparent background keeps the alpha channel
    held = _frame_paths(
        film(
            f"{tmp_path}/held",
            camera={"preset": "turntable", "turns": 0},
            background="transparent",
        )
    )
    held_pixels = list(map(_png_pixels, _read_frames(held)))
    assert all((pixels == held_pixels[0]).all() for pixels in held_pixels)
    assert held_pixels[0][0, 0, 3] == 0
    assert (held_pixels[0][..., 3] == 255).mean() > 0.02  # the atoms stay opaque
    # a translucent background blends over the backdrop, so frames stay opaque
    (tinted,) = _read_frames(
        _frame_paths(
            film(
                f"{tmp_path}/tinted", duration=1 / 8, background="rgba(255, 0, 0, 0.5)"
            )
        )
    )
    tinted_pixels = _png_pixels(tinted)
    assert (tinted_pixels[..., 3] == 255).all()
    blend = (
        np.array([255, 0, 0]) + first[20, 20, :3]
    ) / 2  # half red over the backdrop
    np.testing.assert_allclose(tinted_pixels[20, 20, :3], blend, rtol=0, atol=1)


def test_film_frames_arrive_in_order() -> None:
    """Frames whose encoders finish in random order arrive in the order of the film, and
    a receiver that raises on the last one fails the film but not the next.
    """
    widget = mv.structure(RATTLED_NACL, show_legend=False, gizmo=False)
    encoded = "const blob = await canvas.convertToBlob(options)"
    late = "await new Promise((done) => setTimeout(done, 1000 * Math.random()))"
    assert widget._resolve_esm().count(encoded) == 1
    n_frames = 12  # more than there are encoders
    film = functools.partial(
        widget._film, duration=1, fps=n_frames, camera=None, fit=None, background=None,
        width=120, height=90, fmt="png", quality=90, gpu=False, timeout=TIMEOUT,
    )  # fmt: skip
    in_order: list[bytes] = []
    film(lambda image, _camera: in_order.append(image))
    assert len(set(in_order)) == n_frames

    widget._esm_text = widget._resolve_esm().replace(encoded, f"{encoded};{late}")
    frames: list[bytes] = []

    def fail_on_last(image: bytes, _camera: object) -> None:
        frames.append(image)
        if len(frames) == n_frames:
            raise OSError("disk full")

    for _ in range(2):
        frames.clear()
        with pytest.raises(RuntimeError, match="disk full") as exc_info:
            film(fail_on_last)
        assert isinstance(exc_info.value.__cause__, OSError)
        assert frames == in_order


def test_to_frames_holds_a_playing_trajectory(tmp_path: Path) -> None:
    """A trajectory that plays by itself stays at its current step while filmed."""
    widget = mv.trajectory(trajectory=[NACL, FE_O] * 5, auto_play=True, fps=20)
    frames = widget.to_frames(
        f"{tmp_path}/held/", duration=1, fps=4, width=400, height=300, gpu=False,
        camera={"preset": "turntable", "turns": 0}, fmt="png", timeout=TIMEOUT,
    )  # fmt: skip
    paths = _frame_paths(frames)
    assert paths == [f"{tmp_path}/held/frame_{idx:05d}.png" for idx in range(4)]
    assert len(set(_read_frames(paths))) == 1


# four atoms far apart in a 12 Å cube, to find each one's disk in a frame
SPREAD_CU = cubic_structure(
    12,
    ["Cu"] * 4,
    [[0.15, 0.25, 0.3], [0.75, 0.25, 0.4], [0.4, 0.8, 0.15], [0.5, 0.5, 0.85]],
)
SPREAD_CU_XYZ = 12 * np.array(
    [[0.15, 0.25, 0.3], [0.75, 0.25, 0.4], [0.4, 0.8, 0.15], [0.5, 0.5, 0.85]]
)


def _painted(path: str) -> np.ndarray:
    """Which pixels of a transparent frame something is drawn on."""
    with open(path, "rb") as file:
        return _png_pixels(file.read())[..., 3] > 128


@pytest.mark.parametrize(
    "traits",
    [
        {"camera_direction": [0.8, 0.5, 0.33]},
        {"camera_projection": "perspective", "fov": 10, "camera_up": [0, 0, 1]},
        {"rotation": [0.4, 0.9, 0], "camera_direction": [0.3, 0.12, 0.95]},
    ],
    ids=["orthographic", "perspective", "rotated"],
)
def test_frame_cameras_place_atoms_where_they_are_drawn(
    traits: dict[str, Any], tmp_path: Path
) -> None:
    """Each frame's camera projects the atoms' Cartesian positions onto the centers
    of their drawn disks, also while the camera turns and when the view is rotated.
    """
    widget = mv.structure(
        SPREAD_CU, show_bonds="never", show_image_atoms=False, gizmo=False,
        show_legend=False, show_cell_vectors=False, cell_edge_opacity=0,
        atom_radius=0.5, **traits,
    )  # fmt: skip
    up = traits.get("camera_up", [0, 1, 0])
    frames = widget.to_frames(
        f"{tmp_path}/frames", duration=0.5, fps=6, width=400, height=300,
        camera={"preset": "turntable", "turns": 0.2, "up": up}, fit=0.9,
        background="transparent", fmt="png", gpu=False, timeout=TIMEOUT,
    )  # fmt: skip
    assert {frame.camera.projection for frame in frames} == {
        traits.get("camera_projection", "orthographic")
    }
    rows, cols = np.mgrid[:300, :400] + 0.5  # pixel centers
    n_checked = 0
    for frame in frames:
        painted = _painted(frame.path)
        pixels, scale = frame.camera.project(SPREAD_CU_XYZ)
        apart = np.linalg.norm(pixels[:, None] - pixels[None], axis=-1)
        np.fill_diagonal(apart, np.inf)
        for (col, row), per_angstrom, nearest in zip(
            pixels, scale, apart.min(axis=1), strict=True
        ):
            if nearest < 1.5 * per_angstrom:  # another atom's disk overlaps this one
                continue
            n_checked += 1
            # the atom's disk: painted pixels within its projected radius (0.5 Å)
            disk = painted & (np.hypot(cols - col, rows - row) < 0.75 * per_angstrom)
            assert disk.sum() > 20
            # a disk's centroid is its center: measured within 0.16 px; antialiased
            # edges and a sphere's perspective outline (an ellipse, off center by
            # ~1e-3 of its size at 10°) stay far below 0.5 px
            center = [cols[disk].mean(), rows[disk].mean()]
            np.testing.assert_allclose(center, [col, row], rtol=0, atol=0.5)
        # the camera looks along its direction from its position, up the frame
        camera = frame.camera
        ahead, _ = camera.project(camera.position + 50 * camera.direction)
        np.testing.assert_allclose(ahead[0], [200, 150], rtol=0, atol=1e-6)
    assert n_checked >= 2 * len(frames)


def _down_z(zooms: list[tuple[float, float]], pan: list[float]) -> dict[str, Any]:
    """An orthographic flight down -z through (time, zoom) keyframes, panned by ``pan``
    (shares of the frame's width and height).
    """
    keyframes = [
        {"time": time, "position": [0, 0, 20], "target": [0, 0, 0],
         "quaternion": [0, 0, 0, 1], "projection": "orthographic", "zoom": zoom,
         "fov": 50, "pan": pan}
        for time, zoom in zooms
    ]  # fmt: skip
    return {"interpolation": "linear", "keyframes": keyframes}


# zoom tripled at frame 6 of 26 alone, one of the two the 24 evenly spread probes skip
_SPIKE = _down_z([(0, 1), (5 / 25, 1), (6 / 25, 3), (7 / 25, 1), (1, 1)], [0, 0])
# the scene shrinks towards the target, off center, as the camera backs off
_PANNED = _down_z([(0, 1), (1, 1)], [0.25, -0.1])


OUTSIDE = {"camera_direction": [0.3, 0.4, 1]}


@pytest.mark.parametrize(
    ("projection", "fit", "camera", "fps", "view"),
    [
        ("orthographic", 0.6, None, 4, OUTSIDE),
        ("perspective", 0.6, None, 4, OUTSIDE),
        # the edge itself reads as clipping: fills to 0.98
        ("perspective", 1, None, 4, OUTSIDE),
        # a small share, which only a tolerance of half a probe pixel lets settle
        ("orthographic", 0.2, None, 4, OUTSIDE),
        # a camera inside the cell fills the frame: backs off first
        ("perspective", 0.6, None, 4, {"camera_position": [4.5, 5, 8.5]}),
        # the close-up at a keyframe is measured too, not cut off
        ("orthographic", 0.6, _SPIKE, 26, OUTSIDE),
        ("orthographic", 0.6, _PANNED, 4, OUTSIDE),
        # near atoms outgrow the frame where a proportional step would fit them
        ("perspective", 0.98, None, 4, {"fov": 50}),
    ],
)
def test_to_frames_fits_the_scene_over_the_whole_film(
    projection: str,
    fit: float,
    camera: dict[str, Any] | None,
    fps: int,
    view: dict[str, Any],
    tmp_path: Path,
) -> None:
    """Fit moves the camera so the scene's farthest drawn pixel from the center, over
    every frame, lies that share of the way to the frame's edge.
    """
    widget = mv.structure(
        RATTLED_NACL, camera_projection=projection, gizmo=False, show_legend=False,
        **view,
    )  # fmt: skip
    frames = widget.to_frames(
        f"{tmp_path}/fit", duration=1, fps=fps, width=400, height=300, fit=fit,
        camera=camera,
        background="transparent", fmt="png", gpu=False, timeout=TIMEOUT,
    )  # fmt: skip
    reach = 0.0
    for frame in frames:
        rows, cols = np.nonzero(_painted(frame.path))
        reach = max(
            reach,
            np.abs(cols + 0.5 - 200).max() / 200,
            np.abs(rows + 0.5 - 150).max() / 150,
        )
    # the fit stops within 1% of the share or half a probe pixel (1/300); the alpha
    # threshold here (128, the fit's is 8) puts antialiased edge pixels on either
    # side: allow 1.5 px of 150 more
    target = min(fit, 0.98)
    assert abs(reach - target) < max(0.01 * target, 1 / 300) + 1.5 / 150


@pytest.mark.parametrize(
    ("widget", "options", "message"),
    [
        (mv.structure(NACL), {"camera": {"preset": "spiral"}}, "camera preset"),
        (
            mv.structure(NACL),
            {"camera": _down_z([(0, 1), (1, 1)], [0.3, 0]), "fit": 0.5},
            "a pan puts the camera's target",
        ),
        (mv.structure(NACL), {"background": "inherit"}, "Invalid background color"),
        (mv.scatter_plot(series=[{"x": [0, 1], "y": [0, 1]}]), {}, "no 3D scene"),
    ],
)
def test_to_frames_rejects_what_it_cannot_film(
    widget: MatterVizWidget, options: dict[str, Any], message: str, tmp_path: Path
) -> None:
    """Settings only the page can check and widgets without a 3D scene raise, writing
    no frame (plan_movie's other rejections are unit-tested in camera-flight.test.ts).
    """
    options = {"width": 400, "height": 300, "gpu": False, "timeout": TIMEOUT} | options
    with pytest.raises(RuntimeError, match=message):
        widget.to_frames(f"{tmp_path}/frames", **options)
    assert not os.path.isdir(f"{tmp_path}/frames")


FFPROBE = shutil.which("ffprobe")


@pytest.mark.skipif(FFPROBE is None, reason="needs FFmpeg")
@pytest.mark.parametrize(("ext", "codec"), [("mp4", "h264"), ("webm", "vp9")])
def test_to_video_encodes_every_frame(ext: str, codec: str, tmp_path: Path) -> None:
    """to_video encodes the filmed frames at the requested size, rate and length, in
    colors players read right: tagged as sRGB and converted with BT.709's matrix.
    """
    widget = mv.structure(RATTLED_NACL)
    path = widget.to_video(
        f"{tmp_path}/films/turn.{ext}", duration=0.5, fps=8, width=400, height=300,
        background="rgb(224, 48, 32)", gpu=False, timeout=TIMEOUT,
    )  # fmt: skip
    assert path == f"{tmp_path}/films/turn.{ext}"
    colors = "color_space,color_transfer,color_primaries"
    probe = subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
        [str(FFPROBE), "-v", "error", "-count_frames", "-show_entries",
         f"stream=codec_name,width,height,{colors},avg_frame_rate,nb_read_frames",
         "-of", "csv=p=0", path],
        capture_output=True, text=True, check=True,
    )  # fmt: skip
    assert probe.stdout.strip() == f"{codec},400,300,bt709,iec61966-2-1,bt709,8/1,4"
    decode = ["-vf", "scale=in_color_matrix=bt709,crop=2:2:0:0", "-frames:v", "1"]
    corner = subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
        [str(shutil.which("ffmpeg")), "-v", "error", "-i", path, *decode,
         "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True, check=True,
    ).stdout  # fmt: skip
    # the SD matrix would shift red by 15 and green by 17
    np.testing.assert_allclose(list(corner[:3]), [224, 48, 32], rtol=0, atol=4)


class _QuietHandler(SimpleHTTPRequestHandler):
    """Static file server for the split bundle, without request logs."""

    def log_message(self, format: str, *args: object) -> None:  # ruff: ignore[builtin-parameter-shadowing]
        """Drop request logs."""


class _ChunkServer(ThreadingHTTPServer):
    """Server whose listen backlog takes the browser's parallel chunk requests."""

    request_queue_size = 256


@pytest.mark.parametrize(
    ("widget_cls", "css", "default_height", "fills"),
    [
        (mv.scatter_plot, None, 350, True),
        (mv.structure, None, 500, True),
        (mv.chem_pot_diagram, None, 600, True),
        (mv.scatter_plot, "height: 200px", 200, False),
        (mv.structure, "height: 200px", 200, False),
        (mv.pdf_plot, None, 450, False),  # its own height, beside its controls
        (mv.pdf_plot, "height: 700px", 700, False),
        (mv.msd_plot, None, 320, True),
        (mv.saed_pattern, "height: 200px", 200, False),
        (mv.periodic_table, None, 422, False),  # as tall as its 800 px width makes it
    ],
)
def test_figure_fills_its_grid_cell(
    widget_cls: type[MatterVizWidget],
    css: str | None,
    default_height: int,
    fills: bool,
    request: pytest.FixtureRequest,
) -> None:
    """Figures keep their default height alone and grow with a taller grid row, unless
    their css sets a height or an aspect ratio does. They shrink with narrow columns.
    The icon ipywidgets puts in widgets without a kernel takes none of the room, and
    cell text has the page's color.
    """
    from playwright.sync_api import sync_playwright

    widget = WIDGET_CASES[widget_cls][0](request)
    widget.set_trait("css", css)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page()
        page.set_content(widget.to_html())
        page.wait_for_selector(
            ".matterviz-widget svg, .matterviz-widget canvas", timeout=TIMEOUT * 1000
        )
        # ipywidgets' rules for text and for widgets without a kernel, e.g. in saved
        # notebooks, on a page with its own text color
        page.add_style_tag(
            content="html { color: rgb(1, 2, 3) } .jupyter-widgets { color: black } "
            ".jupyter-widgets-disconnected::before "
            "{ content: 'x'; display: inline-block; font: 14px/1 serif; padding: 3px }"
        )
        # a cell of widget_grid with the given row height and column width
        sizes = page.evaluate(
            """() => [['auto', 800], ['900px', 800], ['auto', 200]].map(([row, w]) => {
              const host = document.querySelector('.matterviz-widget')
              const cell = host.parentElement
              host.style.cssText = ''
              host.classList.add('jupyter-widgets-disconnected')
              cell.classList.add(
                'jupyter-widgets', 'jupyter-widgets-disconnected', 'matterviz-grid')
              cell.style.cssText = `display: grid; grid-template: ${row} / ${w}px`
              const figure = host.querySelector('.plot-frame') ??
                [...host.querySelectorAll('*')].find(
                  (node) => getComputedStyle(node).display !== 'contents')
              const { width, height } = figure.getBoundingClientRect()
              return [Math.round(width), Math.round(height)]
            })"""
        )
        text_color = page.evaluate(
            "() => getComputedStyle(document.querySelector('.matterviz-grid')).color"
        )
        browser.close()
    widths, heights = zip(*sizes, strict=True)
    assert heights[:2] == (default_height, 900 if fills else default_height)
    assert widths[2] <= 200
    assert text_color == "rgb(1, 2, 3)"


def test_page_styles_stay_out_of_widgets() -> None:
    """Rules of Sphinx themes, JupyterLab and CSS frameworks don't break widgets."""
    from playwright.sync_api import sync_playwright

    page_css = """
      .icon { display: inline-block; width: 1rem; height: 1rem }  /* Furo */
      h3 { margin: 40px }
      h4 { border-radius: 8px; padding: 0 8px }
      footer { margin-top: 32px }
      .jp-OutputArea-output dt { float: left; width: 20% }
      .hidden { display: none !important }  /* Read the Docs, Tailwind, Bootstrap 3 */
    """
    series = [{"x": [0, 1], "y": [idx, 1], "label": f"{idx}"} for idx in range(2)]
    pages = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for widget in (
            mv.structure(NACL, active_pane="controls", css="height: 700px"),
            mv.scatter_plot(series),
        ):
            page = browser.new_page()
            page.set_content(widget.to_html())
            page.evaluate(
                """(css) => {
                  document.body.classList.add('jp-OutputArea-output')
                  const style = document.createElement('style')
                  style.textContent = css
                  document.head.append(style)
                }""",
                page_css,
            )
            page.set_default_timeout(TIMEOUT * 1000)
            pages.append(page)
        structure, scatter = pages
        structure.locator(".settings-search").wait_for()
        search_height = structure.evaluate(
            "() => document.querySelector('.settings-search').offsetHeight"
        )
        styles = structure.evaluate(
            """() => {
              const widget = document.querySelector('.matterviz-widget')
              widget.append(document.createElement('h3'))
              return [['h3', 'margin-top'], ['h4', 'padding-left'],
                      ['footer', 'margin-top'], ['dt', 'float']]
                .map(([tag, prop]) => getComputedStyle(widget.querySelector(tag))[prop])
            }"""
        )
        legend_item = scatter.locator(".legend-item").first
        legend_item.click()
        scatter.locator(".legend-item.is-hidden").wait_for()  # and visible
        browser.close()
    assert search_height > 200
    assert styles == ["0px", "0px", "0px", "none"]


def test_local_esm_loads_from_data_url() -> None:
    """A local build's _esm imports from a base64 data: URL, as in `marimo export html`
    pages. The plain bundle runs Chromium out of memory there.
    """
    from playwright.sync_api import sync_playwright

    widget = mv.histogram({"x": [1, 2, 2, 3]})
    esm = base64.b64encode(widget._esm.encode()).decode()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page()
        page.set_content("<div id=host></div>")
        page.evaluate(
            """async ([url, state]) => {
              const no_op = () => {}
              const model = {
                get: (key) => state[key],
                set: no_op, save_changes: no_op, on: no_op, off: no_op,
              }
              const { default: widget } = await import(url)
              await widget.render({ model, el: document.getElementById('host') })
            }""",
            [f"data:text/javascript;base64,{esm}", widget._frontend_state()],
        )
        page.wait_for_selector(".matterviz-widget svg", timeout=TIMEOUT * 1000)
        browser.close()


@pytest.mark.parametrize(
    ("widget_cls", "loads_three"),
    [(mv.scatter_plot, False), (mv.scatter_plot_3d, True)],
)
def test_split_bundle_loads_only_its_widget_chunks(
    widget_cls: type[MatterVizWidget],
    loads_three: bool,
    request: pytest.FixtureRequest,
) -> None:
    """Split builds load only a widget's chunks (CSS included): three.js only for 3D."""
    from playwright.sync_api import sync_playwright

    widget = WIDGET_CASES[widget_cls][0](request)
    build_dir = os.environ["MATTERVIZ_ANYWIDGET_DIR"]
    handler = functools.partial(_QuietHandler, directory=build_dir)
    with contextlib.ExitStack() as stack:
        server = stack.enter_context(_ChunkServer(("127.0.0.1", 0), handler))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        stack.callback(server.shutdown)
        origin = f"http://127.0.0.1:{server.server_port}"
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
            # its CSS arrives in its chunks, as component sheets plus the app sheet
            n_sheets = page.evaluate("document.adoptedStyleSheets.length")
            injected = page.evaluate(
                "document.querySelector('style, link[rel=stylesheet]')"
            )
            browser.close()
    assert errors == []
    assert n_sheets > 1
    assert injected is None
    assert not [url for url in fetched if url.endswith(".css")], fetched
    chunks = [url.removeprefix(f"{origin}/") for url in fetched if url.endswith(".js")]
    assert chunks[0] == "split/matterviz.js"
    assert all(chunk.startswith("split/") for chunk in chunks), chunks
    component = widget_cls.__name__.removesuffix("Widget")
    assert any(chunk.startswith(f"split/{component}-") for chunk in chunks), chunks
    assert any("three" in chunk for chunk in chunks) == loads_three, chunks
