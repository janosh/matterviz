"""Encode matterviz-binary-v1 envelopes with little-endian anywidget comm buffers."""

from __future__ import annotations

import base64
from collections.abc import Mapping
from typing import Any

import numpy as np

from matterviz.formula import ELEMENTS
from matterviz.widgets._normalize import normalize_plot_json


BINARY_FORMAT = "matterviz-binary-v1"
_ATOMIC_NUMBERS = {symbol: number for number, symbol in enumerate(ELEMENTS, start=1)}


def is_binary_envelope(value: Any, kind: str) -> bool:
    """Recognize tagged envelopes and reject a mismatched kind.

    Raises:
        TypeError: If the envelope belongs to a different widget.
    """
    if not isinstance(value, Mapping) or value.get("format") != BINARY_FORMAT:
        return False
    if (got := value.get("kind")) != kind:
        raise TypeError(f"Binary envelope kind must be {kind!r}, got {got!r}")
    return True


def binary_array(
    values: Any,
    dtype: str,
    *,
    name: str = "array",
    shape: tuple[int | None, ...] | None = None,
    finite: bool = True,
) -> dict[str, Any]:
    """Borrow or cast a numeric array into a contiguous little-endian wire buffer.

    Raises:
        ValueError: For invalid shape, dtype, or a non-finite wire value.
    """
    arr = np.asarray(values)
    if arr.dtype.kind not in "iuf":
        raise ValueError(f"{name} must be a numeric array, got {arr.dtype}")
    # strict=False is safe: a length mismatch already fails the ndim check
    if shape is not None and (
        arr.ndim != len(shape)
        or any(
            want not in (None, got) for want, got in zip(shape, arr.shape, strict=False)
        )
    ):
        expected = ", ".join("*" if size is None else str(size) for size in shape)
        raise ValueError(
            f"{name} must be a numeric array of shape [{expected}], got {arr.shape}"
        )
    with np.errstate(over="ignore"):
        wire = np.ascontiguousarray(arr, dtype=np.dtype(dtype).newbyteorder("<"))
    if finite and wire.dtype.kind == "f" and not (valid := np.isfinite(wire)).all():
        idx = valid.argmin()
        if np.isfinite(arr.flat[idx]):
            raise ValueError(f"{name} beyond {dtype} range at flat index {idx}")
        raise ValueError(f"{name} has non-finite value at flat index {idx}")
    return {
        "dtype": dtype,
        "shape": list(wire.shape),
        "data": memoryview(wire.ravel()).cast("B"),
    }


def json_default(obj: Any) -> Any:
    """``json.dumps`` default encoding binary buffers as base64 and numpy arrays and
    scalars as Python values (as Jupyter's comm serializer does), rejecting anything
    else instead of stringifying it.
    """
    if isinstance(obj, (bytes, bytearray, memoryview)):
        return base64.b64encode(obj).decode("ascii")
    if isinstance(obj, np.generic | np.ndarray):
        return obj.tolist()
    raise TypeError(f"{type(obj).__name__} is not JSON serializable: {obj!r}")


# Series with at least this many points sync as binary plot-series envelopes: as JSON
# a 1e6-point scatter is ~41 MB and ~0.3 s of Python-side list building; binary 16 MB
BINARY_SERIES_MIN_POINTS = 10_000
# numeric columns sent as arrays (x and y must be finite, color/size may hold NaN gaps)
_SERIES_COLUMNS = {
    "x": True,
    "y": True,
    "color_values": False,
    "size_values": False,
    "weights": False,
}


def plot_series_envelope(
    entry: Mapping[str, Any], name: str, keys: tuple[str, ...] = ("x", "y")
) -> dict[str, Any] | None:
    """Binary plot-series envelope for a large numeric series, else None (stays JSON).

    The required ``keys`` (``x``/``y``, ``x``/``y``/``z`` for 3D scatter, or the raw
    ``y`` samples of box plots, all finite), numeric 1D columns in ``_SERIES_COLUMNS``
    and the columns of a numeric per-point ``metadata`` DataFrame (as
    ``metadata.<column>``) become float64 arrays, every other field stays JSON. A
    series whose ``keys`` aren't all numeric, or with fewer than
    ``BINARY_SERIES_MIN_POINTS`` points, returns None.

    Raises:
        ValueError: If column lengths differ or required columns hold non-finite
            values.
    """
    import pandas as pd

    from matterviz.widgets._normalize import check_metadata_frame, metadata_records

    finite = _SERIES_COLUMNS | dict.fromkeys(keys, True)
    columns = {
        key: arr
        for key in finite
        if key in entry
        and (arr := np.asarray(entry[key])).dtype.kind in "iuf"
        and arr.ndim == 1
    }
    if not set(keys) <= columns.keys():
        return None
    if (n_points := len(columns[keys[0]])) < BINARY_SERIES_MIN_POINTS:
        return None
    # a numeric per-point metadata DataFrame travels as metadata.<column> arrays
    if isinstance(meta := entry.get("metadata"), pd.DataFrame):
        check_metadata_frame(meta, n_points, name)
        if all(dtype.kind in "iuf" for dtype in meta.dtypes):
            columns |= {f"metadata.{col}": meta[col].to_numpy() for col in meta}
            finite |= dict.fromkeys(columns.keys() - finite.keys(), False)
            entry = {key: val for key, val in entry.items() if key != "metadata"}
        else:
            records = metadata_records(meta, n_points, name)
            entry = {**entry, "metadata": records}
    lengths = {key: len(arr) for key, arr in columns.items()}
    if len(set(lengths.values())) > 1:
        raise ValueError(f"{name} columns must share one length, got {lengths}")
    arrays = {
        key: binary_array(arr, "float64", name=f"{name}.{key}", finite=finite[key])
        for key, arr in columns.items()
    }
    fields = normalize_plot_json(
        {key: val for key, val in entry.items() if key not in arrays}, name
    )
    return {"format": BINARY_FORMAT, "kind": "plot-series", "arrays": arrays, **fields}


def series_column(series_item: Mapping[str, Any], key: str) -> Any:
    """A plot series' ``key`` column: a read-only float array decoded from a binary
    plot-series envelope, else the JSON value (None if absent).
    """
    arrays = series_item.get("arrays") or {}
    if is_binary_envelope(series_item, "plot-series") and key in arrays:
        arr = arrays[key]
        dtype = np.dtype(arr["dtype"]).newbyteorder("<")
        return np.frombuffer(arr["data"], dtype=dtype)
    return series_item.get(key)


def volume_envelope(values: Any, **fields: Any) -> dict[str, Any]:
    """Volume envelope for a finite [nx, ny, nz] grid (C order, z fastest).

    The grid is sent as float32: half the wire size of float64, ~7 significant digits
    (far below isosurface rendering resolution), widened to float64 once in JS.

    Raises:
        ValueError: If the grid is not 3D or finite, or overflows float32.
    """
    name = f"volume {fields.get('id')!r} values"
    values = np.asarray(values)
    if values.dtype.kind == "b":  # boolean masks as 0/1
        values = values.astype(np.float32)
    grid = binary_array(values, "float32", name=name, shape=(None, None, None))
    return {
        "format": BINARY_FORMAT,
        "kind": "volume",
        "arrays": {"values": grid},
        **fields,
    }


def frame_input(item: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    """Structure dict and properties of a trajectory frame (a structure-like object
    or a ``{"structure", **props}`` mapping): the structure's ``properties``
    (pymatgen properties, ASE ``info``) and ASE calculator results (energy, forces,
    stress, ...), overridden by the mapping's explicit properties.
    """
    from matterviz.interop import structure_dict

    props: dict[str, Any] = {}
    if isinstance(item, Mapping) and "structure" in item:
        props = {key: val for key, val in item.items() if key != "structure"}
        item = item["structure"]
    struct = structure_dict(item)
    results = getattr(getattr(item, "calc", None), "results", None) or {}
    return struct, {**(struct.get("properties") or {}), **results, **props}


def force_stats(forces: np.ndarray) -> dict[str, Any]:
    """Max and RMS per-atom force magnitude for one frame or a stack of frames."""
    norms = np.linalg.norm(forces.astype(float, copy=False), axis=-1)
    return {
        "force_max": norms.max(axis=-1),
        "force_norm": np.sqrt(np.mean(norms**2, axis=-1)),
    }


def _exact(values: np.ndarray) -> bool:
    """Whether values are real numbers float64 holds exactly (no bools, strings,
    objects or integers beyond 2^53).
    """
    if values.dtype.kind == "f":
        return values.dtype.itemsize <= 8
    if values.dtype.kind not in "iu":
        return False
    return not values.size or int(np.abs(values).max()) <= 2**53


def _atomic_number(site: Mapping[str, Any]) -> int | None:
    """Atomic number of an ordered site with an undecorated species (no oxidation
    state or spin) and the default label, else None.
    """
    # bare-string species (e.g. "Si") are plain elements
    species = [
        {"element": spec} if isinstance(spec, str) else spec
        for spec in site.get("species") or [{}]
    ]
    element = species[0].get("element")
    plain = (
        len(species) == 1
        and species[0].keys() <= {"element", "occu"}
        and species[0].get("occu", 1) == 1
        and site.get("label", element) == element
    )
    return _ATOMIC_NUMBERS.get(element) if plain and isinstance(element, str) else None


def site_vectors(columns: Mapping[str, Any], n_sites: int) -> dict[str, Any] | None:
    """Per-site 3-vector properties (``{name: per-site values}``) as [n_sites, 3]
    arrays (``force``/``forces`` as ``force``), None for other site properties.
    """
    vectors: dict[str, np.ndarray] = {}
    for key, values in columns.items():
        name = "force" if key in ("force", "forces") else key
        try:
            column = None if name in vectors else np.asarray(values)
        except ValueError:  # ragged or missing on some sites
            column = None
        if column is None or column.shape != (n_sites, 3):
            return None
        vectors[name] = column
    return vectors


def _site_arrays(struct: Mapping[str, Any]) -> dict[str, Any] | None:
    """Atomic numbers, Cartesian positions, lattice matrix, pbc and per-site
    3-vector properties of a structure dict, or None for what only JSON holds:
    disordered sites, decorated species (oxidation states, spins), custom site
    labels, non-vector site properties, no sites, a net charge, a non-default spin
    multiplicity or a lattice without a matrix (reported in JS).
    """
    lattice = struct.get("lattice")
    if lattice is not None and "matrix" not in lattice:
        return None
    matrix = None if lattice is None else np.asarray(lattice["matrix"], dtype=float)
    sites = [
        site | {"properties": site.get("properties") or {}} for site in struct["sites"]
    ]
    numbers: list[int] = []
    positions: list[Any] = []
    for site in sites:
        number = _atomic_number(site)
        if "xyz" in site:
            positions.append(site["xyz"])
        elif matrix is not None and "abc" in site:
            positions.append(np.dot(site["abc"], matrix))
        else:
            number = None
        if number is None:
            return None
        numbers.append(number)
    spin = struct.get("spin_multiplicity")
    columns = {
        key: [site["properties"].get(key) for site in sites]
        for key in dict.fromkeys(key for site in sites for key in site["properties"])
    }
    vectors = None if struct.get("charge") else site_vectors(columns, len(sites))
    if vectors is None or not numbers or spin not in (None, 1 + sum(numbers) % 2):
        return None
    pbc = (False,) * 3 if lattice is None else lattice.get("pbc", (True,) * 3)
    return {
        "numbers": numbers,
        "positions": np.asarray(positions, dtype=float).reshape(-1, 3),
        "matrix": matrix,
        "pbc": tuple(bool(flag) for flag in pbc),
        "vectors": vectors,
    }


def _frame_channels(
    vectors: dict[str, Any], props: Mapping[str, Any]
) -> tuple[dict[str, Any], dict[str, Any], Any] | None:
    """Per-atom vectors (site 3-vectors and ``force``/``forces`` properties as
    ``force``), numeric scalars (``step`` as matterviz's ``steps`` x axis) and the
    stress of one frame, or None for properties binary channels can't hold (strings,
    tensors, None, a ``steps`` key). ``time_step`` (the widget's time axis unit) is
    no per-frame series.
    """
    vectors, scalars, stress = dict(vectors), {}, None
    for key, val in props.items():
        if key == "time_step":
            continue
        if key in ("force", "forces"):
            if "force" in vectors:
                return None
            vectors["force"] = np.asarray(val)
        elif key == "stress":
            stress = np.asarray(val)
        elif (
            key != "steps" and np.ndim(val) == 0 and np.asarray(val).dtype.kind in "iuf"
        ):
            scalars["steps" if key == "step" else key] = val
        else:
            return None
    return vectors, scalars, stress


def _stacked_channels(  # noqa: PLR0911
    channels: list[tuple[dict[str, Any], dict[str, Any], Any]], n_sites: int
) -> dict[str, Any] | None:
    """Binary arrays of per-frame channels from ``_frame_channels``: per-atom
    vectors as float32, scalars as float64 (NaN where a frame lacks one) plus
    ``force_max``/``force_norm`` of the forces, stress as float64 ``frame_stress``.
    None if frames differ in vectors or stress, a scalar isn't exact in float64,
    steps aren't finite or channel names clash with reserved arrays.
    """
    vector_keys = set(channels[0][0])
    has_stress = channels[0][2] is not None
    if any(
        set(vectors) != vector_keys or (stress is not None) != has_stress
        for vectors, _, stress in channels
    ):
        return None
    scalar_keys = list(
        dict.fromkeys(key for _, scalars, _ in channels for key in scalars)
    )
    # channels can't share a name with each other or with the envelope's own arrays
    reserved = {"positions", "numbers", "lattice", "frame_stress"}
    stats = {"force_max", "force_norm"}
    if vector_keys & {*scalar_keys, *reserved, *stats} or reserved & {*scalar_keys}:
        return None

    vectors: dict[str, np.ndarray] = {}
    for key in vector_keys:
        if any(np.shape(frame[0][key]) != (n_sites, 3) for frame in channels):
            return None
        vectors[key] = np.stack([frame[0][key] for frame in channels])
    scalars: dict[str, np.ndarray] = {}
    for key in scalar_keys:
        values = [frame[1].get(key) for frame in channels]
        if not _exact(np.asarray([val for val in values if val is not None])):
            return None
        scalars[key] = np.array(
            [np.nan if val is None else val for val in values], float
        )
    stress = None
    if has_stress:
        stresses = [np.asarray(frame[2]).reshape(-1) for frame in channels]
        # MatterViz reads Voigt 6 or row-major 3x3 stress, so others go to JSON
        if len({arr.shape for arr in stresses}) > 1 or stresses[0].size not in (6, 9):
            return None
        stress = np.stack(stresses)
    if not all(map(_exact, vectors.values())) or not (stress is None or _exact(stress)):
        return None
    if "steps" in scalars and not np.isfinite(scalars["steps"]).all():
        return None

    if (force := vectors.get("force")) is not None:
        for name, computed in force_stats(force).items():
            given = scalars.get(name)
            scalars[name] = (
                computed
                if given is None
                else np.where(np.isnan(given), computed, given)
            )
    arrays = {
        name: binary_array(values, "float32", name=name)
        for name, values in vectors.items()
    }
    for name, values in scalars.items():
        arrays[name] = binary_array(values, "float64", name=name, finite=False)
    if stress is not None:
        arrays["frame_stress"] = binary_array(stress, "float64", name="stress")
    return arrays


def _all_or_none[T](items: list[T | None]) -> list[T] | None:
    """``items`` if there are any and none is None, else None."""
    present = [item for item in items if item is not None]
    return present if items and len(present) == len(items) else None


def trajectory_to_envelope(
    frames: list[tuple[dict[str, Any], dict[str, Any]]],
    metadata: Mapping[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Binary envelope of trajectory frames (structure dict and properties pairs from
    ``frame_input``), or None for data only JSON holds: no frames, sites
    ``_site_arrays`` rejects or species, order or periodicity changing across frames
    (and what ``stacked_envelope`` rejects).
    """
    site_arrays = _all_or_none([_site_arrays(struct) for struct, _ in frames])
    if site_arrays is None:
        return None
    first = site_arrays[0]
    numbers, pbc = first["numbers"], first["pbc"]
    if any(
        arrays["numbers"] != numbers or arrays["pbc"] != pbc for arrays in site_arrays
    ):
        return None
    # boxed molecules (pbc all False) keep their cell, as their structure dicts do
    matrices = _all_or_none([arrays["matrix"] for arrays in site_arrays])
    cells = None if matrices is None else np.array(matrices, dtype=float)
    return stacked_envelope(
        numbers,
        pbc,
        np.stack([arrays["positions"] for arrays in site_arrays]),
        cells,
        [
            (arrays["vectors"], props)
            for arrays, (_, props) in zip(site_arrays, frames, strict=True)
        ],
        metadata,
    )


def stacked_envelope(
    numbers: list[int],
    pbc: tuple[bool, ...],
    positions: np.ndarray,
    cells: np.ndarray | None,
    frame_data: list[tuple[dict[str, Any], Mapping[str, Any]]],
    metadata: Mapping[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Binary envelope of stacked frames: atomic numbers, Cartesian positions
    [n_frames, n_sites, 3], one [3, 3] or per-frame [n_frames, 3, 3] cell (None for
    molecules) and each frame's per-site 3-vectors and properties. None for no
    frames or atoms, degenerate cells (volume < 1e-6 Å³) or properties without a
    binary channel (``_frame_channels``, ``_stacked_channels``).
    """
    n_frames = len(positions)
    if not n_frames or not numbers:
        return None
    if cells is not None and (np.abs(np.linalg.det(cells)) < 1e-6).any():
        return None
    channels = _all_or_none(
        [_frame_channels(vectors, props) for vectors, props in frame_data]
    )
    if (
        channels is None
        or (arrays_out := _stacked_channels(channels, len(numbers))) is None
    ):
        return None

    with np.errstate(over="ignore"):  # The wire check below rejects overflow.
        positions = positions.astype("<f4")
    arrays = {
        "positions": binary_array(
            positions, "float32", name="positions", shape=(n_frames, len(numbers), 3)
        ),
        "numbers": binary_array(numbers, "uint8", name="numbers"),
    }
    fields: dict[str, Any] = {}
    if cells is not None:
        fields["pbc"] = list(pbc)
        if cells.ndim == 3 and (cells == cells[0]).all():
            cells = cells[0]
        shape = (3, 3) if cells.ndim == 2 else (n_frames, 3, 3)
        arrays["lattice"] = binary_array(cells, "float64", name="lattice", shape=shape)
    arrays.update(arrays_out)
    if metadata:
        fields["metadata"] = normalize_plot_json(dict(metadata), "trajectory metadata")
    return {"format": BINARY_FORMAT, "kind": "trajectory", "arrays": arrays, **fields}
