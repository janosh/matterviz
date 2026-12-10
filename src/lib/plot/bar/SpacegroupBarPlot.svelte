<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import ViewerNotices from '#lib/layout/ViewerNotices.svelte'
  import type { StructureInput } from '#lib/plot/core/structure-input.ts'
  import { create_spacegroup_counts } from '#lib/symmetry/structure-spacegroups.svelte.ts'
  import type {
    AxisConfig,
    BarPlotOptions,
    BarHandlerProps,
    BarSeries,
    UserContentProps,
  } from '#lib/plot/index.ts'
  import { format_value } from '#lib/labels.ts'
  import type { Vec2 } from '#lib/math.ts'
  import { BarPlot } from '#lib/plot/index.ts'
  import { DEFAULT_PLOT_PADDING } from '#lib/plot/core/layout.ts'
  import { observe_size } from '#lib/plot/core/utils.ts'
  import type { CrystalSystem } from '#lib/symmetry/index.ts'
  import * as symmetry from '#lib/symmetry/index.ts'
  import * as spg from '#lib/symmetry/spacegroups.ts'

  const MAX_SPACEGROUP = 230
  const TICK_LABEL_HEIGHT_PX = 14 // 12px rotated tick label plus breathing room
  const COUNT_LABEL_CHAR_PX = 6.4 // mean glyph advance of the 12px count annotation
  const COUNT_LABEL_ROW_PX = 14
  const COUNT_LABEL_MAX_ROWS = 3
  // Crystal system names: a band narrower than one line (triclinic spans 2 of 230
  // spacegroups) would push its name onto the neighbour's
  const SYSTEM_LABEL_FONT_PX = 14
  const COUNT_LABEL_GAP_PX = 8 // between the plot area's right edge and horizontal count labels
  let {
    data = [],
    structures,
    show_counts = true,
    show_legend = false,
    orientation = `vertical`,
    x_axis = {},
    y_axis = {},
    padding = {},
    ...rest
  }: Omit<
    BarPlotOptions,
    | `mode`
    | `show_controls`
    | `controls_open`
    | `controls_toggle_props`
    | `controls_pane_props`
    | `user_content`
  > & {
    // Space groups to count, as numbers (1-230), Hermann-Mauguin symbols or numeric strings,
    // or pre-counted as { space_group: count }, which keeps large datasets' payloads at one
    // entry per space group. Unparsable entries are left out and named in a notice.
    data?: spg.SpacegroupData
    // Structures whose space groups are found in the browser (moyo, off-thread) and counted
    // on top of `data`
    structures?: StructureInput
    // Annotates each crystal system region with its total count
    show_counts?: boolean
  } = $props()

  const spacegroups = create_spacegroup_counts(
    () => data,
    () => structures,
  )
  // dismissing hides the notice until the message changes
  let error_msg = $derived(spacegroups.error)

  const crystal_system_counts = $derived.by(() => {
    const counts = new Map<CrystalSystem, number>()
    for (const [space_group, count] of spacegroups.counts) {
      const system = spg.spacegroup_to_crystal_sys(space_group)
      if (system) counts.set(system, (counts.get(system) ?? 0) + count)
    }
    return counts
  })

  const sorted_spacegroups = $derived(
    Array.from(spacegroups.counts.keys()).toSorted((left, right) => left - right),
  )

  // Always show full space group range (1-230)
  const x_range: Vec2 = [0.5, MAX_SPACEGROUP + 0.5]

  // Rendered width of the plot, observed on the root element. Tick thinning and count
  // annotation rows depend on pixel spacing, which the data alone can't tell us.
  let plot_width = $state(0)
  const observe_width = observe_size(({ width }) => (plot_width = width))
  // Pixel extent of the spacegroup axis: estimated from the default padding until
  // user_content reports the frame's real (auto-padded) scale
  let sg_axis_px = $derived<Vec2>([
    padding.l ?? DEFAULT_PLOT_PADDING.l,
    plot_width - (padding.r ?? DEFAULT_PLOT_PADDING.r),
  ])
  const sg_per_px = $derived(
    (x_range[1] - x_range[0]) / Math.max(sg_axis_px[1] - sg_axis_px[0], 1),
  )
  const report_sg_axis_px = (x_scale_fn: (value: number) => number) => () => {
    const [start, end] = [x_scale_fn(x_range[0]), x_scale_fn(x_range[1])]
    // assigning an equal extent would re-layout the frame and re-run this, forever
    if (start !== sg_axis_px[0] || end !== sg_axis_px[1]) sg_axis_px = [start, end]
  }

  // Smart tick selection: thin out ticks for dense data
  const x_axis_ticks = $derived.by(() => {
    // If data is dense (>40 space groups with data), show only multiples of 5
    const candidates =
      spacegroups.counts.size > 40
        ? sorted_spacegroups.filter((space_group) => space_group % 5 === 0)
        : sorted_spacegroups
    // Vertical ticks are rotated 90°, so each label needs ~one line height along the
    // axis. Greedily drop ticks that would land on the previous kept label. (Horizontal
    // puts spacegroups on the y axis, whose length we don't observe.)
    const min_gap =
      orientation === `vertical` && plot_width ? TICK_LABEL_HEIGHT_PX * sg_per_px : 0
    let last_kept = -Infinity
    return candidates.filter((space_group) => {
      if (space_group - last_kept < min_gap) return false
      last_kept = space_group
      return true
    })
  })

  // Build BarSeries - one series per crystal system for proper coloring
  const bar_series = $derived.by<BarSeries[]>(() => {
    const series_by_system = new Map<CrystalSystem, { x: number[]; y: number[] }>()

    for (const space_group of sorted_spacegroups) {
      const system = spg.spacegroup_to_crystal_sys(space_group)
      if (!system) continue
      let series = series_by_system.get(system)
      if (!series) series_by_system.set(system, (series = { x: [], y: [] }))
      series.x.push(space_group)
      series.y.push(spacegroups.counts.get(space_group) ?? 0)
    }

    return symmetry.CRYSTAL_SYSTEMS.flatMap((system) => {
      const system_data = series_by_system.get(system)
      if (!system_data) return []
      const color = symmetry.CRYSTAL_SYSTEM_COLORS[system]
      return {
        ...system_data,
        id: system,
        color,
        label: system,
        bar_width: 0.9,
      }
    })
  })

  const total_count = $derived.by(() => {
    let total = 0
    for (const count of spacegroups.counts.values()) total += count
    return total
  })
  // Crystal system bands over their full theoretical ranges, with count labels
  const crystal_system_regions = $derived(
    symmetry.CRYSTAL_SYSTEMS.map((system) => {
      const [sg_start, sg_end] = symmetry.CRYSTAL_SYSTEM_RANGES[system]
      const count = crystal_system_counts.get(system) ?? 0
      const color = symmetry.CRYSTAL_SYSTEM_COLORS[system]
      const label = `${format_num(count, `,~`)} (${format_num(count / total_count, `.1~%`)})`
      const half_width = (label.length * COUNT_LABEL_CHAR_PX) / 2
      return { system, sg_start, sg_end, count, color, label, half_width }
    }),
  )
  // keep the centered label inside the plot's [0, width] box
  const clamp_label_x = (center: number, half_width: number, width: number) =>
    Math.min(Math.max(center, half_width), width - half_width)

  // Count annotations sit above their crystal-system band. Narrow bands (triclinic is
  // 2 of 230 spacegroups) and narrow plots make neighbouring labels overlap, so each
  // label is bumped to the first of a few stacked rows where it doesn't collide with
  // the labels already placed. Returns system -> row, omitting labels that fit nowhere.
  const count_label_rows = $derived.by(() => {
    const rows = new Map<CrystalSystem, number>()
    if (orientation !== `vertical`) return rows
    const row_right_edges: number[] = Array(COUNT_LABEL_MAX_ROWS).fill(-Infinity)
    for (const { sg_start, sg_end, half_width, system } of crystal_system_regions) {
      // same edge clamp as at render time, or a clamped edge label lands on its neighbour
      const center = clamp_label_x(
        sg_axis_px[0] + ((sg_start + sg_end) / 2 - x_range[0]) / sg_per_px,
        half_width,
        plot_width,
      )
      const row = row_right_edges.findIndex((right) => center - half_width > right)
      if (row === -1) continue
      row_right_edges[row] = center + half_width
      rows.set(system, row)
    }
    return rows
  })
  const extra_count_rows = $derived(Math.max(0, ...count_label_rows.values()))
  // horizontal plots write the counts in the right padding, which must fit the widest
  const count_label_gutter = $derived(
    orientation === `horizontal` && show_counts && total_count > 0
      ? COUNT_LABEL_GAP_PX +
          2 * Math.max(...crystal_system_regions.map(({ half_width }) => half_width))
      : 0,
  )

  // Axis configs by orientation: user settings win over the defaults merged in here
  const count_axis = (axis: AxisConfig): AxisConfig => ({
    ...axis,
    label: axis.label ?? `Counts`,
  })
  const spacegroup_axis = (axis: AxisConfig, rotation: number): AxisConfig => ({
    ...axis,
    label: axis.label ?? `International Spacegroup Number`,
    range: x_range,
    ticks: x_axis_ticks,
    tick_label: { ...axis.tick_label, rotation: axis.tick_label?.rotation ?? rotation },
  })
  // Vertical bars rotate their spacegroup ticks 90° to avoid overlap
  const x_axis_config = $derived(
    orientation === `horizontal` ? count_axis(x_axis) : spacegroup_axis(x_axis, 90),
  )
  const y_axis_config = $derived(
    orientation === `horizontal` ? spacegroup_axis(y_axis, 0) : count_axis(y_axis),
  )
</script>

{#snippet spacegroup_tooltip(info: BarHandlerProps)}
  {@const { x: space_group, y: count } = info}
  {@const system = spg.spacegroup_to_crystal_sys(space_group)}
  Space Group: {format_value(space_group, `.0f`)} ({spg.SPACEGROUP_NUM_TO_SYMBOL[
    space_group
  ]})<br />
  {#if system}
    Crystal System: {system}<br />
  {/if}
  Count: {format_value(count, `.0f`)}
{/snippet}

{#snippet user_content({ width, height, x_scale_fn, y_scale_fn, pad }: UserContentProps)}
  <g
    class="crystal-system-overlays"
    pointer-events="none"
    {@attach orientation === `vertical` && report_sg_axis_px(x_scale_fn)}
  >
    {#each crystal_system_regions as region (region.system)}
      <!-- the system's band of spacegroups across the plot area: columns when vertical, rows
        (spacegroups ascending upwards) when horizontal. [band_lo, band_hi] in pixels. -->
      {@const [band_lo, band_hi] =
        orientation === `vertical`
          ? [x_scale_fn(region.sg_start - 0.5), x_scale_fn(region.sg_end + 0.5)]
          : [y_scale_fn(region.sg_end + 0.5), y_scale_fn(region.sg_start - 0.5)]}
      {@const band_center = (band_lo + band_hi) / 2}
      {@const name_fits = band_hi - band_lo >= SYSTEM_LABEL_FONT_PX}
      <rect
        {...orientation === `vertical`
          ? { x: band_lo, y: pad.t, width: band_hi - band_lo, height: height - pad.t - pad.b }
          : { x: pad.l, y: band_lo, width: width - pad.l - pad.r, height: band_hi - band_lo }}
        fill={region.color}
        opacity="0.15"
        stroke={region.color}
        stroke-width="1"
        stroke-opacity="0.3"
      />
      {#if orientation === `vertical`}
        <!-- Crystal system label (rotated 90 degrees) at top edge, if its band fits it -->
        {#if name_fits}
          <text
            x={band_center}
            y={pad.t + 15}
            text-anchor="start"
            font-size={SYSTEM_LABEL_FONT_PX}
            fill="var(--text-color, black)"
            opacity="0.6"
            transform="rotate(90, {band_center}, {pad.t + 15})"
          >
            {region.system}
          </text>
        {/if}
        <!-- Count annotation at top, stacked into rows where neighbours would overlap -->
        {#if show_counts && total_count > 0 && count_label_rows.has(region.system)}
          <text
            x={clamp_label_x(band_center, region.half_width, width)}
            y={pad.t - 5 - COUNT_LABEL_ROW_PX * (count_label_rows.get(region.system) ?? 0)}
            text-anchor="middle"
            font-size="12"
            fill="var(--text-color, black)"
          >
            {region.label}
          </text>
        {/if}
      {:else}
        <!-- Crystal system label (horizontal) at right edge, if its band fits it -->
        {#if name_fits}
          <text
            x={width - pad.r - 8}
            y={band_center}
            text-anchor="end"
            dominant-baseline="central"
            font-size={SYSTEM_LABEL_FONT_PX}
            fill="var(--text-color, black)"
            opacity="0.6"
          >
            {region.system}
          </text>
        {/if}
        <!-- Count annotation at right -->
        {#if show_counts && total_count > 0}
          <text
            x={width - pad.r + COUNT_LABEL_GAP_PX / 2}
            y={band_center}
            text-anchor="start"
            dominant-baseline="central"
            font-size="12"
            fill="var(--text-color, black)"
          >
            {region.label}
          </text>
        {/if}
      {/if}
    {/each}
  </g>
{/snippet}

<!-- one positioned root: the notice floats over the plot instead of pushing it down -->
<div style="position: relative; height: 100%" aria-busy={spacegroups.computing}>
  <BarPlot
    {@attach observe_width}
    {...rest}
    series={bar_series}
    {orientation}
    mode="overlay"
    padding={{
      ...padding,
      // room above the plot area for the stacked count annotations (rows are only computed for
      // vertical plots): the caller's top padding is a floor, never a cap, or the rows it was
      // computed for would overlap the bars
      t: Math.max(
        padding.t ?? 0,
        DEFAULT_PLOT_PADDING.t + (show_counts ? COUNT_LABEL_ROW_PX * extra_count_rows : 0),
      ),
      ...(count_label_gutter && {
        r: Math.max(padding.r ?? DEFAULT_PLOT_PADDING.r, count_label_gutter),
      }),
    }}
    x_axis={x_axis_config}
    y_axis={y_axis_config}
    {show_legend}
    show_controls={{ hidden: [`controls`, `fullscreen`] }}
    tooltip={rest.tooltip ?? spacegroup_tooltip}
    {user_content}
  />
  <ViewerNotices>
    <StatusMessage bind:message={error_msg} type="error" dismissible />
  </ViewerNotices>
</div>
