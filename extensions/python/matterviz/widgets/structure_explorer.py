"""Plot and structure viewer linked by clicks, for exploring sets of structures."""

from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd
import traitlets as tl

from matterviz.interop import is_structure_like, structure_dict
from matterviz.utils import check_unique_labels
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
                ``x``, ``y`` and ``color`` name. Rows pair by index label with a
                pandas Series of structures (which may hold more), else by position. A
                series' ``point_ids`` hold its points' positions in ``structures``;
                without them the points of all series run through ``structures`` in
                order. Points with other ids (e.g. a reference curve) select nothing.
            x: DataFrame column of the x values.
            y: DataFrame column of the y values.
            color: DataFrame column to split into one series per value.
            **kwargs: Widget traits: ``selected_idx`` (the structure shown, follows
                clicks), ``titles`` (an HTML title per structure, shown in the
                viewer's corner), ``show_elements`` (a periodic table counting the
                structures per element, whose tiles filter the plot),
                ``active_elements`` (that filter), and options of the plot
                (``x_axis``, ``legend``, ...) and the viewer (``show_bonds``,
                ``vector_configs``, ``atom_color_config``
                like ``{"mode": "property", "property_key": "force", "label":
                "Force (eV/Å)"}`` to color the atoms of every structure by a site
                property, with ``label`` as the legend's title, ...).

        Raises:
            ValueError: If DataFrame rows have no structure to pair with, or an
                unlabeled sequence holds more or fewer structures than rows.
        """
        row_col = None
        if isinstance(series, pd.DataFrame):  # color splits the rows into series
            row_col = "__structure_idx__"
            rows = np.arange(len(series))
            if isinstance(structures, pd.Series) and not structures.index.equals(
                series.index
            ):  # pair by index label, e.g. after sorting or filtering the rows
                check_unique_labels(structures, "index of structures")
                rows = structures.index.get_indexer(series.index)
                if missing := series.index[rows < 0].tolist():
                    raise ValueError(f"structures have no index labels {missing}")
            series = series.assign(**{row_col: rows})
        series = df_series(series, color, kwargs, x=x, y=y, point_ids=row_col)
        super().__init__(structures=structures, series=series, **kwargs)
        if row_col and structures is not None and not isinstance(structures, pd.Series):
            synced = self.structures
            n_structures = (
                synced["arrays"]["n_sites"]["shape"][0]
                if isinstance(synced, dict)
                else len(synced)
            )
            if n_structures != len(rows):
                raise ValueError(
                    f"got {n_structures} structures for {len(rows)} DataFrame rows. "
                    "Pass structures as a pandas Series to pair them by index label"
                )
