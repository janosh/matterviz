"""Uncertainty calibration visualizations."""

from __future__ import annotations

from collections.abc import Mapping
from statistics import NormalDist
from typing import TYPE_CHECKING

import numpy as np

from matterviz.utils import align_series, series_name, str_labels
from matterviz.widgets._normalize import with_defaults
from matterviz.widgets.scatter_plot import ScatterPlotWidget


if TYPE_CHECKING:
    from typing import Any

    from numpy.typing import ArrayLike


def _load_regression_data(
    y_true: ArrayLike, y_pred: ArrayLike, y_std: ArrayLike | Mapping[str, ArrayLike]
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
    true_vals = np.asarray(y_true, dtype=float)
    pred_vals = np.asarray(y_pred, dtype=float)
    if not true_vals.size:
        raise ValueError("Uncertainty plots need non-empty data")
    std_arrays = {
        key: np.asarray(std, dtype=float) for key, std in str_labels(y_std).items()
    }
    for name, values in [
        ("y_true", true_vals),
        ("y_pred", pred_vals),
        *std_arrays.items(),
    ]:
        if values.ndim != 1 or values.shape != true_vals.shape:
            raise ValueError(
                f"{name} must be 1D with shape {true_vals.shape}, got {values.shape}"
            )
        if not np.isfinite(values).all():
            raise ValueError(f"{name} must contain only finite values")
    return true_vals, pred_vals, std_arrays


def qq_gaussian(
    y_true: ArrayLike,
    y_pred: ArrayLike,
    y_std: ArrayLike | Mapping[str, ArrayLike],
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
        **kwargs: Passed to ScatterPlotWidget, e.g. x_axis, y_axis, styles or
            parity, which draws the perfect calibration line y = x in red by default
            (``{"identity_line": {"color": "blue"}}`` restyles it, None hides it).

    Returns:
        ScatterPlotWidget: Q-Q calibration plot.
    """
    y_true, y_pred, y_std = _load_regression_data(y_true, y_pred, y_std)
    residuals = y_pred - y_true
    eps = 1e-10
    exp_proportions = np.linspace(eps, 1 - eps, 100)
    quantiles = np.array(list(map(NormalDist().inv_cdf, exp_proportions)))

    series, fill_regions = [], []
    for series_idx, (key, std) in enumerate(y_std.items()):
        if np.any(std <= 0):
            raise ValueError(f"Uncertainties for {key!r} must be positive")
        z_scored = np.sort(residuals / std)
        n_below = np.searchsorted(z_scored, quantiles, side="right")
        obs_proportions = n_below / residuals.size
        miscal_area = np.trapezoid(
            np.abs(obs_proportions - exp_proportions), x=exp_proportions
        )
        series.append(
            {
                "x": exp_proportions,
                "y": obs_proportions,
                "markers": "line",
                "label": f"{key} (miscal: {miscal_area:.2f})",
                "line_style": {"width": 2},
                "metadata": {"miscal_area": float(miscal_area)},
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
        "x_range": [0, 1],
        "y_range": [0, 1],
        "parity": {"identity_line": {"color": "red"}, "fit_line": False, "metrics": []},
    }
    return ScatterPlotWidget(series=series, **with_defaults(defaults, kwargs))


def error_decay_with_uncert(
    y_true: ArrayLike,
    y_pred: ArrayLike,
    y_std: ArrayLike | Mapping[str, ArrayLike],
    *,
    percentiles: bool = True,
    **kwargs: Any,
) -> ScatterPlotWidget:
    """Error decay plot as the most uncertain samples are excluded.

    Compares the MAE of the retained samples when excluding them in order of
    decreasing uncertainty to the optimal (decreasing error) and random orders. The
    random baseline is the mean absolute error with a band of the exact standard
    deviation of the running MAE over random exclusion orders (sampling without
    replacement), so no shuffling is needed.

    Args:
        y_true: Ground truth targets. pandas Series pair by index label.
        y_pred: Model predictions.
        y_std: Uncertainties: one array (labeled by its Series name) or a dict of
            several uncertainty estimates to compare.
        percentiles: Show excluded samples as a percentage rather than a count.
        **kwargs: Passed to ScatterPlotWidget, e.g. x_axis, y_axis, styles.

    Returns:
        ScatterPlotWidget: Error decay plot.
    """
    y_true, y_pred, y_std = _load_regression_data(y_true, y_pred, y_std)
    abs_err = np.abs(y_true - y_pred)
    n_samples = len(abs_err)
    retained = np.arange(1, n_samples + 1)
    sample_indices = (
        np.linspace(0, n_samples - 1, min(100, n_samples), dtype=int)
        if percentiles
        else np.arange(n_samples)
    )
    xs = (n_samples - retained[sample_indices]).astype(float)
    if percentiles:
        xs *= 100 / n_samples

    if reserved := {"error", "random"} & set(y_std):
        raise ValueError(f"y_std keys {sorted(reserved)} clash with baseline labels")
    decays = {
        key: abs_err[np.argsort(std)].cumsum() / retained for key, std in y_std.items()
    }
    decays["error"] = np.sort(abs_err).cumsum() / retained  # optimal decay
    series: list[dict[str, Any]] = [
        {"x": xs, "y": decay[sample_indices], "markers": "line", "label": key}
        for key, decay in decays.items()
    ]

    # std of the mean of k samples drawn without replacement from n with population
    # variance s^2: s * sqrt((n - k) / (k * (n - 1))), 0 for k = n (finite population
    # correction). This is the n_shuffles -> inf limit of shuffling abs_err.
    finite_pop_corr = (n_samples - retained) / (retained * max(n_samples - 1, 1))
    rand_std = (abs_err.std() * np.sqrt(finite_pop_corr))[sample_indices]
    series.append(
        {
            "x": xs,
            "y": np.full(len(xs), abs_err.mean()),
            "markers": "line",
            "label": "random",
            "line_style": {"dash": "6 4"},
        }
    )
    error_band = {
        "series": {"type": "series", "series_idx": len(series) - 1},
        "error": rand_std,
        "fill": "gray",
        "fill_opacity": 0.2,
    }
    x_label = "Excluded samples (%)" if percentiles else "Excluded samples"
    defaults = {
        "error_bands": [error_band],
        "x_axis": {"label": x_label},
        "y_axis": {"label": "MAE"},
        "y_range": [0, None],
    }
    return ScatterPlotWidget(series=series, **with_defaults(defaults, kwargs))
