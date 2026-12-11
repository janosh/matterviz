"""Count elements and formulas in compositions, formulas and structures."""

from __future__ import annotations

import functools
import math
import re
from collections import defaultdict
from typing import TYPE_CHECKING, get_args

import pandas as pd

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
from matterviz.typing import ElemCountMode


if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from matterviz.typing import (
        AnyStructure,
        CompositionLike,
        FormulaGroupBy,
        FormulaLike,
    )


def count_elements(
    compositions: Iterable[CompositionLike | AnyStructure],
    count_mode: ElemCountMode = "composition",
) -> pd.Series:
    """Total amount of each element in formulas, compositions or structures.

    The counts feed element plots, e.g. ``mv.periodic_table(mv.count_elements(...))``
    or ``mv.elements_hist(mv.count_elements(...))``. Count long lists once and reuse
    the result.

    Args:
        compositions (Iterable[str | dict | Composition | structure]): Formula
            strings, ``{element: amount}`` mappings, pymatgen Compositions or
            structures. Charged species (Fe3+) count as their elements.
        count_mode (ElemCountMode): What each composition adds to its elements'
            counts:
            - composition (default): its amounts as they are.
            - fractional_composition: its amounts normalized to sum to 1,
                e.g. Fe2 O3 -> Fe0.4 O0.6.
            - reduced_composition: the smallest whole-number amounts with the same
                ratios, e.g. Fe4 P4 O16 -> Fe P O4, Ba0.5 Sr0.5 Ti O3 -> Ba Sr Ti2 O6.
            - occurrence: 1 per element, so [Fe2 O3, Fe O, Fe4 P4 O16] counts to
                {Fe: 3, O: 3, P: 1}.

    Returns:
        pd.Series: Counts named "count" by element symbol in order of atomic number.
        Elements in none of the compositions are absent (reindex to fill them:
        ``counts.reindex(mv.formula.ELEMENTS, fill_value=0)``).

    Raises:
        ValueError: For an unknown count_mode or an invalid composition.
        TypeError: For a single composition or structure (wrap it in a list) or
            items that are neither.

    Examples:
        >>> import matterviz as mv
        >>> mv.count_elements(["Fe2O3", "FeO"]).to_dict()
        {'O': 4.0, 'Fe': 3.0}
        >>> mv.count_elements(["Fe2O3", "FeO"], "occurrence").to_dict()
        {'O': 2.0, 'Fe': 2.0}
    """
    if count_mode not in get_args(ElemCountMode):
        raise ValueError(
            f"Invalid {count_mode=}, must be one of {list(get_args(ElemCountMode))}"
        )
    if is_composition_like(compositions) or is_structure_like(compositions):
        raise TypeError(  # iterating would count its characters, keys or sites
            "count_elements takes a list of compositions, got a single "
            f"{type(compositions).__name__}. Wrap it in a list."
        )
    transform = {
        "fractional_composition": fractional_composition,
        "reduced_composition": reduced_composition,
    }.get(count_mode, dict)
    elem_amounts: defaultdict[str, list[float]] = defaultdict(list)
    for comp in compositions:
        # charged species (Fe3+) count as their elements in every mode
        comp_dict = composition_dict(comp, allow_negative=True)
        for elem, amount in transform(comp_dict).items():
            elem_amounts[elem].append(amount)
    # exactly rounded sums (math.fsum), independent of the order of compositions
    total = len if count_mode == "occurrence" else math.fsum
    counts = {
        elem: total(elem_amounts[elem]) for elem in ELEMENTS if elem in elem_amounts
    }
    return pd.Series(counts, name="count", dtype=float)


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
    """Count chemical systems, and optionally the formulas within each.

    Args:
        data (Sequence[FormulaLike]): Chemical system strings like "Fe-O", formula
            strings like "Fe2O3", ``{element: amount}`` mappings, pymatgen
            Compositions or structure-like objects (pymatgen, ASE, phonopy, dicts).
        group_by ("formula" | "reduced_formula" | "chem_sys"): Count each distinct
            formula, each reduced formula, or only the chemical systems.

    Returns:
        pd.DataFrame: Columns ``chem_sys`` (alphabetical elements joined by "-"),
        ``formula`` (unless group_by="chem_sys") and ``count``, sorted by number of
        elements, then chemical system and formula.

    Raises:
        ValueError: If data is empty or contains invalid formulas/elements.
        TypeError: If data contains unsupported types.

    Examples:
        >>> count_formulas(["Fe2O3", "FeO", "Fe-O", "Li"]).to_dict("records")
        [{'chem_sys': 'Li', 'count': 1}, {'chem_sys': 'Fe-O', 'count': 3}]
    """
    valid_group_by = ("formula", "reduced_formula", "chem_sys")
    if group_by not in valid_group_by:
        raise ValueError(f"Invalid {group_by=}, must be one of {valid_group_by}")

    if len(data) == 0:
        raise ValueError("Empty input: data sequence is empty")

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
    df_systems["chem_sys"] = df_systems["system"].str.join("-")

    group_cols = ["arity", "chem_sys", *(["formula"] if group_by != "chem_sys" else [])]
    df_counts = df_systems.value_counts(group_cols).reset_index()
    return (
        df_counts.sort_values(group_cols).drop(columns="arity").reset_index(drop=True)
    )
