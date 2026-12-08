"""Tests for labeled structure inputs and site helpers."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np
import pandas as pd
import pytest

from matterviz.data import disordered_demo_structures
from matterviz.interop import make_structure
from matterviz.structures import (
    normalize_periodic_structures,
    normalize_structures,
    site_symbols,
)
from tests.conftest import SI2_STRUCT, SI_STRUCTS


if TYPE_CHECKING:
    from collections.abc import Hashable
    from typing import Any


H2O = {
    "sites": [
        {"species": [{"element": elem, "occu": 1}], "xyz": xyz, "properties": {}}
        for elem, xyz in (("H", [0, 0, 0]), ("H", [0, 0, 1.5]), ("O", [0, 0, 0.75]))
    ]
}


@pytest.mark.parametrize(
    ("input_raw", "expected_keys"),
    [
        (SI_STRUCTS[0], ["Si2"]),
        (H2O, ["H2 O1"]),
        ([SI_STRUCTS[0], H2O], ["1 Si2", "2 H2 O1"]),  # 1-based index and formula
        ({"si": SI_STRUCTS[1], "h2o": H2O}, ["si", "h2o"]),
        (pd.Series([SI_STRUCTS[0]], index=["s"]), ["s"]),
        # a structure labeled "sites" isn't a structure dict's list of site dicts
        ({"sites": SI_STRUCTS[0], "bulk": H2O}, ["sites", "bulk"]),
        (np.array([SI_STRUCTS[0], H2O], dtype=object), ["1 Si2", "2 H2 O1"]),
        ((struct for struct in [SI_STRUCTS[0], H2O]), ["1 Si2", "2 H2 O1"]),
    ],
    ids=[
        *("structure", "molecule", "list", "dict", "series", "label_named_sites"),
        *("object_array", "generator"),
    ],
)
def test_normalize_structures(input_raw: Any, expected_keys: list[Hashable]) -> None:
    """Inputs key by formula, index or mapping key and become structure dicts."""
    struct_dicts = normalize_structures(input_raw)
    assert list(struct_dicts) == expected_keys
    assert all(isinstance(struct["sites"], list) for struct in struct_dicts.values())


def test_site_symbols() -> None:
    """Disordered sites give their majority symbol, vacant sites X."""
    vacant = make_structure(np.eye(3) * 3, [{}, "Fe"], [[0, 0, 0], [0.5] * 3])
    assert site_symbols(vacant) == ["X", "Fe"]
    hea = disordered_demo_structures["Fe₀.₅Ni₀.₃Cr₀.₂Al"]
    assert site_symbols(hea) == ["Fe", "Al"]


@pytest.mark.parametrize(
    ("invalid_input", "err_cls", "error_match"),
    [
        ("not a structure", TypeError, "Input must be a pymatgen Structure"),
        (12345, TypeError, "Input must be a pymatgen Structure"),
        ([SI_STRUCTS[0], "Si.cif"], TypeError, "Expected a pymatgen Structure"),
        ([], ValueError, "Cannot plot empty set of structures"),
        ({}, ValueError, "Cannot plot empty set of structures"),
        (
            pd.Series(SI_STRUCTS, index=["a", "a"]),
            ValueError,
            r"labels must be unique, got duplicates \['a'\]",
        ),
    ],
)
def test_normalize_structures_errors(
    invalid_input: Any, err_cls: type[Exception], error_match: str
) -> None:
    """Reject unsupported (file paths included) and empty inputs."""
    with pytest.raises(err_cls, match=error_match):
        normalize_structures(invalid_input)


def test_normalize_periodic_structures() -> None:
    """Molecules and slabs fail, crystals pass."""
    slab = make_structure(np.eye(3) * 4, ["Cu"], [[0, 0, 0]], pbc=(True, True, False))
    assert list(normalize_periodic_structures([SI2_STRUCT])) == ["1 Si2"]
    with pytest.raises(TypeError, match=r"periodic along a, b and c, got \['2 H2"):
        normalize_periodic_structures([SI2_STRUCT, H2O, slab])
