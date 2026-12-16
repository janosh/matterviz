"""Tests for matterviz.hierarchy: chemical system, chemical environment and Python
package sunbursts and treemaps.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Literal

import numpy as np
import pytest
from pymatgen.analysis.chemenv.coordination_environments import (
    chemenv_strategies,
    coordination_geometry_finder,
    structure_environments,
)
from pymatgen.core import Structure

import matterviz as mv
from matterviz.hierarchy import site_environments
from tests.conftest import cubic_structure, rocksalt


if TYPE_CHECKING:
    from collections.abc import Callable
    from pathlib import Path

    from matterviz.typing import FormulaGroupBy

type Kind = Literal["treemap", "sunburst"]
KINDS = ("treemap", "sunburst")


@pytest.mark.parametrize("normalize", [False, True])
def test_chem_env_hierarchy_rock_salt(normalize: bool) -> None:
    """Rocksalt ChemEnv reads as eight O:6 octahedra; empty structures add nothing."""
    geometry_finder = coordination_geometry_finder.LocalGeometryFinder()
    geometry_finder.setup_structure(Structure.from_dict(rocksalt()))
    environments = structure_environments.LightStructureEnvironments
    light_envs = environments.from_structure_environments(
        strategy=chemenv_strategies.SimplestChemenvStrategy(),
        structure_environments=geometry_finder.compute_structure_environments(
            only_cations=False, maximum_distance_factor=1.41
        ),
    )
    assert site_environments(light_envs) == [(6, "O:6")] * 8
    widget = mv.chem_env_hierarchy([[], light_envs], normalize=normalize)
    octahedra = dict(id="CN 6/O:6", label="O:6", value=1 if normalize else 8)
    assert widget.data == [dict(id="CN 6", label="CN 6", children=[octahedra])]
    # a lone LightStructureEnvironments is one structure
    assert mv.chem_env_hierarchy(light_envs, normalize=normalize).data == widget.data


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize(
    ("group_by", "expected"),
    [
        ("chem_sys", [("Fe", 1), ("O", 2), ("Fe-O", 3), ("Li-O", 3), ("Na-O", 1)]),
        (
            "formula",
            [
                ("Fe", "Fe", 1),
                ("O", "O", 2),
                ("Fe-O", "Fe2O3", 1),
                ("Fe-O", "Fe4O6", 1),
                ("Fe-O", "FeO", 1),
                ("Li-O", "Li2O", 3),
                ("Na-O", "Na2O", 1),
            ],
        ),
        (
            "reduced_formula",
            [
                ("Fe", "Fe", 1),
                ("O", "O", 2),
                ("Fe-O", "Fe2O3", 2),
                ("Fe-O", "FeO", 1),
                ("Li-O", "Li2O", 3),
                ("Na-O", "Na2O", 1),
            ],
        ),
    ],
)
def test_chem_sys_hierarchy(
    kind: Kind, group_by: FormulaGroupBy, expected: list[tuple[str | int, ...]]
) -> None:
    """Systems, and formulas within them, reach the widget as counts in arity order."""
    samples = ["Li2O"] * 3 + ["Fe2O3", "Fe4O6", "FeO", "Na2O", "Fe", "O", "O"]
    widget = mv.chem_sys_hierarchy(
        samples, kind=kind, group_by=group_by, max_children=[0, 1], label_text="value"
    )
    assert widget.widget_type == kind
    # MatterViz builds the tree from the counts, so no nodes are sent
    assert (widget.data, widget.label_text) == (None, "value")
    assert widget.max_children == [0, 1]
    keys = ("chem_sys", "formula", "count") if len(expected[0]) == 3 else None
    assert widget.chem_sys_counts == [
        dict(zip(keys or ("chem_sys", "count"), row, strict=True)) for row in expected
    ]
    assert {type(row["count"]) for row in widget.chem_sys_counts} == {int}


@pytest.mark.parametrize("kind", KINDS)
def test_chem_sys_hierarchy_mixed_inputs(kind: Kind) -> None:
    """System strings, formulas, structures and compositions count toward one system."""
    structure = cubic_structure(3, ["Fe", "O"], [[0, 0, 0], [0.5] * 3])
    inputs = [
        "Fe-O",
        " Fe2O3 ",
        structure,
        {"Li": 1, "P": 1, "O": 4},
        "Zr48Al8Cu32Ni4Ag8",
    ]
    assert mv.chem_sys_hierarchy(inputs, kind=kind).chem_sys_counts == [
        {"chem_sys": "Fe-O", "count": 3},
        {"chem_sys": "Li-O-P", "count": 1},
        {"chem_sys": "Ag-Al-Cu-Ni-Zr", "count": 1},
    ]


@pytest.mark.parametrize("kind", KINDS)
def test_chem_env_hierarchy(kind: Kind) -> None:
    """Aggregate symbols per coordination number, weighting sites when normalized."""
    # normalized: 1/4 per site of the first structure, 1/2 of the second
    envs = [
        [(6, "O:6"), "T:4", (4, "see-saw-like"), (4, "see-saw-like")],
        [(np.int64(4), "T:4"), "C:8"],
    ]

    def nodes(coord_num: int, **values: float) -> dict[str, Any]:
        label = f"CN {coord_num}"
        children = [
            dict(id=f"{label}/{symbol}", label=symbol, value=value)
            for symbol, value in values.items()
        ]
        return dict(id=label, label=label, children=children)

    widget = mv.chem_env_hierarchy(
        envs, kind=kind, normalize=True, max_children=[1, 1], value_format=".2f"
    )
    assert (widget.widget_type, widget.value_format) == (kind, ".2f")
    assert (widget.max_children, widget.chem_sys_counts) == ([1, 1], None)
    assert widget.data == [
        nodes(4, **{"T:4": 0.75, "see-saw-like": 0.5}),
        nodes(6, **{"O:6": 0.25}),
        nodes(8, **{"C:8": 0.5}),
    ]
    assert mv.chem_env_hierarchy(envs, kind=kind).data == [
        nodes(4, **{"T:4": 2, "see-saw-like": 2}),
        nodes(6, **{"O:6": 1}),
        nodes(8, **{"C:8": 1}),
    ]
    # one structure's site list is one structure
    assert mv.chem_env_hierarchy(envs[1], kind=kind).data == [
        nodes(4, **{"T:4": 1}),
        nodes(8, **{"C:8": 1}),
    ]


@pytest.mark.parametrize("kind", KINDS)
def test_py_pkg_hierarchy(kind: Kind, tmp_path: Path) -> None:
    """Modules nest like their files, sized by lines that aren't blank or comments."""
    sources = {
        "__init__.py": "raise RuntimeError\n",  # read, not imported
        ".venv/lib.py": "x = 1\n",
        "empty.py": "\n  # comment\n",
        "io/cif.py": "# -*- coding: latin-1 -*-\nname = 'Å'\n",
        "io/table.json": "{}\n",
        "data/table.json": "{}\n",
        "plot.py": "x = 1  # inline\n\n\t# comment\ny = [\n    2,\n]\n",
    }
    for name, source in sources.items():
        (tmp_path / name).parent.mkdir(exist_ok=True)
        (tmp_path / name).write_text(source, encoding="latin-1")
    # a trailing slash doesn't change the root's label
    widget = mv.py_pkg_hierarchy(f"{tmp_path}/", kind=kind, label_text="label+value")
    assert (widget.widget_type, widget.label_text) == (kind, "label+value")
    modules = [
        dict(label="__init__", value=1),
        dict(label="io", children=[dict(label="cif", value=1)]),
        dict(label="plot", value=4),
    ]
    assert widget.data == dict(label=tmp_path.name, children=modules)


@pytest.mark.parametrize(
    ("plot", "data", "kwargs", "err_cls", "match"),
    [
        (mv.chem_sys_hierarchy, [], {}, ValueError, "Empty input"),
        (mv.chem_sys_hierarchy, ["?"], {}, ValueError, "Invalid formula"),
        (mv.chem_sys_hierarchy, [1], {}, TypeError, "Expected a formula string"),
        (mv.chem_sys_hierarchy, ["Fe"], {"group_by": "arity"}, ValueError, "group_by"),
        # limits are the widgets' max_children: the per-function ones are gone
        (mv.chem_sys_hierarchy, ["Fe"], {"max_systems": 1}, TypeError, "max_systems"),
        (mv.chem_env_hierarchy, ["O:6"], {"overflow": "drop"}, TypeError, "overflow"),
        (mv.chem_env_hierarchy, [], {}, ValueError, "No site environments to plot"),
        (mv.chem_env_hierarchy, [[], []], {}, ValueError, "No site environments"),
        (mv.chem_env_hierarchy, ["octahedral"], {}, ValueError, "No coordination num"),
        (mv.chem_env_hierarchy, [[6]], {}, TypeError, "Expected site environments"),
        (mv.chem_env_hierarchy, [[("6", "O:6")]], {}, TypeError, "Expected site envi"),
        (mv.py_pkg_hierarchy, "no/such/dir", {}, ValueError, "No Python code in 'no/"),
        *[
            (plot, data, {"kind": "pie"}, ValueError, "Invalid kind='pie'")
            for plot, data in (
                (mv.chem_sys_hierarchy, ["Fe"]),
                (mv.chem_env_hierarchy, ["O:6"]),
                (mv.py_pkg_hierarchy, mv.__path__[0]),
            )
        ],
    ],
)
def test_hierarchy_invalid_inputs(
    plot: Callable[..., Any],
    data: Any,
    kwargs: dict[str, Any],
    err_cls: type[Exception],
    match: str,
) -> None:
    """Reject invalid data, kinds and options the widgets don't take."""
    with pytest.raises(err_cls, match=match):
        plot(data, **kwargs)
