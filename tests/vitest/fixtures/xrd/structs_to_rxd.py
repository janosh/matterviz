"""Write pymatgen XRD reference patterns (Cu Ka, 2theta <= 90 deg) for the named structures.

Each name is a file stem in src/site/structures; the pattern lands next to this script as
<name>.json. The committed patterns come from pymatgen 2025.10.7, which merges consecutive
lines within 1e-5 deg as compute_xrd_pattern does. Run from the repo root:
uv run --no-project --python 3.13 --with pymatgen==2025.10.7 python tests/vitest/fixtures/xrd/structs_to_rxd.py mp-1 mp-12712 mp-10018-Ac1-cubic Bi2Zr2O8-Fm3m
That reproduces mp-1, mp-10018 and Bi2Zr2O8 byte for byte and mp-12712 to 3e-14 (one peak lists
its two hkl families in swapped order). pymatgen 2026.10.24 instead bins 2theta on a 1e-5 deg
grid, which splits mp-10018's near-degenerate lines (17 peaks become 21).
"""

import argparse
import json
import os

from pymatgen.analysis.diffraction.xrd import XRDCalculator
from pymatgen.core import Structure

module_dir = os.path.dirname(os.path.abspath(__file__))
structures_dir = f"{module_dir}/../../../../src/site/structures"

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("names", nargs="+", help="structure file stems, e.g. mp-1")
parser.add_argument("--out-dir", default=module_dir)
args = parser.parse_args()

for name in args.names:
    structure = Structure.from_file(f"{structures_dir}/{name}.json")
    xrd_pattern = XRDCalculator().get_pattern(structure)
    with open(f"{args.out_dir}/{name}.json", "w") as file:
        json.dump(
            {
                "x": xrd_pattern.x.tolist(),
                "y": xrd_pattern.y.tolist(),
                "hkls": xrd_pattern.hkls,
                "d_hkls": xrd_pattern.d_hkls,
            },
            file,
        )
        file.write("\n")
