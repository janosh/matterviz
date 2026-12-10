"""Space group bar plot widget for Jupyter notebooks."""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Sized
from numbers import Integral, Real
from typing import Any

import numpy as np
import pandas as pd

from matterviz.interop import is_structure_like
from matterviz.widgets._normalize import materialize_iterator
from matterviz.widgets._schema_traits import SpacegroupBarTraits
from matterviz.widgets._traits import normalized_trait
from matterviz.widgets.base import MatterVizWidget
from matterviz.widgets.coordination_bar_plot import by_label, periodic_structures


_STRUCTURES_GO_ELSEWHERE = "Pass structures as structures=, not data="


def _count_int(count: Any, data: Mapping[Any, Any]) -> int:
    """Int of a space group count: ints and integral floats (e.g. ``3.0`` from a
    float column) count, bools and fractional or non-finite floats don't.

    Raises:
        TypeError: For any other count, naming the whole mapping.
        ValueError: For negative counts.
    """
    is_int = isinstance(count, Integral) and not isinstance(count, bool)
    if is_int or (isinstance(count, float | np.floating) and float(count).is_integer()):
        if count < 0:
            raise ValueError(f"Space group counts must be non-negative, got {data}")
        return int(count)
    raise TypeError(
        f"Space group counts must be integers (or integral floats), got {count!r} "
        f"in {data}"
    )


def _spelling(spacegroup: Any) -> str:
    """Key of one space group: a number's integer digits ("225" for ``225.0``), a
    symbol as given (MatterViz parses it).

    Raises:
        TypeError: For anything but a number or string (bools, None).
        ValueError: For numbers outside [1, 230] or fractional ones.
    """
    if isinstance(spacegroup, str):
        return spacegroup
    if isinstance(spacegroup, Real) and not isinstance(spacegroup, bool | np.bool_):
        if not (float(spacegroup).is_integer() and 1 <= spacegroup <= 230):
            raise ValueError(
                "Space group numbers must be in [1, 230] and integral, got "
                f"{spacegroup}"
            )
        return str(int(spacegroup))
    raise TypeError(
        f"Space groups must be numbers or symbols, got {type(spacegroup).__name__}: "
        f"{spacegroup!r}"
    )


def spacegroup_counts(data: Any) -> dict[str, int]:
    """Count space groups as ``{spelling: count}`` (numbers as their digits, symbols
    as given), so the widget syncs one entry per spelling however many went in.
    MatterViz parses the symbols (Hermann-Mauguin in any common spelling) and names
    the ones it can't in a notice.

    Args:
        data: Space group numbers or symbols (a 1D sequence, array, Series or
            iterator such as a generator), or a ``{spacegroup: count}`` mapping
            (number/symbol keys may repeat a group).

    Raises:
        TypeError: For data that isn't a 1D iterable or mapping (DataFrames, 2D
            arrays), a ``value_counts()`` Series (pass its ``.to_dict()``),
            structures (they go in ``structures``, whose space groups MatterViz
            finds in the browser), items that aren't numbers or strings (bools
            included) or mapping counts that aren't integers or integral floats.
        ValueError: For numbers outside [1, 230] or fractional ones, and negative
            counts.
    """
    data = materialize_iterator(data)  # e.g. generators, which have no len()
    if is_structure_like(data):
        raise TypeError(_STRUCTURES_GO_ELSEWHERE)
    if (
        not isinstance(data, Sized)
        or isinstance(data, str)
        or getattr(data, "ndim", 1) != 1  # DataFrames iterate column names
    ):
        raise TypeError(
            "Space group data must be a 1D sequence, iterator or mapping, got "
            f"{type(data).__name__}: {data!r}"
        )
    # value_counts() names its result count/proportion and indexes it by value
    is_counts = isinstance(data, pd.Series) and data.name in ("count", "proportion")
    if is_counts and not isinstance(data.index, pd.RangeIndex):
        raise TypeError(
            "Space group data looks like a value_counts() Series, whose values are "
            "counts: pass series.to_dict() as {spacegroup: count}"
        )
    if isinstance(data, Mapping):
        items = data.values()
    else:  # arrays, Series: native scalars
        items = data.tolist() if callable(getattr(data, "tolist", None)) else data
    if is_structure_like(next(iter(items), None)):
        raise TypeError(_STRUCTURES_GO_ELSEWHERE)
    if isinstance(data, Mapping):
        raw_counts = {key: _count_int(count, data) for key, count in data.items()}
    else:  # count raw values first: hashing beats a Python call per item
        raw_counts = Counter(items)
        # Counter merges True into 1 (equal hashes), hiding a bool behind its key
        if 1 in raw_counts and any(type(item) is bool for item in items):
            raise TypeError(
                f"Space groups must be numbers or symbols, got bools in {data!r}"
            )
    counts: Counter[str] = Counter()
    for spacegroup, count in raw_counts.items():
        counts[_spelling(spacegroup)] += count
    return dict(counts)


def _symmetry_cell(struct: dict[str, Any]) -> dict[str, Any]:
    """The fields space group analysis reads (lattice matrix and pbc, site species,
    fractional and Cartesian coordinates, the latter to merge split partial sites),
    dropping the lattice parameters, site labels and properties. A missing pbc
    (e.g. pre-2022 pymatgen dicts) means periodic, missing ``abc`` or ``xyz`` are
    derived from the other.
    """
    lattice = struct["lattice"]
    matrix = np.asarray(lattice["matrix"], dtype=float)
    sites = []
    for site in struct["sites"]:
        abc = site.get("abc")
        if abc is None:
            abc = np.linalg.solve(matrix.T, np.asarray(site["xyz"], float)).tolist()
        xyz = site.get("xyz") or (np.asarray(abc, float) @ matrix).tolist()
        sites.append({"species": site["species"], "abc": abc, "xyz": xyz})
    pbc = lattice.get("pbc", [True] * 3)
    return {"lattice": {"matrix": lattice["matrix"], "pbc": pbc}, "sites": sites}


def symmetry_cells(structures: Any) -> dict[str, Any] | None:
    """``labeled_structures`` reduced to what space group analysis reads, raising
    for structures not periodic along a, b and c (molecules, slabs, ASE Atoms with
    the default pbc=False), whose 3D space group would count symmetry a vacuum
    direction lacks.

    Raises:
        TypeError: Naming the non-periodic structures.
    """
    if (labeled := periodic_structures(structures, "Space groups need")) is None:
        return None
    struct_dicts = by_label(labeled)
    cells = {label: _symmetry_cell(struct) for label, struct in struct_dicts.items()}
    return cells if struct_dicts is labeled else cells["structure"]


class SpacegroupBarPlotWidget(SpacegroupBarTraits, MatterVizWidget):
    """MatterViz widget for space group frequency bar plots.

    ``data`` takes space group numbers or Hermann-Mauguin symbols, or
    ``{spacegroup: count}`` mappings, synced as per-spelling counts. ``structures``
    (one structure, a sequence or a ``{label: structure}`` mapping of pymatgen, ASE,
    phonopy structures or structure dicts) get their space groups found in the
    browser (moyo, sites told apart by element, oxidation state and occupancy) and
    counted on top.

    Examples:
        >>> from matterviz.widgets import SpacegroupBarPlotWidget
        >>> widget = SpacegroupBarPlotWidget(data=[225, 225, 166, 62, 62, 62])
        >>> widget.data
        {'225': 2, '166': 1, '62': 3}
    """

    _unread_base_traits = frozenset({"show_controls"})

    data = normalized_trait(spacegroup_counts)  # into {"<spelling>": count}
    structures = normalized_trait(symmetry_cells)

    _positional_traits = ("data",)
