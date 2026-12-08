"""Coordination number bar plot widget computing CNs in the frontend."""

from __future__ import annotations

from typing import Any

from matterviz.interop import check_periodic, is_structure_like
from matterviz.structures import normalize_structures
from matterviz.utils import str_labels
from matterviz.widgets._normalize import structure_to_dict
from matterviz.widgets._schema_traits import CoordinationBarPlotTraits
from matterviz.widgets._traits import normalized_trait
from matterviz.widgets.base import MatterVizWidget


def labeled_structures(structures: Any) -> dict[str, Any] | None:
    """The bare structure dict or ``{label: dict}`` form MatterViz's structure
    plots take (``normalize_structures`` with sequences labeled ``Structure 1``, ...,
    as MatterViz prefixes formulas itself). Empty inputs stay empty, a blank plot.
    Keys that stringify alike (e.g. 1 and "1") raise.
    """
    if structures is None or is_structure_like(structures):
        return structure_to_dict(structures)
    if hasattr(structures, "__len__") and len(structures) == 0:
        return {}
    labeled = normalize_structures(structures, seq_label="Structure {idx}")
    return {key: structure_to_dict(val) for key, val in str_labels(labeled).items()}


def by_label(labeled: dict[str, Any] | None) -> dict[str, Any]:
    """``{label: structure dict}`` of ``labeled_structures`` output, a lone
    structure labeled "structure".
    """
    if labeled is not None and isinstance(labeled.get("sites"), list):
        return {"structure": labeled}
    return {} if labeled is None else labeled


def periodic_structures(structures: Any, need: str) -> dict[str, Any] | None:
    """``labeled_structures``, raising TypeError for structures not periodic along
    a, b and c (see ``check_periodic``, ``need`` naming what requires it).
    """
    labeled = labeled_structures(structures)
    check_periodic(by_label(labeled), need)
    return labeled


class CoordinationBarPlotWidget(CoordinationBarPlotTraits, MatterVizWidget):
    """Histogram of site coordination numbers, bonded in the frontend.

    MatterViz bonds each structure across its periodic boundaries with a bonding
    ``strategy`` (``"electroneg_ratio"``, ``"explicit_only"``, ``"pair_cutoffs"``
    or a cutoff radius in Å) and counts each site's neighbors, unless
    ``coordination_nums`` gives precomputed per-site CNs (a list for one structure
    or ``{label: list}``). ``split_mode`` makes one series per element (summed over
    structures), per structure, or one for all sites (``"none"``).

    ``structures`` is one structure, a sequence of them or a ``{label:
    structure}`` mapping of pymatgen, ASE or phonopy structures or structure
    dicts.

    Examples:
        >>> import numpy as np
        >>> from matterviz.interop import make_structure
        >>> nacl = make_structure(np.eye(3) * 5.6, ["Na", "Cl"], [[0] * 3, [0.5] * 3])
        >>> import matterviz as mv
        >>> widget = mv.coordination_bar_plot({"NaCl": nacl}, split_mode="by_element")
    """

    # a structure dict or {label: structure dict}, converted on every assignment
    structures = normalized_trait(labeled_structures)

    _positional_traits = ("structures",)
