"""A widget class per MatterViz component with the synced traits of its model
keys, generated from the bundle's widget-model-schema.json by
`uv run --no-project matterviz/widgets/_generate.py`. Don't edit (excluded
from ruff): components that need input conversion, defaults or validation
have a hand-written subclass in their own module.
"""

import traitlets as tl

from matterviz.widgets._traits import (
    JsonBool,
    JsonFloat,
    JsonInt,
    optional_trait,
)
from matterviz.widgets.base import MatterVizWidget

_COLOR_SCALE = ['interpolateBlues', 'interpolateBrBG', 'interpolateBuGn', 'interpolateBuPu', 'interpolateCividis', 'interpolateCool', 'interpolateCubehelixDefault', 'interpolateGnBu', 'interpolateGreens', 'interpolateGreys', 'interpolateInferno', 'interpolateMagma', 'interpolateOrRd', 'interpolateOranges', 'interpolatePRGn', 'interpolatePiYG', 'interpolatePlasma', 'interpolatePuBu', 'interpolatePuBuGn', 'interpolatePuOr', 'interpolatePuRd', 'interpolatePurples', 'interpolateRainbow', 'interpolateRdBu', 'interpolateRdGy', 'interpolateRdPu', 'interpolateRdYlBu', 'interpolateRdYlGn', 'interpolateReds', 'interpolateSinebow', 'interpolateSpectral', 'interpolateTurbo', 'interpolateViridis', 'interpolateWarm', 'interpolateYlGn', 'interpolateYlGnBu', 'interpolateYlOrBr', 'interpolateYlOrRd']


class StructureWidget(MatterVizWidget):
    """Synced traits of the structure widget."""

    widget_type = tl.Unicode("structure", read_only=True).tag(sync=True)
    _positional_traits = ('structure',)
    active_pane = optional_trait(tl.CaselessStrEnum, values=['controls', 'export', 'flight', 'info'])
    active_volume_id = optional_trait(tl.Unicode)
    atom_color_config = optional_trait(tl.Dict)
    atom_radius = optional_trait(tl.Float)
    auto_rotate = optional_trait(tl.Float)
    background_color = optional_trait(tl.Unicode)
    background_opacity = optional_trait(tl.Float)
    bond_color = optional_trait(tl.Unicode)
    bond_color_mode = optional_trait(tl.CaselessStrEnum, values=['custom', 'gradient', 'length', 'order', 'split'])
    bond_color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict(per_key_traits={'scheme': tl.CaselessStrEnum(_COLOR_SCALE)})])
    bond_thickness = optional_trait(tl.Float)
    bonding_strategy = optional_trait(tl.CaselessStrEnum, values=['electroneg_ratio', 'explicit_only', 'pair_cutoffs'])
    cell_edge_color = optional_trait(tl.Unicode)
    cell_edge_opacity = optional_trait(tl.Float)
    cell_edge_width = optional_trait(tl.Float)
    cell_surface_color = optional_trait(tl.Unicode)
    cell_surface_opacity = optional_trait(tl.Float)
    cell_type = optional_trait(tl.CaselessStrEnum, values=['conventional', 'original', 'primitive'])
    color_scheme = optional_trait(tl.CaselessStrEnum, values=['Alloy', 'Dark Mode', 'Jmol', 'Muted', 'Pastel', 'Vesta'])
    cutaway = optional_trait(tl.Dict)
    data_url = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    display_mode = optional_trait(tl.CaselessStrEnum, values=['slice', 'split', 'structure'])
    gizmo = optional_trait(tl.Union, trait_types=[JsonBool(), tl.Dict()])
    hidden_elements = optional_trait(tl.List)
    highlighted_sites = optional_trait(tl.List)
    hovered_site_idx = optional_trait(tl.Int, min=0)
    isosurface_settings = optional_trait(tl.Dict)
    png_dpi = optional_trait(tl.Float)
    same_size_atoms = optional_trait(tl.Bool)
    selected_sites = optional_trait(tl.List)
    show_atoms = optional_trait(tl.Bool)
    show_bonds = optional_trait(tl.CaselessStrEnum, values=['always', 'crystals', 'molecules', 'never'])
    show_cell_vectors = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_image_atoms = optional_trait(tl.Bool)
    show_site_indices = optional_trait(tl.Bool)
    show_site_labels = optional_trait(tl.Bool)
    slice_settings = optional_trait(tl.Dict)
    structure = optional_trait(tl.Dict)
    structure_string = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    style = optional_trait(tl.Unicode)
    supercell_scaling = optional_trait(tl.Unicode)
    vector_color = optional_trait(tl.Unicode)
    vector_configs = optional_trait(tl.Dict)
    vector_normalize = optional_trait(tl.Bool)
    vector_origin_gap = optional_trait(tl.Float)
    vector_scale = optional_trait(tl.Float)
    vector_scale_mode = optional_trait(tl.CaselessStrEnum, values=['auto', 'frame'])
    vector_uniform_thickness = optional_trait(tl.Bool)
    volumetric_data = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])


class TrajectoryWidget(MatterVizWidget):
    """Synced traits of the trajectory widget."""

    widget_type = tl.Unicode("trajectory", read_only=True).tag(sync=True)
    _positional_traits = ('trajectory',)
    active_pane = optional_trait(tl.CaselessStrEnum, values=['controls', 'export', 'flight', 'hotspots', 'info', 'msd', 'rdf', 'spectroscopy', 'structure-id', 'vacf'])
    atom_radius = optional_trait(tl.Float)
    atom_type_mapping = optional_trait(tl.Dict)
    auto_play = optional_trait(tl.Bool)
    auto_rotate = optional_trait(tl.Float)
    background_color = optional_trait(tl.Unicode)
    background_opacity = optional_trait(tl.Float)
    bond_color = optional_trait(tl.Unicode)
    bond_color_mode = optional_trait(tl.CaselessStrEnum, values=['custom', 'gradient', 'length', 'order', 'split'])
    bond_color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict(per_key_traits={'scheme': tl.CaselessStrEnum(_COLOR_SCALE)})])
    bond_thickness = optional_trait(tl.Float)
    bonding_strategy = optional_trait(tl.CaselessStrEnum, values=['electroneg_ratio', 'explicit_only', 'pair_cutoffs'])
    cell_edge_color = optional_trait(tl.Unicode)
    cell_edge_opacity = optional_trait(tl.Float)
    cell_edge_width = optional_trait(tl.Float)
    cell_surface_color = optional_trait(tl.Unicode)
    cell_surface_opacity = optional_trait(tl.Float)
    color_scheme = optional_trait(tl.CaselessStrEnum, values=['Alloy', 'Dark Mode', 'Jmol', 'Muted', 'Pastel', 'Vesta'])
    current_step_idx = optional_trait(tl.Int, min=0)
    cutaway = optional_trait(tl.Dict)
    data_inspector_open = optional_trait(tl.Bool)
    data_url = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    display_mode = optional_trait(tl.CaselessStrEnum, values=['auto', 'plot', 'structure', 'structure+plot'])
    distribution_property = optional_trait(tl.Unicode)
    fps = optional_trait(tl.Float)
    gizmo = optional_trait(tl.Union, trait_types=[JsonBool(), tl.Dict()])
    layout = optional_trait(tl.CaselessStrEnum, values=['auto', 'horizontal', 'vertical'])
    plot_type = optional_trait(tl.CaselessStrEnum, values=['distribution', 'time-series'])
    property_labels = optional_trait(tl.Dict)
    same_size_atoms = optional_trait(tl.Bool)
    show_atoms = optional_trait(tl.Bool)
    show_bonds = optional_trait(tl.CaselessStrEnum, values=['always', 'crystals', 'molecules', 'never'])
    show_cell_vectors = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_image_atoms = optional_trait(tl.Bool)
    show_site_indices = optional_trait(tl.Bool)
    show_site_labels = optional_trait(tl.Bool)
    step_labels = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.List()])
    style = optional_trait(tl.Unicode)
    trajectory = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    vector_color = optional_trait(tl.Unicode)
    vector_configs = optional_trait(tl.Dict)
    vector_normalize = optional_trait(tl.Bool)
    vector_origin_gap = optional_trait(tl.Float)
    vector_scale = optional_trait(tl.Float)
    vector_scale_mode = optional_trait(tl.CaselessStrEnum, values=['auto', 'frame'])
    vector_uniform_thickness = optional_trait(tl.Bool)


class ScatterPlotWidget(MatterVizWidget):
    """Synced traits of the scatter_plot widget."""

    widget_type = tl.Unicode("scatter_plot", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    active_point = optional_trait(tl.Dict)
    annotation = optional_trait(tl.Unicode)
    color_bar = optional_trait(tl.Dict, default_value={})
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict(per_key_traits={'scheme': tl.CaselessStrEnum(_COLOR_SCALE)})])
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    density_contours = optional_trait(tl.Union, trait_types=[JsonBool(), tl.Dict()])
    display = optional_trait(tl.Dict)
    error_bands = optional_trait(tl.List)
    fill_regions = optional_trait(tl.List)
    highlighted_ids = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    hover_config = optional_trait(tl.Dict)
    hovered_point = optional_trait(tl.Dict, read_only=True)
    label_placement_config = optional_trait(tl.Dict)
    legend = optional_trait(tl.Dict)
    line_tween = optional_trait(tl.Dict)
    marginals = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['cdf', 'histogram', 'kde', 'rug']), tl.Dict()])
    marker_renderer = optional_trait(tl.CaselessStrEnum, values=['auto', 'canvas', 'svg'])
    padding = optional_trait(tl.Dict)
    parity = optional_trait(tl.Dict)
    point_density = optional_trait(tl.Union, trait_types=[JsonBool(), tl.Dict()])
    point_tween = optional_trait(tl.Dict)
    range_padding = optional_trait(tl.Float)
    ref_lines = optional_trait(tl.List)
    selected_point = optional_trait(tl.Dict)
    series = optional_trait(tl.List)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    size_legend = optional_trait(tl.Dict, default_value={})
    size_scale = optional_trait(tl.Dict)
    style = optional_trait(tl.Unicode)
    styles = optional_trait(tl.Dict)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    x2_axis = optional_trait(tl.Dict)
    x2_range = optional_trait(tl.List)
    x_axis = optional_trait(tl.Dict)
    x_range = optional_trait(tl.List)
    y2_axis = optional_trait(tl.Dict)
    y2_range = optional_trait(tl.List)
    y_axis = optional_trait(tl.Dict)
    y_range = optional_trait(tl.List)


class ScatterPlot3dWidget(MatterVizWidget):
    """Synced traits of the scatter_plot_3d widget."""

    widget_type = tl.Unicode("scatter_plot_3d", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    camera_projection = optional_trait(tl.CaselessStrEnum, values=['orthographic', 'perspective'])
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict(per_key_traits={'scheme': tl.CaselessStrEnum(_COLOR_SCALE)})])
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    display = optional_trait(tl.Dict)
    legend = optional_trait(tl.Dict)
    point_tween = optional_trait(tl.Dict)
    ref_lines = optional_trait(tl.List)
    ref_planes = optional_trait(tl.List)
    series = optional_trait(tl.List)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    size_scale = optional_trait(tl.Dict)
    style = optional_trait(tl.Unicode)
    styles = optional_trait(tl.Dict)
    surfaces = optional_trait(tl.List)
    x_axis = optional_trait(tl.Dict)
    y_axis = optional_trait(tl.Dict)
    z_axis = optional_trait(tl.Dict)


class BinnedScatterPlotWidget(MatterVizWidget):
    """Synced traits of the binned_scatter_plot widget."""

    widget_type = tl.Unicode("binned_scatter_plot", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    annotation = optional_trait(tl.Unicode)
    color_bar = optional_trait(tl.Dict, default_value={})
    density = optional_trait(tl.Dict)
    marginals = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['cdf', 'histogram', 'kde', 'rug']), tl.Dict()])
    overlays = optional_trait(tl.Dict)
    padding = optional_trait(tl.Dict)
    parity = optional_trait(tl.Dict)
    point_labels = optional_trait(tl.Dict)
    range_padding = optional_trait(tl.Float)
    render_mode = optional_trait(tl.CaselessStrEnum, values=['density', 'points'])
    selected_point_id = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.Unicode()])
    series = optional_trait(tl.List)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    size_scale = optional_trait(tl.Dict)
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    x_axis = optional_trait(tl.Dict)
    x_range = optional_trait(tl.List)
    y_axis = optional_trait(tl.Dict)
    y_range = optional_trait(tl.List)


class BarPlotWidget(MatterVizWidget):
    """Synced traits of the bar_plot widget."""

    widget_type = tl.Unicode("bar_plot", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    bar = optional_trait(tl.Dict)
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict(per_key_traits={'scheme': tl.CaselessStrEnum(_COLOR_SCALE)})])
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    display = optional_trait(tl.Dict)
    legend = optional_trait(tl.Dict)
    line = optional_trait(tl.Dict)
    mode = optional_trait(tl.CaselessStrEnum, values=['grouped', 'overlay', 'stacked'])
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    padding = optional_trait(tl.Dict)
    range_padding = optional_trait(tl.Float)
    ref_lines = optional_trait(tl.List)
    series = optional_trait(tl.List)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    size_scale = optional_trait(tl.Dict)
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    x2_axis = optional_trait(tl.Dict)
    x2_range = optional_trait(tl.List)
    x_axis = optional_trait(tl.Dict)
    x_range = optional_trait(tl.List)
    y2_axis = optional_trait(tl.Dict)
    y2_range = optional_trait(tl.List)
    y_axis = optional_trait(tl.Dict)
    y_range = optional_trait(tl.List)


class HistogramWidget(MatterVizWidget):
    """Synced traits of the histogram widget."""

    widget_type = tl.Unicode("histogram", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    bar = optional_trait(tl.Dict)
    bins = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.List()])
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    display = optional_trait(tl.Dict)
    legend = optional_trait(tl.Dict)
    marginals = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['cdf', 'histogram', 'kde', 'rug']), tl.Dict()])
    mode = optional_trait(tl.CaselessStrEnum, values=['overlay', 'single'])
    normalize = optional_trait(tl.CaselessStrEnum, values=['count', 'density', 'probability'])
    padding = optional_trait(tl.Dict)
    range_padding = optional_trait(tl.Float)
    ref_lines = optional_trait(tl.List)
    selected_series_idx = optional_trait(tl.Int, min=0)
    series = optional_trait(tl.List)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    x2_axis = optional_trait(tl.Dict)
    x2_range = optional_trait(tl.List)
    x_axis = optional_trait(tl.Dict)
    x_range = optional_trait(tl.List)
    y2_axis = optional_trait(tl.Dict)
    y2_range = optional_trait(tl.List)
    y_axis = optional_trait(tl.Dict)
    y_range = optional_trait(tl.List)


class CompositionWidget(MatterVizWidget):
    """Synced traits of the composition widget."""

    widget_type = tl.Unicode("composition", read_only=True).tag(sync=True)
    _positional_traits = ('composition',)
    color_scheme = optional_trait(tl.CaselessStrEnum, values=['Alloy', 'Dark Mode', 'Jmol', 'Muted', 'Pastel', 'Vesta'])
    composition = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    mode = optional_trait(tl.CaselessStrEnum, values=['bar', 'bubble', 'pie'])
    patterns = optional_trait(tl.Dict)
    show_percentages = optional_trait(tl.Bool)
    style = optional_trait(tl.Unicode)


class ConvexHullWidget(MatterVizWidget):
    """Synced traits of the convex_hull widget."""

    widget_type = tl.Unicode("convex_hull", read_only=True).tag(sync=True)
    _positional_traits = ('entries',)
    color_mode = optional_trait(tl.CaselessStrEnum, values=['energy', 'stability'])
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict(per_key_traits={'scheme': tl.CaselessStrEnum(_COLOR_SCALE)})])
    entries = optional_trait(tl.List)
    hull_face_opacity = optional_trait(tl.Float)
    max_hull_dist_show_labels = optional_trait(tl.Float)
    max_hull_dist_show_phases = optional_trait(tl.Float)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_hull_faces = optional_trait(tl.Bool)
    show_stable = optional_trait(tl.Bool)
    show_stable_labels = optional_trait(tl.Bool)
    show_unstable = optional_trait(tl.Bool)
    show_unstable_labels = optional_trait(tl.Bool)
    style = optional_trait(tl.Unicode)
    temperature = optional_trait(tl.Float)
    x_axis = optional_trait(tl.Dict)
    y_axis = optional_trait(tl.Dict)


class BandStructureWidget(MatterVizWidget):
    """Synced traits of the band_structure widget."""

    widget_type = tl.Unicode("band_structure", read_only=True).tag(sync=True)
    _positional_traits = ('band_structs',)
    band_structs = optional_trait(tl.Dict)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    display = optional_trait(tl.Dict)
    fermi_level = optional_trait(tl.Float)
    legend = optional_trait(tl.Dict)
    padding = optional_trait(tl.Dict)
    reference_frequency = optional_trait(tl.Float)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    units = optional_trait(tl.CaselessStrEnum, values=['Ha', 'THz', 'cm^-1', 'eV', 'meV'])
    x_axis = optional_trait(tl.Dict)
    y_axis = optional_trait(tl.Dict)


class DosWidget(MatterVizWidget):
    """Synced traits of the dos widget."""

    widget_type = tl.Unicode("dos", read_only=True).tag(sync=True)
    _positional_traits = ('doses',)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    display = optional_trait(tl.Dict)
    doses = optional_trait(tl.Dict)
    fermi_level = optional_trait(tl.Float)
    legend = optional_trait(tl.Dict)
    normalize = optional_trait(tl.CaselessStrEnum, values=['integral', 'max', 'sum'])
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    padding = optional_trait(tl.Dict)
    project = optional_trait(tl.CaselessStrEnum, values=['element', 'site'])
    reference_frequency = optional_trait(tl.Float)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    sigma = optional_trait(tl.Float)
    spin_mode = optional_trait(tl.CaselessStrEnum, values=['down_only', 'mirror', 'overlay', 'up_only'])
    stack = optional_trait(tl.Bool)
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    units = optional_trait(tl.CaselessStrEnum, values=['Ha', 'THz', 'cm^-1', 'eV', 'meV'])
    x_axis = optional_trait(tl.Dict)
    y_axis = optional_trait(tl.Dict)


class BandsAndDosWidget(MatterVizWidget):
    """Synced traits of the bands_and_dos widget."""

    widget_type = tl.Unicode("bands_and_dos", read_only=True).tag(sync=True)
    _positional_traits = ('band_structs', 'doses', 'structure')
    band_structs = optional_trait(tl.Dict)
    bz_props = optional_trait(tl.Dict)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    doses = optional_trait(tl.Dict)
    fermi_level = optional_trait(tl.Float)
    normalize = optional_trait(tl.CaselessStrEnum, values=['integral', 'max', 'sum'])
    project = optional_trait(tl.CaselessStrEnum, values=['element', 'site'])
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    sigma = optional_trait(tl.Float)
    spin_mode = optional_trait(tl.CaselessStrEnum, values=['down_only', 'mirror', 'overlay', 'up_only'])
    stack = optional_trait(tl.Bool)
    structure = optional_trait(tl.Dict)
    style = optional_trait(tl.Unicode)


class FermiSurfaceWidget(MatterVizWidget):
    """Synced traits of the fermi_surface widget."""

    widget_type = tl.Unicode("fermi_surface", read_only=True).tag(sync=True)
    _positional_traits = ('fermi_data', 'band_data')
    band_data = optional_trait(tl.Dict)
    bz_opacity = optional_trait(tl.Float)
    camera_projection = optional_trait(tl.CaselessStrEnum, values=['orthographic', 'perspective'])
    color_bar = optional_trait(tl.Dict, default_value={})
    color_property = optional_trait(tl.CaselessStrEnum, values=['band', 'property', 'spin'])
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict(per_key_traits={'scheme': tl.CaselessStrEnum(_COLOR_SCALE)})])
    custom_property_label = optional_trait(tl.Unicode)
    fermi_data = optional_trait(tl.Dict)
    mu = optional_trait(tl.Float)
    property_name = optional_trait(tl.Unicode)
    representation = optional_trait(tl.CaselessStrEnum, values=['solid', 'transparent', 'wireframe'])
    show_bz = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_vectors = optional_trait(tl.Bool)
    style = optional_trait(tl.Unicode)
    surface_opacity = optional_trait(tl.Float)


class BrillouinZoneWidget(MatterVizWidget):
    """Synced traits of the brillouin_zone widget."""

    widget_type = tl.Unicode("brillouin_zone", read_only=True).tag(sync=True)
    _positional_traits = ('structure', 'bz_data')
    bz_data = optional_trait(tl.Dict)
    camera_projection = optional_trait(tl.CaselessStrEnum, values=['orthographic', 'perspective'])
    default_k_path = optional_trait(tl.Bool)
    edge_color = optional_trait(tl.Unicode)
    edge_width = optional_trait(tl.Float)
    ibz_color = optional_trait(tl.Unicode)
    ibz_opacity = optional_trait(tl.Float)
    k_path = optional_trait(tl.Dict)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_ibz = optional_trait(tl.Bool)
    show_vectors = optional_trait(tl.Bool)
    structure = optional_trait(tl.Dict)
    style = optional_trait(tl.Unicode)
    surface_color = optional_trait(tl.Unicode)
    surface_opacity = optional_trait(tl.Float)


class PhaseDiagramWidget(MatterVizWidget):
    """Isobaric binary phase diagram: temperature-composition regions, boundaries and
    special points (eutectic, peritectic, ...). data is a MatterViz
    binary-phase-diagram/2 dict. Not for pymatgen's PhaseDiagram, which is a convex hull
    (convex_hull).
    """

    widget_type = tl.Unicode("phase_diagram", read_only=True).tag(sync=True)
    _positional_traits = ('data',)
    data = optional_trait(tl.Dict)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    style = optional_trait(tl.Unicode)


class XrdWidget(MatterVizWidget):
    """Synced traits of the xrd widget."""

    widget_type = tl.Unicode("xrd", read_only=True).tag(sync=True)
    _positional_traits = ('patterns',)
    annotate_peaks = optional_trait(tl.Float)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    display = optional_trait(tl.Dict)
    hkl_format = optional_trait(tl.CaselessStrEnum, values=['compact', 'full'])
    legend = optional_trait(tl.Dict)
    padding = optional_trait(tl.Dict)
    patterns = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    peak_width = optional_trait(tl.Float)
    radiation = optional_trait(tl.CaselessStrEnum, values=['electron', 'neutron', 'xray'])
    show_angles = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    structures = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    wavelength = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.CaselessStrEnum(values=['AgKa', 'AgKa1', 'AgKa2', 'AgKb1', 'CoKa', 'CoKa1', 'CoKa2', 'CoKb1', 'CrKa', 'CrKa1', 'CrKa2', 'CrKb1', 'CuKa', 'CuKa1', 'CuKa2', 'CuKb1', 'FeKa', 'FeKa1', 'FeKa2', 'FeKb1', 'MoKa', 'MoKa1', 'MoKa2', 'MoKb1']), tl.List()])
    x_axis = optional_trait(tl.Dict)
    y_axis = optional_trait(tl.Dict)


class PeriodicTableWidget(MatterVizWidget):
    """Synced traits of the periodic_table widget."""

    widget_type = tl.Unicode("periodic_table", read_only=True).tag(sync=True)
    _positional_traits = ('heatmap_values',)
    active_elements = optional_trait(tl.List)
    color_bar = optional_trait(tl.Dict, default_value={})
    color_overrides = optional_trait(tl.Dict)
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict(per_key_traits={'scheme': tl.CaselessStrEnum(_COLOR_SCALE)})])
    gap = optional_trait(tl.Unicode)
    heatmap_values = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    labels = optional_trait(tl.Dict)
    missing = optional_trait(tl.Dict)
    split_layout = optional_trait(tl.CaselessStrEnum, values=['diagonal', 'horizontal', 'quadrant', 'triangular', 'vertical'])
    style = optional_trait(tl.Unicode)
    tile_plot_config = optional_trait(tl.Dict)
    tile_plots = optional_trait(tl.Dict)
    tile_props = optional_trait(tl.Dict)


class RdfPlotWidget(MatterVizWidget):
    """Synced traits of the rdf_plot widget."""

    widget_type = tl.Unicode("rdf_plot", read_only=True).tag(sync=True)
    _positional_traits = ('structures',)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    cutoff = optional_trait(tl.Float)
    display = optional_trait(tl.Dict)
    legend = optional_trait(tl.Dict)
    mode = optional_trait(tl.CaselessStrEnum, values=['element_pairs', 'full'])
    n_bins = optional_trait(tl.Int, min=1)
    padding = optional_trait(tl.Dict)
    patterns = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    show_reference_line = optional_trait(tl.Bool)
    structures = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    x_axis = optional_trait(tl.Dict)
    y_axis = optional_trait(tl.Dict)


class CoordinationBarPlotWidget(MatterVizWidget):
    """Synced traits of the coordination_bar_plot widget."""

    widget_type = tl.Unicode("coordination_bar_plot", read_only=True).tag(sync=True)
    _positional_traits = ('structures',)
    annotate_bars = optional_trait(tl.Bool)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    coordination_nums = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    display = optional_trait(tl.Dict)
    element_colors = optional_trait(tl.Dict)
    legend = optional_trait(tl.Dict)
    mode = optional_trait(tl.CaselessStrEnum, values=['grouped', 'overlay', 'stacked'])
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    padding = optional_trait(tl.Dict)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    split_mode = optional_trait(tl.CaselessStrEnum, values=['by_element', 'by_structure', 'none'])
    strategy = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.CaselessStrEnum(values=['electroneg_ratio', 'explicit_only', 'pair_cutoffs'])])
    structures = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    x_axis = optional_trait(tl.Dict)
    y_axis = optional_trait(tl.Dict)


class CoordinationCutoffPlotWidget(MatterVizWidget):
    """Synced traits of the coordination_cutoff_plot widget."""

    widget_type = tl.Unicode("coordination_cutoff_plot", read_only=True).tag(sync=True)
    _positional_traits = ('structures',)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    cutoff_range = optional_trait(tl.List)
    display = optional_trait(tl.Dict)
    element_colors = optional_trait(tl.Dict)
    legend = optional_trait(tl.Dict)
    n_points = optional_trait(tl.Int, min=1)
    padding = optional_trait(tl.Dict)
    pbc = optional_trait(tl.List)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    structures = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    x_axis = optional_trait(tl.Dict)
    y_axis = optional_trait(tl.Dict)


class HeatmapMatrixWidget(MatterVizWidget):
    """Synced traits of the heatmap_matrix widget."""

    widget_type = tl.Unicode("heatmap_matrix", read_only=True).tag(sync=True)
    _positional_traits = ('x_items', 'y_items', 'values')
    color_bar = optional_trait(tl.Dict, default_value={})
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict(per_key_traits={'scheme': tl.CaselessStrEnum(_COLOR_SCALE)})])
    controls_open = optional_trait(tl.Bool)
    gap = optional_trait(tl.Unicode)
    hide_empty = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['compact', 'gaps'])])
    label_style = optional_trait(tl.Unicode)
    missing = optional_trait(tl.Dict)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_values = optional_trait(tl.Union, trait_types=[JsonBool(), tl.Unicode()])
    style = optional_trait(tl.Unicode)
    symmetric = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['lower', 'upper'])])
    tile_size = optional_trait(tl.Unicode)
    values = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    x_axis = optional_trait(tl.Dict)
    x_items = optional_trait(tl.List)
    x_order = optional_trait(tl.CaselessStrEnum, values=['key', 'label', 'sort_value'])
    y_axis = optional_trait(tl.Dict)
    y_items = optional_trait(tl.List)
    y_order = optional_trait(tl.CaselessStrEnum, values=['key', 'label', 'sort_value'])


class SpacegroupBarWidget(MatterVizWidget):
    """Synced traits of the spacegroup_bar widget."""

    widget_type = tl.Unicode("spacegroup_bar", read_only=True).tag(sync=True)
    _positional_traits = ('data',)
    data = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    show_counts = optional_trait(tl.Bool)
    show_legend = optional_trait(tl.Bool)
    structures = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    x_axis = optional_trait(tl.Dict)
    y_axis = optional_trait(tl.Dict)


class ChemPotDiagramWidget(MatterVizWidget):
    """Synced traits of the chem_pot_diagram widget."""

    widget_type = tl.Unicode("chem_pot_diagram", read_only=True).tag(sync=True)
    _positional_traits = ('entries',)
    config = optional_trait(tl.Dict)
    entries = optional_trait(tl.List)
    style = optional_trait(tl.Unicode)
    temperature = optional_trait(tl.Float)


class TreemapWidget(MatterVizWidget):
    """Synced traits of the treemap widget."""

    widget_type = tl.Unicode("treemap", read_only=True).tag(sync=True)
    _positional_traits = ('data',)
    chem_sys_counts = optional_trait(tl.List)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    data = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    export_filename = optional_trait(tl.Unicode)
    export_formats = optional_trait(tl.List)
    label_align = optional_trait(tl.CaselessStrEnum, values=['center', 'top-left'])
    label_fit = optional_trait(tl.CaselessStrEnum, values=['clip', 'hide', 'shrink'])
    label_max_font_size = optional_trait(tl.Float)
    label_min_font_size = optional_trait(tl.Float)
    label_text = optional_trait(tl.CaselessStrEnum, values=['label', 'label+parent-percent', 'label+percent', 'label+value', 'percent', 'value'])
    legend = optional_trait(tl.Dict)
    level_lighten = optional_trait(tl.Float)
    max_children = optional_trait(tl.Union, trait_types=[JsonInt(min=0), tl.List()])
    max_depth = optional_trait(tl.Int, min=0)
    min_fraction = optional_trait(tl.Float)
    other_label = optional_trait(tl.Unicode)
    padding = optional_trait(tl.Dict)
    padding_inner = optional_trait(tl.Float)
    padding_outer = optional_trait(tl.Float)
    padding_top = optional_trait(tl.Float)
    parent_label_font_size = optional_trait(tl.Float)
    show_breadcrumbs = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_labels = optional_trait(tl.Bool)
    show_legend = optional_trait(tl.Bool)
    sort = optional_trait(tl.CaselessStrEnum, values=['ascending', 'descending', 'none'])
    style = optional_trait(tl.Unicode)
    value_format = optional_trait(tl.Unicode)
    value_mode = optional_trait(tl.CaselessStrEnum, values=['leaf-sum', 'remainder', 'total'])
    zoom_on_click = optional_trait(tl.Bool)
    zoom_root_id = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.Unicode()])


class SunburstWidget(MatterVizWidget):
    """Synced traits of the sunburst widget."""

    widget_type = tl.Unicode("sunburst", read_only=True).tag(sync=True)
    _positional_traits = ('data',)
    chem_sys_counts = optional_trait(tl.List)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    data = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    export_filename = optional_trait(tl.Unicode)
    export_formats = optional_trait(tl.List)
    inner_radius = optional_trait(tl.Float)
    label_rotation = optional_trait(tl.CaselessStrEnum, values=['auto', 'horizontal', 'radial', 'tangential'])
    label_text = optional_trait(tl.CaselessStrEnum, values=['label', 'label+parent-percent', 'label+percent', 'label+value', 'percent', 'value'])
    legend = optional_trait(tl.Dict)
    level_lighten = optional_trait(tl.Float)
    max_children = optional_trait(tl.Union, trait_types=[JsonInt(min=0), tl.List()])
    max_depth = optional_trait(tl.Int, min=0)
    min_fraction = optional_trait(tl.Float)
    other_label = optional_trait(tl.Unicode)
    pad_angle = optional_trait(tl.Float)
    padding = optional_trait(tl.Dict)
    shape = optional_trait(tl.CaselessStrEnum, values=['icicle', 'sunburst'])
    show_breadcrumbs = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_labels = optional_trait(tl.Bool)
    show_legend = optional_trait(tl.Bool)
    sort = optional_trait(tl.CaselessStrEnum, values=['ascending', 'descending', 'none'])
    style = optional_trait(tl.Unicode)
    value_format = optional_trait(tl.Unicode)
    value_mode = optional_trait(tl.CaselessStrEnum, values=['leaf-sum', 'remainder', 'total'])
    zoom_on_click = optional_trait(tl.Bool)
    zoom_root_id = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.Unicode()])


class SpacegroupSunburstWidget(MatterVizWidget):
    """Synced traits of the spacegroup_sunburst widget."""

    widget_type = tl.Unicode("spacegroup_sunburst", read_only=True).tag(sync=True)
    _positional_traits = ('data',)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    data = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    export_filename = optional_trait(tl.Unicode)
    export_formats = optional_trait(tl.List)
    inner_radius = optional_trait(tl.Float)
    label_rotation = optional_trait(tl.CaselessStrEnum, values=['auto', 'horizontal', 'radial', 'tangential'])
    label_text = optional_trait(tl.CaselessStrEnum, values=['label', 'label+parent-percent', 'label+percent', 'label+value', 'percent', 'value'])
    legend = optional_trait(tl.Dict)
    level_lighten = optional_trait(tl.Float)
    max_children = optional_trait(tl.Union, trait_types=[JsonInt(min=0), tl.List()])
    max_depth = optional_trait(tl.Int, min=0)
    min_fraction = optional_trait(tl.Float)
    other_label = optional_trait(tl.Unicode)
    pad_angle = optional_trait(tl.Float)
    padding = optional_trait(tl.Dict)
    shape = optional_trait(tl.CaselessStrEnum, values=['icicle', 'sunburst'])
    show_breadcrumbs = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_labels = optional_trait(tl.Bool)
    show_legend = optional_trait(tl.Bool)
    sort = optional_trait(tl.CaselessStrEnum, values=['ascending', 'descending', 'none'])
    structures = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    style = optional_trait(tl.Unicode)
    value_format = optional_trait(tl.Unicode)
    value_mode = optional_trait(tl.CaselessStrEnum, values=['leaf-sum', 'remainder', 'total'])
    zoom_on_click = optional_trait(tl.Bool)
    zoom_root_id = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.Unicode()])


class SankeyWidget(MatterVizWidget):
    """Synced traits of the sankey widget."""

    widget_type = tl.Unicode("sankey", read_only=True).tag(sync=True)
    _positional_traits = ('data',)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    data = optional_trait(tl.Dict)
    iterations = optional_trait(tl.Int, min=0)
    label_text = optional_trait(tl.CaselessStrEnum, values=['label', 'label+percent', 'label+value', 'percent', 'value'])
    legend = optional_trait(tl.Dict)
    link_color_mode = optional_trait(tl.CaselessStrEnum, values=['gradient', 'source', 'static', 'target'])
    link_opacity = optional_trait(tl.Float)
    max_links = optional_trait(tl.Int, min=0)
    min_fraction = optional_trait(tl.Float)
    node_align = optional_trait(tl.CaselessStrEnum, values=['center', 'justify', 'left', 'right'])
    node_padding = optional_trait(tl.Float)
    node_width = optional_trait(tl.Float)
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    padding = optional_trait(tl.Dict)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    show_node_labels = optional_trait(tl.Bool)
    style = optional_trait(tl.Unicode)
    value_format = optional_trait(tl.Unicode)


class BoxPlotWidget(MatterVizWidget):
    """Synced traits of the box_plot widget."""

    widget_type = tl.Unicode("box_plot", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    bandwidth = optional_trait(tl.Union, trait_types=[JsonFloat(), tl.CaselessStrEnum(values=['scott', 'silverman'])])
    box = optional_trait(tl.Dict)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    display = optional_trait(tl.Dict)
    kde_clip = optional_trait(tl.List)
    kind = optional_trait(tl.CaselessStrEnum, values=['box', 'violin', 'violin+box'])
    legend = optional_trait(tl.Dict)
    median_style = optional_trait(tl.Dict)
    orientation = optional_trait(tl.CaselessStrEnum, values=['horizontal', 'vertical'])
    padding = optional_trait(tl.Dict)
    point_side = optional_trait(tl.CaselessStrEnum, values=['both', 'negative', 'positive'])
    points = optional_trait(tl.CaselessStrEnum, values=['none', 'strip', 'swarm'])
    range_padding = optional_trait(tl.Float)
    ref_lines = optional_trait(tl.List)
    sample_style = optional_trait(tl.Dict)
    series = optional_trait(tl.List)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    show_mean = optional_trait(tl.Bool)
    show_outliers = optional_trait(tl.Bool)
    show_value_labels = optional_trait(tl.Bool)
    side = optional_trait(tl.CaselessStrEnum, values=['both', 'negative', 'positive'])
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    value_label_format = optional_trait(tl.Unicode)
    value_label_stat = optional_trait(tl.CaselessStrEnum, values=['mean', 'median'])
    violin_style = optional_trait(tl.Dict)
    violin_width = optional_trait(tl.Float)
    whisker = optional_trait(tl.Dict)
    whisker_mode = optional_trait(tl.CaselessStrEnum, values=['minmax', 'percentile', 'std', 'tukey'])
    whisker_percentiles = optional_trait(tl.List)
    whisker_range = optional_trait(tl.Float)
    x2_axis = optional_trait(tl.Dict)
    x2_range = optional_trait(tl.List)
    x_axis = optional_trait(tl.Dict)
    x_range = optional_trait(tl.List)
    y2_axis = optional_trait(tl.Dict)
    y2_range = optional_trait(tl.List)
    y_axis = optional_trait(tl.Dict)
    y_range = optional_trait(tl.List)


class TernaryPlotWidget(MatterVizWidget):
    """Plot points on a ternary triangle. Each series dict has points, a list of [a, b,
    c] amounts normalized to fractions, plus optional label, color, markers and
    color_values. labels names the three corners.
    """

    widget_type = tl.Unicode("ternary_plot", read_only=True).tag(sync=True)
    _positional_traits = ('series',)
    color_bar = optional_trait(tl.Dict, default_value={})
    color_scale = optional_trait(tl.Union, trait_types=[tl.CaselessStrEnum(values=_COLOR_SCALE), tl.Dict(per_key_traits={'scheme': tl.CaselessStrEnum(_COLOR_SCALE)})])
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    grid_step = optional_trait(tl.Float)
    labels = optional_trait(tl.List)
    legend = optional_trait(tl.Dict)
    padding = optional_trait(tl.Dict)
    series = optional_trait(tl.List)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_grid = optional_trait(tl.Bool)
    show_legend = optional_trait(tl.Bool)
    show_ticks = optional_trait(tl.Bool)
    style = optional_trait(tl.Unicode)
    tick_format = optional_trait(tl.Unicode)


class TernaryPhaseDiagramWidget(MatterVizWidget):
    """Synced traits of the ternary_phase_diagram widget."""

    widget_type = tl.Unicode("ternary_phase_diagram", read_only=True).tag(sync=True)
    _positional_traits = ('entries',)
    display = optional_trait(tl.Dict)
    entries = optional_trait(tl.List)
    free_energy_mode = optional_trait(tl.CaselessStrEnum, values=['auto', 'sisso', 'static', 'tabulated'])
    gas_enabled = optional_trait(tl.Bool)
    gas_pressures = optional_trait(tl.Dict)
    n_samples = optional_trait(tl.Int, min=1)
    options = optional_trait(tl.Dict)
    pinned_composition = optional_trait(tl.List)
    selected_phase = optional_trait(tl.Float)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    style = optional_trait(tl.Unicode)
    t_range = optional_trait(tl.List)
    temperature = optional_trait(tl.Float)
    title = optional_trait(tl.Unicode)


class NebPlotWidget(MatterVizWidget):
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
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    coord_mode = optional_trait(tl.CaselessStrEnum, values=['arc_length', 'image_index'])
    coord_options = optional_trait(tl.Dict)
    display = optional_trait(tl.Dict)
    energy_reference = optional_trait(tl.CaselessStrEnum, values=['absolute', 'initial'])
    legend = optional_trait(tl.Dict)
    padding = optional_trait(tl.Dict)
    paths = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    show_spline = optional_trait(tl.Bool)
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    x_axis = optional_trait(tl.Dict)
    y_axis = optional_trait(tl.Dict)


class EosPlotWidget(MatterVizWidget):
    """Fit and plot an equation of state through an energy-volume scan. volumes (Å³) and
    energies (eV) are the scan, fitted in the browser with each of kinds (default
    Birch-Murnaghan). The read-only fits holds the fitted E0, V0, B0, B0' and RMSE per
    kind.
    """

    widget_type = tl.Unicode("eos_plot", read_only=True).tag(sync=True)
    _positional_traits = ('volumes', 'energies')
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    data_label = optional_trait(tl.Unicode)
    display = optional_trait(tl.Dict)
    energies = optional_trait(tl.List)
    fits = optional_trait(tl.List, read_only=True)
    kinds = optional_trait(tl.List)
    legend = optional_trait(tl.Dict)
    padding = optional_trait(tl.Dict)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_fit_params = optional_trait(tl.Bool)
    show_legend = optional_trait(tl.Bool)
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    volumes = optional_trait(tl.List)
    x_axis = optional_trait(tl.Dict)
    y_axis = optional_trait(tl.Dict)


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
    fps = optional_trait(tl.Float)
    mode_values = optional_trait(tl.Dict)
    n_frames = optional_trait(tl.Int, min=1)
    pane_ratio = optional_trait(tl.Float)
    phonons = optional_trait(tl.Dict)
    selection = optional_trait(tl.Dict)
    show_bz_inset = optional_trait(tl.Bool)
    show_vectors = optional_trait(tl.Bool)
    spectrum_kind = optional_trait(tl.CaselessStrEnum, values=['ir', 'raman'])
    style = optional_trait(tl.Unicode)
    supercell = optional_trait(tl.List)
    vector_color = optional_trait(tl.Unicode)
    vector_thickness = optional_trait(tl.Float)


class PourbaixDiagramWidget(MatterVizWidget):
    """Synced traits of the pourbaix_diagram widget."""

    widget_type = tl.Unicode("pourbaix_diagram", read_only=True).tag(sync=True)
    _positional_traits = ('entries',)
    composition = optional_trait(tl.Dict)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    element_log_conc = optional_trait(tl.Dict)
    entries = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    heatmap_formula = optional_trait(tl.Unicode)
    hover_info = optional_trait(tl.Dict, read_only=True)
    log_conc = optional_trait(tl.Float)
    ph_range = optional_trait(tl.List)
    potential_range = optional_trait(tl.List)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_labels = optional_trait(tl.Bool)
    show_water_lines = optional_trait(tl.Bool)
    style = optional_trait(tl.Unicode)
    temperature = optional_trait(tl.Float)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    water_energy = optional_trait(tl.Float)


class StructureDiffWidget(MatterVizWidget):
    """Synced traits of the structure_diff widget."""

    widget_type = tl.Unicode("structure_diff", read_only=True).tag(sync=True)
    _positional_traits = ('reference', 'target')
    arrow_scale = optional_trait(tl.Float)
    hovered_site_idx = optional_trait(tl.Int, min=0)
    matching = optional_trait(tl.CaselessStrEnum, values=['auto', 'index', 'nearest'])
    reference = optional_trait(tl.Dict)
    remove_drift = optional_trait(tl.Bool)
    show_arrows = optional_trait(tl.Bool)
    show_ghost = optional_trait(tl.Bool)
    structure_props = optional_trait(tl.Dict)
    style = optional_trait(tl.Unicode)
    target = optional_trait(tl.Dict)


class CohpWidget(MatterVizWidget):
    """Synced traits of the cohp widget."""

    widget_type = tl.Unicode("cohp", read_only=True).tag(sync=True)
    _positional_traits = ('lobster_files',)
    bonds = optional_trait(tl.List)
    controls_open = optional_trait(tl.Bool)
    controls_pane_props = optional_trait(tl.Dict)
    controls_toggle_props = optional_trait(tl.Dict)
    display = optional_trait(tl.Dict)
    dos_props = optional_trait(tl.Dict)
    highlighted_bonds = optional_trait(tl.List)
    hovered_bond = optional_trait(tl.Unicode, read_only=True)
    kind = optional_trait(tl.CaselessStrEnum, values=['COBI', 'COHP', 'COOP'])
    legend = optional_trait(tl.Dict)
    lobster_files = optional_trait(tl.Dict)
    padding = optional_trait(tl.Dict)
    shift_to_fermi = optional_trait(tl.Bool)
    show_average = optional_trait(tl.Bool)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_integrated = optional_trait(tl.Bool)
    spin_mode = optional_trait(tl.CaselessStrEnum, values=['down_only', 'overlay', 'sum', 'up_only'])
    style = optional_trait(tl.Unicode)
    title = optional_trait(tl.Union, trait_types=[tl.Unicode(), tl.Dict()])
    x_axis = optional_trait(tl.Dict)
    y_axis = optional_trait(tl.Dict)


class WulffShapeWidget(MatterVizWidget):
    """Synced traits of the wulff_shape widget."""

    widget_type = tl.Unicode("wulff_shape", read_only=True).tag(sync=True)
    _positional_traits = ('facets',)
    camera_projection = optional_trait(tl.CaselessStrEnum, values=['orthographic', 'perspective'])
    delta_mu = optional_trait(tl.Float)
    edge_color = optional_trait(tl.Unicode)
    edge_width = optional_trait(tl.Float)
    facets = optional_trait(tl.Union, trait_types=[tl.Dict(), tl.List()])
    lattice = optional_trait(tl.List)
    show_controls = optional_trait(tl.Union, trait_types=[JsonBool(), tl.CaselessStrEnum(values=['always', 'hover', 'never']), tl.Dict(per_key_traits={'mode': tl.CaselessStrEnum(['always', 'hover', 'never'])})])
    show_legend = optional_trait(tl.Bool)
    show_vectors = optional_trait(tl.Bool)
    structure = optional_trait(tl.Dict)
    style = optional_trait(tl.Unicode)
    surface_opacity = optional_trait(tl.Float)
    wulff_data = optional_trait(tl.Dict, read_only=True)
