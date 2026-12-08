"""Tests for matterviz.data: dummy regression data, demo structures and test files."""

from __future__ import annotations

import numpy as np
import pytest

import matterviz as mv
from matterviz.data import load_nacl_phonons


def test_get_regression_data() -> None:
    """Regression data is seeded, y_pred = 1.2 y_true - 2 + noise, uncertainties > 0."""
    n_samples = 500
    y_true, y_pred, y_std = mv.data.regression(n_samples=n_samples)
    for arr in (y_true, y_pred, y_std):
        assert arr.shape == (n_samples,)
    # same seed, same data; another seed, other data
    np.testing.assert_array_equal(mv.data.regression(n_samples=n_samples).y_std, y_std)
    assert not np.allclose(
        mv.data.regression(n_samples=n_samples, seed=1).y_true, y_true
    )

    # sample stats within ~4 standard errors (4 / sqrt(500) = 0.18) of N(5, 4)
    assert y_true.mean() == pytest.approx(5.0, abs=0.75)
    assert y_true.std() == pytest.approx(4.0, abs=0.5)
    slope, intercept = np.polyfit(y_true, y_pred, 1)
    assert slope == pytest.approx(1.2, abs=0.05)
    assert intercept == pytest.approx(-2, abs=0.3)
    assert np.std(y_pred - (1.2 * y_true - 2)) == pytest.approx(1, abs=0.15)
    # y_std = 0.5 + 0.3 |residual| + 0.8 Exp(1) >= 0.5 + 0.3 |residual|
    assert np.all(y_std >= 0.5 + 0.3 * np.abs(y_true - y_pred))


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
