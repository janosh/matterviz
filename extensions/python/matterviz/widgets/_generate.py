"""Generate ``_schema_traits.py``, a widget class per MatterViz component, and
``_option_types.json``, the keys and words of their options, from the bundle's
``widget-model-schema.json`` and ``widget-option-types.json``: after
``vp run build:anywidget`` run ``uv run --no-project matterviz/widgets/_generate.py``.
Imports nothing of matterviz, so it runs by path while its outputs are stale or missing.
"""

from __future__ import annotations

import json
import os
import textwrap
from collections import Counter, defaultdict
from typing import Any


WIDGETS_DIR = os.path.dirname(os.path.abspath(__file__))
SCHEMA_TRAITS_PATH = f"{WIDGETS_DIR}/_schema_traits.py"
OPTION_TYPES_PATH = f"{WIDGETS_DIR}/_option_types.json"
# traitlets type of each JSON kind, in the order Union members are tried
_KIND_TRAITS = {"boolean": "tl.Bool", "number": "tl.Float", "string": "tl.Unicode"}
_KIND_TRAITS |= {"integer": "tl.Int", "object": "tl.Dict", "array": "tl.List"}
# conversion of a key's input by its schema format (input_format in model-schema.ts)
_FORMAT_TRAITS = {
    "structure": "structure_to_dict",
    "crystal": "partial(structure_to_dict, periodic=True)",
    "structures": "labeled_structures",
    "crystals": "crystal_structures",
    "phase_entries": "normalize_convex_hull_entries, tl.List()",
}
_UNION_MEMBERS = {"tl.Bool": "JsonBool", "tl.Float": "JsonFloat", "tl.Int": "JsonInt"}


def load_schema(name: str = "widget-model-schema") -> dict[str, dict[str, Any]]:
    """``{widget_type: {doc?, data_keys, keys: {model key: {type, enum?, ...}}}}`` (or
    another JSON file) of the bundle in ``MATTERVIZ_ANYWIDGET_DIR`` (default: this
    checkout's build).
    """
    build_dir = f"{WIDGETS_DIR}/../../../anywidget/build"
    bundle_dir = os.environ.get("MATTERVIZ_ANYWIDGET_DIR", build_dir)
    with open(f"{bundle_dir}/{name}.json", encoding="utf-8") as file:
        return json.load(file)


def _enum_names(schema: dict[str, dict[str, Any]]) -> dict[tuple[str, ...], str]:
    """Constant names of the long string enums several keys take (the d3
    interpolators), each after the key taking it most often.
    """
    keys_of: defaultdict[tuple[str, ...], list[str]] = defaultdict(list)
    for widget in schema.values():
        for key, spec in widget["keys"].items():
            if len(enum := tuple(spec.get("enum", ()))) >= 10:
                keys_of[enum].append(key)
    return {
        enum: f"_{Counter(keys).most_common(1)[0][0].upper()}"
        for enum, keys in keys_of.items()
        if len(keys) > 1
    }


def trait_source(spec: dict[str, Any], enum_names: dict[tuple[str, ...], str]) -> str:
    """Source of a synced trait taking a model key's JSON kinds: None by default
    unless the schema gives one, strings of an ``enum`` only, ``options`` as the rule
    its dicts and lists are checked against. An ``output`` key, which only the
    frontend writes, is read-only. A key with a ``format`` converts its input instead.
    """
    if "format" in spec:
        return f"normalized_trait({_FORMAT_TRAITS[spec['format']]})"
    values = spec.get("enum")
    enum = enum_names.get(tuple(values or ()), repr(values))
    members: list[tuple[str, str]] = []
    for kind, trait in _KIND_TRAITS.items():
        if kind not in spec["type"]:
            continue
        if kind == "string" and values:
            members.append(("tl.CaselessStrEnum", f"values={enum}"))
        elif kind == "integer":
            members.append((trait, f"min={spec['minimum']}"))
        else:
            members.append((trait, ""))
    if len(members) > 1:
        # optional_trait swaps in the numpy-taking, bool-rejecting scalar traits only
        # at the top level
        inner = ", ".join(
            f"{_UNION_MEMBERS.get(trait, trait)}({args})" for trait, args in members
        )
        members = [("tl.Union", f"trait_types=[{inner}]")]
    default = f"default_value={spec['default']!r}" if "default" in spec else ""
    read_only = "read_only=True" if spec.get("output") else ""
    options = f"options={spec['options']!r}" if "options" in spec else ""
    args = filter(None, [*members[0], default, read_only, options])
    return f"optional_trait({', '.join(args)})"


def option_types_source(option_types: dict[str, dict[str, Any]]) -> str:
    """Source of ``_option_types.json``, one type per line."""
    lines = (json.dumps({name: rules})[1:-1] for name, rules in option_types.items())
    return "{\n" + ",\n".join(lines) + "\n}\n"


def schema_traits_source(schema: dict[str, dict[str, Any]]) -> str:
    """Source of ``_schema_traits.py``: a widget class per widget type with its
    positional data keys, a trait per model key and the schema's docstring, if any.
    """
    enum_names = _enum_names(schema)
    lines = [
        '"""A widget class per MatterViz component with the synced traits of its model',
        "keys, generated from the bundle's widget-model-schema.json by",
        "`uv run --no-project matterviz/widgets/_generate.py`. Don't edit (excluded",
        "from ruff): components that need their own defaults, validation or docs",
        "have a hand-written subclass in their own module.",
        '"""',
        "",
        "from functools import partial",
        "",
        "import traitlets as tl",
        "",
        "from matterviz.widgets._normalize import (",
        "    crystal_structures,",
        "    labeled_structures,",
        "    normalize_convex_hull_entries,",
        "    structure_to_dict,",
        ")",
        "from matterviz.widgets._traits import (",
        "    JsonBool,",
        "    JsonFloat,",
        "    JsonInt,",
        "    normalized_trait,",
        "    optional_trait,",
        ")",
        "from matterviz.widgets.base import MatterVizWidget",
        "",
        *(f"{name} = {list(enum)}" for enum, name in enum_names.items()),
    ]
    fields = {
        name: {
            f"    {key} = {trait_source(spec, enum_names)}"
            for key, spec in widget["keys"].items()
        }
        for name, widget in schema.items()
    }
    # One mixin per widget, most specific family first. Share only identical
    # declarations (including defaults and validation), keeping overrides local.
    bases: dict[str, str] = {}
    for mixin, keys in (
        ("_DualAxisPlot", {"x2_axis", "show_controls"}),
        ("_CartesianPlot", {"display", "padding"}),
        ("_PlotWithLegend", {"show_legend", "padding"}),
        ("_ControlPane", {"controls_pane_props"}),
        ("_Controls", {"show_controls"}),
    ):
        family = {
            name
            for name in schema.keys() - bases.keys()
            if keys <= schema[name]["keys"].keys()
        }
        if len(family) < 2:
            continue
        shared = set.intersection(*(fields[name] for name in family))
        if not shared:
            continue
        lines += ["", "", f"class {mixin}(tl.HasTraits):", *sorted(shared)]
        for name in family:
            fields[name] -= shared
            bases[name] = f"{mixin}, MatterVizWidget"

    for widget_type, widget in schema.items():
        cls_name = "".join(map(str.capitalize, widget_type.split("_"))) + "Widget"
        doc = widget.get("doc", f"Synced traits of the {widget_type} widget.")
        doc = textwrap.indent(
            textwrap.fill(f'"""{doc}', 84, break_on_hyphens=False), " " * 4
        )
        type_trait = f'tl.Unicode("{widget_type}", read_only=True)'
        base = bases.get(widget_type, "MatterVizWidget")
        lines += ["", "", f"class {cls_name}({base}):"]
        lines += [doc + ('\n    """' if "\n" in doc else '"""'), ""]
        lines += [f"    widget_type = {type_trait}.tag(sync=True)"]
        lines += [f"    _positional_traits = {tuple(widget['data_keys'])}"]
        lines += sorted(fields[widget_type])
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    # build the source first: a missing bundle must not leave an empty module
    sources = {
        SCHEMA_TRAITS_PATH: schema_traits_source(load_schema()),
        OPTION_TYPES_PATH: option_types_source(load_schema("widget-option-types")),
    }
    for out_path, source in sources.items():
        with open(out_path, "w", encoding="utf-8") as out_file:
            out_file.write(source)
        print(f"wrote {out_path}")  # ruff: ignore[print]
