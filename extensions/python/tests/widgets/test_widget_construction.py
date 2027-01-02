"""Cross-widget tests: construction, widget_type, traitlet defaults, shared trait
validation, unknown kwargs and JSON round trips.
"""

from __future__ import annotations

import gzip
import inspect
import itertools
import json
from typing import TYPE_CHECKING, Any
from unittest.mock import Mock

import numpy as np
import pandas as pd
import pytest
import traitlets as tl
from pymatgen.analysis.diffraction.core import DiffractionPattern
from pymatgen.analysis.phase_diagram import PDEntry, PhaseDiagram
from pymatgen.core import IStructure
from pymatgen.phonon.bandstructure import PhononBandStructureSymmLine
from pymatgen.phonon.dos import PhononDos

import matterviz as mv
from matterviz.data import load_nacl_phonons
from matterviz.interop import make_structure, structure_dict
from matterviz.widgets import CoordinationBarPlotWidget, HistogramWidget, _traits
from matterviz.widgets._normalize import normalize_plot_json, structure_to_dict
from matterviz.widgets.base import MatterVizWidget, from_json, widget_classes
from tests.widgets.conftest import SI_STRUCT
from tests.widgets.test_browser_render import WIDGET_CASES


if TYPE_CHECKING:
    from pathlib import Path


FE = make_structure(np.eye(3) * 3, ["Fe"], [[0, 0, 0]])
BZ_DATA = {
    "order": 1,
    "volume": 1,
    "vertices": [],
    "faces": [],
    "edges": [],
    "k_lattice": np.eye(3).tolist(),
}
LINK = {"source": 0, "target": 0}


@pytest.mark.parametrize(
    ("expected_type", "kwargs"),
    [
        ("convex_hull", {"entries": [{"composition": {"Li": 1}, "energy": -1.5}]}),
        ("band_structure", {"band_structs": {"bands": []}}),
        ("dos", {"doses": {"energies": [0]}}),
        ("bands_and_dos", {"band_structs": {"bands": []}, "doses": {"energies": []}}),
        ("fermi_surface", {"fermi_data": {"isosurfaces": []}}),
        ("fermi_surface", {"band_data": {"energies": []}}),
        ("brillouin_zone", {"structure": {"lattice": {}, "sites": []}}),
        ("phase_diagram", {"data": None}),
        ("xrd", {"patterns": {"x": [10], "y": [100], "kind": "profile"}}),
        ("scatter_plot", {"series": [{"x": [0, 1], "y": [1, 2], "label": "curve"}]}),
        ("bar_plot", {"series": [{"x": [0, 1], "y": [2, 3], "label": "bars"}]}),
        ("histogram", {"series": [{"values": [2, 2.5], "label": "hist"}]}),
        ("periodic_table", {"heatmap_values": {"Fe": 42, "O": 100}}),
        ("periodic_table", {"heatmap_values": [1.0, 4.0, 6.9]}),
        ("periodic_table", {"color_bar": None}),  # hides it
        ("rdf_plot", {"structures": SI_STRUCT}),
        (
            "scatter_plot_3d",
            {"series": [{"x": [1], "y": [2], "z": [3], "label": "pt"}]},
        ),
        (
            "heatmap_matrix",
            {"x_items": ["A", "B"], "y_items": ["C", "D"], "values": [[1, 2], [3, 4]]},
        ),
        (
            "heatmap_matrix",
            {"x_items": "Fe", "y_items": ["A", "B"], "values": {"B": {"Fe": 1.0}}},
        ),
        (
            "heatmap_matrix",
            {"color_bar": {"title": "count", "orientation": "vertical"}},
        ),
        ("chem_pot_diagram", {"entries": [{"name": "Li2O", "energy": -14.3}]}),
        ("sunburst", {"data": [{"label": "leaf", "value": 3}]}),
        (
            "pourbaix_diagram",
            {"entries": [{"formula": "Zn", "energy": 0}], "log_conc": -4},
        ),
        ("structure_diff", {"matching": "nearest"}),
        ("structure_explorer", {"selected_idx": 1, "show_elements": True}),
        ("cohp", {"lobster_files": {"COHPCAR.lobster": "..."}}),
        (
            "wulff_shape",
            {"facets": [{"miller": [1, 0, 0], "energy": 1.2}], "delta_mu": 0.5},
        ),
        (
            "treemap",
            {"data": {"label": "root", "children": [{"label": "leaf", "value": 3}]}},
        ),
    ],
)
def test_widget_construction_and_type(
    expected_type: str, kwargs: dict[str, Any]
) -> None:
    """Constructors set widget_type and keep the last kwarg's state unchanged."""
    # mv.histogram is a data-processing function, not the widget constructor.
    widget_cls = (
        HistogramWidget if expected_type == "histogram" else getattr(mv, expected_type)
    )
    widget = widget_cls(**kwargs)
    assert widget.widget_type == expected_type
    state_key = next(reversed(kwargs))
    assert getattr(widget, state_key) == kwargs[state_key]


def test_widget_notebook_integration() -> None:
    """Widgets expose a Jupyter widget-view MIME bundle backed by the real ESM/CSS."""
    widget = mv.structure()
    mime = widget._repr_mimebundle_()
    assert mime is not None
    # accept dict or (data, metadata)
    mime_data, metadata = mime if isinstance(mime, tuple) else (mime, {})
    assert metadata == {}
    view = mime_data["application/vnd.jupyter.widget-view+json"]
    assert view == {"version_major": 2, "version_minor": 1, "model_id": widget.model_id}
    assert "StructureWidget" in str(mime_data["text/plain"])
    model_view = ("AnyModel", "AnyView", "anywidget", "anywidget")
    names = ("_model_name", "_view_name", "_model_module", "_view_module")
    assert tuple(getattr(widget, name) for name in names) == model_view
    esm = widget._resolve_esm()
    assert len(esm) > 1000
    assert "export default" in esm or " as default" in esm
    assert "render" in esm


@pytest.mark.parametrize(
    ("widget_cls", "attr", "expected"),
    [
        (mv.bar_plot, "series", None),
        (HistogramWidget, "mode", None),  # None: MatterViz's own default
        (mv.periodic_table, "color_scale", None),  # component default (viridis)
        (mv.periodic_table, "color_bar", {}),  # shown by default
        (mv.heatmap_matrix, "color_bar", {}),  # shown by default
        (mv.scatter_plot, "size_legend", {}),  # shown when marker sizes vary
        (mv.heatmap_matrix, "values", None),  # None, not an empty list
        (mv.heatmap_matrix, "x_items", []),
        (mv.heatmap_matrix, "tile_size", None),  # sized to fill the width
        (mv.spacegroup_bar_plot, "data", None),
        (mv.rdf_plot, "cutoff", None),  # MatterViz derives it from the lattices
    ],
)
def test_widget_traitlet_defaults(widget_cls: type, attr: str, expected: Any) -> None:
    """Widgets construct without data and expose correct default traitlet values."""
    assert widget_cls().to_dict()[attr] == expected


@pytest.mark.parametrize(
    ("widget_cls", "kwargs", "expected"),
    [
        (
            mv.heatmap_matrix,
            {
                "x_items": ["A", "B"],
                "y_items": ["A", "B"],
                "values": np.array([[1.0, 0.5], [0.5, 1.0]]),
            },
            [[1.0, 0.5], [0.5, 1.0]],
        ),
        # scalar string axis items are one label
        (
            mv.heatmap_matrix,
            {"x_items": "Fe"},
            [{"key": "Fe", "label": "Fe"}],
        ),
        (
            mv.heatmap_matrix,
            {"y_items": "O"},
            [{"key": "O", "label": "O"}],
        ),
        # dict items fill a missing key or label from the other (as a string)
        (
            mv.heatmap_matrix,
            {"x_items": [{"label": "a"}, {"key": 5}, {"key": "k", "label": "L"}]},
            [
                {"key": "a", "label": "a"},
                {"key": 5, "label": "5"},
                {"key": "k", "label": "L"},
            ],
        ),
        (
            mv.periodic_table,
            {"heatmap_values": np.array([1.0, 4.0, 6.9])},
            [1.0, 4.0, 6.9],
        ),
        (  # an element-indexed Series keeps its labels (tolist() would map by Z)
            mv.periodic_table,
            {"heatmap_values": pd.Series({"Fe": 1.5, "O": np.int64(2)})},
            {"Fe": 1.5, "O": 2},
        ),
        # NaN, ±inf and NA heat values become None (missing tiles), like tile_plots
        (
            mv.periodic_table,
            {"heatmap_values": pd.Series({"Fe": 1.5, "O": np.nan, "Na": -np.inf})},
            {"Fe": 1.5, "O": None, "Na": None},
        ),
        (
            mv.periodic_table,
            {"heatmap_values": np.array([1.0, np.nan, 3.0])},
            [1.0, None, 3.0],
        ),
        (  # split tiles keep their other segments
            mv.periodic_table,
            {"heatmap_values": {"Fe": [1.0, np.float32("nan")], "O": pd.NA}},
            {"Fe": [1.0, None], "O": None},
        ),
        (  # empty heatmap cells
            mv.scatter_plot,
            {"heatmap": {"x": [0, 1], "y": [0], "values": np.array([[np.nan, 3]])}},
            {"x": [0, 1], "y": [0], "values": [[None, 3.0]]},
        ),
        (  # points without an error bar
            mv.scatter_plot,
            {"series": [{"x": [0, 1], "y": [1, 2], "y_error": np.r_[0.2, np.nan]}]},
            [{"x": [0, 1], "y": [1, 2], "y_error": [0.2, None]}],
        ),
        # words in any case, ranges
        (mv.scatter_plot, {"x_axis": {"scale_type": "LOG"}}, {"scale_type": "log"}),
        (mv.scatter_plot, {"x_axis": {"ticks": range(2)}}, {"ticks": [0, 1]}),
        *[  # HTML, aria-* and data-* attributes, free keys
            (widget_cls, {name: value}, value)
            for widget_cls, name, value in (
                (mv.scatter_plot, "color_bar", {"id": "a", "aria-label": "b"}),
                (mv.scatter_plot, "color_bar", {"title": "a", "data-x": 1}),
                (mv.structure, "vector_configs", {"any": {"color": "red"}}),
            )
        ],
        (
            mv.rdf_plot,
            {"patterns": [{"r": np.array([1.0, 2.0]), "g_r": np.ones(2)}]},
            [{"r": [1.0, 2.0], "g_r": [1.0, 1.0]}],
        ),
        (
            mv.chem_pot_diagram,
            {"entries": [{"composition": "Li2O", "energy": np.float64(-14.3)}]},
            [{"composition": {"Li": 2.0, "O": 1.0}, "energy": -14.3}],
        ),
        *[  # numpy DOS dicts sync as JSON lists (to_img's encoder rejects arrays)
            (
                widget_cls,
                {"doses": {"energies": np.array([0.0, 1.0]), "densities": np.ones(2)}},
                {"energies": [0.0, 1.0], "densities": [1.0, 1.0]},
            )
            for widget_cls in (mv.dos, mv.bands_and_dos)
        ],
        (  # numpy and pandas pattern dicts sync as JSON lists
            mv.xrd,
            {"patterns": {"x": pd.Series([10.0, 20.0]), "y": np.array([1, 2])}},
            {"x": [10.0, 20.0], "y": [1, 2], "kind": "profile"},
        ),
        (
            mv.spacegroup_bar_plot,
            {"data": np.array([225, 166, 62])},
            {"62": 1, "166": 1, "225": 1},
        ),
        (
            mv.brillouin_zone,
            {"bz_data": BZ_DATA | {"vertices": np.eye(3)}},
            BZ_DATA | {"vertices": np.eye(3).tolist()},
        ),
        (
            mv.fermi_surface,
            {"fermi_data": {"vertices": np.eye(3)}},
            {"vertices": np.eye(3).tolist()},
        ),
        (
            mv.fermi_surface,
            {"band_data": {"energies": np.zeros((1, 1, 2, 2, 2))}},
            {"energies": np.zeros((1, 1, 2, 2, 2)).tolist()},
        ),
    ],
)
def test_widget_normalizes_inputs(
    widget_cls: type,
    kwargs: dict[str, Any],
    expected: list[Any] | dict[str, Any],
) -> None:
    """The last argument normalizes to plain JSON on init and reassignment."""
    widget = widget_cls(**kwargs)
    attr = next(reversed(kwargs))
    result = getattr(widget, attr)
    assert result == expected
    assert type(result) is type(expected)
    setattr(widget, attr, kwargs[attr])
    assert getattr(widget, attr) == expected
    assert type(getattr(widget, attr)) is type(expected)


def test_pymatgen_pourbaix_and_wulff_objects_sync_as_json() -> None:
    """Pourbaix and Wulff objects sync as JSON-serializable dicts."""
    from pymatgen.analysis.pourbaix_diagram import (
        IonEntry,
        PourbaixDiagram,
        PourbaixEntry,
    )
    from pymatgen.analysis.wulff import WulffShape
    from pymatgen.core import Lattice
    from pymatgen.core.ion import Ion
    from pymatgen.entries.computed_entries import ComputedEntry

    zn_ion = IonEntry(Ion.from_formula("Zn[2+]"), -1.524)
    # pymatgen annotates PourbaixEntry's entry as ComputedEntry but wraps IonEntry too
    ion_entry = PourbaixEntry(zn_ion)  # ty: ignore[invalid-argument-type]
    entries = [PourbaixEntry(ComputedEntry("Zn", 0.0)), ion_entry]
    synced = mv.pourbaix_diagram(entries).entries
    assert [entry["entry_type"] for entry in synced] == ["Solid", "Ion"]
    assert synced[1]["entry"]["energy"] == -1.524
    diagram = mv.pourbaix_diagram(PourbaixDiagram(entries)).entries
    assert diagram["entries"] == synced
    wulff = WulffShape(Lattice.cubic(3.84), [(1, 0, 0), (1, 1, 1)], [2.2, 1.9])
    assert mv.wulff_shape(wulff).facets == {
        "lattice": (np.eye(3) * 3.84).tolist(),
        "miller_list": [[1, 0, 0], [1, 1, 1]],
        "e_surf_list": [2.2, 1.9],
    }
    json.dumps([synced, diagram])


def test_pseudopotential_files_are_read(tmp_path: Path) -> None:
    """Paths, gzipped or not, and dicts sync as filename and text."""
    path = tmp_path / "Fe.upf"
    path.write_text("<UPF>Fe</UPF>")
    zipped = tmp_path / "O.upf.GZ"
    zipped.write_bytes(gzip.compress(b"<UPF>O</UPF>"))
    given = {"filename": "POTCAR", "text": "PAW_PBE Fe"}
    iron = {"filename": "Fe.upf", "text": "<UPF>Fe</UPF>"}
    oxygen = {"filename": "O.upf", "text": "<UPF>O</UPF>"}
    assert mv.pseudopotentials([path, str(zipped), given]).files == [
        iron,
        oxygen,
        given,
    ]
    assert mv.pseudopotentials(path).files == [iron]
    for wrong, message in (
        (1, "must be paths or dicts"),
        ("x.upf", "FileNotFoundError"),
    ):
        with pytest.raises(tl.TraitError, match=message):
            mv.pseudopotentials([wrong])


# Traits only the frontend writes, with a value to round trip.
_OUTPUT_CASES = [
    (mv.pourbaix_diagram, "hover_info", {"label": "ZnO", "species": []}),
    (mv.cohp, "hovered_bond", "1"),
    (mv.wulff_shape, "wulff_data", {"families": [], "shape_factor": 5.3}),
    (mv.eos_plot, "fits", [{"kind": "vinet", "rmse": 0.01}]),
    (mv.scatter_plot, "hovered_point", {"series_idx": 0, "point_idx": 1}),
]
_OUTPUT_TRAITS = {(cls, name) for cls, name, _ in _OUTPUT_CASES}


@pytest.mark.parametrize(
    ("widget_cls", "trait", "value"),
    [
        *_OUTPUT_CASES,
        (mv.structure_diff, "matching", "nearest"),
        (mv.structure_diff, "arrow_scale", 5.0),
        (mv.pourbaix_diagram, "log_conc", -4.0),
        (mv.pourbaix_diagram, "composition", {"Ag": 0.3, "Te": 0.7}),
        (mv.pourbaix_diagram, "show_labels", False),
        (mv.cohp, "spin_mode", "sum"),
        (mv.cohp, "show_average", True),
        (mv.wulff_shape, "surface_opacity", 0.5),
        (mv.wulff_shape, "camera_projection", "orthographic"),
        (mv.dos, "sigma", 0.2),
        (mv.xrd, "radiation", "neutron"),
        (mv.neb_plot, "show_spline", False),
        (mv.heatmap_matrix, "show_values", "auto"),
        (mv.composition, "mode", "bar"),
        (mv.convex_hull, "show_hull_faces", False),
        (mv.structure, "supercell_scaling", "2x2x2"),
        (mv.trajectory, "fps", 24.0),
    ],
)
def test_frontend_settings_round_trip(
    widget_cls: type[MatterVizWidget], trait: str, value: Any
) -> None:
    """Frontend-written values land on their trait; Python can't set an output."""
    widget = widget_cls()
    widget.set_state({trait: value})
    assert getattr(widget, trait) == value
    assert widget.get_state(trait)[trait] == value
    if (widget_cls, trait) in _OUTPUT_TRAITS:
        with pytest.raises(tl.TraitError, match="read-only"):
            setattr(widget, trait, None)
        with pytest.raises(tl.TraitError, match="read-only"):
            widget_cls(**{trait: value})
    else:
        assert getattr(widget_cls(**{trait: value}), trait) == value


def test_output_traits_are_read_only() -> None:
    """Exactly the output traits (besides widget_type) are read-only."""
    assert {
        (cls, name)
        for cls in widget_classes().values()
        for name in cls.public_trait_names()
        if name != "widget_type" and cls.class_traits()[name].read_only
    } == _OUTPUT_TRAITS


_TREE = [{"label": "a", "value": 1}, {"label": "b", "value": 2}]


def _seq(items: list[Any]) -> Any:
    """Factory of items as a list, or as a generator if lazy."""
    return lambda lazy: (item for item in items) if lazy else list(items)


_ITERATOR_CASES = [
    (mv.trajectory, "trajectory", _seq([SI_STRUCT, SI_STRUCT])),
    (mv.msd_plot, "trajectory", _seq([SI_STRUCT, SI_STRUCT])),
    (mv.vacf_plot, "trajectory", _seq([SI_STRUCT, SI_STRUCT])),
    (CoordinationBarPlotWidget, "structures", _seq([SI_STRUCT, SI_STRUCT])),
    (mv.rdf_plot, "structures", _seq([SI_STRUCT])),
    (mv.topology_plot, "structures", _seq([SI_STRUCT, SI_STRUCT])),
    (mv.treemap, "data", _seq(_TREE)),
    (mv.sunburst, "data", _seq(_TREE)),
    (mv.spacegroup_bar_plot, "data", _seq([225, 225, 62])),
    (mv.scatter_plot, "series", _seq([{"x": [1, 2], "y": [3, 4]}])),
    (HistogramWidget, "series", _seq([{"values": [1, 2]}, {"values": [3]}])),
    (mv.bar_plot, "series", _seq([{"x": [1, 2], "y": [3, 4]}])),
    (mv.convex_hull, "entries", _seq([{"composition": {"Li": 1}, "energy": -1}])),
    (mv.structure, "selected_sites", _seq([0, 1])),
    (mv.periodic_table, "active_elements", _seq(["Fe", "O"])),
    (mv.periodic_table, "heatmap_values", _seq([1.0, np.nan, 3.0])),
    # nested iterators: x/y of an XRD dict, a tree node's children, a tile's series
    (
        mv.xrd,
        "patterns",
        lambda lazy: {"x": _seq([10.0, 20.0])(lazy), "y": _seq([1.0, 2.0])(lazy)},
    ),
    (mv.treemap, "data", lambda lazy: {"label": "r", "children": _seq(_TREE)(lazy)}),
    (
        mv.periodic_table,
        "tile_plots",
        lambda lazy: {"Fe": _seq([{"values": _seq([1.0, 2.0])(lazy)}])(lazy)},
    ),
    (  # the words in them are checked too
        mv.scatter_plot,
        "series",
        lambda lazy: [
            {"x": [1], "y": [2], "point_style": _seq([{"symbol_type": "STAR"}])(lazy)}
        ],
    ),
]


@pytest.mark.parametrize(
    ("widget_cls", "attr", "make_value"),
    _ITERATOR_CASES,
    ids=[f"{cls.__name__}.{attr}" for cls, attr, _ in _ITERATOR_CASES],
)
def test_widgets_take_iterators(
    widget_cls: type[MatterVizWidget], attr: str, make_value: Any
) -> None:
    """Generators sync like lists, on init, assignment and in batches."""
    expected = getattr(widget_cls(**{attr: make_value(lazy=False)}), attr)
    assert getattr(widget_cls(**{attr: make_value(lazy=True)}), attr) == expected
    widget = widget_cls()
    setattr(widget, attr, make_value(lazy=True))
    assert getattr(widget, attr) == expected
    widget = widget_cls()
    with widget.hold_trait_notifications():
        setattr(widget, attr, make_value(lazy=True))
    assert getattr(widget, attr) == expected


_COLOR_SCHEME_CASES = [
    ("Vesta", "Vesta"),
    ("Jmol", "Jmol"),
    ("dark mode", "Dark Mode"),  # caseless, stored canonical
    ("CPK", tl.TraitError),  # never a matterviz scheme
    ("", tl.TraitError),
]
_BONDING_STRATEGY_CASES = [  # accepted names are pinned by test_js_prop_parity
    ("electroneg_ratio", "electroneg_ratio"),
    (None, None),
    ("solid_angle", tl.TraitError),  # removed from matterviz
]


@pytest.mark.parametrize(
    ("widget_cls", "trait_name", "value", "expected"),
    [
        *[
            (cls, "color_scheme", *case)
            for cls in (mv.structure, mv.trajectory, mv.composition)
            for case in _COLOR_SCHEME_CASES
        ],
        *[
            (cls, "bonding_strategy", *case)
            for cls in (mv.structure, mv.trajectory)
            for case in _BONDING_STRATEGY_CASES
        ],
        (mv.structure, "active_pane", "Flight", "flight"),
        (mv.structure, "active_pane", None, None),
        (mv.structure, "active_pane", "hotspots", tl.TraitError),  # trajectory-only
        (mv.trajectory, "active_pane", "hotspots", "hotspots"),
        (mv.trajectory, "active_pane", "nope", tl.TraitError),
        # the data inspector is a sidebar now (data_inspector_open), not a pane
        (mv.trajectory, "active_pane", "data-inspector", tl.TraitError),
        # show_controls takes matterviz's boolean, mode or {mode, hidden, style} forms
        (mv.structure, "show_controls", "hover", "hover"),
        (mv.trajectory, "show_controls", False, False),
        (
            mv.trajectory,
            "show_controls",
            {"mode": "Always", "hidden": ["export-pane"]},
            {"mode": "always", "hidden": ["export-pane"]},
        ),
        (mv.structure, "show_controls", "ALWAYS", "always"),
        (mv.structure, "show_controls", "sometimes", tl.TraitError),
        (mv.structure, "show_controls", {"mode": "sometimes"}, tl.TraitError),
        # color_scale takes a d3 interpolator name, which the renderer resolves
        *[
            (cls, "color_scale", *case)
            for cls in (mv.scatter_plot, mv.bar_plot, mv.scatter_plot_3d)
            for case in [
                ("interpolatePlasma", "interpolatePlasma"),
                ("viridis", tl.TraitError),
                ({"scheme": "Blues"}, tl.TraitError),
                ({"scheme": ["white", "#f00"]}, {"scheme": ["white", "#f00"]}),
            ]
        ],
        (mv.scatter_plot, "size_legend", None, None),  # hides the legend
        (mv.scatter_plot, "density_contours", True, True),
        (mv.trajectory, "data_inspector_open", np.True_, True),
    ],
)
def test_matterviz_name_enums(
    widget_cls: type[MatterVizWidget],
    trait_name: str,
    value: str | None,
    expected: str | type[Exception] | None,
) -> None:
    """Scheme/strategy/pane/controls traits accept exactly matterviz's values."""
    widget = widget_cls()
    if isinstance(expected, type):
        with pytest.raises(expected, match=rf"'{trait_name}' trait|\.{trait_name}\."):
            setattr(widget, trait_name, value)
    else:
        setattr(widget, trait_name, value)
        assert widget.to_dict()[trait_name] == expected


@pytest.mark.parametrize(
    "widget_cls",
    [
        mv.periodic_table,
        mv.heatmap_matrix,
        mv.scatter_plot,
        mv.bar_plot,
        mv.scatter_plot_3d,
    ],
)
def test_color_scale_config_normalized_and_validated(widget_cls: type) -> None:
    """color_scale accepts a ColorScaleConfig dict with numpy bounds, not an int."""
    color_scale = {
        "scheme": "interpolateBlues",
        "type": "log",
        "value_range": [np.float64(0.5), None],
        "palette_range": np.array([0.25, 1.0]),
    }
    synced = widget_cls(color_scale=color_scale).to_dict()["color_scale"]
    assert synced == {
        **color_scale,
        "value_range": [0.5, None],
        "palette_range": [0.25, 1],
    }
    assert type(synced["value_range"][0]) is float
    with pytest.raises(tl.TraitError, match="color_scale: expected string or object"):
        widget_cls(color_scale=1)


def _widget_subclasses(cls: type = MatterVizWidget) -> list[type]:
    """All MatterVizWidget subclasses, recursively."""
    return [
        sub
        for child in cls.__subclasses__()
        for sub in (child, *_widget_subclasses(child))
    ]


@pytest.mark.parametrize(
    "make_widget",
    [
        *(
            pytest.param(cls, id=cls.__name__)
            for cls in sorted(set(_widget_subclasses()), key=lambda cls: cls.__name__)
        ),
        pytest.param(
            lambda **kw: mv.density_scatter([1.0, 2.0], [1.0, 2.0], **kw),
            id="density_scatter",
        ),
    ],
)
@pytest.mark.parametrize("option", ["bogus", "log", "tooltip", "_model_name"])
def test_unknown_kwargs_raise(make_widget: Any, option: str) -> None:
    """Typos, unsupported options and inherited ipywidgets traits (log, an ignored
    tooltip, a _model_name that breaks rendering) raise instead of being dropped or
    misread.
    """
    with pytest.raises(TypeError, match=rf"Unknown \w+ options: \['{option}'\]"):
        make_widget(**{option: 1})


def test_positional_traits() -> None:
    """Constructors take their _positional_traits in order, each once."""
    assert mv.brillouin_zone(None, BZ_DATA).bz_data == BZ_DATA
    # a class generated whole from the bundle schema, data keys in its order
    assert mv.eos_plot([36, 40], [-8.1, -8.4]).energies == [-8.1, -8.4]
    with pytest.raises(
        TypeError, match=r"Xrd\w+ takes positional \('patterns',\), got 2"
    ):
        mv.xrd(None, None)
    with pytest.raises(TypeError, match=r"got \['doses'\] positionally and as keyword"):
        mv.dos(None, doses=None)
    assert str(inspect.signature(mv.bands_and_dos)) == (
        "(band_structs=None, doses=None, structure=None, **kwargs)"
    )
    with pytest.raises(TypeError, match=r"_positional_traits \('nope',\) must be"):
        type("Bad", (MatterVizWidget,), {"_positional_traits": ("nope",)})


@pytest.mark.parametrize("widget_cls", WIDGET_CASES, ids=lambda cls: cls.__name__)
def test_widget_json_round_trip(
    widget_cls: type[MatterVizWidget], request: pytest.FixtureRequest, tmp_path: Any
) -> None:
    """to_json/from_json restore every widget type, binary buffers included."""
    widget = WIDGET_CASES[widget_cls][0](request)
    json_path = f"{tmp_path}/new_dir/widget.json"
    text = widget.to_json(json_path)
    for source in (text, json_path):
        restored = from_json(source)
        # by name: other tests reload widget modules, which swaps the class objects
        assert type(restored).__name__ == widget_cls.__name__
        assert json.loads(restored.to_json()) == json.loads(text)  # key order may vary


def test_from_json_rejects_unknown_widget_type() -> None:
    """JSON without a known widget_type raises instead of guessing a class."""
    with pytest.raises(ValueError, match="Unknown widget_type='nope'"):
        from_json('{"widget_type": "nope"}')


@pytest.mark.parametrize(
    ("widget_cls", "trait", "make_value"),
    [
        (mv.structure, "structure", lambda: IStructure.from_dict(FE)),
        (mv.dos, "doses", lambda: PhononDos([0, 1, 2], [0, 1, 0])),
        (
            mv.band_structure,
            "band_structs",
            lambda: PhononBandStructureSymmLine.from_dict(
                # pymatgen's from_dict needs the eigendisplacements key
                load_nacl_phonons()["bands"]
                | {"eigendisplacements": {"real": [], "imag": []}}
            ),
        ),
        (
            mv.xrd,
            "patterns",
            lambda: {
                "a": DiffractionPattern([10], [100], [[{"hkl": (1, 0, 0)}]], [2.0])
            },
        ),
        (
            mv.convex_hull,
            "entries",
            lambda: PhaseDiagram(
                [
                    PDEntry(formula, energy)
                    for formula, energy in (("Li", -1.9), ("O", -4.2), ("Li2O", -14.3))
                ]
            ),
        ),
    ],
)
def test_widgets_normalize_assigned_objects(
    widget_cls: type[MatterVizWidget], trait: str, make_value: Any
) -> None:
    """Pymatgen objects assigned after construction convert like constructor input."""
    widget = widget_cls()
    setattr(widget, trait, make_value())

    def as_json(val: object) -> str:
        return json.dumps(val, default=np.ndarray.tolist, sort_keys=True)

    expected = getattr(widget_cls(**{trait: make_value()}), trait)
    assert as_json(getattr(widget, trait)) == as_json(expected)


def test_hull_entries_are_copied() -> None:
    """Entries updated in place sync when assigned again (they compared equal)."""
    entries = [{"composition": {"Li": 1}, "energy": -1.5}]
    widget = mv.convex_hull(entries=entries)
    entries[0]["energy"] = -2
    assert widget.entries[0]["energy"] == -1.5
    with pytest.raises(tl.TraitError, match="energy contains non-finite float value"):
        widget.entries = [entries[0] | {"energy": np.nan}]


def test_constructor_converts_once_to_plain_json(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Constructor kwargs convert once, structure dicts to plain JSON."""
    struct_trait = mv.structure.class_traits()["structure"]
    struct_calls: list[Any] = []
    monkeypatch.setattr(
        struct_trait,
        "normalize",
        lambda value: struct_calls.append(value) or structure_to_dict(value),
    )
    json_labels: list[str] = []

    def counting_normalize(value: Any, label: str) -> Any:
        """normalize_plot_json recording its label."""
        json_labels.append(label)
        return normalize_plot_json(value, label)

    monkeypatch.setattr(_traits, "normalize_plot_json", counting_normalize)
    struct = structure_dict(SI_STRUCT)
    struct["sites"][0]["properties"] = {"magmom": np.float32(1.5)}
    widget = mv.structure(struct, slice_settings={"position": np.float32(0.5)})
    assert len(struct_calls) == 1
    assert json_labels.count("StructureWidget.slice_settings") == 1
    assert _is_plain_json(widget.get_state(["structure", "slice_settings"]))
    assert widget.structure["sites"][0]["properties"] == {"magmom": 1.5}
    # the skip holds only while constructing: reassigning the stored value after
    # editing it in place converts it again
    widget.structure["sites"][0]["properties"]["magmom"] = np.float32(2.5)
    widget.slice_settings["position"] = np.float32(0.25)
    widget.structure, widget.slice_settings = widget.structure, widget.slice_settings
    assert len(struct_calls) == 2
    assert json_labels.count("StructureWidget.slice_settings") == 2
    assert _is_plain_json(widget.get_state(["structure", "slice_settings"]))


@pytest.mark.parametrize(
    ("error", "expected_msg"),
    [
        (tl.TraitError("bad value"), "bad value"),
        (KeyError("key"), "KeyError: 'key'"),
        (FileNotFoundError("missing.xyz"), "FileNotFoundError: missing.xyz"),
    ],
)
def test_validator_raises_trait_errors(error: Exception, expected_msg: str) -> None:
    """validator() wraps non-TraitErrors in a chained TraitError."""

    class Checked(tl.HasTraits):
        """HasTraits with an always failing validator."""

        value = tl.Int()

        @_traits.validator("value")
        def _check_value(self, _proposal: tl.Bunch) -> Any:
            """Raise the parametrized error."""
            raise error

    with pytest.raises(tl.TraitError) as exc_info:
        Checked().value = 1
    assert str(exc_info.value) == expected_msg
    if isinstance(error, tl.TraitError):
        assert exc_info.value is error
    else:
        assert exc_info.value.__cause__ is error


def test_unknown_attributes_raise() -> None:
    """A misspelled trait set on a widget raises, private attributes don't."""
    widget = mv.scatter_plot()
    with pytest.raises(AttributeError, match="ScatterPlotWidget option: 'x_axs'"):
        widget.x_axs = {"label": "a"}
    widget._note = "a"


def _is_plain_json(value: Any) -> bool:
    """Whether value holds only exact JSON types (no numpy scalars or arrays)."""
    if isinstance(value, dict):
        keys_ok = all(type(key) is str for key in value)
        return keys_ok and all(map(_is_plain_json, value.values()))
    if type(value) is list:
        return all(map(_is_plain_json, value))
    return type(value) in (type(None), bool, int, float, str)


def _sample(rule: dict[str, Any], kind: str) -> tuple[Any, Any]:
    """A numpy value of the JSON kind, as the rule takes it, and its plain JSON."""
    if kind == "string":
        word = rule.get("values", ["a"])[0]
        return np.str_(word), word
    if kind == "boolean":
        return np.True_, True
    if kind == "number":
        return np.float32(0.5), 0.5
    items = rule.get("items", {})
    raw, plain = _sample(items, items.get("kinds", ["number"])[0])
    if kind == "object":  # data-* keys pass where the others are checked
        option_type = _traits._OPTION_TYPES.get(rule.get("type", ""), {})
        fields = {"data-a": (raw, plain)}
        for key in option_type.get("required", [[]])[0]:
            field = option_type["keys"][key]
            fields[key] = _sample(field, field["kinds"][0])
        raws, plains = zip(*fields.values(), strict=True)
        return (
            dict(zip(fields, raws, strict=True)),
            dict(zip(fields, plains, strict=True)),
        )
    size = rule.get("lengths", [2])[0]
    return np.array([raw] * size), [plain] * size


@pytest.mark.parametrize("widget_cls", WIDGET_CASES, ids=lambda cls: cls.__name__)
def test_config_traits_normalize_on_assignment(
    widget_cls: type[MatterVizWidget], request: pytest.FixtureRequest
) -> None:
    """Config traits convert numpy values assigned later to plain JSON."""
    widget = WIDGET_CASES[widget_cls][0](request)
    # values the validators of these traits accept
    valid_values: dict[str, tuple[Any, Any]] = {
        "tile_plot_config": (
            {"x_range": np.array([0.0, 1.5]), "bins": np.int64(2)},
            {"x_range": [0.0, 1.5], "bins": 2},
        ),
        "data": (
            {"nodes": [], "links": [LINK | {"value": np.float32(3)}]},
            {"nodes": [], "links": [LINK | {"value": 3.0}]},
        ),
        "selected_point": (
            {"series_idx": np.int64(0), "point_idx": np.int64(1)},
            {"series_idx": 0, "point_idx": 1},
        ),
        "atom_type_mapping": ({1: np.str_("Fe")}, {"1": "Fe"}),
    }
    band = {"series": {"type": "series", "series_idx": 0}}
    valid_values["error_bands"] = (
        [band | {"error": np.int64(1)}],
        [band | {"error": 1}],
    )
    if widget.widget_type != "sankey":
        del valid_values["data"]
    assigned: dict[str, Any] = {}
    raw_traits = {
        name
        for cls in widget_cls.__mro__
        for name in vars(cls).get("_raw_json_traits", ())
    }
    for name in widget.public_trait_names():
        trait = widget.traits()[name]
        sub_traits = getattr(trait, "trait_types", [trait])
        if name in raw_traits or trait.read_only:
            continue  # validators convert them (e.g. series to binary) or reject
        rule = trait.metadata.get("options", {})
        kinds = rule.get("kinds", ["object"])
        if "object" in kinds and any(isinstance(sub, tl.Dict) for sub in sub_traits):
            value, expected = valid_values.get(name) or _sample(rule, "object")
        elif any(isinstance(sub, tl.List) and sub._trait is None for sub in sub_traits):
            value, expected = valid_values.get(name) or _sample(rule, "array")
        else:
            continue
        setattr(widget, name, value)
        assigned[name] = expected
    # every other widget has config dicts
    assert assigned or widget_cls is mv.pseudopotentials
    state = widget.get_state(list(assigned))
    assert state == assigned
    assert _is_plain_json(state), {
        key: val for key, val in state.items() if not _is_plain_json(val)
    }


@pytest.mark.parametrize("widget_cls", WIDGET_CASES, ids=lambda cls: cls.__name__)
def test_scalar_traits_take_numpy_reject_non_finite(
    widget_cls: type[MatterVizWidget], request: pytest.FixtureRequest
) -> None:
    """Scalar traits take numpy scalars; Float rejects NaN and inf."""
    widget = WIDGET_CASES[widget_cls][0](request)
    traits = {
        name: widget.traits()[name]
        for name in widget.public_trait_names()
        if name not in widget._raw_json_traits
    }
    floats = [name for name, trait in traits.items() if isinstance(trait, tl.Float)]
    ints = {name: trait for name, trait in traits.items() if isinstance(trait, tl.Int)}
    bools = [name for name, trait in traits.items() if isinstance(trait, tl.Bool)]
    for name in floats:
        setattr(widget, name, np.float32(0.5))
        assert type(getattr(widget, name)) is float
        assert getattr(widget, name) == 0.5
        for bad in (np.nan, -np.inf, np.float32("nan")):
            with pytest.raises(
                tl.TraitError, match=f"'{name}' trait .* must be finite"
            ):
                setattr(widget, name, bad)
            assert getattr(widget, name) == 0.5
    for name, trait in ints.items():  # 1 fits index traits (2 frames, 2 series)
        value = max(1, trait.min or 0)
        setattr(widget, name, np.int64(value))
        assert type(getattr(widget, name)) is int
        assert getattr(widget, name) == value
    for name in bools:  # False passes validators like mv.dos's stack check
        setattr(widget, name, np.bool_(0))
        assert getattr(widget, name) is False


@pytest.mark.parametrize(
    ("make_widget", "trait", "bad_value", "match"),
    [
        (mv.trajectory, "trajectory", "bad", "Unsupported trajectory type"),
        (mv.treemap, "data", {"label": "a", "value": np.nan}, "non-finite"),
        (mv.heatmap_matrix, "values", 1, "expected a dict or a list"),
        (
            lambda: mv.composition("Fe2O3"),
            "composition",
            "Xx9",
            "Invalid element symbol",
        ),
        (mv.scatter_plot, "y_axis", {"label": np.nan}, "non-finite"),
        (
            mv.scatter_plot,
            "heatmap",
            {"x": [np.nan], "y": [], "values": []},
            "non-finite",
        ),
        # keys and words no component reads raise with the known ones, at any depth
        (
            mv.scatter_plot,
            "title",
            {"font": {"size": 9}},
            "font: .+'size', .+'font_size'",
        ),
        (
            mv.scatter_plot,
            "x_axis",
            {"labl": 1},
            "x_axis: unknown key 'labl', .+ 'label'",
        ),
        (
            mv.scatter_plot,
            "x_axis",
            {"scale_type": "ln"},
            r"scale_type: .+ \['arcsinh', ",
        ),
        (
            mv.scatter_plot,
            "color_scale",
            {"scheme": 42},
            "scheme: expected string or array, got 42",
        ),
        (mv.scatter_plot, "ref_lines", [{"type": "line2"}], r"s\[0\].type: .+ 'line'"),
        (
            mv.scatter_plot,
            "series",
            [{"x": [], "y": [], "z": 1}],
            r"s\[0\]: .+ key 'z'",
        ),
        (
            mv.scatter_plot,
            "series",
            [{"x": [0], "y": [1], "point_style": np.array([{"raduis": 4}])}],
            r"point_style\[0\]: .+ 'raduis', .+ 'radius'",
        ),
        (  # an iterator failing inside an option
            mv.scatter_plot,
            "series",
            [{"x": [0], "y": [1], "point_style": map(int, itertools.repeat("a"))}],
            "ValueError: invalid literal",
        ),
        (mv.structure, "vector_configs", {"a": {"colour": 1}}, r"s\.a: .+ 'color'"),
        (
            mv.scatter_plot,
            "title",
            {"font": 14},
            r"title\.font: expected object, got 14",
        ),
        *(
            (mv.scatter_plot, "x_axis", x_axis, rf"x_axis\.{message}")
            for x_axis, message in (
                ({"label": ["a"]}, r"label: expected string, got \['a'\]"),
                ({"range": "auto"}, "range: expected array, got 'auto'"),
                ({"range": [0, 1, 2]}, r"range: expected 2 items, got \[0, 1, 2\]"),
                ({"range": [0, "5"]}, r"range\[1\]: expected number, got '5'"),
            )
        ),
        *(
            (
                lambda: mv.scatter_plot([{"x": [1], "y": [1], "id": "a"}]),
                trait,
                [{side: {"type": "series"} | ref, other: value}],
                rf"{trait}\[0\]\.{side} names no series: .*{next(iter(ref))}",
            )
            for trait, side, ref, other, value in (
                ("error_bands", "series", {"series_idx": 1}, "error", 1),
                ("error_bands", "series", {"series_id": "b"}, "error", 1),
                ("fill_regions", "lower", {"series_idx": -1}, "upper", 0),
            )
        ),
        *(
            (
                lambda: mv.heatmap_matrix(["Fe"], ["O"]),
                "values",
                values,
                rf"values of no {axis}_items: \['Cu'\]",
            )
            for axis, values in (("y", {"Cu": {"Fe": 1}}), ("x", {"O": {"Cu": 1}}))
        ),
        (lambda: mv.xrd({"x": [1], "y": [1]}), "patterns", {"x": [1], "y": []}, "x"),
        (mv.structure, "structure", 5, "Expected a pymatgen Structure"),
        (mv.band_structure, "fermi_level", np.nan, "must be finite"),
        (lambda: mv.spacegroup_bar_plot([225]), "data", [0], r"in \[1, 230\]"),
        # counts and cutoffs need positive values
        (
            HistogramWidget,
            "bins",
            0,
            "'bins' trait .* expected an int or a list, not the int 0",
        ),
        (mv.rdf_plot, "n_bins", -5, "'n_bins' trait .* not be less than 1"),
        (mv.rdf_plot, "cutoff", 0, "cutoff must be > 0, got 0"),
        (mv.rdf_plot, "cutoff", np.float32(-1), "cutoff must be > 0, got -1"),
        # values MatterViz fails to render: keyed rows, KDE widths, paired arrays
        (mv.heatmap_matrix, "x_items", ["Fe", "Fe"], r"duplicates \['Fe'\]"),
        (mv.box_plot, "bandwidth", 0.0, "bandwidth must be > 0, got 0.0"),
        (
            mv.rdf_plot,
            "patterns",
            [{"label": "a", "pattern": {"r": [1, 2], "g_r": [1]}}],
            "'a' needs r and g_r of one length",
        ),
        # a second data source made the state (and its saved JSON) unloadable
        (
            lambda: mv.rdf_plot(patterns=[{"r": [1], "g_r": [1]}]),
            "structures",
            SI_STRUCT,
            "not both",
        ),
        (
            lambda: mv.fermi_surface(fermi_data={"isosurfaces": []}),
            "band_data",
            {"energies": []},
            "exactly one of fermi_data or band_data",
        ),
        (
            lambda: mv.fermi_surface(fermi_data={"isosurfaces": []}),
            "fermi_data",
            None,
            "exactly one of fermi_data or band_data",
        ),
        # converter errors
        (mv.trajectory, "trajectory", {"foo": 1}, "need a 'frames' list"),
        (
            mv.trajectory,
            "trajectory",
            [FE, "missing.xyz"],  # file paths are not read
            "TypeError: Expected a pymatgen Structure.*got str",
        ),
        (mv.dos, "doses", "missing/vasprun.xml", "Unsupported type for DOS"),
        # band and DOS labels
        (
            lambda: mv.bands_and_dos(
                doses={"a": {"frequencies": [0], "densities": [1]}}
            ),
            "band_structs",
            {"b": {"qpoints": [], "frequencies": []}},
            r"band_keys=\{'b'\} and dos_keys=\{'a'\} must be identical",
        ),
        (
            lambda: mv.bands_and_dos(
                band_structs={"a": {"qpoints": [], "frequencies": []}}
            ),
            "doses",
            {"b": {"frequencies": [0], "densities": [1]}},
            r"band_keys=\{'a'\} and dos_keys=\{'b'\} must be identical",
        ),
        # labels equal as strings
        *(
            (widget_cls, "structures", {1: SI_STRUCT, "1": SI_STRUCT}, "unique as str")
            for widget_cls in (CoordinationBarPlotWidget, mv.rdf_plot)
        ),
        # all of one list of keys, the closest named
        (mv.scatter_plot, "fill_regions", [{"lower": 0}], r"\[0\]: missing 'upper'$"),
        (
            mv.scatter_plot,
            "ref_lines",
            [{"type": "horizontal"}],
            "missing 'y', or 'x', or 'intercept' and 'slope', or 'p1' and 'p2'$",
        ),
        (mv.structure, "volumetric_data", None, "list of volumes or a {prefix"),
        (mv.treemap, "zoom_root_id", True, "string or number, got True"),
    ],
)
def test_invalid_batched_assignment_rolls_back(
    make_widget: Any, trait: str, bad_value: Any, match: str
) -> None:
    """An invalid batched value raises TraitError and rolls back the batch."""
    widget = make_widget()
    old_state = widget.to_dict()
    observer = Mock()
    widget.observe(observer, names=["css", trait])

    def assign_batch() -> None:
        """Set valid css, then the bad value, in one batch."""
        with widget.hold_trait_notifications():
            widget.css = "height: 123px;"
            setattr(widget, trait, bad_value)

    with pytest.raises(tl.TraitError, match=match):
        assign_batch()
    assert widget.to_dict() == old_state
    observer.assert_not_called()
    with pytest.raises(tl.TraitError, match=match):  # same outside a batch
        setattr(widget, trait, bad_value)
    assert widget.to_dict() == old_state


@pytest.mark.parametrize(
    ("make_widget", "old_source", "new_source", "new_value"),
    [
        (
            lambda: mv.rdf_plot(patterns=[{"r": [1], "g_r": [1]}]),
            "patterns",
            "structures",
            SI_STRUCT,
        ),
        (
            lambda: mv.fermi_surface(fermi_data={"isosurfaces": []}),
            "fermi_data",
            "band_data",
            {"energies": []},
        ),
    ],
)
def test_data_source_swap_in_batch(
    make_widget: Any, old_source: str, new_source: str, new_value: Any
) -> None:
    """Swapping data sources in a batch passes and round-trips through JSON."""
    widget = make_widget()
    with widget.hold_trait_notifications():
        setattr(widget, old_source, None)
        setattr(widget, new_source, new_value)
    assert getattr(widget, old_source) is None
    assert getattr(widget, new_source) == new_value
    assert from_json(widget.to_json()).to_dict() == widget.to_dict()
