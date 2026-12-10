"""Chemical system and chemical environment hierarchies as sunburst or treemap
widgets. Space group sunbursts are ``matterviz.spacegroup_sunburst`` widgets, which
count space groups (and analyze structures) in the browser.
"""

from __future__ import annotations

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


def _check_options(overflow: str, kind: str = "sunburst") -> None:
    """Reject invalid overflow modes and widget kinds before preparing plot data."""
    if overflow not in ("other", "drop"):
        raise ValueError(f"Invalid {overflow=}, must be 'other' or 'drop'")
    if kind not in _WIDGETS:
        raise ValueError(f"Invalid {kind=}, must be 'sunburst' or 'treemap'")


def _limit_nodes(
    nodes: list[dict[str, Any]],
    limit: int | None,
    overflow: Literal["other", "drop"],
    *,
    parent_id: str = "",
) -> list[dict[str, Any]]:
    """Keep the largest siblings and optionally sum omitted values into Other. Stays
    in Python since each level takes its own limit, while MatterViz's
    ``max_children`` caps every level alike.

    Raises:
        ValueError: If limit is below 1 (None means no limit).
    """
    if limit is not None and limit < 1:
        raise ValueError(f"Slice limits must be at least 1 or None, got {limit=}")
    if limit is None or len(nodes) <= limit:
        return nodes
    ranked = sorted(nodes, key=lambda node: node["value"], reverse=True)
    kept = ranked[:limit]
    if overflow == "other":
        omitted = ranked[limit:]
        kept.append(
            {
                # Native max_children and min_fraction reserve the sibling ID "Other".
                "id": f"{parent_id}/__omitted__" if parent_id else "__omitted__",
                "label": f"Other ({len(omitted)} more not shown)",
                "value": sum(node["value"] for node in omitted),
            }
        )
    return kept


def chem_sys_hierarchy(
    data: Sequence[FormulaLike],
    *,
    kind: Literal["sunburst", "treemap"] = "sunburst",
    group_by: FormulaGroupBy = "chem_sys",
    max_systems: int | None = None,
    overflow: Literal["other", "drop"] = "other",
    **kwargs: Any,
) -> SunburstWidget | TreemapWidget:
    """Show chemical systems within each arity as an interactive sunburst or treemap.

    Input can contain formulas, chemical systems such as ``"Fe-O"``, compositions,
    and structures. Set ``group_by="formula"`` or ``"reduced_formula"`` to add formula
    leaves. A positive ``max_systems`` keeps the most frequent systems per arity
    (alphabetical ties) and all their formulas. ``overflow="other"`` combines the rest
    in one leaf per arity; ``"drop"`` excludes their counts. Additional options,
    such as ``label_text`` and ``max_depth``, go to the widget.
    """
    _check_options(overflow, kind)
    counts = count_formulas(data, group_by=group_by)
    roots = []
    for arity, group in counts.groupby("arity_name", sort=False):
        # count_formulas orders systems alphabetically, providing a stable tiebreaker.
        totals = group.groupby("chem_sys", sort=False)["count"].sum()
        systems = [
            {"id": f"{arity}/{system}", "label": system, "value": count}
            for system, count in totals.items()
        ]
        children = _limit_nodes(systems, max_systems, overflow, parent_id=str(arity))
        if group_by != "chem_sys":
            by_system = {node["label"]: node for node in children}
            for system, formula, count in zip(
                group["chem_sys"], group["formula"], group["count"], strict=True
            ):
                if (node := by_system.get(system)) is not None:
                    node.setdefault("children", []).append(
                        {
                            "id": f"{node['id']}/{formula}",
                            "label": formula,
                            "value": count,
                        }
                    )
            # All native value modes sum leaves. An explicit branch value would
            # double count its formulas when the widget uses remainder mode.
            for node in children:
                if "children" in node:
                    del node["value"]
        roots.append({"id": arity, "label": arity, "children": children})
    return _WIDGETS[kind](roots, **kwargs)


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
    max_coordination_numbers: int | None = None,
    max_environments: int | None = None,
    overflow: Literal["other", "drop"] = "other",
    **kwargs: Any,
) -> SunburstWidget | TreemapWidget:
    """Show coordination numbers and their chemical environments as a sunburst or
    treemap.

    Takes precomputed coordination environments of one or several structures: per
    structure a list of per-site ChemEnv symbols (e.g. ``"O:6"``) or
    ``(coordination number, symbol)`` pairs, or a pymatgen
    LightStructureEnvironments (e.g. from LocalGeometryFinder with
    SimplestChemenvStrategy). With normalize=True, each non-empty structure
    contributes one total count before pruning. Limit the most frequent
    coordination numbers and environments per coordination number with
    max_coordination_numbers and max_environments (coordination numbers ranked by
    their full counts, ties by coordination number and environment symbol). Mode
    "other" combines omitted counts into one leaf per group; "drop" omits them.
    Additional options go to the widget.

    Raises:
        ValueError: If no structure has a site environment, or for invalid limits,
            overflow or kind.
        TypeError: For site environments other than symbols or (CN, symbol) pairs.
    """
    _check_options(overflow, kind)
    is_single = has_class(environments, _LIGHT_STRUCTURE_ENVIRONMENTS) or (
        len(environments) > 0 and _is_site_env(environments[0])
    )
    counts: defaultdict[tuple[int, str], list[float]] = defaultdict(list)
    for struct_envs in [environments] if is_single else environments:
        site_envs = site_environments(struct_envs)
        for env in site_envs:
            counts[env].append(1 / len(site_envs) if normalize else 1)
    if not counts:
        raise ValueError("No site environments to plot")

    by_coord_num: defaultdict[int, list[dict[str, Any]]] = defaultdict(list)
    for (coord_num, symbol), weights in sorted(counts.items()):
        by_coord_num[coord_num].append(
            dict(id=f"CN {coord_num}/{symbol}", label=symbol, value=fsum(weights))
        )
    nodes = [
        dict(
            id=f"CN {coord_num}",
            label=f"CN {coord_num}",
            children=children,
            value=fsum(child["value"] for child in children),
        )
        for coord_num, children in by_coord_num.items()
    ]
    roots = _limit_nodes(nodes, max_coordination_numbers, overflow)
    for root in roots:
        if children := root.get("children"):
            root["children"] = _limit_nodes(
                children, max_environments, overflow, parent_id=root["id"]
            )
            del root["value"]  # The renderer derives branch totals from visible leaves.
    return _WIDGETS[kind](roots, **kwargs)
