"""Test notebook integration for automatic pymatgen/ASE object rendering."""

from __future__ import annotations

import subprocess
import sys
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

import matterviz as mv
from matterviz import notebook
from matterviz.notebook import create_widget
from tests.conftest import cubic_structure


pmg_core = pytest.importorskip("pymatgen.core")
pmg_dos = pytest.importorskip("pymatgen.phonon.dos")
pmg_xrd = pytest.importorskip("pymatgen.analysis.diffraction.core")
pmg_pd = pytest.importorskip("pymatgen.analysis.phase_diagram")
pmg_edos = pytest.importorskip("pymatgen.electronic_structure.dos")
pmg_spin = pytest.importorskip("pymatgen.electronic_structure.core")


def xrd_pattern() -> Any:
    """Two-peak pymatgen DiffractionPattern."""
    hkls = [[{"hkl": hkl, "multiplicity": 1}] for hkl in ((1, 0, 0), (1, 1, 0))]
    return pmg_xrd.DiffractionPattern([10, 20], [100, 50], hkls, [2.5, 2.0])


WIDGET_MIME = "application/vnd.jupyter.widget-view+json"


@pytest.fixture
def shell() -> Any:
    """IPython shell with notebook_mode turned off again after each test."""
    from IPython.core.interactiveshell import InteractiveShell

    yield InteractiveShell.instance()
    mv.notebook_mode(on=False)


@pytest.mark.parametrize(
    "obj_name", ["structure", "ase_atoms", "composition", "xrd_pattern", "phonopy_dos"]
)
def test_notebook_mode_formats_objects(
    shell: Any, obj_name: str, request: pytest.FixtureRequest
) -> None:
    """With notebook_mode on, pymatgen/ASE/phonopy objects format as widgets."""
    if obj_name == "structure":
        obj = request.getfixturevalue("pmg_structures")[0]
    elif obj_name == "ase_atoms":
        obj = request.getfixturevalue("ase_atoms")[0]
    elif obj_name == "composition":
        obj = pmg_core.Composition("Fe2O3")
    elif obj_name == "xrd_pattern":
        obj = xrd_pattern()
    else:
        phonopy_nacl = request.getfixturevalue("phonopy_nacl")
        phonopy_nacl.run_mesh([10, 10, 10])
        phonopy_nacl.run_total_dos()
        obj = phonopy_nacl.total_dos
    mv.notebook_mode(on=True)
    mv.notebook_mode(on=True)  # idempotent
    data, _metadata = shell.display_formatter.format(obj)
    assert WIDGET_MIME in data
    mv.notebook_mode(on=False)
    data, _metadata = shell.display_formatter.format(obj)
    assert WIDGET_MIME not in data


def test_notebook_mode_preserves_third_party_printers(
    shell: Any, pmg_structures: tuple[Any, Any]
) -> None:
    """Turning off restores a prior printer and keeps one installed meanwhile."""
    formatter = shell.display_formatter.mimebundle_formatter
    key = ("pymatgen.core.structure", "Structure")
    structures = pmg_structures

    def prior(_obj: object) -> dict[str, str]:
        return {"text/plain": "prior"}

    formatter.for_type_by_name(*key, prior)
    mv.notebook_mode(on=True)
    assert formatter.lookup(structures[0]) is notebook._widget_mime_bundle
    mv.notebook_mode(on=False)
    assert formatter.lookup(structures[0]) is prior

    mv.notebook_mode(on=True)

    def replacement(_obj: object) -> dict[str, str]:
        return {"text/plain": "replacement"}

    formatter.for_type(pmg_core.Structure, replacement)
    mv.notebook_mode(on=False)
    assert formatter.lookup(structures[0]) is replacement
    formatter.pop(pmg_core.Structure)


def test_notebook_mode_imports_nothing() -> None:
    """Importing matterviz registers display types by name, importing none."""
    code = (
        "import sys\nfrom IPython.core.interactiveshell import InteractiveShell\n"
        "InteractiveShell.instance()\nimport matterviz as mv\n"
        "from matterviz import notebook\n"
        "assert notebook._previous_printers, 'notebook_mode did not run'\n"
        "print(sorted(mod for mod in ('ase', 'pymatgen.phonon.dos', "
        "'pymatgen.analysis.diffraction.core', 'phonopy') if mod in sys.modules))"
    )
    result = subprocess.run(  # ruff: ignore[subprocess-without-shell-equals-true]
        [sys.executable, "-c", code], capture_output=True, text=True, check=True
    )
    assert result.stdout.strip() == "[]"


def test_notebook_mode_needs_ipython(monkeypatch: pytest.MonkeyPatch) -> None:
    """Outside IPython and marimo, notebook_mode raises instead of doing nothing."""
    monkeypatch.setattr("IPython.get_ipython", lambda: None)
    monkeypatch.delitem(sys.modules, "marimo", raising=False)
    with pytest.raises(RuntimeError, match="needs a running IPython session or marimo"):
        mv.notebook_mode(on=True)


class UnknownType:
    """Type without a registered MatterViz widget."""


class SubclassDos(pmg_dos.PhononDos):
    """PhononDos subclass, which displays like its registered base class."""


class SubclassStructure(pmg_core.Structure):
    """Structure subclass, which displays like its registered base class."""


def test_widget_mime_bundle(pmg_structures: tuple[Any, Any]) -> None:
    """Registered types get widget MIME; others raise instead of a silent repr."""
    bundle = notebook._widget_mime_bundle(pmg_structures[0])
    assert isinstance(bundle, tuple)
    assert WIDGET_MIME in bundle[0]
    with pytest.raises(ValueError, match="No widget"):
        notebook._widget_mime_bundle(UnknownType())


@pytest.mark.parametrize(
    ("obj_factory", "expected_widget", "expected_type"),
    [
        (lambda: pmg_core.Composition("Fe2O3"), "CompositionWidget", "composition"),
        (xrd_pattern, "XrdWidget", "xrd"),
        (
            lambda: pmg_pd.PhaseDiagram(
                [
                    pmg_pd.PDEntry(pmg_core.Composition(formula), energy)
                    for formula, energy in (("Li", -1.9), ("O", -4.2), ("Li2O", -14.3))
                ]
            ),
            "ConvexHullWidget",
            "convex_hull",
        ),
        (lambda: pmg_dos.PhononDos([0, 1, 2], [0, 1, 0]), "DosWidget", "dos"),
        (lambda: SubclassDos([0, 1, 2], [0, 1, 0]), "DosWidget", "dos"),
        (
            lambda: pmg_edos.Dos(
                0.0, np.array([-1, 0, 1]), {pmg_spin.Spin.up: np.array([0, 1, 0])}
            ),
            "DosWidget",
            "dos",
        ),
        (  # trajectory fallback for a list of frame dicts or structures
            lambda: (
                [{"structure": cubic_structure(3, ["Fe"], [0, 0, 0]), "energy": -1.0}]
                * 2
            ),
            "TrajectoryWidget",
            "trajectory",
        ),
        (
            lambda: [cubic_structure(3, ["Fe"], [0, 0, 0])] * 2,
            "TrajectoryWidget",
            "trajectory",
        ),
        (
            lambda: [pmg_core.Structure(np.eye(3) * 3, ["Fe"], [[0, 0, 0]])] * 2,
            "TrajectoryWidget",
            "trajectory",
        ),
        (
            lambda: SubclassStructure(np.eye(3) * 3, ["Fe"], [[0, 0, 0]]),
            "StructureWidget",
            "structure",
        ),
    ],
    ids=[
        *("composition", "xrd", "phase_diagram", "phonon_dos", "phonon_dos_subclass"),
        *("electronic_dos", "trajectory_dicts", "trajectory_structure_dicts"),
        *("trajectory_pymatgen", "structure_subclass"),
    ],
)
def test_create_widget(
    obj_factory: Any, expected_widget: str, expected_type: str
) -> None:
    """create_widget picks the widget registered for a type or its base class."""
    widget = create_widget(obj_factory())
    assert type(widget).__name__ == expected_widget
    assert widget.widget_type == expected_type


@pytest.mark.parametrize(
    ("bad_input", "match"),
    [(42, "No widget registered"), ([], "empty sequence"), ("string", "No widget")],
)
def test_create_widget_unknown_type_raises(bad_input: Any, match: str) -> None:
    """create_widget raises ValueError for unregistered/empty types."""
    with pytest.raises(ValueError, match=match):
        create_widget(bad_input)


@pytest.mark.parametrize("running", [True, False])
def test_notebook_mode_in_marimo(
    monkeypatch: pytest.MonkeyPatch, running: bool
) -> None:
    """In a marimo notebook, supported classes get a _display_ that notebook_mode off
    removes. An imported marimo without a running notebook (a script) is not one.
    """
    monkeypatch.setattr("IPython.get_ipython", lambda: None)
    marimo = SimpleNamespace(running_in_notebook=lambda: running)
    monkeypatch.setitem(sys.modules, "marimo", marimo)
    assert mv.notebook.in_marimo_notebook() is running
    if not running:
        with pytest.raises(RuntimeError, match="needs a running IPython session"):
            mv.notebook_mode(on=True)
        assert not hasattr(pmg_core.Composition, "_display_")
        return
    mv.notebook_mode(on=True)
    try:
        composition = pmg_core.Composition("Fe2O3")
        widget = composition._display_()  # ty: ignore[missing-attribute]
        assert widget.widget_type == "composition"
    finally:
        mv.notebook_mode(on=False)
    assert not hasattr(pmg_core.Composition, "_display_")
