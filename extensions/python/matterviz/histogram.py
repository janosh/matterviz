"""Histograms of distributions and element counts as MatterViz widgets."""

from __future__ import annotations

from collections.abc import Mapping
from numbers import Integral
from typing import TYPE_CHECKING

import numpy as np
import pandas as pd

from matterviz.compositions import count_elements
from matterviz.enums import ElemCountMode
from matterviz.utils import str_labels
from matterviz.widgets._normalize import with_defaults
from matterviz.widgets.bar_plot import BarPlotWidget, bar_axis_defaults
from matterviz.widgets.histogram import (
    MAX_BINS,
    HistogramWidget,
    check_log_edges,
    is_log_axis,
)


if TYPE_CHECKING:
    from collections.abc import Callable, Sequence
    from typing import Any, Literal

    from numpy.typing import ArrayLike

    from matterviz.typing import ElemCountModeLike, ElemValues


def elements_hist(
    values: ElemValues,
    *,
    count_mode: ElemCountModeLike = ElemCountMode.composition,
    log_y: bool = False,
    max_elements: int | None = None,
    show_values: Literal["percent", "count"] | None = "percent",
    bar_width: float = 0.7,
    opacity: float = 0.8,
    **kwargs: Any,
) -> BarPlotWidget:
    """Bar chart of element occurrence counts, sorted from most to least common.

    Args:
        values (ElemValues): compositional strings, e.g. ["Fe2O3", "Bi2Te3"], or a
            map/Series from element symbols to precomputed counts.
        count_mode ("composition" | "fractional_composition" | "reduced_composition"):
            Reduce or normalize compositions before counting. See `count_elements` for
            details. Only used when values is a list of composition strings/objects.
        log_y (bool, optional): Whether y-axis is log or linear. Default = False.
        max_elements (int | None): Display only the top n >= 1 elements by
            prevalence.
        show_values ("percent"|"count"|None): "percent" (default) labels bars with
            their share of the total count (incl. elements dropped by max_elements),
            "count" with the count, None hides labels.
        bar_width (float): Width of bars as fraction of available space. Default = 0.7.
        opacity (float): Bar opacity between 0 and 1. Default = 0.8.
        **kwargs: BarPlotWidget traits, e.g. ``x_axis``, ``y_axis``, ``bar`` (merged
            over the defaults set here), ``orientation``, ``style``.

    Returns:
        BarPlotWidget: one bar per element.

    Raises:
        ValueError: For max_elements < 1, negative or no positive element counts
            or an invalid show_values.
    """
    if max_elements is not None and max_elements < 1:  # head(-n) drops the last n
        raise ValueError(f"{max_elements=} must be a positive integer or None")
    elem_counts = count_elements(values, count_mode)
    if len(negative := elem_counts[elem_counts < 0]):
        raise ValueError(f"element counts must be >= 0, got {negative.to_dict()}")
    non_zero = elem_counts[elem_counts > 0].sort_values(ascending=False)
    if non_zero.empty:  # would draw an empty plot
        raise ValueError(f"elements_hist: no element with a positive count in {values}")
    total_count = non_zero.sum()  # percent labels are shares of all elements
    if max_elements is not None:
        non_zero = non_zero.head(max_elements)

    counts = non_zero.to_numpy(dtype=float)
    series: dict[str, Any] = {
        "x": [str(elem) for elem in non_zero.index],
        "y": counts,
        "label": "Element Count",
        "bar_width": bar_width,
    }
    if show_values == "percent":
        series["labels"] = [f"{val / total_count:.0%}" for val in counts]
    elif show_values == "count":
        series["labels"] = [
            f"{val:,.0f}" if val.is_integer() else f"{val:.3g}" for val in counts
        ]
    elif show_values is not None:
        raise ValueError(f"Invalid {show_values=}, must be 'percent', 'count' or None")

    count_axis = {"label": "Element Count", "scale_type": "log" if log_y else "linear"}
    axes = bar_axis_defaults(kwargs, category={"label": "Element"}, value=count_axis)
    bar_style = {"opacity": opacity, "stroke_width": 1, "stroke_color": "black"}
    defaults = axes | {"bar": bar_style, "show_legend": False}
    return BarPlotWidget([series], **with_defaults(defaults, kwargs))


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
        rule_input = np.log10(shown) if log_x else all_values
        rule_range = (np.log10(lo), np.log10(hi)) if log_x else (lo, hi)
        bins = len(np.histogram_bin_edges(rule_input, bins, range=rule_range)) - 1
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
    values: ArrayLike | pd.Series | pd.DataFrame | Mapping[Any, ArrayLike],
    x: str | None,
    color: str | None,
    sort_groups: Callable[[list[Any]], list[Any]] | None,
) -> tuple[Any, dict[str, np.ndarray]]:
    """The x axis title and the finite 1D float arrays to bin, keyed by legend label,
    as ``histogram`` documents its values, x, color and sort_groups.
    """
    if isinstance(values, pd.DataFrame):
        if x is None:
            raise ValueError("name the DataFrame column to bin with x=")
        df_used = values[
            list(dict.fromkeys([x, color] if color is not None else [x]))
        ].dropna()
        groups = (
            df_used.groupby(color, sort=False, observed=True)
            if color is not None
            else [(x, df_used)]
        )
        # grouped keys 1 and "1" would share a legend label: str_labels raises
        x_axis_title, data = x, {key: grp[x] for key, grp in groups}
    elif x is not None or color is not None:
        raise TypeError(f"x={x!r} and color={color!r} need a DataFrame")
    else:
        name = getattr(values, "name", None)
        x_axis_title = "Value" if name is None else name
        data = values if isinstance(values, Mapping) else {x_axis_title: values}
    if sort_groups is not None:
        keys = list(data)
        sorted_keys = list(sort_groups(keys))
        # dict keys are unique, so equal length and key set means a permutation
        if len(sorted_keys) != len(keys) or set(sorted_keys) != set(keys):
            raise ValueError(
                f"sort_groups must return a reordering of {keys}, got {sorted_keys}"
            )
        data = {key: data[key] for key in sorted_keys}
    data_arrays = {
        label: np.asarray(vals, dtype=float) for label, vals in str_labels(data).items()
    }
    if not data_arrays:
        raise ValueError("histogram values must not be empty.")
    for label, vals in data_arrays.items():
        if vals.ndim != 1 or len(vals) == 0:
            raise ValueError(
                f"histogram values for {label!r} must be a non-empty 1D array."
            )
        if not np.isfinite(vals).all():
            n_bad = int((~np.isfinite(vals)).sum())
            raise ValueError(
                f"histogram values for {label!r} contain {n_bad} non-finite "
                "(NaN/inf) entries. Drop or replace them before plotting."
            )

    return x_axis_title, data_arrays


def histogram(
    values: ArrayLike | pd.Series | pd.DataFrame | Mapping[Any, ArrayLike],
    *,
    x: str | None = None,
    color: str | None = None,
    sort_groups: Callable[[list[Any]], list[Any]] | None = None,
    bins: int | Sequence[float] | str = "auto",
    x_range: tuple[float | None, float | None] | None = None,
    density: bool = False,
    log_y: bool = False,
    **kwargs: Any,
) -> HistogramWidget:
    """Histogram of one or more distributions, all on one set of bin edges.

    MatterViz bins the raw values in the browser, where the controls pane changes the
    bin count live. Past ``MAX_BROWSER_HISTOGRAM_VALUES`` values, NumPy bins them
    here into fine bins (decade-uniform on a log x axis) and only their counts reach
    the browser, whose bins slider then steps between exact coarsenings of them.

    Args:
        values: Values to bin: a sequence, NumPy array or pandas Series, a dict of
            named ones (keys label the legend), or a DataFrame with ``x`` naming
            the column to bin. NaN/inf values raise a ValueError rather than being
            silently dropped (DataFrame rows with NaN are dropped).
        x (str, optional): DataFrame column to bin.
        color (str, optional): DataFrame column to split into one distribution per
            value, in order of first appearance.
        sort_groups (Callable[[list], list], optional): Reorders the distributions
            (legend and draw order): takes the list of group keys (``color`` column
            values or dict keys, in given order) and returns them reordered, e.g.
            ``sorted`` or ``lambda keys: keys[::-1]``. Defaults to None (keep order).
        bins (int | sequence | str, optional): Number of bins (1 to ``MAX_BINS``), a
            NumPy binning rule like "fd" resolved to its bin count, or ascending bin
            edges (positive on a log x axis). Defaults to
            "auto" (NumPy's rule, suited to the sample size), which MatterViz applies
            itself so the bin count stays automatic in the browser.
        x_range (tuple, optional): The range of values to include in the histogram.
            A None bound is taken from the data. Defaults to None (whole data range).
        density (bool, optional): Whether to normalize each histogram to unit area
            (``normalize="density"``). Defaults to False.
        log_y (bool, optional): Whether to log scale the count axis. Defaults to False.
        **kwargs: Widget traits, e.g. ``x_axis``, ``y_axis``, ``bar`` (merged over the
            defaults set here), ``mode``, ``normalize`` or ``style``.

    Returns:
        HistogramWidget: The histogram, one series per distribution.

    Raises:
        ValueError: For empty or non-finite values, labels sharing a string form
            (1 and "1"), a DataFrame without ``x``, an x_range resolving to
            lo > hi, sort_groups not returning a reordering of the group keys, a bin
            count out of range, or invalid bin edges.
        TypeError: If x or color name columns but values is no DataFrame, or bins
            is a bool.
    """
    x_axis_title, data_arrays = _distributions(values, x, color, sort_groups)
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

    # like np.histogram, values outside x_range count toward no bin
    in_range = {
        label: vals[(vals >= lo) & (vals <= hi)] for label, vals in data_arrays.items()
    }
    n_bins: int | list[float] | None = None  # None: MatterViz's "auto" or as pre-binned
    if len(all_values) > MAX_BROWSER_HISTOGRAM_VALUES:  # send counts, not every value
        if isinstance(bins, int | str):
            edges, n_bins = _fine_edges(all_values, bins, lo, hi, log_x=log_x)
        else:  # explicit edges show as given
            edges = np.asarray(bins, float)
        series = [
            {"edges": edges, "counts": np.histogram(vals, edges)[0], "label": label}
            for label, vals in in_range.items()
        ]
    else:
        series = [{"values": vals, "label": label} for label, vals in in_range.items()]
        if isinstance(bins, int):
            n_bins = bins
        elif isinstance(bins, str):  # MatterViz runs NumPy's "auto" rule itself; others
            # resolve to a count the browser spreads over its x range
            if bins != "auto":
                edges = np.histogram_bin_edges(all_values, bins, range=(lo, hi))
                n_bins = len(edges) - 1
        elif user_edges is not None:
            n_bins = user_edges.tolist()
    defaults: dict[str, Any] = {
        "x_axis": {"label": str(x_axis_title)},
        "y_axis": {
            "label": "Density" if density else "Count",
            "scale_type": "log" if log_y else "linear",
        },
        "normalize": "density" if density else "count",
        "mode": "overlay" if len(series) > 1 else "single",
        "show_legend": len(series) > 1,
    }
    if x_range is not None:
        defaults["x_range"] = [lo, hi]
    return HistogramWidget(series, bins=n_bins, **with_defaults(defaults, kwargs))
