"""Temperature-dependent isobaric ternary phase diagrams for Jupyter notebooks."""

from __future__ import annotations

import traitlets as tl

from matterviz.widgets._normalize import (
    normalize_convex_hull_entries,
    normalize_plot_json,
)
from matterviz.widgets._schema_traits import TernaryPhaseDiagramTraits
from matterviz.widgets._traits import normalized_trait
from matterviz.widgets.base import MatterVizWidget


class TernaryPhaseDiagramWidget(TernaryPhaseDiagramTraits, MatterVizWidget):
    """Compute and show a ternary phase diagram across temperatures from convex
    hull entries, with optional gas species at set partial pressures.

    Clicking a phase syncs ``selected_phase``; probing a composition syncs
    ``pinned_composition``.

    Examples:
        >>> import matterviz as mv
        >>> entries = [
        ...     {"composition": {"Li": 1}, "energy": -1.9},
        ...     {"composition": {"Fe": 1}, "energy": -8.3},
        ...     {"composition": {"O": 2}, "energy": -9.9},
        ...     {"composition": {"Li": 2, "O": 1}, "energy": -14.3},
        ... ]
        >>> widget = mv.ternary_phase_diagram(entries=entries, temperature=300)
    """

    # entries like the convex hull's (dicts, pymatgen entries or a PhaseDiagram)
    entries = normalized_trait(
        lambda value: normalize_plot_json(
            normalize_convex_hull_entries(value), "TernaryPhaseDiagram.entries"
        ),
        tl.List(),
    )
