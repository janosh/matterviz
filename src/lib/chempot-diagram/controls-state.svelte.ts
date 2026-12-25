// Reactive state shared by ChemPotDiagram2D and ChemPotDiagram3D: per-key control overrides,
// the temperature slice of the entries, the worker computation and the domain colouring
import { get_electro_neg_formula } from '#lib/composition/format.ts'
import { parse_formula } from '#lib/composition/parse.ts'
import { get_valid_temperature } from '#lib/convex-hull/helpers.ts'
import type { PhaseData } from '#lib/convex-hull/types.ts'
import type { Vec2 } from '#lib/math.ts'
import { get_relative_coords } from '#lib/plot/core/interactions.ts'
import { to_color_scale_config } from '#lib/plot/core/scales.ts'
import type { ColorScaleConfig } from '#lib/plot/core/types.ts'
import { clamp, to_error, value_key } from 'svelte-widgets/utils'
import { getAbortSignal, untrack } from 'svelte'
import { compute_chempot_async } from './async-compute.svelte.ts'
import { get_domain_color_data, get_formula_color_data } from './color.ts'
import {
  chempot_axes,
  entry_elements,
  formula_key_from_composition,
  normalize_chempot_entries,
  section_chempot_system,
  section_measure_curves,
  slice_range,
} from './compute.ts'
import { get_temp_filter_payload } from './temperature.ts'
import {
  CHEMPOT_DEFAULTS,
  type ChemPotColorMode,
  type ChemPotDiagramConfig,
  type ChemPotDiagramData,
  type ChemPotSystem,
} from './types.ts'

// Per-key user overrides with `override ?? config ?? default` resolution; `reset()`
// clears all overrides (the panes' "Clear overrides" buttons). Defaults come from
// CHEMPOT_DEFAULTS unless overridden via custom_defaults; keys without either throw upfront.
export class ChemPotOverrides<Key extends keyof ChemPotDiagramConfig> {
  private overrides = $state<{ [P in Key]?: NonNullable<ChemPotDiagramConfig[P]> }>({})
  resolve: <P extends Key>(key: P) => NonNullable<ChemPotDiagramConfig[P]>
  changed_keys = $derived(Object.keys(this.overrides) as Key[])

  constructor(
    config: () => ChemPotDiagramConfig,
    keys: readonly Key[],
    custom_defaults: { [P in Key]?: NonNullable<ChemPotDiagramConfig[P]> } = {},
  ) {
    const defaults = Object.fromEntries(
      keys.map((key) => {
        const fallback =
          custom_defaults[key] ?? CHEMPOT_DEFAULTS[key as keyof typeof CHEMPOT_DEFAULTS]
        if (fallback === undefined) {
          throw new Error(
            `ChemPotOverrides: key '${key}' is missing from both custom_defaults and CHEMPOT_DEFAULTS`,
          )
        }
        return [key, fallback]
      }),
    ) as { [P in Key]: NonNullable<ChemPotDiagramConfig[P]> }
    this.resolve = (key) => this.overrides[key] ?? config()[key] ?? defaults[key]
  }

  // arrow fields: the panes pass these on detached
  set = <P extends Key>(key: P, value: NonNullable<ChemPotDiagramConfig[P]>): void => {
    this.overrides[key] = value
  }
  reset = (): void => {
    this.overrides = {}
  }
}

// The controls both panes expose (ChemPotControls.svelte renders them)
const CHEMPOT_CONTROL_KEYS = [
  `formal_chempots`,
  `label_stable`,
  `element_padding`,
  `default_min_limit`,
  `color_mode`,
  `color_scale`,
  `slice_chempots`,
] as const
export type ChemPotControlKey = (typeof CHEMPOT_CONTROL_KEYS)[number]
// The resolved values ChemPotControls reads, color_scale as a full config
export type ChemPotControlValues = {
  [Key in ChemPotControlKey]: Key extends `color_scale`
    ? ColorScaleConfig
    : NonNullable<ChemPotDiagramConfig[Key]>
}

type Section = { data: ChemPotDiagramData | null; error: string | null }

interface ChemPotStateOptions<Extra extends keyof ChemPotDiagramConfig> {
  entries: () => PhaseData[]
  config: () => ChemPotDiagramConfig
  // The bound temperature; snapped into the data's range once the payload is known
  temperature: { get: () => number | undefined; set: (value: number | undefined) => void }
  // Fewer entries than this skip the computation; a result with fewer axes is dropped
  min_elements: number
  // Display axes (3D projection picker); undefined leaves them to the config and the data
  elements?: () => string[] | undefined
  // Domains currently drawn: they set the colour-scale range and the arity legend rows
  formulas: () => string[]
  extra_keys?: readonly Extra[]
  custom_defaults?: { [P in ChemPotControlKey | Extra]?: NonNullable<ChemPotDiagramConfig[P]> }
  label: string // error-log prefix
}

export class ChemPotState<
  Extra extends keyof ChemPotDiagramConfig = never,
> extends ChemPotOverrides<ChemPotControlKey | Extra> {
  constructor(private readonly opts: ChemPotStateOptions<Extra>) {
    super(
      opts.config,
      [...CHEMPOT_CONTROL_KEYS, ...(opts.extra_keys ?? [])],
      opts.custom_defaults,
    )
    $effect(() => {
      const next = get_valid_temperature(
        opts.temperature.get(),
        this.available_temperatures,
        this.interpolate_temperature ?? CHEMPOT_DEFAULTS.interpolate_temperature,
      )
      if (next !== opts.temperature.get()) opts.temperature.set(next)
    })
    $effect(() => {
      const entries = this.temp_payload.temp_filtered_entries
      void this.compute_key
      const config = untrack(() => this.compute_config)
      if (entries.length < opts.min_elements) {
        this.system = null
        this.computing = false
        this.worker_error = null
        return
      }
      const signal = getAbortSignal()
      this.computing = true
      compute_chempot_async(entries, config, { signal })
        .then((result) => {
          if (signal.aborted) return
          this.system = result
          this.worker_error = null
        })
        .catch((err: unknown) => {
          if (signal.aborted) return
          console.error(`${opts.label}:`, err)
          this.system = null
          this.worker_error = to_error(err).message
        })
        .finally(() => {
          if (!signal.aborted) this.computing = false
        })
    })
    $effect(() => compute_chempot_async.mount())
  }

  // The resolved controls (ChemPotControlValues), color_scale completed field-wise so a bare
  // scheme name keeps the default reversed palette_range
  formal_chempots = $derived(this.resolve(`formal_chempots`))
  label_stable = $derived(this.resolve(`label_stable`))
  element_padding = $derived(this.resolve(`element_padding`))
  default_min_limit = $derived(this.resolve(`default_min_limit`))
  color_mode = $derived(this.resolve(`color_mode`))
  slice_chempots = $derived(this.resolve(`slice_chempots`))
  color_scale = $derived({
    ...CHEMPOT_DEFAULTS.color_scale,
    ...to_color_scale_config(this.resolve(`color_scale`)),
  })

  // Primitives, so a fresh config object doesn't re-slice the entries (and re-run the worker)
  private readonly interpolate_temperature = $derived.by(
    () => this.opts.config().interpolate_temperature,
  )
  private readonly max_interpolation_gap = $derived.by(
    () => this.opts.config().max_interpolation_gap,
  )
  private readonly normalized_entries = $derived.by(() =>
    normalize_chempot_entries(this.opts.entries()),
  )
  private readonly temp_payload = $derived.by(() =>
    get_temp_filter_payload(this.normalized_entries, this.opts.temperature.get(), {
      interpolate_temperature: this.interpolate_temperature,
      max_interpolation_gap: this.max_interpolation_gap,
    }),
  )
  has_temp_data = $derived(this.temp_payload.has_temp_data)
  available_temperatures = $derived(this.temp_payload.available_temperatures)
  private readonly axes = $derived.by(() =>
    chempot_axes(
      entry_elements(this.temp_payload.temp_filtered_entries),
      this.opts.elements?.() ?? this.opts.config().elements,
    ),
  )
  // Only what compute_chempot_system reads, so display toggles (labels, padding, overlays),
  // projection axes and slices never re-run the worker; the previous diagram stays on screen
  // while a replacement computes
  private readonly compute_config = $derived.by((): ChemPotDiagramConfig => ({
    formal_chempots: this.formal_chempots,
    default_min_limit: this.default_min_limit,
    limits: this.opts.config().limits,
    elements: this.axes.compute,
  }))
  // A recreated but equal config must not recompute
  private readonly compute_key = $derived(value_key(this.compute_config))
  private system = $state.raw<ChemPotSystem | null>(null)
  computing = $state(false)
  private worker_error = $state<string | null>(null)
  // A system computed on other axes is stale (the worker is still on its replacement)
  private readonly stale = $derived(
    this.system?.elements.join(`|`) !== this.axes.compute.join(`|`),
  )
  // Axes beyond the display ones, each sliced at a fixed mu or else shadow-projected. Slices
  // of axes now displayed (or gone from the data) are kept but inactive. None while stale, so
  // no slider offers ranges of the old system.
  slice_elements = $derived(
    this.stale || !this.system
      ? []
      : this.system.elements.filter((element) => !this.axes.display.includes(element)),
  )
  // A non-finite slice value is a config error, shown instead of a diagram (controls stay
  // editable); the clamping below skips it so every range computation stays finite
  private readonly slice_error = $derived.by((): string | null => {
    const [element, value] =
      Object.entries(this.slice_chempots).find(
        ([, val]) => val !== undefined && !Number.isFinite(val),
      ) ?? []
    return element ? `slice_chempots.${element} must be finite, got ${value}` : null
  })
  // Requested slices clamped in element order, each into the range the ones before it leave
  // feasible, so no combination empties the region (e.g. a value above the element's
  // reference in absolute chempots, or two jointly above a compound of just those elements)
  slices = $derived.by((): Record<string, number> => {
    const [sys, requested] = [this.system, this.slice_chempots]
    const clamped: Record<string, number> = {}
    if (!sys) return clamped
    for (const element of this.slice_elements) {
      const value = requested[element]
      if (value === undefined || !Number.isFinite(value)) continue
      const [lower, upper] = slice_range(
        sys,
        element,
        this.element_padding,
        this.default_min_limit,
        clamped,
      )
      clamped[element] = clamp(value, lower, upper)
    }
    return clamped
  })
  // Each slider's range given all other slices
  slice_ranges = $derived.by((): Record<string, Vec2> => {
    const sys = this.system
    if (!sys) return {}
    return Object.fromEntries(
      this.slice_elements.map((element) => [
        element,
        slice_range(sys, element, this.element_padding, this.default_min_limit, this.slices),
      ]),
    )
  })
  // Sectioning is a vertex enumeration on the display axes, cheap enough to follow a slider.
  // While the system is stale the last section stays on screen.
  private last_section: Section = { data: null, error: null }
  private readonly section = $derived.by((): Section => {
    if (!this.system) return (this.last_section = { data: null, error: null })
    if (this.slice_error) return (this.last_section = { data: null, error: this.slice_error })
    if (this.stale) return this.last_section
    try {
      const data = section_chempot_system(this.system, this.axes.display, this.slices)
      const enough = data.elements.length >= this.opts.min_elements
      return (this.last_section = { data: enough ? data : null, error: null })
    } catch (err) {
      return (this.last_section = { data: null, error: to_error(err).message })
    }
  })
  diagram_data = $derived(this.section.data)
  error = $derived(this.worker_error ?? this.section.error)
  // Unsliced shadow projection while slicing: it bounds every section, so views frame on it.
  // Keyed on a boolean, so a slider sweep doesn't rebuild it.
  private readonly slicing = $derived(Object.keys(this.slices).length > 0)
  frame_data = $derived(
    this.system && this.slicing && !this.stale
      ? section_chempot_system(this.system, this.axes.display)
      : null,
  )
  // Each slice's measure curves ignore its own value, so dragging its slider reuses them. One
  // entry per element: dragging another slider replaces it. Skipped if the section fails,
  // where the curves (sections of a subset of the slices) could fail too.
  private readonly curve_cache = new Map<
    string,
    { system: ChemPotSystem; key: string; curves: Map<string, Vec2[]> | null }
  >()
  slice_curves = $derived.by((): Record<string, Map<string, Vec2[]> | null> => {
    if (!this.system || this.stale || this.section.error) return {}
    const sys = this.system
    return Object.fromEntries(
      Object.keys(this.slices).map((element) => {
        const range = this.slice_ranges[element]
        // the key drops the undefined value, so it holds only the other slices
        const key = value_key([
          { ...this.slices, [element]: undefined },
          range,
          this.axes.display,
        ])
        let cached = this.curve_cache.get(element)
        if (cached?.system !== sys || cached.key !== key) {
          const curves = section_measure_curves(
            sys,
            this.axes.display,
            this.slices,
            element,
            range,
          )
          cached = { system: sys, key, curves }
          this.curve_cache.set(element, cached)
        }
        return [element, cached.curves]
      }),
    )
  })
  // undefined switches the element back to shadow projection
  set_slice = (element: string, value: number | undefined): void => {
    const { [element]: _dropped, ...rest } = this.slice_chempots
    this.set(`slice_chempots`, value === undefined ? rest : { ...rest, [element]: value })
  }

  // Memoized apart from the colours so colour toggles don't re-scan the entries
  private readonly formula_data = $derived(
    get_formula_color_data(this.temp_payload.temp_filtered_entries),
  )
  energy_stats = $derived(this.formula_data.energy_stats)
  private readonly color = $derived.by(() =>
    get_domain_color_data({
      formulas: this.opts.formulas(),
      color_mode: this.color_mode,
      color_scale: this.color_scale,
      ...this.formula_data,
    }),
  )
  domain_colors = $derived(this.color.colors)
  // The active numeric mode's title and color scale under the user's ColorBar props; null in
  // the categorical modes or when config.color_bar is null (hidden)
  color_bar = $derived.by(() => {
    const user_props = this.opts.config().color_bar
    return this.color.color_bar && user_props !== null
      ? { ...this.color.color_bar, ...user_props }
      : null
  })
}

// The axis range to show when a computed `next` range replaces the one last `applied`: a range
// the user set in between (it no longer matches what was applied) is kept
export const sticky_range = <Range extends readonly (number | null)[] | undefined>(
  current: Range,
  applied: Range,
  next: Range,
): Range => (current?.[0] === applied?.[0] && current?.[1] === applied?.[1] ? next : current)

// Pointer position relative to `container`, for tooltip placement. The true hotspot,
// not a nudged one: PlotTooltip needs it to flip correctly and to size the gap that
// keeps the pointer glyph clear (its `offset`/`avoid_cursor`).
export const container_pointer = (event: MouseEvent, container: HTMLElement | undefined) =>
  get_relative_coords(event, container ?? null) ?? { x: event.clientX, y: event.clientY }

// Plain-text formula of a domain label (electronegativity order, no delimiters)
export const domain_formula_text = (formula: string): string =>
  get_electro_neg_formula(formula, { plain_text: true, delim: ``, amount_format: `.3~s` })

// Hovered domain, else the domain key (reduced formula) of the host's formula in any spelling
// (Li2O2 → LiO). Not in compute.ts: parsing pulls element data into the worker bundle.
export const highlight_key_of = (hovered?: string, external?: string | null): string | null =>
  hovered ?? (external ? formula_key_from_composition(parse_formula(external)) : null)

// [value, label] pairs for the color-mode <select> in both panes
export const CHEMPOT_COLOR_MODE_OPTIONS = [
  [`none`, `None`],
  [`energy`, `Total energy/atom`],
  [`formation_energy`, `Formation energy`],
  [`arity`, `Element count`],
  [`entries`, `Entry count`],
] as const satisfies readonly (readonly [ChemPotColorMode, string])[]
