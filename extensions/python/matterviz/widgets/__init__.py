"""MatterViz Jupyter/Marimo notebook extension for visualizing crystal structures,
MD trajectories, band structures, DOS, convex hulls, Fermi surfaces, periodic tables,
RDF plots, heatmap matrices, space group distributions, chemical potential diagrams,
Pourbaix diagrams, structure diffs, LOBSTER COHP, Wulff shapes and more.
"""

from __future__ import annotations

# components that need no Python of their own, straight from the generated module
from matterviz.widgets._schema_traits import (
    EosPlotWidget,
    NebPlotWidget,
    PhaseDiagramWidget,
    PhononModeExplorerWidget,
    TernaryPlotWidget,
)
from matterviz.widgets.band_structure import BandStructureWidget
from matterviz.widgets.bands_and_dos import BandsAndDosWidget
from matterviz.widgets.bar_plot import BarPlotWidget
from matterviz.widgets.base import FilmFrame, FrameCamera, export_widgets, from_json
from matterviz.widgets.binned_scatter_plot import BinnedScatterPlotWidget
from matterviz.widgets.box_plot import BoxPlotWidget
from matterviz.widgets.brillouin_zone import BrillouinZoneWidget
from matterviz.widgets.chem_pot_diagram import ChemPotDiagramWidget
from matterviz.widgets.cohp import CohpWidget
from matterviz.widgets.composition import CompositionWidget
from matterviz.widgets.convex_hull import ConvexHullWidget
from matterviz.widgets.coordination_bar_plot import CoordinationBarPlotWidget
from matterviz.widgets.coordination_cutoff_plot import CoordinationCutoffPlotWidget
from matterviz.widgets.dos import DosWidget
from matterviz.widgets.fermi_surface import FermiSurfaceWidget
from matterviz.widgets.grid import WidgetGrid, widget_grid
from matterviz.widgets.heatmap_matrix import HeatmapMatrixWidget
from matterviz.widgets.histogram import HistogramWidget
from matterviz.widgets.link import WidgetLink, link_selection
from matterviz.widgets.periodic_table import PeriodicTableWidget
from matterviz.widgets.pourbaix_diagram import PourbaixDiagramWidget
from matterviz.widgets.rdf_plot import RdfPlotWidget
from matterviz.widgets.sankey import SankeyWidget
from matterviz.widgets.scatter_plot import ScatterPlotWidget
from matterviz.widgets.scatter_plot_3d import ScatterPlot3DWidget
from matterviz.widgets.spacegroup_bar import SpacegroupBarPlotWidget
from matterviz.widgets.spacegroup_sunburst import SpacegroupSunburstWidget
from matterviz.widgets.structure import StructureWidget
from matterviz.widgets.structure_diff import StructureDiffWidget
from matterviz.widgets.structure_explorer import StructureExplorerWidget
from matterviz.widgets.sunburst import SunburstWidget
from matterviz.widgets.ternary_phase_diagram import TernaryPhaseDiagramWidget
from matterviz.widgets.trajectory import TrajectoryWidget
from matterviz.widgets.treemap import TreemapWidget
from matterviz.widgets.wulff_shape import WulffShapeWidget
from matterviz.widgets.xrd import XrdWidget
