"""Uncertainty calibration visualizations."""

from __future__ import annotations

from collections.abc import Mapping
from statistics import NormalDist
from typing import TYPE_CHECKING

import numpy as np

from matterviz.utils import align_series, require_finite, series_name, str_labels
from matterviz.widgets._normalize import with_defaults
from matterviz.widgets.scatter_plot import ScatterPlotWidget


if TYPE_CHECKING:
    from typing import Any

    from numpy.typing import ArrayLike


def _regression_arrays(
    y_true: ArrayLike, y_pred: ArrayLike, y_std: ArrayLike | Mapping[Any, ArrayLike]
) -> tuple[np.ndarray, np.ndarray, dict[str, np.ndarray]]:
    """Finite 1D float arrays of equal length (Series paired by index label), y_std
    as a dict of labeled arrays (a lone one keyed by its Series name, else "std").

    Raises:
        ValueError: For empty arrays, wrong shapes or non-finite values.
    """
    y_true, y_pred, y_std = align_series(y_true, y_pred, y_std)
    if not isinstance(y_std, Mapping):
        y_std = {series_name(y_std, "std"): y_std}
    # float: unsigned ints would wrap the residuals (1 - 2 = 255 as uint8)
    true_vals = require_finite(y_true, "y_true")
    pred_vals = require_finite(y_pred, "y_pred")
    stds = {
        key: require_finite(std, f"y_std {key!r}")
        for key, std in str_labels(y_std).items()
    }
    for name, values in [("y_true", true_vals), ("y_pred", pred_vals), *stds.items()]:
        if values.ndim != 1 or values.shape != pred_vals.shape or not values.size:
            raise ValueError(
                f"{name} must be 1D, non-empty and as long as y_pred "
                f"{pred_vals.shape}, got shape {values.shape}"
            )
    return true_vals, pred_vals, stds


def qq_gaussian(
    y_true: ArrayLike,
    y_pred: ArrayLike,
    y_std: ArrayLike | Mapping[Any, ArrayLike],
    **kwargs: Any,
) -> ScatterPlotWidget:
    """Q-Q Gaussian plot for uncertainty calibration assessment.

    Plots the observed vs expected proportion of z-scored residuals below each
    standard normal quantile. The area between each curve and the diagonal (the
    miscalibration area) is shaded and shown in the legend.

    Args:
        y_true: Ground truth targets. pandas Series pair by index label.
        y_pred: Model predictions.
        y_std: Positive standard deviations: one array (labeled by its Series name)
            or a dict of several uncertainty estimates to compare.
        **kwargs: ScatterPlotWidget traits, merged over the defaults, e.g. x_axis,
            y_axis, styles or parity, which draws the perfect calibration line y = x
            in red (``{"identity_line": {"color": "blue"}}`` restyles it, None hides
            it).

    Returns:
        ScatterPlotWidget: Q-Q calibration plot.

    Examples:
        >>> widget = qq_gaussian([0, 0, 0, 0], [-1, -0.5, 0.5, 1], [1, 1, 1, 1])
        >>> widget.series[0]["label"]
        'std (miscal: 0.07)'
    """
    y_true, y_pred, stds = _regression_arrays(y_true, y_pred, y_std)
    residuals = y_pred - y_true
    exp_proportions = np.linspace(1e-10, 1 - 1e-10, 100)
    quantiles = np.array([NormalDist().inv_cdf(prop) for prop in exp_proportions])

    series, fill_regions = [], []
    for series_idx, (key, std) in enumerate(stds.items()):
        if np.any(std <= 0):
            raise ValueError(f"Uncertainties for {key!r} must be positive")
        z_scored = np.sort(residuals / std)
        obs_proportions = np.searchsorted(z_scored, quantiles, side="right") / std.size
        miscal_area = np.trapezoid(
            np.abs(obs_proportions - exp_proportions), x=exp_proportions
        )
        series.append(
            {
                "x": exp_proportions,
                "y": obs_proportions,
                "markers": "line",
                "label": f"{key} (miscal: {miscal_area:.2f})",
            }
        )
        fill_regions.append(
            {
                "upper": {"type": "series", "series_idx": series_idx},
                "lower": {"type": "data", "values": exp_proportions},
                "fill": "gray",
                "fill_opacity": 0.2,
                "show_in_legend": False,
            }
        )

    defaults = {
        "fill_regions": fill_regions,
        "x_axis": {"label": "Theoretical Quantile"},
        "y_axis": {"label": "Observed Quantile"},
        "x_range": [0, 1],  # proportions, so y = x is the plot's diagonal
        "y_range": [0, 1],
        "parity": {"identity_line": {"color": "red"}, "fit_line": False, "metrics": []},
        "show_legend": True,  # a lone curve's legend holds its miscalibration area
    }
    return ScatterPlotWidget(series=series, **with_defaults(defaults, kwargs))


def error_decay_with_uncert(
    y_true: ArrayLike,
    y_pred: ArrayLike,
    y_std: ArrayLike | Mapping[Any, ArrayLike],
    **kwargs: Any,
) -> ScatterPlotWidget:
    """Error decay plot as the most uncertain samples are excluded.

    Compares the MAE of the retained samples when excluding them in order of
    decreasing uncertainty to the optimal (decreasing error) and random orders, at
    up to 100 evenly spaced numbers of excluded samples. The random baseline is the
    mean absolute error with a band of the exact standard deviation of the running
    MAE over random exclusion orders (sampling without replacement), so no shuffling
    is needed.

    Args:
        y_true: Ground truth targets. pandas Series pair by index label.
        y_pred: Model predictions.
        y_std: Uncertainties: one array (labeled by its Series name) or a dict of
            several uncertainty estimates to compare.
        **kwargs: ScatterPlotWidget traits, merged over the defaults, e.g. x_axis,
            y_axis, styles.

    Returns:
        ScatterPlotWidget: Error decay plot.

    Examples:
        >>> widget = error_decay_with_uncert([0, 0, 0], [9, 1, 8], [1, 2, 3])
        >>> {series["label"]: series["y"] for series in widget.series[:2]}
        {'std': [9.0, 5.0, 6.0], 'error': [1.0, 4.5, 6.0]}
    """
    y_true, y_pred, stds = _regression_arrays(y_true, y_pred, y_std)
    if reserved := {"error", "random"} & set(stds):
        raise ValueError(f"y_std keys {sorted(reserved)} clash with baseline labels")
    abs_err = np.abs(y_true - y_pred)
    n_samples = abs_err.size
    retained = np.arange(1, n_samples + 1)
    shown = np.linspace(0, n_samples - 1, min(100, n_samples), dtype=int)
    excluded_pct = 100 * (n_samples - retained[shown]) / n_samples

    orders = {key: np.argsort(std) for key, std in stds.items()}
    orders["error"] = np.argsort(abs_err)  # optimal decay
    series: list[dict[str, Any]] = [
        {
            "x": excluded_pct,
            "y": (abs_err[order].cumsum() / retained)[shown],
            "markers": "line",
            "label": key,
        }
        for key, order in orders.items()
    ]
    series.append(
        {
            "x": excluded_pct,
            "y": np.full(shown.size, abs_err.mean()),
            "markers": "line",
            "label": "random",
            "line_style": {"dash": "6 4"},
        }
    )
    # std of the mean of k samples drawn without replacement from n with population
    # variance s^2: s * sqrt((n - k) / (k * (n - 1))), 0 for k = n (finite population
    # correction). This is the n_shuffles -> inf limit of shuffling abs_err.
    finite_pop_corr = (n_samples - retained) / (retained * max(n_samples - 1, 1))
    error_band = {
        "series": {"type": "series", "series_idx": len(series) - 1},
        "error": (abs_err.std() * np.sqrt(finite_pop_corr))[shown],
        "fill": "gray",
        "fill_opacity": 0.2,
    }
    defaults = {
        "error_bands": [error_band],
        "x_axis": {"label": "Excluded samples (%)"},
        "y_axis": {"label": "MAE"},
        "y_range": [0, None],
    }
    return ScatterPlotWidget(series=series, **with_defaults(defaults, kwargs))
