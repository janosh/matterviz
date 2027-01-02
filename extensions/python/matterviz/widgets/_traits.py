"""Shared synced display traits; widget-specific defaults stay on each widget."""

from __future__ import annotations

import difflib
import functools
import json
import math
import os
import reprlib
from typing import TYPE_CHECKING, Any

import numpy as np
import traitlets as tl

from matterviz.widgets._binary import BINARY_FORMAT
from matterviz.widgets._normalize import (
    materialize_iterator,
    normalize_plot_json,
    with_defaults,
)


if TYPE_CHECKING:
    from collections.abc import Callable, Iterable


# Mirror matterviz HierarchyChartState.export_sources: svelte-widgets' figure_sources
# images plus CSV and JSON (hand-kept: ExportFormat is an open union the schema can't
# enumerate)
HIERARCHY_EXPORT_FORMATS = ("png", "webp", "jpeg", "svg", "csv", "json")


def trait_errors[**P, R](func: Callable[P, R], *args: P.args, **kwargs: P.kwargs) -> R:
    """``func(*args, **kwargs)``, its errors re-raised as TraitError. Inside
    ``hold_trait_notifications()`` (which widget constructors use) validators run
    when the batch ends, and traitlets rolls the batch back only for a TraitError:
    any other error (e.g. a KeyError or FileNotFoundError while converting the value)
    would leave the invalid value set and synced.
    """
    try:
        return func(*args, **kwargs)
    except tl.TraitError:
        raise
    except Exception as exc:
        raise tl.TraitError(f"{type(exc).__name__}: {exc}") from exc


def validator(*names: str) -> Callable[[Callable[..., Any]], Any]:
    """``tl.validate`` re-raising any error of the validator as TraitError (see
    ``trait_errors``). An iterator value (e.g. a generator) reaches the validator as
    the list of its items.
    """

    def decorator(func: Callable[..., Any]) -> Any:
        """Wrap func's errors in TraitError."""

        @functools.wraps(func)
        def checked(obj: Any, proposal: tl.Bunch) -> Any:
            """Func's validated value, its errors as TraitError."""
            value = trait_errors(materialize_iterator, proposal["value"])
            return trait_errors(func, obj, tl.Bunch(proposal, value=value))

        return tl.validate(*names)(checked)

    return decorator


class JsonFloat(tl.Float):
    """Float trait also taking numpy real scalars (e.g. ``np.float32``, ``np.int64``)
    and rejecting bools, NaN and infinities (not JSON).
    """

    def validate(self, obj: Any, value: Any) -> float:
        """Finite float of value."""
        if isinstance(value, bool):
            self.error(obj, value)
        if isinstance(value, (np.floating, np.integer)):
            value = value.item()
        if isinstance(value, float) and not math.isfinite(value):
            raise tl.TraitError(
                f"The {self.name!r} trait of a {type(obj).__name__} instance must be "
                f"finite, got {value!r}"
            )
        return super().validate(obj, value)


class JsonInt(tl.Int):
    """Int trait also taking numpy integer scalars (e.g. ``np.argmax`` results)
    and rejecting bools.
    """

    def validate(self, obj: Any, value: Any) -> int:
        """Int of value."""
        if isinstance(value, bool):
            self.error(obj, value)
        if isinstance(value, np.integer):
            value = int(value)
        return super().validate(obj, value)


class JsonBool(tl.Bool):
    """Bool trait also taking numpy booleans (e.g. ``(values > 0).any()``)."""

    def validate(self, obj: Any, value: Any) -> bool:
        """Bool of value."""
        if isinstance(value, np.bool_):
            value = bool(value)
        return super().validate(obj, value)


# {type name: {"keys": {key: rule}, "required": [[key, ...], ...]}} of the objects
# options hold, see checked_options
with open(f"{os.path.dirname(__file__)}/_option_types.json", encoding="utf-8") as _file:
    _OPTION_TYPES: dict[str, dict[str, Any]] = json.load(_file)
# the keys of every object passed on to an HTML element
_HTML_ATTRIBUTES = frozenset.intersection(
    *(
        frozenset(option_type["keys"])
        for option_type in _OPTION_TYPES.values()
        if "accesskey" in option_type["keys"]
    )
)


# in this order: a bool is an int too
_JSON_KINDS = {
    "boolean": bool,
    "number": (int, float),
    "string": str,
    "object": dict,
    "array": (list, tuple),
}


def checked_options(value: Any, rule: dict[str, Any], label: str) -> Any:
    """Value of an option, its words in the case the component reads. A rule
    (OptionRule in model-schema.ts) names the JSON ``kinds`` taken, a dict's
    ``type``, a string's ``values``, a list's ``lengths`` and the ``items`` rule of a
    list or a dict with free keys, {} allows anything.

    Raises:
        TraitError: For a key, word or kind of value the component would ignore, or
            a missing key it can't do without.
    """
    if not rule:
        return value
    value = materialize_iterator(value)
    # arrays of dicts or words, which raw series still hold
    if getattr(getattr(value, "dtype", None), "kind", None) in ("O", "U"):
        value = value.tolist()
    given = (kind for kind, cls in _JSON_KINDS.items() if isinstance(value, cls))
    kinds = rule.get("kinds")
    if kinds and (kind := next(given, None)) and kind not in kinds:
        expected = " or ".join(kinds)
        raise tl.TraitError(f"{label}: expected {expected}, got {reprlib.repr(value)}")
    items = rule.get("items", {})
    if isinstance(value, dict) and value.get("format") != BINARY_FORMAT:
        option_type = _OPTION_TYPES[rule["type"]] if "type" in rule else {}
        fields = option_type.get("keys", {})
        for key in value if fields else ():
            # fields hold HTML attributes but for these
            if key not in fields and not str(key).startswith(("aria-", "data-")):
                raise tl.TraitError(f"{label}: {_unknown('key', key, fields)}")
        checked = {
            key: checked_options(val, fields.get(key, items), f"{label}.{key}")
            for key, val in value.items()
        }
        required = option_type.get("required", [[]])
        if not any(value.keys() >= set(keys) for keys in required):
            raise tl.TraitError(f"{label}: {_missing(value, required)}")
        return checked
    if isinstance(value, list | tuple):
        if len(value) not in rule.get("lengths", [len(value)]):
            lengths = " or ".join(map(str, rule["lengths"]))
            raise tl.TraitError(
                f"{label}: expected {lengths} items, got {reprlib.repr(value)}"
            )
        return [
            checked_options(val, items, f"{label}[{idx}]")
            for idx, val in enumerate(value)
        ]
    if "values" in rule and isinstance(value, str):
        for word in rule["values"]:
            if word.lower() == value.lower():
                return word
        raise tl.TraitError(f"{label}: {_unknown('value', value, rule['values'])}")
    return value


def _missing(given: dict[str, Any], required: list[list[str]]) -> str:
    """Error naming what is left out of the key lists that share most with given."""
    shared = [len(given.keys() & keys) for keys in required]
    left_out = (
        " and ".join(repr(key) for key in keys if key not in given)
        for keys, n_shared in zip(required, shared, strict=True)
        if n_shared == max(shared)
    )
    return f"missing {', or '.join(left_out)}"


def _unknown(kind: str, given: Any, known: Iterable[str]) -> str:
    """Error naming the known words close to the given one, else all of them."""
    by_lower = {word.lower(): word for word in known}
    close = difflib.get_close_matches(str(given).lower(), by_lower)
    if close:
        hint = f"did you mean {' or '.join(repr(by_lower[word]) for word in close)}?"
    elif "accesskey" in known:
        own = sorted(set(known) - _HTML_ATTRIBUTES)
        hint = f"use one of {own} or an HTML attribute"
    else:
        hint = f"use one of {sorted(known)}"
    return f"unknown {kind} {given!r}, {hint}"


def _is_stored_value(trait: tl.TraitType, obj: Any, value: Any) -> bool:
    """Whether value is the trait's already validated value being set again:
    ``HasTraits.__init__`` re-sets every constructor kwarg after cross-validation,
    which ran each conversion twice (e.g. 2x the structure dict walks).
    """
    return obj._cross_validation_lock and value is obj._trait_values.get(trait.name)


class _JsonNormalized(tl.TraitType):
    """Mixin running every assigned value (in the constructor or later) through
    normalize_plot_json (numpy arrays/scalars to lists/floats/ints) before the
    container check and any ``@validator``, unless the widget lists the trait in its
    ``_raw_json_traits`` (e.g. series its validator encodes as binary buffers).
    """

    def _validate(self, obj: Any, value: Any) -> Any:
        """JSON-normalized value, validated by the container trait."""
        if _is_stored_value(self, obj, value):
            return value
        value = materialize_iterator(value)  # raw traits too, before the List check
        mro = type(obj).__mro__
        label = f"{type(obj).__name__}.{self.name}"
        if not any(self.name in vars(cls).get("_raw_json_traits", ()) for cls in mro):
            value = trait_errors(normalize_plot_json, value, label)
        rule = self.metadata.get("options", {})
        value = trait_errors(checked_options, value, rule, label)
        return super()._validate(obj, value)


class JsonDict(_JsonNormalized, tl.Dict):
    """Dict trait whose values are JSON-normalized on every assignment."""


class JsonList(_JsonNormalized, tl.List):
    """List trait whose values are JSON-normalized on every assignment."""


class JsonUnion(_JsonNormalized, tl.Union):
    """Union trait whose values are JSON-normalized on every assignment."""


_JSON_TRAITS = {
    tl.Dict: JsonDict,
    tl.List: JsonList,
    tl.Union: JsonUnion,
    tl.Float: JsonFloat,
    tl.Int: JsonInt,
    tl.Bool: JsonBool,
}


def optional_trait(
    trait_cls: Any,
    default_value: Any = None,
    options: dict[str, Any] | None = None,
    **kwargs: Any,
) -> Any:
    """Synced trait taking None, its default so the frontend component default
    applies (a prop whose None means off defaults to ``{}`` instead, e.g.
    ``color_bar``). Dict, List and Union traits JSON-normalize every assigned value,
    Float, Int and Bool traits take numpy scalars (Float rejects non-finite values).
    ``options`` is the rule checked_options holds a Dict, List or Union value to.
    """
    trait_cls = _JSON_TRAITS.get(trait_cls, trait_cls)
    trait = trait_cls(allow_none=True, default_value=default_value, **kwargs)
    return trait.tag(sync=True, options=options or {})


# JSON container traits a normalized value is checked against
type _OutputTrait = tl.Dict[Any, Any] | tl.List[Any] | tl.Union


class _Normalized(tl.Any):
    """Trait converting every assigned value (in the constructor or later) with a
    normalizer, e.g. structure objects to structure dicts, checked against the
    output trait the frontend expects. None skips both.
    """

    def __init__(self, normalize: Callable[[Any], Any], output: _OutputTrait) -> None:
        """Store the normalizer and output trait, defaulting the trait to None."""
        super().__init__(default_value=None, allow_none=True)
        output.allow_none = True  # None skips it, but its errors say "or None"
        self.normalize, self.output = normalize, output

    def class_init(self, cls: type[tl.HasTraits], name: str | None) -> None:
        """Attach the output trait under this trait's name, so its errors name the
        trait and widget instead of printing the bare trait object.
        """
        super().class_init(cls, name)
        self.output.class_init(cls, name)

    def _validate(self, obj: Any, value: Any) -> Any:
        """Validated value. Unlike traitlets' default, None still runs the widget's
        cross-trait validators (e.g. one-data-source checks), else clearing a trait
        outside ``hold_trait_notifications()`` could leave an invalid state.
        """
        if value is None and not obj._cross_validation_lock:
            return self._cross_validate(obj, value)
        if _is_stored_value(self, obj, value):
            return value
        return super()._validate(obj, value)

    def validate(self, obj: Any, value: Any) -> Any:
        """Normalized value, validated by the output trait. The normalizer's errors
        become TraitError, which rolls back ``hold_trait_notifications()`` batches.
        """
        normalized = trait_errors(self.normalize, materialize_iterator(value))
        return self.output.validate(obj, normalized)


def normalized_trait(
    normalize: Callable[[Any], Any], output: _OutputTrait | None = None
) -> Any:
    """Synced trait passing every assigned value through ``normalize``, whose
    result must be a dict (or match ``output``).
    """
    return _Normalized(normalize, output or tl.Dict()).tag(sync=True)


class HierarchyPlotTraits(tl.HasTraits):
    """Native coloring, label and zoom traits for hierarchy charts."""

    # formats offered in the export pane ([] hides it; None = all the browser encodes)
    export_formats = optional_trait(tl.List, trait=tl.Enum(HIERARCHY_EXPORT_FORMATS))
    # two-way synced zoom state: id (string or number) of the cell the view is rooted on
    zoom_root_id = optional_trait(
        tl.Union, trait_types=[tl.Int(), tl.Float(), tl.Unicode()]
    )

    @validator("zoom_root_id")
    def _reject_bool_zoom_root_id(self, proposal: tl.Bunch) -> Any:
        """Reject bools, which the Int and Float options would take as 1 and 0."""
        if isinstance(proposal["value"], bool):
            raise TypeError(
                f"zoom_root_id must be a string or number, got {proposal['value']!r}"
            )
        return proposal["value"]


_AXIS_OF_KEY = {"x": "x_axis", "values": "x_axis", "y": "y_axis"}


def df_series(
    data: Any, color: str | None, kwargs: dict[str, Any], **columns: str | None
) -> Any:
    """Series from DataFrame columns (``columns`` maps series keys to column names),
    one per value of the ``color`` column. Column names become default axis labels
    in ``kwargs``. Non-DataFrame data passes through unchanged.

    Raises:
        TypeError: If columns are named but data is no DataFrame.
        ValueError: If data is a DataFrame but a column name is missing, or a used
            column has missing or infinite values (plotting the rest would hide
            that rows were lost).
    """
    import pandas as pd

    named = {key: col for key, col in columns.items() if col is not None}
    if not isinstance(data, pd.DataFrame):
        if named or color is not None:
            raise TypeError(
                f"columns {[*named.values(), color]} need a DataFrame, got "
                f"{type(data).__name__}"
            )
        return data
    if missing := sorted(columns.keys() - named.keys()):
        raise ValueError(f"name the DataFrame column(s) for {missing}")
    # one column may fill several roles (e.g. color=x), but is selected once
    grouped = color is not None  # "" is a valid column name
    used_cols = list(dict.fromkeys([*named.values(), *([color] if grouped else [])]))
    df_used = data[used_cols]
    bad = df_used.isna()
    numeric = df_used.select_dtypes("number").columns
    bad[numeric] |= np.isinf(df_used[numeric].to_numpy(dtype=float))
    if n_bad := int(bad.any(axis=1).sum()):
        raise ValueError(
            f"columns {used_cols} have missing or non-finite values in {n_bad} of "
            f"{len(df_used)} rows. Drop or replace them before plotting."
        )
    # horizontal bars and boxes put the x column's values on the y axis
    flip = str(kwargs.get("orientation", "")).lower() == "horizontal"
    axes = {"x_axis": "y_axis", "y_axis": "x_axis"} if flip else {}
    axis_labels = {
        axes.get(_AXIS_OF_KEY[key], _AXIS_OF_KEY[key]): {"label": col}
        for key, col in named.items()
        if key in _AXIS_OF_KEY
    }
    kwargs.update(with_defaults(axis_labels, kwargs))
    groups = (
        df_used.groupby(color, sort=False, observed=True)
        if grouped
        else [(None, df_used)]
    )
    return [
        {key: group[col].to_numpy() for key, col in named.items()}
        | ({"label": str(name)} if grouped else {})
        for name, group in groups
    ]
