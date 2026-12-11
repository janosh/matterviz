"""Density of states visualization widget for Jupyter notebooks."""

from __future__ import annotations

import functools
from typing import Any

import traitlets as tl

from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._normalize import _to_dict, check_stack_grids
from matterviz.widgets._traits import normalized_trait, optional_trait, validator


class DosInputs(tl.HasTraits):
    """``doses`` and ``sigma`` of the DOS widgets. Stacked DOS (``stack=True``) need
    a shared grid, checked whichever of ``doses`` and ``stack`` is set last.
    """

    doses = normalized_trait(functools.partial(_to_dict, label="DOS"))
    # Gaussian smearing width in the data unit: THz for phonon DOS (pymatgen PhononDos
    # frequencies), eV for electronic DOS. matterviz reads sigma in the data unit
    # whatever frequency unit the plot displays.
    sigma = optional_trait(tl.Float, min=0.0)
    stack: Any  # a trait of the widgets using this mixin

    @validator("doses", "stack")
    def _check_stack_grids(self, proposal: tl.Bunch) -> Any:
        """Reject stacked DOS on different grids."""
        is_doses = proposal["trait"].name == "doses"
        doses = proposal["value"] if is_doses else self.doses
        if doses and (self.stack if is_doses else proposal["value"]):
            check_stack_grids(doses)
        return proposal["value"]


class DosWidget(DosInputs, schema.DosWidget):
    """MatterViz widget for visualizing electronic and phonon density of states.

    Accepts pymatgen Dos, CompleteDos (e.g. ``Vasprun(...).complete_dos``),
    PhononDos and CompletePhononDos, phonopy TotalDos and Phonopy objects, or their
    pymatgen-layout dicts. Pass a ``{label: dos}`` dict to overlay several DOS
    curves. Phonopy objects need ``run_total_dos()`` first. ``stack=True`` raises
    TraitError for DOS on different grids.

    ``project="element"`` or ``"site"`` splits site-projected phonon DOS (pymatgen
    CompletePhononDos, phonopy after ``run_total_dos()`` and ``run_projected_dos()``
    on one mesh) into a curve per element or site (``Na1``: symbol and 1-based site
    index), drawn beside the total unless stacked.

    Examples:
        From a phonon DOS dict (NaCl demo data):
        >>> import matterviz as mv
        >>> from matterviz.data import load_nacl_phonons
        >>> dos = load_nacl_phonons()["dos"]
        >>> widget = mv.dos(doses=dos)

        Several DOS curves overlaid, smeared:
        >>> widget = mv.dos({"DFT": dos, "ML": dos}, sigma=0.05)

        Stacked element projections:
        >>> widget = mv.dos(dos, project="element", stack=True)
    """
