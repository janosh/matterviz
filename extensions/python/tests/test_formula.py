"""Tests for formula parsing and composition helpers."""

from __future__ import annotations

import json
import math
from typing import Any

import numpy as np
import pytest

from matterviz.data import TEST_FILES
from matterviz.formula import (
    ELEMENTS,
    chemical_system,
    composition_dict,
    formula,
    formula_html,
    fractional_composition,
    is_composition_like,
    parse_formula,
    parse_species_key,
    reduced_composition,
    reduced_formula,
    species_key,
)
from matterviz.interop import make_structure
from tests.conftest import SI2_STRUCT


with open(f"{TEST_FILES}/formula_vectors.json", encoding="utf-8") as file:
    # formulas parsed by matterviz's TS parse_formula (null where it throws), shared
    # with tests/vitest/composition/parse.test.ts
    FORMULA_VECTORS: dict[str, dict[str, float] | None] = json.load(file)
with open(f"{TEST_FILES}/formula_html_vectors.json", encoding="utf-8") as file:
    # formulas as matterviz's TS format_formula_html renders them, shared with
    # tests/vitest/composition/formula-markup.test.ts
    FORMULA_HTML_VECTORS: dict[str, str] = json.load(file)


@pytest.mark.parametrize(
    ("formula_str", "expected"),
    [
        *FORMULA_HTML_VECTORS.items(),
        # each phase of a multi-phase label, which TS's format_formula_html leaves plain
        ("La2NiO4 + NiO", "La<sub>2</sub>NiO<sub>4</sub> + NiO"),
        ("Fe3C  +  Fe^3+", "Fe<sub>3</sub>C  +  Fe<sup>3+</sup>"),
        # text is escaped, so any label embeds safely
        ("Fe<b>2 & O", "Fe&lt;b><sub>2</sub> &amp; O"),
        ("", ""),
    ],
)
def test_formula_html(formula_str: str, expected: str) -> None:
    """formula_html matches TS's format_formula_html and escapes text."""
    assert formula_html(formula_str) == expected


@pytest.mark.parametrize(("formula_str", "expected"), FORMULA_VECTORS.items())
def test_parse_formula_matches_ts(
    formula_str: str, expected: dict[str, float] | None
) -> None:
    """parse_formula matches TS exactly; empty formulas raise here."""
    if not expected:
        with pytest.raises(ValueError, match=r"\S"):
            parse_formula(formula_str)
        return
    composition = parse_formula(formula_str)
    assert list(composition.items()) == list(expected.items())
    assert all(type(amount) is float for amount in composition.values())


@pytest.mark.parametrize(
    ("obj", "expected"),
    [
        ("Fe2O3", {"Fe": 2, "O": 3}),
        ({"Fe": 2, "O": 3}, {"Fe": 2, "O": 3}),
        ({26: 1, "8": 2}, {"Fe": 1, "O": 2}),  # atomic numbers
        ({"Fe2+": 1, "Fe3+": 2, "O2-": 4}, {"Fe": 3, "O": 4}),  # species summed
        ({"Fe^2+": 1, "Fe[3+]": 1, "Fe²⁺": 1, "Na+": 1}, {"Fe": 3, "Na": 1}),
        ({np.int64(26): 1, np.uint8(8): 1}, {"Fe": 1, "O": 1}),  # numpy ints
        ({"Fe2O3": 1}, ValueError),  # a formula is not a species key
        ({"Fe+2": 1}, ValueError),  # sign-first charges, as in TS
        ({"٢٦": 1}, ValueError),  # non-ASCII digits
        ({True: 1}, ValueError),
        (SI2_STRUCT, {"Si": 2}),
        # summed partial occupancies rounded to 12 digits: 0.3, not 0.30000000000000004
        (
            make_structure(np.eye(3) * 3, [{"Fe": 0.1}, {"Fe": 0.2}], [[0] * 3] * 2),
            {"Fe": 0.3},
        ),
        ({"Li": -1, "O": 1}, ValueError),
        ({"Xx": 1}, ValueError),
        ({119: 1}, ValueError),
        ({"Fe": float("nan")}, ValueError),
        ({"Fe": "2"}, TypeError),  # no string or bool coercion, as in TS
        ({"Fe": True}, TypeError),
        ({"Fe": np.float32(0.5), "O": np.int64(1)}, {"Fe": 0.5, "O": 1}),
        ("H0O", {"O": 1}),  # zero amounts are absent elements, as in TS
        ({"Fe": 0, "O": 2, "H": 0.0}, {"O": 2}),
        ("H0", ValueError),  # no element left
        ({}, ValueError),
        (42, TypeError),
    ],
)
def test_composition_dict(
    obj: Any, expected: dict[str, float] | type[Exception]
) -> None:
    """Formulas, mappings and structures become {element: amount}; bad input raises."""
    if isinstance(expected, type):
        with pytest.raises(expected):
            composition_dict(obj)
    else:
        assert composition_dict(obj) == expected
    assert composition_dict({"Li": -1}, allow_negative=True) == {"Li": -1}
    # canonical species keys, as TS parse_species_composition gives them
    species = {"Fe^2+": 1, "Fe2+": 1, 26: 1, "Na+": 1, "Fe[2.5+]": 1, "O2-": 2}
    assert composition_dict(species, keep_species=True) == {
        "Fe2+": 2,
        "Fe": 1,
        "Na+": 1,
        "Fe2.5+": 1,
        "O2-": 2,
    }


@pytest.mark.parametrize(
    ("key", "expected"),
    [  # as matterviz's TS parse_species_key reads them
        ("Fe", ("Fe", None)),
        ("Fe2+", ("Fe", 2)),
        ("O2-", ("O", -2)),
        ("Na+", ("Na", 1)),
        ("Fe2.5+", ("Fe", 2.5)),
        ("Fe^3+", ("Fe", 3)),
        ("Fe[2-]", ("Fe", -2)),
        ("Fe²⁺", ("Fe", 2)),
        ("26", ("Fe", None)),  # atomic numbers
        (" 10 ", ("Ne", None)),
        ("0", ValueError),
        ("119", ValueError),
        ("Fe+2", ValueError),  # sign-first reads as two Fe+ in formulas
        ("Fe2O3", ValueError),
        ("Xx", ValueError),
    ],
)
def test_parse_species_key(
    key: str, expected: tuple[str, float | None] | type[Exception]
) -> None:
    """Species keys give (element, oxidation state) as in TS; others raise."""
    if isinstance(expected, type):
        with pytest.raises(
            expected, match="Invalid species, atomic number or element symbol"
        ):
            parse_species_key(key)
    else:
        assert parse_species_key(key) == expected


@pytest.mark.parametrize(
    ("oxidation_state", "key"),
    [
        (None, "Fe"),
        (1, "Fe+"),
        (-2, "Fe2-"),
        (np.float32(3), "Fe3+"),
        (2.5, "Fe2.5+"),
        (8 / 3, "Fe2.6666666666666665+"),  # was Fe2.66667+, merging close states
    ],
)
def test_species_key(oxidation_state: float | None, key: str) -> None:
    """Species keys use shortest round-trip digits like TS and parse back exactly."""
    assert species_key("Fe", oxidation_state) == key
    assert parse_species_key(key) == ("Fe", oxidation_state)


def test_composition_dict_pymatgen() -> None:
    """Pymatgen Compositions and Structures convert like their formulas."""
    pmg_core = pytest.importorskip("pymatgen.core")
    comp = pmg_core.Composition({"Fe2+": 2, "O2-": 3})
    assert is_composition_like(comp)
    assert composition_dict(comp) == {"Fe": 2, "O": 3}
    struct = pmg_core.Structure.from_dict(SI2_STRUCT)
    assert composition_dict(struct) == {"Si": 2}


@pytest.mark.parametrize(
    ("composition", "spaced", "reduced", "chem_sys"),
    [
        ({"Fe": 4, "O": 6}, "Fe4 O6", "Fe2O3", "Fe-O"),
        ({"Na": 1, "Cl": 1}, "Na1 Cl1", "NaCl", "Cl-Na"),
        ({"Fe": 0.5, "Ni": 1.5}, "Fe0.5 Ni1.5", "FeNi3", "Fe-Ni"),
        # spaced formulas keep insertion order, reduced ones sort by electronegativity
        ({"O": 2, "Si": 1}, "O2 Si1", "SiO2", "O-Si"),
        ({"O": 6, "Fe": 4}, "O6 Fe4", "Fe2O3", "Fe-O"),
        # irreducible ratio: amounts kept, zero amounts left out
        ({"Fe": 0, "O": 1e-5, "Na": 1}, "Fe0 O1e-05 Na1", "NaO1e-05", "Fe-Na-O"),
    ],
)
def test_formula_strings(
    composition: dict[str, float], spaced: str, reduced: str, chem_sys: str
) -> None:
    """Spaced, reduced and chemical-system strings of compositions."""
    assert formula(composition) == spaced
    assert reduced_formula(composition) == reduced
    assert chemical_system(composition) == chem_sys
    # a formula string names the same system, not its characters (was "2-3-F-O-e")
    if 0 not in composition.values():
        assert chemical_system(reduced) == chem_sys


@pytest.mark.parametrize(
    ("composition", "expected"),
    [
        ({"Fe": 4, "P": 4, "O": 16}, {"Fe": 1, "P": 1, "O": 4}),
        ({"Li": 0.5, "Na": 0.5, "Cl": 1}, {"Li": 1, "Na": 1, "Cl": 2}),
        ({"Fe": 0.01, "O": 0.99}, {"Fe": 1, "O": 99}),
        ({"Fe": 0.1 + 0.2, "O": 0.7}, {"Fe": 3, "O": 7}),  # float noise
        ({"H": 1e300, "O": 5e299}, {"H": 2, "O": 1}),  # no overflow
        ({"Fe": 0, "O": 2}, {"O": 1}),
        ({"Fe": 1e-5, "O": 1}, {"Fe": 1e-5, "O": 1}),  # finer than 1/10000
        ({"Fe": 1 / 3, "O": 0.7}, {"Fe": 10, "O": 21}),
        ({"Fe": math.pi, "O": 1}, {"Fe": math.pi, "O": 1}),  # no ratio within 1e-4
        ({"Fe": math.inf, "O": 1}, {"Fe": math.inf, "O": 1}),  # as TS, no NaN crash
        ({}, {}),
    ],
)
def test_reduced_composition(
    composition: dict[str, float], expected: dict[str, float]
) -> None:
    """Reduces compositions like matterviz's TS get_reduced_formula."""
    assert reduced_composition(composition) == expected


def test_fractional_composition() -> None:
    """Fractions sum to 1 and an all-zero composition raises."""
    assert fractional_composition({"Fe": 2, "O": 3}) == {"Fe": 0.4, "O": 0.6}
    with pytest.raises(ValueError, match="summing to 0"):
        fractional_composition({"Fe": 0})


def test_elements() -> None:
    """ELEMENTS lists all 118 symbols in atomic-number order."""
    assert (len(ELEMENTS), len(set(ELEMENTS))) == (118, 118)
    assert (ELEMENTS[0], ELEMENTS[25], ELEMENTS[-1]) == ("H", "Fe", "Og")
