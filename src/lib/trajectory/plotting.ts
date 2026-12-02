// Plotting utilities for trajectory visualization
import { PLOT_COLORS } from '#lib/colors/index.ts'
import { TRAJECTORY_ENERGY_KEYS } from '#lib/constants.ts'
import {
  display_idx,
  from_display_idx,
  humanize,
  SCF_AXIS_GROUP,
  temperature_key_rank,
  trajectory_property_config,
} from '#lib/labels.ts'
import type { TrajPropertyConfig } from '#lib/labels.ts'
import {
  first_non_increasing_index,
  get_coefficient_of_variation,
  mean,
  sample_std,
} from '#lib/math.ts'
import {
  axis_group_key,
  axis_labels as get_axis_labels,
  axis_scale_types as get_axis_scale_types,
  group_axis_series,
} from '#lib/plot/core/axis-assignment.ts'
import { smooth_moving_average } from '#lib/plot/core/data-cleaning.ts'
import { assert_series_lengths, type DataSeries } from '#lib/plot/core/types.ts'
import { html_to_text } from 'svelte-widgets/utils'
import type { TrajectoryMetadata } from './index.ts'

const ENERGY_UNITS = [`eV`, `eV/atom`, `hartree`, `kcal/mol`, `kJ/mol`]
const ENERGY_KEYS = new Set(TRAJECTORY_ENERGY_KEYS.map(normalize_property_key))
export const is_energy_property = (key: string): boolean =>
  ENERGY_KEYS.has(normalize_property_key(key))
// scf_energy_delta lives in its own axis group (see trajectory_property_config), so
// listing it here only surfaces it when higher-priority groups (energy/force/stress)
// don't fill both axes — i.e. single-point SCF convergence views.
const DEFAULT_VISIBLE = new Set(
  [`energy`, `force_max`, `stress_frobenius`, `scf_energy_delta`].map(normalize_property_key),
)
// Values already represented by the horizontal axis are navigation coordinates, not
// observables. Plotting them again on y produces tautologies such as Time vs Time and can
// consume one of the two default-visible axes before a scientific quantity does.
const AXIS_COORDINATE_PROPERTIES = new Set([
  `frame`,
  `frame index`,
  `frame id`,
  `frame number`,
  `step`,
  `steps`,
  `md step`,
  `step index`,
  `ionic step`,
  `simulation step`,
  `production step`,
  `time`,
  `time fs`,
  `time ps`,
  `time ns`,
  `time s`,
  `simulation time`,
  `md time`,
  `elapsed time`,
  `timestamp`,
])

export interface PlotSeriesOptions {
  property_config?: Record<string, TrajPropertyConfig>
  default_visible_properties?: Set<string>
  // Subtract each energy series' first finite recorded value, before smoothing or sampling.
  relative_energy?: boolean
  // Distributions keep constant/single-frame properties and order them by group priority.
  include_all_properties?: boolean
  // Maps frame index to x coordinate. Defaults to the 1-based frame number.
  x_map?: TrajectoryXMap
}

// What the plot's x axis counts. `frame` is the 1-based position in the trajectory (always
// available), `step` the MD/ionic step recorded in the file, `time` that step scaled by
// the file's timestep. Plotting a 500-step-interval dump against the frame index and
// labelling it "Step" is the bug this type exists to prevent.
export type TrajectoryXQuantity = keyof typeof X_QUANTITY_LABELS

export interface TrajectoryXMap {
  quantity: TrajectoryXQuantity
  label: string
  unit: string
  // x coordinate of a frame index. Interpolated between samples for sampled (HDF5) runs,
  // whose step numbers are only known at the sampled frames.
  to_x: (frame_idx: number) => number
  // Inverse of to_x, rounded to the nearest frame index and clamped to the trajectory.
  to_frame: (x_value: number) => number
}

// Frame numbers paired with the MD steps recorded at them. For an eagerly parsed
// trajectory that is every frame; for a sampled (HDF5) one only the sampled frames.
export interface FrameStepSamples {
  frame_numbers: readonly number[]
  steps: readonly number[]
}

const strictly_increasing = (values: readonly number[]): boolean =>
  values.every(Number.isFinite) && first_non_increasing_index(values) === null

// Which x quantities the data actually supports. Step and time interpolation both need a
// monotonic frame/step grid. Steps only earn their own option when they differ from frame
// numbering; time remains informative even when steps are exactly 0, 1, 2, …
export function available_x_quantities(
  samples: FrameStepSamples,
  time_step?: number,
  time_unit?: string,
): TrajectoryXQuantity[] {
  const { frame_numbers, steps } = samples
  const usable_grid =
    steps.length === frame_numbers.length &&
    steps.length > 1 &&
    strictly_increasing(frame_numbers) &&
    strictly_increasing(steps)
  if (!usable_grid) return [`frame`]

  const quantities: TrajectoryXQuantity[] = [`frame`]
  if (steps.some((step, idx) => step !== frame_numbers[idx])) quantities.push(`step`)
  if (time_step !== undefined && Number.isFinite(time_step) && time_step > 0 && time_unit) {
    quantities.push(`time`)
  }
  return quantities
}

export const X_QUANTITY_LABELS = { frame: `Frame`, step: `Step`, time: `Time` }

// Read `ys` at `value` on the strictly increasing `xs` grid, interpolating between grid
// points and clamping past either end. Running it with the two arrays swapped inverts the
// map, which is how to_frame undoes to_x.
function interpolate(
  x_values: readonly number[],
  y_values: readonly number[],
  value: number,
): number {
  if (x_values.length === 0) return value
  if (value <= x_values[0]) return y_values[0]
  const last_idx = x_values.length - 1
  if (value >= x_values[last_idx]) return y_values[last_idx]
  // An eagerly parsed trajectory grids on contiguous frame indices (or their 1-based numbers),
  // so the search collapses to a lookup. Valid whenever it hits: on a strictly increasing grid,
  // xs[idx] === value means value IS that grid point.
  const grid_idx = value - x_values[0]
  if (Number.isInteger(grid_idx) && x_values[grid_idx] === value) return y_values[grid_idx]

  let low = 0
  let high = last_idx
  while (high - low > 1) {
    const mid = (low + high) >> 1
    if (x_values[mid] <= value) low = mid
    else high = mid
  }
  const span = x_values[high] - x_values[low]
  if (span === 0) return y_values[low]
  return y_values[low] + ((value - x_values[low]) / span) * (y_values[high] - y_values[low])
}

// 1-based frame numbering for a trajectory with no samples to grid on
const FRAME_X_MAP: TrajectoryXMap = {
  quantity: `frame`,
  label: X_QUANTITY_LABELS.frame,
  unit: ``,
  to_x: display_idx,
  to_frame: (x_value) => from_display_idx(Math.round(x_value)),
}

// Build the frame <-> x mapping for one quantity. Falls back to frame numbering when the
// requested quantity is unsupported by the data rather than fabricating an axis. Frame
// numbering reads the grid against its own 1-based numbers, so it clamps like the others.
export function build_x_map(
  samples: FrameStepSamples,
  quantity: TrajectoryXQuantity,
  time_options: { time_step?: number; time_unit?: string } = {},
): TrajectoryXMap {
  const { time_step, time_unit = `` } = time_options
  const { frame_numbers, steps } = samples
  if (frame_numbers.length === 0) return FRAME_X_MAP

  const usable = available_x_quantities(samples, time_step, time_unit).includes(quantity)
    ? quantity
    : `frame`
  const values = usable === `frame` ? frame_numbers.map(display_idx) : steps
  // available_x_quantities only returns `time` for a positive time_step
  const scale = usable === `time` ? (time_step ?? 1) : 1

  return {
    quantity: usable,
    label: X_QUANTITY_LABELS[usable],
    unit: usable === `time` ? time_unit : ``,
    // Frame numbering is its own x axis, taken directly rather than read off the grid:
    // interpolating between frame indices and numbers round-trips through a divide and comes
    // back a few eps off the integer that went in.
    to_x:
      usable === `frame`
        ? FRAME_X_MAP.to_x
        : (frame_idx) => interpolate(frame_numbers, values, frame_idx) * scale,
    to_frame: (x_value) => Math.round(interpolate(values, frame_numbers, x_value / scale)),
  }
}

// Simulation time between consecutive frames, for analyses (MSD, VACF) that need one dt
// rather than a per-frame axis. Null when the file records no timestep, or when frame
// spacing varies, since a single dt would then misreport every derived quantity.
export function get_frame_time_step(
  samples: FrameStepSamples,
  time_step?: number,
): number | null {
  const { frame_numbers, steps } = samples
  if (!time_step || time_step <= 0 || steps.length < 2) return null
  if (frame_numbers.length !== steps.length) return null
  if (!strictly_increasing(steps) || !strictly_increasing(frame_numbers)) return null

  // Steps per SOURCE frame, not per sample. A sampled (HDF5) run only records a step at
  // every Nth frame, so the step delta between two samples spans N frames; dividing by the
  // sample count alone reports a dt N times too large.
  const step_delta = steps[1] - steps[0]
  const frame_delta = frame_numbers[1] - frame_numbers[0]
  // Cross-multiplied rather than compared as ratios: both sides are integers, so this is
  // exact and needs no tolerance, and any tolerance picked here would be arbitrary.
  const uniform = steps.every(
    (step, idx) =>
      idx === 0 ||
      (step - steps[idx - 1]) * frame_delta ===
        (frame_numbers[idx] - frame_numbers[idx - 1]) * step_delta,
  )
  return uniform ? (step_delta / frame_delta) * time_step : null
}

// Frame/step pairs of a run's property rows (sorted by frame_number; every frame for an
// eager run, a sample for HDF5). Cached per rows array so the viewer's derived values share
// one pair of arrays per property batch.
const samples_cache = new WeakMap<readonly TrajectoryMetadata[], FrameStepSamples>()
export function get_frame_step_samples(rows: readonly TrajectoryMetadata[]): FrameStepSamples {
  let samples = samples_cache.get(rows)
  if (!samples) {
    const frame_numbers = rows.map((row) => row.frame_number)
    samples_cache.set(rows, (samples = { frame_numbers, steps: rows.map((row) => row.step) }))
  }
  return samples
}

// frame_indices runs parallel to values: a property absent from some frames yields fewer
// values than there are frames, and pairing them by array position would slide every
// later point one frame to the left.
type PropertyStats = Map<string, { values: number[]; frame_indices: number[] }>

// Normalize property keys for robust matching (handles case, underscores, and common aliases)
function normalize_property_key(key: string): string {
  const normalized = html_to_text(key)
    .toLowerCase()
    .replaceAll(/[_()[\]]/g, ` `)
    .replaceAll(/\s+/g, ` `)
    .trim()
  // Map common force property aliases to canonical form
  return [`fmax`, `f`, `force maximum`].includes(normalized) ? `force max` : normalized
}

// Per-property value lists from the rows, keyed by property. Rows arrive sorted and
// deduplicated (TrajectoryProperties). Cache by rows array so label/visibility changes reuse it.
const stats_cache = new WeakMap<
  readonly TrajectoryMetadata[],
  Record<`all` | `time_series`, PropertyStats>
>()
const frame_number_grids = new WeakMap<readonly number[], number[]>() // see generate_plot_series
function cached_properties(rows: readonly TrajectoryMetadata[]) {
  const cached = stats_cache.get(rows)
  if (cached) return cached
  const stats: PropertyStats = new Map()
  const coordinates = new Set<string>()
  // Most properties cover every frame. Share their grid instead of allocating and growing
  // an identical N-frame index array for each of a log's dozens of scalar columns.
  const frame_numbers = rows.map((row) => row.frame_number)
  for (let row_idx = 0; row_idx < rows.length; row_idx++) {
    const { frame_number, properties } = rows[row_idx]
    for (const key of Object.keys(properties)) {
      const value = properties[key]
      if (typeof value !== `number` || coordinates.has(key)) continue
      let stat = stats.get(key)
      if (!stat) {
        // Property names repeat across frames; normalize each once per row collection.
        if (AXIS_COORDINATE_PROPERTIES.has(normalize_property_key(key))) {
          coordinates.add(key)
          continue
        }
        stats.set(key, (stat = { values: [], frame_indices: frame_numbers }))
      }
      if (stat.frame_indices === frame_numbers && stat.values.length !== row_idx) {
        stat.frame_indices = frame_numbers.slice(0, stat.values.length)
      }
      stat.values.push(value)
      if (stat.frame_indices !== frame_numbers) stat.frame_indices.push(frame_number)
    }
  }
  const time_series: PropertyStats = new Map()
  for (const [key, stat] of stats) {
    const { values, frame_indices } = stat
    // A property missing only at the tail never encountered a later row to detect its gap.
    if (frame_indices === frame_numbers && values.length < rows.length) {
      stat.frame_indices = frame_numbers.slice(0, values.length)
    }
    // Filter once per row batch; labels and energy references do not change eligibility.
    // Flat energy still matters for converged runs; distributions keep every property.
    if (
      values.length > 1 &&
      (is_energy_property(key) || get_coefficient_of_variation(values) >= 1e-6)
    )
      time_series.set(key, stat)
  }
  const result = { all: stats, time_series }
  stats_cache.set(rows, result)
  return result
}

export interface PropertySummary {
  key: string
  n_samples: number
  mean: number
  // Sample standard deviation over the sampled frames
  std: number
  min: number
  max: number
  // Least-squares slope of value against x times the x span: the systematic change over the
  // run, separated from the fluctuation `std` measures. A well-equilibrated NVT run has a
  // temperature drift far below its std; a relaxation has an energy drift that IS the story.
  drift: number
}

// Run-level statistics of every plottable property, keyed by property.
// `x_of` maps a row to the abscissa the drift is taken against (frame number by default; a
// time axis gives the same drift with the slope in per-time units).
export function summarize_properties(
  rows: readonly TrajectoryMetadata[],
  x_of?: (row: TrajectoryMetadata) => number,
): PropertySummary[] {
  const by_frame =
    x_of === undefined ? null : new Map(rows.map((row) => [row.frame_number, x_of(row)]))
  // Dense properties share their frame grid. Map and center each grid once per summary,
  // rather than repeating millions of Map lookups for the same x samples in every column.
  const axes = new Map<readonly number[], { deltas: number[]; sxx: number; span: number }>()
  return [...cached_properties(rows).time_series].map(([key, { values, frame_indices }]) => {
    const n_samples = values.length
    let axis = axes.get(frame_indices)
    if (!axis) {
      const deltas = by_frame
        ? frame_indices.map((frame_number) => by_frame.get(frame_number) ?? frame_number)
        : [...frame_indices]
      const mean_x = mean(deltas)
      const span = deltas[deltas.length - 1] - deltas[0]
      let sxx = 0
      for (let idx = 0; idx < deltas.length; idx++) {
        deltas[idx] -= mean_x
        sxx += deltas[idx] * deltas[idx]
      }
      axis = { deltas, sxx, span }
      axes.set(frame_indices, axis)
    }
    const mean_y = mean(values)
    let [sxy, variance_sum] = [0, 0]
    let [min, max] = [Infinity, -Infinity]
    // The centered variance, range and regression share a pass and the same mean. Keep
    // each accumulation in sample order so the numerical result is unchanged.
    for (let idx = 0; idx < values.length; idx++) {
      const value = values[idx]
      const delta_y = value - mean_y
      sxy += axis.deltas[idx] * delta_y
      variance_sum += delta_y * delta_y
      if (value < min) min = value
      if (value > max) max = value
    }
    return {
      key,
      n_samples,
      mean: mean_y,
      std: Math.sqrt(variance_sum / (n_samples - 1)),
      min,
      max,
      drift: axis.sxx > 0 ? (sxy / axis.sxx) * axis.span : 0,
    }
  })
}

// A property's key as the rows spell it and its samples: `key` itself, else matched case- and
// separator-insensitively (`Temperature` for `temperature`, but not `t` for `T` when both
// exist), or undefined when no row carries it
function find_property(rows: readonly TrajectoryMetadata[], key: string) {
  const { all } = cached_properties(rows)
  const exact = all.get(key)
  if (exact) return [key, exact] as const
  const target = normalize_property_key(key)
  for (const entry of all) if (normalize_property_key(entry[0]) === target) return entry
  return undefined
}

// The rows' temperature under whichever alias they spell it (the best-ranked, see
// temperature_key_rank), as find_property returns it
export function find_temperature(rows: readonly TrajectoryMetadata[]) {
  let found: ReturnType<typeof find_property>
  let found_rank = Infinity
  for (const entry of cached_properties(rows).all) {
    const rank = temperature_key_rank(entry[0])
    if (rank >= 0 && rank < found_rank) [found, found_rank] = [entry, rank]
  }
  return found
}

// Standard error of the mean of a correlated series by block averaging (Flyvbjerg & Petersen,
// JCP 91, 461 (1989)): neighbors are averaged in pairs, level after level, and the naive SEM of
// the block means, std / sqrt(n_blocks), grows until the blocks outlast the correlation time.
// It is read where that curve levels off: at the first level whose successor exceeds it by no
// more than its own statistical error, sem / sqrt(2 (n_blocks - 1)). A series too short to get
// there is read at its largest blocks that still number MIN_SEM_BLOCKS, which is then a lower
// bound. An odd level drops its last block.
const MIN_SEM_BLOCKS = 4
function blocked_sem(values: readonly number[]): { sem: number; block_size: number } {
  const naive_sem = (blocks: readonly number[]) =>
    sample_std(blocks) / Math.sqrt(blocks.length)
  let blocks = values
  let level = { sem: naive_sem(blocks), block_size: 1 }
  while (blocks.length >= 2 * MIN_SEM_BLOCKS) {
    const pairs = Array.from(
      { length: blocks.length >> 1 },
      (_unused, idx) => (blocks[2 * idx] + blocks[2 * idx + 1]) / 2,
    )
    const next = { sem: naive_sem(pairs), block_size: 2 * level.block_size }
    if (next.sem <= level.sem * (1 + 1 / Math.sqrt(2 * (blocks.length - 1)))) break
    ;[blocks, level] = [pairs, next]
  }
  return level
}

export interface PlateauEstimate {
  mean: number
  // sample standard deviation σ of the tail: its spread, not the uncertainty of the mean
  std: number
  // block-averaged standard error of the mean (successive MD frames are correlated, so
  // std / sqrt(n_samples) would be too small) and the samples per block it was read at
  sem: number
  sem_block_size: number
  n_samples: number
  first_frame: number // 0-based frame number the tail starts at
}

// Mean, spread and standard error of a property over the last `tail_fraction` of its frame
// range: the temperature an NPH solid-liquid coexistence run settles onto (the model's melting
// point), or any other quantity's equilibrated plateau. `key` matches case- and
// separator-insensitively (`Temperature`, `temperature`). null when the rows lack it or the tail
// holds < 2 samples.
export function plateau_estimate(
  rows: readonly TrajectoryMetadata[],
  key: string,
  tail_fraction = 0.25,
): PlateauEstimate | null {
  if (!(tail_fraction > 0 && tail_fraction <= 1)) {
    throw new Error(`plateau_estimate: tail_fraction must lie in (0, 1], got ${tail_fraction}`)
  }
  const found = find_property(rows, key)
  if (!found) return null
  const { values, frame_indices } = found[1]
  let [first, last] = [Infinity, -Infinity]
  for (const frame of frame_indices)
    [first, last] = [Math.min(first, frame), Math.max(last, frame)]
  const start = last - tail_fraction * (last - first)
  const tail = values.filter(
    (value, idx) => frame_indices[idx] >= start && Number.isFinite(value),
  )
  if (tail.length < 2) return null
  const { sem, block_size } = blocked_sem(tail)
  return {
    mean: mean(tail),
    std: sample_std(tail),
    sem,
    sem_block_size: block_size,
    n_samples: tail.length,
    first_frame: Math.ceil(start),
  }
}

// A property's config, matched exactly, else case-insensitively (Energy -> energy), else as
// the temperature it is an alias of (Temp, c_temp, T)
export const property_config_for = (
  key: string,
  property_config: Record<string, TrajPropertyConfig>,
): TrajPropertyConfig | undefined =>
  property_config[key] ??
  property_config[key.toLowerCase()] ??
  (temperature_key_rank(key) >= 0 ? property_config.temperature : undefined)

export function extract_label_and_unit(
  key: string,
  property_config: Record<string, TrajPropertyConfig>,
): { clean_label: string; unit: string; axis_group?: string } {
  const config = property_config_for(key, property_config)
  return config
    ? { clean_label: config.label, unit: config.unit, axis_group: config.axis_group }
    : { clean_label: humanize(key), unit: `` }
}

function calculate_priority(unit: string, group_series: readonly DataSeries[]): number {
  const unit_priority = ENERGY_UNITS.indexOf(unit)
  if (unit_priority !== -1) return unit_priority

  const has_label = (text: string): boolean =>
    group_series.some(({ label }) => label?.toLowerCase().includes(text))
  if (has_label(`energy`)) return 10
  if (has_label(`f`)) return 100

  return 1000 // Default low priority
}

// Series from property statistics: one per property, coloured in order, visible when the
// property (or another in its unit group) is requested, capped at two axes by priority. With
// nothing requested the highest-priority group shows so the plot is never empty.
type PropertySeries = DataSeries & { id: string; visible: boolean }

export function generate_plot_series(
  rows: readonly TrajectoryMetadata[],
  options: PlotSeriesOptions = {},
): PropertySeries[] {
  if (rows.length === 0) return []
  const {
    property_config = trajectory_property_config,
    default_visible_properties,
    relative_energy = false,
    include_all_properties = false,
    x_map = FRAME_X_MAP,
  } = options
  const series: PropertySeries[] = []
  // Frame numbers outlive this call so caches keyed on the x array (smoothing, downsampling)
  // keep hitting across re-renders; step/time grids depend on the x_map, so stay per call.
  const x_grids =
    x_map.to_x === FRAME_X_MAP.to_x
      ? frame_number_grids
      : new WeakMap<readonly number[], number[]>()
  const { all, time_series } = cached_properties(rows)
  for (const [key, { values, frame_indices }] of include_all_properties ? all : time_series) {
    const { clean_label, unit, axis_group } = extract_label_and_unit(key, property_config)
    const reference =
      relative_energy && is_energy_property(key) ? values.find(Number.isFinite) : undefined
    const label = reference === undefined ? clean_label : `Δ ${clean_label}`
    const color = PLOT_COLORS[series.length % PLOT_COLORS.length]
    // Dense properties share one frame grid; map it to x coordinates once.
    let x_values = x_grids.get(frame_indices)
    if (!x_values) {
      x_values = frame_indices.map(x_map.to_x)
      x_grids.set(frame_indices, x_values)
    }
    series.push({
      id: key,
      x: x_values,
      y: reference === undefined ? values : values.map((value) => value - reference),
      label,
      unit,
      visible: false,
      y_axis: `y`,
      ...(axis_group && { axis_group }),
      markers: values.length < 30 ? `line+points` : `line`,
      // Series-level (not per point): every consumer resolves a scalar metadata object
      metadata: {
        series_label: unit ? `${label} (${unit})` : label,
        property_key: key, // original property key for robust lookups
      },
      line_style: { color, width: 2 },
      point_style: { fill: color, stroke: color, stroke_width: 1 },
    })
  }

  const groups = group_axis_series(series, {
    is_visible: () => true,
    priority: calculate_priority,
  })
  const requested_groups = groups.filter((group) =>
    group.series.some((srs) =>
      default_visible_properties
        ? default_visible_properties.has(srs.id)
        : DEFAULT_VISIBLE.has(normalize_property_key(srs.id)),
    ),
  )
  const selected_groups = requested_groups.length > 0 ? requested_groups : groups.slice(0, 1)
  // These series are ours: assign the already sorted groups without regrouping or cloning.
  selected_groups.slice(0, 2).forEach((group, idx) => {
    for (const srs of group.series) {
      srs.visible = true
      srs.y_axis = idx === 0 ? `y` : `y2`
    }
  })
  return include_all_properties
    ? groups.flatMap((group) => group.series)
    : series.toSorted((srs_a, srs_b) => Number(srs_b.visible) - Number(srs_a.visible))
}

// Visibility changes reuse data arrays and keep legend order stable. Hidden series join
// their group's axis, otherwise target the free axis or replace y when both are occupied.
export function with_visible_properties(
  series: readonly PropertySeries[],
  visible_properties: readonly string[] | undefined,
): PropertySeries[] {
  const selected = visible_properties && new Set(visible_properties)
  const is_visible = (srs: PropertySeries) => (selected ? selected.has(srs.id) : srs.visible)
  const groups = group_axis_series(series, { is_visible, priority: calculate_priority }).slice(
    0,
    2,
  )
  const axes = new Map(
    groups.map((group, idx) => [group.key, idx === 0 ? `y` : `y2`] as const),
  )
  const hidden_axis = axes.size === 2 ? `y` : `y2`
  return series.map((srs) => {
    const axis = axes.get(axis_group_key(srs))
    return {
      ...srs,
      visible: is_visible(srs) && axis !== undefined,
      y_axis: axis ?? hidden_axis,
    }
  })
}

// Prefer structure-only when every visible trace looks flat at the default axis scales.
// 0.5% of an axis span is about two pixels on a 400px plot. This is a display heuristic,
// not a scientific tolerance: a tiny signal filling its own axis still earns a plot.
export function should_hide_plot(frame_count: number, plot_series: DataSeries[]): boolean {
  if (frame_count <= 1 || plot_series.length === 0) return true

  const visible_series = plot_series.filter((srs) => srs.visible)
  if (visible_series.length === 0) return false // Keep the legend available to restore series

  const scale_types = generate_axis_scale_types(plot_series)
  return ([`y`, `y2`] as const).every((axis) => {
    let axis_min = Infinity
    let axis_max = -Infinity
    let largest_span = 0
    for (const series of visible_series) {
      if ((series.y_axis ?? `y`) !== axis) continue
      let series_min = Infinity
      let series_max = -Infinity
      for (let idx = 0; idx < series.y.length; idx++) {
        const value = series.y[idx]
        if (!Number.isFinite(value) || !Number.isFinite(series.x[idx])) continue
        const scaled = scale_types[axis] === `log` ? Math.log10(value) : value
        series_min = Math.min(series_min, scaled)
        series_max = Math.max(series_max, scaled)
      }
      axis_min = Math.min(axis_min, series_min)
      axis_max = Math.max(axis_max, series_max)
      largest_span = Math.max(largest_span, series_max - series_min)
    }
    return largest_span === 0 || largest_span < 0.005 * (axis_max - axis_min)
  })
}

const series_is_visible = (series: DataSeries): boolean => series.visible === true

export const generate_axis_labels = (plot_series: DataSeries[]) =>
  get_axis_labels(plot_series, { is_visible: series_is_visible })

// Log-scale heuristic: a y-axis defaults to log scale when every visible series on
// it is strictly positive AND their combined values span at least three decades.
// SCF convergence residuals (|ΔE|, density rms) span 6+ decades and degenerate into
// hockey sticks on linear axes; plain energies (large negative) stay linear.
export const generate_axis_scale_types = (plot_series: DataSeries[]) =>
  get_axis_scale_types(plot_series, {
    can_use_log_scale: (series) => series.axis_group === SCF_AXIS_GROUP,
    is_visible: series_is_visible,
  })

// A y axis whose visible series all have a fixed range in the property config (a fraction's
// [0, 1]) spans the union of those ranges instead of the data; others stay auto (undefined)
export function generate_axis_ranges(
  plot_series: readonly DataSeries[],
  property_config: Record<string, TrajPropertyConfig> = trajectory_property_config,
): Record<`y` | `y2`, [number, number] | undefined> {
  const range_for = (axis: `y` | `y2`): [number, number] | undefined => {
    let range: [number, number] | undefined
    for (const series of plot_series) {
      if (!series_is_visible(series) || (series.y_axis ?? `y`) !== axis) continue
      const { metadata } = series
      const key = metadata && !Array.isArray(metadata) ? metadata.property_key : undefined
      const fixed =
        typeof key === `string` ? property_config_for(key, property_config)?.range : undefined
      if (!fixed) return undefined
      range = range
        ? [Math.min(range[0], fixed[0]), Math.max(range[1], fixed[1])]
        : [fixed[0], fixed[1]]
    }
    return range
  }
  return { y: range_for(`y`), y2: range_for(`y2`) }
}

// Last sampling per source y array, reused while x, raw_y, limit and color also match: legend
// toggles rebuild series objects around the same arrays, so they resample nothing
const scatter_cache = new WeakMap<
  ArrayLike<number>,
  { key: unknown[]; prepared: Pick<DataSeries, `x` | `y` | `raw_y` | `line_underlays`> }
>()

// Downsample and smooth long series for display. Hidden series (visible === false) pass
// through untouched: sampling ~20 unused columns on every property batch dominated streaming.
export function prepare_trajectory_scatter_series(
  series: readonly DataSeries[],
  max_points: number,
): DataSeries[] {
  if (!Number.isFinite(max_points) || max_points < 2) {
    throw new RangeError(`max_points must be finite and at least 2, got ${max_points}`)
  }
  const limit = Math.floor(max_points)
  return series.map((data_series, series_idx) => {
    assert_series_lengths(data_series, series_idx)
    if (data_series.x.length <= limit || data_series.visible === false) return data_series
    const source_raw_y = data_series.raw_y ?? data_series.y
    const color = data_series.line_style?.color ?? `currentColor`
    const key = [data_series.x, source_raw_y, limit, color]
    const cached = scatter_cache.get(data_series.y)
    let prepared = cached?.key.every((part, idx) => part === key[idx]) && cached.prepared
    if (!prepared) {
      let window_size = Math.max(5, Math.round(data_series.x.length / 50))
      if (window_size % 2 === 0) window_size++
      const sampled = downsample_indices(data_series.x, source_raw_y, limit)
      const sampled_x = sampled.map((idx) => data_series.x[idx])
      const sampled_raw_y = sampled.map((idx) => source_raw_y[idx])
      const underlay_stroke = `color-mix(in srgb, ${color} 18%, transparent)`
      prepared = {
        x: sampled_x,
        y: smooth_moving_average(data_series.y, window_size, sampled),
        raw_y: sampled_raw_y,
        line_underlays: [
          {
            x: sampled_x,
            y: sampled_raw_y,
            line_style: { color: underlay_stroke, width: 1, curve: `linear` },
          },
        ],
      }
      scatter_cache.set(data_series.y, { key, prepared })
    }
    return {
      ...data_series,
      ...prepared,
      markers: `line`,
      line_style: { color, width: 2.5, curve: `monotone` },
    }
  })
}

// Largest-Triangle-Three-Buckets keeps endpoints and visually important extrema while
// limiting long trajectories to roughly one point per plot pixel. Uniform decimation can
// miss narrow energy spikes; drawing all 24k+ samples turns quantized thermal noise into a
// solid wall and makes hover/layout work scale with the file instead of the viewport.
function downsample_indices(
  x_values: ArrayLike<number>,
  y_values: ArrayLike<number>,
  limit: number,
): number[] {
  const last_idx = x_values.length - 1
  if (limit === 2) return [0, last_idx]

  const sampled = [0]
  const bucket_width = (x_values.length - 2) / (limit - 2)
  let anchor_idx = 0
  for (let bucket_idx = 0; bucket_idx < limit - 2; bucket_idx++) {
    let anchor_x = x_values[anchor_idx]
    let anchor_y = y_values[anchor_idx]
    const average_start = Math.floor((bucket_idx + 1) * bucket_width) + 1
    const average_end = Math.min(
      Math.floor((bucket_idx + 2) * bucket_width) + 1,
      x_values.length,
    )
    let average_x = 0
    let average_y = 0
    let average_count = 0
    for (let point_idx = average_start; point_idx < average_end; point_idx++) {
      const point_x = x_values[point_idx]
      const point_y = y_values[point_idx]
      if (!Number.isFinite(point_x) || !Number.isFinite(point_y)) continue
      average_x += point_x
      average_y += point_y
      average_count++
    }
    if (average_count > 0) {
      average_x /= average_count
      average_y /= average_count
    } else {
      average_x = Number.isFinite(anchor_x) ? anchor_x : 0
      average_y = Number.isFinite(anchor_y) ? anchor_y : 0
    }

    const bucket_start = Math.floor(bucket_idx * bucket_width) + 1
    const bucket_end = Math.min(Math.floor((bucket_idx + 1) * bucket_width) + 1, last_idx)
    if (!Number.isFinite(anchor_x)) anchor_x = average_x
    if (!Number.isFinite(anchor_y)) anchor_y = average_y
    let selected_idx = -1
    let max_area = -1
    for (let point_idx = bucket_start; point_idx < bucket_end; point_idx++) {
      const point_x = x_values[point_idx]
      const point_y = y_values[point_idx]
      if (!Number.isFinite(point_x) || !Number.isFinite(point_y)) continue
      const area = Math.abs(
        (anchor_x - average_x) * (point_y - anchor_y) -
          (anchor_x - point_x) * (average_y - anchor_y),
      )
      if (area > max_area) {
        max_area = area
        selected_idx = point_idx
      }
    }
    if (selected_idx < 0) selected_idx = bucket_start
    sampled.push(selected_idx)
    anchor_idx = selected_idx
  }
  sampled.push(last_idx)
  return sampled
}
