"""Brillouin zone visualization widget for Jupyter notebooks."""

from __future__ import annotations

from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._traits import JsonBool


class BrillouinZoneWidget(schema.BrillouinZoneWidget):
    """MatterViz widget for visualizing Brillouin zones.

    Accepts a pymatgen Structure, ASE Atoms, PhonopyAtoms or structure dict (the BZ is
    computed by the matterviz frontend), or pre-computed ``bz_data`` with vertices,
    faces, and edges.

    Examples:
        From a structure dict (pymatgen Structure and ASE Atoms work the same way):
        >>> import numpy as np
        >>> import matterviz as mv
        >>> from matterviz.interop import make_structure
        >>> struct = make_structure(np.eye(3) * 4, ["Fe"], [[0, 0, 0]])
        >>> widget = mv.brillouin_zone(structure=struct, show_ibz=True)
    """

    # Shown by default on purpose (the component defaults to false)
    default_k_path = JsonBool(default_value=True).tag(sync=True)
