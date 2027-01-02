"""A widget class per MatterViz component with the synced traits of its model
keys, generated from the bundle's widget-model-schema.json by
`uv run --no-project matterviz/widgets/_generate.py`. Don't edit (excluded
from ruff): components that need their own defaults, validation or docs
have a hand-written subclass in their own module.
"""

from functools import partial

import traitlets as tl

from matterviz.widgets._normalize import (
    crystal_structures,
    labeled_structures,
    normalize_convex_hull_entries,
    structure_to_dict,
)
from matterviz.widgets._traits import (
    JsonBool,
    JsonFloat,
    JsonInt,
    normalized_trait,
    optional_trait,
)
from matterviz.widgets.base import MatterVizWidget

_COLOR_SCALE = ['interpolateBlues', 'interpolateBrBG', 'interpolateBuGn', 'interpolateBuPu', 'interpolateCividis', 'interpolateCool', 'interpolateCubehelixDefault', 'interpolateGnBu', 'interpolateGreens', 'interpolateGreys', 'interpolateInferno', 'interpolateMagma', 'interpolateOrRd', 'interpolateOranges', 'interpolatePRGn', 'interpolatePiYG', 'interpolatePlasma', 'interpolatePuBu', 'interpolatePuBuGn', 'interpolatePuOr', 'interpolatePuRd', 'interpolatePurples', 'interpolateRainbow', 'interpolateRdBu', 'interpolateRdGy', 'interpolateRdPu', 'interpolateRdYlBu', 'interpolateRdYlGn', 'interpolateReds', 'interpolateSinebow', 'interpolateSpectral', 'interpolateTurbo', 'interpolateViridis', 'interpolateWarm', 'interpolateYlGn', 'interpolateYlGnBu', 'interpolateYlOrBr', 'interpolateYlOrRd']


class _DualAxisPlot(tl.HasTraits):
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    css = optional_trait(tl.Unicode)
    display = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.display'})
    legend = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.legend'})
    padding = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.padding'})
    range_padding = optional_trait(tl.Float)
    ref_lines = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'scatter_plot.ref_lines[]'}})
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_legend = optional_trait(tl.Bool)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'scatter_plot.title'})
    x2_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    x2_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    x_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    x_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    y2_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    y2_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    y_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    y_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})


class _CartesianPlot(tl.HasTraits):
    css = optional_trait(tl.Unicode)
    display = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.display'})
    legend = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.legend'})
    padding = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.padding'})
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'scatter_plot.title'})
    x_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    y_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})


class _PlotWithLegend(tl.HasTraits):
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    css = optional_trait(tl.Unicode)
    legend = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.legend'})
    padding = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.padding'})
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_legend = optional_trait(tl.Bool)


class _ControlPane(tl.HasTraits):
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    css = optional_trait(tl.Unicode)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})


class _Controls(tl.HasTraits):
    css = optional_trait(tl.Unicode)


class StructureWidget(_Controls, MatterVizWidget):
    """Synced traits of the structure widget."""

    widget_type = tl.Unicode("structure", read_only=True).tag(sync=True)
    _positional_traits = ('structure',)
    active_pane = optional_trait(tl.CaselessStrEnum, values=['controls', 'export', 'flight', 'info'])
    active_volume_id = optional_trait(tl.Unicode)
    ambient_light = optional_trait(tl.Float)
    atom_color_config = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'structure.atom_color_config'})
    atom_radius = optional_trait(tl.Float)
    auto_rotate = optional_trait(tl.Float)
    background_color = optional_trait(tl.Unicode)
    background_opacity = optional_trait(tl.Float)
    bond_color = optional_trait(tl.Unicode)
    bond_color_mode = optional_trait(tl.CaselessStrEnum, values=['custom', 'gradient', 'length', 'order', 'split'])
    bond_color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    bond_thickness = optional_trait(tl.Float)
    bonding_strategy = optional_trait(tl.CaselessStrEnum, values=['electroneg_ratio', 'explicit_only', 'pair_cutoffs'])
    camera_direction = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    camera_position = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    camera_projection = optional_trait(tl.CaselessStrEnum, values=['orthographic', 'perspective'])
    camera_target = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    camera_up = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    cell_edge_color = optional_trait(tl.Unicode)
    cell_edge_opacity = optional_trait(tl.Float)
    cell_edge_width = optional_trait(tl.Float)
    cell_surface_color = optional_trait(tl.Unicode)
    cell_surface_opacity = optional_trait(tl.Float)
    cell_type = optional_trait(tl.CaselessStrEnum, values=['conventional', 'original', 'primitive'])
    color_scheme = optional_trait(tl.CaselessStrEnum, values=['Alloy', 'Dark Mode', 'Jmol', 'Muted', 'Pastel', 'Vesta'])
    cutaway = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'structure.cutaway'})
    data_url = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.data_url'})
    depth_cue = optional_trait(tl.Float)
    directional_light = optional_trait(tl.Float)
    display_mode = optional_trait(tl.CaselessStrEnum, values=['slice', 'split', 'structure'])
    fov = optional_trait(tl.Float)
    gizmo = optional_trait(tl.Union, trait_types=[JsonBool(), tl.Dict()], options={'kinds': ['boolean', 'object'], 'type': 'structure.gizmo'})
    hidden_elements = optional_trait(tl.List)
    highlighted_sites = optional_trait(tl.List)
    hovered_site_idx = optional_trait(tl.Int, min=0)
    initial_zoom = optional_trait(tl.Float)
    isosurface_settings = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'structure.isosurface_settings'})
    png_dpi = optional_trait(tl.Float)
    rotation = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    same_size_atoms = optional_trait(tl.Bool)
    selected_sites = optional_trait(tl.List)
    show_atoms = optional_trait(tl.Bool)
    show_bonds = optional_trait(tl.CaselessStrEnum, values=['always', 'crystals', 'molecules', 'never'])
    show_cell_vectors = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'structure.show_controls'})
    show_image_atoms = optional_trait(tl.Bool)
    show_legend = optional_trait(tl.Bool)
    show_polyhedra = optional_trait(tl.CaselessStrEnum, values=['always', 'crystals', 'molecules', 'never'])
    show_site_indices = optional_trait(tl.Bool)
    show_site_labels = optional_trait(tl.Bool)
    site_sidebar = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['auto'])])
    slice_settings = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'structure.slice_settings'})
    structure = normalized_trait(structure_to_dict)
    structure_string = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    supercell_scaling = optional_trait(tl.Unicode)
    vector_color = optional_trait(tl.Unicode)
    vector_configs = optional_trait(tl.Dict, options={'kinds': ['object'], 'items': {'kinds': ['object'], 'type': 'structure.vector_configs[]'}})
    vector_normalize = optional_trait(tl.Bool)
    vector_origin_gap = optional_trait(tl.Float)
    vector_scale = optional_trait(tl.Float)
    vector_scale_mode = optional_trait(tl.CaselessStrEnum, values=['auto', 'frame'])
    vector_uniform_thickness = optional_trait(tl.Bool)
    volumetric_data = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])


class TrajectoryWidget(_Controls, MatterVizWidget):
    """Synced traits of the trajectory widget."""

    widget_type = tl.Unicode("trajectory", read_only=True).tag(sync=True)
    _positional_traits = ('trajectory',)
    active_pane = optional_trait(tl.CaselessStrEnum, values=['controls', 'export', 'flight', 'hotspots', 'info', 'msd', 'rdf', 'spectroscopy', 'structure-id', 'vacf'])
    ambient_light = optional_trait(tl.Float)
    atom_color_config = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'structure.atom_color_config'})
    atom_radius = optional_trait(tl.Float)
    atom_type_mapping = optional_trait(tl.Dict, options={'kinds': ['object'], 'items': {'kinds': ['string'], 'values': ['Ac', 'Ag', 'Al', 'Am', 'Ar', 'As', 'At', 'Au', 'B', 'Ba', 'Be', 'Bh', 'Bi', 'Bk', 'Br', 'C', 'Ca', 'Cd', 'Ce', 'Cf', 'Cl', 'Cm', 'Cn', 'Co', 'Cr', 'Cs', 'Cu', 'Db', 'Ds', 'Dy', 'Er', 'Es', 'Eu', 'F', 'Fe', 'Fl', 'Fm', 'Fr', 'Ga', 'Gd', 'Ge', 'H', 'He', 'Hf', 'Hg', 'Ho', 'Hs', 'I', 'In', 'Ir', 'K', 'Kr', 'La', 'Li', 'Lr', 'Lu', 'Lv', 'Mc', 'Md', 'Mg', 'Mn', 'Mo', 'Mt', 'N', 'Na', 'Nb', 'Nd', 'Ne', 'Nh', 'Ni', 'No', 'Np', 'O', 'Og', 'Os', 'P', 'Pa', 'Pb', 'Pd', 'Pm', 'Po', 'Pr', 'Pt', 'Pu', 'Ra', 'Rb', 'Re', 'Rf', 'Rg', 'Rh', 'Rn', 'Ru', 'S', 'Sb', 'Sc', 'Se', 'Sg', 'Si', 'Sm', 'Sn', 'Sr', 'Ta', 'Tb', 'Tc', 'Te', 'Th', 'Ti', 'Tl', 'Tm', 'Ts', 'U', 'V', 'W', 'Xe', 'Y', 'Yb', 'Zn', 'Zr']}})
    auto_play = optional_trait(tl.Bool)
    auto_rotate = optional_trait(tl.Float)
    background_color = optional_trait(tl.Unicode)
    background_opacity = optional_trait(tl.Float)
    bond_color = optional_trait(tl.Unicode)
    bond_color_mode = optional_trait(tl.CaselessStrEnum, values=['custom', 'gradient', 'length', 'order', 'split'])
    bond_color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    bond_thickness = optional_trait(tl.Float)
    bonding_strategy = optional_trait(tl.CaselessStrEnum, values=['electroneg_ratio', 'explicit_only', 'pair_cutoffs'])
    camera_direction = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    camera_position = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    camera_projection = optional_trait(tl.CaselessStrEnum, values=['orthographic', 'perspective'])
    camera_target = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    camera_up = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    cell_edge_color = optional_trait(tl.Unicode)
    cell_edge_opacity = optional_trait(tl.Float)
    cell_edge_width = optional_trait(tl.Float)
    cell_surface_color = optional_trait(tl.Unicode)
    cell_surface_opacity = optional_trait(tl.Float)
    color_scheme = optional_trait(tl.CaselessStrEnum, values=['Alloy', 'Dark Mode', 'Jmol', 'Muted', 'Pastel', 'Vesta'])
    current_step_idx = optional_trait(tl.Int, min=0)
    cutaway = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'structure.cutaway'})
    data_inspector_open = optional_trait(tl.Bool)
    data_url = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.data_url'})
    depth_cue = optional_trait(tl.Float)
    directional_light = optional_trait(tl.Float)
    display_mode = optional_trait(tl.CaselessStrEnum, values=['auto', 'plot', 'structure', 'structure+plot'])
    distribution_property = optional_trait(tl.Unicode)
    fov = optional_trait(tl.Float)
    fps = optional_trait(tl.Float)
    gizmo = optional_trait(tl.Union, trait_types=[JsonBool(), tl.Dict()], options={'kinds': ['boolean', 'object'], 'type': 'structure.gizmo'})
    initial_zoom = optional_trait(tl.Float)
    pane_layout = optional_trait(tl.CaselessStrEnum, values=['auto', 'horizontal', 'vertical'])
    plot_type = optional_trait(tl.CaselessStrEnum, values=['distribution', 'time-series'])
    property_labels = optional_trait(tl.Dict, options={'kinds': ['object'], 'items': {'kinds': ['string']}})
    rotation = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    same_size_atoms = optional_trait(tl.Bool)
    show_atoms = optional_trait(tl.Bool)
    show_bonds = optional_trait(tl.CaselessStrEnum, values=['always', 'crystals', 'molecules', 'never'])
    show_cell_vectors = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'trajectory.show_controls'})
    show_image_atoms = optional_trait(tl.Bool)
    show_legend = optional_trait(tl.Bool)
    show_polyhedra = optional_trait(tl.CaselessStrEnum, values=['always', 'crystals', 'molecules', 'never'])
    show_site_indices = optional_trait(tl.Bool)
    show_site_labels = optional_trait(tl.Bool)
    step_labels = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.List()])
    trajectory = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    vector_color = optional_trait(tl.Unicode)
    vector_configs = optional_trait(tl.Dict, options={'kinds': ['object'], 'items': {'kinds': ['object'], 'type': 'structure.vector_configs[]'}})
    vector_normalize = optional_trait(tl.Bool)
    vector_origin_gap = optional_trait(tl.Float)
    vector_scale = optional_trait(tl.Float)
    vector_scale_mode = optional_trait(tl.CaselessStrEnum, values=['auto', 'frame'])
    vector_uniform_thickness = optional_trait(tl.Bool)


class ScatterPlotWidget(_DualAxisPlot, MatterVizWidget):
    """Synced traits of the scatter_plot widget."""

    widget_type = tl.Unicode("scatter_plot", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    active_point = optional_trait(tl.Dict)
    annotation = optional_trait(tl.Unicode)
    color_bar = optional_trait(tl.Dict, default_value={}, options={'kinds': ['object'], 'type': 'scatter_plot.color_bar'})
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    density_contours = optional_trait(tl.Union, trait_types=[JsonBool(), tl.Dict()], options={'kinds': ['boolean', 'object'], 'type': 'scatter_plot.density_contours'})
    error_bands = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'scatter_plot.error_bands[]'}})
    fill_regions = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'scatter_plot.fill_regions[]'}})
    heatmap = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.heatmap'})
    highlighted_ids = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()], options={'kinds': ['array'], 'items': {'kinds': ['string', 'number']}})
    hover_config = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.hover_config'})
    hovered_point = optional_trait(tl.Dict, read_only=True)
    label_placement_config = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.label_placement_config'})
    line_tween = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.line_tween'})
    marginals = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['cdf', 'histogram', 'kde', 'rug']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.marginals'})
    marker_renderer = optional_trait(tl.CaselessStrEnum, values=['auto', 'canvas', 'svg'])
    parity = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.parity'})
    point_density = optional_trait(tl.Union, trait_types=[JsonBool(), tl.Dict()], options={'kinds': ['boolean', 'object'], 'type': 'scatter_plot.point_density'})
    point_tween = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.color_bar.tween'})
    selected_point = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.selected_point'})
    series = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'scatter_plot.series[]'}})
    size_legend = optional_trait(tl.Dict, default_value={}, options={'kinds': ['object'], 'type': 'scatter_plot.size_legend'})
    size_scale = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.size_scale'})
    styles = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.styles'})


class ScatterPlot3dWidget(_ControlPane, MatterVizWidget):
    """Synced traits of the scatter_plot_3d widget."""

    widget_type = tl.Unicode("scatter_plot_3d", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    camera_projection = optional_trait(tl.CaselessStrEnum, values=['orthographic', 'perspective'])
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    controls_open = optional_trait(tl.Bool)
    display = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot_3d.display'})
    legend = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.legend'})
    point_tween = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot_3d.point_tween'})
    ref_lines = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'scatter_plot_3d.ref_lines[]'}})
    ref_planes = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'scatter_plot_3d.ref_planes[]'}})
    series = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'scatter_plot_3d.series[]'}})
    show_legend = optional_trait(tl.Bool)
    size_scale = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.size_scale'})
    styles = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot_3d.styles'})
    surfaces = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'scatter_plot_3d.surfaces[]'}})
    x_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot_3d.x_axis'})
    y_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot_3d.x_axis'})
    z_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot_3d.x_axis'})


class BinnedScatterPlotWidget(_Controls, MatterVizWidget):
    """Synced traits of the binned_scatter_plot widget."""

    widget_type = tl.Unicode("binned_scatter_plot", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    annotation = optional_trait(tl.Unicode)
    color_bar = optional_trait(tl.Dict, default_value={}, options={'kinds': ['object'], 'type': 'scatter_plot.color_bar'})
    density = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'binned_scatter_plot.density'})
    marginals = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['cdf', 'histogram', 'kde', 'rug']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.marginals'})
    overlays = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'binned_scatter_plot.overlays'})
    padding = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.padding'})
    parity = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.parity'})
    point_labels = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'binned_scatter_plot.point_labels'})
    range_padding = optional_trait(tl.Float)
    render_mode = optional_trait(tl.CaselessStrEnum, values=['density', 'points'])
    selected_point_id = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.Unicode()])
    series = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'binned_scatter_plot.series[]'}})
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'binned_scatter_plot.show_controls'})
    size_scale = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'binned_scatter_plot.size_scale'})
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'scatter_plot.title'})
    x_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    x_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    y_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    y_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})


class BarPlotWidget(_DualAxisPlot, MatterVizWidget):
    """Synced traits of the bar_plot widget."""

    widget_type = tl.Unicode("bar_plot", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    bar = optional_trait(tl.Dict)
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    line = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.series[].line_style'})
    mode = optional_trait(tl.CaselessStrEnum, values=['grouped', 'overlay', 'stacked'])
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    series = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'bar_plot.series[]'}})
    size_scale = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.size_scale'})


class HistogramWidget(_DualAxisPlot, MatterVizWidget):
    """Synced traits of the histogram widget."""

    widget_type = tl.Unicode("histogram", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    bar = optional_trait(tl.Dict)
    bins = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.List()])
    marginals = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['cdf', 'histogram', 'kde', 'rug']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.marginals'})
    mode = optional_trait(tl.CaselessStrEnum, values=['overlay', 'single'])
    normalize = optional_trait(tl.CaselessStrEnum, values=['count', 'density', 'probability'])
    selected_series_idx = optional_trait(tl.Int, min=0)
    series = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'histogram.series[]'}})


class CompositionWidget(MatterVizWidget):
    """Synced traits of the composition widget."""

    widget_type = tl.Unicode("composition", read_only=True).tag(sync=True)
    _positional_traits = ('composition',)
    color_scheme = optional_trait(tl.CaselessStrEnum, values=['Alloy', 'Dark Mode', 'Jmol', 'Muted', 'Pastel', 'Vesta'])
    composition = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()], options={'kinds': ['string', 'object'], 'items': {'kinds': ['number']}})
    css = optional_trait(tl.Unicode)
    mode = optional_trait(tl.CaselessStrEnum, values=['bar', 'bubble', 'pie'])
    patterns = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'composition.patterns'})
    show_percentages = optional_trait(tl.Bool)


class ConvexHullWidget(_Controls, MatterVizWidget):
    """Phase stability of a binary, ternary or quaternary system as a convex hull.
    entries is a pymatgen PhaseDiagram or a list of pymatgen entries or dicts with a
    composition and total energy (eV). The dicts may give energy_per_atom instead. The
    hull, energies above it and stability are computed in the browser.
    """

    widget_type = tl.Unicode("convex_hull", read_only=True).tag(sync=True)
    _positional_traits = ('entries',)
    color_mode = optional_trait(tl.CaselessStrEnum, values=['energy', 'stability'])
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    entries = normalized_trait(normalize_convex_hull_entries, tl.List())
    hull_face_opacity = optional_trait(tl.Float)
    max_hull_dist_show_labels = optional_trait(tl.Float)
    max_hull_dist_show_phases = optional_trait(tl.Float)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'convex_hull.show_controls'})
    show_hull_faces = optional_trait(tl.Bool)
    show_stable = optional_trait(tl.Bool)
    show_stable_labels = optional_trait(tl.Bool)
    show_unstable = optional_trait(tl.Bool)
    show_unstable_labels = optional_trait(tl.Bool)
    temperature = optional_trait(tl.Float)
    x_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    y_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})


class BandStructureWidget(_CartesianPlot, MatterVizWidget):
    """Synced traits of the band_structure widget."""

    widget_type = tl.Unicode("band_structure", read_only=True).tag(sync=True)
    _positional_traits = ('band_structs',)
    band_structs = optional_trait(tl.Dict)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    fermi_level = optional_trait(tl.Float)
    reference_frequency = optional_trait(tl.Float)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_legend = optional_trait(tl.Bool)
    units = optional_trait(tl.CaselessStrEnum, values=['Ha', 'THz', 'cm^-1', 'eV', 'meV'])


class DosWidget(_CartesianPlot, MatterVizWidget):
    """Synced traits of the dos widget."""

    widget_type = tl.Unicode("dos", read_only=True).tag(sync=True)
    _positional_traits = ('doses',)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    doses = optional_trait(tl.Dict)
    fermi_level = optional_trait(tl.Float)
    normalize = optional_trait(tl.CaselessStrEnum, values=['integral', 'max', 'sum'])
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    project = optional_trait(tl.CaselessStrEnum, values=['element', 'site'])
    reference_frequency = optional_trait(tl.Float)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_legend = optional_trait(tl.Bool)
    show_raw = optional_trait(tl.Bool)
    sigma = optional_trait(tl.Float)
    spin_mode = optional_trait(tl.CaselessStrEnum, values=['down_only', 'mirror', 'overlay', 'up_only'])
    stack = optional_trait(tl.Bool)
    units = optional_trait(tl.CaselessStrEnum, values=['Ha', 'THz', 'cm^-1', 'eV', 'meV'])


class BandsAndDosWidget(_ControlPane, MatterVizWidget):
    """Synced traits of the bands_and_dos widget."""

    widget_type = tl.Unicode("bands_and_dos", read_only=True).tag(sync=True)
    _positional_traits = ('band_structs', 'doses', 'structure')
    band_structs = optional_trait(tl.Dict)
    bz_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'bands_and_dos.bz_props'})
    controls_open = optional_trait(tl.Bool)
    doses = optional_trait(tl.Dict)
    fermi_level = optional_trait(tl.Float)
    normalize = optional_trait(tl.CaselessStrEnum, values=['integral', 'max', 'sum'])
    project = optional_trait(tl.CaselessStrEnum, values=['element', 'site'])
    show_legend = optional_trait(tl.Bool)
    show_raw = optional_trait(tl.Bool)
    sigma = optional_trait(tl.Float)
    spin_mode = optional_trait(tl.CaselessStrEnum, values=['down_only', 'mirror', 'overlay', 'up_only'])
    stack = optional_trait(tl.Bool)
    structure = normalized_trait(partial(structure_to_dict, periodic=True))


class FermiSurfaceWidget(_Controls, MatterVizWidget):
    """Synced traits of the fermi_surface widget."""

    widget_type = tl.Unicode("fermi_surface", read_only=True).tag(sync=True)
    _positional_traits = ('fermi_data', 'band_data')
    band_data = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'fermi_surface.band_data'})
    bz_opacity = optional_trait(tl.Float)
    camera_projection = optional_trait(tl.CaselessStrEnum, values=['orthographic', 'perspective'])
    color_bar = optional_trait(tl.Dict, default_value={}, options={'kinds': ['object'], 'type': 'fermi_surface.color_bar'})
    color_property = optional_trait(tl.CaselessStrEnum, values=['band', 'property', 'spin'])
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    custom_property_label = optional_trait(tl.Unicode)
    fermi_data = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'fermi_surface.fermi_data'})
    mu = optional_trait(tl.Float)
    property_name = optional_trait(tl.Unicode)
    representation = optional_trait(tl.CaselessStrEnum, values=['solid', 'transparent', 'wireframe'])
    show_bz = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'fermi_surface.show_controls'})
    show_vectors = optional_trait(tl.Bool)
    surface_opacity = optional_trait(tl.Float)


class BrillouinZoneWidget(_Controls, MatterVizWidget):
    """Synced traits of the brillouin_zone widget."""

    widget_type = tl.Unicode("brillouin_zone", read_only=True).tag(sync=True)
    _positional_traits = ('structure', 'bz_data')
    bz_data = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'brillouin_zone.bz_data'})
    camera_projection = optional_trait(tl.CaselessStrEnum, values=['orthographic', 'perspective'])
    default_k_path = optional_trait(tl.Bool)
    edge_color = optional_trait(tl.Unicode)
    edge_width = optional_trait(tl.Float)
    ibz_color = optional_trait(tl.Unicode)
    ibz_opacity = optional_trait(tl.Float)
    k_path = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'brillouin_zone.k_path'})
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'bands_and_dos.bz_props.show_controls'})
    show_ibz = optional_trait(tl.Bool)
    show_vectors = optional_trait(tl.Bool)
    structure = normalized_trait(partial(structure_to_dict, periodic=True))
    surface_color = optional_trait(tl.Unicode)
    surface_opacity = optional_trait(tl.Float)


class PhaseDiagramWidget(_Controls, MatterVizWidget):
    """Isobaric binary phase diagram: temperature-composition regions, boundaries and
    special points (eutectic, peritectic, ...). data is a MatterViz
    binary-phase-diagram/2 dict, whose phases may set a color. series (x in mole
    fraction, y in K) and ref_lines draw over it. config styles it, e.g.
    regions={"two_phase": "mix"} for solid fills and boundary={"width": 1} for one plain
    line style. legend=None hides the legend. Not for pymatgen's PhaseDiagram, which is
    a convex hull (convex_hull).
    """

    widget_type = tl.Unicode("phase_diagram", read_only=True).tag(sync=True)
    _positional_traits = ('data',)
    comp_unit = optional_trait(tl.CaselessStrEnum, values=['at%', 'fraction'])
    config = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'phase_diagram.config'})
    data = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'phase_diagram.data'})
    isopleth = optional_trait(tl.Float)
    legend = optional_trait(tl.Dict, default_value={}, options={'kinds': ['object'], 'type': 'scatter_plot.legend'})
    observations = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'phase_diagram.observations[]'}})
    overlays = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'phase_diagram.data'}})
    phase_color_keys = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string']}})
    predictions = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'phase_diagram.predictions[]'}})
    ref_lines = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'scatter_plot.ref_lines[]'}})
    series = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'phase_diagram.series[]'}})
    show_boundaries = optional_trait(tl.Bool)
    show_component_labels = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'phase_diagram.show_controls'})
    show_disagreement = optional_trait(tl.Bool)
    show_grid = optional_trait(tl.Bool)
    show_labels = optional_trait(tl.Bool)
    show_observations = optional_trait(tl.Bool)
    show_special_points = optional_trait(tl.Bool)
    show_uncertainty = optional_trait(tl.Bool)
    temp_unit = optional_trait(tl.CaselessStrEnum, values=['K', '°C', '°F'])
    temperature_bands = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'phase_diagram.temperature_bands[]'}})
    x_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    x_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    y_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    y_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})


class XrdWidget(_CartesianPlot, MatterVizWidget):
    """Synced traits of the xrd widget."""

    widget_type = tl.Unicode("xrd", read_only=True).tag(sync=True)
    _positional_traits = ('patterns',)
    annotate_peaks = optional_trait(tl.Float)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    hkl_format = optional_trait(tl.CaselessStrEnum, values=['compact', 'full'])
    patterns = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    peak_width = optional_trait(tl.Float)
    radiation = optional_trait(tl.CaselessStrEnum, values=['electron', 'neutron', 'xray'])
    show_angles = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_legend = optional_trait(tl.Bool)
    structures = normalized_trait(labeled_structures)
    wavelength = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.CaselessStrEnum(values=['AgKa', 'AgKa1', 'AgKa2', 'AgKb1', 'CoKa', 'CoKa1', 'CoKa2', 'CoKb1', 'CrKa', 'CrKa1', 'CrKa2', 'CrKb1', 'CuKa', 'CuKa1', 'CuKa2', 'CuKb1', 'FeKa', 'FeKa1', 'FeKa2', 'FeKb1', 'MoKa', 'MoKa1', 'MoKa2', 'MoKb1']), tl.List()], options={'kinds': ['string', 'number', 'array'], 'items': {'kinds': ['object'], 'type': 'xrd.wavelength[]'}})


class SaedPatternWidget(MatterVizWidget):
    """Zone-axis electron diffraction pattern of a crystal: a pymatgen, ASE or phonopy
    structure or structure dict. zone_axis is the beam direction [u, v, w] in lattice
    vectors (default [0, 0, 1]). The beam is given by accelerating_voltage in kV
    (default 200) or wavelength in Å. max_g (default 2 Å⁻¹) limits the spots,
    crystal_thickness (default 50 Å) sets how far off the Ewald sphere a spot still
    shows. Clicked spots sync back as selected_spot.
    """

    widget_type = tl.Unicode("saed_pattern", read_only=True).tag(sync=True)
    _positional_traits = ('structure',)
    accelerating_voltage = optional_trait(tl.Float)
    annotate_spots = optional_trait(tl.Float)
    crystal_thickness = optional_trait(tl.Float)
    css = optional_trait(tl.Unicode)
    debye_waller_factors = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'saed_pattern.debye_waller_factors'})
    export_filename = optional_trait(tl.Unicode)
    export_formats = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string']}})
    hkl_format = optional_trait(tl.CaselessStrEnum, values=['compact', 'full'])
    intensity_tol = optional_trait(tl.Float)
    margin = optional_trait(tl.Float)
    max_g = optional_trait(tl.Float)
    max_spots = optional_trait(tl.Float)
    selected_spot = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'saed_pattern.selected_spot'})
    show_scale_bar = optional_trait(tl.Bool)
    spot_radius_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    structure = normalized_trait(partial(structure_to_dict, periodic=True))
    wavelength = optional_trait(tl.Float)
    zone_axis = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})


class MsdPlotWidget(_CartesianPlot, MatterVizWidget):
    """Synced traits of the msd_plot widget."""

    widget_type = tl.Unicode("msd_plot", read_only=True).tag(sync=True)
    _positional_traits = ('trajectory',)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    fit_options = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'msd_plot.fit_options'})
    max_visible_curves = optional_trait(tl.Float)
    msd_options = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'msd_plot.msd_options'})
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_fit = optional_trait(tl.Bool)
    show_legend = optional_trait(tl.Bool)
    show_summary = optional_trait(tl.Bool)
    trajectory = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])


class VacfPlotWidget(_ControlPane, MatterVizWidget):
    """Synced traits of the vacf_plot widget."""

    widget_type = tl.Unicode("vacf_plot", read_only=True).tag(sync=True)
    _positional_traits = ('trajectory',)
    max_visible_curves = optional_trait(tl.Float)
    panel = optional_trait(tl.CaselessStrEnum, values=['both', 'vacf', 'vdos'])
    show_legend = optional_trait(tl.Bool)
    show_summary = optional_trait(tl.Bool)
    trajectory = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    vacf_options = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'vacf_plot.vacf_options'})
    x_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    y_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})


class PeriodicTableWidget(MatterVizWidget):
    """Synced traits of the periodic_table widget."""

    widget_type = tl.Unicode("periodic_table", read_only=True).tag(sync=True)
    _positional_traits = ('heatmap_values',)
    active_elements = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string', 'object'], 'type': 'periodic_table.active_elements[]', 'values': ['Ac', 'Ag', 'Al', 'Am', 'Ar', 'As', 'At', 'Au', 'B', 'Ba', 'Be', 'Bh', 'Bi', 'Bk', 'Br', 'C', 'Ca', 'Cd', 'Ce', 'Cf', 'Cl', 'Cm', 'Cn', 'Co', 'Cr', 'Cs', 'Cu', 'Db', 'Ds', 'Dy', 'Er', 'Es', 'Eu', 'F', 'Fe', 'Fl', 'Fm', 'Fr', 'Ga', 'Gd', 'Ge', 'H', 'He', 'Hf', 'Hg', 'Ho', 'Hs', 'I', 'In', 'Ir', 'K', 'Kr', 'La', 'Li', 'Lr', 'Lu', 'Lv', 'Mc', 'Md', 'Mg', 'Mn', 'Mo', 'Mt', 'N', 'Na', 'Nb', 'Nd', 'Ne', 'Nh', 'Ni', 'No', 'Np', 'O', 'Og', 'Os', 'P', 'Pa', 'Pb', 'Pd', 'Pm', 'Po', 'Pr', 'Pt', 'Pu', 'Ra', 'Rb', 'Re', 'Rf', 'Rg', 'Rh', 'Rn', 'Ru', 'S', 'Sb', 'Sc', 'Se', 'Sg', 'Si', 'Sm', 'Sn', 'Sr', 'Ta', 'Tb', 'Tc', 'Te', 'Th', 'Ti', 'Tl', 'Tm', 'Ts', 'U', 'V', 'W', 'Xe', 'Y', 'Yb', 'Zn', 'Zr']}})
    color_bar = optional_trait(tl.Dict, default_value={}, options={'kinds': ['object'], 'type': 'fermi_surface.color_bar'})
    color_overrides = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'periodic_table.color_overrides'})
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    css = optional_trait(tl.Unicode)
    gap = optional_trait(tl.Unicode)
    heatmap_values = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()], options={'kinds': ['object', 'array'], 'type': 'periodic_table.heatmap_values', 'items': {'kinds': ['string', 'number', 'array'], 'items': {'kinds': ['string', 'number']}}})
    labels = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'periodic_table.color_overrides'})
    missing = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'periodic_table.missing'})
    split_layout = optional_trait(tl.CaselessStrEnum, values=['diagonal', 'horizontal', 'quadrant', 'triangular', 'vertical'])
    tile_plot_config = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'periodic_table.tile_plot_config'})
    tile_plots = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'periodic_table.tile_plots'})
    tile_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'periodic_table.tile_props'})


class RdfPlotWidget(_CartesianPlot, MatterVizWidget):
    """Synced traits of the rdf_plot widget."""

    widget_type = tl.Unicode("rdf_plot", read_only=True).tag(sync=True)
    _positional_traits = ('structures',)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    cutoff = optional_trait(tl.Float)
    mode = optional_trait(tl.CaselessStrEnum, values=['element_pairs', 'full'])
    n_bins = optional_trait(tl.Int, min=1)
    patterns = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()], options={'kinds': ['object', 'array'], 'type': 'rdf_plot.patterns[]', 'items': {'kinds': ['object'], 'type': 'rdf_plot.patterns[]'}})
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_legend = optional_trait(tl.Bool)
    show_reference_line = optional_trait(tl.Bool)
    structures = normalized_trait(crystal_structures)


class PdfPlotWidget(_CartesianPlot, MatterVizWidget):
    """Plot the pair distribution function of crystals, as measured by total scattering.
    structures is a pymatgen, ASE or phonopy structure or structure dict, a list of them
    or a {label: structure} dict. quantity is "reduced_g_r" (default), the G(r) =
    4πrρ₀(g(r) - 1) in Å⁻² that PDF refinement programs plot, or "g_r". Element pairs
    are weighted by how they scatter radiation: "xray" (default), "neutron" or
    "electron". cutoff defaults to 30 Å, show_partials adds a curve per element pair.
    Settings changed above the plot sync back.
    """

    widget_type = tl.Unicode("pdf_plot", read_only=True).tag(sync=True)
    _positional_traits = ('structures',)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    cutoff = optional_trait(tl.Float)
    n_bins = optional_trait(tl.Int, min=1)
    quantity = optional_trait(tl.CaselessStrEnum, values=['g_r', 'reduced_g_r'])
    radiation = optional_trait(tl.CaselessStrEnum, values=['electron', 'neutron', 'xray'])
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_legend = optional_trait(tl.Bool)
    show_partials = optional_trait(tl.Bool)
    structures = normalized_trait(crystal_structures)


class BondAnglePlotWidget(_CartesianPlot, MatterVizWidget):
    """Histogram the angles between bonds sharing an atom. structures is a pymatgen, ASE
    or phonopy structure or structure dict, a list of them or a {label: structure} dict.
    strategy and its bonding_options decide which atoms are bonded, center_elements and
    neighbor_elements restrict the central and the two outer atoms, bin_width is in
    degrees. split_mode makes a series per "by_triplet" (default), "by_structure" or
    "none", normalize="density" compares structures of different size.
    """

    widget_type = tl.Unicode("bond_angle_plot", read_only=True).tag(sync=True)
    _positional_traits = ('structures',)
    bin_width = optional_trait(tl.Float)
    bonding_options = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'bond_angle_plot.bonding_options'})
    center_elements = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string']}})
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    mode = optional_trait(tl.CaselessStrEnum, values=['grouped', 'overlay', 'stacked'])
    neighbor_elements = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string']}})
    normalize = optional_trait(tl.CaselessStrEnum, values=['counts', 'density'])
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_legend = optional_trait(tl.Bool)
    split_mode = optional_trait(tl.CaselessStrEnum, values=['by_structure', 'by_triplet', 'none'])
    strategy = optional_trait(tl.CaselessStrEnum, values=['electroneg_ratio', 'explicit_only', 'pair_cutoffs'])
    structures = normalized_trait(labeled_structures)


class TopologyPlotWidget(_CartesianPlot, MatterVizWidget):
    """Plot the topology of the bond network. structures is a pymatgen, ASE or phonopy
    structure or structure dict, a list of them or a {label: structure} dict.
    kind="shells" (default) is the coordination sequence, atoms per shell of bond steps
    out to depth (default 10), averaged as split_mode says or for the single sites of
    site_indices. kind="rings" is the number of rings of up to max_size atoms (default
    12), normalize="per_atom" to compare structures of different size. contract_bridges
    replaces two-bonded bridges (the O of Si-O-Si) by a bond.
    """

    widget_type = tl.Unicode("topology_plot", read_only=True).tag(sync=True)
    _positional_traits = ('structures',)
    bonding_options = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'bond_angle_plot.bonding_options'})
    contract_bridges = optional_trait(tl.Bool)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    depth = optional_trait(tl.Int, min=1)
    element_colors = optional_trait(tl.Dict, options={'kinds': ['object'], 'items': {'kinds': ['string']}})
    kind = optional_trait(tl.CaselessStrEnum, values=['rings', 'shells'])
    max_size = optional_trait(tl.Int, min=3)
    mode = optional_trait(tl.CaselessStrEnum, values=['grouped', 'overlay', 'stacked'])
    normalize = optional_trait(tl.CaselessStrEnum, values=['counts', 'per_atom'])
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_legend = optional_trait(tl.Bool)
    site_indices = optional_trait(tl.List)
    split_mode = optional_trait(tl.CaselessStrEnum, values=['by_element', 'by_structure', 'none'])
    strategy = optional_trait(tl.CaselessStrEnum, values=['electroneg_ratio', 'explicit_only', 'pair_cutoffs'])
    structures = normalized_trait(labeled_structures)


class CoordinationBarPlotWidget(_CartesianPlot, MatterVizWidget):
    """Bar chart of how many sites have each coordination number. structures is a
    pymatgen, ASE or phonopy structure or structure dict, a list of them or a {label:
    structure} dict. strategy ("electroneg_ratio", "explicit_only", "pair_cutoffs" or a
    cutoff radius in Å) bonds them, unless coordination_nums gives each site's number (a
    list for one structure or {label: list}). split_mode makes a series "by_element",
    "by_structure" or "none" for all sites.
    """

    widget_type = tl.Unicode("coordination_bar_plot", read_only=True).tag(sync=True)
    _positional_traits = ('structures',)
    annotate_bars = optional_trait(tl.Bool)
    bonding_options = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'bond_angle_plot.bonding_options'})
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    coordination_nums = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()], options={'kinds': ['object', 'array'], 'items': {'kinds': ['number', 'array']}})
    element_colors = optional_trait(tl.Dict, options={'kinds': ['object'], 'items': {'kinds': ['string']}})
    mode = optional_trait(tl.CaselessStrEnum, values=['grouped', 'overlay', 'stacked'])
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_legend = optional_trait(tl.Bool)
    split_mode = optional_trait(tl.CaselessStrEnum, values=['by_element', 'by_structure', 'none'])
    strategy = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.CaselessStrEnum(values=['electroneg_ratio', 'explicit_only', 'pair_cutoffs'])])
    structures = normalized_trait(labeled_structures)


class CoordinationCutoffPlotWidget(_CartesianPlot, MatterVizWidget):
    """Synced traits of the coordination_cutoff_plot widget."""

    widget_type = tl.Unicode("coordination_cutoff_plot", read_only=True).tag(sync=True)
    _positional_traits = ('structures',)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    cutoff_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    element_colors = optional_trait(tl.Dict, options={'kinds': ['object'], 'items': {'kinds': ['string']}})
    n_points = optional_trait(tl.Int, min=1)
    pbc = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['boolean']}})
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_legend = optional_trait(tl.Bool)
    structures = normalized_trait(labeled_structures)


class HeatmapMatrixWidget(_Controls, MatterVizWidget):
    """Synced traits of the heatmap_matrix widget."""

    widget_type = tl.Unicode("heatmap_matrix", read_only=True).tag(sync=True)
    _positional_traits = ('x_items', 'y_items', 'values')
    color_bar = optional_trait(tl.Dict, default_value={}, options={'kinds': ['object'], 'type': 'fermi_surface.color_bar'})
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    controls_open = optional_trait(tl.Bool)
    gap = optional_trait(tl.Unicode)
    hide_empty = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['compact', 'gaps'])])
    label_style = optional_trait(tl.Unicode)
    missing = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'periodic_table.missing'})
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'heatmap_matrix.show_controls'})
    show_values = optional_trait(tl.Union, trait_types=[JsonBool(), tl.Unicode()])
    symmetric = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['lower', 'upper'])])
    tile_size = optional_trait(tl.Unicode)
    values = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()], options={'kinds': ['object', 'array'], 'items': {'kinds': ['object', 'array'], 'items': {'kinds': ['string', 'number']}}})
    x_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    x_items = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'heatmap_matrix.x_items[]'}})
    x_order = optional_trait(tl.CaselessStrEnum, values=['key', 'label', 'sort_value'])
    y_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    y_items = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'heatmap_matrix.x_items[]'}})
    y_order = optional_trait(tl.CaselessStrEnum, values=['key', 'label', 'sort_value'])


class SpacegroupBarWidget(MatterVizWidget):
    """Synced traits of the spacegroup_bar widget."""

    widget_type = tl.Unicode("spacegroup_bar", read_only=True).tag(sync=True)
    _positional_traits = ('data',)
    css = optional_trait(tl.Unicode)
    data = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()], options={'kinds': ['object', 'array'], 'items': {'kinds': ['string', 'number']}})
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    show_counts = optional_trait(tl.Bool)
    show_legend = optional_trait(tl.Bool)
    structures = normalized_trait(labeled_structures)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'scatter_plot.title'})
    x_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    y_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})


class ChemPotDiagramWidget(MatterVizWidget):
    """Stability regions of phases in chemical potential space. entries is a pymatgen
    PhaseDiagram or a list of pymatgen entries or dicts with a composition and total
    energy (eV).
    """

    widget_type = tl.Unicode("chem_pot_diagram", read_only=True).tag(sync=True)
    _positional_traits = ('entries',)
    config = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'chem_pot_diagram.config'})
    css = optional_trait(tl.Unicode)
    entries = normalized_trait(normalize_convex_hull_entries, tl.List())
    temperature = optional_trait(tl.Float)


class TreemapWidget(_PlotWithLegend, MatterVizWidget):
    """Synced traits of the treemap widget."""

    widget_type = tl.Unicode("treemap", read_only=True).tag(sync=True)
    _positional_traits = ('data',)
    chem_sys_counts = optional_trait(tl.List)
    color_bar = optional_trait(tl.Dict, default_value={}, options={'kinds': ['object'], 'type': 'treemap.color_bar'})
    color_bar_side = optional_trait(tl.CaselessStrEnum, values=['left', 'right'])
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    color_values = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'treemap.color_values'})
    data = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()], options={'kinds': ['object', 'array'], 'type': 'treemap.data[]', 'items': {'kinds': ['object'], 'type': 'treemap.data[]'}})
    export_filename = optional_trait(tl.Unicode)
    export_formats = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string']}})
    label_align = optional_trait(tl.CaselessStrEnum, values=['center', 'top-left'])
    label_fit = optional_trait(tl.CaselessStrEnum, values=['clip', 'hide', 'shrink'])
    label_max_font_size = optional_trait(tl.Float)
    label_min_font_size = optional_trait(tl.Float)
    label_text = optional_trait(tl.CaselessStrEnum, values=['label', 'label+parent-percent', 'label+percent', 'label+value', 'label+value+percent', 'percent', 'value'])
    level_lighten = optional_trait(tl.Float)
    max_children = optional_trait(tl.Union, trait_types=[JsonInt(min=0), tl.List()])
    max_depth = optional_trait(tl.Int, min=0)
    metric_labels = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=['always', 'auto', 'never']), JsonInt(min=1)])
    min_fraction = optional_trait(tl.Float)
    other_label = optional_trait(tl.Unicode)
    padding_inner = optional_trait(tl.Float)
    padding_outer = optional_trait(tl.Float)
    padding_top = optional_trait(tl.Float)
    parent_label_font_size = optional_trait(tl.Float)
    show_breadcrumbs = optional_trait(tl.Bool)
    show_labels = optional_trait(tl.Bool)
    sort = optional_trait(tl.CaselessStrEnum, values=['ascending', 'descending', 'none'])
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'scatter_plot.title'})
    top_level_gap = optional_trait(tl.Float)
    value_format = optional_trait(tl.Unicode)
    value_labels = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=['always', 'auto', 'never']), JsonInt(min=1)])
    value_mode = optional_trait(tl.CaselessStrEnum, values=['leaf-sum', 'remainder', 'total'])
    value_unit = optional_trait(tl.Unicode)
    zoom_on_click = optional_trait(tl.Bool)
    zoom_root_id = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.Unicode()])


class SunburstWidget(_PlotWithLegend, MatterVizWidget):
    """Synced traits of the sunburst widget."""

    widget_type = tl.Unicode("sunburst", read_only=True).tag(sync=True)
    _positional_traits = ('data',)
    chem_sys_counts = optional_trait(tl.List)
    color_bar = optional_trait(tl.Dict, default_value={}, options={'kinds': ['object'], 'type': 'treemap.color_bar'})
    color_bar_side = optional_trait(tl.CaselessStrEnum, values=['left', 'right'])
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    color_values = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'treemap.color_values'})
    data = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()], options={'kinds': ['object', 'array'], 'type': 'treemap.data[]', 'items': {'kinds': ['object'], 'type': 'treemap.data[]'}})
    export_filename = optional_trait(tl.Unicode)
    export_formats = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string']}})
    inner_radius = optional_trait(tl.Float)
    label_rotation = optional_trait(tl.CaselessStrEnum, values=['auto', 'horizontal', 'radial', 'tangential'])
    label_text = optional_trait(tl.CaselessStrEnum, values=['label', 'label+parent-percent', 'label+percent', 'label+value', 'label+value+percent', 'percent', 'value'])
    level_lighten = optional_trait(tl.Float)
    max_children = optional_trait(tl.Union, trait_types=[JsonInt(min=0), tl.List()])
    max_depth = optional_trait(tl.Int, min=0)
    min_fraction = optional_trait(tl.Float)
    other_label = optional_trait(tl.Unicode)
    pad_angle = optional_trait(tl.Float)
    shape = optional_trait(tl.CaselessStrEnum, values=['icicle', 'sunburst'])
    show_breadcrumbs = optional_trait(tl.Bool)
    show_labels = optional_trait(tl.Bool)
    sort = optional_trait(tl.CaselessStrEnum, values=['ascending', 'descending', 'none'])
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'scatter_plot.title'})
    value_format = optional_trait(tl.Unicode)
    value_mode = optional_trait(tl.CaselessStrEnum, values=['leaf-sum', 'remainder', 'total'])
    value_unit = optional_trait(tl.Unicode)
    zoom_on_click = optional_trait(tl.Bool)
    zoom_root_id = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.Unicode()])


class SpacegroupSunburstWidget(_PlotWithLegend, MatterVizWidget):
    """Synced traits of the spacegroup_sunburst widget."""

    widget_type = tl.Unicode("spacegroup_sunburst", read_only=True).tag(sync=True)
    _positional_traits = ('data',)
    data = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()], options={'kinds': ['object', 'array'], 'items': {'kinds': ['string', 'number']}})
    export_filename = optional_trait(tl.Unicode)
    export_formats = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string']}})
    inner_radius = optional_trait(tl.Float)
    label_rotation = optional_trait(tl.CaselessStrEnum, values=['auto', 'horizontal', 'radial', 'tangential'])
    label_text = optional_trait(tl.CaselessStrEnum, values=['label', 'label+parent-percent', 'label+percent', 'label+value', 'label+value+percent', 'percent', 'value'])
    level_lighten = optional_trait(tl.Float)
    max_children = optional_trait(tl.Union, trait_types=[JsonInt(min=0), tl.List()])
    max_depth = optional_trait(tl.Int, min=0)
    min_fraction = optional_trait(tl.Float)
    other_label = optional_trait(tl.Unicode)
    pad_angle = optional_trait(tl.Float)
    shape = optional_trait(tl.CaselessStrEnum, values=['icicle', 'sunburst'])
    show_breadcrumbs = optional_trait(tl.Bool)
    show_labels = optional_trait(tl.Bool)
    sort = optional_trait(tl.CaselessStrEnum, values=['ascending', 'descending', 'none'])
    structures = normalized_trait(labeled_structures)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'scatter_plot.title'})
    value_format = optional_trait(tl.Unicode)
    value_mode = optional_trait(tl.CaselessStrEnum, values=['leaf-sum', 'remainder', 'total'])
    zoom_on_click = optional_trait(tl.Bool)
    zoom_root_id = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.Unicode()])


class SankeyWidget(_PlotWithLegend, MatterVizWidget):
    """Synced traits of the sankey widget."""

    widget_type = tl.Unicode("sankey", read_only=True).tag(sync=True)
    _positional_traits = ('data',)
    data = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'sankey.data'})
    iterations = optional_trait(tl.Int, min=0)
    label_text = optional_trait(tl.CaselessStrEnum, values=['label', 'label+percent', 'label+value', 'label+value+percent', 'percent', 'value'])
    link_color_mode = optional_trait(tl.CaselessStrEnum, values=['gradient', 'source', 'static', 'target'])
    link_opacity = optional_trait(tl.Float)
    max_links = optional_trait(tl.Int, min=0)
    min_fraction = optional_trait(tl.Float)
    node_align = optional_trait(tl.CaselessStrEnum, values=['center', 'justify', 'left', 'right'])
    node_padding = optional_trait(tl.Float)
    node_width = optional_trait(tl.Float)
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    show_node_labels = optional_trait(tl.Bool)
    value_format = optional_trait(tl.Unicode)


class SharedLegendWidget(MatterVizWidget):
    """The legend of all plots whose legend={"shared": name} names it, which then draw
    none of their own. Entries alike in label and swatch list once and toggle in every
    plot. widget_grid(..., shared_legend=True) sets this up.
    """

    widget_type = tl.Unicode("shared_legend", read_only=True).tag(sync=True)
    _positional_traits = ('name',)
    css = optional_trait(tl.Unicode)
    name = optional_trait(tl.Unicode)


class BoxPlotWidget(_DualAxisPlot, MatterVizWidget):
    """Synced traits of the box_plot widget."""

    widget_type = tl.Unicode("box_plot", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    bandwidth = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.CaselessStrEnum(values=['scott', 'silverman'])])
    box = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'box_plot.box'})
    kde_clip = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    kind = optional_trait(tl.CaselessStrEnum, values=['box', 'violin', 'violin+box'])
    median_style = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'box_plot.median_style'})
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    point_side = optional_trait(tl.CaselessStrEnum, values=['both', 'negative', 'positive'])
    points = optional_trait(tl.CaselessStrEnum, values=['none', 'strip', 'swarm'])
    sample_style = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'box_plot.sample_style'})
    series = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'box_plot.series[]'}})
    show_mean = optional_trait(tl.Bool)
    show_outliers = optional_trait(tl.Bool)
    show_value_labels = optional_trait(tl.Bool)
    side = optional_trait(tl.CaselessStrEnum, values=['both', 'negative', 'positive'])
    value_label_format = optional_trait(tl.Unicode)
    value_label_stat = optional_trait(tl.CaselessStrEnum, values=['mean', 'median'])
    violin_style = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'box_plot.violin_style'})
    violin_width = optional_trait(tl.Float)
    whisker = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'box_plot.whisker'})
    whisker_mode = optional_trait(tl.CaselessStrEnum, values=['minmax', 'percentile', 'std', 'tukey'])
    whisker_percentiles = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    whisker_range = optional_trait(tl.Float)


class TernaryPlotWidget(_PlotWithLegend, MatterVizWidget):
    """Plot points on a ternary triangle. Each series dict has points, a list of [a, b,
    c] amounts normalized to fractions, plus optional label, color, markers and
    color_values. labels names the three corners.
    """

    widget_type = tl.Unicode("ternary_plot", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    color_bar = optional_trait(tl.Dict, default_value={}, options={'kinds': ['object'], 'type': 'fermi_surface.color_bar'})
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    grid_step = optional_trait(tl.Float)
    labels = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['string']}})
    series = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'ternary_plot.series[]'}})
    show_grid = optional_trait(tl.Bool)
    show_ticks = optional_trait(tl.Bool)
    tick_format = optional_trait(tl.Unicode)


class TernaryPhaseDiagramWidget(_Controls, MatterVizWidget):
    """Ternary phase diagram across temperatures, optionally with gases at set partial
    pressures. entries is a pymatgen PhaseDiagram or a list of pymatgen entries or dicts
    with a composition and total energy (eV). Clicking a phase syncs selected_phase,
    probing a composition pinned_composition.
    """

    widget_type = tl.Unicode("ternary_phase_diagram", read_only=True).tag(sync=True)
    _positional_traits = ('entries',)
    display = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'ternary_phase_diagram.display'})
    entries = normalized_trait(normalize_convex_hull_entries, tl.List())
    free_energy_mode = optional_trait(tl.CaselessStrEnum, values=['auto', 'sisso', 'static', 'tabulated'])
    gas_enabled = optional_trait(tl.Bool)
    gas_pressures = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'ternary_phase_diagram.gas_pressures'})
    n_samples = optional_trait(tl.Int, min=1)
    options = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'ternary_phase_diagram.options'})
    pinned_composition = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    selected_phase = optional_trait(tl.Float)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'ternary_phase_diagram.show_controls'})
    t_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    temperature = optional_trait(tl.Float)
    title = optional_trait(tl.Unicode)


class NebPlotWidget(_CartesianPlot, MatterVizWidget):
    """Plot NEB reaction paths: image energies with the interpolated barrier. paths is a
    list of images (dicts with energy, structure and optional forces), a path dict
    {"images": [...], "label": ...} or a dict of labeled paths. The x axis is the arc
    length through the image structures in Å or, with coord_mode="image_index", the
    image number. Hovering or clicking an image syncs active_path_key and
    active_image_idx, e.g. to link a structure widget showing that image.
    """

    widget_type = tl.Unicode("neb_plot", read_only=True).tag(sync=True)
    _positional_traits = ('paths',)
    active_image_idx = optional_trait(tl.Int, min=0)
    active_path_key = optional_trait(tl.Unicode)
    annotate_barrier = optional_trait(tl.Bool)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    coord_mode = optional_trait(tl.CaselessStrEnum, values=['arc_length', 'image_index'])
    coord_options = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'neb_plot.coord_options'})
    energy_reference = optional_trait(tl.CaselessStrEnum, values=['absolute', 'initial'])
    paths = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_legend = optional_trait(tl.Bool)
    show_spline = optional_trait(tl.Bool)


class EosPlotWidget(_CartesianPlot, MatterVizWidget):
    """Fit and plot an equation of state through an energy-volume scan. volumes (Å³) and
    energies (eV) are the scan, fitted in the browser with each of kinds (default
    Birch-Murnaghan). The read-only fits holds the fitted E0, V0, B0, B0' and RMSE per
    kind.
    """

    widget_type = tl.Unicode("eos_plot", read_only=True).tag(sync=True)
    _positional_traits = ('volumes', 'energies')
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    data_label = optional_trait(tl.Unicode)
    energies = optional_trait(tl.List)
    fits = optional_trait(tl.List, read_only=True)
    kinds = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string'], 'values': ['birch_murnaghan', 'murnaghan', 'vinet']}})
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_fit_params = optional_trait(tl.Bool)
    show_legend = optional_trait(tl.Bool)
    volumes = optional_trait(tl.List)


class PhononModeExplorerWidget(MatterVizWidget):
    """Explore phonon modes: pick a mode on the dispersion or spectrum and watch its
    atoms move in the structure. phonons is a dict {"modes": {...}, "spectrum"?: {...}}
    with the atoms, lattice, q-points (frequencies and eigenvectors) and path segments
    of MatterViz's PhononModeData. selection ({"qpoint_idx", "mode_idx"}) syncs both
    ways.
    """

    widget_type = tl.Unicode("phonon_mode_explorer", read_only=True).tag(sync=True)
    _positional_traits = ('phonons',)
    amplitude = optional_trait(tl.Float)
    auto_play = optional_trait(tl.Bool)
    band_coloring = optional_trait(tl.Unicode)
    css = optional_trait(tl.Unicode)
    fps = optional_trait(tl.Float)
    mode_values = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'phonon_mode_explorer.mode_values'})
    n_frames = optional_trait(tl.Int, min=1)
    pane_ratio = optional_trait(tl.Float)
    phonons = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'phonon_mode_explorer.phonons'})
    selection = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'phonon_mode_explorer.selection'})
    show_bz_inset = optional_trait(tl.Bool)
    show_vectors = optional_trait(tl.Bool)
    spectrum_kind = optional_trait(tl.CaselessStrEnum, values=['dielectric', 'ir', 'raman'])
    supercell = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    vector_color = optional_trait(tl.Unicode)
    vector_thickness = optional_trait(tl.Float)


class PourbaixDiagramWidget(_ControlPane, MatterVizWidget):
    """Pourbaix (potential-pH) diagram of one or two metals. entries takes dicts like
    {"formula": "Zn^2+", "energy": -1.52} (ΔfG° in eV per formula unit), a pymatgen
    PourbaixDiagram or a list of PourbaixEntry, IonEntry or ComputedEntry (as from
    MPRester's get_pourbaix_entries), as objects or as_dict() dicts. pymatgen's are read
    with its water energy, solid filtering and, for a PourbaixDiagram, its comp_dict and
    conc_dict, unless water_energy, composition, log_conc or element_log_conc is set.
    Settings changed in the widget sync back. The read-only hover_info holds the domain
    under the pointer: its label, species (formula, aqueous, weight) and
    metal_fractions, None off the diagram.
    """

    widget_type = tl.Unicode("pourbaix_diagram", read_only=True).tag(sync=True)
    _positional_traits = ('entries',)
    composition = optional_trait(tl.Dict, options={'kinds': ['object'], 'items': {'kinds': ['number']}})
    controls_open = optional_trait(tl.Bool)
    element_log_conc = optional_trait(tl.Dict, options={'kinds': ['object'], 'items': {'kinds': ['number']}})
    entries = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    heatmap_formula = optional_trait(tl.Unicode)
    hover_info = optional_trait(tl.Dict, read_only=True)
    log_conc = optional_trait(tl.Float)
    ph_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    potential_range = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [2], 'items': {'kinds': ['number']}})
    show_labels = optional_trait(tl.Bool)
    show_water_lines = optional_trait(tl.Bool)
    temperature = optional_trait(tl.Float)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'scatter_plot.title'})
    water_energy = optional_trait(tl.Float)


class StructureDiffWidget(MatterVizWidget):
    """Compare two geometries of a structure, e.g. before and after relaxation: per-site
    displacement arrows from reference to target, RMSD, the largest displacement and
    lattice changes. Both are pymatgen, ASE or phonopy structures or structure dicts of
    one composition and site count. remove_drift=False keeps the rigid drift, matching
    pairs sites by "index", "nearest" neighbor or "auto". Settings changed in the widget
    sync back.
    """

    widget_type = tl.Unicode("structure_diff", read_only=True).tag(sync=True)
    _positional_traits = ('reference', 'target')
    arrow_scale = optional_trait(tl.Float)
    css = optional_trait(tl.Unicode)
    hovered_site_idx = optional_trait(tl.Int, min=0)
    matching = optional_trait(tl.CaselessStrEnum, values=['auto', 'index', 'nearest'])
    reference = normalized_trait(structure_to_dict)
    remove_drift = optional_trait(tl.Bool)
    show_arrows = optional_trait(tl.Bool)
    show_ghost = optional_trait(tl.Bool)
    structure_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'structure_diff.structure_props'})
    target = normalized_trait(structure_to_dict)


class StructureExplorerWidget(_CartesianPlot, MatterVizWidget):
    """Synced traits of the structure_explorer widget."""

    widget_type = tl.Unicode("structure_explorer", read_only=True).tag(sync=True)
    _positional_traits = ('structures', 'series')
    active_elements = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string'], 'values': ['Ac', 'Ag', 'Al', 'Am', 'Ar', 'As', 'At', 'Au', 'B', 'Ba', 'Be', 'Bh', 'Bi', 'Bk', 'Br', 'C', 'Ca', 'Cd', 'Ce', 'Cf', 'Cl', 'Cm', 'Cn', 'Co', 'Cr', 'Cs', 'Cu', 'Db', 'Ds', 'Dy', 'Er', 'Es', 'Eu', 'F', 'Fe', 'Fl', 'Fm', 'Fr', 'Ga', 'Gd', 'Ge', 'H', 'He', 'Hf', 'Hg', 'Ho', 'Hs', 'I', 'In', 'Ir', 'K', 'Kr', 'La', 'Li', 'Lr', 'Lu', 'Lv', 'Mc', 'Md', 'Mg', 'Mn', 'Mo', 'Mt', 'N', 'Na', 'Nb', 'Nd', 'Ne', 'Nh', 'Ni', 'No', 'Np', 'O', 'Og', 'Os', 'P', 'Pa', 'Pb', 'Pd', 'Pm', 'Po', 'Pr', 'Pt', 'Pu', 'Ra', 'Rb', 'Re', 'Rf', 'Rg', 'Rh', 'Rn', 'Ru', 'S', 'Sb', 'Sc', 'Se', 'Sg', 'Si', 'Sm', 'Sn', 'Sr', 'Ta', 'Tb', 'Tc', 'Te', 'Th', 'Ti', 'Tl', 'Tm', 'Ts', 'U', 'V', 'W', 'Xe', 'Y', 'Yb', 'Zn', 'Zr']}})
    ambient_light = optional_trait(tl.Float)
    annotation = optional_trait(tl.Unicode)
    atom_color_config = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'structure.atom_color_config'})
    atom_radius = optional_trait(tl.Float)
    auto_rotate = optional_trait(tl.Float)
    background_color = optional_trait(tl.Unicode)
    background_opacity = optional_trait(tl.Float)
    bond_color = optional_trait(tl.Unicode)
    bond_color_mode = optional_trait(tl.CaselessStrEnum, values=['custom', 'gradient', 'length', 'order', 'split'])
    bond_color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    bond_thickness = optional_trait(tl.Float)
    bonding_strategy = optional_trait(tl.CaselessStrEnum, values=['electroneg_ratio', 'explicit_only', 'pair_cutoffs'])
    camera_direction = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    camera_position = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    camera_projection = optional_trait(tl.CaselessStrEnum, values=['orthographic', 'perspective'])
    camera_target = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    camera_up = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    cell_edge_color = optional_trait(tl.Unicode)
    cell_edge_opacity = optional_trait(tl.Float)
    cell_edge_width = optional_trait(tl.Float)
    cell_surface_color = optional_trait(tl.Unicode)
    cell_surface_opacity = optional_trait(tl.Float)
    color_bar = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.color_bar'})
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict()], options={'kinds': ['string', 'object'], 'type': 'structure.atom_color_config.color_scale'})
    color_scheme = optional_trait(tl.CaselessStrEnum, values=['Alloy', 'Dark Mode', 'Jmol', 'Muted', 'Pastel', 'Vesta'])
    cutaway = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'structure.cutaway'})
    density_contours = optional_trait(tl.Union, trait_types=[JsonBool(), tl.Dict()], options={'kinds': ['boolean', 'object'], 'type': 'scatter_plot.density_contours'})
    depth_cue = optional_trait(tl.Float)
    directional_light = optional_trait(tl.Float)
    fov = optional_trait(tl.Float)
    gizmo = optional_trait(tl.Union, trait_types=[JsonBool(), tl.Dict()], options={'kinds': ['boolean', 'object'], 'type': 'structure.gizmo'})
    initial_zoom = optional_trait(tl.Float)
    range_padding = optional_trait(tl.Float)
    ref_lines = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'scatter_plot.ref_lines[]'}})
    rotation = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}})
    same_size_atoms = optional_trait(tl.Bool)
    selected_idx = optional_trait(tl.Int, min=0)
    series = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['object'], 'type': 'scatter_plot.series[]'}})
    show_atoms = optional_trait(tl.Bool)
    show_bonds = optional_trait(tl.CaselessStrEnum, values=['always', 'crystals', 'molecules', 'never'])
    show_cell_vectors = optional_trait(tl.Bool)
    show_elements = optional_trait(tl.Bool)
    show_image_atoms = optional_trait(tl.Bool)
    show_legend = optional_trait(tl.Bool)
    show_polyhedra = optional_trait(tl.CaselessStrEnum, values=['always', 'crystals', 'molecules', 'never'])
    show_site_indices = optional_trait(tl.Bool)
    show_site_labels = optional_trait(tl.Bool)
    size_scale = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.size_scale'})
    structures = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    styles = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.styles'})
    titles = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string']}})
    vector_color = optional_trait(tl.Unicode)
    vector_configs = optional_trait(tl.Dict, options={'kinds': ['object'], 'items': {'kinds': ['object'], 'type': 'structure.vector_configs[]'}})
    vector_normalize = optional_trait(tl.Bool)
    vector_origin_gap = optional_trait(tl.Float)
    vector_scale = optional_trait(tl.Float)
    vector_scale_mode = optional_trait(tl.CaselessStrEnum, values=['auto', 'frame'])
    vector_uniform_thickness = optional_trait(tl.Bool)
    x2_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})
    y2_axis = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.x2_axis'})


class CohpWidget(_CartesianPlot, MatterVizWidget):
    """Synced traits of the cohp widget."""

    widget_type = tl.Unicode("cohp", read_only=True).tag(sync=True)
    _positional_traits = ('lobster_files',)
    bonds = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string']}})
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_pane_props'})
    controls_toggle_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'scatter_plot.controls_toggle_props'})
    dos_props = optional_trait(tl.Dict, options={'kinds': ['object'], 'type': 'cohp.dos_props'})
    highlighted_bonds = optional_trait(tl.List, options={'kinds': ['array'], 'items': {'kinds': ['string']}})
    hovered_bond = optional_trait(tl.Unicode, read_only=True)
    kind = optional_trait(tl.CaselessStrEnum, values=['COBI', 'COHP', 'COOP'])
    lobster_files = optional_trait(tl.Dict)
    shift_to_fermi = optional_trait(tl.Bool)
    show_average = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'scatter_plot.show_controls'})
    show_integrated = optional_trait(tl.Bool)
    spin_mode = optional_trait(tl.CaselessStrEnum, values=['down_only', 'overlay', 'sum', 'up_only'])


class WulffShapeWidget(_Controls, MatterVizWidget):
    """Synced traits of the wulff_shape widget."""

    widget_type = tl.Unicode("wulff_shape", read_only=True).tag(sync=True)
    _positional_traits = ('facets',)
    camera_projection = optional_trait(tl.CaselessStrEnum, values=['orthographic', 'perspective'])
    delta_mu = optional_trait(tl.Float)
    edge_color = optional_trait(tl.Unicode)
    edge_width = optional_trait(tl.Float)
    facets = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    lattice = optional_trait(tl.List, options={'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['array'], 'lengths': [3], 'items': {'kinds': ['number']}}})
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict()], options={'kinds': ['string', 'boolean', 'object'], 'type': 'wulff_shape.show_controls'})
    show_legend = optional_trait(tl.Bool)
    show_vectors = optional_trait(tl.Bool)
    structure = normalized_trait(partial(structure_to_dict, periodic=True))
    surface_opacity = optional_trait(tl.Float)
    wulff_data = optional_trait(tl.Dict, read_only=True)


class PseudopotentialsWidget(MatterVizWidget):
    """Synced traits of the pseudopotentials widget."""

    widget_type = tl.Unicode("pseudopotentials", read_only=True).tag(sync=True)
    _positional_traits = ('files',)
    channel = optional_trait(tl.Unicode)
    css = optional_trait(tl.Unicode)
    energy_unit = optional_trait(tl.CaselessStrEnum, values=['Ry', 'eV'])
    files = optional_trait(tl.List)
    isovalue_percent = optional_trait(tl.Float)
    length_unit = optional_trait(tl.CaselessStrEnum, values=['Bohr', 'Å'])
    shape_idx = optional_trait(tl.Int, min=0)
    show_all_electron = optional_trait(tl.Bool)
    show_core = optional_trait(tl.Bool)
    view = optional_trait(tl.CaselessStrEnum, values=['cutoff', 'density', 'local', 'orbitals', 'projectors'])
