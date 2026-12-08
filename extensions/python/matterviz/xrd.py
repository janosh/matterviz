"""Plot X-ray diffraction patterns with the MatterViz XRD widget."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, Literal

import numpy as np
import pandas as pd

from matterviz.interop import check_periodic, is_structure_like, structure_dict
from matterviz.structures import normalize_structures
from matterviz.utils import str_labels
from matterviz.widgets._normalize import normalize_xrd_pattern
from matterviz.widgets.xrd import XrdWidget


if TYPE_CHECKING:
    from collections.abc import Sequence

    from matterviz.typing import AnyStructure

# pattern dicts (x/y arrays), pymatgen DiffractionPatterns or structures
type PatternOrStruct = Mapping[str, Any] | AnyStructure


def xrd_plot(
    patterns: PatternOrStruct
    | Mapping[Any, PatternOrStruct]
    | pd.Series
    | Sequence[AnyStructure],
    *,
    wavelength: float | str | list[dict[str, float]] | None = None,
    radiation: Literal["xray", "neutron", "electron"] | None = None,
    **kwargs: Any,
) -> XrdWidget:
    """Plot XRD patterns of structures (computed in the browser) or given pymatgen
    DiffractionPatterns and pattern dicts.

    Patterns of several inputs are overlaid with a legend (given patterns first,
    then those of structures) and scaled to a shared maximum of 100. MatterViz
    labels each pattern's 5 strongest peaks with their Miller indices (and 2θ
    angles for up to 2 patterns).

    Args:
        patterns (PatternOrStruct | Mapping[str, PatternOrStruct]): A single
            periodic structure (pymatgen, ASE, phonopy or structure dict; disordered
            sites scatter by occupancy), DiffractionPattern or pattern dict (2θ and
            intensity arrays under x and y), a mapping or pd.Series from legend
            labels to them, or a sequence of structures (labeled
            ``"{index} {formula}"``).
        wavelength (float | str | list[dict[str, float]] | None): Wavelength used
            to compute patterns of structures: Å, an anode line such as ``"CuKa1"``
            or doublet such as ``"MoKa"``, or ``[{"wavelength": Å, "weight": w},
            ...]`` lines. None (default) uses the Cu K-alpha doublet for X-rays.
        radiation ("xray" | "neutron" | "electron" | None): Probe used to compute
            patterns of structures. Neutron and electron need a wavelength. None
            (default) means X-rays.
        **kwargs: Passed to XrdWidget, e.g. ``style`` or ``controls_open``.

    Raises:
        ValueError: If patterns are empty, labels collide as strings, an intensity
            is negative or not finite, no intensity is positive, a numeric
            wavelength is not positive, or neutron/electron radiation has no
            wavelength.
        TypeError: If patterns is not a structure or pattern, a mapping of them or a
            sequence of structures, or a structure is not periodic along a, b and c.

    Returns:
        XrdWidget: The MatterViz XRD plot.
    """
    # a pattern dict (x/y keys holding arrays) is one pattern; labels named x and y
    # hold pattern objects
    is_pattern_dict = isinstance(patterns, Mapping) and (
        {"x", "y"} <= patterns.keys()
        and isinstance(patterns["x"], list | tuple | np.ndarray | pd.Series)
    )
    if radiation in ("neutron", "electron") and wavelength is None:
        raise ValueError(f"{radiation=} needs a wavelength (Å), it has no default")
    if isinstance(patterns, list | tuple):  # sequences hold structures only
        patterns = normalize_structures(patterns)
    is_single = (
        is_structure_like(patterns)
        or is_pattern_dict
        or not isinstance(patterns, Mapping | pd.Series)
    )
    labeled = str_labels({"XRD Pattern": patterns} if is_single else patterns)
    if not labeled:
        raise ValueError("patterns must not be empty")
    structures = {
        label: val for label, val in labeled.items() if is_structure_like(val)
    }
    check_periodic(
        {label: structure_dict(val) for label, val in structures.items()}, "XRD needs"
    )
    given: dict[str, dict[str, Any]] = {}
    for label, value in labeled.items():
        if label in structures:
            continue
        expected = (
            f"{label!r}: expected a structure (pymatgen, ASE, phonopy, structure "
            f"dict), DiffractionPattern or pattern dict, got {type(value).__name__}"
        )
        try:  # non-finite intensities raise here
            pattern = normalize_xrd_pattern(value)
        except TypeError as exc:
            raise TypeError(expected) from exc
        if pattern is None:
            raise TypeError(expected)
        intensities = np.asarray(pattern["y"], dtype=float)
        if len(intensities) == 0:
            raise ValueError(f"No intensities found in the diffraction pattern {label}")
        if not np.isfinite(intensities).all() or np.any(intensities < 0):
            raise ValueError(
                f"Intensities for {label!r} must be finite and non-negative"
            )
        given[label] = pattern
    has_peak = any(np.any(np.asarray(pat["y"]) > 0) for pat in given.values())
    if not structures and not has_peak:
        raise ValueError("At least one diffraction intensity must be positive")
    if is_single:  # one unlabeled pattern or structure
        given_patterns = next(iter(given.values()), None)
        structs = next(iter(structures.values()), None)
    else:
        given_patterns, structs = given or None, structures or None
    return XrdWidget(
        patterns=given_patterns,
        structures=structs,
        wavelength=wavelength,
        radiation=radiation,
        **kwargs,
    )
