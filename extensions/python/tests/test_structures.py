"""Tests for labeled structure inputs and site helpers."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np
import pandas as pd
import pytest
from ase import Atoms
from pymatgen.core import IMolecule, IStructure, Molecule, Structure

from matterviz.interop import structure_dict
from matterviz.structures import normalize_structures
from tests.conftest import SI_STRUCTS


if TYPE_CHECKING:
    from typing import Any


SI2, PR2_RU2_SI2 = SI_STRUCTS
H2O_COORDS = [[0, 0, 0], [0, 0, 1.5], [0, 0, 0.75]]
H2O = {
    "sites": [
        {"species": [{"element": elem, "occu": 1}], "xyz": xyz, "properties": {}}
        for elem, xyz in zip("HHO", H2O_COORDS, strict=True)
    ]
}
SI2_PMG = Structure.from_dict(SI2)
SI2_IMMUTABLE = IStructure.from_sites(SI2_PMG)
SI2_ASE = Atoms(
    "Si2",
    scaled_positions=[site["abc"] for site in SI2["sites"]],
    cell=SI2["lattice"]["matrix"],
    pbc=True,
)
H2O_PMG = Molecule([*"HHO"], H2O_COORDS)
H2O_IMMUTABLE = IMolecule.from_sites(H2O_PMG)


@pytest.mark.parametrize(
    ("input_raw", "expected"),
    [
        (SI2, {"Si2": SI2}),
        (H2O, {"H2 O1": H2O}),
        ([SI2, H2O], {"1 Si2": SI2, "2 H2 O1": H2O}),  # 1-based index and formula
        ({"si": PR2_RU2_SI2, "h2o": H2O}, {"si": PR2_RU2_SI2, "h2o": H2O}),
        (pd.Series([SI2], index=["s"]), {"s": SI2}),
        # a structure labeled "sites" isn't a structure dict's list of site dicts
        ({"sites": SI2, "bulk": H2O}, {"sites": SI2, "bulk": H2O}),
        (np.array([SI2, H2O], dtype=object), {"1 Si2": SI2, "2 H2 O1": H2O}),
        ((struct for struct in [SI2, H2O]), {"1 Si2": SI2, "2 H2 O1": H2O}),
        # pymatgen and ASE objects are one structure each, not sequences of sites
        (SI2_PMG, {"Si2": SI2_PMG.as_dict()}),
        (SI2_IMMUTABLE, {"Si2": SI2_IMMUTABLE.as_dict()}),
        (SI2_ASE, {"Si2": structure_dict(SI2_ASE)}),
        (H2O_IMMUTABLE, {"H2 O1": H2O_IMMUTABLE.as_dict()}),
        (
            [SI2_ASE, H2O_PMG],
            {"1 Si2": structure_dict(SI2_ASE), "2 H2 O1": H2O_PMG.as_dict()},
        ),
        ({"si": SI2_ASE, "h2o": H2O}, {"si": structure_dict(SI2_ASE), "h2o": H2O}),
        (pd.Series([SI2_IMMUTABLE], index=["s"]), {"s": SI2_IMMUTABLE.as_dict()}),
    ],
    ids=[
        *("structure", "molecule", "list", "dict", "series", "label_named_sites"),
        *("object_array", "generator", "pmg_structure", "pmg_istructure", "ase_atoms"),
        *("pmg_imolecule", "object_list", "object_dict", "object_series"),
    ],
)
def test_normalize_structures(input_raw: Any, expected: dict[Any, Any]) -> None:
    """Inputs become structure dicts keyed by formula, index or mapping key."""
    struct_dicts = normalize_structures(input_raw)
    assert struct_dicts == expected
    assert list(struct_dicts) == list(expected)  # in input order


@pytest.mark.parametrize(
    ("invalid_input", "err_cls", "error_match"),
    [
        ("not a structure", TypeError, "Input must be a pymatgen Structure"),
        (12345, TypeError, "Input must be a pymatgen Structure"),
        ([SI2, "Si.cif"], TypeError, "Expected a pymatgen Structure"),
        ([], ValueError, "Cannot plot empty set of structures"),
        ({}, ValueError, "Cannot plot empty set of structures"),
        (
            pd.Series(SI_STRUCTS, index=["a", "a"]),
            ValueError,
            r"labels must be unique, got duplicates \['a'\]",
        ),
    ],
)
def test_normalize_structures_errors(
    invalid_input: Any, err_cls: type[Exception], error_match: str
) -> None:
    """Reject unsupported (file paths included) and empty inputs."""
    with pytest.raises(err_cls, match=error_match):
        normalize_structures(invalid_input)
