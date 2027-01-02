"""Lint the Python<->JS widget trait contract.

A Python trait the JS bridge (matterviz/extensions/anywidget/anywidget.ts)
doesn't read is silently dead (historic examples: ``missing_color``,
``ScatterPlotWidget.show_legend``, ``ChemPotDiagramWidget.css``); a bridge key
without a Python trait is a prop users cannot set. The bundle build writes
``widget-model-schema.json`` next to ``matterviz.js``: per widget type its data keys
and each model key's JSON kinds (``{"type": [...], "enum": [...], "minimum": ...}``,
typed from the component props it drives, ``integer`` for index and count keys).
``matterviz/widgets/_generate.py`` writes the widget classes from it; these tests
check that the committed ones are current and that hand-written overrides still fit.
``widget-option-types.json`` lists the keys of each option's dict the same way.
"""

from __future__ import annotations

from typing import Any

import pytest
import traitlets as tl
from pymatgen.analysis.phase_diagram import PDEntry
from pymatgen.core import Lattice, Molecule, Structure

from matterviz.widgets import _schema_traits
from matterviz.widgets._generate import (
    OPTION_TYPES_PATH,
    SCHEMA_TRAITS_PATH,
    load_schema,
    option_types_source,
    schema_traits_source,
)
from matterviz.widgets._normalize import structure_to_dict
from matterviz.widgets._traits import _Normalized
from matterviz.widgets.base import MatterVizWidget, widget_classes


# Widgets whose constructors reject empty input
_MINIMAL_KWARGS: dict[str, dict[str, Any]] = {
    "FermiSurfaceWidget": {"fermi_data": {"isosurfaces": []}}
}
WIDGET_CLASSES = sorted(widget_classes().values(), key=lambda cls: cls.__name__)
JSON_KINDS = ("string", "number", "boolean", "object", "array")


@pytest.fixture(scope="module")
def js_schema() -> dict[str, dict[str, Any]]:
    """The active bundle's {widget_type: {data_keys, keys: {model key: {type}}}}."""
    return load_schema()


def test_generated_widget_classes_are_current(js_schema: dict[str, Any]) -> None:
    """The committed files are what the generator writes for the bundle."""
    assert widget_classes().keys() == js_schema.keys()
    for file_path, source in (
        (SCHEMA_TRAITS_PATH, schema_traits_source(js_schema)),
        (OPTION_TYPES_PATH, option_types_source(load_schema("widget-option-types"))),
    ):
        with open(file_path, encoding="utf-8") as file:
            stale = "run `uv run --no-project matterviz/widgets/_generate.py`"
            assert file.read() == source, f"{file_path} is stale: {stale}"


H2 = Molecule("H2", [[0, 0, 0], [0, 0, 0.74]])
FE = Structure(Lattice.cubic(3), ["Fe"], [[0, 0, 0]])


@pytest.mark.parametrize(
    ("fmt", "given", "synced"),
    [
        ("structure", H2, structure_to_dict(H2)),
        ("structures", [H2], {"Structure 1": structure_to_dict(H2)}),
        ("crystal", FE, structure_to_dict(FE)),
        ("crystals", [FE], {"Structure 1": structure_to_dict(FE)}),
        (
            "phase_entries",
            [PDEntry("Li2O", -14.3)],
            [{"composition": {"Li": 2, "O": 1}, "energy": -14.3}],
        ),
    ],
)
def test_generated_traits_convert_by_format(
    js_schema: dict[str, Any], fmt: str, given: Any, synced: Any
) -> None:
    """Each key of a format takes pymatgen objects, molecules too unless crystals."""
    generated = {
        cls.class_traits()["widget_type"].default_value: cls
        for cls in vars(_schema_traits).values()
        if isinstance(cls, type) and issubclass(cls, MatterVizWidget)
    }
    keys = [
        (widget_type, key)
        for widget_type, widget in js_schema.items()
        for key, spec in widget["keys"].items()
        if spec.get("format") == fmt
    ]
    assert keys
    for widget_type, key in keys:
        assert getattr(generated[widget_type](**{key: given}), key) == synced


def _trait_kinds(trait: tl.TraitType) -> tuple[set[str], list[str] | None]:
    """JSON kinds a trait accepts besides None, and its string enum values."""
    if isinstance(trait, _Normalized):
        trait = trait.output
    if isinstance(trait, tl.Union):
        kinds: set[str] = set()
        enums: list[str] = []
        open_string = False
        for member in trait.trait_types:
            member_kinds, member_enum = _trait_kinds(member)
            kinds |= member_kinds
            if member_enum is not None:
                enums += member_enum
            elif "string" in member_kinds:
                open_string = True
        return kinds, None if open_string or not enums else enums
    if isinstance(trait, tl.Enum):  # incl. CaselessStrEnum
        values = list(trait.values or [])
        kinds = {_value_kind(val) for val in values}
        str_values = [val for val in values if isinstance(val, str)]
        return kinds, str_values or None
    for trait_cls, kind in (
        (tl.Unicode, "string"),
        (tl.Bool, "boolean"),
        (tl.Float, "number"),
        (tl.Int, "integer"),
        (tl.Dict, "object"),
        (tl.List, "array"),
        (tl.Tuple, "array"),
    ):
        if isinstance(trait, trait_cls):
            return {kind}, None
    if type(trait) is tl.Any:
        return set(JSON_KINDS), None
    raise TypeError(f"no JSON kind for trait {trait!r}")


def _value_kind(value: object) -> str:
    """JSON kind of an enum value."""
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int | float):
        return "number"
    if isinstance(value, str):
        return "string"
    raise TypeError(f"no JSON kind for enum value {value!r}")


def _schema_mismatches(
    name: str, trait: tl.TraitType, schema: dict[str, Any]
) -> list[str]:
    """Ways a trait's type doesn't fit the JS schema descriptor of its key."""
    js_kinds = set(schema["type"])
    if "number" in js_kinds:  # an int is a number
        js_kinds.add("integer")
    js_enum = schema.get("enum")
    py_kinds, py_enum = _trait_kinds(trait)
    problems: list[str] = []
    if type(trait) is tl.Any:
        if len(js_kinds - {"null"}) < 2:
            problems += [f"{name}: tl.Any where JS takes only {schema['type']}"]
    elif extra := py_kinds - js_kinds:
        problems += [f"{name}: Python allows {sorted(extra)}, JS takes {schema}"]
    # the trait's numbers (its own, or a Union member's) start at the minimum
    mins = {
        member.min
        for member in getattr(trait, "trait_types", [trait])
        if isinstance(member, tl.Int | tl.Float)
    } or {None}
    if "minimum" in schema and mins != {schema["minimum"]}:
        problems += [f"{name}: min {sorted(mins, key=str)}, JS takes {schema}"]
    # None reaches JS props as unset (the component default), so allow_none always
    # fits; a key whose prop takes null (e.g. color_bar=None hides it) needs it
    if "null" in js_kinds and not trait.allow_none:
        problems += [f"{name}: JS takes null but the trait rejects None"]
    # a key with a schema default acts on None (color_bar=None hides the bar)
    if "default" in schema and trait.default() != schema["default"]:
        problems += [f"{name}: default {trait.default()!r}, JS takes {schema}"]
    # only the frontend writes an output key, so Python must not take a value for it
    if trait.read_only != schema.get("output", False):
        problems += [f"{name}: read_only={trait.read_only}, JS takes {schema}"]
    if js_enum is not None and "string" in py_kinds and type(trait) is not tl.Any:
        if py_enum is None:
            problems += [f"{name}: open string, JS takes only {js_enum}"]
        elif sorted(py_enum) != sorted(js_enum):
            problems += [f"{name}: enum {sorted(py_enum)} != JS {js_enum}"]
    return problems


@pytest.mark.parametrize("cls", WIDGET_CLASSES)
def test_python_traits_match_js_contract(
    cls: type[MatterVizWidget], js_schema: dict[str, Any]
) -> None:
    """Check all public keys, positional order, types and defaults against JS."""
    widget = cls(**_MINIMAL_KWARGS.get(cls.__name__, {}))
    schema = js_schema[widget.widget_type]
    keys = schema["keys"]
    assert set(widget._synced_keys) - {"widget_type"} == keys.keys()
    assert cls._positional_traits == tuple(schema["data_keys"])
    traits = widget.traits()
    mismatches = [
        problem
        for key, spec in keys.items()
        for problem in _schema_mismatches(key, traits[key], spec)
    ]
    assert not mismatches, "\n".join(mismatches)


def test_widget_type_is_read_only() -> None:
    """No widget can be built as another type (widget_type="trajectory" made a
    broken structure widget).
    """
    for cls in WIDGET_CLASSES:
        with pytest.raises(tl.TraitError, match="read-only"):
            cls(**_MINIMAL_KWARGS.get(cls.__name__, {}), widget_type="other")


def test_unread_traits_are_unknown_options(js_schema: dict[str, Any]) -> None:
    """show_controls exists only on widgets whose component reads it: elsewhere it
    raises as an unknown option. Every component takes css on its root.
    """
    unread: dict[str, set[str]] = {"css": set(), "show_controls": set()}
    for cls in WIDGET_CLASSES:
        widget_type = cls.class_traits()["widget_type"].default_value
        for name in unread.keys() - js_schema[widget_type]["keys"].keys():
            unread[name].add(widget_type)
            kwargs = _MINIMAL_KWARGS.get(cls.__name__, {}) | {name: None}
            unknown = rf"Unknown {cls.__name__} options: \['{name}'\]"
            with pytest.raises(TypeError, match=unknown):
                cls(**kwargs)
            assert name not in cls.class_trait_names()
    no_controls = {"chem_pot_diagram", "composition", "periodic_table"}
    no_controls |= {"phonon_mode_explorer", "spacegroup_bar", "structure_diff"}
    no_controls |= {"structure_explorer", "saed_pattern", "pseudopotentials"}
    no_controls |= {"shared_legend"}
    assert unread == {"css": set(), "show_controls": no_controls}


def test_traits_avoid_names_ipywidgets_reads() -> None:
    """No trait takes a name that DOMWidgetView of ipywidgets reads: it expects models
    in style and layout and throws an uncaught error in the console on a string.
    """
    from ipywidgets import DOMWidget

    reserved = {*DOMWidget.class_trait_names(), "style"}
    redeclared = {
        (cls.__name__, name)
        for cls in WIDGET_CLASSES
        for name in reserved & set(cls.public_trait_names())
    }
    assert redeclared == set()


def test_public_trait_names_exclude_framework_traits() -> None:
    """public_trait_names() leaves out the traits of anywidget and ipywidgets."""
    from anywidget import AnyWidget

    from matterviz.widgets import StructureWidget

    framework = set(AnyWidget.class_traits(sync=True))
    assert MatterVizWidget.public_trait_names() == ["widget_type"]
    names = set(StructureWidget.public_trait_names())
    assert {"widget_type", "css", "show_controls", "structure"} <= names
    assert not names & framework
    assert not any(name.startswith("_") for name in names)
    widget = StructureWidget()
    assert widget._synced_keys == StructureWidget.public_trait_names()
    assert set(widget.to_dict()) == set(widget._synced_keys)
    # the frontend's error report syncs outside that contract, so it is no input
    assert widget.render_error is None
    widget.set_state({"_render_error": "DOS 1 has no site projections"})
    assert widget.render_error == "DOS 1 has no site projections"
    assert "_render_error" not in widget.to_json()
    widget.add_traits(extra=tl.Bool().tag(sync=True))
    assert set(widget.public_trait_names()) == names | {"extra"}
    assert set(StructureWidget.public_trait_names()) == names


@pytest.mark.parametrize(
    ("trait", "schema", "n_problems"),
    [
        (tl.CaselessStrEnum(["a", "b"]), {"type": ["string"], "enum": ["a", "b"]}, 0),
        (tl.CaselessStrEnum(["a"]), {"type": ["string"], "enum": ["a", "b"]}, 1),
        (tl.Unicode(), {"type": ["string"], "enum": ["a"]}, 1),
        (tl.Bool(), {"type": ["string"], "enum": ["a"]}, 1),
        (tl.Int(allow_none=True), {"type": ["number"]}, 0),
        (tl.Int(min=0), {"type": ["integer"], "minimum": 0}, 0),
        (tl.Int(min=1), {"type": ["integer"], "minimum": 0}, 1),
        (
            tl.Union([tl.Int(min=0), tl.List()]),
            {"type": ["integer", "array"], "minimum": 0},
            0,
        ),
        (
            tl.Union([tl.Int(), tl.List()]),
            {"type": ["integer", "array"], "minimum": 0},
            1,
        ),
        (tl.Float(), {"type": ["integer"], "minimum": 0}, 2),  # 1.5 fits, no min
        (tl.Dict(), {"type": ["object", "null"]}, 1),
        (tl.Dict(allow_none=True), {"type": ["object", "null"]}, 0),
        (
            tl.Dict(default_value=None, allow_none=True),
            {"type": ["object", "null"], "default": {}},
            1,
        ),
        (tl.Dict(allow_none=True), {"type": ["object", "null"], "default": {}}, 0),
        (tl.Any(), {"type": ["object"]}, 1),
        (tl.Any(), {"type": ["object", "array", "null"]}, 0),
        (tl.Union([tl.Bool(), tl.Dict()]), {"type": ["boolean", "object"]}, 0),
        (tl.Union([tl.Bool(), tl.List()]), {"type": ["boolean", "object"]}, 1),
        (tl.List(read_only=True), {"type": ["array"], "output": True}, 0),
        (tl.List(), {"type": ["array"], "output": True}, 1),  # Python could set it
        (tl.List(read_only=True), {"type": ["array"]}, 1),  # Python can't set it
    ],
)
def test_schema_mismatches(
    trait: tl.TraitType, schema: dict[str, Any], n_problems: int
) -> None:
    """_schema_mismatches flags extra kinds, null, lone tl.Any, enum, min and default
    drift.
    """
    assert len(_schema_mismatches("key", trait, schema)) == n_problems
