"""Interactive periodic table widget for Jupyter notebooks."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

import numpy as np
import traitlets as tl

from matterviz.widgets._normalize import materialize_iterator, normalize_plot_json
from matterviz.widgets._schema_traits import PeriodicTableTraits
from matterviz.widgets._traits import (
    color_bar_trait,
    color_scale_trait,
    optional_trait,
    validator,
)
from matterviz.widgets.base import MatterVizWidget


if TYPE_CHECKING:
    import pandas as pd


# ElementTile props the table sets per tile, so tile_props can't override them.
# Mirrors (pinned by tests/vitest/periodic-table/tile-plots.test.ts) the tile_props
# Omit<...> list in matterviz
# src/lib/periodic-table/PeriodicTable.svelte. (role, tabindex and style are allowed
# there: the table only overrides role/tabindex on interactive tiles and appends
# tile_props.style to its grid placement.)
_TABLE_TILE_PROPS = frozenset((
    "active", "backdrop", "badge", "element", "href", "label", "segments",
    "split_layout",
))  # fmt: skip
# JSON-settable props tile_props may hold: ElementTile's own (matterviz
# src/lib/element/ElementTile.svelte $props minus _TABLE_TILE_PROPS and callbacks)
# plus HTML attributes it spreads onto the tile element. aria-* and data-* keys pass
# too. Anything else is likely a typo the frontend would silently ignore.
_TILE_PROPS = frozenset((
    "show_symbol", "show_number", "show_name", "symbol_style", "text_color",
    "float_fmt", "style", "class", "role", "tabindex", "title",
))  # fmt: skip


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


def nullable_floats(values: Any, label: str) -> list[float | None]:
    """1D numeric array as a JSON list with NaN/±inf as None (matterviz skips nulls).

    Raises:
        ValueError: If values isn't a 1D numeric array.
    """
    arr = float_array(values, label)
    out = arr.astype(object)
    out[~np.isfinite(arr)] = None
    return out.tolist()


def _missing_to_none(value: Any) -> Any:
    """Value with NaN, ±inf and pandas NA as None at any depth (also in numpy arrays
    and generators), which matterviz draws as missing tiles, segments or points.
    """
    import pandas as pd

    value = materialize_iterator(value)
    if isinstance(value, Mapping):
        return {key: _missing_to_none(val) for key, val in value.items()}
    if isinstance(value, np.ndarray):
        value = value.tolist()
    if isinstance(value, list | tuple):
        return [_missing_to_none(val) for val in value]
    if value is pd.NA or (
        isinstance(value, float | np.floating) and not np.isfinite(value)
    ):
        return None
    return value


class PeriodicTableWidget(PeriodicTableTraits, MatterVizWidget):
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

    _unread_base_traits = frozenset({"show_controls"})

    heatmap_values = tl.Any(allow_none=True).tag(sync=True)
    color_scale = color_scale_trait()
    color_bar = color_bar_trait()
    # Highlighted element symbols. None (default): tile clicks pin their tooltip and
    # inset plot. A list (link_selection sets one): clicks toggle elements in it
    active_elements = optional_trait(tl.List, trait=tl.Unicode())

    @validator("tile_props")
    def _validate_tile_props(self, proposal: dict[str, Any]) -> Any:
        """Reject props the table sets on each tile itself and unknown props."""
        props = proposal["value"]
        keys = set(props or {})
        if clash := sorted(keys & _TABLE_TILE_PROPS):
            raise tl.TraitError(f"tile_props can't set {clash}, the table sets them")
        if unknown := sorted(
            key
            for key in keys - _TILE_PROPS
            if not str(key).startswith(("aria-", "data-"))
        ):
            raise tl.TraitError(
                f"tile_props: unknown keys {unknown}, use {sorted(_TILE_PROPS)} "
                "or aria-*/data-* attributes"
            )
        return props

    _raw_json_traits = frozenset({"tile_plots"})  # NaN to None by _missing_to_none

    @validator("tile_plots")
    def _validate_tile_plots(self, proposal: dict[str, Any]) -> Any:
        """Tile plots as JSON on every assignment (numpy arrays, NaN to None). The
        table checks their shape and tile_plot_config, showing any error in place.
        """
        return normalize_plot_json(
            _missing_to_none(proposal["value"]), "PeriodicTable.tile_plots"
        )

    @validator("heatmap_values")
    def _validate_heatmap_values(self, proposal: dict[str, Any]) -> Any:
        """Normalize heat values to JSON on every assignment (NaN, ±inf and NA to
        None, a missing tile). A pandas Series keeps its element index (its
        ``tolist()`` would map values to elements by position).
        """
        import pandas as pd

        value = proposal["value"]
        if isinstance(value, pd.Series):
            value = value.to_dict()
        return normalize_plot_json(
            _missing_to_none(value), "PeriodicTable.heatmap_values"
        )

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

        kwargs.setdefault(
            "style", "width: 100%; max-width: 900px; aspect-ratio: 18/10;"
        )
        if isinstance(heatmap_values, pd.Series):  # traitlets compares the raw init
            heatmap_values = heatmap_values.to_dict()  # value: Series == dict warns
        super().__init__(heatmap_values=heatmap_values, **kwargs)
