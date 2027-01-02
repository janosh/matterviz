"""Normalization functions to convert pymatgen objects to JSON-serializable dicts
for matterviz Svelte components.
"""

from __future__ import annotations

import math
from collections.abc import Iterator
from datetime import date
from typing import TYPE_CHECKING, Any

from matterviz.formula import composition_dict
from matterviz.interop import (
    check_periodic,
    has_class,
    is_structure_like,
    structure_dict,
)
from matterviz.structures import normalize_structures
from matterviz.utils import as_array, str_labels


if TYPE_CHECKING:
    from collections.abc import Mapping

    import pandas as pd

# phonopy objects phonopy_dos_dict converts
PHONOPY_DOS = ("phonopy.phonon.dos.TotalDos", "phonopy.api_phonopy.Phonopy")


def materialize_iterator(value: Any) -> Any:
    """List of an iterator's items (generators, ``map``, ``zip``, ``iter(...)``),
    consumed once, so every widget input taking a sequence of items also takes an
    iterator. Other values (sequences, mappings, arrays, objects) pass through.
    Widget traits call this on every assigned value before validating it (see
    ``matterviz.widgets._traits``), and ``normalize_plot_json`` on nested values.
    """
    return list(value) if isinstance(value, Iterator) else value


def with_defaults(defaults: dict[str, Any], kwargs: dict[str, Any]) -> dict[str, Any]:
    """Return widget kwargs over a plot function's defaults, merging dict-valued
    options at every depth, so ``x_axis={"scale_type": "log"}`` keeps the default
    axis label and ``parity={"identity_line": {"dash": "2 2"}}`` its default color.
    Any other user value (including None) replaces its default.
    """
    merged_dicts = {
        key: with_defaults(default, kwargs[key])
        for key, default in defaults.items()
        if isinstance(default, dict) and isinstance(kwargs.get(key), dict)
    }
    return defaults | kwargs | merged_dicts


# as_dict() fields MatterViz never draws, up to ~100 MB on projected band
# structures (band projections, CompleteDos.pdos, phonon eigendisplacements), with
# empty stand-ins set on a shallow copy of a pymatgen object so its as_dict() never
# builds them. That also drops what pymatgen derives from them: atom_dos and spd_dos
# of a CompleteDos and the structure of a projected band structure. A phonon DOS
# (it has ``frequencies``) keeps its ``pdos``: one small row per site, which
# ``project`` plots per element or site.
_UNREAD_ATTRS = {
    "projections": {},
    "pdos": {},
    "eigendisplacements": (),
    "nac_eigendisplacements": [],
}
_UNREAD_KEYS = frozenset(_UNREAD_ATTRS)


def labeled_keys(data: dict[str, Any] | None) -> set[str]:
    """Legend labels of a converted ``{label: obj_dict}`` mapping (all values are
    dicts), ``{""}`` for a single object's dict, which also holds arrays.
    """
    if not data or not all(isinstance(val, dict) for val in data.values()):
        return {""}
    return set(data)


def check_stack_grids(doses: dict[str, Any] | None) -> None:
    """Raise ValueError unless all labeled DOS share one frequency or energy grid,
    since MatterViz stacks curves by index.
    """
    if doses is None or labeled_keys(doses) == {""}:
        return
    import numpy as np

    grids = {
        label: dos.get("frequencies", dos.get("energies"))
        for label, dos in doses.items()
    }
    first_label, first_grid = next(iter(grids.items()))
    # array_equal so list and tuple grids with equal values match
    if mismatched := [
        label for label, grid in grids.items() if not np.array_equal(grid, first_grid)
    ]:
        raise ValueError(
            f"stack=True needs all DOS on one grid, but {mismatched} differ from "
            f"{first_label!r}"
        )


def _object_dict(obj: Any) -> dict[str, Any] | None:
    """Dict of a structure-like, phonopy phonon or MSONable object (pymatgen's
    ``as_dict()`` layout), None for others.
    """
    if is_structure_like(obj):
        return structure_dict(obj)
    if has_class(obj, "phonopy.phonon.band_structure.BandStructure"):
        from matterviz.phonons import phonopy_bands_dict

        dct = phonopy_bands_dict(obj)
    elif has_class(obj, *PHONOPY_DOS):
        from matterviz.phonons import phonopy_dos_dict

        dct = phonopy_dos_dict(obj)
    elif callable(getattr(obj, "as_dict", None)):
        import copy

        obj = copy.copy(obj)  # a shallow copy, the input isn't mutated
        for attr, empty in _UNREAD_ATTRS.items():
            if attr in vars(obj) and _is_unread(attr, vars(obj)):
                setattr(obj, attr, empty)
        dct = obj.as_dict()
    else:
        return None
    return _without_unread(dct)


def _is_unread(key: str, fields: Mapping[str, Any]) -> bool:
    """Whether MatterViz never draws field ``key`` of an object or dict with
    ``fields``: ``_UNREAD_KEYS``, except the ``pdos`` of a phonon DOS.
    """
    return key in _UNREAD_KEYS and not (key == "pdos" and "frequencies" in fields)


def _without_unread(dct: dict[str, Any]) -> dict[str, Any]:
    """Copy of a dict without its unread fields (see ``_is_unread``)."""
    return {key: val for key, val in dct.items() if not _is_unread(key, dct)}


def _to_dict(obj: Any, label: str) -> dict[str, Any] | None:
    """JSON-normalized dict (None for None) of a dict (MSONable values converted),
    a structure-like object, a phonopy BandStructure/TotalDos/Phonopy (as
    pymatgen-layout phonon dicts) or any object with ``as_dict()``. Dicts (also
    those of a ``{label: dict}`` mapping) and converted objects drop
    ``_UNREAD_KEYS``. ``label`` names the data in errors (e.g. "band structure").

    Raises:
        TypeError: If obj has no .as_dict() method or holds non-JSON values.
        ValueError: For non-finite numbers.
    """
    if obj is None:
        return None
    if isinstance(obj, dict):  # a single dict or {label: obj} (values dicts too)
        dct = {
            key: val if isinstance(val, dict) else (_object_dict(val) or val)
            for key, val in obj.items()
        }
        # all-dict values make a {label: dataset} mapping, as labeled_keys reads it:
        # its keys are legend labels (a curve may be named "pdos"), so only each
        # dataset drops its unread fields
        if dct and all(isinstance(val, dict) for val in dct.values()):
            dct = {key: _without_unread(val) for key, val in dct.items()}
        else:
            dct = _without_unread(dct)
    elif (dct := _object_dict(obj)) is None:
        raise TypeError(
            f"Unsupported type for {label}: {type(obj)}. "
            "Expected dict or object with .as_dict()."
        )
    return normalize_plot_json(dct, label)  # e.g. numpy arrays in dict inputs


# exact types normalize_plot_json returns unchanged (bool, str and int subclasses
# such as enums take the slow path, which converts IntEnum to int)
_JSON_SCALARS = frozenset({type(None), bool, str, int})


def normalize_plot_json(  # ruff: ignore[too-many-return-statements]
    value: Any, label: str, *, gaps: bool = False
) -> Any:
    """Recursively normalize a widget prop value to JSON-safe dict/list/str/bool/
    int/float/None, naming it ``label`` in errors. Dates become epoch milliseconds
    (see ``as_array``). With ``gaps``, NaN, ±inf and pandas NA become None, which
    matterviz draws as missing tiles, cells, segments or points.

    Raises:
        TypeError: If value cannot be serialized to JSON-safe primitives.
        ValueError: If value contains non-finite numbers or dict keys that collide
            as strings (e.g. 1 and "1").
    """
    value_type = type(value)
    # exact-type fast paths: plain lists/dicts of plain scalars (JSON trajectories,
    # structure dicts) skip a recursive call per element
    if value_type is list or value_type is tuple:
        return [
            entry
            if type(entry) in _JSON_SCALARS
            or (type(entry) is float and math.isfinite(entry))
            else normalize_plot_json(entry, label, gaps=gaps)
            for entry in value
        ]
    if value_type is dict:
        normalized = {
            str(key): entry
            if type(entry) in _JSON_SCALARS
            or (type(entry) is float and math.isfinite(entry))
            else normalize_plot_json(entry, f"{label}.{key}", gaps=gaps)
            for key, entry in value.items()
        }
        if len(normalized) < len(value):  # e.g. 1 and "1" would merge silently
            str_keys = [str(key) for key in value]
            clashes = [key for key in value if str_keys.count(str(key)) > 1]
            raise ValueError(f"{label} has keys that collide as strings: {clashes}")
        return normalized

    if value is None or isinstance(value, (bool, str)):
        return value

    if isinstance(value, int):
        return int(value)

    if isinstance(value, float):
        if not math.isfinite(value):
            if gaps:
                return None
            raise ValueError(f"{label} contains non-finite float value: {value!r}.")
        return float(value)

    dtype_kind = getattr(getattr(value, "dtype", None), "kind", None)
    if isinstance(value, date) or dtype_kind in ("m", "M"):
        value = as_array(value)

    # Convert numpy/pandas arrays (.tolist()) and numpy scalars (.item()) to native
    # Python. tolist first: a 1-element array also has .item(), which would collapse
    # [0.5] to 0.5; numpy scalars' .tolist() returns the Python scalar anyway.
    for method_name in ("tolist", "item"):
        method = getattr(value, method_name, None)
        if not callable(method):
            continue
        try:
            converted = method()
        except (TypeError, ValueError):
            continue
        return normalize_plot_json(converted, label, gaps=gaps)

    if isinstance(value, dict):  # subclasses, e.g. OrderedDict
        return normalize_plot_json(dict(value), label, gaps=gaps)

    if isinstance(value, (list, tuple, range, Iterator)):  # incl. namedtuples
        return normalize_plot_json(list(value), label, gaps=gaps)

    if hasattr(value, "as_dict") and callable(value.as_dict):
        return normalize_plot_json(value.as_dict(), label, gaps=gaps)

    import pandas as pd

    if gaps and value is pd.NA:
        return None

    raise TypeError(
        f"Unsupported value in {label}: {type(value)}. "
        "Expected JSON-serializable primitives, lists, dicts, numpy arrays, or "
        "MSONable objects."
    )


def check_metadata_frame(frame: pd.DataFrame, n_points: int, label: str) -> None:
    """Validate a per-point metadata DataFrame: one row per point and at least one,
    uniquely named column (a duplicate name would select a 2D block). Names must
    stay unique as the strings they sync as (columns 1 and "1" would merge).

    Raises:
        ValueError: For a wrong row count, no columns or duplicate column names.
    """
    if len(frame) != n_points:
        raise ValueError(
            f"{label}.metadata DataFrame needs one row per point ({n_points}), got "
            f"{len(frame)}"
        )
    if frame.columns.empty or frame.columns.map(str).has_duplicates:
        raise ValueError(
            f"{label}.metadata DataFrame needs uniquely named columns, got "
            f"{frame.columns.tolist()}"
        )


def metadata_records(
    frame: pd.DataFrame, n_points: int, label: str
) -> list[dict[str, Any]]:
    """Per-point metadata dicts from a DataFrame with one row per point. Missing and
    non-finite numbers become None, as JSON metadata carries them.

    Raises:
        ValueError: If check_metadata_frame rejects the frame.
    """
    import numpy as np
    from pandas.api.types import is_object_dtype

    check_metadata_frame(frame, n_points, label)
    missing = frame.isna()
    numeric = frame.select_dtypes("number").columns
    missing[numeric] |= ~np.isfinite(frame[numeric].to_numpy(dtype=float))
    # mixed columns, e.g. [inf, "unavailable"] (dtype check, as select_dtypes(object)
    # also selects pandas 3 str columns, with a deprecation warning)
    for col in [col for col, dtype in frame.dtypes.items() if is_object_dtype(dtype)]:
        missing[col] |= frame[col].map(
            lambda val: isinstance(val, float | np.floating) and not np.isfinite(val)
        )
    return frame.astype(object).mask(missing, None).to_dict("records")


def normalize_plot_series(
    series_data: Any,
    *,
    component_name: str,
    keys: tuple[str, ...] = ("x", "y"),
    binary: bool = False,
) -> list[dict[str, Any]] | None:
    """Normalize and validate plot series payloads (``None`` passes through).

    Entries are dicts with finite, equal-length lists under ``keys``: ``x``/``y``
    by default (``x`` all strings for categorical axes or all numeric), ``x``/``y``/
    ``z`` for 3D scatter, or the raw samples of histograms (``values``) and box plots
    (``y``). Per-point ``metadata`` may be a pandas DataFrame with one row per point
    (columnar, so binary series send numeric columns as arrays). Raises TypeError for
    wrong container/entry/sample types and ValueError for missing keys, length
    mismatches and non-finite numbers.
    """
    if series_data is None:
        return None
    if not isinstance(series_data, (list, tuple)):
        raise TypeError(
            f"{component_name} 'series' must be a list/tuple of dicts, got "
            f"{type(series_data)}."
        )
    import pandas as pd

    # lazy: _binary imports this module
    from matterviz.widgets._binary import is_binary_envelope, numeric_series_wire

    normalized_series: list[dict[str, Any]] = []
    for series_index, given in enumerate(series_data):
        # with binary=True, already encoded series pass through and numeric ones take
        # one check at any size (large ones leave it as binary envelopes)
        if binary and is_binary_envelope(given, "plot-series"):
            normalized_series.append(given)
            continue
        name = f"{component_name}.series[{series_index}]"
        series_entry = given
        if isinstance(given, dict):  # None for points without an error bar
            series_entry = given | {
                key: normalize_plot_json(given[key], f"{name}.{key}", gaps=True)
                for key in ("x_error", "y_error")
                if key in given
            }
        if (
            binary
            and isinstance(series_entry, dict)
            and (envelope := numeric_series_wire(series_entry, name, keys)) is not None
        ):
            normalized_series.append(envelope)
            continue
        if not isinstance(series_entry, dict):
            raise TypeError(
                f"{component_name} series entries must be dicts. "
                f"Got type {type(series_entry)} at index {series_index}."
            )
        raw_entry = series_entry
        if isinstance(meta := series_entry.get("metadata"), pd.DataFrame):
            n_points = len(series_entry.get(keys[0], ()))
            records = metadata_records(meta, n_points, name)
            raw_entry = {**series_entry, "metadata": records}
        entry = normalize_plot_json(raw_entry, f"{component_name}.series")
        if not all(key in entry for key in keys):
            quoted = " and ".join(f"'{key}'" for key in keys)
            what = f"key{'s' * (len(keys) > 1)} {quoted}"
            raise ValueError(
                f"{component_name} series entry must include {what}. "
                f"Got keys at index {series_index}: {sorted(entry)}."
            )
        for key in keys:
            if not isinstance(entry[key], list):
                raise TypeError(
                    f"{component_name} series {key} must be list-like after "
                    f"normalization. Got {type(entry[key])} at index {series_index}."
                )
        if len({len(entry[key]) for key in keys}) > 1:
            lengths = {key: len(entry[key]) for key in keys}
            raise ValueError(
                f"{component_name} series {'/'.join(keys)} lengths must match at "
                f"index {series_index}, got {lengths}."
            )
        for key in keys:
            values = entry[key]
            # x can be strings (categorical) or numeric; samples/y are always numeric
            if key == "x" and values and all(isinstance(val, str) for val in values):
                continue
            if key == "x" and any(isinstance(val, str) for val in values):
                raise TypeError(
                    f"{component_name} series x values must be all strings "
                    f"(categorical) or all numeric, got mixed types at index "
                    f"{series_index}."
                )
            for value_idx, value in enumerate(values):
                if isinstance(value, bool) or not isinstance(value, int | float):
                    raise TypeError(
                        f"Plot series values must be numeric. Got {key}[{value_idx}]="
                        f"{value!r} in series index {series_index}."
                    )
            entry[key] = [float(value) for value in values]
        normalized_series.append(entry)
    return normalized_series


def structure_to_dict(
    structure: Any, *, periodic: bool = False
) -> dict[str, Any] | None:
    """JSON-normalized structure dict widgets sync to JS (None for None) of a
    structure-like object (see ``matterviz.interop.structure_dict``; schema errors
    of dicts are reported by the renderer). Numpy values in properties (e.g. ASE
    ``Atoms.info``) become lists and floats. ``periodic`` requires a lattice, for
    widgets drawing the Brillouin zone.

    Raises:
        TypeError: For dicts without a ``sites`` list, any other non-structure
            (including sequences of structures), or a lattice-less one when
            ``periodic``.
        ValueError: For non-finite numbers.
    """
    if structure is None:
        return None
    struct = structure_dict(structure)
    if periodic and "lattice" not in struct:
        raise TypeError(
            f"a periodic structure (with a lattice) is needed, got {sorted(struct)=}"
        )
    return normalize_plot_json(struct, "structure")


def labeled_structures(structures: Any) -> dict[str, Any] | None:
    """The bare structure dict or ``{label: dict}`` form MatterViz's structure
    plots take (``normalize_structures`` with sequences labeled ``Structure 1``, ...,
    as MatterViz prefixes formulas itself). Empty inputs stay empty, a blank plot.
    Keys that stringify alike (e.g. 1 and "1") raise.
    """
    if structures is None or is_structure_like(structures):
        return structure_to_dict(structures)
    if hasattr(structures, "__len__") and len(structures) == 0:
        return {}
    labeled = normalize_structures(structures, seq_label="Structure {idx}")
    return {key: structure_to_dict(val) for key, val in str_labels(labeled).items()}


def by_label(labeled: dict[str, Any] | None) -> dict[str, Any]:
    """``{label: structure dict}`` of ``labeled_structures`` output, a lone
    structure labeled "structure".
    """
    if labeled is not None and isinstance(labeled.get("sites"), list):
        return {"structure": labeled}
    return {} if labeled is None else labeled


def periodic_structures(
    structures: Any, need: str = "This plot needs"
) -> dict[str, Any] | None:
    """``labeled_structures``, raising TypeError for structures not periodic along
    a, b and c (see ``check_periodic``, ``need`` naming what requires it).
    """
    labeled = labeled_structures(structures)
    check_periodic(by_label(labeled), need)
    return labeled


def crystal_structures(structures: Any) -> dict[str, Any] | None:
    """``periodic_structures`` with sites, for plots of a structure's density."""
    labeled = periodic_structures(structures)
    if bad := [key for key, val in by_label(labeled).items() if not val["sites"]]:
        raise ValueError(f"structures {bad} contain no sites")
    return labeled


def _hull_entry(entry: Any) -> dict[str, Any]:
    """``{composition, energy, entry_id?}`` of a pymatgen-style entry (anything with
    ``composition`` and total ``energy``), dicts with formula strings parsed.
    """
    if isinstance(entry, dict):
        if isinstance(formula := entry.get("composition"), str):
            return {**entry, "composition": composition_dict(formula)}
        return entry
    pd_module = "pymatgen.analysis.phase_diagram"
    if has_class(
        entry, f"{pd_module}.GrandPotPDEntry", f"{pd_module}.TransformedPDEntry"
    ):
        # their composition and energy describe an open-element or compound-axes
        # hull, which matterviz's convex hull doesn't model
        raise TypeError(
            f"{type(entry).__name__} has a transformed composition or energy; pass "
            "the original entries (entry.original_entry) instead"
        )

    composition = getattr(entry, "composition", None)
    energy = getattr(entry, "energy", None)
    if composition is None or energy is None:
        raise TypeError(
            "Convex hull entries need a composition and a total energy, got "
            f"{type(entry).__name__}"
        )
    row = {"composition": composition_dict(composition), "energy": float(energy)}
    if (entry_id := getattr(entry, "entry_id", None)) is not None:
        row["entry_id"] = str(entry_id)
    return row


def normalize_convex_hull_entries(obj: Any) -> list[dict[str, Any]] | None:
    """Convex hull entries ``{composition, energy, entry_id?}`` of entry dicts, a
    pymatgen PhaseDiagram (its ``all_entries``) or an iterable of entries (pymatgen
    ComputedEntry, PDEntry or anything with ``composition`` and total ``energy``).
    MatterViz computes the hull, energies above it and stability in the browser.

    Raises:
        TypeError: For other objects or entries without composition and energy.
    """
    if obj is None:
        return None
    if hasattr(obj, "all_entries"):  # phase diagrams
        obj = obj.all_entries
    if isinstance(obj, (str, dict)) or not hasattr(obj, "__iter__"):
        raise TypeError(
            f"Unsupported type for convex hull entries: {type(obj)}. Expected a list "
            "of entry dicts or entry objects, or a PhaseDiagram."
        )
    return normalize_plot_json([_hull_entry(entry) for entry in obj], "entries")


def normalize_xrd_pattern(obj: Any) -> dict[str, Any] | None:
    """JSON-safe XRD pattern dict (x, y and optional hkls, d_hkls, kind) of a
    pymatgen DiffractionPattern or a dict (numpy or pandas values allowed), None for
    None.

    Patterns without ``hkls`` (measured scans) get ``kind="profile"``: matterviz draws
    those as a line and never broadens them, while ``sticks`` (its default) are
    discrete reflections drawn as bars. Computed patterns (pymatgen) carry ``hkls``
    and stay untagged; an explicit ``kind`` wins.

    Raises:
        TypeError: For other types.
        ValueError: For missing or mismatched x/y, non-finite values or an unknown
            kind.
    """
    if obj is None:
        return None
    if isinstance(obj, dict):
        # normalized first, so x/y iterators (consumed once) have a length
        pattern = normalize_plot_json(obj, "XRD pattern")
        if missing := [key for key in ("x", "y") if key not in pattern]:
            raise ValueError(
                f"XRD pattern dicts need 'x' (2θ) and 'y' (intensity) keys, missing "
                f"{missing} in keys {sorted(pattern)}"
            )
        if len(pattern["x"]) != len(pattern["y"]):
            raise ValueError(
                "XRD pattern dict has mismatched lengths: "
                f"len(x)={len(pattern['x'])}, len(y)={len(pattern['y'])}."
            )
    else:
        if not has_class(obj, "pymatgen.analysis.diffraction.core.DiffractionPattern"):
            raise TypeError(
                f"Unsupported type for XRD pattern: {type(obj)}. "
                "Expected dict or pymatgen DiffractionPattern."
            )
        # measured patterns have hkls and d_hkls None or empty
        peak_info = {
            key: val
            for key in ("hkls", "d_hkls")
            if (val := getattr(obj, key)) is not None and len(val)
        }
        pattern = normalize_plot_json(
            {"x": obj.x, "y": obj.y, **peak_info}, "XRD pattern"
        )
    if "kind" not in pattern:
        return pattern if pattern.get("hkls") else {**pattern, "kind": "profile"}
    if pattern["kind"] not in (kinds := ["sticks", "profile"]):
        raise ValueError(
            f"XRD pattern kind={pattern['kind']!r} must be one of {kinds}."
        )
    return pattern
