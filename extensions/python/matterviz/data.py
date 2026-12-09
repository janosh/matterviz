"""Demo and test data: the test files directory, a disordered demo structure and
NaCl phonons.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from matterviz.interop import make_structure
from matterviz.utils import PKG_DIR, ROOT


TEST_FILES: str = f"{ROOT}/tests/files"

# Fe0.75C0.25 and O sites in a cubic cell, for tests and examples
fe3co4_disordered = make_structure(
    np.eye(3) * 5, [{"Fe": 0.75, "C": 0.25}, "O"], [[0, 0, 0], [0.5, 0.5, 0.5]]
)


def load_nacl_phonons() -> dict[str, dict[str, Any]]:
    """Harmonic phonons of NaCl (2x2x2 supercell, force constants not symmetrized)
    for tests and examples: ``{"bands": ..., "dos": ...}`` with the band structure
    along phonopy's automatic (seekpath) path as a pymatgen
    ``PhononBandStructureSymmLine`` dict and the 10x10x10-mesh site-projected DOS as
    a ``CompletePhononDos`` dict.

    Generated once (phonopy 3.5.1) from the test phonopy files with::

        ph = phonopy.load(
            f"{TEST_FILES}/phonons/NaCl/phonopy_disp.yaml.xz",
            force_sets_filename=f"{TEST_FILES}/phonons/NaCl/force_sets.dat",
            symmetrize_fc=False,
            produce_fc=True,
        )
        ph.auto_band_structure()
        ph.run_mesh([10, 10, 10], with_eigenvectors=True, is_mesh_symmetry=False)
        ph.run_total_dos()
        ph.run_projected_dos()
        data = {
            "bands": phonopy_bands_dict(ph.band_structure),
            "dos": phonopy_dos_dict(ph),
        }
        with lzma.open(f"{PKG_DIR}/nacl-phonons.json.xz", "wt") as file:
            json.dump(data, file)

    Example:
        >>> import matterviz as mv
        >>> from matterviz.data import load_nacl_phonons
        >>> phonons = load_nacl_phonons()
        >>> mv.phonon_dos(phonons["dos"], project="element")
    """
    import json
    import lzma

    with lzma.open(f"{PKG_DIR}/nacl-phonons.json.xz", "rt") as file:
        return json.load(file)
