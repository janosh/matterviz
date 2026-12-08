"""Count elements and formulas in compositions, formulas and structures."""

from __future__ import annotations

import functools
import itertools
import math
import re
from collections import defaultdict
from typing import TYPE_CHECKING

import pandas as pd
from pandas.api.types import is_numeric_dtype, is_string_dtype

from matterviz.enums import ElemCountMode
from matterviz.formula import (
    _ELECTRONEG_RANK,
    ELEMENTS,
    chemical_system,
    composition_dict,
    formula,
    fractional_composition,
    is_composition_like,
    reduced_composition,
    reduced_formula,
)
from matterviz.interop import is_structure_like
from matterviz.utils import check_unique_labels, element_symbols


if TYPE_CHECKING:
    from collections.abc import Sequence

    from matterviz.typing import (
        ElemCountModeLike,
        ElemValues,
        FormulaGroupBy,
        FormulaLike,
    )


def count_elements(
    values: ElemValues,
    count_mode: ElemCountModeLike = ElemCountMode.composition,
    exclude_elements: str | Sequence[str] = (),
    fill_value: float | None = None,
) -> pd.Series:
    """Count element occurrence in list of formula strings or dict-like compositions.

    If passed values are already a map from element symbol to counts, ensure the
    data is a pd.Series filled with "fill_value" for missing element.

    Precompute counts once to replot long formula lists quickly.

    Args:
        values (dict[str, int | float] | pd.Series | list[str]): Iterable of
            formula strings, compositions or structures, or map from element
            symbols to heatmap values.
        count_mode ('(element|fractional|reduced)_composition'):
            Only used when values is a list of composition strings/objects.
            - composition (default): Count elements in each composition as is,
                i.e. without reduction or normalization.
            - fractional_composition: Convert to normalized compositions in which the
                amounts of each species sum to one before counting.
                Example: Fe2 O3 -> Fe0.4 O0.6
            - reduced_composition: Convert to reduced compositions (smallest
                whole-number amounts with the same ratios) before counting.
                Example: Fe4 P4 O16 -> Fe P O4, Ba0.5 Sr0.5 Ti O3 -> Ba Sr Ti2 O6.
            - occurrence: Count the number of times each element occurs in a list of
                formulas irrespective of compositions. E.g. [Fe2 O3, Fe O, Fe4 P4 O16]
                counts to {Fe: 3, O: 3, P: 1}.
        exclude_elements (str | Sequence[str]): Element(s) to exclude from the count.
            Defaults to ().
        fill_value (float | None): Value to fill in for missing elements.
            Defaults to None for NaN.

    Returns:
        pd.Series: Map element symbols to heatmap values.
    """
    if count_mode not in set(ElemCountMode):
        valid_count_modes = [mode.value for mode in ElemCountMode]
        raise ValueError(f"Invalid {count_mode=}, must be one of {valid_count_modes}")
    srs = pd.Series(values)
    countable = (is_composition_like(val) or is_structure_like(val) for val in srs)

    if is_numeric_dtype(srs):
        pass  # already a map from element to value
    elif is_string_dtype(srs) or all(countable):
        # charged species (Fe3+) count as their elements in every mode
        comps = [composition_dict(comp, allow_negative=True) for comp in srs]
        if count_mode == "occurrence":
            srs = pd.Series(itertools.chain.from_iterable(comps)).value_counts()
        else:
            transform = {
                "fractional_composition": fractional_composition,
                "reduced_composition": reduced_composition,
            }.get(count_mode, dict)
            # collect each element's amounts and sum them with exactly rounded fsum
            # (faster than summing a wide DataFrame of mostly-NaN dict rows)
            elem_amounts: defaultdict[str, list[float]] = defaultdict(list)
            for comp in comps:
                for elem, amount in transform(comp).items():
                    elem_amounts[elem].append(amount)
            srs = pd.Series(
                {elem: math.fsum(amounts) for elem, amounts in elem_amounts.items()},
                dtype=float,
            )
    else:
        raise ValueError(
            "Expected values to be map from element symbols to heatmap values or "
            f"list of formulas, compositions or structures, got {values}"
        )

    try:  # integer keys (or their strings) are atomic numbers
        numbers = srs.index.astype(int)
    except (ValueError, TypeError):
        pass
    else:
        if (numbers != srs.index.astype(float)).any():
            raise ValueError(
                f"Atomic numbers must be integers, got: {srs.index.tolist()}"
            )
        if ((numbers < 1) | (numbers > 118)).any():
            raise ValueError(
                "element value keys were found to be integers and assumed to represent "
                f"atomic numbers, but values range from {numbers.min()} to "
                f"{numbers.max()}, expected range [1, 118]."
            )
        srs.index = numbers.map(element_symbols)

    check_unique_labels(srs, "element keys")  # reindex would fail on duplicates
    bad_symbols = srs.index.difference(ELEMENTS)
    if len(bad_symbols) > 0:
        raise ValueError(
            f"Unexpected element symbol(s): {', '.join(map(str, bad_symbols))}"
        )

    srs = srs.reindex(ELEMENTS, fill_value=fill_value).rename("count")
    excluded_elements = (
        [exclude_elements] if isinstance(exclude_elements, str) else [*exclude_elements]
    )
    if bad := [elem for elem in excluded_elements if elem not in srs]:
        raise ValueError(
            f"Unexpected symbol(s) {', '.join(bad)} in {excluded_elements=}"
        )
    return srs.drop(excluded_elements)


_CHEM_SYS_PATTERN = re.compile(r"[A-Z][a-z]?(-[A-Z][a-z]?)+")


def _system_and_formula(
    item: FormulaLike, group_by: FormulaGroupBy
) -> tuple[tuple[str, ...], str]:
    """Sorted element tuple and formula label of one count_formulas input item."""
    if isinstance(item, str) and _CHEM_SYS_PATTERN.fullmatch(item):  # e.g. "Fe-O"
        elems, label = item.split("-"), item
    else:
        try:
            comp = composition_dict(item)
        except ValueError as exc:
            raise ValueError(f"Invalid formula: {item}") from exc
        elems, label = chemical_system(comp).split("-"), str(item)
        if group_by == "reduced_formula":
            label = reduced_formula(comp)
        elif not isinstance(item, str):  # preserve original formula strings
            # electronegativity order, so {O: 3, Fe: 2} and {Fe: 2, O: 3} count as one
            order = sorted(comp, key=_ELECTRONEG_RANK.__getitem__)
            label = formula({elem: comp[elem] for elem in order})

    elems = sorted(set(elems))
    if not all(elem in ELEMENTS for elem in elems):
        raise ValueError(f"Invalid elements in system: {item}")
    return tuple(elems), label


def count_formulas(
    data: Sequence[FormulaLike],
    *,
    group_by: FormulaGroupBy = "chem_sys",
) -> pd.DataFrame:
    """Process chemical system data into a standardized DataFrame format.

    Used e.g. by chem_sys_hierarchy to preprocess input data.

    Args:
        data (Sequence[FormulaLike]): Chemical systems. Can be:
            - Chemical system strings like ["Fe-O", "Li-P-O"]
            - Formula strings like ["Fe2O3", "LiPO4"]
            - ``{element: amount}`` mappings or pymatgen Compositions
            - structure-like objects (pymatgen, ASE, phonopy, structure dicts)
        group_by ("formula" | "reduced_formula" | "chem_sys"): How to group formulas:
            - "formula": Each unique formula is counted separately.
            - "reduced_formula": Formulas are reduced to simplest ratios.
            - "chem_sys": All formulas with same elements are grouped.

    Returns:
        pd.DataFrame: DataFrame with columns for arity, chemical system, and optionally
        formula, sorted by arity and chemical system for consistent ordering.

    Raises:
        ValueError: If data is empty or contains invalid formulas/elements.
        TypeError: If data contains unsupported types.
    """
    valid_group_by = ("formula", "reduced_formula", "chem_sys")
    if group_by not in valid_group_by:
        raise ValueError(f"Invalid {group_by=}, must be one of {valid_group_by}")

    if len(data) == 0:
        raise ValueError("Empty input: data sequence is empty")

    arity_names = ("unary", "binary", "ternary", "quaternary", "quinary", "senary")
    arity_names += ("septenary", "octonary", "nonary", "denary")

    # repeated strings, the common case for large datasets, are parsed once
    parse_str = functools.cache(lambda item: _system_and_formula(item, group_by))
    df_systems = pd.DataFrame(
        [
            parse_str(item)
            if isinstance(item, str)
            else _system_and_formula(item, group_by)
            for item in data
        ],
        columns=pd.Index(["system", "formula"]),
    )
    df_systems["arity"] = df_systems["system"].map(len)
    df_systems["arity_name"] = df_systems["arity"].map(
        lambda n_elems: (
            arity_names[n_elems - 1]
            if n_elems <= len(arity_names)
            else f"{n_elems}-component"
        )
    )
    df_systems["chem_sys"] = df_systems["system"].str.join("-")

    formula_cols = ["formula"] if group_by != "chem_sys" else []
    group_cols = ["arity", "arity_name", "chem_sys", *formula_cols]
    df_counts = df_systems.value_counts(group_cols).reset_index()
    df_counts.columns = [*group_cols, "count"]
    return (
        df_counts.sort_values(["arity", "chem_sys", *formula_cols])
        .drop(columns="arity")
        .reset_index(drop=True)
    )
