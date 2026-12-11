"""Parity plot of two arrays or pandas Series."""

from __future__ import annotations

from typing import TYPE_CHECKING

from matterviz.utils import align_series, require_finite, series_name
from matterviz.widgets._normalize import with_defaults
from matterviz.widgets.scatter_plot import ScatterPlotWidget


if TYPE_CHECKING:
    from typing import Any

    from numpy.typing import ArrayLike


def density_scatter(x: ArrayLike, y: ArrayLike, **kwargs: Any) -> ScatterPlotWidget:
    """Parity scatter plot with points colored by their relative Gaussian kernel
    density (densest drawn last), a y = x line, a least-squares fit line when
    R² > 0.3 and a MAE/R² badge, all computed in the browser.

    This pairs two columns and names the axes. Everything else is
    ``mv.scatter_plot``: for millions of points, pass the same series to
    ``mv.binned_scatter_plot`` (with ``parity={}``), which bins them by screen pixel.

    Args:
        x (array): x-values. A pandas Series pairs with y by index label and its
            name labels the x-axis (else "Actual").
        y (array): y-values, likewise (else "Predicted").
        **kwargs: ScatterPlotWidget traits over these defaults, e.g. x_axis
            (``{"label": "E (eV)"}``), point_density (``{"bandwidth": 0.05}`` sets
            the kernel std as a fraction of each axis' span, default Scott's rule,
            None colors no points), parity (``{"metrics": ["RMSE"]}`` picks the
            badge metrics, None draws no lines or badge), color_scale
            (``{"type": "log"}``) or marginals ("histogram").

    Returns:
        ScatterPlotWidget: The density scatter widget.

    Raises:
        ValueError: If x or y hold NaN or infinite values.

    Examples:
        >>> import matterviz as mv
        >>> import pandas as pd
        >>> df = pd.DataFrame({"DFT": [1.0, 2.0, 3.0], "ML": [1.1, 1.9, 3.2]})
        >>> widget = mv.density_scatter(df["DFT"], df["ML"], parity={"metrics": []})
        >>> widget.x_axis, widget.y_axis, widget.parity
        ({'label': 'DFT'}, {'label': 'ML'}, {'metrics': []})
    """
    x_vals, y_vals = align_series(x, y)
    series = {
        "x": require_finite(x_vals, "x"),
        "y": require_finite(y_vals, "y"),
        "markers": "points",
    }
    defaults = {
        "x_axis": {"label": series_name(x, "Actual")},
        "y_axis": {"label": series_name(y, "Predicted")},
        "point_density": {},
        "parity": {},
    }
    return ScatterPlotWidget([series], **with_defaults(defaults, kwargs))
