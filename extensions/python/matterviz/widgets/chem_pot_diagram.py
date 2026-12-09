"""Chemical potential diagram widget for Jupyter notebooks."""

from __future__ import annotations

import traitlets as tl

from matterviz.widgets._normalize import (
    normalize_convex_hull_entries,
    normalize_plot_json,
)
from matterviz.widgets._schema_traits import ChemPotDiagramTraits
from matterviz.widgets._traits import normalized_trait, optional_trait
from matterviz.widgets.base import MatterVizWidget


class ChemPotDiagramWidget(ChemPotDiagramTraits, MatterVizWidget):
    """MatterViz widget for chemical potential diagrams.

    Visualizes thermodynamic stability regions in chemical potential space
    from phase diagram entry data.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.chem_pot_diagram(  # or PDEntry objects or a PhaseDiagram
        ...     entries=[
        ...         {"name": "Li2O", "energy": -14.3, "composition": {"Li": 2, "O": 1}},
        ...     ],
        ... )
    """

    _unread_base_traits = frozenset({"show_controls"})

    # the convex hull's entries (dicts, pymatgen entries or a PhaseDiagram), numpy
    # to lists
    entries = normalized_trait(
        lambda value: normalize_plot_json(
            normalize_convex_hull_entries(value), "ChemPotDiagram.entries"
        ),
        tl.List(),
    )
    width = optional_trait(tl.Int, min=1)
    height = optional_trait(tl.Int, min=1)

    _positional_traits = ("entries",)
