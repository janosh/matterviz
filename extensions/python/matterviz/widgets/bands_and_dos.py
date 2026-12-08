"""Combined band structure and DOS visualization widget for Jupyter notebooks."""

from __future__ import annotations

import functools
from typing import Any

import traitlets as tl

from matterviz.widgets._normalize import _to_dict, labeled_keys, structure_to_dict
from matterviz.widgets._schema_traits import BandsAndDosTraits
from matterviz.widgets._traits import normalized_trait, optional_trait, validator
from matterviz.widgets.base import MatterVizWidget
from matterviz.widgets.dos import StackedDosCheck


class BandsAndDosWidget(StackedDosCheck, BandsAndDosTraits, MatterVizWidget):
    """MatterViz widget for combined band structure + DOS visualization.

    Renders bands on the left and DOS on the right with linked energy/frequency axes.
    Accepts pymatgen and phonopy band structure and DOS objects (see
    BandStructureWidget and DosWidget) or their pymatgen-layout dicts. Pass
    ``{label: obj}`` dicts to overlay several band structures / DOS curves.

    ``doses`` labels must match ``band_structs``'. An optional ``structure``
    (pymatgen, ASE, PhonopyAtoms or structure dict) adds its Brillouin zone with
    the bands' k-path. ``fermi_level`` applies to both panels, ``show_legend``
    to the bands, ``stack``, ``sigma`` (THz for phonons, eV for electrons),
    ``normalize`` and ``spin_mode`` to the DOS. Mismatched labels, or
    ``stack=True`` with DOS on different grids, raise TraitError.

    Examples:
        From phonon band structure and DOS dicts (NaCl demo data):
        >>> import matterviz as mv
        >>> from matterviz.data import load_nacl_phonons
        >>> phonons = load_nacl_phonons()
        >>> bands, dos = phonons["bands"], phonons["dos"]
        >>> widget = mv.bands_and_dos(band_structs=bands, doses=dos)
    """

    # converted on every assignment, labels checked by _check_stack_grids
    band_structs = normalized_trait(functools.partial(_to_dict, label="band structure"))
    doses = normalized_trait(functools.partial(_to_dict, label="DOS"))
    structure = normalized_trait(functools.partial(structure_to_dict, periodic=True))
    # DOS smearing width in the data unit: THz for phonons, eV for electrons
    sigma = optional_trait(tl.Float, min=0.0)

    _positional_traits = ("band_structs", "doses", "structure")

    @validator("band_structs", "doses", "stack")
    def _check_stack_grids(self, proposal: tl.Bunch) -> Any:
        """Also require band structures and DOS to share labels, checked whichever
        is set last (one validator per trait, so this extends StackedDosCheck's).
        """
        name, value = proposal["trait"].name, proposal["value"]
        if name != "stack":
            bands = value if name == "band_structs" else self.band_structs
            doses = value if name == "doses" else self.doses
            if bands is not None and doses is not None:
                band_keys, dos_keys = labeled_keys(bands), labeled_keys(doses)
                if band_keys != dos_keys:
                    raise ValueError(f"{band_keys=} and {dos_keys=} must be identical")
        if name == "band_structs":
            return value
        return super()._check_stack_grids(proposal)
