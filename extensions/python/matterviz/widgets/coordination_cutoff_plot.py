"""Mean coordination number vs cutoff radius widget, computed in the frontend."""

from __future__ import annotations

import math
from typing import Any

from matterviz.widgets._schema_traits import CoordinationCutoffPlotTraits
from matterviz.widgets._traits import JsonInt, normalized_trait, validator
from matterviz.widgets.base import MatterVizWidget
from matterviz.widgets.coordination_bar_plot import labeled_structures


class CoordinationCutoffPlotWidget(CoordinationCutoffPlotTraits, MatterVizWidget):
    """Lines of each element's mean coordination number vs cutoff radius, from one
    neighbor search per structure in the frontend. Lines are colored by element
    (``element_colors`` overrides), dashed per structure.

    ``structures`` is one structure, a sequence of them or a ``{label:
    structure}`` mapping of pymatgen, ASE or phonopy structures or structure
    dicts. ``cutoff_range`` is ``[min, max]`` in Å, ``n_points`` the number of
    cutoffs across it (a positive integer).

    Examples:
        >>> import numpy as np
        >>> from matterviz.interop import make_structure
        >>> nacl = make_structure(np.eye(3) * 5.6, ["Na", "Cl"], [[0] * 3, [0.5] * 3])
        >>> from matterviz.widgets.coordination_cutoff_plot import (
        ...     CoordinationCutoffPlotWidget,
        ... )
        >>> widget = CoordinationCutoffPlotWidget(nacl, cutoff_range=[2, 4])
    """

    # a structure dict or {label: structure dict}, converted on every assignment
    structures = normalized_trait(labeled_structures)
    n_points = JsonInt(None, allow_none=True, min=1).tag(sync=True)

    @validator("cutoff_range")
    def _check_cutoff_range(self, proposal: dict[str, Any]) -> list[float] | None:
        """Require finite ``0 <= min <= max``."""
        if (cutoffs := proposal["value"]) is not None:
            min_cutoff, max_cutoff = cutoffs
            if not 0 <= min_cutoff <= max_cutoff < math.inf:
                raise ValueError(
                    f"cutoff_range must be finite 0 <= min <= max, got {cutoffs}"
                )
        return cutoffs

    _positional_traits = ("structures",)
