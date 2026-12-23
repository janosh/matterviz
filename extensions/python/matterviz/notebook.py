"""Display pymatgen, ASE and phonopy objects as MatterViz widgets in notebooks."""

from __future__ import annotations

import importlib
import sys
from typing import TYPE_CHECKING, Any

from matterviz.interop import is_structure_like
from matterviz.widgets._schema_traits import ConvexHullWidget
from matterviz.widgets.band_structure import BandStructureWidget
from matterviz.widgets.composition import CompositionWidget
from matterviz.widgets.dos import DosWidget
from matterviz.widgets.structure import StructureWidget
from matterviz.widgets.trajectory import TrajectoryWidget
from matterviz.widgets.xrd import XrdWidget


if TYPE_CHECKING:
    from matterviz.widgets.base import MatterVizWidget


# Displayable classes by dotted name, so nothing is imported until such an object is
# displayed. pymatgen's PhaseDiagram is an energy convex hull, hence ConvexHullWidget.
_DISPLAY_SPECS: dict[tuple[type[MatterVizWidget], str], tuple[str, ...]] = {
    (StructureWidget, "structure"): (
        "pymatgen.core.structure.Structure",
        "pymatgen.core.structure.IStructure",
        "pymatgen.core.structure.Molecule",
        "pymatgen.core.structure.IMolecule",
        "ase.atoms.Atoms",
        "phonopy.structure.atoms.PhonopyAtoms",
    ),
    (CompositionWidget, "composition"): ("pymatgen.core.composition.Composition",),
    (BandStructureWidget, "band_structs"): (
        "pymatgen.electronic_structure.bandstructure.BandStructure",
        "pymatgen.electronic_structure.bandstructure.BandStructureSymmLine",
        "pymatgen.phonon.bandstructure.PhononBandStructureSymmLine",
        "phonopy.phonon.band_structure.BandStructure",
    ),
    (DosWidget, "doses"): (
        "pymatgen.electronic_structure.dos.Dos",
        "pymatgen.electronic_structure.dos.CompleteDos",
        "pymatgen.phonon.dos.PhononDos",
        "phonopy.phonon.dos.TotalDos",
    ),
    (XrdWidget, "patterns"): ("pymatgen.analysis.diffraction.core.DiffractionPattern",),
    (ConvexHullWidget, "entries"): ("pymatgen.analysis.phase_diagram.PhaseDiagram",),
}
_WIDGET_OF = {name: spec for spec, names in _DISPLAY_SPECS.items() for name in names}
# Printers notebook_mode replaced in IPython, restored when it is turned off
_previous_printers: dict[str, Any] = {}


def create_widget(obj: Any) -> MatterVizWidget:
    """MatterViz widget for a pymatgen/ASE/phonopy object (subclasses included), or
    a trajectory widget for a sequence of structures (objects or structure dicts) or
    frame dicts (with a ``structure`` key).

    Raises:
        ValueError: If no widget displays obj's type, or obj is an empty sequence.
    """
    for cls in type(obj).__mro__:  # obj's class or its nearest registered base
        if spec := _WIDGET_OF.get(f"{cls.__module__}.{cls.__qualname__}"):
            widget_cls, param = spec
            return widget_cls(**{param: obj})
    if isinstance(obj, (list, tuple)):
        if not obj:
            raise ValueError("Cannot create widget from empty sequence")
        is_frame_dict = isinstance(obj[0], dict) and "structure" in obj[0]
        if is_structure_like(obj[0]) or is_frame_dict:
            return TrajectoryWidget(trajectory=obj)
    raise ValueError(
        f"No widget registered for {type(obj).__name__}. Supported types: "
        f"{', '.join(sorted({name.rsplit('.', 1)[1] for name in _WIDGET_OF}))}"
    )


def _widget_mime_bundle(obj: Any) -> dict[str, Any] | tuple[dict, dict] | None:
    """MIME bundle of the MatterViz widget for a registered object. Errors propagate:
    IPython shows the traceback and falls back to the object's own repr.
    """
    return create_widget(obj)._repr_mimebundle_()


def in_marimo_notebook() -> bool:
    """Whether code runs in a marimo notebook (marimo's public check). Merely having
    imported marimo (a script, a test) doesn't count.
    """
    marimo = sys.modules.get("marimo")
    return marimo is not None and marimo.running_in_notebook()


def _set_marimo_display(module_path: str, class_name: str, *, on: bool) -> None:
    """Add (or remove) create_widget as _display_ on the class if importable."""
    try:
        cls = getattr(importlib.import_module(module_path), class_name)
    except (ImportError, AttributeError):
        return
    if on and not hasattr(cls, "_display_"):
        cls._display_ = create_widget  # ty: ignore[invalid-assignment]
    elif not on and vars(cls).get("_display_") is create_widget:
        del cls._display_


def notebook_mode(*, on: bool) -> None:
    """Enable or disable rendering pymatgen/ASE/phonopy objects as widgets.

    In IPython (Jupyter, JupyterLab, VS Code interactive windows), the types are
    registered by name with the MIME-bundle formatter, so nothing is imported until
    such an object is displayed. In marimo, their importable classes get a
    ``_display_`` method. Importing matterviz turns this on in either.

    Args:
        on: If True, enable automatic rendering. If False, restore prior printers
            and remove the ``_display_`` methods.

    Raises:
        RuntimeError: Outside an IPython session and marimo.
    """
    from IPython import get_ipython

    shell = get_ipython()
    in_marimo = in_marimo_notebook()
    if shell is None and not in_marimo:
        raise RuntimeError("notebook_mode needs a running IPython session or marimo")
    for dotted_name in _WIDGET_OF:
        key = module_path, class_name = dotted_name.rsplit(".", 1)
        if in_marimo:
            _set_marimo_display(module_path, class_name, on=on)
        if shell is None:
            continue
        formatter = shell.display_formatter.mimebundle_formatter
        # pop by name also finds printers IPython already resolved to the type
        current = formatter.pop(dotted_name, None)
        if on:
            _previous_printers.setdefault(dotted_name, current)
            formatter.for_type_by_name(*key, _widget_mime_bundle)
        elif current is not _widget_mime_bundle and current is not None:
            formatter.for_type_by_name(*key, current)  # a third party's, keep it
        elif (previous := _previous_printers.get(dotted_name)) is not None:
            formatter.for_type_by_name(*key, previous)
    if not on:
        _previous_printers.clear()
