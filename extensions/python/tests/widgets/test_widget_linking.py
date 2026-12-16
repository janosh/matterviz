"""Tests for widget interaction-state traits and Python-side reactive linking."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import ase
import pandas as pd
import pytest
from traitlets import TraitError

from matterviz import link_selection
from matterviz.widgets import (
    BarPlotWidget,
    HistogramWidget,
    PeriodicTableWidget,
    ScatterPlotWidget,
    StructureExplorerWidget,
    StructureWidget,
    TrajectoryWidget,
)
from matterviz.widgets.link import WidgetLink
from tests.conftest import cubic_structure


if TYPE_CHECKING:
    from matterviz.widgets.base import MatterVizWidget


def _frames(n_frames: int = 4) -> list[dict[str, Any]]:
    """Return n_frames distinct cubic structures (lattice grows per frame)."""
    return [
        cubic_structure(3.0 + 0.1 * idx, ["Fe"] * 2, [[0, 0, 0], [0.5] * 3])
        for idx in range(n_frames)
    ]


def _scatter(n_points: int = 4, **series: Any) -> ScatterPlotWidget:
    """Scatter widget with one series of n_points on the diagonal."""
    xs = list(range(n_points))
    return ScatterPlotWidget(series=[{"x": xs, "y": xs, **series}])


@pytest.mark.parametrize(
    ("widget_cls", "trait_name", "value", "default"),
    [
        (ScatterPlotWidget, "selected_point", {"series_idx": 0, "point_idx": 3}, None),
        (
            ScatterPlotWidget,
            "active_point",
            {"series_idx": 1, "point_idx": 2, "x": 1.0, "y": 2.0},
            None,
        ),
        (ScatterPlotWidget, "highlighted_ids", [0, 2], None),
        (StructureWidget, "selected_sites", [1, 2], []),
        (StructureWidget, "highlighted_sites", [0], []),
        (StructureWidget, "hovered_site_idx", 3, None),
        (TrajectoryWidget, "current_step_idx", 7, 0),
        (HistogramWidget, "selected_series_idx", 5, 0),
        (PeriodicTableWidget, "active_elements", ["Fe", "O"], None),
    ],
)
def test_interaction_traits_sync(
    widget_cls: type[MatterVizWidget], trait_name: str, value: object, default: object
) -> None:
    """Interaction traits sync as set, also on widgets without data to index: the
    viewer ranges indices (it holds data_url data, image atoms, ...), not Python.
    """
    widget = widget_cls()
    assert getattr(widget, trait_name) == default
    setattr(widget, trait_name, value)
    assert widget.get_state(trait_name) == {trait_name: value}
    seeded = widget_cls(**{trait_name: value})
    assert getattr(seeded, trait_name) == value


def test_structure_explorer_point_ids() -> None:
    """DataFrame rows stay tied to their structures when color splits them into
    series; lone structures raise.
    """
    frame = pd.DataFrame({"size": [1, 2, 3, 4], "gap": [4, 3, 2, 1], "kind": [*"abab"]})
    explorer = StructureExplorerWidget(
        _frames(), frame, x="size", y="gap", color="kind"
    )
    assert explorer.series == [
        {"x": [1, 3], "y": [4, 2], "point_ids": [0, 2], "label": "a"},
        {"x": [2, 4], "y": [3, 1], "point_ids": [1, 3], "label": "b"},
    ]
    assert explorer.x_axis == {"label": "size"}
    assert explorer.y_axis == {"label": "gap"}
    with pytest.raises(TraitError, match="must be a sequence of structures, got dict"):
        explorer.structures = _frames()[0]

    # sorted and filtered rows find their structures in a Series by index label
    rows = frame.sort_values("gap").query("size > 1")
    labeled = StructureExplorerWidget(pd.Series(_frames()), rows, x="size", y="gap")
    assert labeled.series == [{"x": [4, 3, 2], "y": [1, 2, 3], "point_ids": [3, 2, 1]}]
    unlabeled = [_frames(), iter(_frames()), explorer.structures]
    for structures in unlabeled:
        with pytest.raises(ValueError, match="got 4 structures for 3 DataFrame rows"):
            StructureExplorerWidget(structures, rows, x="size", y="gap")
    with pytest.raises(ValueError, match=r"structures have no index labels \[3\]"):
        StructureExplorerWidget(pd.Series(_frames(3)), rows, x="size", y="gap")


_NO_STRUCTS = "requires non-empty `structures`"


@pytest.mark.parametrize(
    ("sink_classes", "kwargs", "err_cls", "match"),
    [
        ([], {}, ValueError, "at least 2 distinct widgets, got 1"),
        ([BarPlotWidget], {}, TypeError, r"unsupported widget type.*BarPlotWidget"),
        ([StructureWidget], {"structures": None}, ValueError, _NO_STRUCTS),
        ([PeriodicTableWidget], {"structures": []}, ValueError, _NO_STRUCTS),
    ],
)
def test_link_selection_rejects_invalid_args(
    sink_classes: list[type],
    kwargs: dict[str, Any],
    err_cls: type[Exception],
    match: str,
) -> None:
    """Lone widgets, unsupported types and sinks without structures raise."""
    sinks = [sink_cls() for sink_cls in sink_classes]
    with pytest.raises(err_cls, match=match):
        link_selection(_scatter(1), *sinks, **kwargs)


def test_link_scatter_click_updates_structure() -> None:
    """Scatter clicks show their frame; hover-off and unlinked clicks don't."""
    frames = _frames()
    scatter = _scatter()
    structure = StructureWidget(structure=frames[0])

    link = link_selection(scatter, structure, scatter, structures=frames)
    assert (type(link), link.widgets) == (WidgetLink, [scatter, structure])
    # initial sync shows frame 0
    assert structure.structure == frames[0]

    # simulate a frontend click writing back active_point, which keeps the click
    click = {"series_idx": 0, "point_idx": 2, "event_id": 1}
    scatter.active_point = click
    assert structure.structure == frames[2]
    assert scatter.active_point == click

    scatter.active_point = None  # hover-off
    assert structure.structure == frames[2]
    # point indices of other series don't index structures, so their clicks are no-ops
    scatter.active_point = {"series_idx": 1, "point_idx": 0}
    assert structure.structure == frames[2]
    assert scatter.selected_point == {"series_idx": 0, "point_idx": 2}
    link.unlink()
    scatter.active_point = {"series_idx": 0, "point_idx": 3}
    assert structure.structure == frames[2]


@pytest.mark.parametrize(
    ("link_kwargs", "series_idx"), [({}, 0), ({"series_idx": 2}, 2)]
)
def test_link_trajectory_step_drives_scatter_highlight(
    link_kwargs: dict[str, Any], series_idx: int
) -> None:
    """Trajectory steps highlight the matching scatter point."""
    xs = list(range(4))
    traj = TrajectoryWidget(trajectory=_frames())
    scatter = ScatterPlotWidget(series=[{"x": xs, "y": xs}] * 3)

    link_selection(traj, scatter, **link_kwargs)
    traj.current_step_idx = 3
    assert scatter.selected_point == {"series_idx": series_idx, "point_idx": 3}


def test_link_unmatched_indices() -> None:
    """Indices beyond a widget's data reach the trajectory and scatter viewers (which
    clamp or ignore them) and leave structure viewers as they are.
    """
    frames = _frames(3)
    traj, scatter = TrajectoryWidget(trajectory=frames[:2]), _scatter(6)
    structure = StructureWidget(structure=frames[0])
    link_selection(traj, scatter, structure, structures=frames)
    scatter.active_point = {"series_idx": 0, "point_idx": 5}
    assert traj.current_step_idx == 5
    assert scatter.selected_point == {"series_idx": 0, "point_idx": 5}
    assert structure.structure == frames[0]
    # the trajectory viewer reports the frame it clamped to, which syncs the rest
    traj.set_state({"current_step_idx": 1})
    assert scatter.selected_point == {"series_idx": 0, "point_idx": 1}
    assert structure.structure == frames[1]


def test_link_no_infinite_loop_between_two_trajectories() -> None:
    """Two linked trajectories converge without recursing."""
    frames = _frames()
    traj_a = TrajectoryWidget(trajectory=frames)
    traj_b = TrajectoryWidget(trajectory=frames)

    link_selection(traj_a, traj_b)
    traj_a.current_step_idx = 2
    assert traj_b.current_step_idx == 2
    traj_b.current_step_idx = 0
    assert traj_a.current_step_idx == 0


def test_link_repeated_scatter_click_resyncs() -> None:
    """Initial sync follows the trajectory; re-clicking a point re-syncs."""
    frames = _frames()
    traj = TrajectoryWidget(trajectory=frames, current_step_idx=3)
    structure = StructureWidget(structure=frames[0])
    scatter = _scatter()

    link_selection(traj, scatter, structure, structures=frames)
    assert structure.structure == frames[3]
    scatter.active_point = {"series_idx": 0, "point_idx": 1, "event_id": 1}
    assert traj.current_step_idx == 1

    traj.current_step_idx = 2  # move the shared selection elsewhere
    assert structure.structure == frames[2]

    # same point, new event_id (as the frontend would send) -> re-syncs
    scatter.active_point = {"series_idx": 0, "point_idx": 1, "event_id": 2}
    assert traj.current_step_idx == 1
    assert structure.structure == frames[1]


def test_link_periodic_table_highlights_and_filters_scatter() -> None:
    """Scatter clicks highlight elements; tile clicks dim other points."""
    frames = [
        cubic_structure(3, species, [[0, 0, 0], [0.5] * 3])
        for species in (("Fe", "O"), ("Li", "O"), ("Li", "Li"))
    ]
    # without point_ids no point could dim, so linking refuses
    with pytest.raises(ValueError, match="point_ids"):
        link_selection(_scatter(3), PeriodicTableWidget(), structures=frames)
    scatter = _scatter(3, point_ids=[0, 1, 2])
    ptable = PeriodicTableWidget()

    # structure dicts and structure objects (here ASE Atoms) mix
    li2 = ase.Atoms("Li2", [[0] * 3, [1.5] * 3], cell=[3] * 3, pbc=True)
    # a DataFrame column works too (its truth value is ambiguous)
    link_selection(scatter, ptable, structures=pd.Series([*frames[:2], li2]))
    assert ptable.active_elements == ["Fe", "O"]  # initial sync to index 0
    # the frontend toggles clicks relative to the shown elements: clicking Li
    # writes [Fe, O, Li], which filters by Li alone, not by all three
    ptable.active_elements = ["Fe", "O", "Li"]
    assert (ptable.active_elements, scatter.highlighted_ids) == (["Li"], [1, 2])

    for clicked, expected_ids in (
        (["Li", "O"], [1]),
        (["O"], [0, 1]),
        ([], None),
        (None, None),
    ):
        ptable.active_elements = clicked  # as written by frontend tile clicks
        assert scatter.highlighted_ids == expected_ids

    scatter.active_point = {"series_idx": 0, "point_idx": 1}
    assert ptable.active_elements == ["Li", "O"]
    assert scatter.highlighted_ids is None  # index sync doesn't filter
    ptable.active_elements = ["Li"]  # un-clicking O after a broadcast filters by O
    assert (ptable.active_elements, scatter.highlighted_ids) == (["O"], [0, 1])

    # selecting a point after filtering shows that structure, so the filter clears
    scatter.active_point = {"series_idx": 0, "point_idx": 2}
    assert (ptable.active_elements, scatter.highlighted_ids) == (["Li"], None)
    # a point past the last structure leaves the table as it was
    scatter.active_point = {"series_idx": 0, "point_idx": 3}
    assert (ptable.active_elements, scatter.highlighted_ids) == (["Li"], None)
    # clicking the one element shown writes [], which filters by it, not clears
    ptable.active_elements = []
    assert (ptable.active_elements, scatter.highlighted_ids) == (["Li"], [1, 2])
