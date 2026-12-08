"""Parity and density plots."""

from __future__ import annotations

from numbers import Integral
from typing import TYPE_CHECKING

import numpy as np

from matterviz.utils import df_to_arrays
from matterviz.widgets._normalize import with_defaults
from matterviz.widgets.binned_scatter_plot import BinnedScatterPlotWidget
from matterviz.widgets.scatter_plot import ScatterPlotWidget


if TYPE_CHECKING:
    from typing import Any

    import pandas as pd
    from numpy.typing import ArrayLike


def _parity_data(
    x: ArrayLike | str,
    y: ArrayLike | str,
    df: pd.DataFrame | None,
    xlabel: str | None,
    ylabel: str | None,
) -> tuple[np.ndarray, np.ndarray, str, str]:
    """Finite 1D x/y float arrays (NaN rows dropped) and axis labels (given ones,
    else column names, array names like a pd.Series' or Actual/Predicted).
    """
    xs, ys = (np.asarray(arr, dtype=float) for arr in df_to_arrays(df, x, y))
    if xs.ndim != 1 or ys.shape != xs.shape:
        raise ValueError(
            f"Expected 1D x and y of equal length, got {xs.shape=}, {ys.shape=}"
        )
    finite = np.isfinite(xs) & np.isfinite(ys)
    if not finite.any():
        raise ValueError("Parity plots need at least one finite (x, y) point")

    def auto_label(arr: ArrayLike | str, default: str) -> str:
        """Column name, array name (unnamed pd.Series: default) or default."""
        if df is not None or isinstance(arr, str):
            return str(arr)
        name = getattr(arr, "name", None)
        return default if name is None else str(name)

    xlabel = xlabel or auto_label(x, "Actual")
    ylabel = ylabel or auto_label(y, "Predicted")
    return xs[finite], ys[finite], xlabel, ylabel


def density_scatter(
    x: ArrayLike | str,
    y: ArrayLike | str,
    *,
    df: pd.DataFrame | None = None,
    xlabel: str | None = None,
    ylabel: str | None = None,
    **kwargs: Any,
) -> ScatterPlotWidget:
    """Parity scatter plot with points colored by their relative Gaussian kernel
    density, computed in the browser (densest drawn last). For millions of points,
    density_hexbin bins instead.

    Args:
        x (array | str): x-values or dataframe column name.
        y (array | str): y-values or dataframe column name.
        df (pd.DataFrame, optional): DataFrame with x and y columns.
        xlabel (str, optional): x-axis label. Auto-detected from data if None.
        ylabel (str, optional): y-axis label. Auto-detected from data if None.
        **kwargs: Passed to ScatterPlotWidget, e.g. point_density (``{"bandwidth":
            0.05}`` sets the kernel std as a fraction of each axis' span, default
            Scott's rule), parity (y = x line, fit line when R² > 0.3 and MAE/R²
            badge by default, e.g. ``{"metrics": []}`` hides the badge, None all
            three), color_scale (e.g. ``{"type": "log"}``) or color_bar.

    Returns:
        ScatterPlotWidget: The density scatter widget.
    """
    xs, ys, xlabel, ylabel = _parity_data(x, y, df, xlabel, ylabel)
    defaults = {
        "x_axis": {"label": xlabel},
        "y_axis": {"label": ylabel},
        "point_density": {},
        "parity": {},
    }
    return ScatterPlotWidget(
        series=[{"x": xs, "y": ys, "markers": "points"}],
        **with_defaults(defaults, kwargs),
    )


def density_hexbin(
    x: ArrayLike | str,
    y: ArrayLike | str,
    *,
    df: pd.DataFrame | None = None,
    bin_px: float | None = None,
    marginal_bins: int | None = None,
    xlabel: str | None = None,
    ylabel: str | None = None,
    **kwargs: Any,
) -> BinnedScatterPlotWidget:
    """Parity plot of points binned into a screen-space density map. Bins are
    recomputed on zoom and switch to individual points when few remain in view.

    Args:
        x (array | str): x-values or dataframe column name.
        y (array | str): y-values or dataframe column name.
        df (pd.DataFrame, optional): DataFrame with x and y columns.
        bin_px (float, optional): Bin size in screen pixels. Defaults to
            matterviz' default (2.8 px). Small bins (e.g. 1.5) look like a
            density-colored scatter plot that stays fast for millions of points.
        marginal_bins (int, optional): Add top x and right y marginal histograms
            with this many bins. Defaults to None (no marginals).
        xlabel (str, optional): x-axis label. Auto-detected if None.
        ylabel (str, optional): y-axis label. Auto-detected if None.
        **kwargs: Passed to BinnedScatterPlotWidget, e.g. parity (as in
            density_scatter), marginals (merged over
            the marginal_bins histograms per side), color_bar or density (merged
            with bin_px).

    Returns:
        BinnedScatterPlotWidget: The binned density widget.

    Raises:
        ValueError: If marginal_bins is not a positive int.
    """
    xs, ys, xlabel, ylabel = _parity_data(x, y, df, xlabel, ylabel)
    defaults: dict[str, Any] = {
        "x_axis": {"label": xlabel},
        "y_axis": {"label": ylabel},
        "color_bar": {"title": "Count"},
        "density": {"bin_px": bin_px} if bin_px is not None else {},
        "parity": {},
    }
    if marginal_bins is not None:
        is_bool = isinstance(marginal_bins, bool)
        if is_bool or not isinstance(marginal_bins, Integral) or marginal_bins < 1:
            raise ValueError(f"{marginal_bins=} must be a positive int")
        marginal = {"type": "histogram", "bins": int(marginal_bins)}
        defaults["marginals"] = {"top": marginal, "right": marginal}
    return BinnedScatterPlotWidget(
        series=[{"x": xs, "y": ys}], **with_defaults(defaults, kwargs)
    )
