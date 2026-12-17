// Unary phase ladder: one element's sequence of stable phases along temperature at fixed
// pressure, one row per dataset (experiment, then models). Pure helpers behind PhaseLadder.svelte.

import { match_sorted, point_in_polygon, type Vec2 } from '#lib/math.ts'
import { is_sigma, parse_pt_data, pt_data_extent } from './pressure-temperature/data.ts'
import { derive_regions, interpolate_at } from './pressure-temperature/geometry.ts'
import type { PtPhase, PtPhaseDiagramData } from './pressure-temperature/types.ts'
import type { TempUnit } from './types.ts'
import { convert_temp, temp_scale } from './utils.ts'

// One phase change on heating
export interface LadderTransition {
  // Phase below the transition. Omit it on a row's first transition when the low-temperature
  // phase is unknown (drawn as an unknown range); every later transition must name it.
  from?: string
  to: string // phase above the transition
  temperature: number
  uncertainty?: number // standard error in the same unit; omitted counts as exact
  // Only known to lie at or above `temperature` (e.g. the solid survived the hottest run):
  // drawn as ≥ with the range above it unknown. Only allowed on a row's last transition.
  lower_bound?: boolean
}

export interface LadderRow {
  label: string // e.g. `Experiment` or a model name, unique across rows
  // ascending temperature; empty: nothing known. A phase may recur (bcc → fcc → bcc).
  transitions: LadderTransition[]
  flag?: string // annotation shown next to the label, e.g. `melts from wrong solid`
}

// Temperature span of one phase in a row. start/end are ±Infinity where the range runs past
// the row's first/last transition.
export interface LadderBand {
  phase: string | null // null: phase unknown
  start: number
  end: number
  unknown: boolean // the phase in this range isn't known (null phase, or above a lower bound)
  below: LadderTransition | null // transition at `start`
  above: LadderTransition | null // transition at `end`
}

// Signed offset of a transition from its counterpart in the reference row
export interface LadderDelta {
  reference: LadderTransition
  // temperature - reference.temperature, null when both are lower bounds (no constraint)
  delta: number | null
  // combined standard error of the two (omitted uncertainties count as 0), null when neither
  // transition has one
  sigma: number | null
  // `lower`: the transition is a lower bound, so the true delta is ≥ delta; `upper`: the
  // reference is, so it's ≤ delta
  bound: `lower` | `upper` | null
  from_differs: boolean // entered from another phase than in the reference (wrong solid melts)
}

export interface LadderHover {
  row: LadderRow
  row_idx: number
  band: LadderBand | null // hovered phase range, null when a transition tick is hovered
  transition: LadderTransition | null
  delta: LadderDelta | null // of the hovered transition vs the reference row
  missing: LadderTransition[] // missing_transitions vs the reference row
}

// Phases a row passes through, bottom to top (the unknown first phase left out)
const row_phase_ids = ({ transitions }: LadderRow): string[] => [
  ...(transitions[0]?.from === undefined ? [] : [transitions[0].from]),
  ...transitions.map((transition) => transition.to),
]

// Every problem in the rows: duplicate labels, unordered or non-finite temperatures, broken
// phase continuity (a transition's `from` must be the previous one's `to`), misplaced lower
// bounds and, when `phases` is given, phase ids it doesn't list
export function ladder_errors(
  rows: readonly LadderRow[],
  phases?: readonly PtPhase[],
): string[] {
  const errors: string[] = []
  const known = phases && new Set(phases.map((phase) => phase.id))
  const labels = new Set<string>()
  for (const row of rows) {
    const owner = `row '${row.label}'`
    if (!row.label) errors.push(`every row needs a non-empty label`)
    else if (labels.has(row.label)) errors.push(`duplicate row label '${row.label}'`)
    labels.add(row.label)
    const { transitions } = row
    transitions.forEach((transition, idx) => {
      const { from, to, temperature, uncertainty, lower_bound } = transition
      const name = `${owner} transition ${idx} (${from ?? `?`} → ${to})`
      if (!Number.isFinite(temperature)) errors.push(`${name} temperature must be finite`)
      if (uncertainty !== undefined && !is_sigma(uncertainty)) {
        errors.push(`${name} uncertainty must be finite and non-negative`)
      }
      if (from === to) errors.push(`${name} goes from a phase to itself`)
      const prev = transitions[idx - 1]
      if (prev) {
        if (!(temperature > prev.temperature)) {
          errors.push(
            `${name} at ${temperature} must be above the previous one at ${prev.temperature}`,
          )
        }
        if (from !== prev.to) {
          errors.push(`${name} must start from the previous transition's phase '${prev.to}'`)
        }
      }
      if (lower_bound && idx !== transitions.length - 1) {
        errors.push(`${name} is a lower bound, which only the last transition can be`)
      }
    })
    for (const id of new Set(row_phase_ids(row))) {
      if (known && !known.has(id)) errors.push(`${owner} references unknown phase '${id}'`)
    }
  }
  return errors
}

// Phase ranges of a valid row (see ladder_errors), bottom to top. Below an omitted first
// `from` the phase is unknown, above a lower-bound transition too; a row without transitions
// is one unknown band.
export function ladder_bands({ transitions }: LadderRow): LadderBand[] {
  const first = transitions[0] ?? null
  return [
    {
      phase: first?.from ?? null,
      start: -Infinity,
      end: first?.temperature ?? Infinity,
      unknown: first?.from === undefined,
      below: null,
      above: first,
    },
    ...transitions.map((below, idx) => {
      const above = transitions[idx + 1] ?? null
      return {
        phase: below.to,
        start: below.temperature,
        end: above?.temperature ?? Infinity,
        unknown: Boolean(below.lower_bound),
        below,
        above,
      }
    }),
  ]
}

// The transition in `other` matching row.transitions[idx], null when there's none. Entries into
// one phase pair up one-to-one in temperature order, nearest in temperature (see
// match_sorted: the fewer entries all pair, the extra ones of the other row stay unmatched), so
// a model flipping bcc ⇄ fcc pairs the flip closest to the reference's, whichever entry it is.
// Symmetric: a transition's counterpart has it as its own. Only the phase entered counts, so
// melting from the wrong solid still matches the melting point.
function counterpart(row: LadderRow, idx: number, other: LadderRow): LadderTransition | null {
  const { to } = row.transitions[idx]
  const [own, theirs] = [row, other].map(({ transitions }) =>
    transitions.filter((transition) => transition.to === to),
  )
  const rank = own.indexOf(row.transitions[idx])
  const temps = (transitions: LadderTransition[]) =>
    transitions.map(({ temperature }) => temperature)
  if (own.length <= theirs.length) return theirs[match_sorted(temps(own), temps(theirs))[rank]]
  const matched = match_sorted(temps(theirs), temps(own)).indexOf(rank)
  return matched === -1 ? null : theirs[matched]
}

// row.transitions[idx] vs its counterpart in the reference row, null when there's none
export function transition_delta(
  row: LadderRow,
  idx: number,
  reference: LadderRow,
): LadderDelta | null {
  const ref = counterpart(row, idx, reference)
  if (!ref) return null
  const transition = row.transitions[idx]
  const sigmas = [transition.uncertainty, ref.uncertainty]
  const [own_bound, ref_bound] = [transition.lower_bound, ref.lower_bound]
  return {
    reference: ref,
    delta: own_bound && ref_bound ? null : transition.temperature - ref.temperature,
    sigma: sigmas.some((sigma) => sigma !== undefined)
      ? Math.hypot(...sigmas.map((sigma) => sigma ?? 0))
      : null,
    bound: own_bound && !ref_bound ? `lower` : ref_bound && !own_bound ? `upper` : null,
    from_differs:
      transition.from !== undefined && ref.from !== undefined && transition.from !== ref.from,
  }
}

// Reference transitions without a counterpart in the row (e.g. a missed α → β), except where the
// row's phase is unknown
export function missing_transitions(row: LadderRow, reference: LadderRow): LadderTransition[] {
  const unknown = ladder_bands(row).filter((band) => band.unknown)
  return reference.transitions.filter(
    ({ temperature }, idx) =>
      !counterpart(reference, idx, row) &&
      !unknown.some(({ start, end }) => temperature > start && temperature < end),
  )
}

// The given phases, then any phase id the rows use that they don't list (named by its id), so
// one color map serves every row
export const ladder_phases = (
  rows: readonly LadderRow[],
  phases: readonly PtPhase[] = [],
): PtPhase[] => {
  const listed = new Set(phases.map((phase) => phase.id))
  const extra = [...new Set(rows.flatMap(row_phase_ids))].filter((id) => !listed.has(id))
  return [...phases, ...extra.map((id) => ({ id }))]
}

// Default temperature window: every transition, padded so the first and last phases get room
// (12% of the span, at least 10% of the top temperature, both in K so the window doesn't depend
// on the unit), never below absolute zero. Uncertainties are left out, so one huge error bar
// can't squash every row; bars running past the window lose their end cap. null when no row
// has a transition.
export function ladder_extent(rows: readonly LadderRow[], unit: TempUnit): Vec2 | null {
  // ladder_errors verifies ascending transitions. Only the ends can set the bounds.
  let [first, last] = [Infinity, -Infinity]
  for (const { transitions } of rows) {
    if (!transitions.length) continue
    first = Math.min(first, transitions[0].temperature)
    last = Math.max(last, transitions[transitions.length - 1].temperature)
  }
  if (first === Infinity) return null
  const lo = convert_temp(first, unit, `K`)
  const hi = convert_temp(last, unit, `K`)
  const pad = Math.max(0.12 * (hi - lo), 0.1 * hi, 1)
  return [convert_temp(Math.max(0, lo - pad), `K`, unit), convert_temp(hi + pad, `K`, unit)]
}

// === Cut of a pressure-temperature diagram ===

// How far an isobar's crossing with a boundary moves in T when the boundary shifts ±shift in
// pressure: follow the polyline from the crossing (on segment seg_idx) both ways until it is
// `shift` from the isobar, and take the larger T change. That's shift · |dT/dP| while it stays
// on the crossing's segment, but it follows the line's real course past kinks, and a line
// ending first (a triple point, beyond which other lines take over, or the data's edge) bounds
// it, so a near-vertical segment gives at most the distance to the line's end rather than
// shift · |dT/dP| → ∞.
function isobar_shift_sigma(
  points: readonly Vec2[],
  seg_idx: number,
  [pressure, temperature]: Vec2,
  shift: number,
): number {
  if (!(shift > 0)) return 0
  const reach = (step: 1 | -1): number => {
    let [p_prev, t_prev] = [pressure, temperature]
    for (let idx = step === 1 ? seg_idx + 1 : seg_idx; points[idx]; idx += step) {
      const [p_next, t_next] = points[idx]
      if (Math.abs(p_next - pressure) >= shift) {
        const target = pressure + Math.sign(p_next - pressure) * shift
        return t_prev + ((target - p_prev) / (p_next - p_prev)) * (t_next - t_prev)
      }
      ;[p_prev, t_prev] = [p_next, t_next]
    }
    return t_prev
  }
  return Math.max(Math.abs(reach(1) - temperature), Math.abs(reach(-1) - temperature))
}

// Ladder row of a P-T diagram at one pressure (in the data's pressure unit): every stable
// boundary crossing the isobar becomes a transition, converted to `temperature_unit`. Its
// uncertainty is the larger of sigma_t and sigma_p's T shift along the line at fixed P (see
// isobar_shift_sigma), the same max the diagram's uncertainty band takes over the two errors'
// normal projections, so the error bar spans the band where the isobar cuts it. Crossings
// at one temperature (a triple point on the isobar) merge into one transition, and a boundary
// the isobar only touches (same phase on both sides) is skipped. The phase in each range comes
// from the diagram's regions (explicit, else traced from the boundaries). The cut spans the
// data's own extent, not its plotted pressure_range/temperature_range. Throws when a transition
// isn't on a boundary between the phases found on either side.
export function pt_ladder_row(
  input: PtPhaseDiagramData,
  pressure: number,
  { label, temperature_unit = `K` }: { label?: string; temperature_unit?: TempUnit } = {},
): LadderRow {
  const { data, errors } = parse_pt_data({
    ...input,
    pressure_range: undefined,
    temperature_range: undefined,
  })
  if (!data) throw new Error(`Invalid P-T diagram: ${errors.join(`; `)}`)
  const [[p_lo, p_hi], [t_lo, t_hi]] = pt_data_extent(data)
  if (!(pressure >= p_lo && pressure <= p_hi)) {
    throw new Error(`pressure ${pressure} is outside the diagram's range [${p_lo}, ${p_hi}]`)
  }
  type Crossing = { temperature: number; sigma: number | null; phases: Set<string> }
  const crossings: Crossing[] = []
  for (const { metastable, points, sigma_t, sigma_p, phases } of data.boundaries) {
    if (metastable) continue
    for (let idx = 0; idx < points.length - 1; idx++) {
      const [[p_0, t_0], [p_1, t_1]] = [points[idx], points[idx + 1]]
      if (p_0 === p_1 || pressure < Math.min(p_0, p_1) || pressure > Math.max(p_0, p_1))
        continue
      const param = (pressure - p_0) / (p_1 - p_0)
      // exact at vertices, so a shared vertex hit from both of its segments merges below
      const temperature = param === 0 ? t_0 : param === 1 ? t_1 : t_0 + param * (t_1 - t_0)
      const sigma_p_at = interpolate_at(sigma_p, idx, param)
      const sigmas = [
        interpolate_at(sigma_t, idx, param),
        sigma_p_at === null
          ? null
          : isobar_shift_sigma(points, idx, [pressure, temperature], sigma_p_at),
      ].filter((sigma) => sigma !== null)
      crossings.push({
        temperature,
        sigma: sigmas.length ? Math.max(...sigmas) : null,
        phases: new Set(phases),
      })
    }
  }
  crossings.sort((left, right) => left.temperature - right.temperature)
  // merge coincident crossings: union of phases, largest sigma
  const merge_tol = 1e-9 * (t_hi - t_lo)
  const merged: Crossing[] = []
  for (const crossing of crossings) {
    const { temperature } = crossing
    // on the data's edge: no range beyond it to enter
    if (temperature === t_lo || temperature === t_hi) continue
    const prev = merged.at(-1)
    if (!prev || temperature - prev.temperature > merge_tol) {
      merged.push(crossing)
      continue
    }
    for (const phase of crossing.phases) prev.phases.add(phase)
    if (crossing.sigma !== null) prev.sigma = Math.max(prev.sigma ?? 0, crossing.sigma)
  }

  // Phase at the middle of each range between crossings, the isobar nudged off the window edge
  // so it isn't on a region's border
  const regions = data.regions ?? derive_regions(data).regions
  const nudge = 1e-6 * (p_hi - p_lo)
  const probe_p = Math.min(Math.max(pressure, p_lo + nudge), p_hi - nudge)
  const temps = [t_lo, ...merged.map(({ temperature }) => temperature), t_hi]
  const phase_ids = temps.slice(1).map((temp, idx) => {
    const mid = (temps[idx] + temp) / 2
    const region = regions.findLast(({ vertices }) => point_in_polygon(probe_p, mid, vertices))
    if (!region) {
      throw new Error(`no phase region at P = ${pressure}, T = ${mid}; pass explicit regions`)
    }
    return region.phase
  })
  const from_unit = data.temperature_unit ?? `K`
  const to_unit = (temp: number) => convert_temp(temp, from_unit, temperature_unit)
  const sigma_factor = temp_scale(from_unit, temperature_unit)
  return {
    label: label ?? data.title ?? data.system ?? `P-T diagram`,
    transitions: merged.flatMap(({ temperature, sigma, phases }, idx) => {
      const [from, to] = [phase_ids[idx], phase_ids[idx + 1]]
      if (from === to) return []
      if (!phases.has(from) || !phases.has(to)) {
        throw new Error(
          `boundary ${[...phases].join(`|`)} at T = ${temperature} doesn't separate the phases on either side (${from}, ${to})`,
        )
      }
      return [
        {
          from,
          to,
          temperature: to_unit(temperature),
          ...(sigma !== null && { uncertainty: sigma * sigma_factor }),
        },
      ]
    }),
  }
}
