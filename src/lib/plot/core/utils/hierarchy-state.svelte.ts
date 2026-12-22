// Geometry-agnostic reactive state shared by Sunburst and Treemap (ingestion, zoom,
// hover/tooltip, legend muting, coloring, color-bar layout, keyboard). Each chart supplies
// its projection via the `visible`, `node_center` and `legend_points` hooks.

import { figure_sources, json_source, type ExportSources } from 'svelte-widgets/export'
import { rows_to_csv, type CsvCell } from 'svelte-widgets/format'
import { focus_within } from 'svelte-widgets/attachments'
import { is_modifier_chord } from 'svelte-widgets/shortcuts'
import { label_to_text } from 'svelte-widgets/utils'
import type ColorBar from '#lib/plot/core/components/ColorBar.svelte'
import {
  closest_data_idx,
  is_activation_key,
  pointer_pos,
} from '#lib/plot/core/interactions.ts'
import { type Sides, filter_padding } from '#lib/plot/core/layout.ts'
import {
  type PlotTitleProp,
  normalize_plot_title,
  pad_for_plot_title,
} from '#lib/plot/core/plot-title.ts'
import { on_fonts_ready } from '#lib/plot/core/text-metrics.ts'
import type { ColorScale, LegendConfig, LegendItem } from '#lib/plot/core/types.ts'
import type { TooltipProp } from '#lib/tooltip/index.ts'
import {
  ancestor_chain,
  arrow_nav_target,
  color_bar_layout,
  type ColorBarSide,
  compute_metric_colors,
  compute_node_dim,
  compute_node_infos,
  format_metric,
  hierarchy_legend_items,
  node_handler_props,
  resolve_label_font,
  selection_within,
  toggle_muted,
} from '#lib/plot/core/utils/hierarchy-chart.ts'
import { is_finite_number } from '#lib/utils.ts'
import { resolve_legend_visibility } from '#lib/plot/core/utils/series-visibility.ts'
import type {
  MaxChildren,
  OtherBucketInfo,
  PositionedArc,
  SunburstLabelText,
  SunburstLayoutOptions,
  SunburstNode,
  SunburstNodeHandlerProps,
  SunburstSort,
  SunburstValueMode,
} from '#lib/plot/core/utils/hierarchy-layout.ts'
import {
  caps_children,
  compute_sunburst_layout,
} from '#lib/plot/core/utils/hierarchy-layout.ts'
import { type ComponentProps, type Snippet, tick, untrack } from 'svelte'
import { SvelteSet } from 'svelte/reactivity'

const TITLE_GAP = 6 // px between the title and the chart

type Point = { x: number; y: number }
type NodeProps<Metadata extends Record<string, unknown>> = SunburstNodeHandlerProps<Metadata>

// Shared public props; geometry options and content snippets stay on each component.
export interface HierarchyChartProps<Metadata extends Record<string, unknown>> {
  // Root node, or an array of top-level nodes, each with a label, value and optional children
  data?: SunburstNode<Metadata> | SunburstNode<Metadata>[]
  // How node values combine: `leaf-sum` (default) sums leaves, `total` trusts each node's own value, `remainder` adds it on top of its children's sum
  value_mode?: SunburstValueMode
  // Sibling order: `descending` or `ascending` by value, `none` keeps input order
  sort?: SunburstSort
  // Brightens colors inherited from the top-level ancestor by this much per depth level (0 keeps them identical)
  level_lighten?: number
  // Aggregate sibling nodes below this fraction of the total into one 'Other'
  // node per parent (only when >= 2 qualify); 0 disables
  min_fraction?: number
  // Children kept per parent, largest first; 0 (default) is unlimited. An array caps each
  // depth on its own: `[0, 5]` keeps every top-level node and five children under each. Not
  // a hard cap: a parent one child over the limit keeps it rather than bucket a single sibling
  max_children?: MaxChildren
  // Label of the bucket created by `min_fraction` and `max_children` (default `Other`); a function receives the bucket's count and value
  other_label?: string | ((bucket: OtherBucketInfo) => string)
  max_depth?: number // levels shown below the current zoom root (0 = all)
  // Whether arcs or cells show text labels at all
  show_labels?: boolean
  label_text?: SunburstLabelText // what labels display (plotly textinfo equivalent)
  // Clicking a node with children zooms into it; off leaves clicks to `on_node_click`
  zoom_on_click?: boolean
  zoom_root_id?: string | number | null // id of the node the view is rooted on
  show_breadcrumbs?: boolean // clickable ancestor trail when zoomed
  // Color by a numeric metadata field or a computed value. The field's tooltip
  // format stays independent of the color bar's tick labels and visibility.
  color_values?:
    | {
        key: string
        // Compare rates in [0, 1] against this metadata field in percentage points.
        baseline_key?: string
        format?: string
        missing_color?: string
        // Source paths grouped by reason in the controls, even for zero-area items.
        gaps?: Record<string, readonly string[]>
        // Sum [numerator, denominator] leaf pairs for branches and folded groups.
        ratio?: { unit: string; items: string }
      }
    | ((node: PositionedArc<Metadata>) => number | null)
  color_scale?: ColorScale // value_range defaults to the metric's [min, max]
  color_bar?: ComponentProps<typeof ColorBar> | null // null hides it
  color_bar_side?: ColorBarSide // side reserved for vertical color bars
  // d3-format specifier for node values in labels and tooltips (default `,`)
  value_format?: string
  value_unit?: string // suffix for the area value, e.g. LOC
  // Text drawn above the chart, or a config with subtitle, alignment and font overrides
  title?: PlotTitleProp
  // Space in px around the chart (and its title) inside its container
  padding?: Sides
  // Legend placement and styling; null hides it
  legend?: LegendConfig | null
  // Shows one legend entry per top-level node; off unless set, since nodes are labelled in place
  show_legend?: boolean
  // Snippet that replaces the hover tooltip content, or false to hide it
  tooltip?: TooltipProp<NodeProps<Metadata>>
  // Called when a node is clicked or activated by keyboard
  on_node_click?: (data: NodeProps<Metadata> & { event: MouseEvent | KeyboardEvent }) => void
  // Called with the hovered node, or null when the pointer or focus leaves it
  on_node_hover?: (
    data: (NodeProps<Metadata> & { event: MouseEvent | FocusEvent }) | null,
  ) => void
  // Called after the view root changes by zooming, with the new root or null for the data root
  on_zoom?: (data: { root: NodeProps<Metadata> | null }) => void
  // Extra header buttons rendered next to the built-in fullscreen and controls toggles
  header_controls?: Snippet<[{ height: number; width: number; fullscreen: boolean }]>
  // Snippet rendered at the end of the settings pane, given the current zoom root id
  controls_extra?: Snippet<[{ zoom_root_id: string | number | null }]>
}

// Reactive inputs arrive as thunks so each derived below only tracks what it reads
interface HierarchyChartOptions<Metadata extends Record<string, unknown>> {
  // Picks the `data-<chart>-node-idx` attribute and CSS variable namespace.
  readonly chart: `sunburst` | `treemap`
  // Unique per instance so multiple charts on one page don't collide on pattern SVG ids
  readonly uid: string
  readonly default_padding: Required<Sides>
  // Selector of elements whose double-click must not reset the zoom (own click action)
  readonly dblclick_ignore?: string

  readonly data: () => SunburstNode<Metadata> | SunburstNode<Metadata>[]
  // The view root and opened buckets come from the state itself (see `layout`)
  readonly layout_options: () => Omit<
    SunburstLayoutOptions,
    `zoom_root_id` | `expanded_parents`
  > & { min_fraction: number; max_children: MaxChildren }
  readonly label_text: () => SunburstLabelText | null
  readonly value_format: () => string
  readonly value_unit: () => string
  readonly title: () => PlotTitleProp | undefined
  readonly padding: () => Sides
  readonly color_values: () => HierarchyChartProps<Metadata>[`color_values`]
  readonly color_scale: () => ColorScale
  readonly color_bar: () => ComponentProps<typeof ColorBar> | null
  readonly color_bar_side: () => ColorBarSide
  readonly legend: () => LegendConfig | null
  readonly show_legend: () => boolean | undefined
  readonly zoom_on_click: () => boolean
  // Passed by charts that gate role=button on clickability; adds `clickable` to node infos
  readonly clickable?: (arc: PositionedArc<Metadata>) => boolean

  readonly zoom_root_id: () => string | number | null
  readonly set_zoom_root_id: (value: string | number | null) => void
  readonly set_hovered: (value: boolean) => void
  readonly fullscreen: () => boolean
  readonly set_fullscreen: (value: boolean) => void

  readonly on_node_click: NonNullable<HierarchyChartProps<Metadata>[`on_node_click`]>
  readonly on_node_hover: NonNullable<HierarchyChartProps<Metadata>[`on_node_hover`]>
  readonly on_zoom: NonNullable<HierarchyChartProps<Metadata>[`on_zoom`]>

  // Geometry hooks supplied by the chart
  readonly visible: (idx: number) => boolean // is this node currently rendered?
  readonly node_center: (idx: number) => Point | null // container (pad-offset) px
  readonly legend_points: () => Point[] // settled node centers the legend avoids
  readonly focus_after_zoom: () => void // keyboard zoom left the focused node unmounted
}

export class HierarchyChartState<
  Metadata extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly #opts: HierarchyChartOptions<Metadata>
  readonly chart: `sunburst` | `treemap`
  readonly node_attr: string
  // Depth-1 category ids muted via legend toggle (dimmed, not removed: stable layout)
  readonly muted_ids = new SvelteSet<string | number>()

  svg_element: SVGSVGElement | null = $state(null)
  wrapper: HTMLDivElement | undefined = $state()
  // Container size, bound by the chart's ChartShell
  width = $state(0)
  height = $state(0)
  hovered_idx: number | null = $state(null)
  hover_info: NodeProps<Metadata> | null = $state(null)
  hover_pos: Point = $state({ x: 0, y: 0 })
  // Parents whose bucket the user opened (children stay unbucketed); cleared on reset
  expanded_parents = new SvelteSet<string | number>()
  // Whether `hover_pos` is a live cursor (vs a keyboard-focused node center)
  hover_at_pointer = $state(false)
  focused_idx: number | null = $state(null)
  colorbar_size: { width: number; height: number } = $state({ width: 0, height: 0 })
  // Bumped once webfonts resolve so labels measured against fallback fonts re-fit
  #font_metrics_revision = $state(0)

  // Must be constructed during component init: the effects below need an owner
  constructor(opts: HierarchyChartOptions<Metadata>) {
    this.#opts = opts
    this.chart = opts.chart
    this.node_attr = `data-${opts.chart}-node-idx`
    // New arcs (a data update, e.g. a notebook slider streaming it) renumber nodes: move
    // index-based hover/focus state to its node's new index by id, so the tooltip survives
    // updates that keep the node, and clear it only once the node is gone. Pre-effect, so no
    // frame highlights whatever node took over the old index. untrack: writing hover state
    // must not re-trigger this effect.
    let prev_arcs: PositionedArc<Metadata>[] = []
    $effect.pre(() => {
      const { arcs } = this
      untrack(() => {
        const idx_by_id = new Map(arcs.map((arc, idx) => [arc.id, idx]))
        const relocate = (idx: number | null): number | null => {
          const id = idx == null ? undefined : prev_arcs[idx]?.id
          return id === undefined ? null : (idx_by_id.get(id) ?? null)
        }
        const [hovered_idx, focused_idx] = [
          relocate(this.hovered_idx),
          relocate(this.focused_idx),
        ]
        prev_arcs = arcs
        this.focused_idx = focused_idx
        if (!this.hover_info) this.hovered_idx = hovered_idx // legend hover: dimming only
        else if (hovered_idx == null) this.set_hover(null)
        else {
          this.hovered_idx = hovered_idx
          this.hover_info = this.#node_props(arcs[hovered_idx])
          // a keyboard-focused tooltip sits on its node, so follows it; a pointer one stays put
          if (!this.hover_at_pointer)
            this.hover_pos = this.#opts.node_center(hovered_idx) ?? this.hover_pos
        }
      })
    })
    $effect(() => on_fonts_ready((revision) => (this.#font_metrics_revision = revision)))
  }

  // `$derived.by` throughout: `#opts` is assigned in the constructor, so a bare
  // `$derived(...)` referencing it reads as use-before-init
  layout = $derived.by(() => {
    const opts = this.#opts.layout_options()
    // zoom_root_id is read only while bucketing measures against the view root; else a
    // zoom would rebuild the layout (re-measuring every label) for an identical result
    const bucketing = opts.min_fraction > 0 || caps_children(opts.max_children)
    return compute_sunburst_layout(this.#opts.data(), {
      ...opts,
      ratio_key: this.ratio_key,
      baseline_key: this.ratio_key ? this.color_field?.baseline_key : undefined,
      expanded_parents: this.expanded_parents,
      zoom_root_id: bucketing ? this.#opts.zoom_root_id() : null,
    })
  })
  arcs = $derived(this.layout.arcs)
  // Resolve the zoom root; stale ids (e.g. after a data swap) fall back to the root
  zoom_root = $derived.by(
    () => this.arcs.find((arc) => arc.id === this.#opts.zoom_root_id()) ?? this.layout.root,
  )
  zoomed = $derived((this.zoom_root?.depth ?? 0) > 0)
  breadcrumb_arcs = $derived(ancestor_chain(this.arcs, this.zoom_root))

  title_config = $derived.by(() => normalize_plot_title(this.#opts.title()))
  // Around title and chart; `pad` adds the title's height (and a gap below it) to the top
  outer_pad = $derived.by(() =>
    filter_padding(this.#opts.padding(), this.#opts.default_padding),
  )
  pad = $derived.by(() => {
    void this.#font_metrics_revision
    const pad = pad_for_plot_title(this.outer_pad, this.title_config, this.width, this.height)
    return pad.t > this.outer_pad.t ? { ...pad, t: pad.t + TITLE_GAP } : pad
  })
  has_title = $derived(this.pad.t > this.outer_pad.t) // false for blank titles
  cbar = $derived.by(() =>
    color_bar_layout({
      color_bar: this.color_bar,
      side: this.#opts.color_bar_side(),
      measured: this.colorbar_size,
      avail_width: Math.max(0, this.width - this.pad.l - this.pad.r),
      avail_height: Math.max(0, this.height - this.pad.t - this.pad.b),
      pad: this.pad,
      tick_space_var: `--${this.chart}-colorbar-tick-space`,
    }),
  )
  inner_width = $derived(this.cbar.inner_width)
  inner_height = $derived(this.cbar.inner_height)
  plot_left = $derived(this.cbar.plot_left)

  color_values = $derived.by(() => this.#opts.color_values())
  color_field = $derived.by(() => {
    const field = this.color_values
    if (!field || typeof field === `function`) return null
    // Both endpoints of the scale are already in percentage points.
    if (
      field.baseline_key &&
      [field.format, this.color_bar?.tick_format].some((fmt) => fmt && /[%p]$/.test(fmt))
    )
      throw new TypeError(
        `baseline_key uses percentage points. Use a numeric format such as +.2f`,
      )
    return field
  })
  ratio_key = $derived(this.color_field?.ratio ? this.color_field.key : undefined)
  #raw_value({ metadata, ratio }: PositionedArc<Metadata>, baseline = false): number | null {
    const key = baseline ? this.color_field?.baseline_key : this.color_field?.key
    if (key == null) return null
    let raw: unknown
    if (!ratio) raw = metadata?.[key]
    else if (baseline) raw = ratio.baseline && ratio.baseline[0] / ratio.baseline[1]
    else raw = ratio.denominator ? ratio.numerator / ratio.denominator : null
    return is_finite_number(raw) ? raw : null
  }
  field_value = (arc: PositionedArc<Metadata>): number | null => {
    const value = this.#raw_value(arc)
    if (value == null || !this.color_field?.baseline_key) return value
    const baseline = this.#raw_value(arc, true)
    return baseline == null ? null : 100 * (value - baseline)
  }
  metric_title = $derived.by(() => {
    const title = this.color_bar?.title
    const field = this.color_field
    if (title) return field?.baseline_key ? title.replace(/ \(pp\)$/, ``) : title
    return field?.baseline_key ? `${field.key} change` : (field?.key ?? ``)
  })
  metric_name = $derived(label_to_text(this.metric_title))
  // Visible labels, accessibility text and hover all use the same formatted value.
  metric_texts = $derived.by(() => {
    const { format, baseline_key } = this.color_field ?? {}
    return this.metric?.values.map((value) =>
      value == null ? null : format_metric(value, format, Boolean(baseline_key)),
    )
  })
  metric_detail = ({
    node_idx,
    ratio,
  }: Pick<PositionedArc<Metadata>, `node_idx` | `ratio`>) => {
    const value = this.metric_texts?.[node_idx] ?? `No data`
    const units = this.color_field?.ratio
    if (!units || !ratio) return { value, counts: ``, measured: `` }
    const { numerator, denominator, baseline, measured, leaves } = ratio
    const before = baseline ? `${baseline[0]}/${baseline[1]} → ` : ``
    const status = this.color_field?.baseline_key ? `compared` : `measured`
    return {
      value,
      counts: denominator ? `${before}${numerator}/${denominator} ${units.unit}` : ``,
      measured: leaves > 1 ? `${measured} of ${leaves} ${units.items} ${status}` : ``,
    }
  }
  describe_metric = (arc: PositionedArc<Metadata>): string => {
    const { value, counts, measured } = this.metric_detail(arc)
    return [`${this.metric_name}: ${value}`, counts, measured].filter(Boolean).join(`, `)
  }
  metric = $derived.by(() =>
    compute_metric_colors(
      this.arcs,
      typeof this.color_values === `object` ? this.field_value : this.color_values,
      this.color_scale,
      this.color_field?.missing_color,
    ),
  )
  color_for = (arc: PositionedArc<Metadata>): string =>
    this.metric?.colors[arc.node_idx] ?? this.color_field?.missing_color ?? arc.color
  node_dim = $derived(compute_node_dim(this.arcs, this.muted_ids))
  // A node's painted fill (its pattern tile, else its color) and dimmed opacity
  node_paint = (node_idx: number): { fill: string; opacity: number } => {
    const { pattern, fill } = this.node_infos[node_idx]
    return { fill: pattern?.url ?? fill, opacity: this.node_dim(node_idx).opacity }
  }

  label_font = $derived.by(() => {
    void this.#font_metrics_revision
    return resolve_label_font(this.svg_element)
  })
  node_infos = $derived.by(() =>
    compute_node_infos(this.arcs, {
      label_text: this.#opts.label_text(),
      value_format: this.value_format,
      value_unit: this.value_unit,
      describe_metric: this.color_field ? this.describe_metric : undefined,
      font: this.label_font,
      color_for: this.color_for,
      pattern_prefix: `${this.chart}-${this.#opts.uid}`,
      clickable: this.#opts.clickable,
    }),
  )
  // Nodes are labelled in place, so the per-category legend stays opt-in here
  depth1_arcs = $derived(this.arcs.filter((arc) => arc.depth === 1))
  legend_visible = $derived.by(() =>
    resolve_legend_visibility(
      this.#opts.show_legend(),
      this.legend,
      this.depth1_arcs.length,
      false,
    ),
  )
  legend_items: LegendItem[] = $derived(
    hierarchy_legend_items(this.depth1_arcs, this.muted_ids, this.color_for),
  )

  // Inputs HierarchyShell and the charts read back verbatim
  value_format = $derived.by(() => this.#opts.value_format())
  value_unit = $derived.by(() => this.#opts.value_unit())
  color_bar = $derived.by(() => this.#opts.color_bar())
  color_scale = $derived.by(() => this.#opts.color_scale())
  legend = $derived.by(() => this.#opts.legend())
  // Not a $derived: the setter has to reach the chart's own bindable prop
  get fullscreen(): boolean {
    return this.#opts.fullscreen()
  }
  set fullscreen(value: boolean) {
    this.#opts.set_fullscreen(value)
  }

  legend_points = (): Point[] => this.#opts.legend_points()

  readonly #node_props = (arc: PositionedArc<Metadata>): NodeProps<Metadata> =>
    node_handler_props(this.arcs, arc, this.color_for(arc))

  set_hover(idx: number | null, event?: MouseEvent | FocusEvent): void {
    if (idx == null) {
      // Both the svg and chart group report mouseleave; clear callbacks only once.
      if (this.hovered_idx == null && this.hover_info == null) return
      this.#opts.set_hovered(false)
      this.hovered_idx = null
      this.hover_info = null
      this.#opts.on_node_hover(null)
      return
    }
    // null for a FocusEvent (keyboard), where the node center stands in below
    const pointer = pointer_pos(event, this.svg_element)
    this.hover_at_pointer = Boolean(pointer)
    // Keyboard focus anchors to the node center, not wherever the mouse last left off
    this.hover_pos = pointer ?? this.#opts.node_center(idx) ?? this.hover_pos
    // Same node: only the anchor moves, so skip rebuilding the payload and re-firing
    // on_node_hover. Requires hover_info: legend hover sets hovered_idx alone (dimming),
    // and skipping then would suppress the node's own tooltip.
    if (idx === this.hovered_idx && this.hover_info) return
    this.#opts.set_hovered(true)
    this.hovered_idx = idx
    this.hover_info = this.#node_props(this.arcs[idx])
    if (event) this.#opts.on_node_hover({ ...this.hover_info, event })
  }

  clear_hover = (): void => this.set_hover(null)

  // Node idx carried by the event's nearest [data-<chart>-node-idx] element
  readonly #node_idx_from_event = (event: Event): number | null => {
    const idx = closest_data_idx(event, this.node_attr, this.svg_element)
    return idx != null && this.arcs[idx] ? idx : null
  }

  handle_hover_event = (event: MouseEvent | FocusEvent): void => {
    const idx = this.#node_idx_from_event(event)
    // roving tabindex follows keyboard focus
    if (event.type === `focusin` && idx != null) this.focused_idx = idx
    this.set_hover(idx, event)
  }

  // Re-root the view on the given node (or the data root when null) and notify if it moved
  // (opening an 'Other' bucket under the view root re-roots on that same root)
  zoom_to = (arc: PositionedArc<Metadata> | null): void => {
    const root = arc && arc.depth > 0 ? arc : null
    // Returning to the data root drops every manual expansion with it
    if (!root) this.expanded_parents.clear()
    const moved = (root?.id ?? null) !== this.#opts.zoom_root_id()
    this.#opts.set_zoom_root_id(root?.id ?? null)
    // The clicked node collapses/expands: drop the stale hover/tooltip
    this.set_hover(null)
    if (moved) this.#opts.on_zoom({ root: root && this.#node_props(root) })
  }

  zoom_out = (event?: Event): void => {
    if (event instanceof MouseEvent && selection_within(this.wrapper)) return
    if (!this.zoomed) return
    this.zoom_to(this.breadcrumb_arcs.at(-2) ?? null)
  }

  handle_click = (event: MouseEvent | KeyboardEvent): void => {
    if (event instanceof MouseEvent && selection_within(this.wrapper)) return
    const idx = this.#node_idx_from_event(event)
    if (idx == null) return
    const arc = this.arcs[idx]
    this.#opts.on_node_click({ ...this.#node_props(arc), event })
    if (!this.#opts.zoom_on_click()) return
    // Zooming into a bucket would show one meaningless cell (or nothing in Sunburst), so
    // zoom to its parent instead, dissolving the bucket into the nodes it stood for.
    if (arc.is_other) {
      const parent = arc.parent_idx == null ? null : (this.arcs[arc.parent_idx] ?? null)
      // Also exempt the parent: `max_children` re-applies identically at any zoom and a
      // parent that already is the view root doesn't move, so the click would do nothing.
      // After zoom_to, whose reset to a root-level parent clears every expansion
      this.zoom_to(parent)
      if (parent) this.expanded_parents.add(parent.id)
      return
    }
    if (this.chart === `sunburst`) {
      if (!arc.is_leaf && arc.id !== this.zoom_root?.id) this.zoom_to(arc)
    } else if (arc.id === this.zoom_root?.id) this.zoom_out()
    else this.zoom_to(arc)
  }

  // Double-clicking empty background (not a node or label) resets the zoom to the root
  handle_dblclick = (event: MouseEvent): void => {
    if (this.#node_idx_from_event(event) != null || selection_within(this.wrapper)) return
    const ignore = this.#opts.dblclick_ignore
    if (ignore && (event.target as Element | null)?.closest?.(ignore)) return
    if (this.zoomed) this.zoom_to(null)
  }

  focus_node = (idx: number | null): void => {
    if (idx == null) return
    this.svg_element
      ?.querySelector<SVGGraphicsElement>(`[${this.node_attr}="${idx}"]`)
      ?.focus()
  }

  // Focus the zoom root's first child (pre-order node_idx + 1), the root itself when it is a
  // leaf, or `fallback` at the data root
  focus_zoom_child = (fallback: number | null): void => {
    const { zoom_root } = this
    this.focus_node(zoom_root ? zoom_root.node_idx + Number(!zoom_root.is_leaf) : fallback)
  }

  // Arrow-key navigation (see arrow_nav_target) plus Enter/Space activation
  handle_keydown = (event: KeyboardEvent): void => {
    if (is_modifier_chord(event)) return // Cmd/Ctrl+Arrow scrolls the page
    const current_idx = this.#node_idx_from_event(event)
    const navigation_target =
      current_idx == null
        ? null
        : arrow_nav_target(this.arcs, this.#opts.visible, current_idx, event.key)
    if (navigation_target != null) {
      event.preventDefault()
      this.focus_node(navigation_target)
      return
    }
    if (!is_activation_key(event)) return
    event.preventDefault()
    const previous_root = this.#opts.zoom_root_id()
    this.handle_click(event)
    // Keyboard zoom unmounts the focused node: hand focus to the chart's nominee
    if (this.#opts.zoom_root_id() !== previous_root) {
      void tick().then(() => this.#opts.focus_after_zoom())
    }
  }

  // Escape zooms out one level, then exits fullscreen, while interacting with this chart
  handle_escape = (event: KeyboardEvent): void => {
    if (event.key !== `Escape`) return
    const within =
      this.fullscreen ||
      (this.wrapper != null && (this.wrapper.matches(`:hover`) || focus_within(this.wrapper)))
    if (!within) return
    if (this.zoomed) this.zoom_out()
    else if (this.fullscreen) this.fullscreen = false
    else return
    event.preventDefault()
  }

  // Roving tabindex (last-focused node while rendered, else `first_visible`) so tabbing
  // doesn't visit every arc/cell
  roving_idx = (first_visible: number | null): number | null =>
    this.focused_idx != null && this.#opts.visible(this.focused_idx)
      ? this.focused_idx
      : first_visible

  toggle_category = (series_idx: number): void =>
    toggle_muted(this.muted_ids, this.depth1_arcs[series_idx]?.id)

  legend_hover = (item: { series_idx: number } | null): void => {
    this.hovered_idx =
      item != null && item.series_idx >= 0
        ? (this.depth1_arcs[item.series_idx]?.node_idx ?? null)
        : null
  }

  // Both downloads reflect the displayed aggregates. Keep raw rates separate from
  // the change in percentage points, and never invoke a color callback twice.
  readonly #has_buckets = $derived(this.arcs.some((arc) => arc.is_other))
  #export_fields(arc: PositionedArc<Metadata>): Record<string, CsvCell> {
    const { value, fraction, node_idx, ratio } = arc
    const fields: Record<string, CsvCell> = { value, fraction }
    if (this.value_unit) fields.value_unit = this.value_unit
    if (this.#has_buckets) fields.other_count = arc.other_count ?? null
    if (!this.color_values) return fields
    const field = this.color_field
    const metric = this.metric?.values[node_idx] ?? null
    fields.metric_key = field?.key ?? this.metric_name
    fields.metric = metric
    if (field?.baseline_key) {
      fields.metric = this.#raw_value(arc)
      fields.baseline_key = field.baseline_key
      fields.baseline = this.#raw_value(arc, true)
      fields.change_pp = metric
    }
    // Same columns on every row: the CSV header comes from the first one.
    if (field?.ratio) {
      const measured = ratio?.measured ?? false
      fields.ratio_unit = field.ratio.unit
      fields.ratio_items = field.ratio.items
      fields.numerator = measured ? (ratio?.numerator ?? null) : null
      fields.denominator = measured ? (ratio?.denominator ?? null) : null
      if (field.baseline_key) {
        fields.baseline_numerator = ratio?.baseline?.[0] ?? null
        fields.baseline_denominator = ratio?.baseline?.[1] ?? null
      }
      fields.measured = measured
      fields.leaves = ratio?.leaves ?? null
    }
    return fields
  }

  // Figure plus one CSV row per node (root excluded), labelled by its full path
  export_sources: ExportSources = {
    ...figure_sources(() => this.svg_element),
    csv: () => {
      const rows = this.arcs
        .slice(1)
        .map((arc) => ({
          path: arc.label_path.join(` / `),
          depth: arc.depth,
          ...this.#export_fields(arc),
        }))
      return rows.length ? rows_to_csv(rows) : `path,depth,value,fraction`
    },
    // The same nodes as a tree: the top-level nodes as drawn (sorted, small siblings folded
    // into their bucket), each with the value drawn for it (a parent's includes its children)
    // and its share of the total
    json: json_source(() => {
      type TreeNode = { label: string; children?: TreeNode[] }
      const [top_level, by_idx]: [TreeNode[], (TreeNode | undefined)[]] = [[], []]
      for (const arc of this.arcs.slice(1)) {
        const node: TreeNode = {
          label: arc.label_path.at(-1) ?? ``,
          ...this.#export_fields(arc),
        }
        by_idx[arc.node_idx] = node
        const parent = arc.parent_idx == null ? undefined : by_idx[arc.parent_idx]
        if (parent) (parent.children ??= []).push(node)
        else top_level.push(node)
      }
      return top_level
    }),
  }
}
