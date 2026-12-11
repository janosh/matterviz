"""Tests for element and formula counting."""

from __future__ import annotations

import math
import re
from typing import TYPE_CHECKING, get_args

import pandas as pd
import pytest

from matterviz.compositions import count_elements, count_formulas
from matterviz.formula import ELEMENTS, fractional_composition, parse_formula
from matterviz.typing import ElemCountMode
from tests.conftest import cubic_structure


if TYPE_CHECKING:
    from typing import Any

    from matterviz.typing import FormulaGroupBy


FE_P_O_COMPS = [{"Fe": 2, "O": 3}] * 5 + [{"Fe": 4, "P": 4, "O": 16}] * 3


@pytest.mark.parametrize(
    "inputs",
    [["Fe2 O3"] * 5 + ["Fe4 P4 O16"] * 3, FE_P_O_COMPS],
    ids=["strings", "dicts"],
)
@pytest.mark.parametrize(
    ("count_mode", "counts"),
    [
        ("composition", {"O": 63, "P": 12, "Fe": 22}),
        ("fractional_composition", {"O": 5, "P": 0.5, "Fe": 2.5}),
        ("reduced_composition", {"O": 27, "P": 3, "Fe": 13}),
        ("occurrence", {"O": 8, "P": 3, "Fe": 8}),
    ],
)
def test_count_elements(
    inputs: list[str] | list[dict[str, int]],
    count_mode: ElemCountMode,
    counts: dict[str, float],
) -> None:
    """Each mode counts strings and dicts alike: only their elements, by number."""
    series = count_elements(inputs, count_mode=count_mode)
    expected = pd.Series(counts, name="count", dtype=float)
    pd.testing.assert_series_equal(series, expected)  # exact, in atomic number order


@pytest.mark.parametrize(
    "count_mode",
    ["composition", "fractional_composition"],
)
def test_count_elements_exact_sums(count_mode: ElemCountMode) -> None:
    """Element sums over many formulas are exactly rounded (math.fsum)."""
    # Fe0.1O0.7 makes a running += or np.sum round differently than fsum in both modes
    formulas = ["LiFePO4", "Ba0.5Sr0.5TiO3", "Fe2O3", "NaCl", "Fe0.1O0.7"] * 251
    amounts: dict[str, list[float]] = {}
    for formula in formulas:
        comp = parse_formula(formula)
        if count_mode == "fractional_composition":
            comp = fractional_composition(comp)
        for elem, amt in comp.items():
            amounts.setdefault(elem, []).append(amt)
    expected = {elem: math.fsum(vals) for elem, vals in amounts.items()}
    counts = count_elements(formulas, count_mode=count_mode)
    assert counts.to_dict() == expected
    assert counts.dtype == float
    assert list(counts.index) == [elem for elem in ELEMENTS if elem in expected]


@pytest.mark.parametrize(
    ("values", "counts"),
    [
        (
            ["Fe2O3", {"Fe": 4, "P": 4, "O": 16}, "LiCoO2", {11: 1, 17: 1}],
            {"Li": 1, "O": 21, "Na": 1, "P": 4, "Cl": 1, "Fe": 6, "Co": 1},
        ),
        (
            [cubic_structure(3, ["Na", "Cl"], [[0] * 3, [0.5] * 3])] * 2 + ["NaCl"],
            {"Na": 3, "Cl": 3},
        ),
        (pd.Series(["Fe2O3", "FeO"], name="formula"), {"O": 4, "Fe": 3}),
        ((formula for formula in ("H2O", "H2")), {"H": 4, "O": 1}),  # any iterable
        ([], {}),
    ],
    ids=["mixed-input", "structures", "series", "generator", "empty"],
)
def test_count_elements_inputs(values: Any, counts: dict[str, float]) -> None:
    """Formulas, dicts (also keyed by atomic number) and structures count together."""
    expected = pd.Series(counts, name="count", dtype=float)
    pd.testing.assert_series_equal(count_elements(values), expected)


@pytest.mark.parametrize(
    ("values", "count_mode", "err_type", "match"),
    [
        (["Fe2O3"], "elements", ValueError, "must be one of ['composition', "),
        # a lone composition would count its characters or keys, not its elements
        *[
            (single, "composition", TypeError, f"got a single {type_name}. Wrap it")
            for single, type_name in [("Fe2O3", "str"), ({"Fe": 2, "O": 3}, "dict")]
        ],
        # element -> value maps (plot function input) are not compositions to count
        (pd.Series({"Fe": 2, "O": 3}), "composition", TypeError, "got int"),
        (["Fe2O3", "Zz2O"], "composition", ValueError, "Zz"),
    ],
)
def test_count_elements_raises(
    values: Any, count_mode: Any, err_type: type[Exception], match: str
) -> None:
    """Unknown modes, lone compositions, numbers and unknown elements raise."""
    with pytest.raises(err_type, match=re.escape(match)):
        count_elements(values, count_mode)


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        (
            ["Fe2O3", "Fe4O6", "FeO", "Li2O", "LiFeO2"],
            [("Fe-O", 3), ("Li-O", 1), ("Fe-Li-O", 1)],
        ),
        (  # sorted by arity before name
            ["Li2O", "Fe2O3", "NaCl", "C", "Li-Fe-O"],
            [("C", 1), ("Cl-Na", 1), ("Fe-O", 1), ("Li-O", 1), ("Fe-Li-O", 1)],
        ),
        (  # zero amounts don't count toward the chemical system
            ["Fe2O3", {"Fe": 4, "O": 6, "Li": 0}, "Fe-O", {"Fe": 1, "O": 1}, "H0FeO"],
            [("Fe-O", 5)],
        ),
    ],
    ids=["formulas", "arity-order", "mixed-input"],
)
def test_count_formulas_chem_sys(
    data: list[str | dict[str, int]], expected: list[tuple[str, int]]
) -> None:
    """Group formulas, chemical systems and compositions by sorted chemical system."""
    df_out = count_formulas(data)
    assert list(df_out.columns) == ["chem_sys", "count"]
    assert list(df_out.itertuples(index=False, name=None)) == expected


@pytest.mark.parametrize(
    ("data", "group_by", "error_match"),
    [
        ([], "chem_sys", "Empty input: data sequence is empty"),
        (["Fe2O3", "NotAFormula"], "chem_sys", "Invalid formula"),
        (["Fe-Zz"], "chem_sys", "Invalid elements in system"),
        (["CH3-"], "chem_sys", "Invalid formula: CH3-"),  # not a chemical system
        (["Fe0"], "chem_sys", "Invalid formula: Fe0"),  # no element left
        (["Fe2O3"], "invalid", "Invalid group_by="),
    ],
)
def test_count_formulas_raises(data: list, group_by: str, error_match: str) -> None:
    """Reject empty data, invalid formulas/elements and unknown group_by."""
    with pytest.raises(ValueError, match=error_match):
        count_formulas(data, group_by=group_by)  # ty: ignore[invalid-argument-type]


@pytest.mark.parametrize(
    ("group_by", "expected"),
    [
        ("formula", {"Fe2O3": 1, "Fe4O6": 1, "FeO": 1, "O3Fe2": 1}),
        ("reduced_formula", {"Fe2O3": 3, "FeO": 1}),
        ("chem_sys", {"Fe-O": 4}),
    ],
)
@pytest.mark.parametrize("as_comps", [False, True])
def test_count_formulas_grouping_modes(
    group_by: FormulaGroupBy, expected: dict[str, int], as_comps: bool
) -> None:
    """Formulas count as given, by reduced formula or by chemical system."""
    data = ["Fe2O3", "Fe4O6", "FeO", "O3Fe2"]
    df_out = count_formulas(
        [parse_formula(formula) for formula in data] if as_comps else data,
        group_by=group_by,
    )
    label_col = "chem_sys" if group_by == "chem_sys" else "formula"
    assert list(df_out.columns) == list(dict.fromkeys(["chem_sys", label_col, "count"]))
    if as_comps and group_by == "formula":  # dict formulas: amounts, canonical order
        expected = {"Fe2 O3": 2, "Fe4 O6": 1, "Fe1 O1": 1}
    assert dict(zip(df_out[label_col], df_out["count"], strict=True)) == expected


@pytest.mark.parametrize("count_mode", get_args(ElemCountMode))
@pytest.mark.parametrize(
    "comp", [{"Fe3+": 2, "O2-": 3}, "Fe2O3H0", {"Fe": 2, "O": 3, "Li": 0}]
)
def test_count_elements_equivalent_inputs(
    count_mode: ElemCountMode, comp: str | dict[str, float]
) -> None:
    """Charged species count as their elements, zero amounts not at all."""
    counts = count_elements([comp], count_mode=count_mode)
    pd.testing.assert_series_equal(counts, count_elements(["Fe2O3"], count_mode))
