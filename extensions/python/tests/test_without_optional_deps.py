"""matterviz imports and builds every widget with its optional and test-only
dependencies blocked from import, so none of them creeps in as a hard dependency.
"""

from __future__ import annotations

import subprocess
import sys

from tests.conftest import TEST_FILES


# input libraries (recognized by class name, never imported), the export extra and
# the test-only reference oracles
INPUT_LIBS = ("pymatgen", "ase", "phonopy", "monty")
OPTIONAL_DEPS = (*INPUT_LIBS, "playwright", "sklearn", "scipy")

SCRIPT = f"""
import sys

for name in {OPTIONAL_DEPS!r}:
    sys.modules[name] = None  # any import of these raises ImportError

import json
import lzma

import numpy as np

import matterviz as mv
from matterviz.data import fe3co4_disordered, load_nacl_phonons
from matterviz.interop import make_structure

nacl = make_structure(np.eye(3) * 5.64, ["Na", "Cl"], [[0, 0, 0], [0.5, 0.5, 0.5]])
structures = {{"NaCl": nacl, "Fe3CO4": fe3co4_disordered}}
phonons = load_nacl_phonons()
nacl_dos, nacl_bands = phonons["dos"], phonons["bands"]
hull = [
    {{"composition": formula, "energy": energy}}
    for formula, energy in (("Li", -1.9), ("O", -4.2), ("Li2O", -14.4))
]

widgets = [
    mv.structure(structure=nacl),
    mv.trajectory(trajectory=[nacl, nacl]),
    mv.trajectory(  # pymatgen Trajectory JSON
        trajectory={{
            "@module": "pymatgen.core.trajectory",
            "@class": "Trajectory",
            "species": ["Fe2+", {{"Fe": 0.5, "Co": 0.5}}],
            "coords": [[[0, 0, 0], [0.5, 0.5, 0.5]]] * 2,
            "lattice": (np.eye(3) * 3).tolist(),
            "frame_properties": [{{"energy": -1.0}}, {{"energy": -1.5}}],
        }}
    ),
    mv.brillouin_zone(structure=nacl),
    mv.rdf_plot(structures, mode="full"),
    mv.rdf_plot(nacl),
    mv.coordination_bar_plot(structures),
    mv.coordination_bar_plot(nacl, strategy=3.0),
    mv.coordination_cutoff_plot(structures),
    mv.chem_env_hierarchy(["O:6"] * 8, kind="treemap"),
    mv.chem_sys_hierarchy(["Fe2O3", {{"Na": 1, "Cl": 1}}, nacl]),
    mv.spacegroup_sunburst(["Fm-3m", 14], structures=structures),
    mv.spacegroup_bar_plot([225, "P2_1/c", 14], structures=nacl),
    mv.xrd(structures=structures),
    mv.dos(nacl_dos, project="element"),
    mv.band_structure(band_structs=nacl_bands),
    mv.bands_and_dos(band_structs=nacl_bands, doses=nacl_dos),
    mv.convex_hull(entries=hull),
    mv.composition(composition="Fe2O3"),
    mv.periodic_table(mv.count_elements(["Fe2O3", {{"Na": 1, "Cl": 1}}])),
]
with lzma.open("{TEST_FILES}/phonons/mp-2758-Sr4Se4-pbe.json.xz", "rt") as file:
    doc = json.load(file)
bands, dos = doc["phonon_bandstructure"], doc["phonon_dos"]
widgets.append(mv.bands_and_dos(band_structs=bands, doses=dos))
for widget in widgets:
    widget._repr_mimebundle_()  # syncs every trait as the frontend would get it
loaded = [
    name for name in sys.modules
    if name.split(".")[0] in {OPTIONAL_DEPS!r} and sys.modules[name] is not None
]
assert not loaded, loaded
try:  # image export is the one feature that needs an extra (playwright)
    widgets[0].to_img()
except ImportError as exc:
    print(len(widgets), str(exc).splitlines()[0])
"""


def test_widgets_without_optional_deps() -> None:
    """Widgets build and serialize without optional deps; only export needs one."""
    result = subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
        [sys.executable, "-c", SCRIPT], capture_output=True, text=True, check=False
    )
    assert result.returncode == 0, result.stderr
    expected = "21 playwright is required for headless widget export.\n"
    assert result.stdout == expected
