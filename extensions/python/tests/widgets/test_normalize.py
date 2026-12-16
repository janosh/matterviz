"""Tests for widget normalization functions in matterviz.widgets._normalize."""

from __future__ import annotations

import copy
import functools
import json
from datetime import date
from enum import IntEnum
from types import SimpleNamespace
from typing import Any

import numpy as np
import pandas as pd
import pytest
from pymatgen.analysis.diffraction.core import DiffractionPattern
from pymatgen.core import Lattice, Molecule, Structure

from matterviz.interop import make_structure
from matterviz.widgets._normalize import (
    _to_dict,
    normalize_convex_hull_entries,
    normalize_plot_json,
    normalize_plot_series,
    normalize_xrd_pattern,
    structure_to_dict,
    with_defaults,
)


_MOCK_DICT = {"@class": "Mock", "value": 42}
_HKLS = [[{"hkl": [1, 0, 0]}], [{"hkl": [1, 1, 0]}]]


class _MockMSONable:
    """Mock object with .as_dict() method."""

    def as_dict(self) -> dict[str, Any]:
        """Return a fresh copy of the mock dict."""
        return dict(_MOCK_DICT)


# === Passthrough and unsupported types ===


@pytest.mark.parametrize(
    ("normalize", "value"),
    [
        (normalize_xrd_pattern, None),
        (structure_to_dict, None),
        (structure_to_dict, {"sites": [], "lattice": {}}),
    ],
)
def test_normalizers_pass_through(normalize: Any, value: Any) -> None:
    """None and already-normalized dicts come back unchanged."""
    assert normalize(value) == value


@pytest.mark.parametrize(
    ("normalize", "bad_input", "match"),
    [
        (functools.partial(_to_dict, label="band structure"), 42, "band structure"),
        (normalize_convex_hull_entries, "not_valid", "convex hull"),
        (normalize_xrd_pattern, 42, "XRD"),
    ],
)
def test_normalizers_reject_unsupported_types(
    normalize: Any, bad_input: Any, match: str
) -> None:
    """Normalizers raise TypeError naming the data kind for unsupported inputs."""
    with pytest.raises(TypeError, match=f"Unsupported type for {match}"):
        normalize(bad_input)


# === _to_dict ===


@pytest.mark.parametrize(
    ("input_val", "label", "expected"),
    [
        (None, "test", None),
        ({"key": "val"}, "test", {"key": "val"}),
        (_MockMSONable(), "test", _MOCK_DICT),
        (
            {"DFT": _MockMSONable(), "MACE": _MOCK_DICT},
            "DOS",
            {"DFT": _MOCK_DICT, "MACE": _MOCK_DICT},
        ),
        # dict inputs are JSON-normalized like converted ones (numpy to lists)
        (
            {"energies": np.array([0.5, 1.0]), "efermi": np.float64(0.1)},
            "DOS",
            {"energies": [0.5, 1.0], "efermi": 0.1},
        ),
    ],
)
def test_to_dict_passthrough(input_val: Any, label: str, expected: Any) -> None:
    """_to_dict handles None, dicts and MSONable objects, returning JSON types."""
    result = _to_dict(input_val, label)
    assert result == expected
    assert json.loads(json.dumps(result)) == result


def test_to_dict_drops_unread_fields() -> None:
    """Dicts lose projections, pdos and eigendisplacements, input unchanged."""
    big = {"bands": [1], "projections": [2], "pdos": [3], "eigendisplacements": [4]}
    big |= {"nac_eigendisplacements": [5]}
    obj = type("Bands", (), {"as_dict": lambda _self: big})()
    for value in (obj, big):
        assert _to_dict(value, "band structure") == {"bands": [1]}
        assert _to_dict({"DFT": value}, "band structure") == {"DFT": {"bands": [1]}}
        # legend labels that share an unread field's name keep their dataset
        assert _to_dict({"pdos": value, "projections": value}, "DOS") == {
            "pdos": {"bands": [1]},
            "projections": {"bands": [1]},
        }
    assert len(big) == 5


# === normalize_convex_hull_entries ===


@pytest.mark.parametrize("container", [list, tuple])
def test_normalize_convex_hull_entry_dicts(container: type) -> None:
    """None passes; entry dicts keep compositions and parse formulas."""
    assert normalize_convex_hull_entries(None) is None
    entries = [
        {"composition": "Li2O", "energy": -14.3},
        {"composition": {"Fe": 1}, "energy": -8.3},
        {"composition": "OH0", "energy": -4.9},  # zero H is no hull element
    ]
    result = normalize_convex_hull_entries(container(entries))
    assert result == [
        {"composition": {"Li": 2.0, "O": 1.0}, "energy": -14.3},
        {"composition": {"Fe": 1}, "energy": -8.3},
        {"composition": {"O": 1.0}, "energy": -4.9},
    ]
    assert result[1] is entries[1]  # ty: ignore[not-subscriptable]


@pytest.mark.parametrize("as_iterator", [False, True])
def test_normalize_convex_hull_entry_objects(as_iterator: bool) -> None:
    """Entry objects (iterators of them too) give composition, energy and str ID."""
    entries = [
        SimpleNamespace(composition="Li", energy=np.float64(-1.9), entry_id=7),
        SimpleNamespace(composition={"Li": 2, "O": 1}, energy=-14.3, entry_id="mp-1"),
        SimpleNamespace(composition="Li2O2", energy=-16, entry_id=None),
    ]
    result = normalize_convex_hull_entries(iter(entries) if as_iterator else entries)
    assert result == [
        {"composition": {"Li": 1}, "energy": -1.9, "entry_id": "7"},
        {"composition": {"Li": 2, "O": 1}, "energy": -14.3, "entry_id": "mp-1"},
        {"composition": {"Li": 2, "O": 2}, "energy": -16.0},
    ]
    assert {type(entry["energy"]) for entry in result} == {float}
    with pytest.raises(TypeError, match="composition and a total energy, got Simple"):
        normalize_convex_hull_entries([SimpleNamespace(composition="Li")])


# === normalize_xrd_pattern ===


@pytest.mark.parametrize(
    ("pattern", "expected_kind"),
    [
        # measured scans: no Miller indices -> continuous profile
        ({"x": [10.0, 10.02], "y": [5.0, 7.0]}, "profile"),
        ({"x": [10.0, 10.02], "y": [5.0, 7.0], "hkls": []}, "profile"),
        # computed patterns carry hkls and stay untagged (matterviz sticks default)
        ({"x": [10.0, 20.0], "y": [100.0, 50.0], "hkls": _HKLS}, None),
        # explicit kind wins
        ({"x": [10.0, 20.0], "y": [100.0, 50.0], "kind": "sticks"}, "sticks"),
        ({"x": [10.0], "y": [1.0], "hkls": _HKLS[:1], "kind": "profile"}, "profile"),
    ],
)
def test_normalize_xrd_pattern_kind(
    pattern: dict[str, Any], expected_kind: str | None
) -> None:
    """Measured (hkl-less) patterns get kind='profile'; computed ones stay sticks."""
    input_copy = copy.deepcopy(pattern)
    tagged = {"kind": expected_kind} if expected_kind else {}
    assert normalize_xrd_pattern(pattern) == input_copy | tagged
    assert pattern == input_copy  # caller's dict not mutated


@pytest.mark.parametrize("bad_kind", ["line", "", None, "Profile"])
def test_normalize_xrd_pattern_rejects_bad_kind(bad_kind: str | None) -> None:
    """Unknown XRD kind values raise with the offending value in the message."""
    with pytest.raises(ValueError, match=f"kind={bad_kind!r} must be one of"):
        normalize_xrd_pattern({"x": [1.0], "y": [2.0], "kind": bad_kind})


@pytest.mark.parametrize(
    ("xrd_dict", "match"),
    [
        ({"x": [1.0, 2.0]}, r"missing \['y'\] in keys \['x'\]"),
        ({"x": [1.0], "y": [2.0, 3.0]}, "mismatched lengths"),
        (  # the old Ferrox keys are no longer read
            {"two_theta": [1.0], "intensities": [2.0]},
            r"missing \['x', 'y'\] in keys \['intensities', 'two_theta'\]",
        ),
    ],
)
def test_normalize_xrd_pattern_dict_validation_errors(
    xrd_dict: dict[str, list[float]], match: str
) -> None:
    """Pattern dicts without x and y or of mismatched lengths raise."""
    with pytest.raises(ValueError, match=match):
        normalize_xrd_pattern(xrd_dict)


def test_normalize_xrd_pattern_from_diffraction_pattern() -> None:
    """DiffractionPatterns give sticks with plain-number hkls, or profiles without."""
    two_theta, intensities = np.array([10.0, 20, 30]), np.array([100.0, 50, 25])
    hkl_mults = (((1, 0, 0), 6), ((1, 1, 0), 12), ((1, 1, 1), 8))
    hkls = [[{"hkl": hkl, "multiplicity": mult}] for hkl, mult in hkl_mults]
    points = {"x": [10.0, 20.0, 30.0], "y": [100.0, 50.0, 25.0]}
    for no_hkls in (None, []):  # measured scans
        measured = DiffractionPattern(two_theta, intensities, no_hkls, no_hkls)
        assert normalize_xrd_pattern(measured) == points | {"kind": "profile"}
    sticks = points | {
        "hkls": [[{"hkl": list(hkl), "multiplicity": mult}] for hkl, mult in hkl_mults]
    }
    computed = DiffractionPattern(two_theta, intensities, hkls, None)
    assert normalize_xrd_pattern(computed) == sticks
    d_hkls = np.array([2.5, 2.0, 1.5])
    with_spacings = DiffractionPattern(two_theta, intensities, hkls, d_hkls)
    result = normalize_xrd_pattern(with_spacings)
    assert result == sticks | {"d_hkls": [2.5, 2.0, 1.5]}
    assert json.loads(json.dumps(result)) == result  # no numpy scalars or tuples
    assert {type(val) for val in result["x"] + result["d_hkls"]} == {float}


# === structure_to_dict ===


@pytest.mark.parametrize("periodic", [True, False])
def test_structure_to_dict_objects(periodic: bool) -> None:
    """Crystals convert with lattice and sites, molecules without lattice."""
    obj = (
        Structure(Lattice.cubic(3), ["Si"], [[0, 0, 0]])
        if periodic
        else Molecule(["Si"], [[0, 0, 0]])
    )
    result = structure_to_dict(obj)
    assert result is not None
    assert result == json.loads(json.dumps(obj.as_dict()))
    assert ("lattice" in result) is periodic
    if not periodic:
        with pytest.raises(TypeError, match=r"a periodic structure .* is needed"):
            structure_to_dict(result, periodic=True)


@pytest.mark.parametrize(
    ("bad_input", "err_cls", "match"),
    [
        (42, TypeError, "got int"),
        (_MockMSONable(), TypeError, "got _MockMSONable"),  # has as_dict()
        ([make_structure(np.eye(3) * 3, ["Si"], [[0, 0, 0]])], TypeError, "got list"),
        ({"lattice": {}}, TypeError, r"'sites' list.*keys=\['lattice'\]"),
        ({"sites": "Si"}, TypeError, "'sites' list"),
    ],
)
def test_structure_to_dict_rejects_invalid(
    bad_input: Any, err_cls: type[Exception], match: str
) -> None:
    """Non-structure objects, sequences and dicts without a sites list raise."""
    with pytest.raises(err_cls, match=match):
        structure_to_dict(bad_input)


# === normalize_plot_series ===


@pytest.mark.parametrize(
    ("x_values", "y_values"),
    [
        (np.array([0, 1, 2]), np.array([0.1, 0.2, 0.3])),
        (pd.Series([0, 1, 2]), pd.Series([0.1, 0.2, 0.3])),
        # 1-element arrays must stay lists (.item() would collapse them to scalars)
        (np.array([0]), pd.Series([0.1])),
    ],
)
def test_normalize_plot_series_from_array_like_inputs(
    x_values: Any, y_values: Any
) -> None:
    """Array-backed series values normalize to Python primitives."""
    normalized = normalize_plot_series(
        [{"x": x_values, "y": y_values, "label": "A"}],
        component_name="ScatterPlot",
    )
    assert normalized is not None
    n_pts = len(x_values)
    assert normalized == [
        {"x": [0.0, 1.0, 2.0][:n_pts], "y": [0.1, 0.2, 0.3][:n_pts], "label": "A"}
    ]
    assert {type(val) for val in normalized[0]["x"]} == {float}  # ints widened


class _MockIntEnum(IntEnum):
    """Mock integer enum for JSON-safe int subclass normalization."""

    VALUE = 42


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (np.float64(4.5), 4.5),
        (_MockIntEnum.VALUE, 42),
        ({"obj": _MockMSONable()}, {"obj": _MOCK_DICT}),  # nested as_dict()
        # iterators (consumed once) become lists, nested ones too
        ((val for val in (1, np.int64(2))), [1, 2]),
        (
            {"a": map(float, [1, 2]), "b": zip([1], [2], strict=True)},
            {"a": [1.0, 2.0], "b": [[1, 2]]},
        ),
        (date(2024, 1, 1), 1704067200000.0),
        # an axis range
        (
            {"range": [np.datetime64("2024-01-01"), pd.Timestamp("2024-01-02")]},
            {"range": [1704067200000.0, 1704153600000.0]},
        ),
    ],
)
def test_normalize_plot_json_scalar_subclasses(value: Any, expected: Any) -> None:
    """Scalar subclasses, MSONables, dates and iterators become JSON primitives."""
    normalized = normalize_plot_json(value, "test")
    assert normalized == expected
    assert type(normalized) is type(expected)


@pytest.mark.parametrize(
    ("value", "error_cls", "match"),
    [
        ({1: "a", "1": "b", 2: "c"}, ValueError, r"collide as strings: \[1, '1'\]"),
        ({"a": [1.0, np.inf]}, ValueError, "test.a contains non-finite float"),
        ([np.float32("nan")], ValueError, "non-finite float value: nan"),
        ({"a": {1, 2}}, TypeError, "Unsupported value in test.a"),
        (pd.NaT, ValueError, "non-finite float value: nan"),
        (np.timedelta64(1, "ns"), TypeError, r"divide timedelta64\[ns\] values"),
    ],
)
def test_normalize_plot_json_errors(
    value: Any, error_cls: type[Exception], match: str
) -> None:
    """Non-finite floats, unsupported types and string-colliding keys raise."""
    with pytest.raises(error_cls, match=match):
        normalize_plot_json(value, "test")


@pytest.mark.parametrize(
    ("series_data", "keys", "error_cls", "match"),
    [
        ("bad", ("x", "y"), TypeError, "must be a list/tuple"),
        ([{"x": [0, 1]}], ("x", "y"), ValueError, "must include keys 'x' and 'y'"),
        ([{"x": [0], "y": [0, 1]}], ("x", "y"), ValueError, "lengths must match"),
        ([{"x": [0, float("nan")], "y": [1, 2]}], ("x", "y"), ValueError, "non-finite"),
        (
            [{"x": ["a", 1], "y": [1, 2]}],
            ("x", "y"),
            TypeError,
            r"x values must be all strings \(categorical\) or all numeric, got mixed",
        ),
        # only x may be categorical
        ([{"x": [0, 1], "y": ["a", "b"]}], ("x", "y"), TypeError, r"y\[0\]='a'"),
        # Histograms require samples in `values`, including when x/y are present.
        ([[1, 2]], ("values",), TypeError, "entries must be dicts"),
        (
            [{"label": "no samples"}],
            ("values",),
            ValueError,
            "must include key 'values'",
        ),
        ([{"y": [1, 2]}], ("values",), ValueError, "must include key 'values'"),
        ([{"x": [0, 1], "y": [0, 1]}], ("values",), ValueError, "key 'values'"),
        ([{"values": 3}], ("values",), TypeError, "values must be list-like"),
        ([{"values": [1, "two"]}], ("values",), TypeError, "must be numeric"),
        ([{"values": [1, True]}], ("values",), TypeError, "must be numeric"),
        (
            [{"x": [0], "y": [1], "z": [2, 3]}],
            tuple("xyz"),
            ValueError,
            "x/y/z lengths",
        ),
        ([{"values": [1, float("inf")]}], ("values",), ValueError, "finite"),
    ],
)
def test_normalize_plot_series_validation_errors(
    series_data: Any, keys: tuple[str, ...], error_cls: type[Exception], match: str
) -> None:
    """Invalid plot/histogram/3D series payloads fail with helpful messages."""
    with pytest.raises(error_cls, match=match):
        normalize_plot_series(series_data, component_name="Plot", keys=keys)


def test_normalize_histogram_series_values() -> None:
    """Histogram sample arrays and metadata are JSON-normalized."""
    hist = functools.partial(
        normalize_plot_series, component_name="Histogram", keys=("values",)
    )
    assert hist(None) is None
    assert hist(
        [
            {"values": np.array([3, 1, 2]), "label": "A", "color": "#ef4444"},
            {"values": pd.Series([0.5]), "visible": False},
            {"values": [], "label": "empty"},
        ]
    ) == [
        {"values": [3.0, 1.0, 2.0], "label": "A", "color": "#ef4444"},
        {"values": [0.5], "visible": False},
        {"values": [], "label": "empty"},
    ]


@pytest.mark.parametrize(
    ("defaults", "kwargs", "expected"),
    [
        # a dict option merges one level deep, so a partial axis keeps the default label
        (
            {"x_axis": {"label": "X", "format": "d"}},
            {"x_axis": {"scale_type": "log"}},
            {"x_axis": {"label": "X", "format": "d", "scale_type": "log"}},
        ),
        # user keys win on conflict, extra user options pass through
        (
            {"x_axis": {"label": "X"}, "gap": "4px"},
            {"x_axis": {"label": "Y"}, "show_legend": False},
            {"x_axis": {"label": "Y"}, "gap": "4px", "show_legend": False},
        ),
        # nested dicts merge too, so restyling a line keeps its default color
        (
            {"parity": {"identity_line": {"color": "red"}, "metrics": []}},
            {"parity": {"identity_line": {"dash": "2 2"}}},
            {
                "parity": {
                    "identity_line": {"color": "red", "dash": "2 2"},
                    "metrics": [],
                }
            },
        ),
        # None or a non-dict replaces a dict default outright, at any depth
        ({"color_bar": {"title": "T"}}, {"color_bar": None}, {"color_bar": None}),
        (
            {"parity": {"identity_line": {"color": "red"}}},
            {"parity": {"identity_line": None}},
            {"parity": {"identity_line": None}},
        ),
        ({"x_range": [0, 1]}, {"x_range": [2, 3]}, {"x_range": [2, 3]}),
    ],
)
def test_with_defaults(
    defaults: dict[str, Any], kwargs: dict[str, Any], expected: dict[str, Any]
) -> None:
    """with_defaults merges dict options at every depth, other values replace."""
    defaults_copy, kwargs_copy = copy.deepcopy(defaults), copy.deepcopy(kwargs)
    assert with_defaults(defaults, kwargs) == expected
    assert (defaults, kwargs) == (defaults_copy, kwargs_copy)  # inputs left untouched
