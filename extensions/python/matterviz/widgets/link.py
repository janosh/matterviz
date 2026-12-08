"""Reactively link a shared selection index across MatterViz widgets.

Trajectory steps and scatter selections update every linked widget, including
structure viewers backed by a frame sequence and periodic tables (which highlight
the selected structure's elements and, when clicked, dim scatter points lacking them).

Example:
    >>> import numpy as np
    >>> import matterviz as mv
    >>> from matterviz.interop import make_structure
    >>> frames = [
    ...     make_structure(np.eye(3) * a_len, ["Cu"], [[0, 0, 0]])
    ...     for a_len in (2.5, 2.6)
    ... ]
    >>> steps, energies = [0, 1], [-3.2, -3.5]
    >>> scatter = mv.scatter_plot(series=[{"x": steps, "y": energies}])
    >>> structure = mv.structure(structure=frames[0])
    >>> link = mv.widgets.link_selection(scatter, structure, structures=frames)
    >>> # clicking a scatter point now shows the matching frame in `structure`
    >>> link.unlink()  # stop syncing
"""

from __future__ import annotations

import warnings
from typing import TYPE_CHECKING, Any

from matterviz.interop import structure_composition, structure_dict
from matterviz.widgets.periodic_table import PeriodicTableWidget
from matterviz.widgets.scatter_plot import ScatterPlotWidget
from matterviz.widgets.structure import StructureWidget
from matterviz.widgets.trajectory import TrajectoryWidget, n_frames


if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from matterviz.widgets.base import MatterVizWidget


_LINKABLE = (TrajectoryWidget, ScatterPlotWidget, StructureWidget, PeriodicTableWidget)


class WidgetLink:
    """Keep a shared selection index in sync across linked MatterViz widgets.

    Each supported widget contributes a source (interaction it reports), a sink
    (how it reflects the shared index), or both:

    - ``TrajectoryWidget``: source + sink via ``current_step_idx``.
    - ``ScatterPlotWidget``: source via ``active_point`` (clicked point index),
      sink via ``selected_point`` (highlight).
    - ``StructureWidget``: sink only -- its ``structure`` is set to
      ``structures[index]`` (requires ``structures``).
    - ``PeriodicTableWidget``: sink via ``active_elements`` (elements of
      ``structures[index]``); clicking tiles sets every scatter's ``highlighted_ids``
      to the indices of structures containing all clicked elements, dimming the
      rest (needs ``point_ids`` = structure indices in the scatter series).

    Re-entrancy is guarded so a sink update never echoes back into a new
    broadcast, and traitlets' own no-op-on-unchanged behavior prevents loops.
    """

    def __init__(
        self,
        widgets: Sequence[MatterVizWidget],
        *,
        structures: Iterable[Any] | None = None,
        series_idx: int = 0,
    ) -> None:
        """Link the given widgets on a shared selection index.

        Args:
            widgets: Widgets to keep in sync (need at least two distinct ones,
                repeats are linked once).
            structures: Ordered structures indexed by the shared selection index.
                Required if any widget is a ``StructureWidget`` (its ``structure``
                is set to ``structures[index]`` on every change) or a
                ``PeriodicTableWidget``.
            series_idx: Series whose point indices are selection indices: written
                into ``ScatterPlotWidget`` sinks (``selected_point``), and the only
                series whose clicks broadcast. Defaults to 0 (the first series).

        Raises:
            ValueError: If fewer than two distinct widgets are given, or a
                ``StructureWidget`` or ``PeriodicTableWidget`` is included without
                ``structures``.
        """
        # a repeated widget would register its observer once but be unobserved twice
        unique_widgets = list({id(widget): widget for widget in widgets}.values())
        if len(unique_widgets) < 2:
            raise ValueError(
                f"link_selection needs at least 2 distinct widgets, got "
                f"{len(unique_widgets)}"
            )

        unsupported = [
            widget for widget in widgets if not isinstance(widget, _LINKABLE)
        ]
        if unsupported:
            kinds = ", ".join(sorted({type(widget).__name__ for widget in unsupported}))
            supported = ", ".join(cls.__name__ for cls in _LINKABLE)
            raise TypeError(
                f"link_selection got unsupported widget type(s): {kinds}. "
                f"Supported: {supported}."
            )

        self.widgets = unique_widgets
        self._structures = None if structures is None else list(structures)
        self._series_idx = series_idx
        self._syncing = False
        self._observers: list[tuple[Any, Any, str]] = []

        # structures back StructureWidget/PeriodicTableWidget sinks; an empty/None
        # list can't (every index is out of range), so fail early.
        if not self._structures and any(
            isinstance(widget, (StructureWidget, PeriodicTableWidget))
            for widget in self.widgets
        ):
            raise ValueError(
                "link_selection requires non-empty `structures` when a "
                "StructureWidget or PeriodicTableWidget is linked."
            )
        # element symbols per structure, for periodic table highlights and filtering
        self._elements: list[set[str]] = []
        # per periodic table (by id), the elements the last index broadcast showed
        self._shown_elements: dict[int, set[str]] = {}
        if any(isinstance(widget, PeriodicTableWidget) for widget in self.widgets):
            self._elements = list(map(_element_symbols, self._structures or ()))
            # tile clicks dim scatter points by id, and points without one never dim
            for widget in self.widgets:
                if isinstance(widget, ScatterPlotWidget) and not all(
                    "point_ids" in entry or "point_ids" in entry.get("arrays", {})
                    for entry in widget.series or ()
                ):
                    raise ValueError(
                        "link_selection with a PeriodicTableWidget needs every "
                        "scatter series to carry point_ids (structure indices)"
                    )

        sources = {
            TrajectoryWidget: (self._on_trajectory, "current_step_idx"),
            ScatterPlotWidget: (self._on_scatter, "active_point"),
            PeriodicTableWidget: (self._on_ptable, "active_elements"),
        }
        for widget in self.widgets:
            for cls, (handler, trait_name) in sources.items():
                if isinstance(widget, cls):
                    widget.observe(handler, names=trait_name)
                    self._observers.append((widget, handler, trait_name))

        # initial sync so all sinks reflect the starting index (a trajectory's
        # current step if present, else 0)
        initial = next(
            (
                int(widget.current_step_idx)
                for widget in self.widgets
                if isinstance(widget, TrajectoryWidget)
            ),
            0,
        )
        self._broadcast(initial)

    def _on_trajectory(self, change: dict[str, Any]) -> None:
        """Broadcast a trajectory step change to the other widgets."""
        self._broadcast(int(change["new"]))

    def _on_scatter(self, change: dict[str, Any]) -> None:
        """Broadcast a scatter point click to the other widgets.

        Only ``point_idx`` drives selection; ``active_point``'s ``event_id`` (which
        makes repeated identical clicks distinct trait values) is ignored here.
        Clicks on series other than ``series_idx`` are ignored: their point indices
        don't index ``structures``.
        """
        point = change["new"]
        if not point or point.get("point_idx") is None:
            return
        if point.get("series_idx", self._series_idx) != self._series_idx:
            return
        self._broadcast(int(point["point_idx"]))

    def _on_ptable(self, change: dict[str, Any]) -> None:
        """Dim scatter points whose structure lacks any clicked element (none: undim).

        Ignores ``active_elements`` writes made by this link's own index broadcast.
        The first click after one toggles a tile relative to the broadcast elements,
        so the filter is just the toggled symbol(s), written back to the table.
        """
        if self._syncing:
            return
        selected: set[str] = set(change["new"] or ())
        shown = self._shown_elements.pop(id(change["owner"]), None)
        if shown is not None:  # [] after one shown element: that one was clicked
            selected ^= shown
            self._syncing = True
            try:
                change["owner"].active_elements = sorted(selected)
            finally:
                self._syncing = False
        ids = [idx for idx, elems in enumerate(self._elements) if selected <= elems]
        for widget in self.widgets:
            if isinstance(widget, ScatterPlotWidget):
                widget.highlighted_ids = ids if selected else None

    def _broadcast(self, index: int) -> None:
        """Update every sink, including the source's highlight, without re-entry."""
        if self._syncing:
            return
        self._syncing = True
        try:
            for widget in self.widgets:
                self._apply(widget, index)
        finally:
            self._syncing = False

    def _apply(self, widget: Any, index: int) -> None:
        """Reflect the shared ``index`` in a single widget (its sink). An index
        beyond a trajectory's frames leaves its step unchanged (warning), one beyond
        the scatter series' points clears its highlight.
        """
        if isinstance(widget, TrajectoryWidget):
            n_steps = n_frames(widget.trajectory)
            if n_steps is None or 0 <= index < n_steps:
                widget.current_step_idx = index
            else:
                warnings.warn(
                    f"link_selection: {index=} out of range for {n_steps} trajectory "
                    "frames; TrajectoryWidget not updated.",
                    stacklevel=2,
                )
        elif isinstance(widget, ScatterPlotWidget):
            point = {"series_idx": self._series_idx, "point_idx": index}
            widget.selected_point = None if widget._point_error(point) else point
            if self._elements:  # the table now shows this structure, not a filter
                widget.highlighted_ids = None
        elif isinstance(widget, StructureWidget) and self._structures is not None:
            if 0 <= index < len(self._structures):
                widget.structure = self._structures[index]
            else:
                n_structs = len(self._structures)
                warnings.warn(
                    f"link_selection: {index=} out of range for {n_structs} structures;"
                    " StructureWidget not updated.",
                    stacklevel=2,
                )
        elif isinstance(widget, PeriodicTableWidget) and 0 <= index < len(
            self._elements
        ):
            self._shown_elements[id(widget)] = self._elements[index]
            widget.active_elements = sorted(self._elements[index])

    def unlink(self) -> None:
        """Remove all observers, stopping further synchronization."""
        for widget, handler, trait_name in self._observers:
            widget.unobserve(handler, names=trait_name)
        self._observers.clear()


def _element_symbols(structure: Any) -> set[str]:
    """Element symbols of one structure-like object or structure dict (none for
    ``None``).
    """
    if structure is None:
        return set()
    return set(structure_composition(structure_dict(structure)))


def link_selection(
    *widgets: MatterVizWidget,
    structures: Iterable[Any] | None = None,
    series_idx: int = 0,
) -> WidgetLink:
    """Two-way link a shared selection index across MatterViz widgets: clicking a
    scatter point or stepping a trajectory updates every other linked widget. See
    :class:`WidgetLink` (whose ``unlink()`` stops it) for supported widgets and args.
    """
    return WidgetLink(widgets, structures=structures, series_idx=series_idx)
