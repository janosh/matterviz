"""Equation-of-state fits of energy-volume scans for Jupyter notebooks."""

from __future__ import annotations

from matterviz.widgets._schema_traits import EosPlotTraits
from matterviz.widgets.base import MatterVizWidget


class EosPlotWidget(EosPlotTraits, MatterVizWidget):
    """Fit and plot an equation of state through an energy-volume scan.

    ``volumes`` (Å³) and ``energies`` (eV) are the scan, fitted in the browser with
    each of ``kinds`` (default Birch-Murnaghan). ``fits`` syncs back the fitted E0,
    V0, B0, B0' and RMSE per kind.

    Examples:
        >>> import matterviz as mv
        >>> volumes = [36, 38, 40, 42, 44]
        >>> energies = [-8.1, -8.35, -8.42, -8.38, -8.25]
        >>> widget = mv.eos_plot(volumes=volumes, energies=energies)
    """
