"""Coordination number bar plot widget computing CNs in the frontend."""

from __future__ import annotations

from typing import Any

from matterviz.utils import str_labels
from matterviz.widgets._normalize import structure_to_dict
from matterviz.widgets._schema_traits import CoordinationBarPlotTraits
from matterviz.widgets._traits import normalized_trait
from matterviz.widgets.base import MatterVizWidget


def labeled_structures(structures: Any) -> dict[str, Any] | None:
    """The bare structure dict or ``{label: dict}`` form MatterViz's structure
    plots take (sequences labeled ``Structure 1``, ...). Keys that stringify alike
    (e.g. 1 and "1") raise.
    """
    is_struct_dict = isinstance(structures, dict) and "sites" in structures
    if hasattr(structures, "items") and not is_struct_dict:  # dict, Series
        labeled = str_labels(dict(structures.items()))
        return {key: structure_to_dict(val) for key, val in labeled.items()}
    if isinstance(structures, (list, tuple)):
        return {
            f"Structure {idx}": structure_to_dict(struct)
            for idx, struct in enumerate(structures, start=1)
        }
    return structure_to_dict(structures)


def by_label(labeled: dict[str, Any] | None) -> dict[str, Any]:
    """``{label: structure dict}`` of ``labeled_structures`` output, a lone
    structure labeled "structure".
    """
    if labeled is not None and isinstance(labeled.get("sites"), list):
        return {"structure": labeled}
    return {} if labeled is None else labeled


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
