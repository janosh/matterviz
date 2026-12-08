"""Coordination number distributions as MatterViz bar plot widgets."""

from __future__ import annotations

import math
from numbers import Real
from typing import TYPE_CHECKING, Any, Literal, get_args

from matterviz.enums import LabelEnum
from matterviz.interop import has_class
from matterviz.structures import normalize_periodic_structures, normalize_structures
from matterviz.utils import str_labels
from matterviz.widgets.coordination_bar_plot import CoordinationBarPlotWidget


if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence

    import pandas as pd

    from matterviz.typing import AnyStructure


# MatterViz bonding strategy names or a cutoff radius in Å (computed in the
# browser), or a pymatgen NearNeighbors instance (computed in Python)
type CnStrategyName = Literal["electroneg_ratio", "explicit_only", "pair_cutoffs"]
type CnStrategy = CnStrategyName | float
_STRATEGY_NAMES = get_args(CnStrategyName.__value__)
# NearNeighbors moved from pymatgen.analysis to pymatgen.core in pymatgen 2025
_NEAR_NEIGHBORS = (
    "pymatgen.core.local_env.NearNeighbors",
    "pymatgen.analysis.local_env.NearNeighbors",
)

type _Structures = (
    AnyStructure | Mapping[str, AnyStructure] | Sequence[AnyStructure] | pd.Series
)


class CnSplitMode(LabelEnum):
    """How to split coordination number histograms into bar series. Values match
    MatterViz's CoordinationBarPlot ``split_mode``.
    """

    none = "none", "All sites"
    by_element = "by_element", "By element"
    by_structure = "by_structure", "By structure"


def coordination_bar_plot(
    structures: _Structures,
    *,
    strategy: CnStrategy | Any = "electroneg_ratio",
    split_mode: CnSplitMode | str = CnSplitMode.by_element,
    element_colors: Mapping[str, str] | None = None,
    annotate_bars: bool = False,
    **kwargs: Any,
) -> CoordinationBarPlotWidget:
    """Bar chart of how many sites have each coordination number (CN).

    A MatterViz bonding strategy name or cutoff radius bonds the structures in the
    browser, where the controls pane switches strategy and split mode live. A
    pymatgen ``NearNeighbors`` instance (e.g. ``CrystalNN()``) computes the CNs in
    Python instead and sends them as ``coordination_nums``.

    Args:
        structures (AnyStructure | dict[str, AnyStructure] | Sequence[AnyStructure]):
            A single structure or a dict, sequence or pd.Series of structures.
        strategy (str | float | NearNeighbors): ``"electroneg_ratio"`` (default),
            ``"explicit_only"``, ``"pair_cutoffs"``, a cutoff radius in Å counting
            every neighbor within it, or a pymatgen NearNeighbors instance.
        split_mode (CnSplitMode | str): Which bar series to draw:
            "by_element": one series per element, summed over all structures.
            "by_structure": one series per structure.
            "none": one series holding all sites of all structures.
        element_colors (dict[str, str]): ``{element: CSS color}`` overrides of the
            element colors of "by_element" bars.
        annotate_bars (bool): Label each non-empty bar with its element symbol.
            Only valid with split_mode="by_element".
        **kwargs: CoordinationBarPlotWidget traits, e.g. ``mode`` (``"grouped"``
            default, ``"stacked"`` or ``"overlay"``), ``orientation``, ``x_axis``,
            ``y_axis``, ``legend``, ``style``.

    Returns:
        CoordinationBarPlotWidget: The coordination histogram.

    Raises:
        ValueError: For annotate_bars without split_mode="by_element", an unknown
            strategy name or a negative or non-finite cutoff.
        TypeError: For strategies of other types, or non-periodic structures with a
            NearNeighbors strategy.
    """
    split_mode = CnSplitMode(split_mode)
    if annotate_bars and split_mode != CnSplitMode.by_element:
        raise ValueError(
            f"annotate_bars needs split_mode='by_element', got {split_mode.value!r}"
        )
    is_near_neighbors = has_class(strategy, *_NEAR_NEIGHBORS)
    is_cutoff = isinstance(strategy, Real) and not isinstance(strategy, bool)
    if not (is_near_neighbors or is_cutoff or strategy in _STRATEGY_NAMES):
        raise (ValueError if isinstance(strategy, str) else TypeError)(
            f"strategy must be one of {_STRATEGY_NAMES}, a cutoff radius in Å or a "
            f"pymatgen NearNeighbors instance, got {strategy!r}"
        )
    if is_cutoff and not 0 <= strategy < math.inf:
        raise ValueError(f"Cutoff must be a finite distance >= 0 Å, got {strategy}")
    # labeled even for one structure: coordination_nums records are keyed by label
    labeled = str_labels(
        normalize_periodic_structures(structures)
        if is_near_neighbors
        else normalize_structures(structures)
    )
    if is_near_neighbors:  # CNs of each site, computed by pymatgen
        from pymatgen.core import Structure

        near_neighbors: Any = strategy
        pmg_structs = {key: Structure.from_dict(val) for key, val in labeled.items()}
        cns = {
            key: [near_neighbors.get_cn(struct, idx) for idx in range(len(struct))]
            for key, struct in pmg_structs.items()
        }
        kwargs = {"coordination_nums": cns} | kwargs
    else:
        kwargs = {"strategy": strategy} | kwargs
    return CoordinationBarPlotWidget(
        labeled,
        split_mode=split_mode.value,
        element_colors=element_colors,
        annotate_bars=annotate_bars,
        **kwargs,
    )
