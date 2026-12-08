"""Tests for CompositionWidget rendering and notebook integration."""

from __future__ import annotations

import importlib.util
import json
from typing import Any

import pytest
import traitlets as tl

from matterviz.widgets.composition import CompositionWidget
from tests.widgets.conftest import NEEDS_LOCAL_BUNDLE


MANY_ELEMENTS = {"Li": 0.1, "Na": 0.05, "K": 0.05, "Mg": 0.1, "Ca": 0.05, "Ba": 0.05}
MANY_ELEMENTS |= {"Al": 0.1, "Si": 0.2, "Ti": 0.05, "V": 0.05, "Cr": 0.05, "Mn": 0.1}
MANY_ELEMENTS |= {"Fe": 0.15, "Co": 0.05, "Ni": 0.05, "Cu": 0.05, "Zn": 0.05, "O": 1.0}


@pytest.mark.parametrize(
    ("composition_input", "expected"),
    [
        ("Fe2O3", {"Fe": 2, "O": 3}),
        ({"Fe": 2, "O": 3}, {"Fe": 2, "O": 3}),
        ("Li0.5FePO4", {"Li": 0.5, "Fe": 1, "P": 1, "O": 4}),
        ("CuSO4(H2O)5", {"Cu": 1, "S": 1, "O": 9, "H": 10}),
        (
            "Al0.2Co0.2Cr0.2Fe0.2Ni0.2",
            dict.fromkeys(["Al", "Co", "Cr", "Fe", "Ni"], 0.2),
        ),
        ("Fe", {"Fe": 1}),
        pytest.param({"Fe": 0, "O": 1}, {"O": 1}, id="zero-amounts-dropped"),
        pytest.param({"Fe": 1000.0, "O": 1500.0}, {"Fe": 1000, "O": 1500}, id="large"),
        pytest.param(
            "".join(f"{elem}{amt}" for elem, amt in MANY_ELEMENTS.items()),
            MANY_ELEMENTS,
            id="many-elements",
        ),
    ],
)
def test_widget_composition_inputs(
    composition_input: str | dict[str, float], expected: dict[str, float]
) -> None:
    """Widget must handle different composition input types and formats."""
    widget = CompositionWidget(composition=composition_input)
    assert widget.widget_type == "composition"
    assert widget.composition == expected
    json.dumps(widget.composition)
    widget = CompositionWidget()  # later assignments convert too
    widget.composition = composition_input
    assert widget.composition == expected


@pytest.mark.parametrize(
    ("species_input", "expected"),
    [
        ({"Fe2+": 1, "O2-": 1}, {"Fe2+": 1.0, "O2-": 1.0}),
        ({"Fe3+": 0.5, "Fe2+": 0.5, "O2-": 1}, {"Fe3+": 0.5, "Fe2+": 0.5, "O2-": 1.0}),
        ({"Na+": 1, "Cl": 1}, {"Na+": 1.0, "Cl": 1.0}),  # species mixed with elements
        ({"Fe2.5+": 2, "O2-": 5}, {"Fe2.5+": 2.0, "O2-": 5.0}),
        ({26: 1, "O2-": 1}, {"Fe": 1.0, "O2-": 1.0}),  # atomic numbers as symbols
        ({"Fe2+": 0, "O2-": 1}, {"O2-": 1.0}),  # zero amounts dropped
    ],
)
def test_widget_keeps_oxidation_states(
    species_input: dict[Any, float], expected: dict[str, float]
) -> None:
    """Species keys sync as given, so Fe2+ and Fe3+ stay separate segments."""
    composition = CompositionWidget(species_input).composition
    assert composition == expected
    assert {type(amount) for amount in composition.values()} == {float}


def test_widget_keeps_pymatgen_species() -> None:
    """Pymatgen species inputs keep their species, summing equal keys."""
    pytest.importorskip("pymatgen.core")
    from pymatgen.core import Composition, Lattice, Species, Structure

    fe_o_structure = Structure(
        Lattice.cubic(4), ["Fe2+", "O2-"], [[0, 0, 0], [0.5, 0.5, 0.5]]
    )
    spin_species = {Species("Fe", 2, spin=5): 1, Species("O", -2): 1}
    pmg_comp = Composition({"Fe2+": 1, "O2-": 1})
    species_dict = {Species("Fe", 2): 1, Species("O", -2): 1}
    for comp in [pmg_comp, species_dict, fe_o_structure, spin_species]:
        assert CompositionWidget(comp).composition == {"Fe2+": 1.0, "O2-": 1.0}
    same_species = {"Fe2+": 1, Species("Fe", 2): 2, Species("Fe", 2.5): 1}
    expected = {"Fe2+": 3.0, "Fe2.5+": 1.0}
    assert CompositionWidget(same_species).composition == expected


@pytest.mark.parametrize(
    ("composition", "match"),
    [
        ({"Xx2+": 1, "O2-": 1}, "element symbol 'Xx2\\+'"),
        ({"Fe2+": 1, "Qq": 1}, "element symbol 'Qq'"),
        ({"Fe2+": "a lot"}, "Invalid amount for Fe2\\+: 'a lot'"),
        ({"Fe02+": 1}, "element symbol 'Fe02\\+'"),
        ({"Fe12+": 1, "O": 1}, "element symbol 'Fe12\\+'"),  # MatterViz rejects too
        ({"Fe2+": float("nan"), "O2-": 1}, "must be finite.*'Fe2\\+': nan"),
        ("InvalidComposition123", "Unexpected character 'v' at"),
        ({"invalid": "composition"}, "element symbol 'invalid'"),
        ({"Fe": "a lot"}, "Invalid amount for Fe: .a lot."),
        # MatterViz draws no segment for it, which showed {Fe: -1, O: 2} as all O
        ({"Fe": -1, "O": 2}, "finite and non-negative, got {.Fe.: -1.0}"),
        *[(comp, "No elements with nonzero amounts") for comp in ({}, {"Fe": 0})],
    ],
)
def test_widget_rejects_invalid_compositions(composition: Any, match: str) -> None:
    """Invalid formulas, elements, species and amounts raise naming the problem."""
    with pytest.raises(tl.TraitError, match=match):
        CompositionWidget(composition)


@pytest.mark.skipif(
    importlib.util.find_spec("playwright") is None, reason="needs playwright"
)
@NEEDS_LOCAL_BUNDLE
def test_widget_species_composition_renders() -> None:
    """A species composition renders headlessly."""
    report = CompositionWidget({"Fe2+": 1, "O2-": 1}).render_report(timeout=60)
    assert report.ok, report.error
    assert not report.is_blank
