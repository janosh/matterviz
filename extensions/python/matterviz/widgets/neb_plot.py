"""Nudged elastic band energy profiles for Jupyter notebooks."""

from __future__ import annotations

from matterviz.widgets._schema_traits import NebPlotTraits
from matterviz.widgets.base import MatterVizWidget


class NebPlotWidget(NebPlotTraits, MatterVizWidget):
    """Plot NEB reaction paths: image energies with the interpolated barrier.

    ``paths`` is a list of images (dicts with ``energy``, ``structure`` and optional
    ``forces``), a path dict ``{"images": [...], "label": ...}`` or a dict of
    labeled paths. The x axis is the arc length through the image structures in Å
    or, with ``coord_mode="image_index"``, the image number. Hovering or clicking an
    image syncs ``active_path_key`` and ``active_image_idx``, e.g. to link a
    structure widget showing that image.

    Examples:
        >>> import numpy as np
        >>> import matterviz as mv
        >>> from matterviz.interop import make_structure
        >>> images = [
        ...     {
        ...         "energy": energy,
        ...         "structure": make_structure(np.eye(3) * 3, ["H"], [[x, 0, 0]]),
        ...     }
        ...     for x, energy in zip((0, 0.25, 0.5), (0, 0.55, -0.1))
        ... ]
        >>> widget = mv.neb_plot(paths=images)
    """
