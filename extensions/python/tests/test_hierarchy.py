"""Tests for matterviz.hierarchy: chemical system and chemical environment sunbursts
and treemaps.
"""

from __future__ import annotations

import functools
from typing import TYPE_CHECKING, Any, Literal

import numpy as np
import pytest

import matterviz as mv
from matterviz.hierarchy import site_environments
from tests.conftest import cubic_structure, rocksalt


if TYPE_CHECKING:
    from matterviz.typing import FormulaGroupBy


@pytest.mark.parametrize("normalize", [False, True])
def test_chem_env_sunburst_rock_salt(normalize: bool) -> None:
    """Rocksalt ChemEnv reads as eight O:6 octahedra; empty structures add nothing."""
    chemenv = "pymatgen.analysis.chemenv.coordination_environments"
    finder = pytest.importorskip(f"{chemenv}.coordination_geometry_finder")
    strategies = pytest.importorskip(f"{chemenv}.chemenv_strategies")
    struct_envs = pytest.importorskip(f"{chemenv}.structure_environments")
    pmg_core = pytest.importorskip("pymatgen.core")
    geometry_finder = finder.LocalGeometryFinder()
    geometry_finder.setup_structure(pmg_core.Structure.from_dict(rocksalt()))
    light_envs = struct_envs.LightStructureEnvironments.from_structure_environments(
        strategy=strategies.SimplestChemenvStrategy(),
        structure_environments=geometry_finder.compute_structure_environments(
            only_cations=False, maximum_distance_factor=1.41
        ),
    )
    assert site_environments(light_envs) == [(6, "O:6")] * 8
    widget = mv.chem_env_hierarchy([[], light_envs], normalize=normalize)
    assert widget.data == [
        dict(
            id="CN 6",
            label="CN 6",
            children=[dict(id="CN 6/O:6", label="O:6", value=1 if normalize else 8)],
        )
    ]
    # a lone LightStructureEnvironments is one structure
    assert mv.chem_env_hierarchy(light_envs, normalize=normalize).data == widget.data


type ChemicalChart = functools.partial[
    mv.widgets.TreemapWidget | mv.widgets.SunburstWidget
]


@pytest.fixture(params=["treemap", "sunburst"])
def chart(request: pytest.FixtureRequest) -> ChemicalChart:
    """Run the same hierarchy contract through both chart kinds."""
    return functools.partial(mv.chem_sys_hierarchy, kind=request.param)


@pytest.mark.parametrize("group_by", ["chem_sys", "formula", "reduced_formula"])
@pytest.mark.parametrize("overflow", ["other", "drop"])
def test_system_limit(
    chart: ChemicalChart, group_by: FormulaGroupBy, overflow: Literal["other", "drop"]
) -> None:
    """Keep the most frequent system per arity, ties broken alphabetically."""
    samples = ["Li2O"] * 3 + ["Fe2O3", "Fe4O6", "FeO", "Na2O", "Fe", "O", "O"]
    widget = chart(
        samples, group_by=group_by, max_systems=1, overflow=overflow, label_text="value"
    )
    assert widget.widget_type == chart.keywords["kind"]
    assert widget.label_text == "value"
    unary, binary = widget.data
    assert [unary["id"], binary["id"]] == ["unary", "binary"]
    assert all("value" not in branch for branch in (unary, binary))
    oxygen, *unary_other = unary["children"]
    iron_oxide, *binary_other = binary["children"]
    assert (oxygen["id"], oxygen["label"]) == ("unary/O", "O")
    assert (iron_oxide["id"], iron_oxide["label"]) == ("binary/Fe-O", "Fe-O")
    if group_by == "chem_sys":
        assert "children" not in iron_oxide
        assert (oxygen["value"], iron_oxide["value"]) == (2, 3)
    else:
        assert all("value" not in branch for branch in (oxygen, iron_oxide))
        # matterviz.formula has no pymatgen-style diatomic special case (O -> O2)
        assert oxygen["children"] == [{"id": "unary/O/O", "label": "O", "value": 2}]
        formulas = (
            {"FeO": 1, "Fe2O3": 2}
            if group_by == "reduced_formula"
            else {"FeO": 1, "Fe2O3": 1, "Fe4O6": 1}
        )
        expected_children = [
            {"id": f"binary/Fe-O/{formula}", "label": formula, "value": count}
            for formula, count in sorted(formulas.items())
        ]
        assert iron_oxide["children"] == expected_children
    if overflow == "other":
        assert unary_other == [
            {"id": "unary/__omitted__", "label": "Other (1 more not shown)", "value": 1}
        ]
        assert binary_other == [
            {
                "id": "binary/__omitted__",
                "label": "Other (2 more not shown)",
                "value": 4,
            }
        ]
    else:
        assert not unary_other
        assert not binary_other


@pytest.mark.parametrize("limit", [None, 99])
def test_mixed_inputs(chart: ChemicalChart, limit: int | None) -> None:
    """Mixed inputs produce nodes only for arities present in the data."""
    structure = cubic_structure(3, ["Fe", "O"], [[0, 0, 0], [0.5] * 3])
    inputs = [
        "Fe-O",
        " Fe2O3 ",
        structure,
        {"Li": 1, "P": 1, "O": 4},
        "Zr48Al8Cu32Ni4Ag8",
    ]
    widget = chart(inputs, max_systems=limit)
    assert [(root["label"], root["children"]) for root in widget.data] == [
        ("binary", [{"id": "binary/Fe-O", "label": "Fe-O", "value": 3}]),
        ("ternary", [{"id": "ternary/Li-O-P", "label": "Li-O-P", "value": 1}]),
        (
            "quinary",
            [{"id": "quinary/Ag-Al-Cu-Ni-Zr", "label": "Ag-Al-Cu-Ni-Zr", "value": 1}],
        ),
    ]


@pytest.mark.parametrize(
    ("samples", "kwargs", "error", "message"),
    [
        ([], {}, ValueError, "Empty input"),
        (["?"], {}, ValueError, "Invalid formula"),
        ([1], {}, TypeError, "Expected a formula string, mapping, Composition or"),
        (["Fe"], {"overflow": "merge"}, ValueError, "Invalid overflow="),
        (["Fe"], {"max_cells": 1}, TypeError, "max_cells"),
    ],
)
def test_invalid_inputs(
    chart: ChemicalChart,
    samples: list[Any],
    kwargs: dict[str, Any],
    error: type[Exception],
    message: str,
) -> None:
    """Reject invalid data, unknown modes and unknown widget options."""
    with pytest.raises(error, match=message):
        chart(samples, **kwargs)


@pytest.mark.parametrize("chart", ["treemap", "sunburst"])
@pytest.mark.parametrize("overflow", ["other", "drop"])
def test_chem_env_hierarchy(
    chart: Literal["treemap", "sunburst"], overflow: Literal["other", "drop"]
) -> None:
    """Aggregate symbols, weight sites, rank CNs, break ties and limit both levels."""
    # normalized: 1/4 per site of the first structure, 1/2 of the second
    envs = [
        [(6, "O:6"), "T:4", (4, "see-saw-like"), (4, "see-saw-like")],
        [(np.int64(4), "T:4"), "C:8"],
    ]
    widget = mv.chem_env_hierarchy(
        envs,
        kind=chart,
        normalize=True,
        max_coordination_numbers=1,
        max_environments=1,
        overflow=overflow,
        value_format=".2f",
    )
    assert widget.widget_type == chart
    assert widget.value_format == ".2f"
    root, *omitted = widget.data
    children = [dict(id="CN 4/T:4", label="T:4", value=0.75)]
    if overflow == "other":
        children.append(
            dict(id="CN 4/__omitted__", label="Other (1 more not shown)", value=0.5)
        )
    assert root == dict(id="CN 4", label="CN 4", children=children)
    assert omitted == (
        [dict(id="__omitted__", label="Other (2 more not shown)", value=0.75)]
        if overflow == "other"
        else []
    )
    # one structure's site list is one structure
    single = mv.chem_env_hierarchy(envs[1], kind=chart).data
    assert [(node["id"], node["children"][0]["value"]) for node in single] == [
        ("CN 4", 1),
        ("CN 8", 1),
    ]


@pytest.mark.parametrize(
    ("environments", "kwargs", "err_cls", "match"),
    [
        (["O:6"], {"overflow": "keep"}, ValueError, "overflow"),
        ([], {}, ValueError, "No site environments to plot"),
        ([[], []], {}, ValueError, "No site environments to plot"),
        (["O:6"], {"kind": "pie"}, ValueError, "Invalid kind='pie'"),
        (["octahedral"], {}, ValueError, "No coordination number after ':'"),
        ([[6]], {}, TypeError, "Expected site environments"),
        ([[("6", "O:6")]], {}, TypeError, "Expected site environments"),
    ],
)
def test_chem_env_hierarchy_invalid_inputs(
    environments: Any, kwargs: dict[str, Any], err_cls: type[Exception], match: str
) -> None:
    """Invalid overflow, kind and site environments raise."""
    with pytest.raises(err_cls, match=match):
        mv.chem_env_hierarchy(environments, **kwargs)
