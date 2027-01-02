"""Interactive periodic table widget for Jupyter notebooks."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import numpy as np
import traitlets as tl

from matterviz.formula import ELEMENTS
from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._normalize import materialize_iterator, normalize_plot_json
from matterviz.widgets._traits import optional_trait, validator


if TYPE_CHECKING:
    import pandas as pd


def float_array(values: Any, label: str) -> np.ndarray[Any, np.dtype[np.float64]]:
    """Validate values as a 1D numeric array and return it as float64.

    Raises:
        ValueError: If values isn't a 1D numeric array.
    """
    try:
        arr = np.asarray(materialize_iterator(values), dtype=float)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{label} must be a 1D numeric array: {exc}") from exc
    if arr.ndim != 1:
        raise ValueError(f"{label} must be a 1D numeric array, got {values!r}")
    return arr


def _series_dict(values: Any) -> dict[Any, Any]:
    """A pandas Series of per-element values as a dict, whose repeated element
    labels would keep only the last value.
    """
    from matterviz.utils import check_unique_labels  # imports pandas

    check_unique_labels(values, "heatmap_values index")
    return values.to_dict()


class PeriodicTableWidget(schema.PeriodicTableWidget):
    """MatterViz widget for interactive periodic table visualizations.

    Supports element heatmaps (scalar or 2-4 split values per tile), custom color
    scales, labels, click interaction and per-element mini plots (``tile_plots``).

    Examples:
        Heatmap by element counts:
        >>> import matterviz as mv
        >>> widget = mv.periodic_table(
        ...     heatmap_values={"Fe": 42, "O": 100, "Li": 15},
        ...     color_scale="interpolateViridis",
        ... )

        Log-spaced colors clamped to a fixed lower bound, color bar hidden:
        >>> widget = mv.periodic_table(
        ...     heatmap_values={"Fe": 42, "O": 100, "Li": 15},
        ...     color_scale={"type": "log", "value_range": [10, None]},
        ...     color_bar=None,
        ... )

        Histogram per element on shared bins, bars colored by bin position:
        >>> widget = mv.periodic_table(
        ...     tile_plots={"Fe": {"values": [1, 2, 2, 3]}, "O": {"values": [2, 4]}},
        ...     tile_plot_config={"bins": 10, "color_scale": "interpolateRdBu"},
        ... )
    """

    heatmap_values = tl.Any(allow_none=True).tag(sync=True)
    # Highlighted element symbols. None (default): tile clicks pin their tooltip and
    # inset plot. A list (link_selection sets one): clicks toggle elements in it
    active_elements = optional_trait(tl.List, trait=tl.Unicode())

    _raw_json_traits = frozenset({"tile_plots"})  # NaN to None

    @validator("tile_plots")
    def _validate_tile_plots(self, proposal: dict[str, Any]) -> Any:
        """Tile plots as JSON on every assignment (numpy arrays, NaN to None). The
        table checks their shape and tile_plot_config, showing any error in place.
        """
        label = "PeriodicTable.tile_plots"
        return normalize_plot_json(proposal["value"], label, gaps=True)

    @validator("heatmap_values")
    def _validate_heatmap_values(self, proposal: dict[str, Any]) -> Any:
        """Normalize heat values to JSON on every assignment (NaN, ±inf and NA to
        None, a missing tile). A pandas Series keeps its element index (its
        ``tolist()`` would map values to elements by position).
        """
        import pandas as pd

        value = proposal["value"]
        if isinstance(value, pd.Series):
            value = _series_dict(value)
        value = normalize_plot_json(value, "PeriodicTable.heatmap_values", gaps=True)
        if isinstance(value, dict) and (unknown := sorted({*value} - {*ELEMENTS})):
            raise tl.TraitError(f"heatmap_values: {unknown} are not element symbols")
        return value

    def __init__(
        self,
        heatmap_values: dict[str, Any] | pd.Series | list[Any] | None = None,
        **kwargs: Any,
    ) -> None:
        """Initialize the PeriodicTableWidget.

        Args:
            heatmap_values: Element-keyed dict, pandas Series or list of values to
                color-map onto the periodic table. A value can be a list of 2-4
                numbers to split the tile into segments. NaN, ±inf and None values
                (e.g. a Series' missing data) draw as missing tiles or segments.
            **kwargs: Widget traits, e.g. ``color_scale``, ``color_bar``, ``labels``,
                ``missing``, ``tile_plots``, ``tile_plot_config``, ``tile_props``.
        """
        import pandas as pd

        kwargs.setdefault("css", "width: 100%; max-width: 900px; aspect-ratio: 18/10;")
        if isinstance(heatmap_values, pd.Series):  # traitlets compares the raw init
            heatmap_values = _series_dict(heatmap_values)  # value: Series == dict warns
        super().__init__(heatmap_values=heatmap_values, **kwargs)
