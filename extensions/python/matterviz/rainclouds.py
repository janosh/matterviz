"""Raincloud plots as MatterViz box plot widgets."""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np
import pandas as pd

from matterviz.utils import str_labels
from matterviz.widgets._normalize import with_defaults
from matterviz.widgets.box_plot import BoxPlotWidget


if TYPE_CHECKING:
    from collections.abc import Mapping, Sequence
    from typing import Any


def rainclouds(
    data: Mapping[
        str, Sequence[float] | np.ndarray | pd.Series | tuple[pd.DataFrame, str]
    ],
    *,
    bw: float | None = None,
    width_box: float = 0.1,
    **kwargs: Any,
) -> BoxPlotWidget:
    """Raincloud plot (half violin, box and jittered samples) per dataset.

    This plot type was proposed in https://wellcomeopenresearch.org/articles/4-63/v2.
    Each dataset is drawn as a one-sided violin (the cloud), a box plot (the
    umbrella) and jittered samples on the opposite side (the rain). Quartiles,
    whiskers and the KDE are computed in the frontend from the raw samples. Each
    violin is scaled to its own maximum density.

    Args:
        data (dict[str, Sequence[float] | tuple[pd.DataFrame, str]]): Map from labels
            to either sequences of floats or (DataFrame, column name) tuples.
        bw (float, optional): KDE bandwidth as a multiple of each dataset's sample
            standard deviation (scipy's ``gaussian_kde(bw_method=bw)`` convention).
            Defaults to None: MatterViz's Silverman rule picks it per dataset.
        width_box (float, optional): Box width as fraction of each category slot.
            Defaults to 0.1.
        **kwargs: BoxPlotWidget traits over the raincloud defaults, e.g.
            ``orientation`` ("horizontal" default: distributions along the x-axis),
            ``kind`` ("violin+box" default, "violin" or "box"), ``points`` ("strip"
            default, "swarm" or "none", which also shows outliers),
            ``violin_width`` (0.6), ``whisker_mode``, ``show_mean``, ``x_axis``,
            ``style``. ``violin_style`` (opacity 0.7) and ``sample_style`` (radius 2
            px, opacity 0.5) merge over the defaults.

    Returns:
        BoxPlotWidget: one series per dataset.

    Raises:
        ValueError: If data is empty, labels share a string form (1 and "1") or a
            dataset is empty or holds non-finite values.
    """
    if not data:
        raise ValueError("rainclouds needs at least one dataset")
    # the traits are caseless, so compare lowercased; None means the default
    kind = str(kwargs.get("kind") or "violin+box").lower()
    points = str(kwargs.get("points") or "strip").lower()

    series: list[dict[str, Any]] = []
    for label, data_itm in str_labels(data).items():
        match data_itm:
            case (pd.DataFrame() as df_i, col):
                values = np.asarray(df_i[col], dtype=float)
            case _:
                values = np.asarray(data_itm, dtype=float)
        if values.ndim != 1 or len(values) == 0:
            raise ValueError(
                f"rainclouds data for {label!r} must be a non-empty 1D array, got "
                f"shape {values.shape}"
            )
        if not np.isfinite(values).all():
            raise ValueError(f"rainclouds data for {label!r} holds non-finite values")
        entry: dict[str, Any] = {"y": values, "label": label, "box_width": width_box}
        # scipy's scalar bw_method scales the sample std; MatterViz takes value units
        std = values.std(ddof=1) if len(values) > 1 else 0.0
        if bw is not None and "violin" in kind and std > 0:
            entry["bandwidth"] = bw * std
        series.append(entry)

    defaults: dict[str, Any] = {
        "orientation": "horizontal",
        "kind": kind,
        "side": "positive",
        "point_side": "negative",  # rain falls opposite the cloud
        "points": points,
        "violin_width": 0.6,
        "violin_style": {"opacity": 0.7},
        "sample_style": {"radius": 2, "opacity": 0.5},
        # samples are drawn as rain, not as separate outlier markers
        "show_outliers": points == "none",
    }
    return BoxPlotWidget(series, **with_defaults(defaults, kwargs))
