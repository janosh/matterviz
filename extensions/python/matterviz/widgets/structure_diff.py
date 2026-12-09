"""Structure comparison widget for Jupyter notebooks."""

from __future__ import annotations

import traitlets as tl

from matterviz.widgets._normalize import structure_to_dict
from matterviz.widgets._schema_traits import StructureDiffTraits
from matterviz.widgets._traits import normalized_trait, optional_trait
from matterviz.widgets.base import MatterVizWidget


class StructureDiffWidget(StructureDiffTraits, MatterVizWidget):
    """MatterViz widget comparing two geometries of the same structure, e.g.
    before and after relaxation: per-site displacement arrows from ``reference``
    to ``target``, RMSD, the largest displacement and lattice changes.

    Accepts pymatgen Structures/Molecules, ASE Atoms, PhonopyAtoms or
    structure dicts with the same composition and site count. Rigid drift is
    removed by default (``remove_drift=False`` keeps it), ``matching`` pairs sites
    by ``"index"``, ``"nearest"`` neighbor or ``"auto"``. These, ``show_ghost``,
    ``show_arrows`` and ``arrow_scale`` changed in the widget sync back.

    Examples:
        A rattled rocksalt cell against the ideal one:
        >>> import numpy as np
        >>> import matterviz as mv
        >>> from matterviz.interop import make_structure
        >>> def nacl(frac_coords: list) -> dict:
        ...     return make_structure(np.eye(3) * 4, ["Na", "Cl"], frac_coords)
        >>> ideal = nacl([[0, 0, 0], [0.5, 0.5, 0.5]])
        >>> rattled = nacl([[0.02, 0, 0], [0.5, 0.47, 0.5]])
        >>> widget = mv.structure_diff(ideal, rattled, arrow_scale=5)
    """

    _unread_base_traits = frozenset({"show_controls"})

    reference = normalized_trait(structure_to_dict)
    target = normalized_trait(structure_to_dict)
    hovered_site_idx = optional_trait(tl.Int, min=0)

    _positional_traits = ("reference", "target")
