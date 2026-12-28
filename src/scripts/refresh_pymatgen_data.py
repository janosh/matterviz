# /// script
# requires-python = ">=3.11"
# dependencies = ["phonopy", "pymatgen"]
# ///
"""Refresh pymatgen properties and phonopy isotopes in MatterViz data (`uv run src/scripts/refresh_pymatgen_data.py`)."""

import gzip
import itertools
import json
import math
from pathlib import Path
from typing import Any

import pymatgen.core
from phonopy.structure.atomic_data import get_atomic_data

# pymatgen property name -> MatterViz property name. `_states` values are lists of
# oxidation states, which pymatgen leaves unordered.
KEY_MAP = {
    "Mendeleev no": "mendeleev_number",
    "Oxidation states": "oxidation_states",
    "Common oxidation states": "common_oxidation_states",
    "ICSD oxidation states": "icsd_oxidation_states",
    "Ionic radii": "ionic_radii",
    "Shannon radii": "shannon_radii",
    "Metallic radius": "metallic_radius",
}
# pymatgen copies its metallic radii from Wikipedia's "Atomic radii of the elements (data
# page)", which gives the divalent metals Eu and Yb the trivalent lanthanides' trend values
# (180.4 and 176 pm). These are 12-coordinate radii from room-temperature lattice constants
# (Arblaster 2018): fcc Yb a = 5.4846 Å gives a / (2√2) = 1.939 Å; bcc Eu a = 4.5822 Å gives
# a√3 / 4 = 1.984 Å at 8-coordination, 2.037 Å at 12 after Pauling's 0.3 log10(12 / 8) Å
# shift, the conversion that reproduces Ba's tabulated 2.22 Å.
METALLIC_RADIUS_FIXES = {"Eu": 2.04, "Yb": 1.94}


def extract_pymatgen_properties(
    pymatgen_data: dict[str, Any], symbol: str
) -> dict[str, Any]:
    """Extract relevant properties from pymatgen data for a given element."""
    elem_data = pymatgen_data.get(symbol, {})
    props = {
        output_key: (
            sorted(elem_data[input_key])
            if output_key.endswith("_states")
            else elem_data[input_key]
        )
        for input_key, output_key in KEY_MAP.items()
        if input_key in elem_data
    }
    # Pauling electronegativity, NaN where pymatgen has none
    pauling = elem_data.get("X")
    props["electronegativity"] = (
        pauling
        if isinstance(pauling, (int, float)) and not math.isnan(pauling)
        else None
    )
    # NIST ASD ionization energies in eV, up to the first stage it lists no value for
    energies = list(
        itertools.takewhile(
            lambda energy: energy is not None,
            elem_data.get("Ionization energies") or [],
        )
    )
    # NIST starts Mt and Ds at their fifth stage, which pymatgen files as the first: no neutral
    # atom takes more than He's 24.59 eV
    if energies and energies[0] > 24.6:
        print(f"{symbol}: dropped ionization energies starting at {energies[0]} eV")
        energies = []
    props["ionization_energies"] = energies
    props["first_ionization"] = energies[0] if energies else None
    return props


def main() -> None:
    """Merge pymatgen's element properties into data.json.gz in place."""
    gz_path = Path(__file__).parents[1] / "lib" / "element" / "data.json.gz"

    print(f"Loading existing data from {gz_path}")
    existing_data: list[dict[str, Any]] = json.loads(
        gzip.decompress(gz_path.read_bytes())
    )
    print(f"Loaded {len(existing_data)} elements")

    print("Loading pymatgen periodic table data...")
    pymatgen_path = Path(pymatgen.core.__file__).parent / "periodic_table.json.gz"
    pymatgen_data: dict[str, Any] = json.loads(
        gzip.decompress(pymatgen_path.read_bytes())
    )
    pymatgen_data.pop("_unit", None)
    print(f"Loaded pymatgen data for {len(pymatgen_data)} elements")

    print("Merging data...")
    merged_data = [
        {**elem, **extract_pymatgen_properties(pymatgen_data, elem["symbol"])}
        for elem in existing_data
    ]
    for elem in merged_data:
        if elem["symbol"] in METALLIC_RADIUS_FIXES:
            elem["metallic_radius"] = METALLIC_RADIUS_FIXES[elem["symbol"]]
        # (mass number, mass, natural abundance); elements without stable isotopes have none
        if isotopes := get_atomic_data().isotope_data.get(elem["symbol"]):
            mass_number, _, abundance = max(isotopes, key=lambda iso: iso[2])
            if abundance:
                elem["neutrons"] = mass_number - elem["number"]

    json_bytes = json.dumps(merged_data, indent=2, ensure_ascii=False).encode("utf-8")
    print(f"Writing gzipped output to {gz_path}")
    gz_path.write_bytes(gzip.compress(json_bytes, mtime=0))
    print(f"Done! {len(json_bytes):,} bytes -> {gz_path.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
