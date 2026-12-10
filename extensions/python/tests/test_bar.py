"""Tests for the space group widgets (bar plot and sunburst), which count space
groups in Python and leave symbol parsing and structure analysis to MatterViz.
"""

from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd
import pytest
import traitlets as tl

import matterviz as mv
from matterviz.interop import make_structure
from matterviz.widgets import SpacegroupBarPlotWidget, SpacegroupSunburstWidget
from tests.conftest import rocksalt


SpacegroupWidgetType = type[SpacegroupBarPlotWidget] | type[SpacegroupSunburstWidget]


widget_classes = pytest.mark.parametrize(
    "widget_cls", [SpacegroupBarPlotWidget, SpacegroupSunburstWidget]
)


@pytest.mark.parametrize(
    ("data", "counts"),
    [
        (range(1, 231), {str(num): 1 for num in range(1, 231)}),
        ([225, 2, 1, 225, 62], {"1": 1, "2": 1, "62": 1, "225": 2}),
        ([225.0, 2.0, 1.0, 225.0, 62.0], {"1": 1, "2": 1, "62": 1, "225": 2}),
        (np.array([225, 225, 1]), {"225": 2, "1": 1}),
        # symbols sync as given: MatterViz parses every spelling
        ([1, 1.0, "P1", "P 1"], {"1": 2, "P1": 1, "P 1": 1}),
        (
            pd.Series([225, 2, 1, 225, 62], dtype="Float64", name="spacegroup"),
            {"1": 1, "2": 1, "62": 1, "225": 2},
        ),
        (pd.Series([225, 2, 225], dtype=object), {"2": 1, "225": 2}),
        # a column named count holds space groups, value_counts() has them as index
        (pd.Series([225, 225], name="count"), {"225": 2}),
        # number and digit-string keys of one group merge; zeros stay for MatterViz
        # to drop, integral float counts (e.g. a float column) count like ints
        (
            {225: np.int64(2), "Fm-3m": 1, "225": 1.0, 166: 0, 62: np.float32(2)},
            {"225": 3, "Fm-3m": 1, "166": 0, "62": 2},
        ),
    ],
    ids=[
        "all-groups",
        "integers",
        "floats",
        "array",
        "symbols",
        "nullable-series",
        "object-series",
        "count-named-series",
        "mapping",
    ],
)
@widget_classes
def test_spacegroup_counts(
    widget_cls: SpacegroupWidgetType, data: Any, counts: dict[str, int]
) -> None:
    """Inputs sync as per-spelling int counts, numbers as their integer digits, and
    re-validating the synced form is a no-op.
    """
    widget = widget_cls(data)
    assert widget.data == counts
    assert all(type(count) is int for count in widget.data.values())
    widget.data = widget.data
    assert widget.data == counts


@widget_classes
def test_spacegroup_structures(
    widget_cls: SpacegroupWidgetType, structures: tuple[dict[str, Any], ...]
) -> None:
    """Structures sync labeled, reduced to the lattice and site species and
    coordinates MatterViz analyzes in the browser (Cartesian ones merge split
    partial sites).
    """
    widget = widget_cls(structures=structures)
    assert widget.data is None
    assert list(widget.structures) == ["Structure 1", "Structure 2"]
    for given, synced in zip(structures, widget.structures.values(), strict=True):
        assert synced == {
            "lattice": {key: given["lattice"][key] for key in ("matrix", "pbc")},
            "sites": [
                {key: site[key] for key in ("species", "abc", "xyz")}
                for site in given["sites"]
            ],
        }
    widget.structures = structures[0]  # a lone structure stays unlabeled
    assert set(widget.structures) == {"lattice", "sites"}
    widget.structures = None
    assert widget.structures is None


@pytest.mark.parametrize("dropped", ["abc", "xyz"])
@widget_classes
def test_spacegroup_structures_without_pbc_or_coords(
    widget_cls: SpacegroupWidgetType, dropped: str
) -> None:
    """Lattices without pbc are periodic; sites missing abc or xyz derive them."""
    struct = make_structure(np.eye(3) * 3 + 0.5, ["Si", "O"], [[0] * 3, [0.5, 0, 0]])
    del struct["lattice"]["pbc"]
    full_sites = [dict(site) for site in struct["sites"]]
    for site in struct["sites"]:
        del site[dropped]
    cell = widget_cls(structures=struct).structures
    assert cell["lattice"]["pbc"] == [True] * 3
    for site, full in zip(cell["sites"], full_sites, strict=True):
        for key in ("abc", "xyz"):  # derived: within 2 f64 ulp of 3.5
            np.testing.assert_allclose(site[key], full[key], rtol=0, atol=1e-15)


@pytest.mark.parametrize("pbc", [(False,) * 3, (True, True, False)])
@widget_classes
def test_spacegroup_non_periodic_structures(
    widget_cls: SpacegroupWidgetType, pbc: tuple[bool, bool, bool]
) -> None:
    """Molecules and slabs raise naming them and how to fix ASE Atoms."""
    slab = make_structure(np.eye(3) * 3, ["Si"], [[0, 0, 0]], pbc=pbc)
    match = r"Space groups need structures periodic along a, b and c, got \['slab'\]"
    with pytest.raises(tl.TraitError, match=rf"{match}.*atoms\.pbc = True"):
        widget_cls(structures={"NaCl": rocksalt(), "slab": slab})


@pytest.mark.parametrize(
    ("data", "match"),
    [
        ([1, 231], r"in \[1, 230\] and integral, got 231"),
        ([62.5], "got 62.5"),
        ({0: 1}, r"in \[1, 230\]"),
        ([True], "numbers or symbols, got bool"),
        # Counter merges True into an earlier 1
        ([1, True], "numbers or symbols, got bools"),
        (np.array([True, False]), "numbers or symbols, got bools"),
        ([None], "numbers or symbols, got NoneType"),
        ({225: -1}, "non-negative"),
        ({225: 1.5}, r"integers \(or integral floats\), got 1.5"),
        ({225: True}, r"integers \(or integral floats\), got True"),
        ({225: float("nan")}, "got nan"),
        (225, "must be a 1D sequence, iterator or mapping, got int: 225"),
        ("Fm-3m", "must be a 1D sequence, iterator or mapping, got str"),
        (pd.DataFrame({"spg": [225]}), "must be a 1D sequence.*got DataFrame"),
        (np.array([[225, 1]]), "must be a 1D sequence.*got ndarray"),
        (pd.Series([225, 225, 1]).value_counts(), r"value_counts\(\).*to_dict"),
        (rocksalt(), "Pass structures as structures="),
        ([rocksalt()], "Pass structures as structures="),
        ({"NaCl": rocksalt()}, "Pass structures as structures="),
    ],
)
@widget_classes
def test_spacegroup_invalid_data(
    widget_cls: SpacegroupWidgetType, data: Any, match: str
) -> None:
    """Invalid data raises instead of being dropped or misread by the frontend."""
    with pytest.raises(tl.TraitError, match=match):
        widget_cls(data)


def test_spacegroup_sunburst_factory() -> None:
    """mv.spacegroup_sunburst counts iterators (no len()) and takes the shared
    hierarchy traits.
    """
    widget = mv.spacegroup_sunburst(
        (num for num in (225, 62, 225)), max_children=5, zoom_root_id="cubic"
    )
    assert isinstance(widget, SpacegroupSunburstWidget)
    assert (widget.data, widget.max_children, widget.zoom_root_id) == (
        {"225": 2, "62": 1},
        5,
        "cubic",
    )
