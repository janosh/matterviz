"""Histograms of distributions and element counts as MatterViz widgets."""

from __future__ import annotations

from collections.abc import Mapping
from numbers import Integral
from typing import TYPE_CHECKING

import numpy as np

from matterviz.utils import require_finite, series_name, str_labels
from matterviz.widgets._normalize import with_defaults
from matterviz.widgets.bar_plot import BarPlotWidget, bar_axis_defaults
from matterviz.widgets.histogram import (
    MAX_BINS,
    HistogramWidget,
    check_log_edges,
    is_log_axis,
)


if TYPE_CHECKING:
    from collections.abc import Sequence
    from typing import Any, Literal

    import pandas as pd
    from numpy.typing import ArrayLike


def elements_hist(
    counts: Mapping[str, float] | pd.Series,
    *,
    max_elements: int | None = None,
    show_values: Literal["percent", "count"] | None = "percent",
    **kwargs: Any,
) -> BarPlotWidget:
    """Bar chart of element counts, sorted from most to least common.

    Args:
        counts (dict[str, float] | pd.Series): Count by element symbol, e.g.
            ``mv.count_elements(["Fe2O3", "Bi2Te3"])``. Zero counts are left out.
        max_elements (int | None): Display only the top n >= 1 elements by
            prevalence.
        show_values ("percent"|"count"|None): "percent" (default) labels bars with
            their share of the total count (incl. elements dropped by max_elements),
            "count" with the count, None hides labels.
        **kwargs: BarPlotWidget traits, e.g. ``x_axis``, ``y_axis`` (merged over the
            default axis labels, ``y_axis={"scale_type": "log"}`` for log counts),
            ``bar``, ``orientation``, ``style``.

    Returns:
        BarPlotWidget: one bar per element.

    Raises:
        ValueError: For max_elements < 1, an invalid show_values, non-finite or
            negative counts, no positive count or elements sharing a string form.
        TypeError: For counts that aren't a mapping or Series, e.g. formulas.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.elements_hist(mv.count_elements(["Fe2O3", "LiFePO4"]))
        >>> widget.series[0]["x"], widget.series[0]["labels"]
        (['O', 'Fe', 'Li', 'P'], ['58%', '25%', '8%', '8%'])
    """
    if max_elements is not None and max_elements < 1:  # [:-n] drops the last n
        raise ValueError(f"{max_elements=} must be a positive integer or None")
    if show_values not in ("percent", "count", None):
        raise ValueError(f"Invalid {show_values=}, must be 'percent', 'count' or None")
    if not hasattr(counts, "items"):  # e.g. formulas, which count_elements counts
        raise TypeError(
            "elements_hist takes counts by element, e.g. mv.count_elements(formulas), "
            f"got {type(counts).__name__}"
        )
    elem_counts = str_labels(counts)
    amounts = require_finite(list(elem_counts.values()), "elements_hist counts")
    if (amounts < 0).any():
        negative = {elem: amt for elem, amt in elem_counts.items() if amt < 0}
        raise ValueError(f"element counts must be >= 0, got {negative}")
    if not (amounts > 0).any():  # would draw an empty plot
        raise ValueError(f"elements_hist: no element with a positive count in {counts}")
    # most common first, ties in input order
    order = np.argsort(-amounts, kind="stable")[: np.count_nonzero(amounts)]
    shown = amounts[order[:max_elements]]
    elements = list(elem_counts)
    series: dict[str, Any] = {
        "x": [elements[idx] for idx in order[:max_elements]],
        "y": shown,
        "label": "Element Count",
    }
    if show_values == "percent":  # shares of all elements, not just the shown ones
        series["labels"] = [f"{val / amounts.sum():.0%}" for val in shown]
    elif show_values == "count":
        series["labels"] = [
            f"{val:,.0f}" if val.is_integer() else f"{val:.3g}" for val in shown
        ]
    axes = bar_axis_defaults(
        kwargs, category={"label": "Element"}, value={"label": "Element Count"}
    )
    return BarPlotWidget([series], **with_defaults(axes, kwargs))


# Above this many values in all distributions, histograms bin in Python and send fine
# pre-binned counts ({"edges", "counts"}) instead of every value
MAX_BROWSER_HISTOGRAM_VALUES = 1_000_000
# Pre-binned histograms split each requested bin into the largest of these factors
# within FINE_BINS (all highly composite: 10080 has 72 divisors), so the requested
# count shows exactly and the browser's bins slider merges whole fine bins into any
# divisor
HIGHLY_COMPOSITE = (
    *(1, 2, 4, 6, 12, 24, 36, 48, 60, 120, 180, 240, 360, 720, 840),
    *(1260, 1680, 2520, 5040, 10080),
)
FINE_BINS = 10080


def _rule_bin_count(
    values: np.ndarray, rule: str, lo: float, hi: float, *, log_x: bool
) -> int:
    """Bins NumPy's ``rule`` gives over [lo, hi], on log10 values for a log x axis
    (whose bins are log-spaced), so the count doesn't depend on whether values are
    pre-binned.

    Raises:
        ValueError: For a log x axis without positive values in [lo, hi].
    """
    if log_x:
        values = values[(values > 0) & (values >= lo) & (values <= hi)]
        if not values.size:
            raise ValueError("a log x axis needs positive values in range to bin")
        lo = lo if lo > 0 else values.min()
        values, lo, hi = np.log10(values), np.log10(lo), np.log10(hi)
    return len(np.histogram_bin_edges(values, rule, range=(lo, hi))) - 1


def _fine_edges(
    all_values: np.ndarray, bins: int | str, lo: float, hi: float, *, log_x: bool
) -> tuple[np.ndarray, int]:
    """Fine bin edges for pre-binned histograms and the bin count they show.

    A count (or a NumPy rule's, in decades on a log x axis) spans NumPy's edges over
    [lo, hi] (geometric over the positive values on a log x axis, a decade around
    constant data). Each bin splits into the largest ``HIGHLY_COMPOSITE`` factor that
    keeps the fine count within ``FINE_BINS`` and the edges strictly ascending, so
    every factor-th fine edge is bit-identical to the coarse ones and the merged
    counts equal ``np.histogram``'s.

    Raises:
        ValueError: For a log x axis without positive values in [lo, hi], or a range
            too narrow for the bin count.
    """
    if log_x:
        shown = all_values[(all_values > 0) & (all_values >= lo) & (all_values <= hi)]
        if not shown.size:
            raise ValueError("a log x axis needs positive values in range to bin")
        lo = lo if lo > 0 else shown.min()  # a pinned positive lower bound stays
        if lo == hi:
            lo, hi = lo / np.sqrt(10), hi * np.sqrt(10)
    if isinstance(bins, str):
        bins = _rule_bin_count(all_values, bins, lo, hi, log_x=log_x)
    coarse = (
        np.geomspace(lo, hi, bins + 1)
        if log_x
        else np.histogram_bin_edges(all_values, bins, range=(lo, hi))
    )
    factors = [fac for fac in HIGHLY_COMPOSITE[::-1] if fac * bins <= FINE_BINS]
    for factor in factors or [1]:
        fractions = np.arange(factor) / factor
        fine = (
            coarse[:-1, None] * (coarse[1:] / coarse[:-1])[:, None] ** fractions
            if log_x
            else coarse[:-1, None] + np.diff(coarse)[:, None] * fractions
        )
        edges = np.append(fine.ravel(), coarse[-1])
        if (np.diff(edges) > 0).all():
            return edges, bins
    raise ValueError(f"{bins} bins don't fit in the x range {(lo, hi)}")


def _distributions(
    values: ArrayLike | Mapping[Any, ArrayLike],
) -> tuple[str, dict[str, np.ndarray]]:
    """The x axis title and the finite 1D float arrays to bin, keyed by legend label,
    as ``histogram`` documents its values.
    """
    x_axis_title = series_name(values, "Value")
    data = values if isinstance(values, Mapping) else {x_axis_title: values}
    data_arrays = {
        label: require_finite(vals, f"histogram values for {label!r}")
        for label, vals in str_labels(data).items()
    }
    if not data_arrays:
        raise ValueError("histogram values must not be empty.")
    for label, vals in data_arrays.items():
        if vals.ndim != 1 or len(vals) == 0:
            raise ValueError(
                f"histogram values for {label!r} must be a non-empty 1D array."
            )
    return x_axis_title, data_arrays


def histogram(
    values: ArrayLike | Mapping[Any, ArrayLike],
    *,
    bins: int | Sequence[float] | str = "auto",
    x_range: tuple[float | None, float | None] | None = None,
    **kwargs: Any,
) -> HistogramWidget:
    """Histogram of one or more distributions, all on one set of bin edges.

    MatterViz bins the raw values in the browser, where the controls pane changes the
    bin count live. Past ``MAX_BROWSER_HISTOGRAM_VALUES`` values, NumPy bins them
    here into fine bins (decade-uniform on a log x axis) and only their counts reach
    the browser, whose bins slider then steps between exact coarsenings of them.

    Args:
        values: Values to bin: a sequence, NumPy array or pandas Series (whose name
            titles the x axis), or a dict of named ones (keys label the legend,
            e.g. ``dict(list(df.groupby(color)[x]))`` splits column x by column
            color). NaN/inf values raise.
        bins (int | sequence | str, optional): Number of bins (1 to ``MAX_BINS``), a
            NumPy binning rule like "fd" resolved to its bin count, or ascending bin
            edges (positive on a log x axis). Defaults to
            "auto" (NumPy's rule, suited to the sample size), which MatterViz applies
            itself so the bin count stays automatic in the browser.
        x_range (tuple, optional): The range of values to bin, values outside it
            count toward no bin. A None bound is taken from the data. Defaults to
            None (whole data range).
        **kwargs: HistogramWidget traits, e.g. ``normalize="density"`` (unit area),
            ``y_axis={"scale_type": "log"}``, ``x_axis`` (merged over the default
            label), ``mode``, ``bar`` or ``style``.

    Returns:
        HistogramWidget: The histogram, one series per distribution.

    Raises:
        ValueError: For empty or non-finite values, labels sharing a string form
            (1 and "1"), an x_range resolving to lo > hi, a bin count out of
            range, or invalid bin edges.
        TypeError: If bins is a bool.
    """
    x_axis_title, data_arrays = _distributions(values)
    if isinstance(bins, bool):
        raise TypeError(f"bins must be a count, rule or edges, got {bins!r}")
    if isinstance(bins, Integral):  # NumPy ints too
        bins = int(bins)
        if not 1 <= bins <= MAX_BINS:
            raise ValueError(f"bins={bins} must be a count from 1 to {MAX_BINS}")
    if x_range is not None and not isinstance(bins, int | str):
        raise ValueError("pass x_range or bin edges, not both: the edges fix the range")
    log_x = is_log_axis(kwargs.get("x_axis"))
    # explicit edges, checked here: the browser would only show a blank widget
    user_edges = None if isinstance(bins, int | str) else np.asarray(bins, float)
    if user_edges is not None:
        if (
            user_edges.ndim != 1
            or not 2 <= len(user_edges) <= MAX_BINS + 1
            or not np.all(np.isfinite(user_edges))
        ):
            raise ValueError(
                f"bin edges must be 2 to {MAX_BINS + 1} finite numbers, got {bins!r}"
            )
        if not np.all(np.diff(user_edges) > 0):
            raise ValueError(f"bin edges must increase strictly, got {bins!r}")
        check_log_edges(user_edges, kwargs.get("x_axis"))
    all_values = np.concatenate(list(data_arrays.values()))
    x_min, x_max = (None, None) if x_range is None else x_range
    lo = np.min(all_values) if x_min is None else x_min
    hi = np.max(all_values) if x_max is None else x_max
    if lo > hi:  # would bin no values in the browser
        raise ValueError(
            f"{x_range=} resolves to {(lo, hi)} with None ends taken from the data, "
            "need lo <= hi"
        )

    n_bins: int | list[float] | None = None  # None: MatterViz's "auto" or as pre-binned
    if len(all_values) > MAX_BROWSER_HISTOGRAM_VALUES:  # send counts, not every value
        if isinstance(bins, int | str):
            edges, n_bins = _fine_edges(all_values, bins, lo, hi, log_x=log_x)
        else:  # explicit edges show as given
            edges = np.asarray(bins, float)
        series = [  # like the browser, np.histogram counts values in the edges only
            {"edges": edges, "counts": np.histogram(vals, edges)[0], "label": label}
            for label, vals in data_arrays.items()
        ]
    else:
        series = [
            {"values": vals, "label": label} for label, vals in data_arrays.items()
        ]
        if isinstance(bins, int):
            n_bins = bins
        elif isinstance(bins, str):  # MatterViz runs NumPy's "auto" rule itself; others
            # resolve to a count the browser spreads over its x range
            if bins != "auto":
                n_bins = _rule_bin_count(all_values, bins, lo, hi, log_x=log_x)
        elif user_edges is not None:
            n_bins = user_edges.tolist()
    defaults: dict[str, Any] = {"x_axis": {"label": x_axis_title}}
    if x_range is not None:
        defaults["x_range"] = [lo, hi]
    return HistogramWidget(series, bins=n_bins, **with_defaults(defaults, kwargs))
