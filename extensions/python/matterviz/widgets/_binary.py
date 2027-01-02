"""Encode matterviz-binary-v1 envelopes with little-endian anywidget comm buffers."""

from __future__ import annotations

import base64
from collections.abc import Mapping
from itertools import starmap
from typing import Any

import numpy as np

from matterviz.formula import ELEMENTS
from matterviz.interop import has_class, structure_dict
from matterviz.utils import as_array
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


def checked_array(
    values: Any,
    dtype: str,
    *,
    name: str = "array",
    shape: tuple[int | None, ...] | None = None,
    finite: bool = True,
) -> np.ndarray:
    """Copy a numeric array into a contiguous little-endian wire array. Always a copy:
    an update in place of borrowed input would change the widget, yet assigning it
    again compares equal and syncs nothing.

    Raises:
        ValueError: For invalid shape, dtype, or a non-finite wire value.
    """
    arr = as_array(values)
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
        wire = np.array(arr, dtype=np.dtype(dtype).newbyteorder("<"), order="C")
    if finite and wire.dtype.kind == "f" and not (valid := np.isfinite(wire)).all():
        idx = valid.argmin()
        if np.isfinite(arr.flat[idx]):
            raise ValueError(f"{name} beyond {dtype} range at flat index {idx}")
        raise ValueError(f"{name} has non-finite value at flat index {idx}")
    return wire


def binary_array(
    values: Any,
    dtype: str,
    *,
    name: str = "array",
    shape: tuple[int | None, ...] | None = None,
    finite: bool = True,
) -> dict[str, Any]:
    """Wire buffer of a numeric array ``checked_array`` accepts."""
    return _wire_buffer(
        checked_array(values, dtype, name=name, shape=shape, finite=finite), dtype
    )


def _wire_buffer(wire: np.ndarray, dtype: str) -> dict[str, Any]:
    """Dtype, shape and bytes of a contiguous little-endian wire array."""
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
# per-point columns and whether they must be finite: a widget's required keys always
# are, color/size/weights may hold NaN/inf gaps, which the frontend skips
_SERIES_COLUMNS = {
    "x": True,
    "y": True,
    "color_values": False,
    "size_values": False,
    "weights": False,
}


def _is_numeric(values: Any, arr: np.ndarray) -> bool:
    """Whether ``values`` (``arr`` as an array) hold only int/float numbers. A list
    mixing in booleans doesn't: ``np.asarray`` would count them as 0 and 1.
    """
    if arr.dtype.kind not in "iuf":
        return False
    return hasattr(values, "dtype") or {bool, np.bool_}.isdisjoint(map(type, values))


def _json_column(wire: np.ndarray) -> list[float | None]:
    """JSON list of a float64 column, its non-finite values (gaps) as None."""
    if (valid := np.isfinite(wire)).all():
        return wire.tolist()
    values = wire.astype(object)  # Python floats
    values[~valid] = None
    return values.tolist()


def numeric_series_wire(
    entry: Mapping[str, Any], name: str, keys: tuple[str, ...] = ("x", "y")
) -> dict[str, Any] | None:
    """Wire form of a series whose required ``keys`` are numeric, else None.

    The required ``keys`` (``x``/``y``, ``x``/``y``/``z`` for 3D scatter, or the raw
    samples of histograms and box plots) and the other 1D columns in
    ``_SERIES_COLUMNS`` are checked the same way whatever the series' size: all of
    one length, the numeric ones cast to float64, required keys finite.

    With at least ``BINARY_SERIES_MIN_POINTS`` points the result is a binary
    plot-series envelope holding the numeric columns and the columns of a numeric
    per-point ``metadata`` DataFrame (as ``metadata.<column>``) as float64 arrays,
    every other field as JSON. Smaller series are JSON entries, gaps as None. A
    series whose ``keys`` aren't all 1D and numeric returns None:
    ``normalize_plot_series`` validates it as JSON (categorical ``x``) or rejects
    it, again whatever its size.

    Raises:
        ValueError: If column lengths differ or required columns hold non-finite
            values.
    """
    import pandas as pd

    from matterviz.widgets._normalize import check_metadata_frame, metadata_records

    finite = _SERIES_COLUMNS | dict.fromkeys(keys, True)
    present = {
        key: arr
        for key in finite
        if key in entry and (arr := as_array(entry[key])).ndim == 1
    }
    numeric = {key for key, arr in present.items() if _is_numeric(entry[key], arr)}
    if not set(keys) <= numeric:
        return None
    lengths = {key: len(arr) for key, arr in present.items()}
    if len(set(lengths.values())) > 1:
        raise ValueError(f"{name} columns must share one length, got {lengths}")
    columns = {
        key: checked_array(
            present[key], "float64", name=f"{name}.{key}", finite=finite[key]
        )
        for key in present
        if key in numeric
    }
    n_points = lengths[keys[0]]
    binary = n_points >= BINARY_SERIES_MIN_POINTS
    if isinstance(meta := entry.get("metadata"), pd.DataFrame):
        # a numeric per-point metadata DataFrame travels as metadata.<column> arrays
        if binary and all(dtype.kind in "iuf" for dtype in meta.dtypes):
            check_metadata_frame(meta, n_points, name)
            columns |= {
                f"metadata.{col}": checked_array(
                    meta[col].to_numpy(),
                    "float64",
                    name=f"{name}.metadata.{col}",
                    finite=False,
                )
                for col in meta
            }
            entry = {key: val for key, val in entry.items() if key != "metadata"}
        else:
            records = metadata_records(meta, n_points, name)
            entry = {**entry, "metadata": records}
    if not binary:
        json_columns = {key: _json_column(wire) for key, wire in columns.items()}
        return normalize_plot_json({**entry, **json_columns}, name)
    arrays = {key: _wire_buffer(wire, "float64") for key, wire in columns.items()}
    fields = normalize_plot_json(
        {key: val for key, val in entry.items() if key not in arrays}, name
    )
    if "kind" in fields:  # of a violin, beside the envelope's
        fields["series_kind"] = fields.pop("kind")
    return {"format": BINARY_FORMAT, "kind": "plot-series", "arrays": arrays, **fields}


def volume_envelope(values: Any, **fields: Any) -> dict[str, Any]:
    """Volume envelope for a finite [nx, ny, nz] grid (C order, z fastest).

    The grid is sent as float32: half the wire size of float64, ~7 significant digits
    (far below isosurface rendering resolution), widened to float64 once in JS.

    Raises:
        ValueError: If the grid is not 3D or finite, or overflows float32.
    """
    name = f"volume {fields.get('id')!r} values"
    values = as_array(values)
    if values.dtype.kind == "b":  # boolean masks as 0/1
        values = values.astype(np.float32)
    grid = binary_array(values, "float32", name=name, shape=(None, None, None))
    return {
        "format": BINARY_FORMAT,
        "kind": "volume",
        "arrays": {"values": grid},
        **fields,
    }


_SNAPSHOT_KEYS = dict(
    snapshot="volumes surfaces slices",
    surface="volume_id isovalue interpolation window positions normals indices colors "
    "lobes",
    slice="volume_id plane resolution data",
    plane="point normal up",
)


def check_snapshot(snapshot: Mapping[str, Any]) -> None:
    """Reject keys, fields, levels and planes the viewer would refuse on page load.

    Raises:
        ValueError: Naming the offending entry.
    """

    def finite(values: Any, shape: tuple[int, ...]) -> bool:
        array = np.asarray(values)
        return (
            array.shape == shape
            and array.dtype.kind in "iuf"
            and bool(np.isfinite(array).all())
        )

    def valid_metadata(volume: Mapping[str, Any]) -> bool:
        dims, data_range = np.asarray(volume["dims"]), volume["data_range"]
        if dims.shape != (3,) or dims.dtype.kind not in "iu" or (dims < 1).any():
            return False
        stats = [data_range.get(key) for key in ("min", "max", "abs_max", "mean")]
        return (
            finite(volume["lattice"], (3, 3))
            and finite(volume["origin"], (3,))
            and isinstance(volume["periodic"], bool)
            and finite(stats, (4,))
            and stats[0] <= stats[1]
            and stats[2] >= 0
        )

    def valid_window(window: Mapping[str, Any] | None) -> bool:
        if window is None:
            return True
        ranges = np.asarray(window.get("range"))
        return (
            finite(ranges, (3, 2))
            and bool((ranges[:, 0] < ranges[:, 1]).all())
            and ("frame" not in window or finite(window["frame"], (3, 3)))
        )

    def only(entry: Mapping[str, Any], name: str) -> None:
        if unknown := entry.keys() - _SNAPSHOT_KEYS[name].split():
            raise ValueError(f"Unknown snapshot {name} keys {sorted(unknown)}")

    only(snapshot, "snapshot")
    if any(
        {"grid", "values", "arrays"} & volume.keys() for volume in snapshot["volumes"]
    ):
        raise ValueError("Snapshot volumes take metadata only, without grids")
    volumes = {volume["id"]: volume for volume in snapshot["volumes"]}
    if len(volumes) != len(snapshot["volumes"]) or not all(
        isinstance(identifier, str) and identifier.strip() for identifier in volumes
    ):
        raise ValueError("Snapshot volume ids must be unique, non-empty strings")
    metadata = {"dims", "lattice", "origin", "periodic", "data_range"}
    for identifier, volume in volumes.items():
        if missing := metadata - volume.keys():
            raise ValueError(f"Snapshot volume {identifier!r} lacks {sorted(missing)}")
        if not valid_metadata(volume):
            raise ValueError(f"Invalid snapshot metadata for {identifier!r}")
    surfaces, slices = snapshot.get("surfaces", []), snapshot.get("slices", [])
    used = {entry["volume_id"] for entry in (*surfaces, *slices)}
    used.update(*(surface.get("colors", {}) for surface in surfaces))
    if unknown := used - volumes.keys():
        raise ValueError(f"Unknown snapshot volumes {sorted(unknown)}")
    for surface in surfaces:
        only(surface, "surface")
        level = surface["isovalue"]
        if (
            surface["interpolation"] not in ("linear", "cubic")
            or isinstance(level, bool)
            or not finite(level, ())
            or not valid_window(surface["window"])
        ):
            volume_id = surface["volume_id"]
            raise ValueError(f"Invalid snapshot surface query for {volume_id!r}")
    for plane in slices:
        only(plane, "slice")
        resolution = plane["resolution"]
        # The viewer samples at most 2**20 pixels
        if (
            np.shape(resolution) != (2,)
            or any(isinstance(size, bool) for size in resolution)
            or np.asarray(resolution).dtype.kind not in "iu"
            or min(resolution) < 2
            or resolution[0] * resolution[1] > 2**20
        ):
            raise ValueError(
                "Slice resolution must be two integers of at least 2, with at most "
                "1024 x 1024 samples"
            )
        only(cut := plane["plane"], "plane")
        length = np.linalg.norm(cut["normal"]) if finite(cut["normal"], (3,)) else 0
        if length < 1e-9 or not all(finite(vector, (3,)) for vector in cut.values()):
            raise ValueError("Slice point, normal and up take 3 finite numbers each")
        # The viewer's plane tolerance, on the unit normal
        normal = np.asarray(cut["normal"]) / length
        volume = volumes[plane["volume_id"]]
        corners = np.indices((2, 2, 2)).reshape(3, -1).T @ np.asarray(volume["lattice"])
        depths = (corners + volume["origin"]) @ normal
        offset = np.dot(cut["point"], normal)
        if not depths.min() - 1e-9 <= offset <= depths.max() + 1e-9:
            raise ValueError(f"Slice plane misses the {plane['volume_id']!r} cell")


def snapshot_envelope(snapshot: Mapping[str, Any]) -> dict[str, Any]:
    """Pack replies that passed check_snapshot, each buffer referenced by its key."""
    if not snapshot.get("surfaces") and not snapshot.get("slices"):
        raise ValueError("A volume snapshot needs at least one surface or slice")
    arrays: dict[str, Any] = {}

    def buffer(name: str, values: Any, width: int = 1, rows: int | None = None) -> str:
        # Accept flat replies and row-major matrices, never reinterpret a transpose.
        data = np.asarray(values)
        if data.ndim != 1 and (data.ndim != 2 or data.shape[1] != width):
            raise ValueError(f"{name} needs a flat array or {width} columns")
        if data.size % width or (rows is not None and data.size != rows * width):
            raise ValueError(f"Wrong number of {name} values")
        dtype = "uint32" if name in {"indices", "offsets"} else "float32"
        if (
            dtype == "uint32"
            and data.size
            and (data.dtype.kind not in "iu" or data.min() < 0 or data.max() >= 2**32)
        ):
            raise ValueError(f"{name} must be unsigned 32-bit integers")
        samples = name in {"colors", "slice"}  # NaN marks out-of-grid samples
        wire = checked_array(data, dtype, name=name, finite=not samples)
        if samples and np.isinf(wire).any():
            raise ValueError(f"Infinite {name} sample")
        ref = str(len(arrays))
        arrays[ref] = _wire_buffer(wire.ravel(), dtype)
        return ref

    surfaces = []
    for surface in snapshot.get("surfaces", []):
        entry = {
            key: surface[key]
            for key in ("volume_id", "isovalue", "interpolation", "window")
        }
        entry["positions"] = buffer("positions", surface["positions"], 3)
        count = arrays[entry["positions"]]["shape"][0] // 3
        entry["normals"] = buffer("normals", surface["normals"], 3, count)
        entry["indices"] = buffer("indices", surface["indices"], 3)
        indices = np.asarray(surface["indices"])
        if (indices.size == 0) != (count == 0):
            raise ValueError("A surface with vertices needs triangles, and vice versa")
        if indices.size and indices.max() >= count:
            raise ValueError(f"indices must stay below the {count} vertices")
        if lobes := surface.get("lobes"):
            entry["lobes"] = dict(
                offsets=buffer("offsets", lobes["offsets"]),
                spheres=buffer("spheres", lobes["spheres"], 4),
            )
        entry["colors"] = {
            field: buffer("colors", values, rows=count)
            for field, values in surface.get("colors", {}).items()
        }
        surfaces.append(entry)
    slices = []
    for plane in snapshot.get("slices", []):
        width, height = plane["resolution"]
        entry = {key: plane[key] for key in ("volume_id", "plane", "resolution")}
        entry["data"] = buffer("slice", plane["data"], width, height)
        slices.append(entry)
    fields = dict(volumes=snapshot["volumes"], surfaces=surfaces, slices=slices)
    return {
        "format": BINARY_FORMAT,
        "kind": "volume-snapshot",
        "arrays": arrays,
        **normalize_plot_json(fields, "snapshot"),
    }


def frame_input(
    item: Any, *, binary: bool
) -> tuple[dict[str, Any], dict[str, Any], bool]:
    """Structure dict (for ``binary`` without per-atom data that rules out the binary
    format) and properties of a trajectory frame (a structure-like object
    or a ``{"structure", **props}`` mapping): the structure's ``properties``
    (pymatgen properties, ASE ``info``) and ASE calculator results (energy, forces,
    stress, ...), overridden by the mapping's explicit properties. Last, whether the
    results were left out as the calculator holds those of other atoms.
    """
    props: dict[str, Any] = {}
    if isinstance(item, Mapping) and "structure" in item:
        props = {key: val for key, val in item.items() if key != "structure"}
        item = item["structure"]
    struct = structure_dict(item)
    if "momenta" in getattr(item, "arrays", {}):  # atoms at rest still have velocities
        for site in struct["sites"]:
            site["properties"].setdefault("velocity", [0, 0, 0])
    # per-atom numbers and strings of ASE
    arrays = getattr(item, "arrays", {}) if binary else {}
    for key in [key for key, val in arrays.items() if val.shape[1:] != (3,)]:
        for site in struct["sites"]:
            site["properties"].pop(key, None)
    results, stale = calculator_results(item)
    return struct, {**(struct.get("properties") or {}), **results, **props}, stale


def calculator_results(item: Any) -> tuple[Mapping[str, Any], bool]:
    """Results of a structure's ASE calculator ({} without one), and whether they were
    left out as the calculator holds those of other atoms.
    """
    calc = getattr(item, "calc", None)
    results = getattr(calc, "results", None) or {}
    # a calculator keeps only its last results: sharing one between frames or moving
    # atoms afterwards leaves results of other atoms. It can only tell for ASE atoms,
    # not for a pymatgen structure converted from them
    can_check = hasattr(calc, "check_state") and has_class(item, "ase.atoms.Atoms")
    stale = bool(results and can_check and calc.check_state(item))
    return {} if stale else results, stale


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


def site_arrays(struct: Mapping[str, Any]) -> dict[str, Any] | None:
    """Atomic numbers, Cartesian positions, masses (None if not given), lattice
    matrix, pbc and per-site 3-vector properties of a structure dict, or None for what
    only JSON holds: disordered sites, decorated species (oxidation states, spins),
    custom site labels, masses on some sites only, other non-vector site properties,
    no sites, a net charge, a non-default spin multiplicity or a lattice without a
    matrix (reported in JS).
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
    masses = columns.pop("mass", None)
    if masses is not None and not _is_numeric(masses, np.asarray(masses)):
        return None
    vectors = None if struct.get("charge") else site_vectors(columns, len(sites))
    if vectors is None or not numbers or spin not in (None, 1 + sum(numbers) % 2):
        return None
    pbc = (False,) * 3 if lattice is None else lattice.get("pbc", (True,) * 3)
    return {
        "numbers": numbers,
        "positions": np.asarray(positions, dtype=float).reshape(-1, 3),
        "masses": masses,
        "matrix": matrix,
        "pbc": tuple(bool(flag) for flag in pbc),
        "vectors": vectors,
    }


def ase_site_arrays(atoms: Any) -> dict[str, Any] | None:
    """``site_arrays`` of plain ASE Atoms, read from their arrays rather than through a
    structure dict (1000 atoms x 200 frames: 380 -> 13 ms). None for what needs the
    dict: other objects, more per-atom arrays (magnetic moments, charges, masses, ...),
    atoms without an element, invalid cells and non-finite velocities.
    """
    if not has_class(atoms, "ase.atoms.Atoms") or not (
        atoms.arrays.keys() <= {"numbers", "positions", "momenta", "tags"}
    ):
        return None
    numbers, cell, vectors = atoms.numbers, np.array(atoms.cell[:]), {}
    if (
        not np.isfinite(cell).all()
        or not ((numbers > 0) & (numbers <= len(ELEMENTS))).all()
    ):
        return None
    has_cell = abs(np.linalg.det(cell)) > 1e-12
    if atoms.pbc.any() and not has_cell:
        return None
    if "momenta" in atoms.arrays:
        from ase.units import fs

        vectors["velocity"] = atoms.get_velocities() * fs
        if not np.isfinite(vectors["velocity"]).all():
            return None
    return {
        "numbers": numbers.tolist(),
        "positions": atoms.positions,
        "masses": None,
        "matrix": cell if has_cell else None,
        "pbc": tuple(atoms.pbc.tolist()),
        "vectors": vectors,
    }


def _site_column(key: str, values: list[Any]) -> np.ndarray | None:
    """Wire array of one site property across sites (None where a site lacks it):
    numbers as float64, 3-vectors as float32, NaN in the gaps. None for other values.
    """
    present = [val for val in values if val is not None]
    try:
        numbers = np.asarray(present)
    except ValueError:  # ragged
        return None
    if (
        numbers.shape[1:] not in ((), (3,))
        or not _exact(numbers)
        or not _is_numeric(present, numbers)
    ):
        return None
    dtype = "<f8" if numbers.ndim == 1 else "<f4"
    column = np.full((len(values), *numbers.shape[1:]), np.nan, dtype)
    column[[val is not None for val in values]] = checked_array(
        numbers, dtype, name=f"site property {key!r}"
    )
    return column


def structures_to_envelope(structures: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Binary envelope of structure dicts (any sizes and species), about a tenth of
    their JSON size, or None for data only JSON holds: no sites, disordered sites,
    decorated species, custom site labels and lattices without a matrix.
    """
    sites = [site for struct in structures for site in struct["sites"]]
    numbers = [_atomic_number(site) for site in sites]
    lattices = [struct.get("lattice") for struct in structures]
    if (
        not sites
        or None in numbers
        or not all("xyz" in site for site in sites)
        or any(lattice is not None and "matrix" not in lattice for lattice in lattices)
    ):
        return None
    # molecules have an all-NaN cell
    no_cell = {"matrix": np.full((3, 3), np.nan), "pbc": (False,) * 3}
    cells = [no_cell if lattice is None else lattice for lattice in lattices]
    arrays = {
        "n_sites": binary_array(
            [len(struct["sites"]) for struct in structures], "int32"
        ),
        "numbers": binary_array(numbers, "uint8"),
        "positions": binary_array(
            [site["xyz"] for site in sites],
            "float32",
            name="positions",
            shape=(len(sites), 3),
        ),
        "lattice": binary_array(
            [cell["matrix"] for cell in cells],
            "float64",
            name="lattice",
            shape=(len(cells), 3, 3),
            finite=False,
        ),
        "pbc": binary_array(
            np.array([cell.get("pbc", (True,) * 3) for cell in cells], int), "uint8"
        ),
    }
    site_lists = {}
    properties = [site.get("properties") or {} for site in sites]
    for key in dict.fromkeys(key for props in properties for key in props):
        values = [props.get(key) for props in properties]
        column = _site_column(key, values)
        if column is None:
            site_lists[key] = values
        else:
            arrays[f"sites.{key}"] = _wire_buffer(column, column.dtype.name)
    fields = [
        {key: val for key, val in struct.items() if key not in ("sites", "lattice")}
        for struct in structures
    ]
    return {
        "format": BINARY_FORMAT,
        "kind": "structures",
        "arrays": arrays,
        "structures": normalize_plot_json(fields, "structures"),
        "site_lists": normalize_plot_json(site_lists, "site properties"),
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


def _stacked_channels(  # ruff: ignore[too-many-return-statements]
    channels: list[tuple[dict[str, Any], dict[str, Any], Any]], n_sites: int
) -> dict[str, Any] | None:
    """Binary arrays of per-frame channels from ``_frame_channels``: per-atom
    vectors as float32, scalars as float64 (NaN where a frame lacks one, so MatterViz
    fills in ``force_max``/``force_norm`` from the forces), stress as float64
    ``frame_stress``. None if frames differ in vectors or stress, a scalar isn't
    exact in float64, steps aren't finite or channel names clash with reserved
    arrays or the force stats.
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
    # channels can't share a name with each other or with the envelope's own arrays;
    # MatterViz reads `steps` as the scalar step axis, which only a frame's step fills
    reserved = {"positions", "numbers", "masses", "lattice", "frame_stress"}
    stats = {"force_max", "force_norm"}
    vector_taken = {*scalar_keys, *reserved, *stats, "steps"}
    if vector_keys & vector_taken or reserved & {*scalar_keys}:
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
    frames: list[tuple[dict[str, Any] | None, dict[str, Any]]],
    metadata: Mapping[str, Any] | None = None,
) -> dict[str, Any] | None:
    """Binary envelope of trajectory frames (``site_arrays`` and properties pairs), or
    None for data only JSON holds: no frames, sites ``site_arrays`` rejects, species,
    order, masses or periodicity changing across frames, a cell on only some frames (and
    what ``stacked_envelope`` rejects).
    """
    frame_arrays = _all_or_none([arrays for arrays, _ in frames])
    if frame_arrays is None:
        return None
    first = frame_arrays[0]
    numbers, pbc, masses = first["numbers"], first["pbc"], first["masses"]
    if any(
        arrays[key] != first[key]
        for arrays in frame_arrays
        for key in ("numbers", "pbc", "masses")
    ):
        return None
    # boxed molecules (pbc all False) keep their cell, as their structure dicts do;
    # boxed and unboxed frames mixed have no one cell array, so JSON keeps each one's
    matrices = [arrays["matrix"] for arrays in frame_arrays]
    present = [matrix for matrix in matrices if matrix is not None]
    if 0 < len(present) < len(matrices):
        return None
    cells = np.array(present, dtype=float) if present else None
    envelope = stacked_envelope(
        numbers,
        pbc,
        np.stack([arrays["positions"] for arrays in frame_arrays]),
        cells,
        [
            (arrays["vectors"], props)
            for arrays, (_, props) in zip(frame_arrays, frames, strict=True)
        ],
        metadata,
    )
    if envelope and masses is not None:
        envelope["arrays"]["masses"] = binary_array(masses, "float64", name="masses")
    return envelope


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
    channels = _all_or_none(list(starmap(_frame_channels, frame_data)))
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
