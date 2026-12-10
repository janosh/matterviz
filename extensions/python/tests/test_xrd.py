"""Tests for XRD pattern plots."""

from __future__ import annotations

from collections import OrderedDict
from typing import Any

import numpy as np
import pandas as pd
import pytest
import traitlets as tl

import matterviz as mv
from matterviz.widgets._normalize import structure_to_dict
from tests.conftest import SI_STRUCTS, rocksalt


MOCK_HKLS = [(1, 0, 0), (1, 1, 0), (1, 1, 1), (2, 0, 0), (2, 1, 0)]
MOCK_PATTERN = {
    "x": [10, 20, 30, 40, 50],
    "y": [100, 50, 75, 25, 60],
    "d_hkls": [2.5, 2.0, 1.8, 1.5, 1.3],
    "hkls": [[{"hkl": list(hkl), "multiplicity": 1}] for hkl in MOCK_HKLS],
}
NACL = rocksalt()


def test_xrd_plot_single_pattern() -> None:
    """A single pattern dict (pandas Series too) passes as one unlabeled pattern."""
    widget = mv.xrd_plot(MOCK_PATTERN, style="height: 300px")
    assert isinstance(widget, mv.widgets.XrdWidget)
    assert widget.style == "height: 300px"
    for key in ("x", "y", "d_hkls"):
        assert widget.patterns[key] == MOCK_PATTERN[key]
    assert widget.structures is None
    series_widget = mv.xrd_plot({key: pd.Series(MOCK_PATTERN[key]) for key in "xy"})
    np.testing.assert_array_equal(series_widget.patterns["y"], MOCK_PATTERN["y"])
    assert '"patterns"' in series_widget.to_json()


@pytest.mark.parametrize(
    ("wavelength", "radiation"), [(None, None), (0.7093, "xray"), ("MoKa1", None)]
)
def test_xrd_plot_single_structure(wavelength: Any, radiation: Any) -> None:
    """A lone structure goes unlabeled with the given wavelength and radiation."""
    widget = mv.xrd_plot(NACL, wavelength=wavelength, radiation=radiation)
    assert widget.patterns is None
    assert widget.structures == NACL
    assert (widget.wavelength, widget.radiation) == (wavelength, radiation)
    with pytest.raises(tl.TraitError, match="'radiation' trait"):
        mv.xrd_plot(NACL, radiation="gamma")  # ty: ignore[invalid-argument-type]
    for bad_kwargs, match, err_type in (
        (
            {"radiation": "neutron"},
            "radiation='neutron' needs a wavelength",
            ValueError,
        ),
        (
            {"radiation": "electron"},
            "radiation='electron' needs a wavelength",
            ValueError,
        ),
        # checked by the widget: MatterViz can't diffract with them
        ({"wavelength": -1.0}, "positive number of Å, got -1.0", tl.TraitError),
        ({"wavelength": 0}, "positive number of Å, got 0", tl.TraitError),
        ({"wavelength": float("inf")}, "non-finite float value: inf", tl.TraitError),
    ):
        with pytest.raises(err_type, match=match):
            mv.xrd_plot(NACL, **bad_kwargs)  # ty: ignore[invalid-argument-type]


@pytest.mark.parametrize("kind", ["pymatgen", "ase"])
def test_xrd_plot_structure_objects(
    kind: str, pmg_structures: tuple[Any, ...], ase_atoms: tuple[Any, ...]
) -> None:
    """Pymatgen and ASE structures sync as dicts labeled by position and formula."""
    objs = pmg_structures if kind == "pymatgen" else ase_atoms
    widget = mv.xrd_plot(dict(zip("ab", objs, strict=True)))
    assert list(widget.structures) == ["a", "b"]
    for label, obj in zip("ab", objs, strict=True):
        assert widget.structures[label] == structure_to_dict(obj)
    in_list = mv.xrd_plot(list(objs))
    assert in_list.patterns is None
    assert list(in_list.structures) == ["1 Si2", "2 Si2 Ru2 Pr2"]
    assert list(in_list.structures.values()) == list(widget.structures.values())


def test_xrd_plot_series() -> None:
    """A pd.Series is labeled by its index, structures and patterns split by kind."""
    widget = mv.xrd_plot(pd.Series([NACL, MOCK_PATTERN], index=[3, "mock"]))
    assert list(widget.structures) == ["3"]
    assert widget.structures["3"] == NACL
    assert list(widget.patterns) == ["mock"]


def test_xrd_plot_mapping() -> None:
    """Mappings keep label order per kind and pass patterns through."""
    patterns = OrderedDict(
        [
            ("Structure", NACL),
            ("Pattern", MOCK_PATTERN),
            ("Dict", {"x": [10, 20], "y": [100, 50]}),
            ("Zero", {"x": [10], "y": [0]}),
            ("Si", SI_STRUCTS[0]),
        ]
    )
    widget = mv.xrd_plot(patterns)
    assert list(widget.patterns) == ["Pattern", "Dict", "Zero"]
    assert list(widget.structures) == ["Structure", "Si"]
    assert widget.patterns["Dict"] == {"x": [10, 20], "y": [100, 50], "kind": "profile"}
    assert widget.patterns["Zero"]["y"] == [0]
    first_hkls = [peak[0]["hkl"] for peak in widget.patterns["Pattern"]["hkls"]]
    assert first_hkls == [list(hkl) for hkl in MOCK_HKLS]
    zero_and_structure = mv.xrd_plot({"zero": {"x": [10], "y": [0]}, "s": NACL})
    assert list(zero_and_structure.structures) == ["s"]
    widget = mv.xrd_plot({"x": MOCK_PATTERN, "y": NACL})
    assert (list(widget.patterns), list(widget.structures)) == (["x"], ["y"])
    assert widget.patterns["x"]["y"] == MOCK_PATTERN["y"]


@pytest.mark.parametrize(
    ("patterns", "err_type", "match"),
    [
        ({"x": [], "y": []}, ValueError, "No intensities found"),
        ({}, ValueError, "patterns must not be empty"),
        ([], ValueError, "Cannot plot empty set of structures"),
        ([MOCK_PATTERN], TypeError, "structure dicts need a .sites. list"),
        (  # molecules have no reciprocal lattice (XrdWidget rejects them too)
            {"H2": {"sites": NACL["sites"], "properties": {}}},
            tl.TraitError,
            r"XRD needs structures periodic along a, b and c, got \['H2'\]",
        ),
        ("invalid", TypeError, "'XRD Pattern': expected a structure"),
        ({"bad": "invalid"}, TypeError, "'bad': expected a structure"),
        *[
            ({"x": [10], "y": [val]}, *err)
            for val, err in [
                (0, (ValueError, "At least one diffraction intensity")),
                (-1, (ValueError, "must be finite and non-negative")),
                (None, (ValueError, "must be finite and non-negative")),
                (np.nan, (ValueError, "non-finite|must be finite")),
                (np.inf, (ValueError, "non-finite|must be finite")),
            ]
        ],
        (  # labels colliding as strings raise instead of dropping a pattern
            {1: MOCK_PATTERN, "1": MOCK_PATTERN},
            ValueError,
            "labels must be unique as strings",
        ),
        (
            pd.Series([MOCK_PATTERN] * 2, index=["a", "a"]),
            ValueError,
            r"labels must be unique as strings, got \['a', 'a'\]",
        ),
        (pd.Series([], dtype=object), ValueError, "patterns must not be empty"),
    ],
)
def test_xrd_plot_raises(patterns: Any, err_type: type[Exception], match: str) -> None:
    """Reject empty, unsupported, invalid-intensity and colliding-label inputs."""
    with pytest.raises(err_type, match=match):
        mv.xrd_plot(patterns)
