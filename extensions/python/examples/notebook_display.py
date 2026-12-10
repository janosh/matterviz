"""Minimal example of automatic pymatgen object rendering in notebooks with matterviz.

All pymatgen objects automatically render as interactive plots when returned from
notebook cells. Works in Jupyter, JupyterLab, Marimo, VSCode interactive windows,
and other notebook environments. Simply import matterviz and use pymatgen objects!
"""

# /// script
# dependencies = [
#     "ase>=3.30.0",
#     "monty>=2026.10.21",
#     "pymatgen>=2026.10.24",
# ]
# ///

# ruff: noqa: B018
import json

from ase.build import bulk
from monty.io import zopen
from pymatgen.analysis.diffraction.xrd import XRDCalculator
from pymatgen.core import Lattice, Structure
from pymatgen.phonon.bandstructure import PhononBandStructureSymmLine
from pymatgen.phonon.dos import PhononDos

import matterviz  # noqa: F401  # importing in a kernel enables auto-display
from matterviz.data import TEST_FILES
from matterviz.phonons import PhononDBDoc


# %% Crystal structures auto-render as 3D plots
nacl = Structure(Lattice.cubic(4.0), ["Na", "Cl"], [[0, 0, 0], [0.5, 0.5, 0.5]])
nacl


# %% pymatgen phonon objects also auto-render
with zopen(f"{TEST_FILES}/phonons/mp-2758-Sr4Se4-pbe.json.xz", mode="rt") as file:
    doc = PhononDBDoc.from_dict(json.load(file))  # pymatgen-layout dicts
bands = PhononBandStructureSymmLine.from_dict(doc.phonon_bandstructure)
dos = PhononDos.from_dict(doc.phonon_dos)

# Phonon band structure auto-renders
bands


# %% Phonon DOS auto-renders
dos


# %% ASE Atoms objects also auto-render
bulk("Si", "diamond", a=5.43)


# %% XRD patterns auto-render (matterviz.notebook_mode(on=False) turns it off)
XRDCalculator().get_pattern(nacl)
