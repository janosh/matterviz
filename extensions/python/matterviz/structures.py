"""Structure inputs: labeled structure dicts and per-site elements of pymatgen,
ASE and phonopy structures and structure dicts. Space groups of structures are
found in the browser (``spacegroup_bar_plot``, ``spacegroup_sunburst``).
"""

from __future__ import annotations

from collections.abc import Hashable, Iterator, Mapping, Sequence
from typing import TYPE_CHECKING, Any

import numpy as np
import pandas as pd

from matterviz.formula import formula
from matterviz.interop import (
    is_structure_like,
    site_occupancies,
    structure_composition,
    structure_dict,
)
from matterviz.utils import check_unique_labels


if TYPE_CHECKING:
    from matterviz.typing import AnyStructure


def site_symbols(struct: Mapping[str, Any]) -> list[str]:
    """Element symbol of each site of a structure dict, the highest-occupancy one
    for disordered sites, "X" for vacant sites.
    """
    return [
        max(occu, key=occu.__getitem__) if occu else "X"
        for occu in site_occupancies(struct)
    ]


def structure_formula(struct: Mapping[str, Any]) -> str:
    """Formula of a structure dict with all amounts, e.g. "Na4 Cl4"."""
    return formula(structure_composition(struct))


type _StructureInputs = (
    AnyStructure | Sequence[AnyStructure] | pd.Series | Mapping[Any, AnyStructure]
)


def normalize_structures(
    systems: _StructureInputs, *, seq_label: str = "{idx} {formula}"
) -> dict[Hashable, dict[str, Any]]:
    """Map structure-like inputs (single, sequence, iterator or mapping) to
    structure dicts, keyed by formula for a single input, by ``seq_label`` (a
    format string of the 1-based ``idx`` and ``formula``) for sequences, and by the
    given keys for mappings/Series. A structure dict (with a "sites" list) counts
    as a single input.

    Raises:
        ValueError: If systems is empty.
        TypeError: For unsupported input or item types.
    """
    if isinstance(systems, Iterator):  # generators etc., consumed once
        systems = list(systems)
    if is_structure_like(systems):
        struct = structure_dict(systems)
        return {structure_formula(struct): struct}

    if hasattr(systems, "__len__") and len(systems) == 0:
        raise ValueError("Cannot plot empty set of structures")

    if isinstance(systems, (pd.Series, Mapping)):  # keep original keys/index
        check_unique_labels(systems, "structure labels")
        return {key: structure_dict(val) for key, val in systems.items()}

    if isinstance(systems, Sequence | np.ndarray) and not isinstance(systems, str):
        structs = map(structure_dict, systems)
        return {
            seq_label.format(idx=idx, formula=structure_formula(struct)): struct
            for idx, struct in enumerate(structs, start=1)
        }

    raise TypeError(
        "Input must be a pymatgen Structure/Molecule, ASE Atoms, PhonopyAtoms or "
        "structure dict, a sequence (list, tuple, 1D array, pd.Series) or a mapping "
        f"of them. Got {type(systems)=}"
    )
