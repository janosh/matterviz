"""Coordination number distributions as MatterViz bar plot widgets."""

from __future__ import annotations

from typing import Any

from matterviz.interop import has_class, is_structure_dict
from matterviz.widgets._normalize import periodic_structures
from matterviz.widgets._schema_traits import CoordinationBarPlotWidget


# NearNeighbors moved from pymatgen.analysis to pymatgen.core in pymatgen 2025
_NEAR_NEIGHBORS = (
    "pymatgen.core.local_env.NearNeighbors",
    "pymatgen.analysis.local_env.NearNeighbors",
)


def coordination_bar_plot(
    structures: Any, *, strategy: Any = None, **kwargs: Any
) -> CoordinationBarPlotWidget:
    """Bar chart of how many sites have each coordination number (CN).

    This is CoordinationBarPlotWidget, which bonds the structures in the browser
    (the controls pane switches strategy and split mode live), with one addition: a
    pymatgen ``NearNeighbors`` strategy (e.g. ``CrystalNN()``) computes the CNs in
    Python and sends them as ``coordination_nums``.

    Args:
        structures: A single structure or a dict, sequence or pd.Series of
            pymatgen, ASE or phonopy structures or structure dicts.
        strategy (str | float | NearNeighbors): ``"electroneg_ratio"`` (MatterViz's
            default), ``"explicit_only"``, ``"pair_cutoffs"``, a cutoff radius in Å
            counting every neighbor within it, or a pymatgen NearNeighbors instance.
        **kwargs: CoordinationBarPlotWidget traits, e.g. ``split_mode``
            (``"by_element"`` default: one series per element summed over all
            structures, ``"by_structure"`` or ``"none"``: one series of all sites),
            ``element_colors`` (``{element: CSS color}``), ``annotate_bars`` (label
            by_element bars with their element symbol), ``mode`` (``"grouped"``
            default, ``"stacked"`` or ``"overlay"``), ``orientation``, ``x_axis``,
            ``y_axis``, ``legend``, ``css``.

    Returns:
        CoordinationBarPlotWidget: The coordination histogram.

    Raises:
        TypeError: For non-periodic structures with a NearNeighbors strategy.

    Examples:
        >>> import numpy as np
        >>> from pymatgen.analysis.local_env import CrystalNN
        >>> import matterviz as mv
        >>> from matterviz.interop import make_structure
        >>> cscl = make_structure(np.eye(3) * 4.1, ["Cs", "Cl"], [[0] * 3, [0.5] * 3])
        >>> mv.coordination_bar_plot(cscl, strategy=CrystalNN()).coordination_nums
        [8, 8]
    """
    if not has_class(strategy, *_NEAR_NEIGHBORS):
        return CoordinationBarPlotWidget(structures, strategy=strategy, **kwargs)
    from pymatgen.core import Structure

    def site_cns(struct_dict: dict[str, Any]) -> list[int]:
        """Each site's CN by the NearNeighbors strategy."""
        struct = Structure.from_dict(struct_dict)
        return [strategy.get_cn(struct, idx) for idx in range(len(struct))]

    # a bare structure dict or {label: structure dict}, coordination_nums likewise
    labeled = periodic_structures(structures, "NearNeighbors strategies need") or {}
    cns = (
        site_cns(labeled)
        if is_structure_dict(labeled)
        else {label: site_cns(struct) for label, struct in labeled.items()}
    )
    return CoordinationBarPlotWidget(labeled, coordination_nums=cns, **kwargs)
