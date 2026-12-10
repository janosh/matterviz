"""Wulff shape (equilibrium crystal shape) widget for Jupyter notebooks."""

from __future__ import annotations

import functools
from typing import Any

import traitlets as tl

from matterviz.widgets._normalize import normalize_plot_json, structure_to_dict
from matterviz.widgets._schema_traits import WulffShapeTraits
from matterviz.widgets._traits import normalized_trait
from matterviz.widgets.base import MatterVizWidget


def _wulff_facets(value: Any) -> Any:
    """Facets as JSON: a pymatgen ``WulffShape`` as its ``lattice``, ``miller_list``
    and ``e_surf_list``, other values (facet lists, Materials Project surface
    documents) as given with numpy converted to lists.
    """
    if hasattr(value, "miller_list") and hasattr(value, "e_surf_list"):
        value = {
            "lattice": value.lattice.matrix,
            "miller_list": value.miller_list,
            "e_surf_list": value.e_surf_list,
        }
    return normalize_plot_json(value, "WulffShape.facets")


class WulffShapeWidget(WulffShapeTraits, MatterVizWidget):
    """MatterViz widget for Wulff shapes: the equilibrium crystal shape of surface
    energies, with each facet family's area fraction.

    ``facets`` takes MatterViz facets (``{"miller": [1, 0, 0], "energy": 1.2}``,
    J/m², optional ``slope`` in J/m²/eV: energy + slope * ``delta_mu``), a
    Materials Project surface-properties document (``{"surfaces": [...]}``, alone,
    as an API response or keyed by material id) or a pymatgen ``WulffShape`` (or
    its fields ``lattice``, ``miller_list``, ``e_surf_list``). Families expand with
    the ``lattice`` holohedry, or with the point group of ``structure`` (a pymatgen
    Structure, ASE Atoms, structure dict, ...) to keep polar facets apart. An MP
    document has no lattice, so pass one of the two.

    Once rendered, the read-only ``wulff_data`` holds the computed shape: per input
    family (``families``, in input order) its ``energy``, ``multiplicity``,
    ``n_facets`` and ``area_fraction``, the ``absent_families``' Miller indices,
    ``weighted_surface_energy`` (J/m²), ``shape_factor``, ``anisotropy`` and
    ``surface_area`` (the shape scaled to a unit sphere's volume, 4π/3).
    Display settings changed in the widget (opacity, axes, ...) sync back.

    Examples:
        Cube vs. octahedron facets of an fcc metal:
        >>> import numpy as np
        >>> import matterviz as mv
        >>> facets = [
        ...     {"miller": [1, 0, 0], "energy": 2.0},
        ...     {"miller": [1, 1, 1], "energy": 1.8},
        ... ]
        >>> widget = mv.wulff_shape(facets, lattice=np.eye(3) * 3.84)

        From a Materials Project surface document and the bulk structure:
        ``mv.wulff_shape(surface_doc, structure=structure)``.
    """

    facets = normalized_trait(_wulff_facets, tl.Union([tl.Dict(), tl.List()]))
    structure = normalized_trait(functools.partial(structure_to_dict, periodic=True))
    # output, written by the frontend (None until a shape is computed)
    wulff_data = tl.Dict(allow_none=True, read_only=True).tag(sync=True)

    _positional_traits = ("facets",)
