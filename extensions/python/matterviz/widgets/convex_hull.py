"""Convex hull phase stability visualization widget for Jupyter notebooks."""

from __future__ import annotations

import traitlets as tl

from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._normalize import (
    normalize_convex_hull_entries,
    normalize_plot_json,
)
from matterviz.widgets._traits import normalized_trait


class ConvexHullWidget(schema.ConvexHullWidget):
    """MatterViz widget for visualizing convex hull phase stability diagrams.

    Supports binary, ternary, and quaternary convex hulls. Accepts a pymatgen
    PhaseDiagram, pymatgen entries (anything with ``composition`` and total
    ``energy``), or a list of entry dicts with a composition and ``energy`` (total,
    eV) or ``energy_per_atom``. MatterViz computes the hull, energies above it and
    stability in the browser.

    Examples:
        From a list of entry dicts:
        >>> import matterviz as mv
        >>> entries = [
        ...     {"composition": {"Li": 1}, "energy_per_atom": -1.9},
        ...     {"composition": {"O": 1}, "energy_per_atom": -4.9},
        ...     {"composition": {"Li": 2, "O": 1}, "energy_per_atom": -4.8},
        ...     {"composition": {"Li": 1, "O": 1}, "energy_per_atom": -4.2},
        ... ]
        >>> widget = mv.convex_hull(entries=entries, show_unstable_labels=True)

        A pymatgen ``PhaseDiagram`` or list of entries works the same way, e.g.
        ``mv.convex_hull(entries=PhaseDiagram(pmg_entries))``.
    """

    entries = normalized_trait(
        lambda value: normalize_plot_json(
            normalize_convex_hull_entries(value), "ConvexHull.entries"
        ),
        tl.List(),
    )
