"""Pourbaix diagram widget for Jupyter notebooks."""

from __future__ import annotations

import functools

import traitlets as tl

from matterviz.widgets._normalize import normalize_plot_json
from matterviz.widgets._schema_traits import PourbaixDiagramTraits
from matterviz.widgets._traits import normalized_trait
from matterviz.widgets.base import MatterVizWidget


class PourbaixDiagramWidget(PourbaixDiagramTraits, MatterVizWidget):
    """MatterViz widget for Pourbaix (potential-pH) diagrams of one or two metals.

    ``entries`` takes MatterViz entries (``{"formula": "Zn^2+", "energy": -1.52}``,
    ΔfG° in eV per formula unit) or pymatgen's: a ``PourbaixDiagram`` or a list of
    ``PourbaixEntry``, ``IonEntry`` or ``ComputedEntry`` (as from MPRester's
    ``get_pourbaix_entries``), as objects or ``as_dict()`` dicts. The frontend
    imports those with pymatgen's water energy, solid filtering and, for a
    ``PourbaixDiagram``, its ``comp_dict`` and ``conc_dict``; traits set here
    (``water_energy``, ``composition``, ``log_conc``, ``element_log_conc``) win.
    ``log_conc``, ``composition``, ``temperature``, ``show_water_lines``,
    ``show_labels`` and ``heatmap_formula`` changed in the widget sync back, and
    ``hover_info`` holds the domain under the pointer (``label``, ``species`` with
    their ``formula``, ``aqueous`` and ``weight``, and ``metal_fractions``; None
    off the diagram), updated when the pointer crosses into another domain.

    Examples:
        From MatterViz entries for zinc:
        >>> import matterviz as mv
        >>> entries = [
        ...     {"formula": "Zn", "energy": 0},
        ...     {"formula": "ZnO", "energy": -3.322},
        ...     {"formula": "Zn^2+", "energy": -1.524},
        ...     {"formula": "HZnO2^-", "energy": -4.809},
        ...     {"formula": "ZnO2^2-", "energy": -3.982},
        ... ]
        >>> widget = mv.pourbaix_diagram(entries, log_conc=-4)

        From pymatgen, e.g.
        ``mv.pourbaix_diagram(MPRester().get_pourbaix_entries(["Zn"]))``.
    """

    # pymatgen objects (at any depth) as their as_dict(), numpy to lists
    entries = normalized_trait(
        functools.partial(normalize_plot_json, label="PourbaixDiagram.entries"),
        tl.Union([tl.Dict(), tl.List()]),
    )

    _positional_traits = ("entries",)
