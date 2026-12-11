"""Chemical potential diagram widget for Jupyter notebooks."""

from __future__ import annotations

import traitlets as tl

from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._normalize import (
    normalize_convex_hull_entries,
    normalize_plot_json,
)
from matterviz.widgets._traits import normalized_trait


class ChemPotDiagramWidget(schema.ChemPotDiagramWidget):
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

    # the convex hull's entries (dicts, pymatgen entries or a PhaseDiagram), numpy
    # to lists
    entries = normalized_trait(
        lambda value: normalize_plot_json(
            normalize_convex_hull_entries(value), "ChemPotDiagram.entries"
        ),
        tl.List(),
    )
