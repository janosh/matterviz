"""Chemical system, chemical environment and Python package hierarchies as sunburst
or treemap widgets. Space group sunbursts are ``matterviz.spacegroup_sunburst``
widgets, which count space groups (and analyze structures) in the browser.
"""

from __future__ import annotations

import os
import tokenize
from collections import defaultdict
from math import fsum
from numbers import Integral
from typing import TYPE_CHECKING, Any, Literal

from matterviz.compositions import count_formulas
from matterviz.interop import has_class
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


def _source_tree(path: str) -> dict[str, Any] | None:
    """Node of a Python file or a directory containing some, None without code."""
    name = os.path.basename(path)
    if os.path.isdir(path):
        children = [
            node
            for entry in sorted(os.listdir(path))
            if entry[0] != "." and (node := _source_tree(f"{path}/{entry}"))
        ]
        return dict(label=name, children=children) if children else None
    if not name.endswith(".py"):
        return None
    with tokenize.open(path) as file:
        n_lines = sum(line.lstrip()[:1] not in ("", "#") for line in file)
    return dict(label=name.removesuffix(".py"), value=n_lines) if n_lines else None


def py_pkg_hierarchy(
    pkg_dir: str, *, kind: Literal["sunburst", "treemap"] = "treemap", **kwargs: Any
) -> SunburstWidget | TreemapWidget:
    """Show the modules of the Python package in a directory as a treemap or sunburst,
    sized by their number of lines that aren't blank or comments. Skips hidden files and
    directories such as ``.venv``. Additional options go to the widget, e.g.
    ``label_text="label+value"`` to show the line counts.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.py_pkg_hierarchy(mv.__path__[0])
        >>> widget.data["label"], widget.data["children"][0]["label"]
        ('matterviz', '__init__')

    Raises:
        ValueError: If the directory has no Python code, or for an invalid kind.
    """
    if (tree := _source_tree(os.path.abspath(pkg_dir))) is None:
        raise ValueError(f"No Python code in {pkg_dir!r}")
    return _widget(kind, data=tree, **kwargs)
