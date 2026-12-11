"""Demo data: a disordered structure and NaCl phonons."""

from __future__ import annotations

import json
import lzma
from typing import Any

import numpy as np

from matterviz.interop import make_structure
from matterviz.utils import PKG_DIR


# Fe0.75C0.25 and O sites in a cubic cell, for tests and examples
fe3co4_disordered = make_structure(
    np.eye(3) * 5, [{"Fe": 0.75, "C": 0.25}, "O"], [[0, 0, 0], [0.5, 0.5, 0.5]]
)


# nacl-phonons.json.xz holds phonopy_bands_dict(ph.band_structure) and
# phonopy_dos_dict(ph) of the repo's tests/files/phonons/NaCl (not in the wheel),
# generated once with phonopy 3.5.1 and seekpath: phonopy.load of phonopy_disp.yaml.xz
# and force_sets.dat with symmetrize_fc=False and produce_fc=True, then
# auto_band_structure(), run_mesh([10, 10, 10], with_eigenvectors=True,
# is_mesh_symmetry=False), run_total_dos() and run_projected_dos().
def load_nacl_phonons() -> dict[str, dict[str, Any]]:
    """Harmonic phonons of NaCl (2x2x2 supercell, force constants not symmetrized)
    for tests and examples: ``{"bands": ..., "dos": ...}`` with the band structure
    along phonopy's automatic (seekpath) path as a pymatgen
    ``PhononBandStructureSymmLine`` dict and the 10x10x10-mesh site-projected DOS as
    a ``CompletePhononDos`` dict.

    Example:
        >>> import matterviz as mv
        >>> from matterviz.data import load_nacl_phonons
        >>> phonons = load_nacl_phonons()
        >>> widget = mv.dos(phonons["dos"], project="element")
    """
    with lzma.open(f"{PKG_DIR}/nacl-phonons.json.xz", "rt") as file:
        return json.load(file)
