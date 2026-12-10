"""Animated phonon eigenmodes beside their dispersion for Jupyter notebooks."""

from __future__ import annotations

from matterviz.widgets._schema_traits import PhononModeExplorerTraits
from matterviz.widgets.base import MatterVizWidget


class PhononModeExplorerWidget(PhononModeExplorerTraits, MatterVizWidget):
    """Explore phonon modes: pick a mode on the dispersion or spectrum and watch its
    atoms move in the structure.

    ``phonons`` is a dict ``{"modes": {...}, "spectrum"?: {...}}`` with the atoms,
    lattice, q-points (frequencies and eigenvectors) and path segments of MatterViz's
    ``PhononModeData``. ``selection`` (``{"qpoint_idx", "mode_idx"}``) syncs both ways.
    """

    _unread_base_traits = frozenset({"show_controls"})  # its panes carry their chrome
