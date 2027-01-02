// Semantics of the binary-phase-diagram/2 format: validation, phase labels and colors, marked
// points, boundary styles, and the observation layer drawn on top of a diagram

import { format_num } from 'svelte-widgets/format'
import { color as parse_color, hsl } from 'd3-color'
import { humanize } from '#lib/labels.ts'
import { first_duplicate, is_finite_number } from '#lib/utils.ts'
import { hash_string } from 'svelte-widgets/utils'
import { is_finite_vec2, type Vec2 } from '#lib/math.ts'
import {
  BINARY_DIAGRAM_FORMAT,
  type BinaryPhaseDiagram,
  type BoundaryKind,
  type CompUnit,
  type DiagramBoundary,
  type DiagramHit,
  type DiagramPoint,
  type DiagramRegion,
  type InvariantKind,
  type LeverRuleResult,
  type ObservationMarker,
  type ObservationPrediction,
  type ObservedPhase,
  type ObservationStatus,
  type PhaseHoverInfo,
  type PhaseObservation,
  type PointRef,
  type TempUnit,
} from './types.ts'
import {
  compute_lever_rule,
  find_region_at,
  format_composition,
  format_temperature,
  LIQUID_COLOR,
  SOLID_PHASE_PALETTE,
} from './utils.ts'

// Stroke style of each boundary kind
export const BOUNDARY_STYLES: Readonly<
  Record<BoundaryKind, { color: string; width: number; dash?: string }>
> = {
  liquidus: { color: `#1565c0`, width: 2.5 },
  solidus: { color: `#2e7d32`, width: 2 },
  solvus: { color: `#7b1fa2`, width: 1.5, dash: `5,3` },
  transus: { color: `#ef6c00`, width: 1.5, dash: `2,3` },
  invariant: { color: `#d32f2f`, width: 2 },
  miscibility_gap: { color: `#6d4c41`, width: 2, dash: `6,3` },
  magnetic: { color: `#455a64`, width: 1.5, dash: `8,3,2,3` },
  polymorphic: { color: `#00838f`, width: 1.5, dash: `1,3` },
}
// Every boundary of an overlay diagram shares one dashed stroke in that overlay's color: the
// first overlay takes config.colors.overlay, later ones step through these
const OVERLAY_DASH = `7,4`
const OVERLAY_STYLES = [
  { color: `#e6007e`, dash: OVERLAY_DASH },
  { color: `#ef6c00`, dash: `3,3` },
  { color: `#00838f`, dash: `10,3,2,3` },
  { color: `#6a1b9a`, dash: `5,2` },
  { color: `#558b2f`, dash: `2,2,6,2` },
] as const
export const overlay_style = (idx: number, first_color: string) => {
  const { color, dash } = OVERLAY_STYLES[idx % OVERLAY_STYLES.length]
  return { color: idx ? color : first_color, dash }
}

// Marker color and legend label of a scored observation's verdict
export const VERDICT_STYLES = {
  pass: { color: `#00897b`, label: `Prediction passes` },
  fail: { color: `#d32f2f`, label: `Prediction fails` },
} as const

// Marker label of each invariant kind
const INVARIANT_LABELS: Readonly<Record<InvariantKind, string>> = {
  eutectic: `E`,
  eutectoid: `Ed`,
  monotectic: `M`,
  metatectic: `Mt`,
  peritectic: `P`,
  peritectoid: `Pd`,
  syntectic: `S`,
  inverse_melting: `IM`,
}

const PHASE_KINDS: readonly string[] = [`liquid`, `solid`, `gas`]
const PROVENANCE_KINDS: readonly string[] = [`assessment`, `model`, `sketch`]
// Array.every skips holes. A missing coordinate or grid value is malformed input.
function every_entry<Item>(
  list: readonly Item[],
  valid: (item: Item, idx: number) => boolean,
) {
  for (let idx = 0; idx < list.length; idx++) if (!valid(list[idx], idx)) return false
  return true
}

const length = (list: unknown): number => (Array.isArray(list) ? list.length : 0)
const in_unit = (val: unknown): boolean => is_finite_number(val) && val >= 0 && val <= 1
const non_negative = (val: unknown): boolean => is_finite_number(val) && val >= 0
const increasing = (list: unknown): list is number[] =>
  Array.isArray(list) &&
  list.length >= 2 &&
  every_entry(list, (val, idx) => is_finite_number(val) && (!idx || list[idx - 1] < val))
// region and boundary x may stray past [0, 1] by float noise, not by more
const X_TOL = 1e-9
const in_x_range = ([x_val]: Vec2): boolean => x_val >= -X_TOL && x_val <= 1 + X_TOL

// Problems that keep a value from rendering as a binary-phase-diagram/2 (empty when valid).
// Takes untrusted JSON and never throws: element shapes are checked before their fields are
// read, phase ids everywhere they are referenced (so lookups by id never miss), and every
// coordinate the renderer scales is a finite number (x a mole fraction in [0, 1]).
export function diagram_errors(value: unknown): string[] {
  if (typeof value !== `object` || value === null || Array.isArray(value)) {
    return [`a diagram is a JSON object, got ${JSON.stringify(value)}`]
  }
  // fields are read through checks that accept any value, so this cast never trusts them
  const data = value as BinaryPhaseDiagram & { error?: unknown }
  if (typeof data.error === `string`) return [`emitter failure record: ${data.error}`]
  if (data.format !== BINARY_DIAGRAM_FORMAT) {
    return [`format is ${JSON.stringify(data.format)}, expected "${BINARY_DIAGRAM_FORMAT}"`]
  }
  const errors: string[] = []
  const { components, pressure_gpa, temperature_range, phases, provenance } = data
  if (
    !Array.isArray(components) ||
    components.length !== 2 ||
    !every_entry(components, (comp) => typeof comp === `string`) ||
    components[0] === components[1]
  ) {
    errors.push(`components must be two distinct strings, got ${JSON.stringify(components)}`)
  }
  if (!is_finite_number(pressure_gpa)) {
    errors.push(
      `pressure_gpa must be a finite number (GPa), got ${JSON.stringify(pressure_gpa)}`,
    )
  }
  if (
    !is_finite_vec2(temperature_range) ||
    !(0 <= temperature_range[0] && temperature_range[0] < temperature_range[1])
  ) {
    errors.push(
      `temperature_range must be [min, max] K, got ${JSON.stringify(temperature_range)}`,
    )
  }
  if (!PROVENANCE_KINDS.includes(provenance?.kind)) {
    errors.push(`provenance must be an object with kind ${PROVENANCE_KINDS.join(` | `)}`)
  }
  const lists = [
    `phases`,
    `boundaries`,
    `invariants`,
    `congruent_points`,
    `critical_points`,
    `unary_transitions`,
    `regions`,
    `polymorphic_transitions`,
  ] as const
  for (const key of lists) {
    const list: unknown = data[key]
    if (!Array.isArray(list)) errors.push(`${key} must be an array`)
    else if (!every_entry(list, (item) => typeof item === `object` && item !== null)) {
      errors.push(`${key} must hold objects`)
    }
  }
  if (errors.length) return errors

  phases.forEach(({ id, label, model_phase, kind, color }, idx) => {
    if (![id, label, model_phase].every((field) => typeof field === `string`)) {
      errors.push(`phases[${idx}] needs string id, label and model_phase`)
    }
    if (color != null && !parse_color(color)) {
      errors.push(
        `phases[${idx}] color must be a hex, rgb, hsl or named color, got "${color}"`,
      )
    }
    if (!PHASE_KINDS.includes(kind)) {
      errors.push(`phases[${idx}] kind must be ${PHASE_KINDS.join(` | `)}, got "${kind}"`)
    }
  })
  const ids = phases.map(({ id }) => id)
  const repeat = first_duplicate(ids)
  if (repeat !== undefined) errors.push(`duplicate phase id "${repeat}"`)
  const known = new Set<unknown>(ids)
  const check_ids = (where: string, refs: unknown) => {
    if (!Array.isArray(refs)) errors.push(`${where} phases must be an array of ids`)
    else if (!every_entry(refs, (ref) => known.has(ref))) {
      const unknown = [...refs].filter((ref) => !known.has(ref))
      errors.push(`${where} references unknown phase ${unknown.join(`, `)}`)
    }
  }
  const check_points = (where: string, points: unknown, min: number, noun: string) => {
    if (!Array.isArray(points) || points.length < min) {
      errors.push(`${where} has ${length(points)} ${noun}`)
    } else if (!every_entry(points, is_finite_vec2)) {
      errors.push(`${where} ${noun} must be [x, T] number pairs`)
    } else if (!points.every(in_x_range)) {
      errors.push(`${where} ${noun} need x in [0, 1]`)
    }
  }
  // marked points sit at a finite T and a mole fraction in [0, 1]
  const check_position = (where: string, temperature: unknown, compositions: unknown[]) => {
    if (!is_finite_number(temperature) || !every_entry(compositions, in_unit)) {
      errors.push(`${where} needs a finite temperature and compositions in [0, 1]`)
    }
  }
  data.regions.forEach(({ phases: refs, vertices }, idx) => {
    const where = `regions[${idx}]`
    check_ids(where, refs)
    if (![1, 2].includes(length(refs)) || new Set(refs).size !== length(refs)) {
      errors.push(`${where} needs one phase or two distinct phases`)
    }
    check_points(where, vertices, 3, `vertices`)
  })
  data.boundaries.forEach(({ kind, phases: refs, side, points, sigma_T }, idx) => {
    const where = `boundaries[${idx}]`
    check_ids(where, refs)
    if (side != null && !(Array.isArray(refs) && refs.includes(side))) {
      errors.push(`${where} side "${side}" is not one of its phases`)
    }
    if (!Object.hasOwn(BOUNDARY_STYLES, kind))
      errors.push(`${where} has unknown kind "${kind}"`)
    if (kind === `magnetic` && (length(refs) !== 1 || side != null)) {
      errors.push(`${where} is magnetic: one phase and no side`)
    }
    if ([`polymorphic`, `invariant`].includes(kind) && (length(refs) !== 3 || side != null)) {
      errors.push(`${where} is ${kind}: three phases and no side`)
    }
    check_points(where, points, 2, `points`)
    const sigma_shaped = Array.isArray(sigma_T) && length(sigma_T) === length(points)
    if (sigma_T !== undefined && !(sigma_shaped && every_entry(sigma_T, non_negative))) {
      errors.push(`${where} sigma_T needs one non-negative number per point`)
    }
  })
  const point_lists = [`invariants`, `congruent_points`, `unary_transitions`] as const
  for (const key of point_lists) {
    data[key].forEach(({ sigma_T }, idx) => {
      if (sigma_T !== undefined && !non_negative(sigma_T)) {
        errors.push(`${key}[${idx}] sigma_T must be a non-negative number`)
      }
    })
  }
  if (data.gibbs_energy !== undefined) {
    const model_phases = new Set<unknown>(phases.map(({ model_phase }) => model_phase))
    errors.push(...gibbs_errors(data.gibbs_energy, model_phases))
  }
  data.invariants.forEach(
    ({ kind, temperature, phases: refs, compositions, reaction }, idx) => {
      const where = `invariants[${idx}]`
      if (!Object.hasOwn(INVARIANT_LABELS, kind))
        errors.push(`${where} has unknown kind "${kind}"`)
      const sides = typeof reaction === `string` ? reaction_sides(reaction) : []
      const tokens = sides.flat()
      if (sides.length !== 2 || tokens.some((token) => !token)) {
        errors.push(
          `${where} reaction must read "A [+ B] -> C [+ D]", got ${JSON.stringify(reaction)}`,
        )
      } else check_ids(`${where} reaction`, tokens)
      check_ids(where, refs)
      if (length(refs) !== 3 || length(compositions) !== 3) {
        errors.push(
          `${where} needs 3 phases and 3 compositions, got ${length(refs)} and ${length(compositions)}`,
        )
      } else {
        check_position(where, temperature, compositions)
        if (
          !compositions.every(
            (comp, comp_idx) => !comp_idx || compositions[comp_idx - 1] <= comp,
          )
        ) {
          errors.push(`${where} compositions must increase with x`)
        }
      }
    },
  )
  data.congruent_points.forEach(({ phases: refs, temperature, composition }, idx) => {
    check_ids(`congruent_points[${idx}]`, refs)
    check_position(`congruent_points[${idx}]`, temperature, [composition])
  })
  data.critical_points.forEach(({ phase, temperature, composition }, idx) => {
    check_ids(`critical_points[${idx}]`, [phase])
    check_position(`critical_points[${idx}]`, temperature, [composition])
  })
  data.unary_transitions.forEach(({ component, temperature, above, below }, idx) => {
    check_ids(`unary_transitions[${idx}]`, [above, below])
    check_position(`unary_transitions[${idx}]`, temperature, [])
    if (!components.includes(component)) {
      errors.push(
        `unary_transitions[${idx}] component "${component}" is not a diagram component`,
      )
    }
  })
  data.polymorphic_transitions.forEach(({ temperature, composition, above, below }, idx) => {
    check_ids(`polymorphic_transitions[${idx}]`, [above, below])
    check_position(`polymorphic_transitions[${idx}]`, temperature, [composition])
  })
  return errors
}

// Problems of an optional gibbs_energy grid: increasing axes, known model phases and one
// finite-or-null value per grid node
function gibbs_errors(grid: unknown, model_phases: Set<unknown>): string[] {
  const where = `gibbs_energy`
  if (typeof grid !== `object` || grid === null) return [`${where} must be an object`]
  const { temperatures, compositions: comps, phases } = grid as Record<string, unknown>
  if (!increasing(temperatures) || !increasing(comps)) {
    return [`${where} temperatures and compositions must be increasing number arrays`]
  }
  // ΔG_mix subtracts the line joining the hull's ends, so the grid spans both pure components
  if (comps[0] !== 0 || comps.at(-1) !== 1) {
    return [`${where} compositions must run from 0 to 1, got ${comps[0]} to ${comps.at(-1)}`]
  }
  if (!Array.isArray(phases)) return [`${where} phases must be an array`]
  const names = phases.map(
    (phase: unknown) => (phase as { model_phase?: unknown })?.model_phase,
  )
  const repeat = first_duplicate(names)
  if (repeat !== undefined) {
    return [`${where} has duplicate model_phase ${JSON.stringify(repeat)}`]
  }
  const [n_temps, n_comps] = [temperatures.length, comps.length]
  return [...phases].flatMap((phase: unknown, idx) => {
    const { model_phase, values } = (phase ?? {}) as Record<string, unknown>
    if (!model_phases.has(model_phase)) {
      return [`${where}.phases[${idx}] references unknown model phase ${model_phase}`]
    }
    const shaped =
      Array.isArray(values) &&
      values.length === n_temps &&
      every_entry(
        values,
        (row) =>
          Array.isArray(row) &&
          row.length === n_comps &&
          every_entry(row, (val) => val === null || is_finite_number(val)),
      )
    return shaped
      ? []
      : [`${where}.phases[${idx}] values must be ${n_temps} x ${n_comps} numbers or nulls`]
  })
}

// Value as a binary-phase-diagram/2, throwing its joined diagram_errors when invalid
export function parse_diagram(value: unknown): BinaryPhaseDiagram {
  const errors = diagram_errors(value)
  if (errors.length) throw new Error(`Invalid phase diagram: ${errors.join(`; `)}`)
  return value as BinaryPhaseDiagram
}

// Description of a boundary edge from its side and phases, e.g. `L edge of (Ag) + L`
export function boundary_description(
  { kind, phases, side }: DiagramBoundary,
  label_of: (id: string) => string,
): string {
  const field = phases.map(label_of).join(` + `)
  if (!field) return kind
  return side ? `${kind} (${label_of(side)} edge of ${field})` : `${kind} of ${field}`
}

// Caption of a diagram's provenance: source, assessment and license, plus a warning for data
// not cleared for redistribution
export function provenance_caption({ provenance }: BinaryPhaseDiagram): string {
  const { source, assessment, license, redistribution } = provenance
  return [
    source,
    assessment && `assessment: ${assessment}`,
    license && `license: ${license}`,
    redistribution === `not_cleared` && `not cleared for redistribution`,
  ]
    .filter(Boolean)
    .join(`; `)
}

// Phase ids on each side of a reaction string like `LIQUID -> FCC_A1#1 + FCC_A1#2`
const reaction_sides = (reaction: string): string[][] =>
  reaction.split(`->`).map((side) => side.split(`+`).map((token) => token.trim()))

// Reaction with phase labels instead of ids, e.g. `L → (Ag) + (Cu)`
export const format_reaction = (reaction: string, label_of: (id: string) => string): string =>
  reaction_sides(reaction)
    .map((side) => side.map(label_of).join(` + `))
    .join(` → `)

// Phase id -> label lookup (ids are validated, so a miss is a caller bug)
export function phase_labeler(data: BinaryPhaseDiagram): (id: string) => string {
  const labels = new Map(data.phases.map(({ id, label }) => [id, label]))
  return (id) => {
    const label = labels.get(id)
    if (label === undefined) throw new Error(`Unknown phase id "${id}"`)
    return label
  }
}

// Region label from its phases' labels, e.g. `L + (Ag)`
export const region_label = (
  region: DiagramRegion | null,
  label_of: (id: string) => string,
): string => (region ? region.phases.map(label_of).join(` + `) : `–`)

// Sorted unique model phases of the given diagrams: pass the same list as `phase_color_keys`
// to every diagram of a comparison so a shared model phase gets one color in all of them
export const model_phase_keys = (diagrams: readonly BinaryPhaseDiagram[]): string[] =>
  [
    ...new Set(diagrams.flatMap(({ phases }) => phases.map(({ model_phase }) => model_phase))),
  ].toSorted()

// Lightness (HSL) drop per composition-set index: FCC_A1 keeps the base color, FCC_A1#1 and
// FCC_A1#2 get progressively darker shades of the same hue, so (Ag) | (Ag) + (Cu) | (Cu) and
// a gap inside a wrapping fcc field stay distinguishable while reading as one phase.
// Shades go darker, not lighter, since the palette's pastels already sit near white.
const COMPOSITION_SET_SHADE = 0.09
const GOLDEN_ANGLE_DEG = 137.508

// Opaque color per phase id, a function of model_phase and the color keys only: the color keys
// (the diagram's own model phases plus any `color_keys`, sorted) each take the palette slot
// they hash to, the next free slot on a collision. Liquid phases are sky blue (their keys
// still take a slot, so no slot depends on which diagram knows a key's kind). Ids sharing a
// model phase share its hue, a `#n` composition set shaded n steps darker. Diagrams given the
// same `color_keys` (e.g. model_phase_keys of all compared diagrams) color shared model phases
// identically, whatever phases only one of them has.
export function phase_colors(
  phases: BinaryPhaseDiagram[`phases`],
  color_keys: readonly string[] = [],
): Map<string, string> {
  const keys = new Set([...color_keys, ...phases.map(({ model_phase }) => model_phase)])
  const n_slots = SOLID_PHASE_PALETTE.length
  const taken = new Set<number>()
  const key_colors = new Map<string, string>()
  for (const [key_idx, key] of [...keys].toSorted().entries()) {
    // past the palette, further keys step around the hue circle by the golden angle
    if (key_idx >= n_slots) {
      const hue = ((key_idx - n_slots) * GOLDEN_ANGLE_DEG) % 360
      key_colors.set(key, hsl(hue, 0.5, 0.78).formatHex())
      continue
    }
    let slot = hash_string(key) % n_slots
    while (taken.has(slot)) slot = (slot + 1) % n_slots
    taken.add(slot)
    key_colors.set(key, SOLID_PHASE_PALETTE[slot])
  }
  return new Map(
    phases.map(({ id, kind, model_phase, color }) => {
      if (color != null) return [id, color]
      const base = kind === `liquid` ? LIQUID_COLOR : key_colors.get(model_phase)
      if (base === undefined) throw new Error(`No color key for model phase "${model_phase}"`)
      const set_idx = Number(/#(?<set>\d+)$/.exec(id)?.groups?.set ?? 0)
      if (!set_idx) return [id, base]
      const shade = hsl(base)
      shade.l = Math.max(0, shade.l - COMPOSITION_SET_SHADE * set_idx)
      return [id, shade.formatHex()]
    }),
  )
}

// Invariant, congruent, critical, pure-component and polymorphic points with labels and descriptions
export function diagram_points(data: BinaryPhaseDiagram): DiagramPoint[] {
  const label_of = phase_labeler(data)
  const is_liquid = new Set(
    data.phases.filter(({ kind }) => kind === `liquid`).map(({ id }) => id),
  )
  return [
    ...data.invariants.map(
      ({ kind, temperature, compositions, reaction, phases, sigma_T = 0 }): DiagramPoint => ({
        category: `invariant`,
        phases,
        kind,
        // phases are in order of increasing x: the middle one reacts (eutectic-type) or forms
        // (peritectic-type)
        composition: compositions[Math.floor(compositions.length / 2)],
        temperature,
        marker_label: INVARIANT_LABELS[kind],
        description: format_reaction(reaction, label_of),
        sigma_T,
      }),
    ),
    ...data.congruent_points.map(
      ({ temperature, composition, phases, sigma_T = 0 }): DiagramPoint => ({
        category: `congruent`,
        phases,
        kind: `congruent`,
        composition,
        temperature,
        marker_label: ``,
        description: `${phases.map(label_of).join(` ⇌ `)} without composition change`,
        sigma_T,
      }),
    ),
    ...data.critical_points.map(({ temperature, composition, phase }): DiagramPoint => ({
      category: `critical`,
      phases: [phase],
      kind: `critical`,
      composition,
      temperature,
      marker_label: ``,
      description: `${label_of(phase)} miscibility gap closes`,
      sigma_T: 0,
    })),
    ...data.unary_transitions.map(
      ({ component, temperature, above, below, sigma_T = 0 }): DiagramPoint => {
        const melting = is_liquid.has(above)
        return {
          category: `unary`,
          phases: [above, below],
          kind: melting ? `melting` : `transition`,
          composition: data.components.indexOf(component),
          temperature,
          marker_label: melting ? `Tₘ(${component})` : ``,
          description: `${component}: ${label_of(above)} → ${label_of(below)}`,
          sigma_T,
        }
      },
    ),
    ...data.polymorphic_transitions.map(
      ({ temperature, composition, above, below }): DiagramPoint => ({
        category: `polymorphic`,
        phases: [above, below],
        kind: `polymorphic`,
        composition,
        temperature,
        marker_label: ``,
        description: `${label_of(above)} → ${label_of(below)} at fixed composition`,
        sigma_T: 0,
      }),
    ),
  ]
}

// The point a PointRef names among `points`: of its category, the one sharing the largest
// share of its phases, then of its kind, then nearest by distance in x and in T scaled by
// `t_span` (K), so the pairing doesn't depend on plot size or zoom. `names_of` gives a phase
// id's names (model phase, label, stand-in target). Null when no point shares the category.
export function match_point(
  points: readonly DiagramPoint[],
  { category, kind, at: [x_ref, t_ref], phases = [] }: PointRef,
  t_span: number,
  names_of: (id: string) => readonly string[],
): DiagramPoint | null {
  const wanted = new Set(phases)
  // most shared phases first, then fewest extra ones (counts, since a ref names each phase
  // by model phase and label)
  const ranked = points
    .filter((point) => point.category === category)
    .map((point) => {
      const shared = point.phases.filter((id) =>
        names_of(id).some((name) => wanted.has(name)),
      ).length
      return {
        point,
        shared,
        extra: point.phases.length - shared,
        same_kind: point.kind === kind ? 1 : 0,
        dist: Math.hypot(point.composition - x_ref, (point.temperature - t_ref) / t_span),
      }
    })
    .toSorted(
      (rank_a, rank_b) =>
        rank_b.shared - rank_a.shared ||
        rank_a.extra - rank_b.extra ||
        rank_b.same_kind - rank_a.same_kind ||
        rank_a.dist - rank_b.dist,
    )
  return ranked[0]?.point ?? null
}

// A point's PointRef as a diagram writes it into the bound highlight, its phases named by
// model phase and label (diagram_errors guarantees every point phase id is a known phase)
export function point_ref(point: DiagramPoint, data: BinaryPhaseDiagram): PointRef {
  const { category, kind, composition, temperature } = point
  const phases = point.phases.flatMap((id) =>
    data.phases
      .filter((phase) => phase.id === id)
      .flatMap(({ model_phase, label }) => [model_phase, label]),
  )
  return { category, kind, at: [composition, temperature], phases: [...new Set(phases)] }
}

// Legend name of a diagram from its provenance: its model's name when it has one (e.g.
// `mace-mh-1`), else its kind (e.g. `Assessment`). Hosts wanting both relabel via map_legend.
export const diagram_name = ({ provenance }: BinaryPhaseDiagram): string =>
  // oxlint-disable-next-line typescript/prefer-nullish-coalescing -- an empty model name counts as none
  provenance.model || humanize(provenance.kind)

// Name of an overlay in the legend, tooltip and copied text: `Overlay` when it's the only one,
// its diagram_name among several
export const overlay_name = (overlay: BinaryPhaseDiagram, n_overlays: number): string =>
  n_overlays > 1 ? diagram_name(overlay) : `Overlay`

// Temperature window (K) spanning every given diagram's computed range
export function temperature_extent(diagrams: readonly BinaryPhaseDiagram[]): Vec2 {
  let [lower, upper] = [Infinity, -Infinity]
  for (const {
    temperature_range: [start, end],
  } of diagrams) {
    lower = Math.min(lower, start)
    upper = Math.max(upper, end)
  }
  return [lower, upper]
}

// Marker color and legend label of each observation status
const OBSERVATION_STATUS: Readonly<
  Record<ObservationStatus, { color: string; label: string }>
> = {
  ok: { color: `#2e7d32`, label: `Observed` },
  needs_verification: { color: `#ef6c00`, label: `Observed (unverified)` },
  needs_value: { color: `#757575`, label: `Observed (incomplete)` },
}
// Observation rows are untyped JSON: a status outside the known ones is drawn gray
export const status_color = (status: string): string =>
  OBSERVATION_STATUS[status as ObservationStatus]?.color ?? `#757575`
export const status_label = (status: string): string =>
  OBSERVATION_STATUS[status as ObservationStatus]?.label ?? `Observed (${status})`

// Drawable markers of the observation rows of this binary: one per phase with a composition,
// at the row's temperature (so an invariant's phases share one isotherm). Rows of the reversed
// system (B-A on an A-B diagram) have their compositions mirrored; a row without phases whose
// system is one component (a pure-component melting point) sits on that composition edge.
// Rows of other systems, and rows without a temperature or composition, are not drawn.
// A prediction of a row (matched by id) gives each marker its predicted x and T (null where
// it predicts none) and the verdict.
export function observation_markers(
  rows: readonly PhaseObservation[],
  [comp_a, comp_b]: readonly string[],
  predictions: readonly ObservationPrediction[] = [],
): ObservationMarker[] {
  const by_id = new Map(predictions.map((prediction) => [prediction.id, prediction]))
  return rows.flatMap((row): ObservationMarker[] => {
    const { T_K: temperature, phases = [], system } = row
    if (!is_finite_number(temperature)) return []
    const { T_K, x: predicted_xs = [], pass = null } = by_id.get(row.id) ?? {}
    const predicted_t = is_finite_number(T_K) ? T_K : null
    const marker = (
      phase: ObservedPhase | null,
      composition: number,
      predicted_x: number | null,
    ): ObservationMarker => ({
      row,
      phase,
      composition,
      temperature,
      predicted_x,
      predicted_t,
      pass,
    })
    if (phases.length === 0) {
      const edge = [comp_a, comp_b].indexOf(system)
      return edge === -1 ? [] : [marker(null, edge, null)]
    }
    const mirrored = system === `${comp_b}-${comp_a}`
    if (!mirrored && system !== `${comp_a}-${comp_b}`) return []
    const orient = (x_val: number) => (mirrored ? 1 - x_val : x_val)
    return phases.flatMap((phase, idx) => {
      if (!is_finite_number(phase.x)) return []
      const model_x = predicted_xs[idx]
      return [
        marker(phase, orient(phase.x), is_finite_number(model_x) ? orient(model_x) : null),
      ]
    })
  })
}

// Region and lever rule of a diagram at (composition, temperature)
export function diagram_hit(
  { regions }: BinaryPhaseDiagram,
  composition: number,
  temperature: number,
): DiagramHit {
  const region = find_region_at(regions, composition, temperature)
  return { region, lever_rule: region && compute_lever_rule(region, composition, temperature) }
}

// Lever rule as one row per tie-line end: its phase, phase fraction and composition
export const lever_rule_rows = (
  lever_rule: LeverRuleResult,
  label_of: (id: string) => string,
) =>
  ([`left`, `right`] as const).map((side) => {
    const id = lever_rule[`${side}_phase`]
    const location = lever_rule[`${side}_composition`]
    return { id, label: label_of(id), fraction: lever_rule[`fraction_${side}`], location }
  })

// Hover info as copyable text for the clipboard, with each shown overlay's phase set at the
// same (x, T) (info.overlay_hits, so it matches the tooltip, pinned snapshots included)
export function format_hover_info_text(
  info: PhaseHoverInfo,
  data: BinaryPhaseDiagram,
  {
    overlays = [],
    temp_unit = `K`,
    comp_unit = `at%`,
  }: {
    // in info.overlay_hits order, null for a hidden one
    overlays?: readonly (BinaryPhaseDiagram | null)[]
    temp_unit?: TempUnit
    comp_unit?: CompUnit
  } = {},
): string {
  const label_of = phase_labeler(data)
  const [component_a, component_b] = data.components
  const { composition, temperature } = info
  const comp = (value: number) => format_composition(value, comp_unit)
  const lines: string[] = [
    `Phase: ${region_label(info.region, label_of)}`,
    ...overlays.flatMap((overlay, idx) => {
      const hit = info.overlay_hits[idx]
      if (!overlay || !hit) return []
      return [
        `${overlay_name(overlay, overlays.length)} phase: ${region_label(hit.region, phase_labeler(overlay))}`,
      ]
    }),
    `Temperature: ${format_temperature(temperature, temp_unit)}`,
    `Composition: ${comp(composition)} ${component_b} (${comp(1 - composition)} ${component_a})`,
  ]
  if (info.lever_rule) {
    lines.push(``, `Lever Rule:`)
    for (const { label, fraction, location } of lever_rule_rows(info.lever_rule, label_of)) {
      lines.push(`  ${label}: ${format_num(fraction * 100, `.1f`)}% (at ${comp(location)})`)
    }
  }
  return lines.join(`\n`)
}
