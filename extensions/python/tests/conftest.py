"""Shared pytest fixtures for the matterviz test suite."""

from __future__ import annotations

import json
import lzma
from glob import glob
from typing import TYPE_CHECKING, Any, TypedDict

import numpy as np
import pandas as pd
import pytest

from matterviz.data import TEST_FILES
from matterviz.interop import make_structure
from matterviz.phonons import PhononDBDoc


if TYPE_CHECKING:
    from collections.abc import Sequence


# random regression data
np_rng = np.random.default_rng(seed=0)
xs = np_rng.random(100)
y_pred = xs + 0.1 * np_rng.normal(size=100)
y_true = xs + 0.1 * np_rng.normal(size=100)

df_regr = pd.DataFrame(dict(y_true=y_true, y_pred=y_pred))  # regression
DfOrArrays = tuple[pd.DataFrame | None, str | np.ndarray, str | np.ndarray]


@pytest.fixture(params=[(None, y_true, y_pred), (df_regr, *df_regr.columns[:2])])
def df_or_arrays(request: pytest.FixtureRequest) -> DfOrArrays:
    """Regression data as either (None, y_true, y_pred) arrays or (df, x_col, y_col)."""
    return request.param


FCC_SITES = np.array([[0, 0, 0], [0.5, 0.5, 0], [0.5, 0, 0.5], [0, 0.5, 0.5]])


def cubic_structure(
    a_len: float, species: Sequence[Any], frac_coords: Any
) -> dict[str, Any]:
    """Cubic structure dict from fractional coordinates."""
    return make_structure(np.eye(3) * a_len, species, frac_coords)


def rocksalt(a_len: float = 5.64) -> dict[str, Any]:
    """Conventional 8-site rocksalt NaCl cell (every site octahedral)."""
    return cubic_structure(
        a_len, ["Na"] * 4 + ["Cl"] * 4, [*FCC_SITES, *(FCC_SITES + 0.5) % 1]
    )


SI2_STRUCT = make_structure(
    [[3.8, 0, 0], [1.9, 3.3, 0], [0, -2.2, 3.1]],
    ["Si", "Si"],
    [[0, 0, 0], [0.75, 0.5, 0.75]],
)
SI_STRUCTS = (  # Si2 and Pr2Ru2Si2
    SI2_STRUCT,
    make_structure(
        np.diag([4.192, 4.192, 6.88]),
        ["Si", "Si", "Ru", "Ru", "Pr", "Pr"],
        [
            [0.25, 0.25, 0.173],
            [0.75, 0.75, 0.827],
            [0.75, 0.25, 0],
            [0.25, 0.75, 0],
            [0.25, 0.25, 0.676],
            [0.75, 0.75, 0.324],
        ],
    ),
)


@pytest.fixture
def structures() -> tuple[dict[str, Any], dict[str, Any]]:
    """Two silicon-containing structure dicts (Si2, Pr2Ru2Si2)."""
    return SI_STRUCTS


@pytest.fixture
def ase_atoms() -> tuple[Any, Any]:
    """SI_STRUCTS as ASE Atoms, for tests of ASE inputs."""
    ase = pytest.importorskip("ase")

    return tuple(
        ase.Atoms(
            [site["species"][0]["element"] for site in struct["sites"]],
            scaled_positions=[site["abc"] for site in struct["sites"]],
            cell=struct["lattice"]["matrix"],
            pbc=True,
        )
        for struct in SI_STRUCTS
    )


@pytest.fixture
def pmg_structures() -> tuple[Any, Any]:
    """SI_STRUCTS as pymatgen Structures, for tests of pymatgen inputs."""
    pmg_core = pytest.importorskip("pymatgen.core")

    return tuple(pmg_core.Structure.from_dict(struct) for struct in SI_STRUCTS)


@pytest.fixture
def df_float() -> pd.DataFrame:
    """Seeded 30x5 DataFrame of random floats in [0, 1)."""
    np_rng = np.random.default_rng(seed=0)
    return pd.DataFrame(np_rng.random(size=(30, 5)), columns=pd.Index([*"ABCDE"]))


@pytest.fixture(scope="session")
def phonopy_nacl() -> Any:
    """Phonopy NaCl 2x2x2 with unsymmetrized fc2, only for phonopy input tests."""
    phonopy = pytest.importorskip("phonopy")

    return phonopy.load(
        f"{TEST_FILES}/phonons/NaCl/phonopy_disp.yaml.xz",
        force_sets_filename=f"{TEST_FILES}/phonons/NaCl/force_sets.dat",
        symmetrize_fc=False,
        produce_fc=True,
    )


@pytest.fixture
def fe3co4_disordered() -> dict[str, Any]:
    """Disordered Fe3C-O2 structure (Fe:C 3:1 on the first site)."""
    from matterviz.data import fe3co4_disordered

    return fe3co4_disordered


class BandsDoses(TypedDict):
    """Phonon band structure and DOS dicts (pymatgen layout) by label."""

    bands: dict[str, dict[str, Any]]
    doses: dict[str, dict[str, Any]]


def load_phonon_doc(path: str) -> PhononDBDoc:
    """Phonon DB doc (xz-compressed pymatgen/monty JSON) with pymatgen-layout dicts."""
    with lzma.open(path, mode="rt") as file:
        return PhononDBDoc.from_dict(json.load(file))


@pytest.fixture
def phonon_bands_doses_mp_2758() -> BandsDoses:
    """DFT and MACE phonon bands and DOS for mp-2758."""
    docs = {
        label: load_phonon_doc(f"{TEST_FILES}/phonons/mp-2758-Sr4Se4-{model}.json.xz")
        for label, model in (("DFT", "pbe"), ("MACE", "mace-y7uhwpje"))
    }
    return {
        "bands": {label: doc.phonon_bandstructure for label, doc in docs.items()},
        "doses": {label: doc.phonon_dos for label, doc in docs.items()},
    }


@pytest.fixture
def phonon_doses() -> dict[str, dict[str, Any]]:
    """PBE phonon DOS dicts for all mp-*-pbe test files."""
    paths = glob(f"{TEST_FILES}/phonons/mp-*-pbe.json.xz")
    assert len(paths) >= 2
    return {
        path.split("/")[-1].split("-pbe")[0]: load_phonon_doc(path).phonon_dos
        for path in paths
    }


@pytest.fixture
def complete_phonon_dos() -> dict[str, Any]:
    """Synthetic site-projected NaCl phonon DOS as a CompletePhononDos dict."""
    struct = cubic_structure(5.64, ["Na", "Cl"], [[0, 0, 0], [0.5, 0.5, 0.5]])
    rng = np.random.default_rng(seed=0)
    site_densities = rng.random((2, 100))
    return {
        "@module": "pymatgen.phonon.dos",
        "@class": "CompletePhononDos",
        "frequencies": np.linspace(0, 10, 100).tolist(),
        "densities": site_densities.sum(axis=0).tolist(),
        "pdos": site_densities.tolist(),
        "structure": struct,
    }
