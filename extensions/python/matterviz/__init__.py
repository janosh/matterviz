"""matterviz: A Python package for visualizing materials data.

Plot functions return MatterViz anywidgets that render in notebooks and export
to HTML or static images (``widget.to_html()``, ``widget.to_img()``). Most MatterViz
components have a function of the same name in snake_case (``ScatterPlot`` ->
``scatter_plot``). The widget classes live in ``matterviz.widgets``.
"""

import builtins
import sys
from importlib.metadata import PackageNotFoundError, version

from matterviz import (
    classify,
    cluster,
    compositions,
    coordination,
    data,
    formula,
    hierarchy,
    interop,
    notebook,
    phonons,
    ptable,
    scatter,
    structures,
    typing,
    uncertainty,
    utils,
    widgets,
    xrd,
)
from matterviz.classify import confusion_matrix, precision_recall_curve, roc_curve
from matterviz.cluster import cluster_compositions
from matterviz.compositions import count_elements
from matterviz.coordination import coordination_bar_plot
from matterviz.formula import formula_html
from matterviz.hierarchy import chem_env_hierarchy, chem_sys_hierarchy
from matterviz.histogram import elements_hist, histogram
from matterviz.notebook import notebook_mode
from matterviz.phonons import phonon_dos
from matterviz.ptable import (
    ptable_heatmap,
    ptable_heatmap_splits,
    ptable_hists,
    ptable_scatter,
)
from matterviz.rainclouds import rainclouds
from matterviz.sankey import sankey
from matterviz.scatter import density_hexbin, density_scatter
from matterviz.uncertainty import error_decay_with_uncert, qq_gaussian
from matterviz.widgets import (
    configure_assets,
    export_widgets,
    from_json,
    link_selection,
    widget_grid,
)
from matterviz.xrd import xrd_plot


# components drawn from data as given: their widget classes, under component names
band_structure = widgets.BandStructureWidget
bands_and_dos = widgets.BandsAndDosWidget
bar_plot = widgets.BarPlotWidget
binned_scatter_plot = widgets.BinnedScatterPlotWidget
box_plot = widgets.BoxPlotWidget
brillouin_zone = widgets.BrillouinZoneWidget
chem_pot_diagram = widgets.ChemPotDiagramWidget
cohp = widgets.CohpWidget
coordination_cutoff_plot = widgets.CoordinationCutoffPlotWidget
composition = widgets.CompositionWidget
convex_hull = widgets.ConvexHullWidget
dos = widgets.DosWidget
fermi_surface = widgets.FermiSurfaceWidget
heatmap_matrix = widgets.HeatmapMatrixWidget
periodic_table = widgets.PeriodicTableWidget
phase_diagram = widgets.PhaseDiagramWidget
pourbaix_diagram = widgets.PourbaixDiagramWidget
rdf_plot = widgets.RdfPlotWidget
scatter_plot = widgets.ScatterPlotWidget
scatter_plot_3d = widgets.ScatterPlot3DWidget
spacegroup_bar_plot = widgets.SpacegroupBarPlotWidget
spacegroup_sunburst = widgets.SpacegroupSunburstWidget
structure = widgets.StructureWidget
structure_diff = widgets.StructureDiffWidget
sunburst = widgets.SunburstWidget
trajectory = widgets.TrajectoryWidget
treemap = widgets.TreemapWidget
eos_plot = widgets.EosPlotWidget
neb_plot = widgets.NebPlotWidget
phonon_mode_explorer = widgets.PhononModeExplorerWidget
ternary_phase_diagram = widgets.TernaryPhaseDiagramWidget
ternary_plot = widgets.TernaryPlotWidget
wulff_shape = widgets.WulffShapeWidget


try:
    __version__ = version("matterviz")
except PackageNotFoundError:
    __version__ = "n/a"  # package not correctly installed


if notebook.in_marimo_notebook() or hasattr(builtins, "__IPYTHON__"):
    from IPython import get_ipython

    # a marimo notebook, or an IPython kernel (not just IPython's builtins flag)
    if notebook.in_marimo_notebook() or get_ipython() is not None:
        notebook_mode(on=True)
    del get_ipython

# keep the top-level namespace to the public API
del builtins, sys, PackageNotFoundError, version
