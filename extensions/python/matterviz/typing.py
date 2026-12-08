"""Type aliases for matterviz function inputs."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any, Literal

import pandas as pd


if TYPE_CHECKING:
    from matterviz.enums import ElemCountMode

# Structure-like inputs: pymatgen Structure/Molecule, ASE Atoms, PhonopyAtoms or
# pymatgen-layout structure dicts (with a "sites" list), recognized at runtime by
# matterviz.interop.is_structure_like.
type AnyStructure = Any
# phonon DOS: pymatgen PhononDos, phonopy TotalDos/Phonopy or DOS dicts
type AnyDos = Any
# formula strings, {element: amount} mappings or pymatgen Compositions
# (matterviz.formula.is_composition_like). FormulaLike adds chemical system strings
# ("Fe-O") and structures, as count_formulas takes them
type CompositionLike = str | Mapping[str, float] | Any
type FormulaLike = CompositionLike | AnyStructure

# ElemCountMode values, so callers can pass plain strings (count_mode="occurrence")
ElemCountModeName = Literal[
    "composition", "fractional_composition", "reduced_composition", "occurrence"
]
type ElemCountModeLike = ElemCountMode | ElemCountModeName

type ElemValues = (
    Mapping[str, int | float]
    | Mapping[int, int | float]
    | pd.Series
    | Sequence[CompositionLike]
)
FormulaGroupBy = Literal["formula", "reduced_formula", "chem_sys"]
