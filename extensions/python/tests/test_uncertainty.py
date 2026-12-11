"""Tests for uncertainty plots (error decay and Q-Q)."""

from __future__ import annotations

import itertools
from statistics import NormalDist
from typing import TYPE_CHECKING, Any

import numpy as np
import pandas as pd
import pytest
from scipy import stats

from matterviz.uncertainty import error_decay_with_uncert, qq_gaussian
from tests.conftest import ArraysOrSeries, xs, y_pred, y_true


if TYPE_CHECKING:
    from collections.abc import Callable

    from numpy.typing import ArrayLike

PLOTS = [qq_gaussian, error_decay_with_uncert]


@pytest.mark.parametrize("y_std", [y_true - y_pred, {"y_std_mock": y_true - y_pred}])
def test_error_decay_with_uncert(
    arrays_or_series: ArraysOrSeries, y_std: ArrayLike | dict[str, ArrayLike]
) -> None:
    """Error decay widget has uncertainty, optimal and random series plus a band."""
    widget = error_decay_with_uncert(*arrays_or_series, y_std)
    assert widget.x_axis == {"label": "Excluded samples (%)"}
    assert widget.y_axis == {"label": "MAE"}
    assert widget.y_range == [0, None]
    std_key = "y_std_mock" if isinstance(y_std, dict) else "std"
    assert [srs["label"] for srs in widget.series] == [std_key, "error", "random"]
    (band,) = widget.error_bands
    assert band["series"] == {"type": "series", "series_idx": 2}
    assert len(band["error"]) == len(widget.series[2]["x"]) == len(y_true)

    # retaining 1, 2, then 3 samples in order of increasing uncertainty
    small = error_decay_with_uncert(np.zeros(3), [9, 1, 8], [1, 2, 3])
    uncert_series, optimal_series, random_series = small.series
    assert uncert_series["y"] == [9, 5, 6]
    assert optimal_series["y"] == [1, 4.5, 6]
    assert random_series["y"] == [6, 6, 6]
    for srs in small.series:
        np.testing.assert_allclose(srs["x"], [200 / 3, 100 / 3, 0], rtol=1e-15, atol=0)
    assert small.error_bands[0]["error"][-1] == 0  # no sampling variance left
    # more than 100 samples are reduced to 100 evenly spaced exclusion counts
    large = error_decay_with_uncert(np.zeros(1000), np.arange(1000), np.arange(1000))
    assert large.series[0]["x"][::99] == [99.9, 0]
    assert large.series[0]["y"][::99] == [0, 499.5]
    assert {len(srs["x"]) for srs in large.series} == {100}


@pytest.mark.parametrize("key", ["error", "random"])
def test_error_decay_reserved_keys(key: str) -> None:
    """y_std keys may not shadow the optimal and random baseline series."""
    with pytest.raises(ValueError, match=rf"y_std keys \['{key}'\] clash"):
        error_decay_with_uncert(y_true, y_pred, {key: np.ones(len(y_true))})


@pytest.mark.parametrize("abs_err", [[3.0], [1.0, 4.0], [0.5, 2.0, 2.0, 7.0, 1.5]])
def test_error_decay_random_band_exact(abs_err: list[float]) -> None:
    """Random band equals the std of the running MAE over all exclusion orders."""
    n_samples = len(abs_err)
    perms = np.array(list(itertools.permutations(abs_err)))
    expected = perms.cumsum(axis=1).std(axis=0) / np.arange(1, n_samples + 1)
    widget = error_decay_with_uncert(np.zeros(n_samples), abs_err, np.ones(n_samples))
    np.testing.assert_allclose(
        widget.error_bands[0]["error"], expected, rtol=1e-12, atol=1e-15
    )


@pytest.mark.parametrize("y_std", [xs, {"foo": xs, "bar": 0.1 * xs}])
@pytest.mark.parametrize(
    ("kwargs", "parity"),
    [
        ({}, {"identity_line": {"color": "red"}, "fit_line": False, "metrics": []}),
        # a user parity dict merges over the red y = x line without fit or metrics
        (
            {"parity": {"identity_line": {"color": "blue"}}},
            {"identity_line": {"color": "blue"}, "fit_line": False, "metrics": []},
        ),
        ({"parity": None}, None),
    ],
)
def test_qq_gaussian(
    arrays_or_series: ArraysOrSeries,
    y_std: ArrayLike | dict[str, ArrayLike],
    kwargs: dict[str, Any],
    parity: dict[str, Any] | None,
) -> None:
    """Q-Q widget has one shaded line per uncertainty and an optional identity."""
    widget = qq_gaussian(*arrays_or_series, y_std, **kwargs)
    assert widget.x_axis == {"label": "Theoretical Quantile"}
    assert widget.y_axis == {"label": "Observed Quantile"}
    assert widget.x_range == widget.y_range == [0, 1]
    keys = list(y_std) if isinstance(y_std, dict) else ["std"]
    assert [srs["label"].split(" (miscal: ")[0] for srs in widget.series] == keys
    for idx, srs in enumerate(widget.series):
        fill = widget.fill_regions[idx]
        assert fill["upper"] == {"type": "series", "series_idx": idx}
        assert fill["lower"]["values"] == srs["x"]
    assert len(widget.fill_regions) == len(keys)
    assert widget.parity == parity


def test_qq_gaussian_values() -> None:
    """Observed proportions are the z-scores' empirical CDF at normal quantiles."""
    rng = np.random.default_rng(seed=0)
    frame = pd.DataFrame({"true": rng.normal(size=100), "sigma": 0.5})
    frame["pred"] = frame["true"] + rng.normal(0, 0.1, 100)  # 5x underconfident
    (named,) = qq_gaussian(frame["true"], frame["pred"], frame["sigma"]).series
    proportions = np.linspace(1e-10, 1 - 1e-10, 100)
    assert named["x"] == proportions.tolist()
    z_scores = ((frame["pred"] - frame["true"]) / 0.5).to_numpy()
    expected = (z_scores[:, None] <= stats.norm.ppf(proportions)).mean(axis=0)
    np.testing.assert_array_equal(named["y"], expected)
    miscal_area = np.trapezoid(np.abs(expected - proportions), proportions)
    assert (
        named["label"] == f"sigma (miscal: {miscal_area:.2f})" == "sigma (miscal: 0.19)"
    )

    extreme = qq_gaussian(np.zeros(2), np.full(2, 100), np.ones(2))
    assert extreme.series[0]["label"] == "std (miscal: 0.50)"
    # repeated residuals on a quantile boundary all count toward the CDF
    quantiles = np.array([NormalDist().inv_cdf(prop) for prop in proportions])
    residuals = np.array([-1, *[quantiles[35]] * 2, 1])
    observed = qq_gaussian(np.zeros(4), residuals, np.ones(4)).series[0]["y"]
    assert observed == [np.count_nonzero(residuals <= quant) / 4 for quant in quantiles]
    # stdlib quantiles match scipy's to 2.7 eps here (both within 2.4 eps of 40-digit
    # mpmath values), so 4 eps bounds the difference
    np.testing.assert_allclose(
        quantiles, stats.norm.ppf(proportions), rtol=4 * np.finfo(float).eps, atol=0
    )


@pytest.mark.parametrize("plot", PLOTS)
def test_uncertainty_input_types(plot: Callable) -> None:
    """Unsigned ints don't wrap residuals and shuffled Series pair by index label."""
    true_vals, pred_vals, std = [1.0, 2.0, 5.0, 3.0], [2.0, 1.0, 3.0, 7.0], [1, 2, 1, 4]
    expected = plot(true_vals, pred_vals, std).series
    as_uint = [np.array(vals, dtype="uint8") for vals in (true_vals, pred_vals, std)]
    assert plot(*as_uint).series == expected
    frame = pd.DataFrame({"true": true_vals, "pred": pred_vals}, index=list("abcd"))
    std_srs = pd.Series(std, index=frame.index, name="std").iloc[[1, 3, 0, 2]]
    for y_std in (std_srs, {"std": std_srs}):
        aligned = plot(frame["true"], frame["pred"].iloc[[2, 0, 3, 1]], y_std)
        assert aligned.series == expected


@pytest.mark.parametrize("plot", PLOTS)
@pytest.mark.parametrize(
    ("true_vals", "pred_vals", "std", "match"),
    [
        ([[0], [0]], [1, 2], [1, 1], r"y_true must be 1D.* got shape \(2, 1\)"),
        ([[0], [0]], [[1], [2]], [[1], [1]], r"y_true must be 1D.* got shape \(2, 1\)"),
        ([0, 0], [1], [1, 1], r"y_true must be 1D.* as long as y_pred \(1,\)"),
        ([0, 0], [1, 2], {"a": [1]}, r"a must be 1D.* got shape \(1,\)"),
        ([0, 0], [1, 2], [[1], [1]], r"std must be 1D.* got shape \(2, 1\)"),
        ([0, np.nan], [1, 2], [1, 1], "y_true has 1 non-finite"),
        ([0, 0], [1, -np.inf], [1, 1], "y_pred has 1 non-finite"),
        ([0, 0], [1, 2], [1, np.inf], "y_std 'std' has 1 non-finite"),
        ([], [], [], "y_true must be 1D, non-empty"),
    ],
)
def test_uncertainty_invalid_arrays(
    plot: Callable, true_vals: list, pred_vals: list, std: Any, match: str
) -> None:
    """Broadcastable shapes, non-finite and empty data raise before plotting."""
    with pytest.raises(ValueError, match=match):
        plot(true_vals, pred_vals, std)


@pytest.mark.parametrize("std", [[0], [-1]])
def test_qq_gaussian_nonpositive_uncertainties(std: list[float]) -> None:
    """Calibration needs positive standard deviations."""
    with pytest.raises(ValueError, match="Uncertainties for 'std' must be positive"):
        qq_gaussian([0], [1], std)
