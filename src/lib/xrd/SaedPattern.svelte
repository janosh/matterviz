<script lang="ts">
  // Zone-axis electron diffraction spots. Not built on ScatterPlot, which cannot couple its two
  // axis scales: the pattern needs one shared px-per-(1/Å) factor to not shear.
  import { format_num } from 'svelte-widgets/format'
  import EmptyState from 'svelte-widgets/EmptyState.svelte'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import { use_async_result } from '#lib/trajectory/async-result.svelte.ts'
  import type { Crystal } from '#lib/structure/index.ts'
  import { is_activation_key } from '#lib/plot/core/interactions.ts'
  import { type Rect, rects_overlap } from '#lib/plot/core/layout.ts'
  import { DEFAULT_FONT_SPEC } from '#lib/plot/core/text-metrics.ts'
  import { measure_text_width } from '#lib/plot/core/tick-layout.ts'
  import { create_roving_focus, ROVING_ATTR } from 'svelte-widgets/roving-focus'
  import { untrack } from 'svelte'
  import ChartHeaderControls, {
    EXPORT_ONLY,
  } from '#lib/plot/core/components/ChartHeaderControls.svelte'
  import { json_source, type ExportProps } from 'svelte-widgets/export'
  import type { HTMLAttributes } from 'svelte/elements'
  import { format_hkl } from './compute-xrd.ts'
  import { compute_saed_pattern_async } from './async-compute.svelte.ts'
  import type { HklFormat, SaedOptions, SaedPatternData, SaedSpot } from './index.ts'
  import { laue_zone_label, saed_pattern_radius } from './saed.ts'

  let {
    pattern = $bindable(),
    structure,
    zone_axis,
    wavelength,
    accelerating_voltage,
    max_g,
    crystal_thickness,
    debye_waller_factors,
    intensity_tol,
    loading = $bindable(false),
    error_msg = $bindable(),
    hkl_format = `compact`,
    annotate_spots = 12,
    max_spots = 2000,
    spot_radius_range = [1.5, 9],
    show_scale_bar = true,
    margin = 28,
    hovered_spot = $bindable(null),
    selected_spot = $bindable(null),
    export_formats,
    export_filename = `saed-pattern`,
    on_export,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    // Zone-axis electron diffraction spots (with zone axis, wavelength and Laue zones) as computed for a structure.
    // Bindable so a parent can read back what `structure` produced.
    pattern?: SaedPatternData
    // Supply a crystal instead of `pattern` to compute it (in a worker) with the SaedOptions props
    structure?: Crystal
    loading?: boolean
    error_msg?: string
    // Spot label style: `compact` overbars negative indices, `full` writes (h, k, l), null hides labels.
    hkl_format?: HklFormat
    // Number of strongest spots to label with their Miller indices
    annotate_spots?: number
    // Cap on drawn spots: each costs a <circle> plus a <title> and a dense pattern reaches
    // five figures. Spots arrive strongest-first, so the dropped tail is invisible anyway.
    max_spots?: number
    // [min, max] drawn spot radius in px, mapped from sqrt(intensity)
    spot_radius_range?: [number, number]
    // Draw a reciprocal-space scale bar (1/Å) in the bottom left corner.
    show_scale_bar?: boolean
    // Padding in px between the plot edge and the outermost spot; also offsets the scale bar and zone label.
    margin?: number
    // Spot under the pointer or keyboard focus, e.g. for a host to draw its (hkl) planes in a
    // Structure looking down pattern.zone_axis (both refer to the input lattice)
    hovered_spot?: SaedSpot | null
    // Spot pinned by a click (or Enter/Space on a focused spot); activating it again unpins it
    selected_spot?: SaedSpot | null
  } & SaedOptions &
    ExportProps = $props()

  use_async_result({
    input: () => structure,
    options: (): SaedOptions => ({
      zone_axis,
      wavelength,
      accelerating_voltage,
      max_g,
      crystal_thickness,
      debye_waller_factors,
      intensity_tol,
    }),
    compute: (crystal, options, signal) =>
      compute_saed_pattern_async(crystal, options, { signal }),
    client: compute_saed_pattern_async,
    set_result: (value) => (pattern = value),
    set_loading: (value) => (loading = value),
    set_error: (message) => (error_msg = message),
  })

  let width = $state(0)
  let height = $state(0)

  const drawn_spots = $derived(pattern?.spots.slice(0, Math.max(0, max_spots)) ?? [])
  // Over every spot, not just the drawn ones, so the cap cannot rescale the view
  const pattern_radius = $derived(pattern ? saed_pattern_radius(pattern) : 0)
  // One scale for both axes — this is what keeps the pattern undistorted
  const px_per_inv_angstrom = $derived(
    pattern_radius > 0 && width > 0 && height > 0
      ? Math.max(0, Math.min(width, height) / 2 - margin) / pattern_radius
      : 0,
  )
  const center = $derived({ x: width / 2, y: height / 2 })

  // Round the scale bar to a readable 1/Å value covering roughly a quarter of the view
  const scale_bar = $derived.by(() => {
    if (px_per_inv_angstrom === 0) return null
    const target = pattern_radius / 2
    const magnitude = 10 ** Math.floor(Math.log10(target))
    const steps = [1, 2, 5, 10].map((step) => step * magnitude)
    const value = steps.findLast((candidate) => candidate <= target) ?? magnitude
    const px = value * px_per_inv_angstrom
    return { px, text: `${format_num(value, `.3~`)} Å⁻¹` }
  })

  const zone_text = $derived(`[${pattern?.zone_axis.join(` `)}]`)
  const zone_label = $derived.by(() => {
    if (!pattern) return ``
    const [n_drawn, n_spots] = [drawn_spots.length, pattern.spots.length]
    const count = n_drawn === n_spots ? n_spots : `${n_drawn} of ${n_spots}`
    return `${zone_text} · λ = ${format_num(pattern.wavelength, `.4~`)} Å · ${count} spots`
  })

  const ZONE_LABEL_FONT = { ...DEFAULT_FONT_SPEC, font_size: 12 } // matches .zone-label
  const HKL_LABEL_FONT = { ...DEFAULT_FONT_SPEC, font_size: 10 } // matches .hkl-label and the scale bar's
  const [min_radius, max_radius] = $derived(spot_radius_range)
  const placed_spots = $derived.by(() => {
    if (px_per_inv_angstrom === 0) return []
    // spots are sorted strongest-first, so the first N are the ones worth labelling
    const label_cutoff = Math.max(0, Math.floor(annotate_spots))
    const spots = drawn_spots.map((spot) => {
      // sqrt maps intensity to disc area, so a spot's ink is proportional to |F|²
      const weight = Math.sqrt(Math.max(0, spot.intensity) / 100)
      return {
        spot,
        cx: center.x + spot.position_2d[0] * px_per_inv_angstrom,
        // SVG y grows downward; flip so the pattern reads as a right-handed view down the beam
        cy: center.y - spot.position_2d[1] * px_per_inv_angstrom,
        radius: min_radius + (max_radius - min_radius) * weight,
        opacity: 0.35 + 0.65 * weight,
      }
    })
    // Labels go up right of their spot, else below, above or beside it, clear of the corners' texts, all
    // other spots and stronger spots' labels. Without room a label is left out: the tooltip names every spot
    const taken: Rect[] = [{ cx: center.x, cy: center.y, radius: max_radius }, ...spots].map(
      ({ cx, cy, radius }) => ({
        x: cx - radius,
        y: cy - radius,
        width: 2 * radius,
        height: 2 * radius,
      }),
    )
    // the corners' texts, drawn below
    const zone_width = measure_text_width(zone_label, ZONE_LABEL_FONT)
    taken.push({ x: margin / 2, y: margin / 2 - 6, width: zone_width, height: 15 })
    if (show_scale_bar && scale_bar) {
      const { px, text } = scale_bar
      const bar_width = Math.max(px, measure_text_width(text, HKL_LABEL_FONT))
      const x = margin / 2 + (px - bar_width) / 2
      taken.push({ x, y: height - margin / 2 - 15, width: bar_width, height: 16 })
    }
    return spots.map((placed, spot_idx) => {
      if (spot_idx >= label_cutoff) return { ...placed, label: ``, label_at: null }
      const label = format_hkl(placed.spot.hkl, hkl_format)
      const { cx, cy, radius } = placed
      const size = { width: measure_text_width(label, HKL_LABEL_FONT), height: 10 }
      const box = [
        [cx + radius + 1, cy - radius - 1 - size.height],
        [cx - size.width / 2, cy + radius + 1],
        [cx - size.width / 2, cy - radius - 1 - size.height],
        [cx + radius + 2, cy - size.height / 2],
      ]
        .map(([x, y]) => ({ x, y, ...size }))
        .find((candidate) => !taken.some((other) => rects_overlap(candidate, other)))
      if (!box) return { ...placed, label: ``, label_at: null }
      taken.push(box)
      return { ...placed, label, label_at: { x: box.x, y: box.y + size.height - 1 } }
    })
  })

  // Matched by hkl, not identity, so a pin survives a recomputed pattern (e.g. new thickness)
  const hkl_key = (spot: SaedSpot | null): string => spot?.hkl.join(`,`) ?? ``
  const selected_key = $derived(hkl_key(selected_spot))
  const hovered_key = $derived(hkl_key(hovered_spot))
  const toggle_selected = (spot: SaedSpot) => {
    selected_spot = hkl_key(spot) === selected_key ? null : spot
  }
  // A new pattern hands back its own spot for the hovered and pinned hkl, or drops it once
  // that reflection is gone (a removed circle never fires mouseleave)
  const resolve_spot = (spot: SaedSpot | null): SaedSpot | null =>
    spot && (pattern?.spots.find((candidate) => hkl_key(candidate) === hkl_key(spot)) ?? null)
  $effect.pre(() => {
    // recomputing: a pin survives until the new pattern lands, or none does
    if (!pattern && structure && !error_msg) return
    untrack(() => {
      hovered_spot = resolve_spot(hovered_spot)
      selected_spot = resolve_spot(selected_spot)
    })
  })

  // One tab stop for all spots, arrow keys step through them strongest-first
  let svg_element = $state<SVGSVGElement>()
  const roving = create_roving_focus({
    container: () => svg_element,
    items: () => placed_spots,
  })
</script>

<div
  bind:contentRect={null, (box: DOMRectReadOnly) => ({ width, height } = box)}
  {...rest}
  class={[`saed-pattern`, rest.class]}
  aria-busy={loading}
  data-export-backdrop>
  {#if pattern}
    <svg
      bind:this={svg_element}
      {width}
      {height}
      role="group"
      aria-label="Electron diffraction pattern down {zone_text}">
      <!-- Direct beam (000), drawn as a ring so it is not mistaken for a reflection -->
      <circle class="direct-beam" cx={center.x} cy={center.y} r={max_radius * 0.9} />
      {#each
        placed_spots as {
          spot,
          cx: center_x,
          cy: center_y,
          radius,
          opacity,
          label,
          label_at,
        } (hkl_key(spot))
      }
        {const spot_key = $derived(hkl_key(spot))}
        <!-- per-spot booleans: a hover or pin change re-runs two spots' attributes, not all -->
        {const selected = $derived(spot_key === selected_key)}
        {const hovered = $derived(spot_key === hovered_key)}
        <circle
          cx={center_x}
          cy={center_y}
          r={radius}
          {opacity}
          class={[`spot`, { 'higher-zone': spot.laue_zone > 0, selected, hovered }]}
          role="button"
          aria-label="{format_hkl(spot.hkl, `full`)}, {laue_zone_label(spot.laue_zone)}"
          aria-pressed={selected}
          tabindex={roving.tabindex(spot_key)}
          {...{ [ROVING_ATTR]: spot_key }}
          onmouseenter={() => (hovered_spot = spot)}
          onmouseleave={() => (hovered_spot = null)}
          onfocusin={(event) => {
            roving.focusin(event)
            hovered_spot = spot
          }}
          onfocusout={() => (hovered_spot = null)}
          onclick={() => toggle_selected(spot)}
          onkeydown={(event) => {
            if (roving.handle_keydown(event) || !is_activation_key(event)) return
            event.preventDefault()
            toggle_selected(spot)
          }}>
          <title>
            {format_hkl(spot.hkl, `full`)} · {laue_zone_label(spot.laue_zone)} d =
            {format_num(spot.d_spacing, `.4~`)} Å I = {format_num(spot.intensity, `.3~`)} s_g =
            {format_num(spot.excitation_error, `.3~`)} Å⁻¹
          </title>
        </circle>
        {#if label}
          <text class="hkl-label" {...label_at}>
            {label}
          </text>
        {/if}
      {/each}
      {#if show_scale_bar && scale_bar}
        <g class="scale-bar" transform="translate({margin / 2}, {height - margin / 2})">
          <line x1="0" y1="0" x2={scale_bar.px} y2="0" />
          <text x={scale_bar.px / 2} y="-5">{scale_bar.text}</text>
        </g>
      {/if}
      <text class="zone-label" x={margin / 2} y={margin / 2 + 6}>
        {zone_label}
      </text>
    </svg>
    {#if pattern.spots.length === 0}
      <EmptyState
        overlay
        message="No reflections satisfy the excitation condition down {zone_text}." />
    {/if}
    <ChartHeaderControls
      show_controls={EXPORT_ONLY}
      export_pane={{
        filename: export_filename,
        export_formats,
        on_export,
        sources: { json: json_source(() => pattern) },
      }} />
  {:else}
    <StatusMessage
      message={error_msg ?? (loading ? `Computing diffraction…` : `No structure to diffract`)}
      type={error_msg ? `error` : `info`}
      style={error_msg ? `` : `border: none`} />
  {/if}
</div>

<style>
  .saed-pattern {
    position: relative;
    width: 100%;
    height: 100%;
    contain: size;
    contain-intrinsic-height: 400px; /* where nothing sets a height */
    min-height: 0;
    background: light-dark(#fbfbfd, #101015);
    border-radius: 6px;
    /* one cell for every child: overlays count from the content box (see Structure.svelte) */
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    > :global(*) {
      grid-area: 1 / 1 / 2 / 2;
    }
  }
  svg {
    display: block;
    overflow: visible;
  }
  .spot {
    fill: light-dark(#1c2b4a, #d8e4ff);
    cursor: pointer;
    outline: none;
    stroke: var(--saed-highlight-color, #cc6600);
    stroke-width: 0;
    &.higher-zone {
      fill: var(--accent-color, #4e79a7);
    }
    &.hovered,
    &:focus-visible {
      stroke-width: 2;
    }
    &.selected {
      stroke-width: 3;
      opacity: 1;
    }
  }
  .direct-beam {
    fill: none;
    stroke: var(--text-color-muted, #888);
    stroke-width: 1.5;
    stroke-dasharray: 2 2;
  }
  .hkl-label {
    font-size: 10px;
    fill: var(--text-color-muted, #888);
    pointer-events: none;
  }
  .zone-label {
    font-size: 12px;
    fill: var(--text-color-muted, #888);
  }
  .scale-bar line {
    stroke: var(--text-color-muted, #888);
    stroke-width: 2;
  }
  .scale-bar text {
    font-size: 10px;
    fill: var(--text-color-muted, #888);
    text-anchor: middle;
  }
</style>
