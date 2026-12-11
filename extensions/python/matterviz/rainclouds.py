"""Raincloud plots as MatterViz box plot widgets."""

from __future__ import annotations

from typing import TYPE_CHECKING

from matterviz.utils import require_finite, str_labels
from matterviz.widgets._normalize import with_defaults
from matterviz.widgets.box_plot import BoxPlotWidget


if TYPE_CHECKING:
    from collections.abc import Mapping
    from typing import Any

    from numpy.typing import ArrayLike


def rainclouds(data: Mapping[str, ArrayLike], **kwargs: Any) -> BoxPlotWidget:
    """Raincloud plot (half violin, box and jittered samples) per dataset.

    This plot type was proposed in https://wellcomeopenresearch.org/articles/4-63/v2.
    Each dataset is drawn as a one-sided violin (the cloud), a box plot (the
    umbrella) and jittered samples on the opposite side (the rain). Quartiles,
    whiskers and the KDE are computed in the browser from the raw samples. Each
    violin is scaled to its own maximum density.

    Args:
        data (dict[str, ArrayLike]): Map from labels to sequences of floats (lists,
            arrays or pandas Series like ``df[col]``).
        **kwargs: BoxPlotWidget traits over the raincloud defaults: ``orientation``
            ("horizontal": distributions along the x-axis), ``kind`` ("violin+box"),
            ``side`` ("positive"), ``points`` ("strip") on ``point_side``
            ("negative"), ``violin_width`` (0.6), ``violin_style`` (opacity 0.7) and
            ``sample_style`` (radius 2 px, opacity 0.5), the style dicts merging
            over the defaults. Others include ``bandwidth`` ("silverman", "scott"
            or a kernel std in data units), ``whisker_mode``, ``show_mean``,
            ``x_axis`` and ``style``.

    Returns:
        BoxPlotWidget: one series per dataset.

    Raises:
        ValueError: If labels share a string form (1 and "1") or a dataset holds
            NaN or infinite values.

    Examples:
        >>> import matterviz as mv
        >>> widget = mv.rainclouds({"a": [1, 2, 3, 8], "b": [2, 4, 4, 5]})
        >>> [(srs["label"], srs["y"]) for srs in widget.series]
        [('a', [1.0, 2.0, 3.0, 8.0]), ('b', [2.0, 4.0, 4.0, 5.0])]
    """
    series = [
        {"y": require_finite(values, f"rainclouds data {label!r}"), "label": label}
        for label, values in str_labels(data).items()
    ]
    defaults = {
        "orientation": "horizontal",
        "kind": "violin+box",
        "side": "positive",
        "points": "strip",
        "point_side": "negative",  # rain falls opposite the cloud
        "violin_width": 0.6,
        "violin_style": {"opacity": 0.7},
        "sample_style": {"radius": 2, "opacity": 0.5},
    }
    return BoxPlotWidget(series, **with_defaults(defaults, kwargs))
