"""Tests for the matterviz-binary-v1 trajectory, volume and plot-series encoders."""

from __future__ import annotations

import base64
import json
from typing import TYPE_CHECKING, Any

import numpy as np
import pytest
import traitlets as tl

from matterviz.interop import make_structure
from matterviz.widgets import (
    BinnedScatterPlotWidget,
    BoxPlotWidget,
    ScatterPlot3DWidget,
    ScatterPlotWidget,
    StructureWidget,
    TrajectoryWidget,
)
from matterviz.widgets._binary import (
    BINARY_FORMAT,
    BINARY_SERIES_MIN_POINTS,
    binary_array,
    volume_envelope,
)
from matterviz.widgets._headless import _widget_data_json
from tests.conftest import cubic_structure
from tests.widgets.conftest import decode_envelope


if TYPE_CHECKING:
    from collections.abc import Callable


_FE2 = cubic_structure(3, ["Fe"] * 2, [[0, 0, 0], [0.5] * 3])


def _molecule(symbols: list[str], positions: Any, **fields: Any) -> dict[str, Any]:
    """Molecule dict (no lattice) of element symbols and Cartesian positions."""
    sites = [
        {"species": [{"element": symbol, "occu": 1}], "xyz": list(xyz), "label": symbol}
        for symbol, xyz in zip(symbols, positions, strict=True)
    ]
    return {"sites": sites, "properties": {}, **fields}


def _with_sites(struct: dict[str, Any], **site_fields: list[Any]) -> dict[str, Any]:
    """Copy of a structure dict with per-site field values replaced."""
    sites = [
        site | {key: vals[idx] for key, vals in site_fields.items()}
        for idx, site in enumerate(struct["sites"])
    ]
    return struct | {"sites": sites}


@pytest.mark.parametrize(
    ("values", "dtype", "copies"),
    [
        (np.zeros((2, 3), dtype="<f4"), "float32", False),  # zero-copy view
        (np.zeros((2, 3)), "float32", True),  # cast
        (np.zeros((3, 2), dtype="<f4").T, "float32", True),  # not C-contiguous
        (np.arange(3, dtype=">i4"), "int32", True),  # big-endian
    ],
)
def test_binary_array_copies_only_when_needed(
    values: np.ndarray, dtype: str, copies: bool
) -> None:
    """binary_array views C-contiguous little-endian input in place, else copies."""
    spec = binary_array(values, dtype)
    assert spec["shape"] == list(values.shape)
    view = np.frombuffer(spec["data"], dtype=np.dtype(dtype).newbyteorder("<"))
    assert np.shares_memory(view, values) is not copies
    np.testing.assert_array_equal(view.reshape(values.shape), values)


@pytest.mark.parametrize(
    ("key", "value"),
    # positions and forces sync as float32, which 1e39 overflows
    [(key, val) for key in ("force", "positions") for val in (np.nan, np.inf, 1e39)],
)
def test_invalid_frame_arrays(key: str, value: float) -> None:
    """Non-finite data and float32 overflow fail before a frame syncs."""
    positions = [[value if key == "positions" else 0, 0, 0]]
    properties = {"force": [[value, 0, 0]]} if key == "force" else {}
    struct = make_structure(
        np.eye(3) * 2, ["H"], positions, cartesian=True, properties=properties
    )
    with pytest.raises(
        tl.TraitError, match=f"{key} (has non-finite value|beyond float32 range)"
    ):
        TrajectoryWidget(trajectory=struct)


def test_envelope_kind_mismatch_raises() -> None:
    """A ready envelope of the wrong kind is rejected on assignment."""
    volume = volume_envelope(np.zeros((1, 1, 1)), id="v")
    with pytest.raises(tl.TraitError, match="kind must be 'trajectory', got 'volume'"):
        TrajectoryWidget(trajectory=volume)
    with pytest.raises(tl.TraitError, match="kind must be 'volume', got 'trajectory'"):
        StructureWidget(volumetric_data=[volume | {"kind": "trajectory"}])


_N_BIG = BINARY_SERIES_MIN_POINTS


@pytest.mark.parametrize("widget_cls", [ScatterPlotWidget, BinnedScatterPlotWidget])
def test_large_plot_series_sync_as_binary(widget_cls: type) -> None:
    """Large numeric series sync as plot-series envelopes, others as JSON."""
    x_vals = np.arange(_N_BIG, dtype=np.int32)
    colors = np.full(_N_BIG, np.nan)
    big = {"x": x_vals, "y": x_vals * 0.5, "color_values": colors, "label": "big"}
    small = {"x": range(3), "y": [3.0, 4.0, 5.0], "color_values": [np.nan, np.inf, 1]}
    # as lists, non-finite colors as the null gaps of JSON
    small_json = small | {"x": [0, 1, 2], "color_values": [None, None, 1]}
    categorical = {"x": ["a"] * _N_BIG, "y": np.ones(_N_BIG)}
    widget = widget_cls(series=[big, small, categorical])
    envelope, small_out, cat_out = widget.series
    assert envelope["format"] == BINARY_FORMAT
    assert envelope["kind"] == "plot-series"
    assert envelope["label"] == "big"
    arrays = decode_envelope(envelope)
    assert set(arrays) == {"x", "y", "color_values"}
    assert all(arr.dtype == np.float64 for arr in arrays.values())
    np.testing.assert_array_equal(arrays["y"], x_vals * 0.5)
    assert np.isnan(arrays["color_values"]).all()  # gaps allowed off x/y
    assert small_out == small_json
    assert cat_out["x"][0] == "a"
    widget.series = [envelope]  # ready envelopes pass through on reassignment
    assert widget.series[0] is envelope
    widget.series = [small]
    assert widget.series == [small_json]


def _spoiled(n_points: int, bad: float) -> np.ndarray:
    """Finite values with ``bad`` at index 5."""
    values = np.linspace(0, 1, n_points)
    values[5] = bad
    return values


# bad columns of an n-point series and the error they raise ({name}: the plot's name,
# {n_points}: the series' length, {short}: one less)
_LENGTHS = "ValueError: {name}.series[0] columns must share one length, got "
_NOT_NUMERIC = "TypeError: Plot series values must be numeric. Got "
_NAN_FIELD = (
    "ValueError: {name}.series[0].point_style.radius contains non-finite float "
    "value: nan."
)
_BAD_SERIES: dict[str, tuple[Callable[[int], dict[str, Any]], str]] = {
    "x NaN": (
        lambda n_points: {"x": _spoiled(n_points, np.nan)},
        "ValueError: {name}.series[0].x has non-finite value at flat index 5",
    ),
    "y inf": (
        lambda n_points: {"y": _spoiled(n_points, -np.inf)},
        "ValueError: {name}.series[0].y has non-finite value at flat index 5",
    ),
    "y NaN in a list": (
        lambda n_points: {"y": [*[0.5] * (n_points - 1), float("nan")]},
        "ValueError: {name}.series[0].y has non-finite value at flat index {short}",
    ),
    "y short": (
        lambda n_points: {"y": np.zeros(n_points - 1)},
        _LENGTHS + "{{'x': {n_points}, 'y': {short}}}",
    ),
    "x short": (
        lambda n_points: {"x": np.zeros(n_points - 1)},
        _LENGTHS + "{{'x': {short}, 'y': {n_points}}}",
    ),
    "one color": (
        lambda _: {"color_values": [1.0]},
        _LENGTHS + "{{'x': {n_points}, 'y': {n_points}, 'color_values': 1}}",
    ),
    "colors with a None gap short": (
        lambda n_points: {"color_values": [None] * (n_points - 1)},
        _LENGTHS + "{{'x': {n_points}, 'y': {n_points}, 'color_values': {short}}}",
    ),
    "two sizes": (
        lambda _: {"size_values": [1.0, 2.0]},
        _LENGTHS + "{{'x': {n_points}, 'y': {n_points}, 'size_values': 2}}",
    ),
    "y bool array": (
        lambda n_points: {"y": np.ones(n_points, dtype=bool)},
        _NOT_NUMERIC + "y[0]=True in series index 0.",
    ),
    "y with one bool": (
        lambda n_points: {"y": [*[0.5] * (n_points - 1), True]},
        _NOT_NUMERIC + "y[{short}]=True in series index 0.",
    ),
    "x with one numpy bool": (
        lambda n_points: {"x": [*range(n_points - 1), np.False_]},
        _NOT_NUMERIC + "x[{short}]=False in series index 0.",
    ),
    "y strings": (
        lambda n_points: {"y": ["1.0"] * n_points},
        _NOT_NUMERIC + "y[0]='1.0' in series index 0.",
    ),
    "y with one None": (
        lambda n_points: {"y": [*[0.5] * (n_points - 1), None]},
        _NOT_NUMERIC + "y[{short}]=None in series index 0.",
    ),
    "y 2D": (
        lambda n_points: {"y": np.ones((n_points, 2))},
        _NOT_NUMERIC + "y[0]=[1.0, 1.0] in series index 0.",
    ),
    "NaN in a JSON field": (
        lambda _: {"point_style": {"radius": float("nan")}},
        _NAN_FIELD,
    ),
}


@pytest.mark.parametrize("widget_cls", [ScatterPlotWidget, BinnedScatterPlotWidget])
@pytest.mark.parametrize("n_points", [_N_BIG - 1, _N_BIG])
@pytest.mark.parametrize(
    ("bad_columns", "error"), _BAD_SERIES.values(), ids=list(_BAD_SERIES)
)
def test_bad_plot_series_raise_alike_at_any_size(
    widget_cls: type,
    n_points: int,
    bad_columns: Callable[[int], dict[str, Any]],
    error: str,
) -> None:
    """A bad series raises one error whether it would sync as JSON or binary."""
    xs = np.arange(n_points, dtype=float)
    with pytest.raises(tl.TraitError) as exc_info:
        widget_cls(series=[{"x": xs, "y": xs} | bad_columns(n_points)])
    name = widget_cls.__name__.removesuffix("Widget")
    assert str(exc_info.value) == error.format(
        name=name, n_points=n_points, short=n_points - 1
    )


def test_large_box_samples_sync_as_binary() -> None:
    """Box/raincloud samples (y only) of large series sync as binary arrays."""
    samples = np.random.default_rng(seed=0).normal(size=_N_BIG)
    (envelope, small) = BoxPlotWidget(
        series=[{"y": samples, "label": "a"}, {"y": [1, 2]}]
    ).series
    assert envelope["kind"] == "plot-series"
    assert envelope["label"] == "a"
    np.testing.assert_array_equal(decode_envelope(envelope)["y"], samples)
    assert small == {"y": [1, 2]}


def test_large_scatter_plot_3d_series_sync_as_binary() -> None:
    """Large 3D series sync as binary envelopes with a finite z column."""
    xs = np.arange(_N_BIG, dtype=float)
    widget = ScatterPlot3DWidget(
        series=[{"x": xs, "y": -xs, "z": 2 * xs, "label": "big"}]
    )
    (envelope,) = widget.series
    assert envelope["kind"] == "plot-series"
    assert envelope["label"] == "big"
    arrays = decode_envelope(envelope)
    assert set(arrays) == {"x", "y", "z"}
    np.testing.assert_array_equal(arrays["z"], 2 * xs)
    widget.series = [envelope]  # ready envelopes pass through
    assert widget.series[0] is envelope
    with pytest.raises(tl.TraitError, match=r"series\[0\]\.z has non-finite"):
        widget.series = [{"x": xs, "y": xs, "z": np.r_[np.nan, xs[1:]]}]
    assert widget.series[0] is envelope


def test_plot_series_metadata_frame() -> None:
    """Metadata DataFrames become binary metadata arrays or per-point JSON dicts."""
    import pandas as pd

    xs = np.arange(_N_BIG, dtype=float)
    meta = pd.DataFrame({"threshold": np.r_[np.inf, xs[1:]], "f1": np.nan})
    (envelope,) = ScatterPlotWidget(
        series=[{"x": xs, "y": xs, "metadata": meta}]
    ).series
    assert "metadata" not in envelope
    arrays = decode_envelope(envelope)
    np.testing.assert_array_equal(arrays["metadata.threshold"], meta["threshold"])
    assert np.isnan(arrays["metadata.f1"]).all()

    small = {"x": [1, 2], "y": [3, 4]}
    frame = pd.DataFrame(
        {
            "threshold": [np.inf, 0.5],
            "name": ["a", None],
            "measurement": pd.Series([-np.inf, "unavailable"], dtype=object),
        }
    )
    (json_series,) = ScatterPlotWidget(series=[small | {"metadata": frame}]).series
    assert json_series["metadata"] == [
        {"threshold": None, "name": "a", "measurement": None},
        {"threshold": 0.5, "name": None, "measurement": "unavailable"},
    ]
    # a non-numeric column keeps all of a large series' metadata as JSON records
    labels = pd.DataFrame({"name": ["a"] * _N_BIG, "score": xs})
    (mixed,) = ScatterPlotWidget(series=[{"x": xs, "y": xs, "metadata": labels}]).series
    first_records = [{"name": "a", "score": 0}, {"name": "a", "score": 1}]
    assert mixed["metadata"][:2] == first_records
    assert set(mixed["arrays"]) == {"x", "y"}
    dupes = pd.DataFrame([[1.0, 2.0]] * _N_BIG, columns=pd.Index(["a", "a"]))
    for points, frame, match in [
        (small, pd.DataFrame({"a": [1, 2, 3]}), r"one row per point \(2\), got 3"),
        ({"x": xs, "y": xs}, pd.DataFrame({"a": [1.0]}), r"\(10000\), got 1"),
        ({"x": xs, "y": xs}, dupes, r"uniquely named columns, got \['a', 'a'\]"),
        # 1 and "1" would both sync as metadata.1
        ({"x": xs, "y": xs}, pd.DataFrame({1: xs, "1": xs}), r"got \[1, '1'\]"),
        (small, pd.DataFrame(index=range(2)), r"uniquely named columns, got \[\]"),
    ]:
        with pytest.raises(tl.TraitError, match=match):
            ScatterPlotWidget(series=[points | {"metadata": frame}])


@pytest.mark.parametrize(
    ("series", "match"),
    [
        (
            {"x": np.arange(_N_BIG), "y": np.arange(_N_BIG + 1)},
            r"share one length, got \{'x': 10000, 'y': 10001\}",
        ),
        (
            {"x": np.arange(_N_BIG), "y": np.r_[np.nan, np.ones(_N_BIG - 1)]},
            r"series\[0\]\.y has non-finite value",
        ),
    ],
)
def test_invalid_large_plot_series(series: dict[str, Any], match: str) -> None:
    """Large series with ragged columns or non-finite x/y raise on assignment."""
    with pytest.raises(tl.TraitError, match=match):
        ScatterPlotWidget(series=[series])


def _fallback_cases() -> list[Any]:
    """Frame lists the binary format can't hold."""
    coords = [[0, 0, 0], [0.5] * 3]
    fe2_phase = _FE2 | {"properties": {"phase": "a"}}
    h2_pos = [[0, 0, 0], [0, 0, 0.7]]
    h2_bulk = make_structure(np.eye(3) * 5, ["H", "H"], h2_pos, cartesian=True)
    h2_mol = _molecule(["H", "H"], h2_pos)
    h2_slab = h2_bulk | {"lattice": h2_bulk["lattice"] | {"pbc": [True, True, False]}}
    fe2_ions = [{"element": "Fe", "oxidation_state": 2, "occu": 1}]
    return [
        [_FE2, cubic_structure(3, ["Fe", "Co"], coords)],  # varying species
        [{"structure": _FE2, "label": "relaxed"}],  # string frame property
        [cubic_structure(3, [{"Fe": 0.5, "Co": 0.5}], coords[0])],  # disordered
        [{"structure": fe2_phase, "energy": -1}],
        [cubic_structure(3, [], np.zeros((0, 3)))] * 2,  # zero atoms
        # oxidation states, site labels and properties, molecule charge and spin,
        # tiny cell
        [_with_sites(_FE2, species=[fe2_ions] * 2)],
        [_with_sites(_FE2, species=[["Fe2+"]] * 2)],  # decorated string species
        [_with_sites(_FE2, label=["Fe1", "Fe2"])],
        [_with_sites(_FE2, properties=[{"magmom": 1.0}, {"magmom": -1.0}])],
        [_with_sites(_FE2, properties=[{"velocity": [0, 0, 1]}, {}])],  # ragged
        [h2_mol | {"charge": 1}],
        [h2_mol | {"spin_multiplicity": 3}],
        [make_structure(np.eye(3) * 0.009, ["H", "H"], h2_pos)],  # 7e-7 A^3 cell
        [{"structure": _FE2, "n_evals": 2**53 + 1}],  # float64 would round it
        [h2_bulk, h2_slab],  # pbc
        [h2_mol, h2_bulk],  # cell in only some frames
        [{"structure": _FE2, "force": np.zeros((2, 3))}, _FE2],  # vector keys differ
        [_with_sites(_FE2, species=[["X"]] * 2, label=["X"] * 2)],  # X is no element
        # site vectors named force and forces, or like a frame scalar
        [_with_sites(_FE2, properties=[{"force": [0] * 3, "forces": [0] * 3}] * 2)],
        [{"structure": _with_sites(_FE2, properties=[{"vel": [0] * 3}] * 2), "vel": 1}],
        # names clashing with reserved arrays or force stats
        [{"structure": _FE2, "steps": 1.0}],
        [{"structure": _FE2, "lattice": 1.0}],
        [{"structure": _FE2, "stress": np.zeros(6), "frame_stress": 1.0}],
        [{"structure": _FE2, "frame_stress": 1.0}],  # reserved without stress too
        # MatterViz reads Voigt 6 or 3x3 stress only
        *([{"structure": _FE2, "stress": stress}] for stress in (1.5, [1, 2, 3])),
        [_with_sites(_FE2, properties=[{"force_max": [0, 0, 1]}] * 2)],
        # site vector named like the scalar step axis, with and without frame steps
        [_with_sites(_FE2, properties=[{"steps": [0, 0, 1]}] * 2)],
        [
            {
                "structure": _with_sites(_FE2, properties=[{"steps": [0, 0, 1]}] * 2),
                "step": 3,
            }
        ],
        [  # site vector named like the stress channel
            {
                "structure": _with_sites(
                    _FE2, properties=[{"frame_stress": [0, 0, 1]}] * 2
                ),
                "stress": np.zeros(6),
            }
        ],
    ]


@pytest.mark.parametrize("frames", _fallback_cases())
def test_unsupported_frames_fall_back_to_json(frames: Any) -> None:
    """Frames the binary format can't hold sync as JSON instead of raising."""
    traj = TrajectoryWidget(trajectory=frames).trajectory
    assert "format" not in traj
    assert "frames" in traj or traj.get("@class") == "Trajectory"


def test_binary_trajectory_wire_dtypes_and_info_channels() -> None:
    """Binary frames use uint8/float32/float64; time_step is no frame series."""
    struct = _FE2 | {"properties": {"time_step": 2.0, "temp": 3.0}}
    traj = TrajectoryWidget(trajectory=[struct, struct]).trajectory
    dtypes = {name: spec["dtype"] for name, spec in traj["arrays"].items()}
    assert dtypes == {
        "positions": "float32",
        "numbers": "uint8",
        "lattice": "float64",
        "temp": "float64",
    }
    # bare-string species (valid matterviz JSON) are plain elements
    str_species = _with_sites(_FE2, species=[["Fe"]] * 2)
    traj = TrajectoryWidget(trajectory=[str_species]).trajectory
    assert decode_envelope(traj)["numbers"].tolist() == [26, 26]


def test_binary_given_force_stats_pass_through() -> None:
    """Given force_max/force_norm sync as is, NaN where absent (MatterViz fills them
    from the forces).
    """
    forces = np.array([[3.0, 4.0, 0.0], [0.0, 0.0, 0.0]])  # norms 5 and 0
    frames = [
        {"structure": _FE2, "forces": forces, "force_max": 9.0, "force_norm": 8.0},
        {"structure": _FE2, "forces": 2 * forces},
    ]
    arrays = decode_envelope(TrajectoryWidget(trajectory=frames).trajectory)
    np.testing.assert_array_equal(arrays["force_max"], [9.0, np.nan])
    np.testing.assert_array_equal(arrays["force_norm"], [8.0, np.nan])
    np.testing.assert_array_equal(arrays["force"], [forces, 2 * forces])


def test_binary_trajectory_numpy_metadata() -> None:
    """Trajectory numpy metadata becomes JSON-safe; boxed molecules keep their box."""
    metadata = {"T": np.float64(300), "arr": np.arange(2)}
    traj = TrajectoryWidget(
        trajectory={"frames": [_FE2, _FE2], "metadata": metadata}
    ).trajectory
    assert traj["pbc"] == [True] * 3
    lattice = decode_envelope(traj)["lattice"]
    np.testing.assert_array_equal(lattice, _FE2["lattice"]["matrix"])
    # a boxed molecule (pbc all False) keeps its box, as in StructureWidget
    boxed = _FE2 | {"lattice": _FE2["lattice"] | {"pbc": [False] * 3}}
    boxed_traj = TrajectoryWidget(trajectory=[boxed, boxed]).trajectory
    assert boxed_traj["pbc"] == [False] * 3
    np.testing.assert_array_equal(
        decode_envelope(boxed_traj)["lattice"], _FE2["lattice"]["matrix"]
    )
    # boxed beside unboxed: JSON keeps the one cell rather than drop it for all frames
    unboxed = {key: val for key, val in _FE2.items() if key != "lattice"}
    mixed = TrajectoryWidget(trajectory=[boxed, unboxed]).trajectory
    has_cell = ["lattice" in frame["structure"] for frame in mixed["frames"]]
    assert has_cell == [True, False]
    assert json.dumps(traj["metadata"]) == '{"T": 300.0, "arr": [0, 1]}'


def test_volume_envelope_round_trip() -> None:
    """A volume encodes its grid as float32 [nx, ny, nz] beside the JSON fields."""
    grid = np.arange(24, dtype="<f4").reshape(2, 3, 4)
    volume = {"id": "v", "grid": grid, "lattice": np.eye(3), "origin": np.zeros(3)}
    widget = StructureWidget(volumetric_data=[volume])
    (payload,) = widget.volumetric_data
    values = decode_envelope(payload)["values"]
    assert np.shares_memory(grid, values)
    np.testing.assert_array_equal(values, grid)
    assert json.loads(json.dumps(payload["origin"])) == [0, 0, 0]
    with pytest.raises(tl.TraitError, match=r"values must be .* \[\*, \*, \*\]"):
        widget.volumetric_data = [volume | {"grid": grid[0]}]
    widget.volumetric_data = [payload | {"extra": "x"}]
    assert widget.volumetric_data[0]["extra"] == "x"
    # boolean masks encode as 0/1, numeric strings aren't parsed
    mask = decode_envelope(volume_envelope(grid > 5, id="mask"))["values"]
    np.testing.assert_array_equal(mask, grid > 5)
    with pytest.raises(ValueError, match="must be a numeric array, got <U"):
        volume_envelope(grid.astype(str), id="text")


def test_headless_json_embeds_buffers_as_base64() -> None:
    """Headless exports embed binary array data as base64 (the bundle's standalone
    mount decodes it, see anywidget-renderers.test.ts) and leave other data as is.
    """
    positions = np.random.default_rng(seed=0).random((4, 3, 3)) * 10
    payload = TrajectoryWidget(
        trajectory=_molecule(["O", "H", "H"], positions[0])
    ).trajectory
    marker = {"__matterviz_buffer_b64__": "ordinary metadata"}
    data = json.loads(_widget_data_json({"trajectory": payload, "metadata": marker}))
    encoded = data["trajectory"]["arrays"]["positions"]["data"]
    assert base64.b64decode(encoded) == bytes(payload["arrays"]["positions"]["data"])
    assert data["metadata"] == marker
    assert json.loads(_widget_data_json({"trajectory": None})) == {"trajectory": None}
