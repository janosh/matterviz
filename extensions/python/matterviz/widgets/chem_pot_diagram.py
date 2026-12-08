"""Chemical potential diagram widget for Jupyter notebooks."""

from __future__ import annotations

from typing import Any

import traitlets as tl

from matterviz.widgets._normalize import (
    _normalize_entry_compositions,
    normalize_plot_json,
)
from matterviz.widgets._schema_traits import ChemPotDiagramTraits
from matterviz.widgets._traits import normalized_trait, optional_trait
from matterviz.widgets.base import MatterVizWidget


class ChemPotDiagramWidget(ChemPotDiagramTraits, MatterVizWidget):
    """MatterViz widget for chemical potential diagrams.

    Visualizes thermodynamic stability regions in chemical potential space
    from phase diagram entry data.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.chem_pot_diagram(
        ...     entries=[
        ...         {"name": "Li2O", "energy": -14.3, "composition": {"Li": 2, "O": 1}},
        ...     ],
        ... )
    """

    _unread_base_traits = frozenset({"show_controls"})

    # formula string compositions parsed to dicts, numpy to lists
    entries = normalized_trait(
        lambda value: normalize_plot_json(
            _normalize_entry_compositions(value), "ChemPotDiagram.entries"
        ),
        tl.List(),
    )
    width = optional_trait(tl.Int, min=1)
    height = optional_trait(tl.Int, min=1)

    def __init__(
        self, entries: list[dict[str, Any]] | None = None, **kwargs: Any
    ) -> None:
        """Initialize a chemical potential diagram widget.

        Args:
            entries: Phase data entries with ``name``, ``energy``, and
                ``composition`` fields.
            **kwargs: Additional widget properties including ``config`` (dict
                for diagram settings), ``temperature`` (float, Kelvin) and
                ``width``/``height`` (px, the aspect ratio the diagram keeps as it fills
                the available width).
        """
        super().__init__(entries=[] if entries is None else entries, **kwargs)
