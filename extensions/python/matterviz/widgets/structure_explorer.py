"""Plot and structure viewer linked by clicks, for exploring sets of structures."""

from __future__ import annotations

from typing import Any

import pandas as pd
import traitlets as tl

from matterviz.interop import is_structure_like, structure_dict
from matterviz.widgets import _schema_traits as schema
from matterviz.widgets._binary import is_binary_envelope, structures_to_envelope
from matterviz.widgets._normalize import normalize_plot_json
from matterviz.widgets._traits import df_series, normalized_trait
from matterviz.widgets.base import SeriesPlotMixin


def _structures(structures: Any) -> dict[str, Any] | list[dict[str, Any]]:
    """Binary envelope of the structures, or their JSON dicts where it can't hold them.

    Raises:
        TypeError: For a single structure or a container that isn't a sequence.
    """
    if is_binary_envelope(structures, "structures"):
        return structures
    if is_structure_like(structures) or isinstance(structures, dict | str):
        got = type(structures).__name__
        raise TypeError(f"structures must be a sequence of structures, got {got}")
    dicts = [structure_dict(structure) for structure in structures]
    return structures_to_envelope(dicts) or normalize_plot_json(dicts, "structures")


class StructureExplorerWidget(SeriesPlotMixin, schema.StructureExplorerWidget):
    """Scatter plot beside a structure viewer: clicking a point shows its structure.

    The widget holds the structures itself, so clicks also work without a kernel: in
    saved notebooks and exported HTML. (``link_selection`` connects any widgets you
    already have, but needs a running kernel.)

    Examples:
        >>> import numpy as np
        >>> import matterviz as mv
        >>> from matterviz.interop import make_structure
        >>> structures = [
        ...     make_structure(np.eye(3) * a_len, ["Cs", "Cl"], [[0] * 3, [0.5] * 3])
        ...     for a_len in (4.0, 4.1, 4.2)
        ... ]
        >>> series = [{"x": [4.0, 4.1, 4.2], "y": [-6.5, -6.6, -6.4]}]
        >>> widget = mv.structure_explorer(structures, series, show_elements=True)
    """

    structures = normalized_trait(_structures, tl.Union([tl.Dict(), tl.List()]))

    def __init__(
        self,
        structures: Any = None,
        series: Any = None,
        *,
        x: str | None = None,
        y: str | None = None,
        color: str | None = None,
        **kwargs: Any,
    ) -> None:
        """Initialize a structure explorer.

        Args:
            structures: Sequence of structures (ASE, pymatgen, phonopy or structure
                dicts).
            series: Scatter series as ``scatter_plot`` takes them, with one point per
                structure, or a DataFrame with one row per structure whose columns
                ``x``, ``y`` and ``color`` name. A series' ``point_ids`` hold its
                points' positions in ``structures``; without them the points of all
                series run through ``structures`` in order. Points with other ids
                (e.g. a reference curve) select nothing.
            x: DataFrame column of the x values.
            y: DataFrame column of the y values.
            color: DataFrame column to split into one series per value.
            **kwargs: Widget traits: ``selected_idx`` (the structure shown, follows
                clicks), ``show_elements`` (a periodic table counting the structures
                per element, whose tiles filter the plot), ``active_elements`` (that
                filter), and options of the plot (``x_axis``, ``legend``, ...) and
                the viewer (``show_bonds``, ``vector_configs``, ...).
        """
        row_col = None
        if isinstance(series, pd.DataFrame):  # color splits the rows into series
            row_col = "__structure_idx__"
            series = series.assign(**{row_col: range(len(series))})
        series = df_series(series, color, kwargs, x=x, y=y, point_ids=row_col)
        super().__init__(structures=structures, series=series, **kwargs)
