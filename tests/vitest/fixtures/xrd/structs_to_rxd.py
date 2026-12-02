"""Write pymatgen XRD reference patterns (Cu Ka, 2theta <= 90 deg) for the named structures.

Each name is a file stem in src/site/structures; the pattern lands next to this script as
<name>.json. Run from the repo root, e.g.:
uv run --no-project --with pymatgen python tests/vitest/fixtures/xrd/structs_to_rxd.py mp-1 mp-12712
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
