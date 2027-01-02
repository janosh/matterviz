// Shared reactive scaffold behind the Cartesian charts: axis range sync, auto padding,
// ticks, scales, decoration/legend placement and pan/zoom. Charts feed axis configs, auto
// ranges and obstacles and read back scales/pad/ticks. Creates $effects, so call it during
// component init. Render the returned state with CartesianFrame.svelte.

import { clamp } from 'svelte-widgets/utils'
import { normalize_show_controls, shows_fullscreen_toggle } from '#lib/controls.ts'
import type { ShowControlsProp } from '#lib/controls.ts'
import { same_values, type Vec2 } from '#lib/math.ts'
import {
  type DecorationItem,
  type DecorationScene,
  type DecorationSolution,
  type LegendCellSizes,
  create_legend_decoration_item,
  decoration_placement_revision,
  decoration_placement_rects,
  get_decoration_placement,
  has_explicit_position,
  measured_footprint,
  solve_decorations,
  DEFAULT_DECORATION_GAP,
  legend_cell_sizes,
  legend_wrap_size,
} from '#lib/plot/core/decorations/index.ts'
import { create_facet_plot_adapter } from '#lib/plot/core/facet-layout.svelte.ts'
import { FACET_AXES, type FacetAxis, type FacetLayoutContext } from '#lib/plot/core/facets.ts'
import {
  axis_ranges_equal,
  axis_transform,
  expand_range_if_needed,
  invert_rect_range,
  is_log_range,
  normalize_y2_sync,
  type PixelRect,
  resolve_axis_ranges,
  shared_xy_range,
  snapshot_ranges,
  sync_y2_range,
  vec2_equal,
} from '#lib/plot/core/interactions.ts'
import type { Rect, Sides } from '#lib/plot/core/layout.ts'
import {
  AXIS_TITLE_OFFSET,
  axis_title_wrap_width,
  compute_auto_padding,
  DEFAULT_PLOT_PADDING,
  tick_band_shift,
  filter_padding,
  resolve_axis_title_layout,
  sides_equal,
  y_axis_label_x,
  y2_axis_label_x,
} from '#lib/plot/core/layout.ts'
import { type ResolvedMarginals, reserve_marginal_pad } from '#lib/plot/core/marginals.ts'
import { create_pan_zoom } from '#lib/plot/core/pan-zoom.svelte.ts'
import { create_placed_tween } from '#lib/plot/core/placed-tween.svelte.ts'
import type { PlotTitleProp } from '#lib/plot/core/plot-title.ts'
import { normalize_plot_title, pad_for_plot_title } from '#lib/plot/core/plot-title.ts'
import {
  index_ref_lines,
  pinned_annotation_rects,
  solve_reference_annotations,
} from '#lib/plot/core/reference-line.ts'
import {
  create_axis_scales,
  derived_tick_type,
  generate_log_minor_ticks,
  generate_ticks,
  log_floor_scale,
} from '#lib/plot/core/scales.ts'
import type { FontSpec } from '#lib/plot/core/text-metrics.ts'
import { measured_axis, resolve_tick_layout } from '#lib/plot/core/tick-layout.ts'
import type {
  AxisConfig,
  AxisRanges,
  LegendConfig,
  PanConfig,
  RefLine,
  RefLineEvent,
  AxisDerive,
  ScaleType,
} from '#lib/plot/core/types.ts'
import { get_scale_type_name } from '#lib/plot/core/types.ts'
import type { LabelPositions } from '#lib/plot/core/utils/label-placement.ts'
import { with_getters } from '#lib/utils.ts'
import { untrack } from 'svelte'
import { SvelteSet } from 'svelte/reactivity'

type FrameAxes = Record<FacetAxis, AxisConfig>
type PerAxis<Value> = Partial<Record<FacetAxis, Value>>

// Tick counts each axis asks for when the axis config leaves `ticks` unset
const DEFAULT_TICK_COUNTS: Record<FacetAxis, number> = { x: 8, x2: 8, y: 5, y2: 5 }

interface CartesianFrameOptions {
  // Axis configs with component defaults merged in
  axes: () => FrameAxes
  // Data-driven ranges before user overrides and pan/zoom
  auto_ranges: () => AxisRanges
  // Secondary axes only render, tick and accept range writes with data behind them
  has_x2: () => boolean
  has_y2: () => boolean
  padding: () => Sides
  // Whether CartesianFrame draws its corner controls row, which a y2 axis's top tick avoids
  controls_row: () => boolean
  title: () => PlotTitleProp | null | undefined
  // Normalized [0, 1] obstacle field (mark geometry) the decoration solver avoids
  obstacles: () => readonly { x: number; y: number }[]
  // Read during construction (initial filter text, create_placed_tween's tween config), so
  // unlike the other thunks it can't close over a binding declared after the call.
  legend: () => LegendConfig | null | undefined
  legend_visible: () => boolean
  legend_items: () => readonly { label: string; legend_group?: string }[]
  // Extra decorations solved alongside the legend (ScatterPlot's colorbar)
  decorations?: () => readonly DecorationItem[]
  // Measured rects the solver routes around but doesn't own (explicitly positioned decorations)
  exclusion_rects?: () => readonly Rect[]
  // Centers and sizes (px) of the auto-placed point labels, which free annotations dodge
  point_labels?: () => LabelPositions
  // Estimated legend size used until the element has been measured
  legend_footprint_fallback?: { width: number; height: number }
  marginals: () => ResolvedMarginals
  // Raw `ref_lines` prop and its handlers; the frame indexes and filters them itself
  ref_lines?: () => readonly RefLine[] | undefined
  on_ref_line_click?: () => ((event: RefLineEvent) => void) | undefined
  on_ref_line_hover?: () => ((event: RefLineEvent | null) => void) | undefined
  pan: () => PanConfig | undefined
  facet_layout: () => FacetLayoutContext | undefined
  // Ranges the padding pass measures against in a facet grid (default `auto_ranges`)
  facet_ranges?: () => AxisRanges
  // Axis configs whose `range` overrides feed the range sync (default `axes`)
  range_sources?: () => Record<FacetAxis, Pick<AxisConfig, `range` | `scale_type`>>
  // Unset resnaps every axis whenever any changes. `per-axis` leaves a panned axis alone
  // when another axis's auto range moves; `expand` also keeps the view on an axis with no
  // data behind it (see `has_data`) so the chart doesn't jump.
  range_sync?: `per-axis` | `expand`
  // Whether each axis's auto range is backed by finite visible data (default: all true).
  // Only consulted by `expand`; an axis with a pinned bound always adopts its new range.
  has_data?: () => PerAxis<boolean>
  // Tick counts per axis when the axis config leaves `ticks` unset
  tick_counts?: PerAxis<number>
  // The chart's `shared_xy_range` prop: x and y show one range (see shared_xy_range)
  shared_xy_range?: () => boolean
  // Forwarded to the pan/zoom controller so charts can track a live rect drag
  on_drag_move?: (coords: { x: number; y: number }, inside_svg: boolean) => void
  // Alt+drag rect in svg px, turned into a selection; omitted, Alt+drag zooms
  on_rect_select?: (rect: PixelRect) => void
  // The chart's bindable `view` prop (the range each axis shows), mirrored both ways
  view?: {
    get: () => Partial<AxisRanges> | undefined
    set: (view: Partial<AxisRanges>) => void
  }
  // Axes whose plotted data are all integers (see integer_valued): their generated linear
  // ticks step by whole units, unless the axis config's `ticks` places them (positions,
  // labels or a step)
  integer_axes?: () => PerAxis<boolean>
  // Replace a shown axis's generated ticks (e.g. one per category); empty arrays are ignored
  tick_override?: (axis: FacetAxis) => number[] | undefined
  // Axis configs used only to measure tick labels (e.g. category names, not slot indices)
  measured_axes?: () => PerAxis<AxisConfig>
  // Unique clip-path id, from the component's $props.id()
  clip_path_id: string
}

export type CartesianFrame = ReturnType<typeof create_cartesian_frame>

// Whether CartesianFrame draws its corner controls row: the settings toggle or fullscreen button
export const has_controls_row = (
  show_controls: ShowControlsProp<`controls` | `fullscreen`> | undefined,
): boolean => {
  const config = normalize_show_controls(show_controls)
  return config.visible(`controls`) || shows_fullscreen_toggle(config)
}

export function create_cartesian_frame(opts: CartesianFrameOptions) {
  let width = $state(0)
  let height = $state(0)
  let svg_element = $state<SVGElement | null>(null)
  let tick_font = $state<Readonly<FontSpec> | undefined>()
  let legend_element = $state<HTMLDivElement | undefined>()
  let legend_size_revision = $state(0)
  let hovered_series_idx = $state<number | null>(null)
  // Shared across the z-ordered ReferenceLinesLayer instances so one hover highlights one line
  let hovered_ref_line_idx = $state<number | null>(null)
  // Seeded by the legend config but owned here: a $derived would discard typed text
  let legend_filter_query = $state(opts.legend()?.filter_query ?? ``)
  // One collapse set (the caller's, else the frame's) shared by PlotLegend and the solver
  const own_collapsed_groups = new SvelteSet<string>()
  const legend_collapsed_groups = $derived(
    opts.legend()?.collapsed_groups ?? own_collapsed_groups,
  )
  const { clip_path_id } = opts

  // `initial` is the reset target, `current` the live view gestures edit. They must never
  // share a Vec2 or an in-place edit would rewrite the reset target (hence snapshot_ranges).
  let ranges = $state<{ initial: AxisRanges; current: AxisRanges }>({
    initial: { x: [0, 1], x2: [0, 1], y: [0, 1], y2: [0, 1] },
    current: { x: [0, 1], x2: [0, 1], y: [0, 1], y2: [0, 1] },
  })

  // base_pad reserves space for tick labels/axis titles; `pad` adds decoration reservations
  let base_pad = $derived(filter_padding(opts.padding(), DEFAULT_PLOT_PADDING))
  // The same without the caller's padding: outside decorations stack on this
  let axis_pad = $derived(DEFAULT_PLOT_PADDING)
  // The axes' need, floored at any explicit top/bottom padding (which stops measuring there),
  // reported as ScatterPlot's resolved_padding so hosts sharing one padding raise it to fit
  let fit_pad = $derived(DEFAULT_PLOT_PADDING)
  const title_config = $derived(normalize_plot_title(opts.title()))
  // An x2 derived from x (x2_axis.derive) shows without data of its own and is never set
  const x2_derived = (): boolean => Boolean(opts.axes().x2.derive)
  const has_x2 = (): boolean => opts.has_x2() || x2_derived()
  const axis_shown = (axis: FacetAxis): boolean =>
    axis === `x2` ? has_x2() : axis === `y2` ? opts.has_y2() : true
  // Tick scheme an axis asks for: its own scale_type, else x's for a derived x2, else linear
  const requested_tick_type = (axis: FacetAxis): ScaleType => {
    const axes = opts.axes()
    const inherited = axis === `x2` && axes.x2.derive ? axes.x.scale_type : undefined
    return axes[axis].scale_type ?? inherited ?? `linear`
  }
  // ...and the one it ticks with: a derived x2 is log only over a positive domain
  const tick_scale_type = (axis: FacetAxis): ScaleType =>
    axis === `x2` && x2_derived()
      ? derived_tick_type(requested_tick_type(axis), scales.x2.domain() as Vec2)
      : requested_tick_type(axis)
  // Generated x2 ticks a derived axis can place: domain sampling misses a narrow gap where the
  // conversion is undefined, so each tick's preimage must map back to a finite value
  const placeable = (axis: FacetAxis, ticks: number[]): number[] => {
    const derive = axis === `x2` ? opts.axes().x2.derive : undefined
    return derive
      ? ticks.filter((tick) => Number.isFinite(derive.forward(derive.inverse(tick))))
      : ticks
  }
  const measured_axis_config = (axis: FacetAxis): AxisConfig =>
    opts.measured_axes?.()[axis] ?? opts.axes()[axis]

  // Each axis config keeps its object while its fields hold, so a rebuilt but equal one
  // doesn't re-render every tick
  let last_axes: ReturnType<typeof opts.axes> | undefined
  const stable_axes = $derived.by(() => {
    const next = opts.axes()
    const prev = last_axes
    if (!prev) return (last_axes = next)
    const same = (axis: FacetAxis): boolean => {
      const [old_config, new_config] = [prev[axis], next[axis]] as Record<string, unknown>[]
      const keys = Object.keys(new_config)
      return (
        keys.length === Object.keys(old_config).length &&
        keys.every((key) => Object.is(old_config[key], new_config[key]))
      )
    }
    if (FACET_AXES.every(same)) return prev
    last_axes = { ...next }
    for (const axis of FACET_AXES) if (same(axis)) last_axes[axis] = prev[axis]
    return last_axes
  })

  const facet = create_facet_plot_adapter({
    facet_layout: opts.facet_layout,
    intrinsic_padding: () => base_pad,
    intrinsic_ranges: () => facet_ranges,
    shared_xy_range: opts.shared_xy_range,
    ranges: () => ranges.current,
  })
  const effective_base_pad = $derived(facet.padding(base_pad))

  const compute_ticks = (
    axis_scales: ReturnType<typeof create_axis_scales>,
    axis_ranges: AxisRanges,
  ): Record<FacetAxis, number[]> => {
    const axis_ticks = (axis: FacetAxis): number[] => {
      if (!width || !height || !axis_shown(axis)) return []
      const override = opts.tick_override?.(axis)
      if (override?.length) return override
      const config = opts.axes()[axis]
      // A derived axis ticks its own (derived-unit) domain
      const domain =
        axis === `x2` && x2_derived() ? (axis_scales.x2.domain() as Vec2) : axis_ranges[axis]
      if (!domain.every(Number.isFinite)) return []
      // a derived x2 ticks converted units, which x's integer data says nothing about
      const integer =
        !(axis === `x2` && x2_derived()) &&
        (config.integer ?? opts.integer_axes?.()[axis] === true)
      const generated = generate_ticks(
        domain,
        tick_scale_type(axis),
        config.ticks,
        axis_scales[axis],
        {
          default_count: opts.tick_counts?.[axis] ?? DEFAULT_TICK_COUNTS[axis],
          format: config.format,
          integer,
        },
      )
      return placeable(axis, generated)
    }
    const entries = FACET_AXES.map((axis) => [axis, axis_ticks(axis)])
    return Object.fromEntries(entries) as Record<FacetAxis, number[]>
  }

  // y2 can be tied to y ('synced' shares y's range, 'align' pins a common value to the same
  // relative height), as a post-pass over `current` so every writer lands on the same y2.
  const y2_sync = $derived(normalize_y2_sync(opts.axes().y2.sync))
  // Untracked: callers write ranges.current.y2 right after, so a tracked read would loop
  const synced_y2 = (): Vec2 =>
    untrack(() => {
      const { y, y2 } = opts.axes()
      return sync_y2_range(ranges.current.y, ranges.initial.y2, y2_sync, {
        y: y.scale_type,
        y2: y2.scale_type,
      })
    })
  // In-place recompute for writers that replace `current` wholesale (range effect, reset)
  const apply_y2_sync = () => {
    if (y2_sync.mode !== `none`) ranges.current.y2 = synced_y2()
  }
  // The bridge every range write goes through, so a synced y2 is never left stale
  const synced_facet = {
    ...facet,
    update_range: (axis: FacetAxis, range: Vec2): void => {
      if (axis === `y2` && y2_sync.mode !== `none`) return // derived from y, not settable
      facet.update_range(axis, range)
      // via update_range so a facet grid receives the derived y2 as well
      if (axis === `y` && y2_sync.mode !== `none`) facet.update_range(`y2`, synced_y2())
    },
  }

  // Re-derive y2 as soon as the mode toggles, before the range effect reads `current`
  let prev_sync_mode = `none`
  $effect.pre(() => {
    if (y2_sync.mode === prev_sync_mode) return
    prev_sync_mode = y2_sync.mode
    ranges.current.y2 =
      y2_sync.mode === `none` ? ([...untrack(() => ranges.initial.y2)] as Vec2) : synced_y2()
  })

  // A 'synced' y2 copies y's range, so y's auto range (and data flag) covers the y2 data too,
  // or is y2's alone while no y data backs it
  const synced_auto = $derived.by(() => {
    const [auto, has_data] = [opts.auto_ranges(), opts.has_data?.() ?? {}]
    if (y2_sync.mode !== `synced` || !opts.has_y2() || has_data.y2 === false) {
      return { auto, has_data }
    }
    const bounds = has_data.y === false ? auto.y2 : [...auto.y, ...auto.y2]
    const [lo, hi] = [Math.min(...bounds), Math.max(...bounds)]
    const y: Vec2 = auto.y[0] > auto.y[1] ? [hi, lo] : [lo, hi]
    return { auto: { ...auto, y }, has_data: { ...has_data, y: true } }
  })
  // x and y resolve against one auto range and one set of pins under `shared_xy_range`; the
  // range is the reset target, pan/zoom still move each axis on its own
  const xy_auto = $derived.by(() => {
    const { auto, has_data } = synced_auto
    const sources = opts.range_sources?.() ?? opts.axes()
    if (!opts.shared_xy_range?.()) return { auto, has_data, sources }
    const shared = shared_xy_range(sources, auto, has_data)
    const backed = has_data.x !== false || has_data.y !== false
    return {
      auto: { ...auto, x: shared.auto, y: [...shared.auto] as Vec2 },
      has_data: { ...has_data, x: backed, y: backed },
      sources: {
        ...sources,
        x: { ...sources.x, range: shared.range },
        y: { ...sources.y, range: shared.range },
      },
    }
  })

  // Report the same reset range the non-faceted chart uses, never a live zoom.
  const facet_ranges = $derived.by(() => {
    if (!opts.shared_xy_range?.()) return opts.facet_ranges?.() ?? opts.auto_ranges()
    return resolve_axis_ranges(xy_auto.sources, xy_auto.auto) ?? xy_auto.auto
  })

  // Each axis's explicit bounds as last synced: a changed one moves a zoomed view too
  const synced_bounds: PerAxis<string> = {}
  // Sync ranges from axis.range overrides and auto ranges, skipping transient non-finite
  // bounds (NaN breaks scales and loops the effect). Runs pre-render so new data is never
  // culled against stale ranges, which would remount markers and discard their tweens.
  const sync_ranges = () => {
    const { sources, auto, has_data } = xy_auto
    const next = resolve_axis_ranges(sources, auto)
    if (!next) return
    // untracked so the writes below can't re-trigger this effect
    const initial = untrack(() => ranges.initial)
    if (opts.range_sync === `per-axis`) {
      // Update only changed axes, preserving each unchanged axis's panned current view
      for (const axis of FACET_AXES) {
        if (vec2_equal(initial[axis], next[axis])) continue
        ranges.initial[axis] = next[axis]
        ranges.current[axis] = [...next[axis]] as Vec2
      }
    } else if (opts.range_sync === `expand`) {
      // Adopt each axis's new range unless nothing backs it (no data, no pinned bound)
      for (const axis of FACET_AXES) {
        const pinned = sources[axis].range?.some((bound) => bound != null) ?? false
        const bounds = JSON.stringify(sources[axis].range ?? null)
        const bounds_moved = bounds !== (synced_bounds[axis] ??= bounds)
        synced_bounds[axis] = bounds
        const { range, changed } = expand_range_if_needed(
          initial[axis],
          next[axis],
          (has_data[axis] ?? true) || pinned,
        )
        // A moved bound counts even when it lands on the current range (a host pinning the
        // auto range it shows to undo a zoom)
        if (!changed && !bounds_moved) continue
        // A zoomed or panned view stays put while the auto range grows and the reset target
        // follows; a changed explicit bound is the caller's new view
        const zoomed = !vec2_equal(
          untrack(() => ranges.current[axis]),
          initial[axis],
        )
        ranges.initial[axis] = range
        if (!zoomed || bounds_moved) ranges.current[axis] = [...range] as Vec2
      }
    } else if (!axis_ranges_equal(initial, next)) {
      ranges = { initial: { ...next }, current: snapshot_ranges(next) }
    }
    // sync after the grid reconciles, or a facet panel derives y2 from the pre-grid y
    facet.apply_ranges()
    apply_y2_sync()
  }
  // Callers may initialize auto ranges after creating the frame: the first post effect
  // resolves them, later updates run pre-render
  let initialized = $state(false)
  $effect(() => {
    untrack(sync_ranges)
    initialized = true
  })
  $effect.pre(() => {
    if (initialized) sync_ranges()
  })

  // Dynamic padding from measured tick labels and the title; sides_equal stops the pad write
  // from looping when nothing moved
  $effect(() => {
    const padding_ranges = opts.facet_layout() ? facet_ranges : ranges.current
    const padding_scales = create_axis_scales(
      opts.axes(),
      padding_ranges,
      base_pad,
      width,
      height,
    )
    const padding_ticks = compute_ticks(padding_scales, padding_ranges)
    const x_extent = { start: base_pad.l, end: width - base_pad.r }
    const y_extent = { start: height - base_pad.b, end: base_pad.t }
    const measure = (axis: FacetAxis) =>
      measured_axis(
        axis_shown(axis) ? measured_axis_config(axis) : {},
        padding_ticks[axis],
        padding_scales[axis],
        axis === `x` || axis === `x2` ? x_extent : y_extent,
        tick_font,
      )
    const measured_axes = {
      x_axis: measure(`x`),
      x2_axis: measure(`x2`),
      y_axis: measure(`y`),
      y2_axis: measure(`y2`),
    }
    const axes_pad = (padding: Sides, default_padding: Required<Sides>): Required<Sides> =>
      width && height
        ? compute_auto_padding({
            padding,
            default_padding,
            width,
            height,
            controls_row: opts.controls_row(),
            ...measured_axes,
          })
        : filter_padding(padding, default_padding)
    // The title stacks on the axes' own top need, and an explicit top padding is a floor under
    // both (as it is under an outside legend). Added to the explicit padding instead, a host
    // that shares its panels' padding (resolved_padding fed back as padding) counted the title
    // again each round, and a titled panel's plot sat lower than the untitled one beside it
    const auto_pad = (
      padding: Sides,
      default_padding: Required<Sides> = DEFAULT_PLOT_PADDING,
    ): Required<Sides> => {
      const pad = axes_pad(padding, default_padding)
      if (!title_config) return pad
      const own_top = { ...default_padding, t: DEFAULT_PLOT_PADDING.t }
      const titled = pad_for_plot_title(
        axes_pad({ ...padding, t: undefined }, own_top),
        title_config,
        width,
        height,
      )
      return { ...pad, t: Math.max(pad.t, titled.t) }
    }
    const explicit_pad = opts.padding()
    const new_pad = auto_pad(explicit_pad)
    if (!sides_equal(base_pad, new_pad)) base_pad = new_pad
    const { t, b, ...sides } = explicit_pad
    const new_fit_pad =
      t == null && b == null
        ? new_pad
        : auto_pad(sides, filter_padding({ t, b }, DEFAULT_PLOT_PADDING))
    if (!sides_equal(fit_pad, new_fit_pad)) fit_pad = new_fit_pad
    // without explicit sides, the axes' own need is the pad just computed
    const explicit = Object.values(explicit_pad).some((side) => side != null)
    const new_axis_pad = explicit ? auto_pad({}) : new_pad
    if (!sides_equal(axis_pad, new_axis_pad)) axis_pad = new_axis_pad
  })

  const legend_has_explicit_pos = $derived(has_explicit_position(opts.legend()?.style))
  // Legend box, measured in an effect after DOM writes (avoids forced reflows). Re-measured on
  // legend content resize, plot resize and legend style changes.
  const legend_footprint_fallback = opts.legend_footprint_fallback ?? {
    width: 120,
    height: 60,
  }
  let legend_footprint = $state(legend_footprint_fallback)
  // The element legend_footprint was measured on: until it is the rendered legend, laid out
  // (an ancestor's display: none, e.g. an inactive tab, leaves it 0x0), the footprint is the
  // fallback estimate
  let legend_measured_element = $state<HTMLDivElement | undefined>()
  // A legend a host hides with CSS (e.g. a collapsed toggle) is invisible, so it claims no space
  let legend_hidden = $state(false)
  let legend_cells = $state.raw<LegendCellSizes | null>(null)
  let legend_offset = $state({ x: 0, y: 0 })
  $effect(() => {
    void [legend_size_revision, width, height, opts.legend()?.style]
    const element = legend_element
    const size = measured_footprint(element, legend_footprint_fallback)
    const cells = element ? legend_cell_sizes(element) : null
    const hidden = element ? getComputedStyle(element).display === `none` : false
    const offset =
      element && legend_has_explicit_pos
        ? { x: element.offsetLeft, y: element.offsetTop }
        : { x: 0, y: 0 }
    untrack(() => {
      if (size.width !== legend_footprint.width || size.height !== legend_footprint.height) {
        legend_footprint = size
      }
      if (JSON.stringify(cells) !== JSON.stringify(legend_cells)) legend_cells = cells
      if (offset.x !== legend_offset.x || offset.y !== legend_offset.y) legend_offset = offset
      if (hidden !== legend_hidden) legend_hidden = hidden
      const laid_out =
        !element || hidden || (element.offsetWidth > 0 && element.offsetHeight > 0)
      legend_measured_element = laid_out ? element : undefined
    })
  })
  // A legend left to the frame's layout is placed as a column or wrapped into a row below the
  // plot (legend_wraps), both sized from its cells (see legend_cell_sizes)
  const legend_managed = $derived(
    opts.legend()?.layout == null && opts.legend()?.layout_tracks == null,
  )
  const legend_sizes = $derived.by(() => {
    if (!legend_managed || !legend_cells) return undefined
    return {
      column: legend_wrap_size(legend_cells, 0),
      strip: legend_wrap_size(legend_cells, width - 2 * DEFAULT_DECORATION_GAP),
    }
  })

  // A legend the user dragged owns its position; the solver only routes around it
  let legend_is_dragging = $state(false)
  let legend_manual_position = $state<{ x: number; y: number } | null>(null)
  // Cursor offset in the legend and the SVG's client origin, captured at drag start
  let legend_drag_offset = { x: 0, y: 0 }
  let legend_drag_origin = { x: 0, y: 0 }
  const constrain_legend_position = (
    position: { x: number; y: number },
    footprint: { width: number; height: number },
  ): { x: number; y: number } => ({
    x: clamp(position.x, 0, Math.max(0, width - footprint.width)),
    y: clamp(position.y, 0, Math.max(0, height - footprint.height)),
  })
  // Keep a dropped legend inside the plot when the plot or the legend resizes
  $effect(() => {
    if (!legend_manual_position || legend_is_dragging) return
    const { x: coord_x, y: coord_y } = legend_manual_position
    const constrained = constrain_legend_position(legend_manual_position, legend_footprint)
    if (constrained.x !== coord_x || constrained.y !== coord_y)
      legend_manual_position = constrained
  })
  const legend_drag_start = (event: MouseEvent): void => {
    const legend_el = event.currentTarget
    if (!svg_element || !(legend_el instanceof HTMLElement)) return
    legend_is_dragging = true
    // Offset from the cursor to the legend's rendered corner (accounts for transforms)
    const legend_rect = legend_el.getBoundingClientRect()
    const svg_rect = svg_element.getBoundingClientRect()
    legend_drag_offset = {
      x: event.clientX - legend_rect.left,
      y: event.clientY - legend_rect.top,
    }
    legend_drag_origin = { x: svg_rect.left, y: svg_rect.top }
  }
  const legend_drag = (event: MouseEvent): void => {
    if (!legend_is_dragging || !svg_element || !legend_element) return
    legend_manual_position = constrain_legend_position(
      {
        x: event.clientX - legend_drag_origin.x - legend_drag_offset.x,
        y: event.clientY - legend_drag_origin.y - legend_drag_offset.y,
      },
      legend_footprint,
    )
  }
  const legend_drag_end = (): void => {
    legend_is_dragging = false
  }
  // An explicitly styled or dragged legend's rect stays an exclusion for automatic items
  const legend_pinned_rects: Rect[] = $derived(
    legend_element &&
      !legend_hidden &&
      (legend_has_explicit_pos || legend_is_dragging || legend_manual_position)
      ? [{ ...(legend_manual_position ?? legend_offset), ...legend_footprint }]
      : [],
  )

  const legend_item = $derived(
    create_legend_decoration_item({
      enabled:
        opts.legend() != null &&
        opts.legend_visible() &&
        legend_element != null &&
        !legend_hidden &&
        !legend_has_explicit_pos &&
        !legend_is_dragging &&
        !legend_manual_position,
      footprint: legend_footprint,
      column_footprint: legend_sizes?.column,
      strip_footprint: legend_sizes?.strip,
      items: opts.legend_items(),
      config: {
        ...opts.legend(),
        collapsed_groups: legend_collapsed_groups,
        filter_query: legend_filter_query,
      },
    }),
  )
  const ref_lines = $derived(index_ref_lines(opts.ref_lines?.()))
  // What each axis spans: its live range, or a derived x2's forward image of x's
  const domains_on = (axis_scales: AxisScales): Record<FacetAxis, Vec2> =>
    x2_derived() ? { ...ranges.current, x2: axis_scales.x2.domain() as Vec2 } : ranges.current
  const to_ref_line_axes = (domains: Record<FacetAxis, Vec2>, axis_scales: AxisScales) => {
    // a derived x2 resolves its ref lines in derived units through its own scale
    const coord_x = has_x2() ? `x2` : `x`
    const coord_y_2 = opts.has_y2() ? `y2` : `y`
    return {
      ranges: { x: domains.x, x2: domains[coord_x], y: domains.y, y2: domains[coord_y_2] },
      scales: {
        x: axis_scales.x,
        x2: axis_scales[coord_x],
        y: axis_scales.y,
        y2: axis_scales[coord_y_2],
      },
    }
  }
  const pinned_rects = $derived([...legend_pinned_rects, ...(opts.exclusion_rects?.() ?? [])])
  const marginal_pad = $derived(reserve_marginal_pad(opts.marginals()))
  // What was last painted with data, for decorations to stay put (non-reactive)
  let on_screen: DecorationSolution | undefined
  // A legend drag holds the layout (re-solving per mousemove would resize the plot under the
  // cursor), as does a pan unless the frame's own geometry moves; their end re-solves once.
  let held:
    | {
        scene: DecorationScene
        geometry: string
        solution: DecorationSolution
        labeled?: DecorationSolution // also clear of the point labels
      }
    | undefined
  const solved = $derived.by(() => {
    const frame_axis_pad = facet.padding(axis_pad)
    const geometry = JSON.stringify([frame_axis_pad, width, height])
    if (held && (legend_is_dragging || (pan_zoom.is_panning && held.geometry === geometry)))
      return held
    const items = [...(legend_item ? [legend_item] : []), ...(opts.decorations?.() ?? [])]
    // Judged in the plot box before anything moves outside, which would shrink it
    const label_rects = () => {
      const inside = { ...effective_base_pad }
      for (const side of [`t`, `b`, `l`, `r`] as const) inside[side] += marginal_pad[side]
      const inner = create_axis_scales(opts.axes(), ranges.current, inside, width, height)
      return pinned_annotation_rects(ref_lines, to_ref_line_axes(domains_on(inner), inner))
    }
    const scene: DecorationScene = {
      base_pad: effective_base_pad,
      reserved_pad: marginal_pad,
      axis_pad: frame_axis_pad,
      width,
      height,
      // only placed items dodge the data: with none, a pan frame never rebuilds the obstacles
      obstacles_norm: items.length ? opts.obstacles() : [],
      exclusion_rects:
        items.length && ref_lines.length ? [...pinned_rects, ...label_rects()] : pinned_rects,
      items,
      current: on_screen,
    }
    let solution = solve_decorations(scene)
    // A legend or color bar above/below shortens the plot, which can wrap a y/y2 title into more
    // lines than the side padding holds
    const extra_title_height = (axis: `y` | `y2`, side: `l` | `r`): number => {
      if (opts.padding()[side] != null || !axis_shown(axis) || opts.facet_layout()) return 0
      const config = measured_axis_config(axis)
      const title_height = ({ t, b }: Required<Sides>) =>
        resolve_axis_title_layout(config, axis_title_wrap_width(false, height - t - b)).height
      return Math.max(0, title_height(solution.pad) - title_height(effective_base_pad))
    }
    const l = marginal_pad.l + extra_title_height(`y`, `l`)
    const r = marginal_pad.r + extra_title_height(`y2`, `r`)
    if (l > marginal_pad.l || r > marginal_pad.r) {
      scene.reserved_pad = { ...marginal_pad, l, r }
      solution = solve_decorations(scene)
    }
    held = { scene, geometry, solution }
    return held
  })
  // pad, scales and ticks keep their identity while their values hold, so a data change
  // (which re-runs the solver) doesn't re-project every mark when no axis moved
  let last_pad: Required<Sides> | undefined
  const pad = $derived.by(() => {
    const next = solved.solution.pad
    if (!last_pad || !sides_equal(last_pad, next)) last_pad = next
    return last_pad
  })
  const outside_pad = $derived.by(() => {
    const bands = { t: 0, b: 0, l: 0, r: 0 }
    for (const placement of solved.solution.placements) {
      const { location, side, footprint } = placement
      if (location !== `outside`) continue
      if (side === `top`) bands.t = Math.max(bands.t, placement.y + footprint.height)
      else if (side === `bottom`) bands.b = Math.max(bands.b, height - placement.y)
      else if (side === `left`) bands.l = Math.max(bands.l, placement.x + footprint.width)
      else if (side === `right`) bands.r = Math.max(bands.r, width - placement.x)
    }
    return bands
  })
  const chart_width = $derived(Math.max(1, width - pad.l - pad.r))
  const chart_height = $derived(Math.max(1, height - pad.t - pad.b))

  type AxisScales = ReturnType<typeof create_axis_scales>
  let last_scales: { key: string; derive?: Partial<AxisDerive>; value: AxisScales } | undefined
  const scales = $derived.by(() => {
    const axes = opts.axes()
    const { current } = ranges
    // keyed by each axis's tick scheme, so a derived x2 going from inherited log to explicit
    // linear rebuilds its scale
    const key = JSON.stringify([
      FACET_AXES.map((axis) => [requested_tick_type(axis), current[axis]]),
      pad,
      width,
      height,
    ])
    // derive's callbacks can't be keyed by JSON, so they are compared by identity
    const { forward, inverse } = axes.x2.derive ?? {}
    const cached_derive = last_scales?.derive
    if (
      last_scales?.key !== key ||
      cached_derive?.forward !== forward ||
      cached_derive?.inverse !== inverse
    ) {
      last_scales = {
        key,
        derive: { forward, inverse },
        value: create_axis_scales(axes, current, pad, width, height),
      }
    }
    return last_scales.value
  })
  // Each axis's px per unit of its transformed metric (see axis_transform), handed back while
  // within 1e-9 so layout keyed on it reruns on zoom or resize, not per pan
  let last_px_per_unit: Record<FacetAxis, number> | undefined
  const px_per_unit = $derived.by(() => {
    const next = Object.fromEntries(
      FACET_AXES.map((axis) => {
        const { forward } = axis_transform(tick_scale_type(axis))
        const [[dom_lo, dom_hi], [px_lo, px_hi]] = [
          scales[axis].domain(),
          scales[axis].range(),
        ]
        return [axis, (px_hi - px_lo) / (forward(dom_hi) - forward(dom_lo))]
      }),
    ) as Record<FacetAxis, number>
    const prev = last_px_per_unit
    // non-finite (a derived x2's NaN domain) counts as unchanged, so it reruns nothing
    const near = (axis: FacetAxis) =>
      prev !== undefined &&
      (Math.abs(next[axis] - prev[axis]) <= 1e-9 * Math.abs(next[axis]) ||
        (!Number.isFinite(next[axis]) && !Number.isFinite(prev[axis])))
    return FACET_AXES.every(near) && prev ? prev : (last_px_per_unit = next)
  })
  let last_ticks: Record<FacetAxis, number[]> | undefined
  const ticks = $derived.by(() => {
    const next = compute_ticks(scales, ranges.current)
    const prev = last_ticks
    if (prev && FACET_AXES.every((axis) => same_values(prev[axis], next[axis]))) return prev
    return (last_ticks = next)
  })
  const axis_domains = $derived(domains_on(scales))
  // Unlabeled minor ticks of log axes (on unless the axis sets minor_ticks: false)
  const minor_ticks = $derived(
    Object.fromEntries(
      FACET_AXES.map((axis) => {
        const show =
          get_scale_type_name(tick_scale_type(axis)) === `log` &&
          opts.axes()[axis].minor_ticks !== false &&
          ticks[axis].length > 0
        const minor = show ? generate_log_minor_ticks(axis_domains[axis], ticks[axis]) : []
        return [axis, placeable(axis, minor)]
      }),
    ) as Record<FacetAxis, number[]>,
  )
  // Ref lines on a data-less x2/y2 (whose scales are [0, 1] sentinels) resolve against the
  // primary axis, so charts without secondary axes still honour `x_axis: 'x2'`
  const ref_line_axes = $derived(to_ref_line_axes(axis_domains, scales))
  // Free annotations also dodge the auto-placed point labels, laid out in the solved plot box.
  // Labels at a caller's fixed offset are the caller's to keep clear
  const labeled_solution = $derived.by(() => {
    const { scene, solution, labeled } = solved
    if (!scene.items.some(({ kind }) => kind === `free-annotation`)) return solution
    if (labeled && (legend_is_dragging || pan_zoom.is_panning)) return labeled
    const label_rects = Object.values(opts.point_labels?.() ?? {}).map((label) => ({
      ...label,
      x: label.x - label.width / 2,
      y: label.y - label.height / 2,
    }))
    return (solved.labeled = label_rects.length
      ? solve_decorations({ ...scene, label_rects })
      : solution)
  })
  const decoration_solution = $derived(
    ref_lines.length === 0
      ? labeled_solution
      : solve_reference_annotations({
          base_solution: labeled_solution,
          base_pad: pad,
          width,
          height,
          obstacles: opts.obstacles,
          lines: ref_lines,
          ...ref_line_axes,
        }),
  )
  // Only spots picked with data in view are worth keeping, and a hovered legend isn't where the
  // solver put it. At most one frame waits, as none runs while the page is hidden
  let to_paint: DecorationSolution | undefined
  $effect(() => {
    if (!solved.scene.obstacles_norm.length || legend_tween.locked()) return
    if (!to_paint) {
      requestAnimationFrame(() => {
        on_screen = to_paint
        to_paint = undefined
      })
    }
    to_paint = decoration_solution
  })
  const legend_placement = $derived(get_decoration_placement(decoration_solution, `legend`))
  // A managed legend below the plot wraps into a row; a dragged or dropped one keeps the wrap
  // it had (last_below: non-reactive memory of the solver's side)
  let last_below = false
  const legend_wraps = $derived.by(() => {
    if (!legend_is_dragging && !legend_manual_position) {
      last_below =
        legend_placement?.location === `outside` && legend_placement.side === `bottom`
    }
    return legend_managed && last_below
  })
  // Everything a tooltip must dodge: solver placements plus the pinned/dragged decorations
  const exclusion_rects = $derived([
    ...pinned_rects,
    ...decoration_placement_rects(decoration_solution),
  ])

  // Use the same adaptive y/y2 bands for title placement that padding and PlotAxis render
  const tick_label_widths = $derived.by(() => {
    const extent = { start: height - pad.b, end: pad.t }
    const band = (axis: FacetAxis) =>
      resolve_tick_layout(
        measured_axis(
          measured_axis_config(axis),
          ticks[axis],
          scales[axis],
          extent,
          tick_font,
        ),
        chart_height,
        axis,
      ).band
    return { y_max: band(`y`), y2_max: band(`y2`) }
  })
  // Outside x/x2 titles move past the rendered tick-label band, and a wrapped title (centered on
  // its point, which padding reserves for its first line only) by its extra lines
  const x_title_shift = (axis: `x` | `x2`): number => {
    const config = measured_axis_config(axis)
    const extent = { start: 0, end: width }
    const { band } = resolve_tick_layout(
      measured_axis(config, ticks[axis], scales[axis], extent, tick_font),
      chart_width,
      axis,
    )
    const title = resolve_axis_title_layout(
      stable_axes[axis],
      axis_title_wrap_width(true, chart_width),
    )
    return tick_band_shift(config, band) + Math.max(0, (title.height - title.line_height) / 2)
  }
  // Each axis title's center: PlotAxes draws the titles there and marginal strips line their
  // own value-axis titles up with them
  const axis_title_points = $derived.by((): Record<FacetAxis, { x: number; y: number }> => {
    const shift = (axis: FacetAxis) => stable_axes[axis].label_shift ?? {}
    const center_x = pad.l + chart_width / 2
    const center_y = pad.t + chart_height / 2
    return {
      x: {
        x: center_x + (shift(`x`).x ?? 0),
        y: height - pad.b + AXIS_TITLE_OFFSET + (shift(`x`).y ?? 0) + x_title_shift(`x`),
      },
      x2: {
        x: center_x + (shift(`x2`).x ?? 0),
        y: Math.max(12, pad.t - (shift(`x2`).y ?? AXIS_TITLE_OFFSET)) - x_title_shift(`x2`),
      },
      y: {
        x: y_axis_label_x(stable_axes.y, pad.l, tick_label_widths.y_max, chart_height),
        y: center_y + (shift(`y`).y ?? 0),
      },
      y2: {
        x: y2_axis_label_x(
          stable_axes.y2,
          width,
          pad.r,
          tick_label_widths.y2_max,
          chart_height,
        ),
        y: center_y + (shift(`y2`).y ?? 0),
      },
    }
  })

  const legend_tween = create_placed_tween({
    placement: () =>
      opts.legend_visible() && legend_placement
        ? { x: legend_placement.x, y: legend_placement.y }
        : null,
    dims: () => ({ width, height }),
    responsive: () => opts.legend()?.responsive ?? false,
    element: () => legend_element,
    tween: () => opts.legend()?.tween,
    on_element_resize: () => (legend_size_revision += 1),
    // Re-tween whenever the solved rect moves, not just when it changes side
    placement_revision: () => decoration_placement_revision(legend_placement),
    // Freeze the tweened coords mid-drag; a dropped legend snaps to where it was left
    suspended: () => legend_is_dragging,
    manual_position: () => legend_manual_position,
  })

  // The axes a gesture or `view` write may set: not a data-less x2/y2 ([0, 1] sentinel) nor a
  // y2 derived from y
  const settable_axes = () =>
    FACET_AXES.filter(
      (axis) =>
        axis_shown(axis) &&
        (axis !== `y2` || y2_sync.mode === `none`) &&
        (axis !== `x2` || !x2_derived()),
    )
  const pan_zoom = create_pan_zoom({
    axes: settable_axes,
    ranges: () => ranges.current,
    scale_type: (axis) => opts.axes()[axis].scale_type,
    plot_bounds: () => ({ x: pad.l, y: pad.t, width: chart_width, height: chart_height }),
    pan: opts.pan,
    set_range: synced_facet.update_range,
    svg: () => svg_element,
    on_drag_move: opts.on_drag_move,
    on_rect_select: opts.on_rect_select,
    on_rect_zoom: (start, current) => {
      // The live range keeps reversed axes reversed; x2/y2 only with data behind them
      const zoom_axis = (axis: FacetAxis, from_px: number, to_px: number) => {
        if (!settable_axes().includes(axis)) return null
        const range = invert_rect_range(scales[axis], from_px, to_px, ranges.current[axis])
        if (range) synced_facet.update_range(axis, range)
        return range
      }
      if (!zoom_axis(`x`, start.x, current.x)) return
      zoom_axis(`x2`, start.x, current.x)
      zoom_axis(`y`, start.y, current.y)
      // A synced y2 already followed the y zoom above; the bridge drops this one
      zoom_axis(`y2`, start.y, current.y)
    },
    on_reset: () => {
      if (facet.reset_ranges()) return
      ranges.current = snapshot_ranges(ranges.initial)
      apply_y2_sync()
    },
  })

  // Two-way `view` sync, compared by value so a host mirroring a write back isn't a new zoom.
  // A differing `view` at mount beats the first auto-range mirror. Only settable axes take
  // part, so plots linked by one `view` leave the others' axes as they found them.
  const { view } = opts
  if (view) {
    let host_view_pending = untrack(view.get) != null
    // The host's view with this plot's settable axes at their live ranges
    const own_view = (): Partial<AxisRanges> => {
      const own = { ...untrack(view.get) }
      for (const axis of settable_axes()) own[axis] = [...ranges.current[axis]] as Vec2
      return own
    }
    $effect(() => {
      const [own, shown] = [own_view(), untrack(view.get)]
      const in_sync = (axis: FacetAxis) =>
        shown?.[axis] && own[axis] && vec2_equal(shown[axis], own[axis])
      const axes = settable_axes()
      const host_wins =
        host_view_pending && axes.some((axis) => shown?.[axis] && !in_sync(axis))
      host_view_pending = false
      if (!host_wins && !axes.every(in_sync)) view.set(own)
    })
    $effect(() => {
      const shown = view.get() ?? {}
      // A write the plot cannot show (non-finite, non-positive on a log axis) goes back corrected
      let rejected = false
      for (const axis of untrack(settable_axes)) {
        const range = shown[axis]
        if (!range) continue
        const differs = () => untrack(() => !vec2_equal(range, ranges.current[axis]))
        const log = untrack(() => get_scale_type_name(opts.axes()[axis].scale_type) === `log`)
        if (differs() && (log ? is_log_range(range) : range.every(Number.isFinite)))
          synced_facet.update_range(axis, [...range] as Vec2)
        rejected ||= differs()
      }
      if (rejected) view.set(untrack(own_view))
    })
  }

  const target = {
    get width() {
      return width
    },
    set width(value: number) {
      width = value
    },
    get height() {
      return height
    },
    set height(value: number) {
      height = value
    },
    get svg_element() {
      return svg_element
    },
    set svg_element(element: SVGElement | null) {
      svg_element = element
    },
    get tick_font() {
      return tick_font
    },
    set tick_font(font: Readonly<FontSpec> | undefined) {
      tick_font = font
    },
    get legend_element() {
      return legend_element
    },
    set legend_element(element: HTMLDivElement | undefined) {
      legend_element = element
    },
    get legend_filter_query() {
      return legend_filter_query
    },
    set legend_filter_query(query: string) {
      legend_filter_query = query
    },
    // Series the legend is hovering, dimmed by the charts' marks
    get hovered_series_idx() {
      return hovered_series_idx
    },
    set hovered_series_idx(idx: number | null) {
      hovered_series_idx = idx
    },
    // Opacity of a series' marks: faded while the legend hovers another series
    series_opacity: (series_idx: number): number =>
      hovered_series_idx !== null && hovered_series_idx !== series_idx ? 0.25 : 1,
    get hovered_ref_line_idx() {
      return hovered_ref_line_idx
    },
    set hovered_ref_line_idx(idx: number | null) {
      hovered_ref_line_idx = idx
    },
    clip_path_id,
    facet: synced_facet,
    pan_zoom,
    legend_tween,
    legend_drag_start,
    legend_drag,
    legend_drag_end,
    // Pixel scale of a value axis whose log floor holds bar bases and whisker lows at the
    // axis minimum instead of NaN. The floor is the scale's own (positive) domain, as the
    // view's range can reach below zero on a log axis switched to over signed data.
    value_scale: (axis: FacetAxis, axis_scales = scales) =>
      log_floor_scale(
        axis_scales[axis],
        opts.axes()[axis].scale_type,
        axis_scales[axis].domain(),
      ),
    // Whether a pixel lies in the plot area, edges included
    in_plot: (coord_x: number, coord_y: number): boolean =>
      coord_x >= pad.l &&
      coord_x <= width - pad.r &&
      coord_y >= pad.t &&
      coord_y <= height - pad.b,
  }
  return with_getters(target, {
    // whether the legend's footprint is measured (or none shows), not the estimate: a legend
    // about to mount has no element yet, so it is unmeasured too
    legend_measured: () =>
      !opts.legend_visible() ||
      (legend_element
        ? legend_measured_element === legend_element
        : Boolean(opts.legend()?.shared)),
    legend_collapsed_groups: () => legend_collapsed_groups,
    ref_lines: () => ref_lines,
    on_ref_line_click: () => opts.on_ref_line_click?.(),
    on_ref_line_hover: () => opts.on_ref_line_hover?.(),
    // Ranges/scales the reference lines resolve against (x2/y2 alias x/y until they carry data)
    ref_line_axes: () => ref_line_axes,
    legend_is_dragging: () => legend_is_dragging,
    // Where a dragged legend was dropped (null while the solver owns its position)
    legend_manual_position: () => legend_manual_position,
    axes: () => stable_axes,
    ranges: () => ranges,
    effective_base_pad: () => effective_base_pad,
    pad: () => pad,
    fit_pad: () => fit_pad,
    chart_width: () => chart_width,
    chart_height: () => chart_height,
    scales: () => scales,
    px_per_unit: () => px_per_unit,
    ticks: () => ticks,
    minor_ticks: () => minor_ticks,
    axis_domains: () => axis_domains,
    tick_label_widths: () => tick_label_widths,
    axis_title_points: () => axis_title_points,
    title_config: () => title_config,
    outside_pad: () => outside_pad,
    decoration_solution: () => decoration_solution,
    legend_placement: () => legend_placement,
    legend_wraps: () => legend_wraps,
    legend_strip: () => legend_sizes?.strip,
    exclusion_rects: () => exclusion_rects,
    has_x2,
    has_y2: opts.has_y2,
    // The controls' range reset targets: x2/y2 only while they carry data
    controls_auto_ranges: () => {
      const { auto } = xy_auto
      return {
        ...auto,
        x2: opts.has_x2() ? auto.x2 : undefined,
        y2: opts.has_y2() ? auto.y2 : undefined,
      }
    },
    legend_visible: opts.legend_visible,
  })
}

// === Pan anchor ===
// A pan only translates the plot, so mid-pan marks keep the projection of the view it started
// from (`scales`) and are moved by `transform` instead of re-rendered. Marks cropped to the
// view keep `reach` px past each side along `cropped_axes` and re-anchor once the pan uncovers
// more than that. `scalable` marks (a bitmap) also follow a zoom or resize, scaled until it
// passes 2x either way; others re-anchor on any. `max_reach` (px) caps the reach, for marks
// that pay a repaint per re-anchor but none per frame. Call during component init.
export function create_pan_anchor(
  frame: Pick<
    CartesianFrame,
    `scales` | `px_per_unit` | `pad` | `chart_width` | `chart_height` | `pan_zoom`
  >,
  enabled: () => boolean,
  cropped_axes: readonly FacetAxis[],
  { scalable = false, max_reach }: { scalable?: boolean; max_reach?: () => number } = {},
) {
  type Anchor = Pick<CartesianFrame, `scales` | `px_per_unit` | `pad`>
  // live px = scale * anchor px + offset along one axis
  type AxisMap = { scale: number; offset: number }
  let anchor: Anchor | null = null
  const view = $derived.by(() => {
    const { scales, px_per_unit, pad } = frame
    // the view at rest is the anchor a gesture starts from, also when a wheel's first notch
    // moves the view in the flush that starts it
    if (!frame.pan_zoom.is_panning) anchor = { scales, px_per_unit, pad }
    if (!frame.pan_zoom.is_panning || !enabled()) {
      return { scales, reach: { x: 0, y: 0 }, maps: null }
    }
    const map_of = (from: Anchor, axis: FacetAxis): AxisMap => {
      const [dom_lo, dom_hi] = from.scales[axis].domain()
      const [px_lo, px_hi] = from.scales[axis].range()
      const live_lo = scales[axis](dom_lo)
      const ratio = (scales[axis](dom_hi) - live_lo) / (px_hi - px_lo)
      // a pan's ratio is 1 up to float dust, which must not turn its translate into a matrix
      const scale = scalable && Math.abs(ratio - 1) > 1e-9 ? ratio : 1
      return { scale, offset: live_lo - scale * px_lo }
    }
    const cap = max_reach?.() ?? Infinity
    const reach = { x: Math.min(frame.chart_width, cap), y: Math.min(frame.chart_height, cap) }
    // px of the live view the anchor's no longer covers on either side, within its reach
    // (anchor px, so zooming out by 2x halves it), and within 2x of its zoom. An axis without a
    // finite projection (a derived x2's) has no marks to move.
    const holds = (from: Anchor, axis: FacetAxis): boolean => {
      const { scale, offset } = map_of(from, axis)
      if (!Number.isFinite(scale) || !Number.isFinite(offset)) return true
      const [ends, live] = [from.scales[axis].range(), scales[axis].range()]
      const [lo, hi] = ends
        .map((px) => scale * px + offset)
        .toSorted((px_a, px_b) => px_a - px_b)
      const uncovered = Math.max(lo - Math.min(...live), Math.max(...live) - hi, 0)
      const within_zoom = scale >= 0.5 && scale <= 2
      return within_zoom && uncovered <= scale * reach[axis.startsWith(`x`) ? `x` : `y`]
    }
    const prev = anchor
    const valid =
      prev !== null &&
      (scalable || (prev.px_per_unit === px_per_unit && prev.pad === pad)) &&
      cropped_axes.every((axis) => holds(prev, axis))
    const current = valid ? prev : (anchor = { scales, px_per_unit, pad })
    const maps = Object.fromEntries(
      FACET_AXES.map((axis) => [axis, map_of(current, axis)]),
    ) as Record<FacetAxis, AxisMap>
    return { scales: current.scales, reach, maps }
  })
  // Apart, so that consumers re-run only when the anchor moves, not with the shift per frame
  const scales = $derived(view.scales)
  const reach_x = $derived(view.reach.x)
  const reach_y = $derived(view.reach.y)
  const reach = $derived({ x: reach_x, y: reach_y })
  const held = $derived(view.maps !== null)
  const target = {
    // SVG transform of marks drawn on these axes (none unless anchored mid-pan): a translate,
    // or for scalable marks mid-zoom a matrix
    transform: (x_axis: `x` | `x2`, y_axis: `y` | `y2`): string | undefined => {
      const { maps } = view
      if (!maps) return undefined
      const [map_x, map_y] = [maps[x_axis], maps[y_axis]]
      if (map_x.scale !== 1 || map_y.scale !== 1) {
        return `matrix(${map_x.scale} 0 0 ${map_y.scale} ${map_x.offset} ${map_y.offset})`
      }
      return map_x.offset || map_y.offset
        ? `translate(${map_x.offset} ${map_y.offset})`
        : undefined
    },
  }
  return with_getters(target, {
    scales: () => scales,
    // whether marks keep the anchor's projection (mid-pan), else they follow the live view
    held: () => held,
    reach: () => reach,
  })
}
