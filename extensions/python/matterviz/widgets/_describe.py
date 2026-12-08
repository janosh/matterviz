"""Structured, machine-parseable summaries of widget state (no browser).

``describe_widget`` returns a dict of facts derived purely from a widget's
synced traitlets -- useful for agents to reason about output, and as the basis
for ``to_html`` titles and ``render_report`` summaries. ``check_inputs`` returns
cheap warnings about empty/degenerate data before a (slow) headless render.
"""

from __future__ import annotations

import functools
import math
from collections import Counter, defaultdict
from collections.abc import Mapping
from typing import Any

import numpy as np

from matterviz.utils import element_symbols
from matterviz.widgets._binary import is_binary_envelope, series_column


def _minmax(values: Any) -> list[float] | None:
    """Find finite extrema in nested lists/tuples/mappings/arrays, ignoring bools."""
    minimum, maximum = math.inf, -math.inf
    stack = [values]
    while stack:
        item = stack.pop()
        if isinstance(item, (bool, np.bool_)):
            continue
        if isinstance(item, (int, float, np.integer, np.floating)):
            try:  # a huge int overflows float(); skip rather than raise
                num = float(item)
            except OverflowError:
                continue
            if math.isfinite(num):
                minimum, maximum = min(minimum, num), max(maximum, num)
        elif isinstance(item, np.ndarray) and item.dtype.kind in "iuf":
            if (finite := item[np.isfinite(item)]).size:
                minimum = min(minimum, float(finite.min()))
                maximum = max(maximum, float(finite.max()))
        elif isinstance(item, (list, tuple)):
            stack.extend(item)
        elif isinstance(item, Mapping):
            stack.extend(item.values())
    return [minimum, maximum] if minimum != math.inf else None


def _fmt_amount(amount: float) -> str:
    """Omit unit amounts and keep summed fractional occupancies readable."""
    text = f"{amount:.12g}" if isinstance(amount, float) else str(amount)
    return "" if text == "1" else text


def _composition_facts(amounts: Mapping[str, float]) -> dict[str, Any]:
    """Sorted elements and alphabetical formula, omitting unit amounts."""
    elements = sorted(amounts)
    return {
        "elements": elements,
        "formula": "".join(f"{elem}{_fmt_amount(amounts[elem])}" for elem in elements),
    }


def _structure_facts(struct: Any) -> dict[str, Any]:
    """Element counts (occupancies summed), formula, and site count from a
    serialized structure dict.
    """
    if not isinstance(struct, Mapping):
        return {}
    sites = struct.get("sites") or []
    counts: defaultdict[str, float] = defaultdict(float)
    for site in sites:
        entries = site.get("species") if isinstance(site, Mapping) else None
        for entry in entries if isinstance(entries, list) else []:
            if isinstance(entry, str):
                counts[entry] += 1
            elif isinstance(entry, Mapping) and isinstance(
                element := entry.get("element"), str
            ):
                occu = entry.get("occu")
                counts[element] += 1 if occu is None else occu
    return {"n_sites": len(sites), **(_composition_facts(counts) if counts else {})}


def _series_list(widget_data: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    """The dict-valued entries of a plot widget's ``series`` traitlet."""
    series = widget_data.get("series") or []
    return [series_item for series_item in series if isinstance(series_item, Mapping)]


# plot widget_type -> {axis: series column}, the first column holding the samples it
# draws. Histograms bin `values` along x (bin counts are computed in the renderer, so
# no y_range), box plots summarize raw `y` samples.
_PLOT_COLUMNS: dict[str, dict[str, str]] = {
    "scatter_plot": {"x": "x", "y": "y"},
    "bar_plot": {"x": "x", "y": "y"},
    "binned_scatter_plot": {"x": "x", "y": "y"},
    "scatter_plot_3d": {"x": "x", "y": "y", "z": "z"},
    "histogram": {"x": "values"},
    "box_plot": {"y": "y"},
}


def _xy_facts(widget_data: Mapping[str, Any], widget_type: str) -> dict[str, Any]:
    """Series count, point count (of the sample column), per-axis ranges, and labels
    for plot widgets.
    """
    series = _series_list(widget_data)
    samples = {
        axis: [series_column(srs, col) for srs in series]
        for axis, col in _PLOT_COLUMNS[widget_type].items()
    }
    point_samples = next(iter(samples.values()))
    facts: dict[str, Any] = {
        "n_series": len(series),
        "n_points": sum(0 if vals is None else len(vals) for vals in point_samples),
    }
    if labels := [srs.get("label") for srs in series if srs.get("label")]:
        facts["series_labels"] = labels
    for axis, axis_samples in samples.items():
        if (axis_range := _minmax(axis_samples)) is not None:
            facts[f"{axis}_range"] = axis_range
    return facts


def _entries_facts(widget_data: Mapping[str, Any]) -> dict[str, Any]:
    """Entry count and chemical system (elements with positive amounts, as MatterViz
    hulls count them) for convex-hull / chem-pot widgets.
    """
    entries = widget_data.get("entries") or []
    elements: set[str] = set()
    for entry in entries:
        comp = entry.get("composition") if isinstance(entry, Mapping) else None
        if isinstance(comp, Mapping):
            elements |= {
                str(key)
                for key, amt in comp.items()
                if isinstance(amt, int | float) and amt > 0
            }
    facts: dict[str, Any] = {"n_entries": len(entries)}
    if elements:
        facts["chemical_system"] = sorted(elements)
    return facts


def _describe_trajectory(data: Mapping[str, Any]) -> dict[str, Any]:
    """Frame count plus first-frame structure facts."""
    traj = data.get("trajectory")
    if not isinstance(traj, Mapping):
        return {"n_frames": 0}
    if is_binary_envelope(traj, "trajectory"):
        arrays = traj.get("arrays") or {}
        if missing := sorted({"positions", "numbers"} - set(arrays)):
            raise ValueError(
                f"binary trajectory envelope lacks arrays {missing}, has "
                f"{sorted(arrays)}"
            )
        positions, numbers = arrays["positions"], arrays["numbers"]
        atomic_numbers = np.frombuffer(
            numbers["data"], dtype=np.dtype(numbers["dtype"]).newbyteorder("<")
        )
        counts = {
            element_symbols[int(num)]: count
            for num, count in Counter(atomic_numbers.tolist()).items()
        }
        return {
            "n_frames": positions["shape"][0],
            "n_sites": len(atomic_numbers),
            **_composition_facts(counts),
        }
    if traj.get("@class") == "Trajectory":  # pymatgen Trajectory.as_dict()
        coords = traj["coords"]
        if isinstance(coords, dict):  # MontyEncoder array {"@module": "numpy", ...}
            coords = coords["data"]
        return {"n_frames": len(coords), "n_sites": len(traj["species"])}
    frames = traj.get("frames") or []
    facts: dict[str, Any] = {"n_frames": len(frames)}
    if frames and isinstance(frames[0], Mapping):
        facts |= _structure_facts(frames[0].get("structure"))
    return facts


def _describe_periodic_table(data: Mapping[str, Any]) -> dict[str, Any]:
    """Element count and value range for a periodic-table heatmap, plus the number
    of elements with tile plots.
    """
    facts: dict[str, Any] = {"n_elements": 0}
    if tile_plots := data.get("tile_plots"):
        facts["n_tile_plots"] = len(tile_plots)
    values = data.get("heatmap_values")
    if not isinstance(values, (Mapping, list, tuple)):
        return facts
    # count_elements fills missing elements with NaN, which syncs as None
    entries = values.values() if isinstance(values, Mapping) else values
    facts["n_elements"] = sum(val is not None for val in entries)
    if (value_range := _minmax(values)) is not None:
        facts["value_range"] = value_range
    return facts


def _describe_heatmap_matrix(data: Mapping[str, Any]) -> dict[str, Any]:
    """Grid shape and value range for a heatmap matrix."""
    facts: dict[str, Any] = {
        "shape": [len(data.get("x_items") or []), len(data.get("y_items") or [])]
    }
    if (value_range := _minmax(data.get("values"))) is not None:
        facts["value_range"] = value_range
    return facts


def _describe_composition(data: Mapping[str, Any]) -> dict[str, Any]:
    """Elements and formula for a composition."""
    comp = data.get("composition")
    if not isinstance(comp, Mapping):
        return {}
    amounts = {
        str(elem): amount
        for elem, amount in comp.items()
        if isinstance(amount, (int, float))
    }
    return _composition_facts(amounts) if amounts else {}


def _payload_sequences(
    payloads: Any, value_key: str, *, spin_keyed: bool = False
) -> list[list[Any]] | None:
    """The ``value_key`` lists of one payload or of a ``{label: payload}`` mapping
    (None if neither). With ``spin_keyed``, a value may also be a ``{spin: list}``
    mapping (pymatgen band structures key ``bands`` by spin), contributing each list.
    """
    if not isinstance(payloads, Mapping):
        return None

    def lists_of(value: Any) -> list[list[Any]] | None:
        """A value's lists: itself if a list, its spin channels' lists, else None."""
        if isinstance(value, (list, tuple)):
            return [value]
        if (
            spin_keyed
            and isinstance(value, Mapping)
            and value
            and all(isinstance(channel, (list, tuple)) for channel in value.values())
        ):
            return list(value.values())
        return None

    if (single := lists_of(payloads.get(value_key))) is not None:
        return single
    sequences = [
        seq
        for payload in payloads.values()
        if isinstance(payload, Mapping)
        and (seqs := lists_of(payload.get(value_key))) is not None
        for seq in seqs
    ]
    return sequences or None


def _describe_spacegroups(data: Mapping[str, Any]) -> dict[str, Any]:
    """Count of space groups given and of structures to analyze in the browser."""
    structures = data.get("structures") or {}
    return {
        "n_entries": sum((data.get("data") or {}).values()),
        "n_structures": 1
        if isinstance(structures.get("sites"), list)
        else len(structures),
    }


def _describe_spectral(
    data: Mapping[str, Any],
    *,
    data_key: str,
    value_key: str,
    count_key: str,
    range_key: str | None = None,
    spin_keyed: bool = False,
) -> dict[str, Any]:
    """Count (and optionally range) a field from one payload or named payloads,
    summing spin channels of ``{spin: list}`` values when ``spin_keyed``.
    """
    sequences = _payload_sequences(data.get(data_key), value_key, spin_keyed=spin_keyed)
    if not sequences:
        return {}
    facts: dict[str, Any] = {count_key: sum(map(len, sequences))}
    if range_key is not None and (value_range := _minmax(sequences)) is not None:
        facts[range_key] = value_range
    return facts


def _describe_dos(data: Mapping[str, Any]) -> dict[str, Any]:
    """Energy (electronic) or frequency (phonon) grid size and range of DOS."""
    return _describe_spectral(
        data,
        data_key="doses",
        value_key="energies",
        count_key="n_energies",
        range_key="energy_range",
    ) or _describe_spectral(
        data,
        data_key="doses",
        value_key="frequencies",
        count_key="n_frequencies",
        range_key="frequency_range",
    )


_describe_band_structure = functools.partial(
    _describe_spectral,
    data_key="band_structs",
    value_key="bands",
    count_key="n_bands",
    spin_keyed=True,  # n_bands sums band lines over spin channels
)


# peaks summed over {label: pattern} overlays
_describe_xrd = functools.partial(
    _describe_spectral,
    data_key="patterns",
    value_key="x",
    count_key="n_peaks",
    range_key="two_theta_range",
)


def _describe_hierarchy(data: Mapping[str, Any]) -> dict[str, Any]:
    """Node/leaf counts and depth for a chart hierarchy."""
    tree = data.get("data")
    roots = tree if isinstance(tree, (list, tuple)) else [tree]
    n_nodes = n_leaves = max_depth = 0
    stack = [(node, 1) for node in roots if isinstance(node, Mapping)]
    seen_ids: set[int] = set()  # cycle guard: post-init trait mutation can
    while stack:  # produce self-referential dicts that would hang the walk
        node, depth = stack.pop()
        if id(node) in seen_ids:
            continue
        seen_ids.add(id(node))
        n_nodes += 1
        max_depth = max(max_depth, depth)
        children = node.get("children")
        children = children if isinstance(children, (list, tuple)) else []
        child_nodes = [child for child in children if isinstance(child, Mapping)]
        if child_nodes:
            stack.extend((child, depth + 1) for child in child_nodes)
        else:  # no valid child dicts (incl. malformed children entries) -> leaf
            n_leaves += 1
    facts: dict[str, Any] = {"n_nodes": n_nodes, "n_leaves": n_leaves}
    if max_depth:
        facts["max_depth"] = max_depth
    return facts


def _describe_sankey(data: Mapping[str, Any]) -> dict[str, Any]:
    """Node and link counts of a Sankey diagram."""
    flows = data.get("data") or {}
    return {f"n_{key}": len(flows.get(key) or []) for key in ("nodes", "links")}


def _describe_structures(data: Mapping[str, Any]) -> dict[str, Any]:
    """Structure count (a bare structure dict or ``{label: structure}``) plus the
    facts of a single structure.
    """
    structures = data.get("structures")
    if not isinstance(structures, Mapping):
        return {"n_structures": 0}
    if "sites" in structures:
        return {"n_structures": 1, **_structure_facts(structures)}
    return {"n_structures": len(structures)}


# widget_type -> handler deriving structured facts from to_dict() output
_HANDLERS: dict[str, Any] = {
    **{
        widget_type: functools.partial(_xy_facts, widget_type=widget_type)
        for widget_type in _PLOT_COLUMNS
    },
    "sankey": _describe_sankey,
    **dict.fromkeys(
        ("coordination_bar_plot", "coordination_cutoff_plot", "rdf_plot"),
        _describe_structures,
    ),
    "structure": lambda data: _structure_facts(data.get("structure")),
    "trajectory": _describe_trajectory,
    "periodic_table": _describe_periodic_table,
    "heatmap_matrix": _describe_heatmap_matrix,
    "convex_hull": _entries_facts,
    "chem_pot_diagram": _entries_facts,
    "composition": _describe_composition,
    "xrd": _describe_xrd,
    "spacegroup_bar": _describe_spacegroups,
    "spacegroup_sunburst": _describe_spacegroups,
    "dos": _describe_dos,
    "band_structure": _describe_band_structure,
    "bands_and_dos": lambda data: _describe_band_structure(data) | _describe_dos(data),
    "sunburst": _describe_hierarchy,
    "treemap": _describe_hierarchy,
    "brillouin_zone": lambda data: _structure_facts(data.get("structure")),
}

# widget_type -> the primary data traitlet whose emptiness implies a blank render
_PRIMARY_DATA: dict[str, str | tuple[str, ...]] = {
    **dict.fromkeys(_PLOT_COLUMNS, "series"),
    "sankey": "data",
    "coordination_bar_plot": "structures",
    "coordination_cutoff_plot": "structures",
    "phase_diagram": "data",
    # the frontend loads these from a file string or URL as well
    "structure": ("structure", "structure_string", "data_url"),
    "trajectory": ("trajectory", "data_url"),
    "periodic_table": ("heatmap_values", "tile_plots"),
    "heatmap_matrix": "values",
    "convex_hull": "entries",
    "chem_pot_diagram": "entries",
    "pourbaix_diagram": "entries",
    "structure_diff": "target",
    "cohp": "lobster_files",
    "wulff_shape": "facets",
    "composition": "composition",
    "spacegroup_bar": ("data", "structures"),
    "spacegroup_sunburst": ("data", "structures"),
    "dos": "doses",
    "band_structure": "band_structs",
    "sunburst": "data",
    "treemap": "data",
    # can render with either input, so only warn when both are missing
    "bands_and_dos": ("doses", "band_structs"),
    "rdf_plot": ("structures", "patterns"),
    "xrd": ("structures", "patterns"),
}


def describe_widget(widget_data: Mapping[str, Any]) -> dict[str, Any]:
    """Return structured, machine-parseable facts about a widget's data.

    Args:
        widget_data: Output of ``MatterVizWidget.to_dict()``.

    Returns:
        A dict that always contains ``"widget_type"`` plus type-specific facts
        (counts, ranges, formula, ...). Unknown types return just the type.
    """
    widget_type = widget_data.get("widget_type")
    handler = _HANDLERS.get(widget_type) if isinstance(widget_type, str) else None
    facts = handler(widget_data) if handler else {}
    return {"widget_type": widget_type, **facts}


def short_summary(report: Mapping[str, Any]) -> str:
    """Build a one-line human label from a ``describe_widget`` report.

    Used for ``to_html`` titles/meta descriptions.
    """
    widget_type = report.get("widget_type") or "widget"
    if "formula" in report:
        label = report["formula"]
        if "n_sites" in report:
            label += f" ({report['n_sites']} sites)"
        return f"{widget_type}: {label}"
    for key, noun in (
        ("n_series", "series"),
        ("n_frames", "frames"),
        ("n_entries", "entries"),
        ("n_tile_plots", "tile plots"),
        ("n_elements", "elements"),
        ("n_nodes", "nodes"),
        ("n_structures", "structures"),
    ):
        if key in report:
            return f"{widget_type}: {report[key]} {noun}"
    return str(widget_type)


def _is_empty(value: Any) -> bool:
    """None, an empty container or a structure dict without sites."""
    if isinstance(value, Mapping) and isinstance(value.get("sites"), list):
        return not value["sites"]
    return value is None or (hasattr(value, "__len__") and not len(value))


def check_inputs(widget_data: Mapping[str, Any]) -> list[str]:
    """Return cheap warnings about empty/degenerate data (no browser).

    Flags likely-blank renders before paying for a headless capture.
    """
    warnings: list[str] = []
    widget_type = widget_data.get("widget_type")
    if not isinstance(widget_type, str):
        return warnings

    if (key := _PRIMARY_DATA.get(widget_type)) is not None:
        keys = key if isinstance(key, tuple) else (key,)
        values = [widget_data.get(name) for name in keys]
        if all(_is_empty(val) for val in values):
            label = "/".join(f"'{name}'" for name in keys)
            warnings.append(
                f"{widget_type}: {label} is empty or None; widget may render blank"
            )

    if (columns := _PLOT_COLUMNS.get(widget_type)) is not None:
        sample_key = next(iter(columns.values()))
        series = _series_list(widget_data)
        cols = (series_column(srs, sample_key) for srs in series)
        if series and not any(col is not None and len(col) for col in cols):
            warnings.append(
                f"{widget_type}: all series have empty '{sample_key}'; nothing to plot"
            )

    return warnings
