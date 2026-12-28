<script
  lang="ts"
  generics="Metadata extends Record<string, unknown> = Record<string, unknown>">
  import { label_to_text } from 'svelte-widgets/utils'
  import { plot_color } from '#lib/colors/index.ts'
  import ChartShell from '#lib/plot/core/components/ChartShell.svelte'
  import ColorBar from '#lib/plot/core/components/ColorBar.svelte'
  import PlotLegend from '#lib/plot/core/components/PlotLegend.svelte'
  import { build_legend_items, shown_point_style } from '#lib/plot/core/data-transform.ts'
  import { chain_callbacks, resolve_axis_range } from '#lib/plot/core/interactions.ts'
  import type {
    AxisConfig3D,
    BasePlotProps,
    CameraProjection3D,
    ColorScale,
    DataSeries3D,
    InternalPoint3D,
    LegendConfig,
    Scatter3DHandlerEvent,
    Surface3DConfig,
  } from '#lib/plot/core/types.ts'
  import { assert_series_lengths, SCALE_DEFAULTS } from '#lib/plot/core/types.ts'
  import { Canvas } from '@threlte/core'
  import { onMount, type ComponentProps, type Snippet } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'
  import {
    auto_scale_range,
    collect_series_extent,
    resolve_color_scale,
    to_color_scale_config,
  } from '#lib/plot/core/scales.ts'
  import {
    create_legend_visibility,
    resolve_legend_visibility,
  } from '#lib/plot/core/utils/series-visibility.ts'
  import {
    create_renderer,
    key_walk_root,
    wheel_zoom_gate,
    webgpu_available,
  } from '#lib/scene/index.ts'
  import ScatterPlot3DControls, {
    DISPLAY_DEFAULTS_3D,
  } from '#lib/plot/scatter-3d/ScatterPlot3DControls.svelte'
  import ScatterPlot3DScene from '#lib/plot/scatter-3d/ScatterPlot3DScene.svelte'
  import { reset_scene_cameras } from '#lib/scene/camera-reset.ts'
  import { viewer_keys } from 'svelte-widgets/attachments'
  import { figure_sources } from 'svelte-widgets/export'
  import { series_to_csv_rows, table_sources } from '#lib/plot/core/utils/chart-export.ts'
  import { get_3d_auto_ranges, sample_surface } from './scene-coords.ts'

  type SceneProps = ComponentProps<typeof ScatterPlot3DScene<Metadata>>

  let {
    // Data props
    series: series_in = [],
    hidden_series = $bindable(),
    surfaces = [],
    ref_lines = [],
    ref_planes = [],
    x_axis = $bindable({}),
    y_axis = $bindable({}),
    z_axis = $bindable({}),
    display = $bindable({}),
    styles = {},
    // Color and size scaling
    color_scale = SCALE_DEFAULTS.color,
    color_bar = {},
    size_scale = SCALE_DEFAULTS.size_3d,
    legend = {},
    show_legend,
    // Camera settings
    camera_position = $bindable([8, 8, 8]),
    camera_projection = $bindable(`perspective` as CameraProjection3D),
    auto_rotate = $bindable(0),
    rotation_damping = 0,
    fov = 50,
    min_zoom = 0.1,
    max_zoom = 100,
    rotate_speed = 1,
    zoom_speed = 2,
    pan_speed = 2,
    ambient_light = 0.6,
    directional_light = 0.8,
    sphere_segments,
    point_tween,
    gizmo = true,
    // Controls
    show_controls,
    controls_open = $bindable(false),
    controls_toggle_props,
    controls_pane_props,
    hovered = $bindable(false),
    tooltip_point = $bindable(null),
    on_point_click,
    on_point_hover,
    fullscreen = $bindable(false),
    // Binding refs
    wrapper = $bindable(),
    scene = $bindable(),
    camera = $bindable(),
    orbit_controls = $bindable(),
    // Snippets
    tooltip,
    children,
    header_controls,
    controls_extra,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `children`> & {
    // Bindable legend choices, keyed by each series' legend_id ?? id ?? array index
    hidden_series?: readonly (string | number)[]
    // Point series with parallel x, y and z arrays and optional per-point color, size and style
    series?: readonly DataSeries3D<Metadata>[]
    // X axis label, tick format, ticks and fixed range (linear scale only)
    x_axis?: AxisConfig3D
    // Y axis label, tick format, ticks and fixed range (linear scale only)
    y_axis?: AxisConfig3D
    // Z axis (vertical on screen) label, tick format, ticks and fixed range (linear scale only)
    z_axis?: AxisConfig3D
    color_scale?: ColorScale
    // Props for the color bar shown when series carry color values; null hides it
    color_bar?: ComponentProps<typeof ColorBar> | null
    // Legend placement and styling; null hides it
    legend?: LegendConfig | null
    // Forces the legend on or off; unset shows it when there is more than one series
    show_legend?: boolean
    // The point currently hovered or focused, null when none
    tooltip_point?: InternalPoint3D<Metadata> | null
    // The outer container element
    wrapper?: HTMLDivElement
    // Rendered over the 3D canvas, receives its measured size
    children?: Snippet<[{ height: number; width: number; fullscreen: boolean }]>
    // Extra header buttons rendered next to the built-in fullscreen and controls toggles
    header_controls?: Snippet<[{ height: number; width: number; fullscreen: boolean }]>
    // Snippet rendered at the end of the settings pane
    controls_extra?: Snippet
  } & Omit<
      SceneProps,
      | `series`
      | `ranges`
      | `x_axis`
      | `y_axis`
      | `z_axis`
      | `color_scale_fn`
      | `hovered_point`
      | `tooltip_portal`
      | `width`
      | `height`
    > &
    Omit<BasePlotProps, `padding` | `children`> = $props()
  // own element: an unbound `wrapper` prop resets whenever a parent's spread props re-evaluate
  let root = $state<HTMLDivElement>()

  // Legend choices are separate from immutable series data.
  const legend_vis = create_legend_visibility(
    () => series,
    () => hidden_series,
    (next) => (hidden_series = next),
  )
  let series: DataSeries3D<Metadata>[] = $derived(legend_vis.resolve(series_in))

  let [width, height] = $state([0, 0])

  let mounted = $state(false) // avoids SSR/hydration mismatch with Canvas
  onMount(() => (mounted = true))

  // Points are built inside the Canvas scene, so fail fast on misaligned arrays out here
  $effect.pre(() => series.forEach(assert_series_lengths))
  // The scene maps every axis linearly; a log axis from an untyped caller (JSON, Python)
  // would otherwise draw silently linear
  $effect.pre(() => {
    const scale_types = [x_axis, y_axis, z_axis].map((axis): unknown => axis.scale_type)
    if (scale_types.some((scale_type) => (scale_type ?? `linear`) !== `linear`)) {
      const got = JSON.stringify(scale_types)
      throw new Error(`ScatterPlot3D axes are linear, got scale_type ${got}`)
    }
  })

  const axis_defaults = { format: `.3~g` }
  let resolved_x_axis = $derived({ label: `X`, ...axis_defaults, ...x_axis })
  let resolved_y_axis = $derived({ label: `Y`, ...axis_defaults, ...y_axis })
  let resolved_z_axis = $derived({ label: `Z`, ...axis_defaults, ...z_axis })
  let resolved_display = $derived({ ...DISPLAY_DEFAULTS_3D, ...display })
  // Bounds come from the very vertices Surface3D draws. A grid surface without its own x/y
  // range spans the plot's, so x/y resolve first and such surfaces then only extend z.
  const visible_surfaces = $derived(surfaces.filter((surface) => surface.visible !== false))
  const auto_ranges_over = (plot_ranges: Parameters<typeof sample_surface>[1]) =>
    get_3d_auto_ranges(
      series,
      visible_surfaces.flatMap((surface) => sample_surface(surface, plot_ranges)),
    )
  const auto_xy_ranges = $derived(auto_ranges_over(null))
  const xy_ranges = $derived({
    x: resolve_axis_range({ range: x_axis.range }, auto_xy_ranges.x),
    y: resolve_axis_range({ range: y_axis.range }, auto_xy_ranges.y),
  })
  // Only grid surfaces spanning the plot's x or y miss the first pass, so only they need a
  // second one, which otherwise re-scans every series for the same bounds
  const spans_plot = ({ type, z_fn, x_range, y_range }: Surface3DConfig): boolean =>
    type === `grid` && Boolean(z_fn) && !(x_range && y_range)
  const auto_ranges = $derived(
    visible_surfaces.some(spans_plot)
      ? { ...auto_xy_ranges, z: auto_ranges_over(xy_ranges).z }
      : auto_xy_ranges,
  )
  const ranges = $derived({
    ...xy_ranges,
    z: resolve_axis_range({ range: z_axis.range }, auto_ranges.z),
  })
  let color_scale_type = $derived(to_color_scale_config(color_scale).type)

  // Finite colour extent across all series; [0, 1] when no series carries colour values
  const color_extent = $derived(collect_series_extent(series, `color_values`))
  const auto_color_range = $derived(auto_scale_range(color_extent, color_scale_type))
  const resolved_color_scale = $derived(resolve_color_scale(color_scale, auto_color_range))

  let legend_data = $derived(
    build_legend_items(series, (srs, series_idx) => ({
      symbol_type: `Circle` as const,
      symbol_color: shown_point_style(srs)?.fill ?? plot_color(series_idx),
    })),
  )
  // Label the data axes (z is vertical) and lift the gizmo above the color bar when one is shown
  let has_color_bar = $derived(Boolean(color_bar) && color_extent.n_finite > 0)
  let computed_gizmo = $derived.by(() => {
    if (gizmo === false) return gizmo
    const opts = gizmo === true ? {} : gizmo
    const offset = has_color_bar ? { bottom: 70, ...opts.offset } : opts.offset
    return { z_up: true, ...opts, offset }
  })

  // The scene's marker cursor walks from the plot root's one tab stop (see KeyWalk)
  const key_walk = key_walk_root()
  const wheel_gate = wheel_zoom_gate()

  function handle_point_hover(data: Scatter3DHandlerEvent<Metadata> | null) {
    hovered = data !== null
    tooltip_point = data?.point ?? null
    on_point_hover?.(data)
  }

  // Images re-render the scene at export resolution under the HTML color bar and legend; CSV
  // and JSON list the visible points
  const export_sources = {
    ...figure_sources(() => root),
    ...table_sources(() =>
      series_to_csv_rows(
        series.flatMap((srs, idx) =>
          srs.visible === false
            ? []
            : [
                {
                  label: srs.label ?? `Series ${idx + 1}`,
                  x: srs.x,
                  y: srs.y,
                  extras: {
                    z: srs.z,
                    color_value: srs.color_values ?? undefined,
                    size_value: srs.size_values ?? undefined,
                  },
                },
              ],
        ),
      ),
    ),
  }
</script>

<ChartShell
  empty={!series_in.some((srs) => srs.x.length) && !surfaces.length}
  chart_class="scatter-3d"
  css_prefix="scatter3d"
  css_var_fallbacks={{
    'intrinsic-height': `400px`,
    'border-radius': `var(--scene-border-radius)`,
    bg: `var(--scene-bg)`,
  }}
  data-export-backdrop
  bind:wrapper={() => root, (node) => (wrapper = root = node)}
  bind:width
  bind:height
  bind:fullscreen
  {show_controls}
  {controls_toggle_props}
  {header_controls}
  {export_sources}
  {children}
  live_message={key_walk.message}
  role="application"
  aria-label="3D scatter plot of {label_to_text(
    `${resolved_x_axis.label}, ${resolved_y_axis.label} and ${resolved_z_axis.label}`,
  )}"
  tabindex={0}
  {...rest}
  {@attach viewer_keys(() => ({ r: () => reset_scene_cameras(root) }))}
  {@attach key_walk.attach}
  {@attach wheel_gate}>
  {#snippet controls(toggle_props, show_controls)}
    <ScatterPlot3DControls
      {show_controls}
      bind:controls_open
      {toggle_props}
      pane_props={controls_pane_props}
      bind:x_axis
      bind:y_axis
      bind:z_axis
      bind:display
      bind:camera_projection
      bind:auto_rotate
      {auto_ranges}
      shortcut_scopes={[`viewer`, `camera`]}
      children={controls_extra} />
  {/snippet}

  {#snippet body()}
    <!-- Prevent Canvas from rendering during SSR to avoid hydration mismatch -->
    {#if mounted && webgpu_available()}
      <Canvas createRenderer={create_renderer} shadows={false}>
        <ScatterPlot3DScene
          {series}
          {surfaces}
          {ranges}
          {ref_lines}
          {ref_planes}
          x_axis={resolved_x_axis}
          y_axis={resolved_y_axis}
          z_axis={resolved_z_axis}
          display={resolved_display}
          {styles}
          color_scale_fn={resolved_color_scale.color_fn}
          {size_scale}
          {camera_position}
          {camera_projection}
          {auto_rotate}
          {rotation_damping}
          {fov}
          {min_zoom}
          {max_zoom}
          {rotate_speed}
          {zoom_speed}
          {pan_speed}
          {ambient_light}
          {directional_light}
          {sphere_segments}
          {point_tween}
          {fullscreen}
          gizmo={computed_gizmo}
          bind:hovered_point={tooltip_point}
          {on_point_click}
          on_point_hover={handle_point_hover}
          bind:scene
          bind:camera
          bind:orbit_controls
          tooltip_portal={root}
          {tooltip}
          {width}
          {height} />
      </Canvas>
    {/if}

    {#if has_color_bar && color_bar}
      <!-- spread first, so the corner placement and default bar size below append to the
      caller's styles instead of being dropped by it -->
      <ColorBar
        tick_labels={4}
        tick_side="primary"
        {...color_bar}
        color_scale={resolved_color_scale.color_scale}
        wrapper_style="position: absolute; --inset: calc(2 * var(--viewer-inset, 1ex) + 8px); bottom: var(--inset); left: var(--inset); {color_bar.wrapper_style ??
        ``}"
        bar_style="width: 200px; height: 16px; {color_bar.bar_style ?? ``}" />
    {/if}

    <!-- Legend - positioned below controls to avoid overlap -->
    {#if resolve_legend_visibility(show_legend, legend, legend_data.length)}
      <PlotLegend
        series_data={legend_data}
        active_series_idx={tooltip_point?.series_idx ?? null}
        draggable={legend?.draggable ?? true}
        {...legend}
        on_toggle={chain_callbacks(legend_vis.on_toggle, legend?.on_toggle)}
        on_double_click={chain_callbacks(legend_vis.on_double_click, legend?.on_double_click)}
        on_group_toggle={chain_callbacks(legend_vis.on_group_toggle, legend?.on_group_toggle)}
        style={`position: absolute; top: calc(var(--viewer-inset, 1ex) + 34px); right: var(--viewer-inset, 1ex); ${legend?.style ?? ``}`} />
    {/if}
  {/snippet}
</ChartShell>

<style>
  /* a scene: its toolbar sits where the other 3D viewers' does, not in a 2D chart's corner */
  :global(.scatter-3d) {
    --ctrl-btn-top: var(--viewer-inset, 1ex);
    --fullscreen-btn-right: var(--viewer-inset, 1ex);
  }
  :global(.scatter-3d > div:has(> canvas)) {
    flex: 1;
  }
  :global(.scatter-3d canvas) {
    width: 100% !important;
    height: 100% !important;
    flex: 1;
    outline: none;
  }
</style>
