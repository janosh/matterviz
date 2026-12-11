"""Tests for coordination number plots."""

from __future__ import annotations

from typing import Any

import numpy as np
import pytest
import traitlets as tl
from pymatgen.analysis.local_env import CrystalNN, CutOffDictNN, VoronoiNN

import matterviz as mv
from matterviz.widgets._normalize import structure_to_dict
from matterviz.widgets.coordination_bar_plot import CoordinationBarPlotWidget
from matterviz.widgets.coordination_cutoff_plot import CoordinationCutoffPlotWidget
from tests.conftest import SI_STRUCTS, rocksalt


NACL = rocksalt()  # every site octahedral (CN 6 within 3 Å)


@pytest.mark.parametrize(
    ("kwargs", "strategy"),
    [
        ({}, None),  # MatterViz's default: electroneg_ratio
        ({"strategy": "EXPLICIT_ONLY"}, "explicit_only"),
        ({"strategy": 3}, 3.0),
        ({"strategy": np.float32(2.5), "split_mode": "by_structure"}, 2.5),
    ],
)
def test_coordination_bar_plot_in_browser(
    kwargs: dict[str, Any], strategy: str | float | None
) -> None:
    """Strategy names and cutoffs bond in the browser: the function is the widget."""
    structures = {"NaCl": NACL, "Si": SI_STRUCTS[0]}
    traits = {"element_colors": {"Na": "red"}, "mode": "stacked", "annotate_bars": True}
    widget = mv.coordination_bar_plot(structures, **kwargs, **traits)
    assert isinstance(widget, CoordinationBarPlotWidget)
    assert widget.structures == structures
    assert (widget.strategy, widget.coordination_nums) == (strategy, None)
    assert widget.split_mode == kwargs.get("split_mode")
    for trait, value in traits.items():
        assert getattr(widget, trait) == value, trait
    assert mv.coordination_bar_plot(NACL).structures == NACL  # a lone structure


@pytest.mark.parametrize(
    "near_neighbors",
    [CrystalNN(), VoronoiNN(), CutOffDictNN({("Si", "Si"): 2.5})],
    ids=lambda near_neighbors: type(near_neighbors).__name__,
)
def test_coordination_bar_plot_near_neighbors(
    near_neighbors: Any, pmg_structures: tuple[Any, Any]
) -> None:
    """NearNeighbors strategies send pymatgen's CNs as coordination_nums."""
    expected = {
        f"Structure {idx}": [
            near_neighbors.get_cn(struct, site_idx) for site_idx in range(len(struct))
        ]
        for idx, struct in enumerate(pmg_structures, start=1)
    }
    widget = mv.coordination_bar_plot(
        list(pmg_structures), strategy=near_neighbors, split_mode="by_structure"
    )
    assert (widget.strategy, widget.split_mode) == (None, "by_structure")
    assert widget.coordination_nums == expected
    assert {key: len(cns) for key, cns in expected.items()} == {
        "Structure 1": 2,
        "Structure 2": 6,
    }
    assert widget.structures == CoordinationBarPlotWidget(pmg_structures).structures
    # a lone structure stays bare, its CNs a list
    lone = mv.coordination_bar_plot(pmg_structures[0], strategy=near_neighbors)
    assert lone.structures == structure_to_dict(pmg_structures[0])
    assert lone.coordination_nums == expected["Structure 1"]
    molecule = {"sites": NACL["sites"][:2], "properties": {}}
    with pytest.raises(TypeError, match="periodic along a, b and c"):
        mv.coordination_bar_plot(molecule, strategy=near_neighbors)


def test_coordination_bar_plot_crystal_nn_values() -> None:
    """CrystalNN finds rocksalt's octahedral sites, also from structure dicts."""
    widget = mv.coordination_bar_plot({"NaCl": NACL, 2: NACL}, strategy=CrystalNN())
    assert widget.coordination_nums == {"NaCl": [6] * 8, "2": [6] * 8}
    empty = mv.coordination_bar_plot([], strategy=CrystalNN())
    assert (empty.structures, empty.coordination_nums) == ({}, {})


# labels equal as strings (1 and "1") raise instead of merging two structures
SAME_LABELS = {1: NACL, "1": NACL}


@pytest.mark.parametrize(
    ("structs", "kwargs", "err_cls", "match"),
    [
        ("invalid input", {}, tl.TraitError, "Input must be a pymatgen Structure"),
        (NACL, {"strategy": "nope"}, tl.TraitError, "'strategy' trait"),
        (
            NACL,
            {"strategy": object()},
            tl.TraitError,
            "Unsupported value in .*strategy",
        ),
        *[
            (NACL, {"strategy": val}, tl.TraitError, "strategy contains non-finite")
            for val in (float("inf"), np.nan)
        ],
        (NACL, {"split_mode": "by_site"}, tl.TraitError, "'split_mode' trait"),
        (SAME_LABELS, {}, tl.TraitError, "labels must be unique as strings"),
        # NearNeighbors strategies convert the structures before the widget does
        (SAME_LABELS, {"strategy": CrystalNN()}, ValueError, "labels must be unique"),
        ("invalid", {"strategy": CrystalNN()}, TypeError, "Input must be a pymatgen"),
    ],
)
def test_coordination_bar_plot_invalid_inputs(
    structs: Any, kwargs: dict[str, Any], err_cls: type[Exception], match: str
) -> None:
    """Invalid structures, strategies, traits and colliding labels raise."""
    with pytest.raises(err_cls, match=match):
        mv.coordination_bar_plot(structs, **kwargs)


@pytest.mark.parametrize(
    ("structures", "labels"),
    [
        ([NACL], ["Structure 1"]),
        (SI_STRUCTS, ["Structure 1", "Structure 2"]),
        ({"x": NACL, 2: SI_STRUCTS[0]}, ["x", "2"]),
    ],
)
def test_coordination_cutoff_plot(structures: Any, labels: list[str]) -> None:
    """Structures, cutoff range and options reach the frontend widget."""
    widget = CoordinationCutoffPlotWidget(
        structures,
        cutoff_range=(np.int64(1), np.float32(4)),
        n_points=np.int64(7),
        element_colors={"Si": "red"},
        pbc=[True, True, False],
    )
    assert list(widget.structures) == labels
    assert (widget.cutoff_range, widget.n_points) == ([1, 4], 7)
    assert (widget.element_colors, widget.pbc) == ({"Si": "red"}, [True, True, False])
    assert widget.widget_type == "coordination_cutoff_plot"


def test_coordination_widgets_structure_objects(
    pmg_structures: tuple[Any, Any], ase_atoms: tuple[Any, Any]
) -> None:
    """Pymatgen and ASE structures sync as dicts labeled "Structure <n>"."""
    for objs in (pmg_structures, ase_atoms):
        expected = {
            f"Structure {idx}": structure_to_dict(obj)
            for idx, obj in enumerate(objs, start=1)
        }
        assert CoordinationCutoffPlotWidget(list(objs)).structures == expected
        assert CoordinationBarPlotWidget(list(objs)).structures == expected


@pytest.mark.parametrize(
    ("kwargs", "match"),
    [
        ({"structures": "invalid input"}, "Input must be a pymatgen Structure"),
        *[({"n_points": val}, "n_points") for val in ("many", 0, 2.5, True)],
        *[
            ({"cutoff_range": val}, "cutoff_range (must be finite|contains non-finite)")
            for val in ((5, 1), (-1, 2), (1, float("inf")))
        ],
    ],
)
def test_coordination_cutoff_plot_invalid_inputs(
    kwargs: dict[str, Any], match: str
) -> None:
    """CoordinationCutoffPlotWidget rejects invalid structures and options."""
    options: dict[str, Any] = {"structures": NACL} | kwargs
    with pytest.raises(tl.TraitError, match=match):
        CoordinationCutoffPlotWidget(**options)
