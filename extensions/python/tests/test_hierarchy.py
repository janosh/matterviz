"""Tests for matterviz.hierarchy: chemical system, chemical environment and Python
package sunbursts and treemaps.
"""

from __future__ import annotations

import json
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
def test_pkg_hierarchy(kind: Kind, tmp_path: Path) -> None:
    """Modules nest like their files, sized by lines that aren't blank or comments."""
    sources = {
        "__init__.py": "raise RuntimeError\n",  # read, not imported
        ".venv/lib.py": "x = 1\n",
        "empty.py": "\n  # comment\n",
        "io/cif.py": "# -*- coding: latin-1 -*-\nname = 'Å'\n",
        "io/table.json": "{}\n",
        "data/table.json": "{}\n",
        "plot/config.json": "{}\n",  # non-code folder shares the module's name
        "plot.py": "x = 1  # inline\n\n\t# comment\ny = [\n    2,\n]\n",
    }
    for name, source in sources.items():
        (tmp_path / name).parent.mkdir(exist_ok=True)
        (tmp_path / name).write_text(source, encoding="latin-1")
    (tmp_path / "loop").symlink_to(tmp_path, target_is_directory=True)
    (tmp_path / "alias.py").symlink_to(tmp_path / "plot.py")
    # a trailing slash doesn't change the root's label
    widget = mv.pkg_hierarchy(f"{tmp_path}/", kind=kind, label_text="label+value")
    assert (widget.widget_type, widget.label_text) == (kind, "label+value")
    modules = [
        dict(label="__init__", value=1),
        dict(label="io", children=[dict(label="cif", value=1)]),
        dict(label="plot", value=4),
    ]
    assert widget.data == dict(label=tmp_path.name, children=modules)


def _record(hits: float, total: int, **extra: float) -> dict[str, dict[str, float]]:
    return {"summary": dict(covered_lines=hits, num_statements=total, **extra)}


@pytest.mark.parametrize("kind", KINDS)
def test_pkg_coverage(kind: Kind, tmp_path: Path) -> None:
    """Pass exact counts for chart rollups and distinguish zero from missing data."""
    root = tmp_path / "src/pkg"
    (root / "sub").mkdir(parents=True)
    (tmp_path / "code.py").write_text("value = 1")
    for name in ("code.py", "sub/code.py", "sub.py", "empty.py"):
        (root / name).write_text("value = 1\n" * 3)
    # Branch-aware percent_covered can differ from statement coverage.
    files = {
        "src/pkg/code.py": _record(2, 3, percent_covered=40),
        r"src\pkg\sub\code.py": _record(0, 1),
        "src/pkg/empty.py": _record(0, 0),
        "code.py": _record(1, 1),  # different file at the project root
    }
    if kind == "treemap":
        path = tmp_path / "coverage.json"
        path.write_text(json.dumps({"files": files}))
        widget = mv.pkg_hierarchy(root, coverage=path)
        assert isinstance(widget, mv.treemap)
        assert widget.metric_labels == widget.value_labels == "auto"
    else:
        report = {"files": dict(reversed(files.items()))}
        widget = mv.pkg_hierarchy(
            root, kind=kind, coverage=report, coverage_root=tmp_path
        )
    assert widget.color_values == dict(
        key="coverage",
        format=".2%",
        missing_color="#a1a1aa",
        ratio=dict(unit="statements", items="files"),
        gaps={"Unmeasured": ["sub.py"], "No statements": ["empty.py"]},
    )
    assert widget.color_scale == {"scheme": "interpolateRdYlGn", "value_range": [0, 1]}
    assert widget.color_bar == {"title": "Coverage", "tick_format": ".1%"}
    assert "metadata" not in widget.data
    code, empty, sub, unmeasured = widget.data["children"]
    assert code["value"] == 3
    assert code["metadata"]["coverage"] == [2, 3]
    assert "metadata" not in sub
    assert sub["children"][0]["metadata"]["coverage"] == [0, 1]
    assert (sub["label"], unmeasured["label"]) == ("sub", "sub.py")
    assert empty["metadata"]["coverage"] == [0, 0]
    assert "metadata" not in unmeasured

    gaps = mv.pkg_hierarchy(
        root,
        kind=kind,
        coverage={"files": files},
        coverage_root=tmp_path,
        size_by="missed",
        show_summary=True,
        title="Project",
    )
    code, empty, sub, unmeasured = gaps.data["children"]
    assert code["value"] == sub["children"][0]["value"] == 1
    assert empty["value"] == unmeasured["value"] == 0
    assert gaps.value_unit == "missed"
    assert gaps.color_values["gaps"] == widget.color_values["gaps"]
    assert gaps.title == dict(
        text="Project",
        subtitle=(
            "Current coverage 50.00% · 2/4 statements · 2 missed · 1 file unmeasured"
        ),
    )


def test_branch_coverage(tmp_path: Path) -> None:
    """Use each report's branch counts for colors and current misses for area."""
    for name in ("full", "partial", "none", "new"):
        (tmp_path / f"{name}.py").write_text("value = 1")
    files = {
        "partial.py": _record(8, 8, covered_branches=1, num_branches=4),
        "full.py": _record(2, 5, covered_branches=2, num_branches=2),
        "none.py": _record(1, 2, covered_branches=0, num_branches=0),
        "new.py": _record(2, 2, covered_branches=0, num_branches=2),
    }
    widget = mv.pkg_hierarchy(
        tmp_path,
        coverage={"files": files},
        coverage_root=tmp_path,
        coverage_baseline={
            "files": {"partial.py": _record(0, 3, covered_branches=1, num_branches=2)}
        },
        coverage_metric="branches",
        size_by="missed",
        show_summary=True,
        title={"subtitle": "Run 2", "align": "start"},
    )
    assert widget.color_values["ratio"]["unit"] == "branches"
    assert widget.color_values["gaps"] == {
        "Missing baseline": ["full.py", "new.py"],
        "No branches": ["none.py"],
    }
    assert widget.color_bar["title"] == "Branch coverage change (pp)"
    assert widget.value_unit == "missed"
    full, new, none, partial = widget.data["children"]
    assert full["value"] == none["value"] == 0
    assert new == {"label": "new", "value": 2}  # current area, no comparison
    assert partial["value"] == 3
    assert partial["metadata"] == {"coverage": [1, 4], "baseline": [1, 2]}
    assert widget.title == dict(
        align="start",
        subtitle=(
            "Run 2 · Current coverage 37.50% · 3/8 branches · 5 missed"
            " · 0 files unmeasured"
        ),
    )


@pytest.mark.parametrize(
    ("hits", "total", "rate"),
    [(0, 0, "N/A"), (1, 30000, ">0%"), (29999, 30000, "<100%")],
)
def test_coverage_summary(tmp_path: Path, hits: int, total: int, rate: str) -> None:
    """Separate empty reports and nearly complete or untouched packages."""
    (tmp_path / "module.py").write_text("value = 1")
    widget = mv.pkg_hierarchy(
        tmp_path,
        coverage={"files": {"module.py": _record(hits, total)}},
        coverage_root=tmp_path,
        show_summary=True,
    )
    assert widget.title["subtitle"].startswith(f"Current coverage {rate} ·")


@pytest.mark.parametrize(
    ("options", "match"),
    [
        (dict(size_by="missed"), "requires coverage"),
        (dict(coverage_metric="functions"), "Invalid coverage_metric"),
        (dict(size_by="bytes"), "Invalid size_by"),
        (dict(coverage={"file.py": 50}, coverage_metric="branches"), "--branch"),
    ],
)
def test_coverage_options(tmp_path: Path, options: dict[str, Any], match: str) -> None:
    """Reject missing counts and unknown modes."""
    (tmp_path / "file.py").write_text("value = 1")
    with pytest.raises(ValueError, match=match):
        mv.pkg_hierarchy(tmp_path, **options)


def test_pkg_label_settings(tmp_path: Path) -> None:
    """Keep source-line counts independent of statement coverage."""
    (tmp_path / "module.py").write_text("# comment\n\nvalue = 1\nvalue += 1\n")
    plain = mv.pkg_hierarchy(tmp_path)
    assert isinstance(plain, mv.treemap)
    assert plain.metric_labels == plain.value_labels == "never"
    lines = mv.pkg_hierarchy(tmp_path, line_labels="always")
    assert isinstance(lines, mv.treemap)
    assert lines.data["children"][0]["value"] == 2
    assert lines.value_labels == "always"
    assert lines.value_unit == "LOC"
    assert lines.metric_labels == "never"
    coverage = {"module.py": 75}
    both = mv.pkg_hierarchy(tmp_path, coverage=coverage, line_labels=2)
    assert isinstance(both, mv.treemap)
    assert both.metric_labels == "auto"
    assert both.value_labels == 2
    hidden = mv.pkg_hierarchy(
        tmp_path, coverage=coverage, coverage_labels="never", line_labels="never"
    )
    assert isinstance(hidden, mv.treemap)
    assert hidden.metric_labels == hidden.value_labels == "never"
    with pytest.raises(ValueError, match="coverage_labels requires coverage"):
        mv.pkg_hierarchy(tmp_path, coverage_labels=1)
    with pytest.raises(ValueError, match="require a treemap"):
        mv.pkg_hierarchy(tmp_path, kind="sunburst", line_labels="auto")
    with pytest.raises(TypeError, match="coverage_labels instead of metric_labels"):
        mv.pkg_hierarchy(
            tmp_path, coverage=coverage, metric_labels="always", coverage_labels="never"
        )
    with pytest.raises(TypeError, match="line_labels instead of value_labels"):
        mv.pkg_hierarchy(tmp_path, line_labels=2, value_labels="never")


@pytest.mark.parametrize(
    "contents",
    [
        '{"module.py": 0, "module.py": 100}',
        '{"files": {"module.py": {}, "module.py": {}}}',
        '{"files":{"module.py":{"summary":{"covered_lines":0,"covered_lines":1}}}}',
    ],
)
def test_duplicate_coverage_json(tmp_path: Path, contents: str) -> None:
    """Reject duplicate keys before decoding can silently replace a score."""
    (tmp_path / "module.py").write_text("value = 1")
    report = tmp_path / "coverage.json"
    report.write_text(contents)
    with pytest.raises(ValueError, match="Duplicate coverage JSON key"):
        mv.pkg_hierarchy(tmp_path, coverage=report)


@pytest.mark.parametrize("kind", KINDS)
def test_compare_coverage(tmp_path: Path, kind: Kind) -> None:
    """Remap both CI checkouts and compare only files measured on both revisions."""
    package = tmp_path / "pkg"
    package.mkdir()
    (package / "nested").mkdir()
    for name in ("code", "empty", "nested/module", "new"):
        (package / f"{name}.py").write_text("value = 1")
    current = {
        "files": {
            "/ci/src/pkg/code.py": _record(8, 10),
            "/ci/src/pkg/empty.py": _record(0, 0),
            "/ci/src/pkg/nested/module.py": _record(1, 2),
            "/ci/src/pkg/new.py": _record(5, 5),
        }
    }
    baseline = tmp_path / "base.json"
    baseline.write_text(
        json.dumps(
            {
                "files": {
                    r"D:\build\pkg\code.py": _record(1, 4),
                    r"D:\build\pkg\empty.py": _record(9, 10),
                    r"D:\build\pkg\nested\module.py": _record(0, 0),
                }
            }
        )
    )
    widget = mv.pkg_hierarchy(
        package,
        kind=kind,
        coverage=current,
        coverage_baseline=baseline,
        coverage_path_map={
            "/ci": tmp_path / "unused",
            "/ci/src/": tmp_path,
            "D:/build": tmp_path,
        },
    )
    assert widget.color_values["baseline_key"] == "baseline"
    assert widget.color_values["ratio"]["unit"] == "statements"
    assert widget.color_scale == {"scheme": "interpolateRdYlGn", "symmetric": True}
    assert widget.value_unit == "LOC"
    assert widget.color_values["gaps"] == {
        "No statements": ["empty.py"],
        "No baseline statements": ["nested/module.py"],
        "Missing baseline": ["new.py"],
    }
    code, empty, nested, new = widget.data["children"]
    assert code["metadata"] == {"coverage": [8, 10], "baseline": [1, 4]}
    assert "metadata" not in empty
    assert "metadata" not in nested["children"][0]
    assert "metadata" not in new


@pytest.mark.parametrize(
    "baseline", [{"module.py": 0}, {"files": {"module.py": _record(0, 4)}}]
)
def test_compare_percentages(tmp_path: Path, baseline: dict[str, Any]) -> None:
    """File percentages compare with either input type and cannot imply group rates."""
    (tmp_path / "module.py").write_text("value = 1")
    widget = mv.pkg_hierarchy(
        tmp_path,
        coverage={"module.py": 50},
        coverage_baseline=baseline,
        coverage_root=tmp_path,
        color_scale="interpolatePiYG",
        color_bar=None,
    )
    assert widget.data["children"][0]["metadata"] == {"coverage": 0.5, "baseline": 0}
    assert "ratio" not in widget.color_values
    assert widget.color_bar is None
    assert widget.color_scale == {"scheme": "interpolatePiYG", "symmetric": True}


@pytest.mark.parametrize(("hits", "percent"), [(72, 57.6), (101, 80.8)])
def test_equal_coverage_inputs(tmp_path: Path, hits: int, percent: float) -> None:
    """A one-ulp discrepancy would paint an unchanged file as a gain or loss."""
    path = tmp_path / "module.py"
    path.write_text("value = 1")
    counts = {"files": {str(path): _record(hits, 125)}}
    rates = {str(path): percent}
    for current, baseline in ((counts, rates), (rates, counts)):
        chart = mv.pkg_hierarchy(tmp_path, coverage=current, coverage_baseline=baseline)
        metadata = chart.data["children"][0]["metadata"]
        assert metadata["coverage"] == metadata["baseline"] == hits / 125


def test_coverage_path_validation(tmp_path: Path) -> None:
    """Mappings require whole absolute prefixes and cannot create duplicate paths."""
    for name in ("left", "right"):
        (tmp_path / f"{name}.py").write_text("value = 1")
    with pytest.raises(ValueError, match="coverage_baseline requires coverage"):
        mv.pkg_hierarchy(tmp_path, coverage_baseline={"left.py": 10})
    with pytest.raises(ValueError, match="both reports"):
        mv.pkg_hierarchy(
            tmp_path, coverage={"left.py": 10}, coverage_baseline={"right.py": 5}
        )
    with pytest.raises(ValueError, match="absolute coverage prefix"):
        mv.pkg_hierarchy(
            tmp_path, coverage={"left.py": 10}, coverage_path_map={"src": tmp_path}
        )
    with pytest.raises(ValueError, match="No coverage data"):
        mv.pkg_hierarchy(
            tmp_path,
            coverage={"/src2/left.py": 10},
            coverage_path_map={"/src": tmp_path},
        )
    with pytest.raises(ValueError, match="Duplicate coverage entries"):
        mv.pkg_hierarchy(
            tmp_path,
            coverage={"left.py": 0, "/src/left.py": 100},
            coverage_path_map={"/src": tmp_path},
        )


def test_pkg_coverage_percentages(tmp_path: Path) -> None:
    """Accept absolute and package-relative percentages without inventing counts."""
    for name in ("left", "right"):
        (tmp_path / f"{name}.py").write_text("value = 1")
    alias = tmp_path / "link"
    alias.symlink_to(tmp_path, target_is_directory=True)
    coverage = {f"{tmp_path}/left.py": 0, "right.py": 87.5}
    widget = mv.pkg_hierarchy(
        alias, coverage=coverage, color_bar=None, color_scale="interpolateCividis"
    )
    assert widget.data["label"] == alias.name
    assert widget.color_bar is None
    assert isinstance(widget, mv.treemap)
    assert widget.metric_labels == widget.value_labels == "auto"
    assert widget.color_scale == {"scheme": "interpolateCividis", "value_range": [0, 1]}
    assert "metadata" not in widget.data
    scores = [node["metadata"]["coverage"] for node in widget.data["children"]]
    assert scores == [0, 0.875]
    with pytest.raises(TypeError, match=r"coverage\.py"):
        mv.pkg_hierarchy(tmp_path, coverage=coverage, show_summary=True)
    with pytest.warns(UserWarning, match="percentages are at most 1"):
        tiny = mv.pkg_hierarchy(tmp_path, coverage={"left.py": 0.875})
    assert tiny.data["children"][0]["metadata"]["coverage"] == 0.875 / 100
    assert tiny.color_scale["scheme"] == "interpolateRdYlGn"
    with pytest.raises(ValueError, match="Duplicate"):
        mv.pkg_hierarchy(tmp_path, coverage={**coverage, f"{alias}/left.py": 1})
    with pytest.raises(ValueError, match="color_values"):
        mv.pkg_hierarchy(
            tmp_path, coverage=coverage, color_values={"key": "covered_lines"}
        )


@pytest.mark.parametrize(
    "coverage",
    [
        {"file.py": 0, "missing.py": 90, "typo.py": 80},
        {
            "files": {
                name: _record(0, 5) for name in ("file.py", "missing.py", "typo.py")
            }
        },
    ],
)
def test_pkg_coverage_unmatched_paths(tmp_path: Path, coverage: dict[str, Any]) -> None:
    """Warn about unmatched paths even when another file matches."""
    (tmp_path / "file.py").write_text("value = 1")
    with pytest.warns(
        UserWarning, match="Unmatched coverage paths: 2.*missing.py"
    ) as caught:
        mv.pkg_hierarchy(tmp_path, coverage=coverage, coverage_root=tmp_path)
    assert len(caught) == 1


def test_statement_only_report(tmp_path: Path) -> None:
    """A fully covered statement report has no branch counts or missed area."""
    path = tmp_path / "file.py"
    path.write_text("value = 1")
    report = {"files": {str(path): _record(1, 1)}}
    with pytest.raises(ValueError, match="covered_branches"):
        mv.pkg_hierarchy(tmp_path, coverage=report, coverage_metric="branches")
    with pytest.raises(ValueError, match="No missed statements"):
        mv.pkg_hierarchy(tmp_path, coverage=report, size_by="missed")


@pytest.mark.parametrize(
    ("coverage", "match"),
    [
        *[({"file.py": value}, "percentage") for value in (101, True, np.nan)],
        ({"file.py": 100, "./file.py": 0}, "Duplicate"),
        ({"other/file.py": 0}, "No coverage data"),
        *[
            ({"files": {"file.py": row}}, "counts")
            for row in ({}, _record(3, 2), _record(0.2, 1), _record(hits=True, total=1))
        ],
    ],
)
def test_invalid_pkg_coverage(
    tmp_path: Path, coverage: dict[str, Any], match: str
) -> None:
    """Reject invalid or unrelated reports rather than drawing a misleading chart."""
    (tmp_path / "file.py").write_text("value = 1")
    with pytest.raises(ValueError, match=match):
        mv.pkg_hierarchy(tmp_path, coverage=coverage)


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
        (mv.pkg_hierarchy, "no/such/dir", {}, ValueError, "No Python code in 'no/"),
        *[
            (plot, data, {"kind": "pie"}, ValueError, "Invalid kind='pie'")
            for plot, data in (
                (mv.chem_sys_hierarchy, ["Fe"]),
                (mv.chem_env_hierarchy, ["O:6"]),
                (mv.pkg_hierarchy, mv.__path__[0]),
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
