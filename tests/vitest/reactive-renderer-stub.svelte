<script lang="ts">
  // Recording stub for real matterviz components: verifies exact anywidget
  // renderer wiring (drive/writeback keys, scatter callbacks/event_id) without
  // mounting WebGL/SVG components. Declares interaction $bindables so tests can
  // simulate component-side mutations and assert model writeback. $bindable() has
  // no fallback, so absent keys (e.g. on scatter) remain undefined without
  // Svelte props_invalid_value; all other props land in rest (drive props + callbacks).
  import { register_stub } from './reactive-renderer-registry.ts'

  let {
    selected_sites = $bindable(),
    hovered_site_idx = $bindable(),
    current_step_idx = $bindable(),
    active_volume_id = $bindable(),
    display_mode = $bindable(),
    plot_type = $bindable(),
    distribution_property = $bindable(),
    slice_settings = $bindable(),
    zoom_root_id = $bindable(),
    controls_open = $bindable(),
    selected_series_idx = $bindable(),
    active_pane = $bindable(),
    data_inspector_open = $bindable(),
    selected_phase = $bindable(),
    pinned_composition = $bindable(),
    active_path_key = $bindable(),
    active_image_idx = $bindable(),
    fits = $bindable(),
    selection = $bindable(),
    isosurface_settings = $bindable(),
    log_conc = $bindable(),
    wulff_data = $bindable(),
    hover_info = $bindable(),
    mode = $bindable(),
    orientation = $bindable(),
    bins = $bindable(),
    normalize = $bindable(),
    supercell_scaling = $bindable(),
    atom_color_config = $bindable(),
    fps = $bindable(),
    coord_mode = $bindable(),
    energy_reference = $bindable(),
    show_spline = $bindable(),
    units = $bindable(),
    sigma = $bindable(),
    spin_mode = $bindable(),
    radiation = $bindable(),
    color_scale = $bindable(),
    show_values = $bindable(),
    symmetric = $bindable(),
    color_scheme = $bindable(),
    show_stable = $bindable(),
    show_unstable = $bindable(),
    show_hull_faces = $bindable(),
    color_mode = $bindable(),
    hovered_bond = $bindable(),
    ...rest
  }: Record<string, unknown> = $props()

  const write = (key: string, value: unknown): void => {
    if (key === `selected_sites`) selected_sites = value
    else if (key === `hovered_site_idx`) hovered_site_idx = value
    else if (key === `current_step_idx`) current_step_idx = value
    else if (key === `active_volume_id`) active_volume_id = value
    else if (key === `display_mode`) display_mode = value
    else if (key === `plot_type`) plot_type = value
    else if (key === `distribution_property`) distribution_property = value
    else if (key === `slice_settings`) slice_settings = value
    else if (key === `zoom_root_id`) zoom_root_id = value
    else if (key === `controls_open`) controls_open = value
    else if (key === `selected_series_idx`) selected_series_idx = value
    else if (key === `active_pane`) active_pane = value
    else if (key === `data_inspector_open`) data_inspector_open = value
    else if (key === `selected_phase`) selected_phase = value
    else if (key === `pinned_composition`) pinned_composition = value
    else if (key === `active_path_key`) active_path_key = value
    else if (key === `active_image_idx`) active_image_idx = value
    else if (key === `fits`) fits = value
    else if (key === `selection`) selection = value
    else if (key === `isosurface_settings`) isosurface_settings = value
    else if (key === `log_conc`) log_conc = value
    else if (key === `wulff_data`) wulff_data = value
    else if (key === `hover_info`) hover_info = value
    else if (key === `mode`) mode = value
    else if (key === `orientation`) orientation = value
    else if (key === `bins`) bins = value
    else if (key === `normalize`) normalize = value
    else if (key === `supercell_scaling`) supercell_scaling = value
    else if (key === `atom_color_config`) atom_color_config = value
    else if (key === `fps`) fps = value
    else if (key === `coord_mode`) coord_mode = value
    else if (key === `energy_reference`) energy_reference = value
    else if (key === `show_spline`) show_spline = value
    else if (key === `units`) units = value
    else if (key === `sigma`) sigma = value
    else if (key === `spin_mode`) spin_mode = value
    else if (key === `radiation`) radiation = value
    else if (key === `color_scale`) color_scale = value
    else if (key === `show_values`) show_values = value
    else if (key === `symmetric`) symmetric = value
    else if (key === `color_scheme`) color_scheme = value
    else if (key === `show_stable`) show_stable = value
    else if (key === `show_unstable`) show_unstable = value
    else if (key === `show_hull_faces`) show_hull_faces = value
    else if (key === `color_mode`) color_mode = value
    else if (key === `hovered_bond`) hovered_bond = value
    else throw new Error(`reactive-renderer-stub has no $bindable for '${key}'`)
  }
  const read = (): Record<string, unknown> => ({
    ...rest,
    selected_sites,
    hovered_site_idx,
    current_step_idx,
    active_volume_id,
    display_mode,
    plot_type,
    distribution_property,
    slice_settings,
    zoom_root_id,
    controls_open,
    selected_series_idx,
    active_pane,
    data_inspector_open,
    selected_phase,
    pinned_composition,
    active_path_key,
    active_image_idx,
    fits,
    selection,
    isosurface_settings,
    log_conc,
    wulff_data,
    hover_info,
    mode,
    orientation,
    bins,
    normalize,
    supercell_scaling,
    atom_color_config,
    fps,
    coord_mode,
    energy_reference,
    show_spline,
    units,
    sigma,
    spin_mode,
    radiation,
    color_scale,
    show_values,
    symmetric,
    color_scheme,
    show_stable,
    show_unstable,
    show_hull_faces,
    color_mode,
    hovered_bond,
  })
  register_stub({ read, write })
</script>
