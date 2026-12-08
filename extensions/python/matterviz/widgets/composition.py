"""Composition visualization widget for Jupyter notebooks."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING

from matterviz.widgets._schema_traits import CompositionTraits
from matterviz.widgets._traits import normalized_trait
from matterviz.widgets.base import MatterVizWidget


if TYPE_CHECKING:
    from matterviz.typing import FormulaLike


def _composition_dict(composition: FormulaLike) -> dict[str, float]:
    """``{element or species: amount}`` of a formula, mapping, Composition or
    structure. Mappings (and structures' compositions) keep oxidation states as
    canonical species keys (``"Fe2+"``, from pymatgen ``Species`` too), summing
    keys that name the same species; formula strings sum them per element. Zero
    amounts are dropped.
    """
    from matterviz.formula import composition_dict

    if isinstance(species_comp := getattr(composition, "composition", None), Mapping):
        composition = species_comp  # pymatgen structures with Species sites
    # MatterViz draws no segment for a negative amount, so reject them
    amounts = composition_dict(composition, keep_species=True)
    return {key: amount for key, amount in amounts.items() if amount != 0}


class CompositionWidget(CompositionTraits, MatterVizWidget):
    """MatterViz widget for visualizing compositions in Python notebooks.

    ``composition`` is a formula, ``{element: amount}`` dict, pymatgen
    Composition, or structure (no negative amounts). Mappings and
    pymatgen structures with oxidation states (``"Fe2+"`` keys, ``Species``)
    keep them: Fe2+ and Fe3+ show as separate segments colored by Fe. Formula
    strings sum them per element.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.composition("Fe2O3", mode="bar", show_percentages=True)
    """

    _unread_base_traits = frozenset({"show_controls"})

    composition = normalized_trait(_composition_dict)  # on every assignment
    # Visualization options

    _positional_traits = ("composition",)
