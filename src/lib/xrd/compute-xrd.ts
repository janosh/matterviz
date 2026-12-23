import type { CompositionType } from '#lib/composition/index.ts'
import { ELEMENTARY_CHARGE_C, PLANCK_J_S, SPEED_OF_LIGHT_M_S } from '#lib/constants.ts'
import * as math from '#lib/math.ts'
import type { Vec2 } from '#lib/math.ts'
import type { RadiationType } from '#lib/scattering/index.ts'
import {
  ELECTRON_FORM_FACTOR_CONST,
  form_factor_z,
  gaussian_params,
  gaussian_turning_point,
  neutron_scattering_length,
  scattering_length,
  XRAY_GAUSSIAN_PREFACTOR,
} from '#lib/scattering/index.ts'
import type { Crystal } from '#lib/structure/index.ts'
import { clamp, to_error } from 'svelte-widgets/utils'
import type { Hkl, HklFormat, HklObj, RecipPoint, XrdOptions, XrdPattern } from './index.ts'

// Characteristic X-ray lines in Angstrom (Å). Cu Kα1/Kα2 are Hölzer et al., Phys. Rev. A 56,
// 4554 (1997), the values NIST SRM certificates calibrate against; the other anodes keep
// pymatgen's table (Bearden-era, within ~1e-5 Å of Hölzer where both exist).
export const WAVELENGTHS = {
  CuKa1: 1.5405929,
  CuKa2: 1.544414,
  CuKb1: 1.39222,
  MoKa1: 0.7093,
  MoKa2: 0.71359,
  MoKb1: 0.63229,
  CrKa1: 2.2897,
  CrKa2: 2.29361,
  CrKb1: 2.08487,
  FeKa1: 1.93604,
  FeKa2: 1.93998,
  FeKb1: 1.75661,
  CoKa1: 1.78896,
  CoKa2: 1.79285,
  CoKb1: 1.63079,
  AgKa1: 0.559421,
  AgKa2: 0.563813,
  AgKb1: 0.497082,
} as const

export type XrayLineKey = keyof typeof WAVELENGTHS
// Lab anodes whose unfiltered Kα radiation reaches the sample as the Kα1/Kα2 doublet
export const XRAY_ANODES = [`Cu`, `Mo`, `Cr`, `Fe`, `Co`, `Ag`] as const
export type AnodeKey = `${(typeof XRAY_ANODES)[number]}Ka`
// `CuKa` names the doublet, `CuKa1` (`CuKa2`, `CuKb1`) one line of it
export type RadiationKey = XrayLineKey | AnodeKey

// One wavelength of a (possibly polychromatic) source and its share of the intensity
export type XrayLine = { wavelength: number; weight: number }
// What options.wavelength accepts: one wavelength in Å, a named line or anode, or explicit
// lines (relative weights, normalized to sum to 1)
export type XrdWavelength = number | RadiationKey | readonly XrayLine[]

// I(Kα2) / I(Kα1): the 2p3/2 : 2p1/2 occupancy ratio, which measured doublets match to a few %
export const KA2_KA1_INTENSITY_RATIO = 0.5

const is_line_key = (key: string): key is XrayLineKey => key in WAVELENGTHS
const is_anode_key = (key: string): key is AnodeKey =>
  XRAY_ANODES.some((anode) => key === `${anode}Ka`)

// Lines of a named source: the Kα1 + Kα2 doublet for an anode key (weights summing to 1), a
// single line for a line key
export function xray_source_lines(key: string): XrayLine[] {
  if (is_anode_key(key)) {
    const total = 1 + KA2_KA1_INTENSITY_RATIO
    return [
      { wavelength: WAVELENGTHS[`${key}1`], weight: 1 / total },
      { wavelength: WAVELENGTHS[`${key}2`], weight: KA2_KA1_INTENSITY_RATIO / total },
    ]
  }
  if (is_line_key(key)) return [{ wavelength: WAVELENGTHS[key], weight: 1 }]
  const anodes = XRAY_ANODES.map((anode) => `${anode}Ka`).join(`, `)
  throw new Error(
    `Unknown radiation key: ${key}. Expected an anode doublet (${anodes}) or one line (e.g. CuKa1, CuKb1).`,
  )
}

// CODATA 2018, the vintage the frozen Mott-Bethe prefactor in #lib/scattering was evaluated at
const ELECTRON_REST_MASS_KG = 9.1093837015e-31

// Echoes the offending value so NaN from a bad parse is distinguishable from a negative literal
export function require_positive(name: string, value: number, unit = ``): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid ${name}: ${value}. Must be a finite positive number${unit}.`)
  }
  return value
}

// Relativistic electron wavelength in Å at `voltage_kv`: λ = h / sqrt(2·m0·e·V·(1 + eV/2m0c²)).
// The relativistic term shortens λ by 9% at 200 kV (0.0274 → 0.0251 Å).
export function electron_wavelength(voltage_kv: number): number {
  require_positive(`accelerating voltage`, voltage_kv, ` of kV`)
  const rest_energy_joule = ELECTRON_REST_MASS_KG * SPEED_OF_LIGHT_M_S ** 2
  const kinetic_joule = ELEMENTARY_CHARGE_C * (voltage_kv * 1000)
  const momentum = Math.sqrt(
    2 * ELECTRON_REST_MASS_KG * kinetic_joule * (1 + kinetic_joule / (2 * rest_energy_joule)),
  )
  return (PLANCK_J_S / momentum) * 1e10 // m → Å
}

// Explicit lines validated, normalized to weights summing to 1 and ordered strongest first
// (stable), so line 0 is the main line as for an anode doublet
function normalize_lines(lines: readonly XrayLine[]): XrayLine[] {
  if (lines.length === 0) throw new Error(`options.wavelength lists no lines`)
  for (const { wavelength, weight } of lines) {
    require_positive(`wavelength`, wavelength)
    require_positive(`line weight`, weight, ` (relative intensity)`)
  }
  const total = lines.reduce((sum, { weight }) => sum + weight, 0)
  return lines
    .map(({ wavelength, weight }) => ({ wavelength, weight: weight / total }))
    .toSorted((line_1, line_2) => line_2.weight - line_1.weight)
}

// Source lines for a radiation type (one unless an anode doublet or explicit lines were asked
// for), rejecting nonsensical combinations (e.g. neutrons with a Cu anode wavelength)
export function resolve_lines(
  radiation: RadiationType,
  wavelength: XrdWavelength | undefined,
  accelerating_voltage: number | undefined,
): XrayLine[] {
  const explicit = (input: number | readonly XrayLine[]): XrayLine[] =>
    typeof input === `number`
      ? [{ wavelength: require_positive(`wavelength`, input), weight: 1 }]
      : normalize_lines(input)
  if (radiation !== `electron` && accelerating_voltage !== undefined) {
    throw new Error(
      `accelerating_voltage is only meaningful for radiation: 'electron', not '${radiation}'.${radiation === `xray` ? ` Pass a wavelength or an anode key instead.` : ``}`,
    )
  }
  if (radiation === `xray`) {
    const wl_input = wavelength ?? `CuKa`
    return typeof wl_input === `string` ? xray_source_lines(wl_input) : explicit(wl_input)
  }

  // WAVELENGTHS lists X-ray tube lines only, so a key is always a user mistake here
  if (typeof wavelength === `string`) {
    const voltage_hint =
      radiation === `electron` ? `, or options.accelerating_voltage in kV.` : `.`
    throw new Error(
      `${wavelength} is an X-ray anode wavelength and cannot be used for ${radiation} ` +
        `radiation. Pass options.wavelength as a number in Angstrom${voltage_hint}`,
    )
  }

  if (radiation === `neutron`) {
    if (wavelength === undefined) {
      throw new Error(
        `Neutron patterns require an explicit options.wavelength in Angstrom (e.g. 1.548 for ` +
          `a typical constant-wavelength reactor instrument). There is no default anode.`,
      )
    }
    return explicit(wavelength)
  }

  if (radiation === `electron`) {
    if (wavelength !== undefined && accelerating_voltage !== undefined) {
      throw new Error(
        `Pass either options.wavelength (${JSON.stringify(wavelength)} Å) or ` +
          `options.accelerating_voltage (${accelerating_voltage} kV) for electron radiation, not both.`,
      )
    }
    if (wavelength !== undefined) return explicit(wavelength)
    if (accelerating_voltage !== undefined) {
      return [{ wavelength: electron_wavelength(accelerating_voltage), weight: 1 }]
    }
    throw new Error(
      `Electron patterns require options.accelerating_voltage in kV (e.g. 200) or an ` +
        `explicit options.wavelength in Angstrom.`,
    )
  }

  throw new Error(`Unknown radiation type ${radiation}. Expected xray, neutron or electron.`)
}

// Tolerances from pymatgen.analysis.diffraction.core
const TWO_THETA_TOL = 1e-5
const SCALED_INTENSITY_TOL = 1e-3

// Miller indices transform under a direct-space rotation W (x' = W·x + w) as h' = W⁻ᵀ·h, an
// integer matrix since W is unimodular. Flat (9 row-major entries per distinct W⁻ᵀ) for the hot
// loop in get_unique_families; deduped as supercells repeat each W per lattice translation.
function reciprocal_rotations(rotations: readonly math.Matrix3x3[]): number[] {
  if (rotations.length === 0) {
    throw new Error(
      `symmetry_rotations is empty. Every point group contains the identity; omit the ` +
        `option to group Friedel pairs only.`,
    )
  }
  const flat: number[] = []
  const seen = new Set<string>()
  for (const rotation of rotations) {
    const det = math.det_3x3(rotation)
    if (!rotation.flat().every(Number.isInteger) || Math.abs(det) !== 1) {
      throw new Error(
        `symmetry_rotations must hold the integer rotation parts W (det ±1) of the ` +
          `space-group operations in the structure's fractional basis, got ` +
          `${JSON.stringify(rotation)} with det ${det}`,
      )
    }
    const inv_transposed = math
      .transpose_3x3(math.inverse_3x3(rotation))
      .flat()
      .map(Math.round)
    const key = inv_transposed.join(`,`)
    if (seen.has(key)) continue
    seen.add(key)
    flat.push(...inv_transposed)
  }
  return flat
}

const compare_hkl = (hkl_1: Hkl, hkl_2: Hkl): number =>
  hkl_1[0] - hkl_2[0] || hkl_1[1] - hkl_2[1] || hkl_1[2] - hkl_2[2]

// Point group 1: families reduce to Friedel pairs
const IDENTITY_ROTATION = [1, 0, 0, 0, 1, 0, 0, 0, 1]

// Group one peak's hkls into families: hkl ~ hkl' when hkl' = ±W⁻ᵀ·hkl for a point-group
// rotation W (± folds in Friedel pairs). Never touches intensities. Family key = smallest image,
// representative = largest member (lexicographic), families sorted by representative.
function get_unique_families(hkls: Hkl[], recip_rotations: readonly number[]): HklObj[] {
  type Family = { hkl: Hkl; multiplicity: number }
  if (hkls.length === 1) return [{ hkl: hkls[0], multiplicity: 1 }]
  if (recip_rotations === IDENTITY_ROTATION) {
    // Both Friedel mates occur at exactly the same angle. Coincident source lines can
    // contribute the same pair more than once.
    const positive = hkls.filter(([h_idx, k_idx, l_idx]) => (h_idx || k_idx || l_idx) > 0)
    const families: Family[] = []
    for (const hkl of positive.toSorted(compare_hkl)) {
      const last = families.at(-1)
      if (last && compare_hkl(last.hkl, hkl) === 0) last.multiplicity += 2
      else families.push({ hkl, multiplicity: 2 })
    }
    return families
  }
  const families = new Map<string, Family>()
  for (const hkl of hkls) {
    const [h_idx, k_idx, l_idx] = hkl
    let [min_h, min_k, min_l] = [Infinity, Infinity, Infinity]
    for (let offset = 0; offset < recip_rotations.length; offset += 9) {
      const img_h =
        recip_rotations[offset] * h_idx +
        recip_rotations[offset + 1] * k_idx +
        recip_rotations[offset + 2] * l_idx
      const img_k =
        recip_rotations[offset + 3] * h_idx +
        recip_rotations[offset + 4] * k_idx +
        recip_rotations[offset + 5] * l_idx
      const img_l =
        recip_rotations[offset + 6] * h_idx +
        recip_rotations[offset + 7] * k_idx +
        recip_rotations[offset + 8] * l_idx
      // the smaller of the image and its Friedel mate has a negative leading nonzero index
      const sign = (img_h || img_k || img_l) > 0 ? -1 : 1
      const [cand_h, cand_k, cand_l] = [sign * img_h, sign * img_k, sign * img_l]
      if ((cand_h - min_h || cand_k - min_k || cand_l - min_l) < 0) {
        ;[min_h, min_k, min_l] = [cand_h, cand_k, cand_l]
      }
    }
    const key = `${min_h},${min_k},${min_l}`
    const family = families.get(key)
    if (!family) families.set(key, { hkl, multiplicity: 1 })
    else {
      family.multiplicity++
      if (compare_hkl(hkl, family.hkl) > 0) family.hkl = hkl
    }
  }
  return [...families.values()].toSorted((fam_1, fam_2) => compare_hkl(fam_1.hkl, fam_2.hkl))
}

// Miller indices in crystallographic notation. `compact` overbars negative indices with the
// combining overline U+0305 on each digit, so multi-digit indices like 1̄2̄ read correctly.
export function format_hkl(hkl: Hkl, format: HklFormat): string {
  if (format === `full`) return `(${hkl.join(`, `)})`
  if (format !== `compact`) return ``
  const overbar = (val: number) =>
    String(-val)
      .split(``)
      .map((digit) => `${digit}\u0305`)
      .join(``)
  return hkl.map((val) => (val < 0 ? overbar(val) : `${val}`)).join(``)
}

// SAED: only |h·u + k·v + l·w| <= max_laue can be excited; tested in the triple loop, it
// rejects the bulk of the sphere before any reciprocal vector is formed
type LaueBound = { zone_axis: math.Vec3; max_laue: number }

export function enumerate_reciprocal_points(
  recip_rows: math.Matrix3x3,
  direct_rows: math.Matrix3x3,
  max_radius: number,
  min_radius: number,
  laue_bound?: LaueBound,
): RecipPoint[] {
  const [[b1_x, b1_y, b1_z], [b2_x, b2_y, b2_z], [b3_x, b3_y, b3_z]] = recip_rows
  // Exact bound |h_i| = |g·a_i| ≤ R·|a_i|; R/|b_i| + 2 undercounts for skewed cells
  const [h_max, k_max, l_max] = direct_rows.map(
    (row) => Math.ceil(max_radius * Math.hypot(...row)) + 1,
  )
  // Cap the point count, not max(h,k,l) (TiC at 200 kV over [0, 90]°: h_max 246, 6.1e7 points).
  // A Laue bound keeps only the 2·⌊max_laue⌋ + 1 planes h·u + k·v + l·w = n, each holding
  // V/|uvw| points per unit area (~1% of a 40 Å cell's 2e6-point sphere)
  const cell_volume = Math.abs(math.det_3x3(direct_rows))
  const sphere_points = (4 / 3) * Math.PI * max_radius ** 3 * cell_volume
  // |u·a + v·b + w·c|
  const zone_length = laue_bound
    ? Math.hypot(
        ...[0, 1, 2].map((axis) =>
          direct_rows.reduce(
            (sum, row, idx) => sum + laue_bound.zone_axis[idx] * row[axis],
            0,
          ),
        ),
      )
    : 0
  const estimated_points =
    laue_bound && zone_length > 0
      ? Math.min(
          sphere_points,
          (2 * Math.floor(laue_bound.max_laue) + 1) *
            Math.PI *
            max_radius ** 2 *
            (cell_volume / zone_length),
        )
      : sphere_points
  const MAX_POINTS = 2e6
  // the loops sweep the enclosing box (|a||b||c| / V times the sphere): oblique cells need a cap
  const box_points = (2 * h_max + 1) * (2 * k_max + 1) * (2 * l_max + 1)
  const MAX_BOX_POINTS = 10 * MAX_POINTS
  if (estimated_points > MAX_POINTS || box_points > MAX_BOX_POINTS) {
    const over =
      estimated_points > MAX_POINTS
        ? `~${estimated_points.toPrecision(3)} reciprocal lattice points, past the ${MAX_POINTS} cap`
        : `an h/k/l box of ${box_points.toPrecision(3)} candidates, past the ${MAX_BOX_POINTS} cap`
    throw new Error(
      `enumerate_reciprocal_points: a sphere of radius ${max_radius.toPrecision(4)} 1/Å holds ` +
        `${over}. Narrow options.two_theta_range (or max_g) or use a longer options.wavelength.`,
    )
  }
  const [zone_u, zone_v, zone_w] = laue_bound?.zone_axis ?? [0, 0, 0]
  const max_laue = laue_bound?.max_laue ?? 0

  const points: RecipPoint[] = []
  for (let h_idx = -h_max; h_idx <= h_max; h_idx++) {
    for (let k_idx = -k_max; k_idx <= k_max; k_idx++) {
      for (let l_idx = -l_max; l_idx <= l_max; l_idx++) {
        if (h_idx === 0 && k_idx === 0 && l_idx === 0) continue
        const laue = h_idx * zone_u + k_idx * zone_v + l_idx * zone_w
        if (laue_bound && Math.abs(laue) > max_laue) continue
        // Scalars, not a Vec3: allocating g per candidate cost 11.6 MB for a 55k-point sphere
        const g_x = h_idx * b1_x + k_idx * b2_x + l_idx * b3_x
        const g_y = h_idx * b1_y + k_idx * b2_y + l_idx * b3_y
        const g_z = h_idx * b1_z + k_idx * b2_z + l_idx * b3_z
        const g_norm = Math.hypot(g_x, g_y, g_z)
        if (g_norm < min_radius || g_norm > max_radius) continue
        points.push({ hkl: [h_idx, k_idx, l_idx], g_norm })
      }
    }
  }
  // (g_norm asc, -h, -k, -l) to mimic pymatgen ordering
  points.sort(
    (point_1, point) =>
      point_1.g_norm - point.g_norm ||
      point.hkl[0] - point_1.hkl[0] ||
      point.hkl[1] - point_1.hkl[1] ||
      point.hkl[2] - point_1.hkl[2],
  )
  return points
}

// Significance floor for |F|²: 1e-16 of its upper bound (Σ_j |f_j(0)|·occu_j)², far above the
// sum's ~n·eps cancellation error, so anything below it (e.g. a systematic absence) is noise
export function structure_factor_noise_floor(
  structure: Crystal,
  radiation: RadiationType,
): number {
  let forward_sum = 0
  for (const { species } of structure.sites) {
    for (const { element, occu } of species) {
      forward_sum += Math.abs(scattering_length(element, radiation, 0)) * occu
    }
  }
  return 1e-16 * forward_sum ** 2
}

// |F(hkl)|² per reflection, F = Σⱼ fⱼ(s)·occuⱼ·exp(2πi·hkl·rⱼ)·exp(−Bⱼ·s²), s = |g|/2.
// Shared by powder and SAED. Units differ per radiation (electrons², fm², Å²), which every
// consumer cancels by rescaling to a maximum of 100.
export function structure_factors_squared(
  structure: Crystal,
  radiation: RadiationType,
  debye_waller_factors: CompositionType,
  reflections: readonly RecipPoint[],
): Float64Array {
  const is_neutron = radiation === `neutron`
  const is_electron = radiation === `electron`

  // f and Debye-Waller depend only on the element, so F = Σ_e f_e·dw_e·S_e with S_e the
  // per-element geometric sum: one (f, dw) evaluation per element per reflection
  type ElementCoeffs = {
    a_coeffs: Float64Array
    b_coeffs: Float64Array
    atomic_number: number
    debye_waller: number
    // s² past which the X-ray Gaussian fit turns back up toward Z (gaussian_turning_point)
    s_sq_max: number
    b_coh: number // bound coherent neutron scattering length in fm
    coords: math.Vec3[] // fractional coords and occupancies of this element's site-species
    occus: number[]
  }
  const by_element = new Map<string, ElementCoeffs>()
  for (const site of structure.sites) {
    for (const { element, isotope, occu } of site.species) {
      // isotopes differ for neutrons only: X-rays and electrons see the same electron cloud
      const element_symbol = is_neutron ? (isotope ?? element) : element
      let coeffs = by_element.get(element_symbol)
      if (coeffs === undefined) {
        // only X-rays read Z: the Mott-Bethe electron form cancels it analytically
        const atomic_number = is_neutron || is_electron ? 0 : form_factor_z(element_symbol)
        const fit = is_neutron ? [] : gaussian_params(element_symbol)
        let b_coh = 0
        if (is_neutron) {
          try {
            b_coh = neutron_scattering_length(element_symbol)
          } catch (exc) {
            throw new Error(
              `Cannot compute a neutron pattern for ${element_symbol}: ${
                to_error(exc).message
              } No natural-abundance bound coherent scattering length exists for it.`,
              { cause: exc },
            )
          }
        }
        coeffs = {
          a_coeffs: Float64Array.from(fit, (row) => row[0]),
          b_coeffs: Float64Array.from(fit, (row) => row[1]),
          atomic_number,
          debye_waller: debye_waller_factors[element] ?? 0,
          s_sq_max: is_neutron ? Infinity : gaussian_turning_point(element_symbol),
          b_coh,
          coords: [],
          occus: [],
        }
        by_element.set(element_symbol, coeffs)
      }
      coeffs.coords.push(site.abc)
      coeffs.occus.push(occu)
    }
  }
  const elements = [...by_element.values()]
  const n_elements = elements.length
  // element e owns species [elem_start[e], elem_start[e + 1])
  const elem_start = new Int32Array(n_elements + 1)
  for (let elem = 0; elem < n_elements; elem++) {
    elem_start[elem + 1] = elem_start[elem] + elements[elem].coords.length
  }
  const n_species = elem_start[n_elements]
  const coords = elements.flatMap((coeffs) => coeffs.coords)
  const occus = elements.flatMap((coeffs) => coeffs.occus)

  // exp(−0·s²) is exactly 1, so skip the per-element Math.exp without Debye-Waller factors
  const has_debye_waller = elements.some((coeffs) => coeffs.debye_waller !== 0)

  // exp(2πi·hkl·r) factorizes per axis: per-species tables of the three factors turn cos + sin
  // into complex multiplies (2x faster for 444 sites). Occupancy rides on the h table.
  let [h_max, k_max, l_max] = [0, 0, 0]
  for (const { hkl } of reflections) {
    if (!hkl.every(Number.isInteger)) {
      throw new Error(
        `structure_factors_squared: Miller indices must be finite integers, got hkl=${hkl.join(`,`)}`,
      )
    }
    h_max = Math.max(h_max, Math.abs(hkl[0]))
    k_max = Math.max(k_max, Math.abs(hkl[1]))
    l_max = Math.max(l_max, Math.abs(hkl[2]))
  }
  const phase_table = (axis: number, max_idx: number, weights?: readonly number[]) => {
    const span = 2 * max_idx + 1
    const cos_table = new Float64Array(n_species * span)
    const sin_table = new Float64Array(n_species * span)
    for (let idx = 0; idx < n_species; idx++) {
      const weight = weights?.[idx] ?? 1
      for (let miller = -max_idx; miller <= max_idx; miller++) {
        const phase = 2 * Math.PI * miller * coords[idx][axis]
        cos_table[(miller + max_idx) * n_species + idx] = weight * Math.cos(phase)
        sin_table[(miller + max_idx) * n_species + idx] = weight * Math.sin(phase)
      }
    }
    return { cos_table, sin_table }
  }
  const { cos_table: cos_h, sin_table: sin_h } = phase_table(0, h_max, occus)
  const { cos_table: cos_k, sin_table: sin_k } = phase_table(1, k_max)
  const { cos_table: cos_l, sin_table: sin_l } = phase_table(2, l_max)
  const l_span = 2 * l_max + 1

  // Reflections by (h, k) row. A row's per-element sums S_e(l) = Σ occu·exp(2πi·hkl·r) take the
  // hk factor once per species and serve the Friedel row (−h, −k) too: its sums are the exact
  // conjugates at −l, and |F|² ignores the sign of Im F. Species still add in order, so every
  // |F|² matches summing that reflection on its own.
  const k_span = 2 * k_max + 1
  const row_key = (h_idx: number, k_idx: number): number =>
    (h_idx + h_max) * k_span + k_idx + k_max
  const rows = new Map<number, number[]>()
  for (const [point_idx, { hkl }] of reflections.entries()) {
    const key = row_key(hkl[0], hkl[1])
    const row = rows.get(key)
    if (row) row.push(point_idx)
    else rows.set(key, [point_idx])
  }
  const sums_real = new Float64Array(n_elements * l_span)
  const sums_imag = new Float64Array(n_elements * l_span)
  // the current row's hk factor per species
  const row_real = new Float64Array(n_species)
  const row_imag = new Float64Array(n_species)

  const intensities = new Float64Array(reflections.length)
  // |F|² of a reflection from the current row sums, `l_sign` −1 reading the partner row's
  const evaluate = (point_idx: number, l_sign: number): void => {
    const { hkl, g_norm } = reflections[point_idx]
    const l_at = l_sign * hkl[2] + l_max
    const s_sq_point = (g_norm / 2) ** 2
    let f_real = 0
    let f_imag = 0
    for (let elem = 0; elem < n_elements; elem++) {
      const { a_coeffs, b_coeffs, atomic_number, debye_waller, s_sq_max, b_coh } =
        elements[elem]
      // X-rays: f = Z − XRAY_GAUSSIAN_PREFACTOR·s²·Σ aᵢ·exp(−bᵢ·s²); Mott–Bethe electrons cancel
      // the s², sharing sum_terms; neutrons see the constant b_coh
      let factor = b_coh
      if (!is_neutron) {
        // Past its turning point the X-ray fit climbs back to +Z, so hold s² there and floor
        // f at 0. The electron form is a monotone Gaussian sum and needs neither.
        const s_sq = is_electron ? s_sq_point : Math.min(s_sq_point, s_sq_max)
        let sum_terms = 0
        for (let term = 0; term < a_coeffs.length; term++) {
          sum_terms += a_coeffs[term] * Math.exp(-b_coeffs[term] * s_sq)
        }
        factor = is_electron
          ? ELECTRON_FORM_FACTOR_CONST * sum_terms
          : Math.max(0, atomic_number - XRAY_GAUSSIAN_PREFACTOR * s_sq * sum_terms)
      }
      // Thermal damping is geometric, so it applies to every radiation
      if (has_debye_waller) factor *= Math.exp(-debye_waller * s_sq_point)
      f_real += factor * sums_real[elem * l_span + l_at]
      f_imag += factor * sums_imag[elem * l_span + l_at]
    }
    intensities[point_idx] = f_real * f_real + f_imag * f_imag
  }

  for (const [key, row] of rows) {
    const [h_idx, k_idx] = reflections[row[0]].hkl
    const partner_key = row_key(-h_idx, -k_idx)
    const partner = partner_key === key ? undefined : rows.get(partner_key)
    if (partner && partner_key < key) continue // evaluated with its partner
    // l range of this row and the partner's mirrored l
    let [l_lo, l_hi] = [Infinity, -Infinity]
    for (const [sign, points] of [
      [1, row],
      [-1, partner ?? []],
    ] as const) {
      for (const point_idx of points) {
        l_lo = Math.min(l_lo, sign * reflections[point_idx].hkl[2])
        l_hi = Math.max(l_hi, sign * reflections[point_idx].hkl[2])
      }
    }
    const h_offset = (h_idx + h_max) * n_species
    const k_offset = (k_idx + k_max) * n_species
    for (let idx = 0; idx < n_species; idx++) {
      const h_at = h_offset + idx
      const k_at = k_offset + idx
      row_real[idx] = cos_h[h_at] * cos_k[k_at] - sin_h[h_at] * sin_k[k_at]
      row_imag[idx] = cos_h[h_at] * sin_k[k_at] + sin_h[h_at] * cos_k[k_at]
    }
    for (let l_idx = l_lo; l_idx <= l_hi; l_idx++) {
      const l_offset = (l_idx + l_max) * n_species
      for (let elem = 0; elem < n_elements; elem++) {
        let sum_real = 0
        let sum_imag = 0
        for (let idx = elem_start[elem]; idx < elem_start[elem + 1]; idx++) {
          const re_hk = row_real[idx]
          const im_hk = row_imag[idx]
          const cos_at = cos_l[l_offset + idx]
          const sin_at = sin_l[l_offset + idx]
          sum_real += re_hk * cos_at - im_hk * sin_at
          sum_imag += re_hk * sin_at + im_hk * cos_at
        }
        sums_real[elem * l_span + l_idx + l_max] = sum_real
        sums_imag[elem * l_span + l_idx + l_max] = sum_imag
      }
    }
    for (const point_idx of row) evaluate(point_idx, 1)
    for (const point_idx of partner ?? []) evaluate(point_idx, -1)
  }

  return intensities
}

export function compute_xrd_pattern(structure: Crystal, options: XrdOptions = {}): XrdPattern {
  const radiation: RadiationType = options.radiation ?? `xray`
  const lines = resolve_lines(radiation, options.wavelength, options.accelerating_voltage)
  // Without rotations, families fall back to Friedel pairs (recorded in family_grouping)
  const { symmetry_rotations } = options
  const recip_rotations = symmetry_rotations
    ? reciprocal_rotations(symmetry_rotations)
    : IDENTITY_ROTATION

  const recip_rows = math.reciprocal_lattice(structure.lattice.matrix)

  // Bragg bound |g| = 2 sin(θ) / λ. Default 90° like pymatgen: the Lorentz factor diverges as
  // 2θ → 180°, where a near-miss reflection would take the normalization max. Electrons
  // default to [0, 5]: at 200 kV, 90° is 6.1e7 reflections for TiC (its [200] sits at 0.68°).
  const default_range: Vec2 = radiation === `electron` ? [0, 5] : [0, 90]
  const two_theta_range: Vec2 | null =
    options.two_theta_range === null ? null : (options.two_theta_range ?? default_range)
  // |g| peaks at 180° and falls past it, so [0, 200] would silently act as a 160° cap
  if (two_theta_range !== null) {
    const [min_angle, max_angle] = two_theta_range
    if (!(min_angle >= 0 && max_angle > min_angle && max_angle <= 180)) {
      throw new Error(
        `Invalid two_theta_range [${two_theta_range}]. Expected 0 <= min < max <= 180 degrees.`,
      )
    }
  }
  // |g| window of each line; the reflections of all of them are enumerated once since |F|²
  // depends on |g| alone, not on the wavelength that brings it into reflection
  const line_radii = lines.map(({ wavelength }) =>
    two_theta_range === null
      ? [0, 2 / wavelength]
      : two_theta_range.map(
          (angle) => (2 * Math.sin(math.to_radians(angle / 2))) / wavelength,
        ),
  )
  const recip_points = enumerate_reciprocal_points(
    recip_rows,
    structure.lattice.matrix,
    Math.max(...line_radii.map(([, max_radius]) => max_radius)),
    Math.min(...line_radii.map(([min_radius]) => min_radius)),
  )

  const f_squared = structure_factors_squared(
    structure,
    radiation,
    options.debye_waller_factors ?? {},
    recip_points,
  )

  // Equal |g| shares one Bragg angle and Lorentz factor per wavelength. Sort those shells
  // across lines, keeping the enumerated order of the reflections within each shell.
  type Shell = { two_theta: number; line: number; lorentz: number; start: number; end: number }
  const shells: Shell[] = []
  for (const [line_idx, { wavelength }] of lines.entries()) {
    const [min_radius, max_radius] = line_radii[line_idx]
    for (let start = 0, end = 0; start < recip_points.length; start = end) {
      const { g_norm } = recip_points[start]
      if (g_norm > max_radius) break
      end = start + 1
      while (end < recip_points.length && recip_points[end].g_norm === g_norm) end++
      if (g_norm === 0 || g_norm < min_radius) continue

      // clamp: FP error can push the asin argument past 1
      const clamped_asin_arg = clamp((wavelength * g_norm) / 2, -1, 1)
      // exact back-reflection (zero Lorentz denominator) would take the normalization max
      if (clamped_asin_arg >= 1) continue
      const theta = Math.asin(clamped_asin_arg)

      const sin_theta = Math.sin(theta)
      // Never zero: θ = 0 and 90° are skipped above, leaving a denominator of at least 1.5e-8
      const denom = sin_theta * sin_theta * Math.abs(Math.cos(theta))
      // Only X-rays get the polarization term (1 + cos²2θ): nuclear neutron and Coulomb
      // electron scattering use the bare powder Lorentz factor 1/(sin²θ·|cosθ|)
      const polarization = radiation === `xray` ? 1 + Math.cos(2 * theta) ** 2 : 1
      const two_theta = math.to_degrees(2 * theta)
      shells.push({ two_theta, line: line_idx, lorentz: polarization / denom, start, end })
    }
  }
  if (lines.length > 1) shells.sort((left, right) => left.two_theta - right.two_theta)

  // Merge 2θs within tolerance. Reflections are sorted by 2θ, so one can only merge into the
  // last peak (scanning all peaks cost 50 of 275 ms). A peak's line is that of its strongest
  // reflection, so a plot can tell a Kα2 echo from a Kα1 peak.
  type Peak = { two_theta: number; intensity: number; hkls: Hkl[]; d_hkl: number }
  const peaks: (Peak & { line: number; line_intensity: number })[] = []
  const merge_tol = options.peak_merge_tol ?? TWO_THETA_TOL
  const scaled_tol = options.scaled_intensity_tol ?? SCALED_INTENSITY_TOL
  let max_f_squared = 0
  for (const { two_theta, line, lorentz, start, end } of shells) {
    const { weight } = lines[line]
    for (let idx = start; idx < end; idx++) {
      const { hkl, g_norm } = recip_points[idx]
      if (f_squared[idx] > max_f_squared) max_f_squared = f_squared[idx]
      const intensity = weight * f_squared[idx] * lorentz
      // hkls stay 3-index even for hexagonal cells where pymatgen uses Miller–Bravais (hkil)
      const last = peaks.at(-1)
      if (last && Math.abs(last.two_theta - two_theta) < merge_tol) {
        last.intensity += intensity
        last.hkls.push(hkl)
        if (intensity > last.line_intensity)
          [last.line, last.line_intensity] = [line, intensity]
      } else {
        const d_hkl = 1 / g_norm
        peaks.push({
          two_theta,
          intensity,
          hkls: [hkl],
          d_hkl,
          line,
          line_intensity: intensity,
        })
      }
    }
  }

  // Filter and scaling are relative, so an all-extinct window would normalize cancellation
  // error to 100 (fcc Al over [20, 33]° at Cu Kα emitted a forbidden (100) from |F|² = 2e-27)
  if (peaks.length === 0 || max_f_squared < structure_factor_noise_floor(structure, radiation))
    return { x: [], y: [] }

  const max_intensity = math.array_max(peaks.map((peak) => peak.intensity))
  const kept = peaks.filter((peak) => (peak.intensity / max_intensity) * 100 > scaled_tol)
  // Divide by the true max, not max(1, ...): with fm² or Å² units every peak can sit under 1
  // (Mo Kα on a 2 Å H cell topped out at 43.6, not 100)
  const max_y = math.array_max(kept.map((peak) => peak.intensity))
  const scaled = (options.scaled ?? true) && max_y > 0
  return {
    x: kept.map((peak) => peak.two_theta),
    y: kept.map(({ intensity }) => (scaled ? (intensity / max_y) * 100 : intensity)),
    hkls: kept.map((peak) => get_unique_families(peak.hkls, recip_rotations)),
    d_hkls: kept.map((peak) => peak.d_hkl),
    lines,
    peak_lines: kept.map((peak) => peak.line),
    family_grouping: symmetry_rotations ? `symmetry` : `friedel`,
  }
}
