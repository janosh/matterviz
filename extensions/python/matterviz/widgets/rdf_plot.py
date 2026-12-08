"""Radial distribution function plot widget for Jupyter notebooks."""

from __future__ import annotations

from typing import Any

import traitlets as tl

from matterviz.interop import check_periodic
from matterviz.widgets._normalize import normalize_plot_json
from matterviz.widgets._schema_traits import RdfPlotTraits
from matterviz.widgets._traits import JsonInt, normalized_trait, validator
from matterviz.widgets.base import MatterVizWidget
from matterviz.widgets.coordination_bar_plot import by_label, labeled_structures


def rdf_structures(structures: Any) -> dict[str, Any] | None:
    """labeled_structures, rejecting what has no RDF: structures without sites or
    not periodic along a, b and c (no cell volume to normalize by).
    """
    labeled = labeled_structures(structures)
    struct_dicts = by_label(labeled)
    if bad := [key for key, val in struct_dicts.items() if not val["sites"]]:
        raise ValueError(f"RDF structures {bad} contain no sites")
    check_periodic(struct_dicts, "RDF needs")
    return labeled


def _rdf_patterns(patterns: Any) -> Any:
    """JSON-normalized RDF entries, each pattern's r and g_r of one length."""
    normalized = normalize_plot_json(patterns, "RdfPlot.patterns")
    for entry in normalized if isinstance(normalized, list) else [normalized]:
        pattern = entry.get("pattern", {}) if isinstance(entry, dict) else {}
        if len(pattern.get("r", [])) != len(pattern.get("g_r", [])):
            raise ValueError(
                f"RDF pattern {entry.get('label')!r} needs r and g_r of one length"
            )
    return normalized


class RdfPlotWidget(RdfPlotTraits, MatterVizWidget):
    """MatterViz widget for radial distribution function (RDF) plots.

    One curve per element pair of each structure (``mode="element_pairs"``, only the
    first 3 start visible) or one all-atom curve per structure (``mode="full"``),
    computed in the browser, where the controls pane changes cutoff and bins live
    and hovering a curve highlights its sites. Provide either ``structures`` or
    ``patterns``, not both.

    ``structures`` is a periodic structure (pymatgen, ASE, phonopy or structure
    dict), or a sequence (labeled ``Structure <n>``, after the formula MatterViz
    prefixes) or ``{label: structure}`` mapping of them. ``patterns`` is a
    keyword-only list of precomputed ``{label, pattern: {r, g_r}}`` dicts.
    ``cutoff`` (Å) defaults to twice the longest lattice vector, at most 15 Å.

    Examples:
        >>> import numpy as np
        >>> from matterviz.interop import make_structure
        >>> nacl = make_structure(np.eye(3) * 5.64, ["Na", "Cl"], [[0] * 3, [0.5] * 3])
        >>> import matterviz as mv
        >>> widget = mv.rdf_plot(nacl, cutoff=10)
    """

    patterns = normalized_trait(_rdf_patterns, tl.Union([tl.Dict(), tl.List()]))
    structures = normalized_trait(rdf_structures)
    n_bins = JsonInt(None, allow_none=True, min=1).tag(sync=True)

    _positional_traits = ("structures",)

    @validator("structures", "patterns")
    def _validate_one_source(self, proposal: tl.Bunch) -> Any:
        """Reject setting structures and patterns both, on construction and
        assignment, so the state (and its saved JSON) stays loadable. Inside
        ``hold_trait_notifications()`` this checks the final state, so swapping
        sources there works.
        """
        other = "patterns" if proposal["trait"].name == "structures" else "structures"
        if proposal["value"] is not None and getattr(self, other) is not None:
            raise ValueError(
                "RdfPlotWidget accepts either 'structures' (for on-the-fly RDF "
                "computation) or 'patterns' (pre-computed), not both."
            )
        return proposal["value"]

    @validator("cutoff")
    def _validate_cutoff(self, proposal: tl.Bunch) -> float | None:
        """Reject non-positive cutoffs, which leave no radial range to bin."""
        if proposal["value"] is not None and proposal["value"] <= 0:
            raise ValueError(
                f"RdfPlotWidget cutoff must be > 0, got {proposal['value']}"
            )
        return proposal["value"]
