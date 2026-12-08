"""Space group sunburst widget for Jupyter notebooks."""

from __future__ import annotations

from matterviz.widgets._schema_traits import SpacegroupSunburstTraits
from matterviz.widgets._traits import HierarchyPlotTraits, normalized_trait
from matterviz.widgets.base import MatterVizWidget
from matterviz.widgets.spacegroup_bar import periodic_structures, spacegroup_counts


class SpacegroupSunburstWidget(
    HierarchyPlotTraits, SpacegroupSunburstTraits, MatterVizWidget
):
    """Space group counts with crystal systems as the inner ring.

    ``data`` and ``structures`` take what ``SpacegroupBarPlotWidget`` takes: space
    group numbers, Hermann-Mauguin symbols or ``{spacegroup: count}`` mappings, and
    structures whose space groups MatterViz finds in the browser. ``max_children``
    keeps the N most frequent space groups per crystal system, bucketing the rest
    into a clickable "Other" (crystal systems never fold). Labels show counts by
    default (``label_text="label+value"``).

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.spacegroup_sunburst([225, 225, 194, "P6_3/mmc"])
    """

    data = normalized_trait(spacegroup_counts)  # into {"<spelling>": count}
    structures = normalized_trait(periodic_structures)

    _positional_traits = ("data",)
