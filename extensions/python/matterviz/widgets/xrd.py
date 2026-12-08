"""XRD pattern visualization widget for Jupyter notebooks."""

from __future__ import annotations

import functools
from collections.abc import Mapping
from typing import Any

from matterviz.interop import has_class
from matterviz.widgets._normalize import normalize_xrd_pattern
from matterviz.widgets._schema_traits import XrdTraits
from matterviz.widgets._traits import normalized_trait, validator
from matterviz.widgets.base import MatterVizWidget
from matterviz.widgets.coordination_bar_plot import periodic_structures


_DIFFRACTION_PATTERN = "pymatgen.analysis.diffraction.core.DiffractionPattern"


def _normalize_patterns(patterns: Any) -> dict[str, Any] | None:
    """Pattern dict of one pattern, or ``{label: pattern dict}`` of a mapping of
    pattern dicts or pymatgen DiffractionPatterns (a dict of arrays is one pattern).

    Raises:
        ValueError: If a labeled mapping is empty.
    """
    is_labeled = isinstance(patterns, Mapping) and all(
        isinstance(val, Mapping) or has_class(val, _DIFFRACTION_PATTERN)
        for val in patterns.values()
    )
    if is_labeled and not patterns:
        raise ValueError("XrdWidget patterns mapping must not be empty")
    if is_labeled:
        return {
            str(label): normalize_xrd_pattern(pattern)
            for label, pattern in patterns.items()
        }
    return normalize_xrd_pattern(patterns)


class XrdWidget(XrdTraits, MatterVizWidget):
    """MatterViz widget for visualizing X-ray diffraction patterns.

    ``patterns`` takes a pymatgen DiffractionPattern or a dict with keys x
    (2-theta), y (intensity) and optional hkls/d_hkls/kind, or a ``{label:
    pattern}`` mapping of them to overlay several with a legend. ``structures``
    (one structure, a sequence or a ``{label: structure}`` mapping of pymatgen,
    ASE, phonopy structures or structure dicts) get their patterns computed in the
    browser with ``wavelength`` (Å, or an anode line such as ``"CuKa1"``; default
    Cu K-alpha doublet) and ``radiation`` (``"xray"``, ``"neutron"``, ``"electron"``),
    overlaid after ``patterns``.

    Patterns without hkls are treated as measured scans (``kind="profile"``): drawn
    as a line and never broadened. Pass ``kind="sticks"`` to force bar rendering.

    Examples:
        From a structure (pattern computed in the browser):
        >>> import numpy as np
        >>> from matterviz.interop import make_structure
        >>> nacl = make_structure(np.eye(3) * 5.64, ["Na", "Cl"], [[0] * 3, [0.5] * 3])
        >>> from matterviz.widgets import XrdWidget
        >>> widget = XrdWidget(structures=nacl, wavelength="MoKa1")

        From a dict of a measured scan (no hkls, so drawn as a line):
        >>> two_theta = np.linspace(20, 80, 601)
        >>> intensities = 100 * np.exp(-(((two_theta - 31.7) / 0.2) ** 2))
        >>> data = {"x": two_theta, "y": intensities}
        >>> widget = XrdWidget(patterns=data)

        A measured scan overlaid with the computed pattern of a structure:
        >>> widget = XrdWidget(patterns={"measured": data}, structures={"NaCl": nacl})
    """

    patterns = normalized_trait(_normalize_patterns)
    structures = normalized_trait(
        functools.partial(periodic_structures, need="XRD needs")
    )

    _positional_traits = ("patterns",)

    @validator("wavelength")
    def _check_wavelength(self, proposal: dict[str, Any]) -> Any:
        """Reject wavelengths <= 0 Å, which MatterViz can't diffract with."""
        if isinstance(wavelength := proposal["value"], float) and not wavelength > 0:
            raise ValueError(
                f"wavelength must be a positive number of Å, got {wavelength}"
            )
        return wavelength
