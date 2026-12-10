"""Brillouin zone visualization widget for Jupyter notebooks."""

from __future__ import annotations

import functools

from matterviz.widgets._normalize import normalize_plot_json, structure_to_dict
from matterviz.widgets._schema_traits import BrillouinZoneTraits
from matterviz.widgets._traits import JsonBool, normalized_trait
from matterviz.widgets.base import MatterVizWidget


class BrillouinZoneWidget(BrillouinZoneTraits, MatterVizWidget):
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

    # normalized on every assignment: structure objects to dicts, numpy to lists
    structure = normalized_trait(functools.partial(structure_to_dict, periodic=True))
    bz_data = normalized_trait(
        functools.partial(normalize_plot_json, label="BrillouinZone.bz_data")
    )
    # Shown by default on purpose (the component defaults to false)
    default_k_path = JsonBool(default_value=True).tag(sync=True)

    _positional_traits = ("structure", "bz_data")
