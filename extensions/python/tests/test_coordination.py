"""Tests for coordination number plots."""

from __future__ import annotations

from typing import Any, get_args

import numpy as np
import pandas as pd
import pytest
import traitlets as tl

from matterviz.coordination import CnSplitMode, coordination_bar_plot
from matterviz.widgets._normalize import structure_to_dict
from matterviz.widgets.coordination_bar_plot import CoordinationBarPlotWidget
from matterviz.widgets.coordination_cutoff_plot import CoordinationCutoffPlotWidget
from tests.conftest import SI_STRUCTS, rocksalt


NACL = rocksalt()  # every site octahedral (CN 6 within 3 Å)


@pytest.mark.parametrize("split_mode", get_args(CnSplitMode))
@pytest.mark.parametrize("strategy", ["electroneg_ratio", "explicit_only", 3.0])
def test_coordination_bar_plot_in_browser(
    split_mode: CnSplitMode, strategy: str | float
) -> None:
    """Strategy names and cutoffs bond in the browser; options pass through."""
    widget = coordination_bar_plot(
        {"NaCl": NACL, "Si": SI_STRUCTS[0]},
        strategy=strategy,
        split_mode=split_mode,
        element_colors={"Na": "red"},
        mode="stacked",
    )
    assert isinstance(widget, CoordinationBarPlotWidget)
    assert (widget.strategy, widget.split_mode) == (strategy, split_mode)
    assert list(widget.structures) == ["NaCl", "Si"]
    assert widget.structures["NaCl"] == NACL
    assert (widget.element_colors, widget.mode) == ({"Na": "red"}, "stacked")
    assert widget.coordination_nums is None
    lone = coordination_bar_plot(NACL, annotate_bars=True)
    assert list(lone.structures) == ["Na4 Cl4"]
    assert (lone.strategy, lone.split_mode, lone.annotate_bars) == (
        "electroneg_ratio",
        "by_element",
        True,
    )


@pytest.mark.parametrize("nn_name", ["CrystalNN", "VoronoiNN", "CutOffDictNN"])
def test_coordination_bar_plot_near_neighbors(
    nn_name: str, pmg_structures: tuple[Any, Any]
) -> None:
    """NearNeighbors strategies send pymatgen's CNs as coordination_nums."""
    local_env = pytest.importorskip("pymatgen.analysis.local_env")
    near_neighbors = (
        local_env.CutOffDictNN({("Si", "Si"): 2.5})
        if nn_name == "CutOffDictNN"
        else getattr(local_env, nn_name)()
    )
    widget = coordination_bar_plot(
        dict(zip("ab", pmg_structures, strict=True)), strategy=near_neighbors
    )
    assert widget.strategy is None
    assert list(widget.coordination_nums) == ["a", "b"]
    for label, struct in zip("ab", pmg_structures, strict=True):
        expected = [near_neighbors.get_cn(struct, idx) for idx in range(len(struct))]
        assert widget.coordination_nums[label] == expected
    rock_salt = coordination_bar_plot(NACL, strategy=local_env.CrystalNN())
    assert rock_salt.coordination_nums == {"Na4 Cl4": [6] * 8}
    molecule = {"sites": NACL["sites"][:2], "properties": {}}
    with pytest.raises(TypeError, match="periodic along a, b and c"):
        coordination_bar_plot(molecule, strategy=near_neighbors)


@pytest.mark.parametrize(
    ("structs", "kwargs", "err_cls", "match"),
    [
        ([], {}, ValueError, "Cannot plot empty set of structures"),
        ("invalid input", {}, TypeError, "Input must be a pymatgen Structure"),
        (NACL, {"strategy": "nope"}, ValueError, "strategy must be one of"),
        # bools would sync as a 1 Å cutoff, objects aren't NearNeighbors
        *[
            (NACL, {"strategy": val}, TypeError, "strategy must be one of")
            for val in (True, object(), None)
        ],
        *[
            (NACL, {"strategy": val}, ValueError, "finite distance >= 0 Å")
            for val in (-1, float("inf"), np.nan)
        ],
        (NACL, {"split_mode": "by_structure_and_element"}, tl.TraitError, "split_mode"),
        (
            NACL,
            {"split_mode": "by_structure", "annotate_bars": True},
            ValueError,
            "annotate_bars needs split_mode='by_element', got 'by_structure'",
        ),
        # labels equal as strings (1 and "1") raise instead of merging two structures
        (
            pd.Series([NACL, NACL], index=[1, "1"]),
            {"split_mode": "by_structure"},
            ValueError,
            "labels must be unique as strings",
        ),
    ],
)
def test_coordination_bar_plot_invalid_inputs(
    structs: Any, kwargs: dict[str, Any], err_cls: type[Exception], match: str
) -> None:
    """Reject invalid structures, options and colliding labels."""
    with pytest.raises(err_cls, match=match):
        coordination_bar_plot(structs, **kwargs)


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
