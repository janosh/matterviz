"""Tests for matterviz.data."""

from __future__ import annotations

import numpy as np
import pytest

import matterviz as mv
from matterviz.data import load_nacl_phonons


def test_load_nacl_phonons() -> None:
    """Committed NaCl phonon dicts load in pymatgen with physical modes and DOS."""
    pytest.importorskip("pymatgen")
    from pymatgen.phonon.bandstructure import PhononBandStructureSymmLine
    from pymatgen.phonon.dos import CompletePhononDos

    phonons = load_nacl_phonons()
    bands = PhononBandStructureSymmLine.from_dict(
        phonons["bands"] | {"eigendisplacements": {"real": [], "imag": []}}
    )
    assert bands.structure is not None
    assert bands.structure.formula == "Na1 Cl1"
    gamma = bands.bands[:, 0]
    assert bands.qpoints[0].label == "$\\Gamma$"
    assert np.abs(gamma[:3]).max() < 0.1
    assert gamma[3:].min() > 1
    dos = CompletePhononDos.from_dict(phonons["dos"])
    widget = mv.phonon_dos(phonons["dos"], project="element", show_total=False)
    # phonopy's total and summed projected DOS differ by up to 8e-15 (max DOS 5.3)
    np.testing.assert_allclose(
        np.add(widget.doses["Na"]["densities"], widget.doses["Cl"]["densities"]),
        dos.densities,
        rtol=1e-14,
        atol=1e-14,
    )
    widget = mv.bands_and_dos(band_structs=phonons["bands"], doses=phonons["dos"])
    assert "pdos" not in widget.doses
