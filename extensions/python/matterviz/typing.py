"""Type aliases for matterviz function inputs."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal


# Structure-like inputs: pymatgen Structure/Molecule, ASE Atoms, PhonopyAtoms or
# pymatgen-layout structure dicts (with a "sites" list), recognized at runtime by
# matterviz.interop.is_structure_like.
type AnyStructure = Any
# formula strings, {element: amount} mappings or pymatgen Compositions
# (matterviz.formula.is_composition_like). FormulaLike adds chemical system strings
# ("Fe-O") and structures, as count_formulas takes them
type CompositionLike = str | Mapping[str, float] | Any
type FormulaLike = CompositionLike | AnyStructure

# how count_elements counts elements of compositions
ElemCountMode = Literal[
    "composition", "fractional_composition", "reduced_composition", "occurrence"
]
FormulaGroupBy = Literal["formula", "reduced_formula", "chem_sys"]
