"""Chemical system, chemical environment and Python package hierarchies as sunburst
or treemap widgets. Space group sunbursts are ``matterviz.spacegroup_sunburst``
widgets, which count space groups (and analyze structures) in the browser.
"""

from __future__ import annotations

import json
import ntpath
import os
import posixpath
import tokenize
import warnings
from collections import defaultdict
from collections.abc import Mapping
from fractions import Fraction
from math import fsum
from numbers import Integral, Real
from typing import TYPE_CHECKING, Any, Literal

from matterviz.compositions import count_formulas
from matterviz.interop import has_class
from matterviz.widgets._normalize import with_defaults
from matterviz.widgets.sunburst import SunburstWidget
from matterviz.widgets.treemap import TreemapWidget


if TYPE_CHECKING:
    from collections.abc import Sequence

    from matterviz.typing import FormulaGroupBy, FormulaLike


_WIDGETS = {"sunburst": SunburstWidget, "treemap": TreemapWidget}


def _widget(kind: str, **traits: Any) -> SunburstWidget | TreemapWidget:
    """The sunburst or treemap widget of ``kind`` with the given traits."""
    if kind not in _WIDGETS:
        raise ValueError(f"Invalid {kind=}, must be 'sunburst' or 'treemap'")
    return _WIDGETS[kind](**traits)


def chem_sys_hierarchy(
    data: Sequence[FormulaLike],
    *,
    kind: Literal["sunburst", "treemap"] = "sunburst",
    group_by: FormulaGroupBy = "chem_sys",
    **kwargs: Any,
) -> SunburstWidget | TreemapWidget:
    """Show chemical systems within each arity as an interactive sunburst or treemap.

    Input can contain formulas, chemical systems such as ``"Fe-O"``, compositions,
    and structures. Set ``group_by="formula"`` or ``"reduced_formula"`` to add formula
    leaves. Only the counts (``chem_sys_counts``) are sent: MatterViz builds the tree,
    most frequent systems first. Additional options go to the widget, e.g.
    ``max_children=[0, 20]`` to keep every arity and its 20 most frequent systems,
    the rest folded into an "Other" that opens on click.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.chem_sys_hierarchy(["Fe2O3", "FeO", "Li2O"], kind="treemap")
        >>> widget.chem_sys_counts
        [{'chem_sys': 'Fe-O', 'count': 2}, {'chem_sys': 'Li-O', 'count': 1}]
    """
    counts = count_formulas(data, group_by=group_by).to_dict("records")
    return _widget(kind, chem_sys_counts=counts, **kwargs)


_LIGHT_STRUCTURE_ENVIRONMENTS = (
    "pymatgen.analysis.chemenv.coordination_environments.structure_environments."
    "LightStructureEnvironments"
)
# (coordination number, environment symbol) of one site, or a ChemEnv symbol such
# as "O:6" whose number after the colon is the coordination number
type SiteEnvironment = tuple[int, str] | str
# per-site environments of one structure, or a pymatgen LightStructureEnvironments
type StructureEnvironments = Sequence[SiteEnvironment] | Any


def _is_site_env(obj: Any) -> bool:
    """Whether obj is one site's environment: a symbol or (CN, symbol) pair."""
    if isinstance(obj, str):
        return True
    return (
        isinstance(obj, tuple | list)
        and len(obj) == 2
        and isinstance(obj[0], Integral)
        and isinstance(obj[1], str)
    )


def _site_env(env: SiteEnvironment) -> tuple[int, str]:
    """(coordination number, symbol) of a site environment.

    Raises:
        ValueError: For symbols not ending in ":<coordination number>".
        TypeError: For anything but a symbol or (CN, symbol) pair.
    """
    if not _is_site_env(env):
        raise TypeError(
            "Expected site environments as ChemEnv symbols (e.g. 'O:6') or "
            f"(coordination number, symbol) pairs, got {env!r}"
        )
    if not isinstance(env, str):
        return int(env[0]), env[1]
    _, _, coord_num = env.rpartition(":")
    if not coord_num.isdigit():
        raise ValueError(
            f"No coordination number after ':' in {env!r}, pass (coordination "
            "number, symbol) pairs instead"
        )
    return int(coord_num), env


def site_environments(envs: StructureEnvironments) -> list[tuple[int, str]]:
    """(coordination number, symbol) of each site of one structure, from per-site
    symbols or (CN, symbol) pairs, or from a pymatgen LightStructureEnvironments
    (each site's environment of highest ``ce_fraction``; sites it left unclassified,
    e.g. anions with ``only_cations=True``, are skipped).
    """
    if has_class(envs, _LIGHT_STRUCTURE_ENVIRONMENTS):
        light_envs: Any = envs
        return [
            _site_env(max(site_envs, key=lambda env: env["ce_fraction"])["ce_symbol"])
            for site_envs in light_envs.coordination_environments
            if site_envs
        ]
    return [_site_env(env) for env in envs]


def chem_env_hierarchy(
    environments: StructureEnvironments | Sequence[StructureEnvironments],
    *,
    kind: Literal["sunburst", "treemap"] = "sunburst",
    normalize: bool = False,
    **kwargs: Any,
) -> SunburstWidget | TreemapWidget:
    """Show coordination numbers and their chemical environments as a sunburst or
    treemap.

    Takes precomputed coordination environments of one or several structures: per
    structure a list of per-site ChemEnv symbols (e.g. ``"O:6"``) or
    ``(coordination number, symbol)`` pairs, or a pymatgen
    LightStructureEnvironments (e.g. from LocalGeometryFinder with
    SimplestChemenvStrategy). With normalize=True, each non-empty structure
    contributes one total count. Additional options go to the widget, e.g.
    ``max_children=[4, 3]`` to keep the 4 most frequent coordination numbers and
    the 3 most frequent environments of each, the rest folded into an "Other" that
    opens on click.

    Raises:
        ValueError: If no structure has a site environment, or for an invalid kind.
        TypeError: For site environments other than symbols or (CN, symbol) pairs.
    """
    is_single = has_class(environments, _LIGHT_STRUCTURE_ENVIRONMENTS) or (
        len(environments) > 0 and _is_site_env(environments[0])
    )
    weights: defaultdict[tuple[int, str], list[float]] = defaultdict(list)
    for struct_envs in [environments] if is_single else environments:
        site_envs = site_environments(struct_envs)
        for env in site_envs:
            weights[env].append(1 / len(site_envs) if normalize else 1)
    if not weights:
        raise ValueError("No site environments to plot")

    by_coord_num: defaultdict[str, list[dict[str, Any]]] = defaultdict(list)
    for (coord_num, symbol), env_weights in sorted(weights.items()):
        label = f"CN {coord_num}"
        by_coord_num[label].append(
            dict(id=f"{label}/{symbol}", label=symbol, value=fsum(env_weights))
        )
    roots = [
        dict(id=label, label=label, children=children)
        for label, children in by_coord_num.items()
    ]
    return _widget(kind, data=roots, **kwargs)


type _Path = str | os.PathLike[str]
type _Coverage = _Path | Mapping[str, Any]
type _CoverageMetric = Literal["statements", "branches"]
type _Score = tuple[int, int] | float
type _LabelMode = Literal["never", "always", "auto"] | int


def _unique_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    """Reject duplicate keys before the JSON decoder can discard a score."""
    data = {}
    for key, value in pairs:
        if key in data:
            raise ValueError(f"Duplicate coverage JSON key: {key!r}")
        data[key] = value
    return data


def _coverage_prefixes(
    path_map: Mapping[_Path, _Path] | None,
) -> dict[str, str]:
    """Match complete path components, longest CI checkout prefix first."""
    if not path_map:
        return {}
    prefixes = {}
    for source, target in path_map.items():
        name = os.fspath(source).replace("\\", "/")
        if not (posixpath.isabs(name) or ntpath.isabs(name)):
            raise ValueError(f"Expected an absolute coverage prefix, got {source!r}")
        prefix = f"{posixpath.normpath(name).rstrip('/')}/"
        if prefix in prefixes:
            raise ValueError(f"Duplicate coverage prefix: {prefix!r}")
        prefixes[prefix] = os.path.abspath(target)
    return dict(sorted(prefixes.items(), key=lambda item: -len(item[0])))


def _coverage_score(
    name: str, record: Any, metric: _CoverageMetric, *, report: bool
) -> _Score:
    """Read counts separately because percent_covered can blend lines and branches."""
    match report, record:
        case False, _ if metric == "branches":
            raise ValueError("Branch coverage requires a report with --branch")
        case False, Real() if not isinstance(record, bool) and 0 <= record <= 100:
            # Round once, so e.g. 57.6% and 72/125 compare as exactly equal.
            return float(Fraction(str(record)) / 100)
        case False, _:
            raise ValueError(f"Expected a coverage percentage in [0, 100] for {name}")
        case True, {"summary": summary} if isinstance(summary, Mapping):
            key = "covered_branches" if metric == "branches" else "covered_lines"
            hits, total = summary.get(key), summary.get(f"num_{metric}")
        case _:
            raise ValueError(f"Missing coverage counts for {name}")
    if type(hits) is not int or type(total) is not int or not 0 <= hits <= total:
        raise ValueError(
            f"Invalid coverage counts for {name}: {key}={hits}, num_{metric}={total}"
        )
    return hits, total


def _coverage_scores(
    coverage: _Coverage,
    base: _Path | None,
    package: str,
    leaves: dict[str, dict[str, Any]],
    prefixes: dict[str, str],
    metric: _CoverageMetric,
) -> dict[str, _Score]:
    """Validate a report and keep scores for files in the plotted source tree."""
    if not isinstance(coverage, Mapping):
        base = base or os.path.dirname(os.path.abspath(coverage))
        with open(coverage, encoding="utf-8") as file:
            coverage = json.load(file, object_pairs_hook=_unique_keys)
    if not isinstance(coverage, Mapping):
        raise TypeError("Expected a coverage.py JSON report or file percentages")
    report = "files" in coverage
    base = base or (os.getcwd() if report else package)
    files = coverage.get("files", coverage)
    if not isinstance(files, Mapping):
        raise TypeError("Expected a mapping of files in the coverage report")
    seen: set[str] = set()
    unmatched = []
    scores: dict[str, _Score] = {}
    max_fraction = 0.0
    for filename, record in files.items():
        name = os.fspath(filename).replace("\\", "/")
        if prefixes and (posixpath.isabs(name) or ntpath.isabs(name)):
            name = posixpath.normpath(name)
            for prefix, target in prefixes.items():
                if name.startswith(prefix):
                    name = f"{target}/{name[len(prefix) :]}"
                    break
        path = os.path.realpath(name if os.path.isabs(name) else f"{base}/{name}")
        if path in seen:
            raise ValueError(f"Duplicate coverage entries for {path}")
        seen.add(path)
        score = _coverage_score(name, record, metric, report=report)
        if path in leaves:
            scores[path] = score
            if isinstance(score, float):
                max_fraction = max(max_fraction, score)
        # A project-wide report can legitimately include other packages and tests.
        elif not os.path.isfile(path) or (
            path.startswith(f"{package}{os.sep}") and score != (0, 0)
        ):
            unmatched.append(name)
    if not scores:
        raise ValueError(f"No coverage data for Python code in {package!r}")
    if unmatched:
        warnings.warn(
            f"Unmatched coverage paths: {len(unmatched)} in {package!r}"
            f" (e.g. {unmatched[0]!r}). Check coverage_root, coverage_path_map"
            " and the source revision.",
            stacklevel=3,
        )
    if 0 < max_fraction <= 0.01:
        warnings.warn(
            "All matched percentages are at most 1. File mappings use percentages "
            "from 0 to 100. Multiply fractions by 100 before plotting.",
            stacklevel=3,
        )
    return scores


def _coverage_gap(
    score: _Score | None,
    previous: _Score | None,
    metric: _CoverageMetric,
    *,
    compare: bool,
) -> str | None:
    """Why a file has no rate, prioritizing the current report."""
    if score is None:
        return "Unmeasured"
    if score == (0, 0):
        return f"No {metric}"
    if compare and previous is None:
        return "Missing baseline"
    if previous == (0, 0):
        return f"No baseline {metric}"
    return None


def _coverage_options(
    scores: dict[str, _Score],
    baseline: dict[str, _Score] | None,
    leaves: dict[str, dict[str, Any]],
    kwargs: dict[str, Any],
    *,
    root: str,
    metric: _CoverageMetric,
    missed: bool,
    show_summary: bool,
) -> dict[str, Any]:
    """Join reports once. Area and summary use all current files, deltas only pairs."""
    compare = baseline is not None
    counts = isinstance(next(iter(scores.values())), tuple)
    if (missed or show_summary) and not counts:
        raise TypeError("Missed counts and summaries require a coverage.py report")
    if baseline is not None:
        counts = counts and isinstance(next(iter(baseline.values())), tuple)
    covered = total = 0
    matched = False
    gaps: defaultdict[str, list[str]] = defaultdict(list)
    for path, leaf in leaves.items():
        score = scores.get(path)
        previous = baseline.get(path) if baseline is not None else None
        if missed or show_summary:
            hits, count = score if isinstance(score, tuple) else (0, 0)
            covered += hits
            total += count
            if missed:
                leaf["value"] = count - hits
        # Record original filenames before the chart groups siblings or drops
        # zero-area cells. Only relative paths belong in a shared widget.
        if reason := _coverage_gap(score, previous, metric, compare=compare):
            gaps[reason].append(os.path.relpath(path, root).replace(os.sep, "/"))
            if compare or score is None:
                continue
        metadata = {"coverage": score}
        if previous is not None:
            metadata["baseline"] = previous
            if not counts:
                # With a percentage-only input, neither side can be rolled up.
                metadata = {
                    key: val[0] / val[1] if isinstance(val, tuple) else val
                    for key, val in metadata.items()
                }
        leaf["metadata"] = metadata
        matched = True
    if not matched:
        raise ValueError("No files with measurable coverage in both reports")
    if missed and covered == total:
        raise ValueError(f"No missed {metric} to size the chart")
    if show_summary:
        kwargs["title"] = _coverage_title(
            kwargs.get("title"), metric, covered, total, len(leaves) - len(scores)
        )
    if isinstance(scheme := kwargs.get("color_scale"), str):
        kwargs["color_scale"] = dict(scheme=scheme)

    field: dict[str, Any] = dict(key="coverage", format=".2%", missing_color="#a1a1aa")
    if gaps:
        field["gaps"] = dict(gaps)
    if counts:
        field["ratio"] = dict(unit=metric, items="files")
    if compare:
        field.update(baseline_key="baseline", format="+.2f")
    title = "Branch coverage" if metric == "branches" else "Coverage"
    defaults = dict(
        color_values=field,
        color_scale=dict(scheme="interpolateRdYlGn", symmetric=True)
        if compare
        else dict(scheme="interpolateRdYlGn", value_range=[0, 1]),
        color_bar=dict(title=f"{title} change (pp)", tick_format=".2~f")
        if compare
        else dict(title=title, tick_format=".1%"),
    )
    return with_defaults(defaults, kwargs)


def _coverage_title(
    title: str | dict[str, Any] | None,
    metric: _CoverageMetric,
    covered: int,
    total: int,
    unmeasured: int,
) -> dict[str, Any]:
    """Append current package totals without rounding partial rates to 0% or 100%."""
    config = {"text": title} if isinstance(title, str) else title or {}
    rate = f"{covered / total:.2%}" if total else "N/A"
    if 0 < covered < total:
        rate = {"0.00%": ">0%", "100.00%": "<100%"}.get(rate, rate)
    summary = (
        f"Current coverage {rate} · {covered:,}/{total:,} {metric}"
        f" · {total - covered:,} missed"
        f" · {unmeasured:,} file{'s' if unmeasured != 1 else ''} unmeasured"
    )
    if subtitle := config.get("subtitle"):
        summary = f"{subtitle} · {summary}"
    return {**config, "subtitle": summary}


def _source_tree(
    path: str, name: str, leaves: dict[str, dict[str, Any]] | None
) -> dict[str, Any] | None:
    """Index visible modules by path when joining a report."""
    node: dict[str, Any]
    if os.path.isdir(path):
        children = {}
        with os.scandir(path) as entries:
            visible = sorted(entries, key=lambda entry: entry.name)
        for entry in visible:
            if entry.name.startswith(".") or not (
                entry.is_dir(follow_symlinks=False)
                or (entry.name.endswith(".py") and entry.is_file(follow_symlinks=False))
            ):
                continue
            if child := _source_tree(entry.path, entry.name, leaves):
                # Zoom IDs use labels. A plotted utils/ sorts before utils.py.
                if child["label"] in children:
                    child["label"] = entry.name
                children[child["label"]] = child
        if not children:
            return None
        node = dict(label=name, children=list(children.values()))
    elif name.endswith(".py"):
        with tokenize.open(path) as file:
            n_lines = sum(line.lstrip()[:1] not in ("", "#") for line in file)
        if not n_lines:
            return None
        node = dict(label=name.removesuffix(".py"), value=n_lines)
        if leaves is not None:
            leaves[path] = node
    else:
        return None
    return node


def pkg_hierarchy(
    pkg_dir: _Path,
    *,
    kind: Literal["sunburst", "treemap"] = "treemap",
    coverage: _Coverage | None = None,
    coverage_baseline: _Coverage | None = None,
    coverage_root: _Path | None = None,
    coverage_path_map: Mapping[_Path, _Path] | None = None,
    coverage_metric: _CoverageMetric = "statements",
    size_by: Literal["loc", "missed"] = "loc",
    show_summary: bool = False,
    coverage_labels: _LabelMode | None = None,
    line_labels: _LabelMode | None = None,
    **kwargs: Any,
) -> SunburstWidget | TreemapWidget:
    """Show the modules of the Python package in a directory as a treemap or sunburst,
    sized by their number of lines that aren't blank or comments. Skips hidden entries
    and symlinks inside the package. Additional options go to the widget.

    On treemaps, ``coverage_labels`` and ``line_labels`` independently put coverage
    and source line counts below the name. Both default to ``"auto"`` with
    coverage, filling spare space without shrinking the name, and ``"never"``
    otherwise. Use ``"always"`` or a positive depth (1 for the top level, unchanged
    by zoom) to shrink to fit. The minimum font size still applies.

    For statement coverage, run ``coverage json`` in the project root and pass
    ``coverage="coverage.json"`` or the loaded report from the same source revision.
    The chart sums (covered, total) counts in ``metadata.coverage`` for directories
    and grouped files. Set ``coverage_metric="branches"`` for branch counts instead.
    With a report, ``size_by="missed"`` uses missed statements or branches for
    area and count labels. ``show_summary=True`` adds a package-wide subtitle.
    Both use the current report, even when comparing against a baseline.
    Open chart controls to inspect files missing a score or baseline and files
    with no statements or branches, including those with zero area.
    Pass a mapping of file paths to percentages (0-100) to color just the files.
    Relative paths in a JSON report start at the report's directory (the working
    directory for a loaded report). Percentage maps use the package directory.
    Set ``coverage_root`` to override the base, e.g. for an artifact copied from CI.
    For absolute paths, ``coverage_path_map`` maps checkout prefixes to local
    directories. The longest matching prefix wins for both reports.
    Set ``coverage_baseline`` to compare against an earlier report in percentage
    points. Only files with scores in both reports contribute. Directory changes
    use each report's own totals. Percentage maps compare files only.
    Colors run from red (0%) through yellow to green (100%). Comparisons center
    yellow on zero, with losses in red and gains in green. Set ``color_scale``
    to choose another palette. Gray marks files without a score. Hatching marks
    groups with only some files measured. Hover or focus to see the counts.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.pkg_hierarchy(mv.__path__[0])
        >>> widget.data["label"], widget.data["children"][0]["label"]
        ('matterviz', '__init__')

    Raises:
        ValueError: For invalid coverage, no matching files, no code or an invalid kind.
    """
    root = os.path.realpath(pkg_dir)
    if coverage_metric not in ("statements", "branches"):
        raise ValueError(f"Invalid {coverage_metric=}")
    if size_by not in ("loc", "missed"):
        raise ValueError(f"Invalid {size_by=}")
    missed = size_by == "missed"
    for key, enabled in (
        ("coverage_root", coverage_root is not None),
        ("coverage_path_map", coverage_path_map is not None),
        ("coverage_baseline", coverage_baseline is not None),
        ("coverage_metric='branches'", coverage_metric == "branches"),
        ("size_by='missed'", missed),
        ("show_summary", show_summary),
    ):
        if enabled and coverage is None:
            raise ValueError(f"{key} requires coverage")
    for trait, option_name in (
        ("metric_labels", "coverage_labels"),
        ("value_labels", "line_labels"),
    ):
        if trait in kwargs:
            raise TypeError(f"pkg_hierarchy uses {option_name} instead of {trait}")
    if coverage is not None and "color_values" in kwargs:
        raise ValueError("coverage and color_values are mutually exclusive")
    default_labels: _LabelMode = (
        "auto" if coverage is not None and kind == "treemap" else "never"
    )
    coverage_labels = default_labels if coverage_labels is None else coverage_labels
    line_labels = default_labels if line_labels is None else line_labels
    if kind != "treemap" and (coverage_labels != "never" or line_labels != "never"):
        raise ValueError("coverage_labels and line_labels require a treemap")
    if coverage_labels != "never" and coverage is None:
        raise ValueError("coverage_labels requires coverage")
    if kind == "treemap":
        kwargs.update(metric_labels=coverage_labels, value_labels=line_labels)
    kwargs.setdefault("value_unit", "missed" if missed else "LOC")
    leaves: dict[str, dict[str, Any]] = {}
    # Match reports by canonical path but keep a symlink's name in saved zoom IDs.
    name = os.path.basename(os.path.abspath(pkg_dir))
    tree = _source_tree(root, name, leaves if coverage is not None else None)
    if tree is None:
        raise ValueError(f"No Python code in {pkg_dir!r}")
    if coverage is not None:
        paths = coverage_root, root, leaves, _coverage_prefixes(coverage_path_map)
        scores = _coverage_scores(coverage, *paths, coverage_metric)
        baseline = (
            _coverage_scores(coverage_baseline, *paths, coverage_metric)
            if coverage_baseline is not None
            else None
        )
        kwargs = _coverage_options(
            scores,
            baseline,
            leaves,
            kwargs,
            root=root if os.path.isdir(root) else os.path.dirname(root),
            metric=coverage_metric,
            missed=missed,
            show_summary=show_summary,
        )
    return _widget(kind, data=tree, **kwargs)
