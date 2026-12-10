"""Band structure visualization widget for Jupyter notebooks."""

from __future__ import annotations

from matterviz.widgets._normalize import _to_dict
from matterviz.widgets._schema_traits import BandStructureTraits
from matterviz.widgets._traits import normalized_trait
from matterviz.widgets.base import MatterVizWidget


class BandStructureWidget(BandStructureTraits, MatterVizWidget):
    """MatterViz widget for visualizing electronic and phonon band structures.

    Accepts pymatgen BandStructure, BandStructureSymmLine and
    PhononBandStructureSymmLine (e.g. ``Vasprun(...).get_band_structure()``),
    phonopy BandStructure, or their pymatgen-layout dicts. Pass a
    ``{label: band_structure}`` dict to overlay several band structures.

    Examples:
        From a phonon band structure dict (NaCl demo data):
        >>> import matterviz as mv
        >>> from matterviz.data import load_nacl_phonons
        >>> bands = load_nacl_phonons()["bands"]
        >>> widget = mv.band_structure(band_structs=bands)

        Several band structures overlaid:
        >>> widget = mv.band_structure({"DFT": bands, "ML": bands}, show_legend=True)
    """

    band_structs = normalized_trait(lambda value: _to_dict(value, "band structure"))

    _positional_traits = ("band_structs",)
