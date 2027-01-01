// Thermodynamics of candidate reactions, all expressed as small linear programs over the working
// phase set so the same code handles binaries through quinaries and open gas reservoirs.
import {
  compute_gas_chemical_potential,
  get_default_gas_provider,
} from '#lib/convex-hull/gas-thermodynamics.ts'
import { DEFAULT_GAS_PRESSURES } from '#lib/convex-hull/types.ts'
import type { GasSpecies, HullMark } from '#lib/convex-hull/types.ts'
import { solve_linear_program } from '#lib/math.ts'
import { type PlannerPhase, ENERGY_TOL, to_phase_ref } from './phases.ts'
import { format_mev } from './format-mev.ts'
import type {
  CompetingPhase,
  PairwiseInterface,
  PhaseRef,
  SynthesisReaction,
  SynthesisRoute,
  ReactionSpecies,
  SelectivityMetrics,
  SynthesisConditions,
} from './types.ts'

const COEFF_TOL = 1e-7
// Upper end of the 1 K temperature scan for downhill windows (K)
const MAX_SCAN_TEMPERATURE = 2000

// Formula-unit atom counts of a phase per element of the phase set, and its energy per formula unit
const fu_counts = (phase: PlannerPhase): number[] =>
  phase.fractions.map((fraction) => fraction * phase.n_atoms_per_fu)
const fu_energy = (phase: PlannerPhase): number => phase.energy_per_atom * phase.n_atoms_per_fu
const negate = (values: number[]): number[] => values.map((value) => -value)
// Transpose LP columns into one equality row per element
const element_rows = (columns: number[][], n_el: number): number[][] =>
  Array.from({ length: n_el }, (_, el_idx) => columns.map((col) => col[el_idx]))

// === Reaction balancing ===

export interface BalancedReaction {
  // Formula units of each precursor per formula unit of product
  coefficients: number[]
  // Formula units of each open gas per formula unit of product; positive = released
  gas_exchange: number[]
  // Energy change per formula unit of product (eV)
  energy_per_fu: number
  // Atoms of precursors and consumed gas per formula unit of product
  reactant_atoms: number
}

// Driving force per atom of the reacting mixture (pymatgen InterfacialReactivity convention),
// which keeps decomposition and formation products comparable
const driving_force_of = (balanced: BalancedReaction): number =>
  balanced.energy_per_fu / balanced.reactant_atoms

export type BalanceFailure = `unbalanced` | `redundant_precursor`

// Energy change per formula unit of product of a balanced reaction at the phases' current energies
export const reaction_energy_per_fu = (
  precursors: PlannerPhase[],
  product: PlannerPhase,
  gases: PlannerPhase[],
  { coefficients, gas_exchange }: Pick<BalancedReaction, `coefficients` | `gas_exchange`>,
): number =>
  fu_energy(product) +
  gases.reduce((sum, gas, idx) => sum + gas_exchange[idx] * fu_energy(gas), 0) -
  precursors.reduce((sum, phase, idx) => sum + coefficients[idx] * fu_energy(phase), 0)

// Balance `precursors → product + gases` with non-negative precursor coefficients and free-signed
// gas exchange, choosing the solution with the least total gas exchange when several exist.
// `require_all` rejects solutions where a precursor has zero coefficient. The LP's constraint
// matrix and objective depend only on the reactants, so they are built once per reactant set:
// competitor searches balance hundreds of products against the same precursors.
function reaction_balancer(
  precursors: PlannerPhase[],
  gases: PlannerPhase[],
): (product: PlannerPhase, require_all: boolean) => BalancedReaction | BalanceFailure {
  // Columns: precursors | gas released (moved to the reactant side, hence negative) | gas consumed
  const columns = [
    ...precursors.map(fu_counts),
    ...gases.map((gas) => negate(fu_counts(gas))),
    ...gases.map(fu_counts),
  ]
  const objective = [...precursors.map(() => 0), ...gases.map(() => 1), ...gases.map(() => 1)]
  // One equality row per element of the phase set, shared by every product of that set
  let constraints: number[][] = []
  let n_el = -1
  return (product, require_all) => {
    const product_counts = fu_counts(product)
    if (product_counts.length !== n_el) {
      n_el = product_counts.length
      constraints = element_rows(columns, n_el)
    }
    const result = solve_linear_program(objective, constraints, product_counts)
    if (result.status !== `optimal`) return `unbalanced`

    const coefficients = result.solution.slice(0, precursors.length)
    if (require_all && coefficients.some((coeff) => coeff <= COEFF_TOL))
      return `redundant_precursor`
    const released = result.solution.slice(precursors.length, precursors.length + gases.length)
    const consumed = result.solution.slice(precursors.length + gases.length)
    const gas_exchange = released.map((amount, idx) => amount - consumed[idx])
    const energy_per_fu = reaction_energy_per_fu(precursors, product, gases, {
      coefficients,
      gas_exchange,
    })
    const reactant_atoms = precursors.reduce(
      (sum, phase, idx) => sum + coefficients[idx] * phase.n_atoms_per_fu,
      gases.reduce((sum, gas, idx) => sum + consumed[idx] * gas.n_atoms_per_fu, 0),
    )
    return { coefficients, gas_exchange, energy_per_fu, reactant_atoms }
  }
}

export const balance_reaction = (
  precursors: PlannerPhase[],
  product: PlannerPhase,
  gases: PlannerPhase[],
  require_all: boolean,
): BalancedReaction | BalanceFailure =>
  reaction_balancer(precursors, gases)(product, require_all)

// Smallest multiplier (≤ 200) that makes every coefficient integral, else 1
function integer_multiplier(values: number[]): number {
  for (let factor = 1; factor <= 200; factor++) {
    if (
      values.every((value) => Math.abs(value * factor - Math.round(value * factor)) < 1e-6)
    ) {
      return factor
    }
  }
  return 1
}

const format_coefficient = (value: number): string => {
  if (Math.abs(value - Math.round(value)) < 1e-6)
    return Math.round(value) === 1 ? `` : `${Math.round(value)} `
  return `${Number(value.toPrecision(4))} `
}

const format_side = (species: ReactionSpecies[]): string =>
  species
    .map(({ phase, coefficient }) => `${format_coefficient(coefficient)}${phase.formula}`)
    .join(` + `)

// Reaction object with coefficients scaled to small integers where possible
export function make_reaction(
  precursors: PlannerPhase[],
  product: PlannerPhase,
  gases: PlannerPhase[],
  balanced: BalancedReaction,
): SynthesisReaction {
  const all_coeffs = [1, ...balanced.coefficients, ...balanced.gas_exchange.map(Math.abs)]
  const factor = integer_multiplier(all_coeffs.filter((coeff) => coeff > COEFF_TOL))
  // Solid reactants alphabetically by formula so equations read the same regardless of pool order
  const reactants: ReactionSpecies[] = precursors
    .map((phase, idx) => ({
      phase: to_phase_ref(phase),
      coefficient: balanced.coefficients[idx] * factor,
    }))
    .filter(({ coefficient }) => coefficient > COEFF_TOL)
    .toSorted((species_a, species_b) =>
      species_a.phase.formula.localeCompare(species_b.phase.formula),
    )
  const products: ReactionSpecies[] = [{ phase: to_phase_ref(product), coefficient: factor }]
  gases.forEach((gas, idx) => {
    const amount = balanced.gas_exchange[idx] * factor
    if (amount > COEFF_TOL) products.push({ phase: to_phase_ref(gas), coefficient: amount })
    else if (amount < -COEFF_TOL)
      reactants.push({ phase: to_phase_ref(gas), coefficient: -amount })
  })
  return {
    reactants,
    products,
    equation: `${format_side(reactants)} → ${format_side(products)}`,
    energy_per_atom: balanced.energy_per_fu / product.n_atoms_per_fu,
    energy_per_fu: balanced.energy_per_fu,
    driving_force: driving_force_of(balanced),
  }
}

// === Selectivity ===

// Atom fraction of each solid precursor in the reacting mixture of a balanced reaction, and the
// consumed gas in atoms per precursor atom
const reacting_mixture = (
  precursors: PlannerPhase[],
  gases: PlannerPhase[],
  { coefficients, gas_exchange }: BalancedReaction,
): Pick<CompetingPhase, `mixture` | `consumed_gas`> => {
  const solid_atoms = precursors.reduce(
    (sum, phase, idx) => sum + coefficients[idx] * phase.n_atoms_per_fu,
    0,
  )
  const per_solid_atom = (fu: number, phase: PlannerPhase) =>
    (fu * phase.n_atoms_per_fu) / solid_atoms
  return {
    mixture: Object.fromEntries(
      precursors.flatMap((phase, idx) =>
        coefficients[idx] > COEFF_TOL
          ? [[phase.formula, per_solid_atom(coefficients[idx], phase)]]
          : [],
      ),
    ),
    consumed_gas: gases.flatMap((gas, idx) =>
      gas_exchange[idx] < -COEFF_TOL
        ? [{ phase: to_phase_ref(gas), atoms: per_solid_atom(-gas_exchange[idx], gas) }]
        : [],
    ),
  }
}

interface Competitor {
  phase: PlannerPhase
  balanced: BalancedReaction
  driving_force: number
}

// One prepared phase set/request only. Preserve pair order: LP coefficients depend on it.
export const create_thermo_cache = () => ({
  // μ(T) per `${species}:${pressure}` on the integer scan grid 0..MAX_SCAN_TEMPERATURE (NaN =
  // not computed yet), so the window scans of hundreds of routes share one provider sweep
  gas_mu: new Map<string, Float64Array>(),
  pairs: new Map<PlannerPhase, Map<PlannerPhase, Map<PlannerPhase, Competitor[]>>>(),
})
type ThermoCache = ReturnType<typeof create_thermo_cache>

// Phases (other than the precursors, the target and gases) that can form from the precursor
// mixture with a negative driving force, strongest first. Phases may form from a subset of the
// precursors, so single-precursor decomposition products are included.
function find_competitors(
  precursors: PlannerPhase[],
  target: PlannerPhase,
  gases: PlannerPhase[],
  phases: PlannerPhase[],
): Competitor[] {
  const excluded = new Set([target.id, ...precursors.map((phase) => phase.id)])
  // Reachable phases can only contain elements present in the precursors or open gases
  const available = precursors.concat(gases).reduce(
    (mask, phase) => mask.map((has, el_idx) => has || phase.fractions[el_idx] > 0),
    target.fractions.map(() => false),
  )
  const balance = reaction_balancer(precursors, gases)
  const competitors: Competitor[] = []
  for (const phase of phases) {
    if (excluded.has(phase.id) || phase.is_gas) continue
    if (phase.fractions.some((fraction, el_idx) => fraction > 0 && !available[el_idx]))
      continue
    const balanced = balance(phase, false)
    if (typeof balanced === `string`) continue
    const driving_force = driving_force_of(balanced)
    if (driving_force < -ENERGY_TOL) competitors.push({ phase, balanced, driving_force })
  }
  return competitors.toSorted((comp_a, comp_b) => comp_a.driving_force - comp_b.driving_force)
}

const to_competing_phase = (
  precursors: PlannerPhase[],
  gases: PlannerPhase[],
  { phase, balanced, driving_force }: Competitor,
  target_driving_force: number,
): CompetingPhase => ({
  phase: to_phase_ref(phase),
  driving_force,
  more_favorable_than_target: driving_force < target_driving_force - ENERGY_TOL,
  ...reacting_mixture(precursors, gases, balanced),
})

// What forms first where two precursor grains meet: the target if it is reachable and at least as
// favorable as every competitor on that tie-line, else the strongest competitor
function pairwise_interface(
  pair: PlannerPhase[],
  target: PlannerPhase,
  gases: PlannerPhase[],
  competitors: Competitor[],
): PairwiseInterface {
  const target_balance = balance_reaction(pair, target, gases, false)
  const target_force =
    typeof target_balance === `string` ? Infinity : driving_force_of(target_balance)
  const strongest = competitors[0]
  const forms_target =
    target_force < 0 && (!strongest || target_force <= strongest.driving_force + ENERGY_TOL)
  const first_product =
    typeof target_balance !== `string` && forms_target
      ? to_competing_phase(
          pair,
          gases,
          { phase: target, balanced: target_balance, driving_force: target_force },
          target_force,
        )
      : strongest
        ? to_competing_phase(pair, gases, strongest, target_force)
        : null
  return {
    precursors: [to_phase_ref(pair[0]), to_phase_ref(pair[1])],
    first_product,
    forms_target,
  }
}

// Depth of the target below the open-system hull of every other solid in its chemical space
// (plus the precursors), at the target's composition (eV/atom). Gas exchange with the reservoir
// is free. Chen et al. (doi:10.1038/s44160-024-00502-y) measure it against the neighboring
// stable phases in composition space: restricting the hull to phases the precursors can form
// on their own overstates the depth when an unreachable mixture lies lower.
function inverse_hull_energy(
  precursors: PlannerPhase[],
  target: PlannerPhase,
  gases: PlannerPhase[],
  phases: PlannerPhase[],
): number {
  // Only solids within the target's elements plus the open ones can enter its balance
  const allowed = target.fractions.map(
    (fraction, el_idx) => fraction > 0 || gases.some((gas) => gas.fractions[el_idx] > 0),
  )
  const solids = [
    ...new Set([...precursors, ...phases].filter((phase) => !phase.is_gas)),
  ].filter(
    (phase) =>
      phase.id !== target.id &&
      phase.fractions.every((fraction, el_idx) => fraction === 0 || allowed[el_idx]),
  )
  // target + consumed gas → solids + released gas. Solids and released gas are products and enter
  // the element balance with the same sign; consumed gas sits on the reactant side.
  const columns = [
    ...solids.map(fu_counts),
    ...gases.map(fu_counts),
    ...gases.map((gas) => negate(fu_counts(gas))),
  ]
  const objective = [
    ...solids.map(fu_energy),
    ...gases.map(fu_energy),
    ...gases.map((gas) => -fu_energy(gas)),
  ]
  const target_counts = fu_counts(target)
  const result = solve_linear_program(
    objective,
    element_rows(columns, target_counts.length),
    target_counts,
  )
  if (result.status === `unbounded`) {
    throw new Error(
      `Open gases are not in equilibrium at these conditions: ${reservoir_reaction(solids, gases)}, so ${target.formula} has no open-system hull. Close one of these gases or set partial pressures at which they coexist.`,
    )
  }
  if (result.status !== `optimal`)
    throw new Error(`Inverse hull LP ${result.status} for ${target.formula}`)
  return (result.objective - fu_energy(target)) / target.n_atoms_per_fu
}

// The most downhill reaction (per atom reacted) the open gases can run on their own, among
// themselves or into `solids` made of their elements, e.g. `2 H2 + O2 → 2 H2O releases 825
// meV/atom`. Only called when one exists: a reservoir that is a free-energy source of its own
// is what leaves the inverse hull LP unbounded.
function reservoir_reaction(solids: PlannerPhase[], gases: PlannerPhase[]): string {
  const products = [...solids, ...gases]
  const columns = [...products.map(fu_counts), ...gases.map((gas) => negate(fu_counts(gas)))]
  const objective = [...products.map(fu_energy), ...gases.map((gas) => -fu_energy(gas))]
  const n_el = columns[0].length
  // Element balance of gases consumed → products, normalized to one atom on each side
  const atoms = [...products, ...gases].map((phase) => phase.n_atoms_per_fu)
  const result = solve_linear_program(
    objective,
    [...element_rows(columns, n_el), atoms],
    [...Array.from({ length: n_el }, () => 0), 2],
  )
  if (result.status !== `optimal`) throw new Error(`Reservoir reaction LP ${result.status}`)
  const consumed = result.solution.slice(products.length)
  // Net amount of each species: gases appear on both sides of the LP
  const net = products.map((phase, idx) => {
    const gas_idx = idx - solids.length
    return { phase, amount: result.solution[idx] - (gas_idx >= 0 ? consumed[gas_idx] : 0) }
  })
  const factor = integer_multiplier(
    net.flatMap(({ amount }) => (Math.abs(amount) > COEFF_TOL ? [Math.abs(amount)] : [])),
  )
  const side = (sign: 1 | -1): string =>
    format_side(
      net.flatMap(({ phase, amount }) =>
        sign * amount > COEFF_TOL
          ? [{ phase: to_phase_ref(phase), coefficient: sign * amount * factor }]
          : [],
      ),
    )
  return `${side(-1)} → ${side(1)} releases ${format_mev(-result.objective)}`
}

export function analyze_selectivity(
  precursors: PlannerPhase[],
  target: PlannerPhase,
  gases: PlannerPhase[],
  phases: PlannerPhase[],
  target_driving_force: number,
  cache?: ThermoCache,
  // every phase for the inverse hull when `phases` is a competitor shortlist: a phase cut as
  // too far above the hull with the target present can be on the hull without it
  hull_phases: PlannerPhase[] = phases,
): SelectivityMetrics {
  const competitors_for = (mixture: PlannerPhase[]): Competitor[] => {
    if (!cache || mixture.length !== 2) return find_competitors(mixture, target, gases, phases)
    const [first, second] = mixture
    type BySecond = Map<PlannerPhase, Competitor[]>
    const by_first: Map<PlannerPhase, BySecond> = cache.pairs.get(target) ?? new Map()
    cache.pairs.set(target, by_first)
    const by_second: BySecond = by_first.get(first) ?? new Map()
    by_first.set(first, by_second)
    let found = by_second.get(second)
    if (!found)
      by_second.set(second, (found = find_competitors(mixture, target, gases, phases)))
    return found
  }
  const competitors = competitors_for(precursors)
  const interfaces: PairwiseInterface[] = []
  for (let idx_a = 0; idx_a < precursors.length; idx_a++) {
    for (let idx_b = idx_a + 1; idx_b < precursors.length; idx_b++) {
      const pair = [precursors[idx_a], precursors[idx_b]]
      // For a two-precursor route the pair is the whole mixture: reuse its competitors
      const pair_competitors = precursors.length === 2 ? competitors : competitors_for(pair)
      interfaces.push(pairwise_interface(pair, target, gases, pair_competitors))
    }
  }
  const more_favorable = competitors.filter(
    (comp) => comp.driving_force < target_driving_force - ENERGY_TOL,
  )
  return {
    target_driving_force,
    inverse_hull_energy: inverse_hull_energy(precursors, target, gases, hull_phases),
    competitors: competitors.map((comp) =>
      to_competing_phase(precursors, gases, comp, target_driving_force),
    ),
    selectivity_margin: target_driving_force - (competitors[0]?.driving_force ?? 0),
    n_more_favorable: more_favorable.length,
    target_is_most_favorable: target_driving_force < 0 && more_favorable.length === 0,
    interfaces,
  }
}

// === Temperature dependence ===

// Reaction energy per formula unit as a function of temperature: only the gas chemical potentials
// vary, so evaluate the solid part once and add Σ g_s · n_s · μ_s(T).
export function reaction_energy_at_temperature(
  balanced: BalancedReaction,
  gases: PlannerPhase[],
  gas_species: GasSpecies[],
  conditions: SynthesisConditions,
  cache?: ThermoCache,
): (temperature: number) => number {
  const provider = conditions.gas_provider ?? get_default_gas_provider()
  // Custom providers may be stateful; preserve their call order and count.
  const samples = conditions.gas_provider ? undefined : cache?.gas_mu
  const solid_part =
    balanced.energy_per_fu -
    gases.reduce(
      (sum, gas, idx) =>
        sum + balanced.gas_exchange[idx] * gas.energy_per_atom * gas.n_atoms_per_fu,
      0,
    )
  const terms = gases.map((gas, idx) => {
    const species = gas_species[idx]
    const pressure = conditions.partial_pressures?.[species] ?? DEFAULT_GAS_PRESSURES[species]
    const key = `${species}:${pressure}`
    if (samples && !samples.has(key))
      samples.set(key, new Float64Array(MAX_SCAN_TEMPERATURE + 1).fill(NaN))
    const exchange = balanced.gas_exchange[idx]
    return {
      species,
      pressure,
      grid: samples?.get(key),
      exchange,
      n_atoms_per_fu: gas.n_atoms_per_fu,
    }
  })
  // Bare loop: the 1 K window scan calls this 2001 times per gas-exchanging route
  return (temperature) => {
    let gas_part = 0
    for (const { species, pressure, grid, exchange, n_atoms_per_fu } of terms) {
      // typed arrays read undefined at, and ignore writes to, off-grid (fractional or out of
      // range) indices, so only integer temperatures in the scan range are cached
      let mean = grid?.[temperature] ?? NaN
      if (Number.isNaN(mean)) {
        mean = compute_gas_chemical_potential(provider, species, temperature, pressure)
        if (grid) grid[temperature] = mean
      }
      gas_part += exchange * mean * n_atoms_per_fu
    }
    return solid_part + gas_part
  }
}

// Inclusive temperature intervals (1 K grid, 0..MAX_SCAN_TEMPERATURE) where the reaction energy
// is negative. Gas release gives [T_min, max], gas uptake [0, T_max]; releasing one gas while
// consuming another can bound both ends. Empty when the reaction is never downhill.
export function downhill_windows(
  energy_at: (temperature: number) => number,
): [number, number][] {
  const windows: [number, number][] = []
  let start: number | null = null
  for (let temperature = 0; temperature <= MAX_SCAN_TEMPERATURE; temperature++) {
    const downhill = energy_at(temperature) < 0
    if (downhill && start === null) start = temperature
    else if (!downhill && start !== null) {
      windows.push([start, temperature - 1])
      start = null
    }
  }
  if (start !== null) windows.push([start, MAX_SCAN_TEMPERATURE])
  return windows
}

// Plain-text reading of downhill_windows for UIs, recipes and agents, e.g. `downhill from
// 1105 K`, `downhill up to 1480 K`, `downhill from 800 to 1300 K`
export function describe_downhill_windows(windows: [number, number][]): string {
  if (windows.length === 0) return `never downhill between 0 and ${MAX_SCAN_TEMPERATURE} K`
  return windows
    .map(([lower, upper]) => {
      if (lower === 0 && upper === MAX_SCAN_TEMPERATURE)
        return `downhill at every temperature from 0 to ${MAX_SCAN_TEMPERATURE} K`
      if (lower === 0) return `downhill up to ${upper} K`
      if (upper === MAX_SCAN_TEMPERATURE) return `downhill from ${lower} K`
      return `downhill from ${lower} to ${upper} K`
    })
    .join(` and `)
}

// === Reaction slice on the full hull ===

// The solid (non-gas) reactants of a reaction: its precursors
export const solid_reactants = ({ reactants }: SynthesisReaction): ReactionSpecies[] =>
  reactants.filter(({ phase }) => !phase.is_gas)

const as_mark = (phase: PhaseRef): HullMark => ({
  composition: phase.composition,
  e_form: phase.energy_per_atom,
  label: phase.formula,
})

// Where a route's reaction slice cuts the full hull: tie-lines between each solid precursor pair
export const reaction_slice_lines = (route: SynthesisRoute) =>
  solid_reactants(route.reaction).flatMap(({ phase: from }, idx, solids) =>
    solids.slice(idx + 1).map(({ phase: to }) => ({ from: as_mark(from), to: as_mark(to) })),
  )

// A phase on a route's reaction slice at its precursor mixture, with the gas that mixture consumes
type SlicePoint = Pick<CompetingPhase, `phase` | `mixture` | `driving_force` | `consumed_gas`>

// The slice's points: solid precursors (corners at 0), the target and its competitors
export function reaction_slice_points({
  reaction,
  selectivity,
}: Pick<SynthesisRoute, `reaction` | `selectivity`>): SlicePoint[] {
  const { reactants, products, driving_force } = reaction
  const solids = solid_reactants(reaction)
  const solid_atoms = solids.reduce(
    (sum, { phase, coefficient }) => sum + coefficient * phase.n_atoms_per_fu,
    0,
  )
  const per_solid_atom = ({ phase, coefficient }: ReactionSpecies) =>
    (coefficient * phase.n_atoms_per_fu) / solid_atoms
  const target = {
    phase: products[0].phase,
    mixture: Object.fromEntries(
      solids.map((solid) => [solid.phase.formula, per_solid_atom(solid)]),
    ),
    driving_force,
    consumed_gas: reactants.flatMap((gas) =>
      gas.phase.is_gas ? [{ phase: gas.phase, atoms: per_solid_atom(gas) }] : [],
    ),
  }
  return [
    ...solids.map(({ phase }) => ({
      phase,
      mixture: { [phase.formula]: 1 },
      driving_force: 0,
      consumed_gas: [],
    })),
    target,
    ...selectivity.competitors,
  ]
}

// A slice point on the full hull: its reacting mixture (precursors plus consumed gas, the basis of
// driving_force) at the reactants' mean E_form plus the driving force, i.e. where it reacts to
export function slice_point_on_hull(
  route: SynthesisRoute,
  { phase, mixture, driving_force, consumed_gas }: SlicePoint,
): HullMark {
  // precursors absent from the mixture (e.g. at a corner) contribute no elements
  const parts = [
    ...solid_reactants(route.reaction).flatMap(({ phase: solid }) => {
      const atoms = mixture[solid.formula]
      return atoms ? [{ phase: solid, atoms }] : []
    }),
    ...consumed_gas,
  ]
  const total = parts.reduce((sum, { atoms }) => sum + atoms, 0)
  const composition: Record<string, number> = {}
  let e_form = driving_force
  for (const { phase: part, atoms } of parts) {
    const weight = atoms / total
    e_form += weight * part.energy_per_atom
    for (const [element, amount] of Object.entries(part.composition)) {
      composition[element] =
        (composition[element] ?? 0) + (weight * amount) / part.n_atoms_per_fu
    }
  }
  return { composition, e_form, label: phase.formula }
}
