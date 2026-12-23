import { compute_lattice_params } from '#lib/math.ts'
import { count_species, get_element_counts } from '#lib/structure/density.ts'
import { type PdfWeighting, pdf_scattering_weights } from '#lib/scattering/index.ts'
import type { AnyStructure, Crystal } from '#lib/structure/index.ts'
import { to_error } from 'svelte-widgets/utils'
import { compute_all_pair_rdfs, compute_rdf, shell_volume } from './compute-rdf.ts'
import type {
  PdfPattern,
  RdfOptions,
  RdfPattern,
  TotalPdfOptions,
  TotalPdfPattern,
} from './index.ts'

// PDF analysis needs the first peak resolved to ~0.01-0.02 Å, so the RDF defaults (15 Å over
// 75 bins = 0.2 Å bins) are an order of magnitude too coarse. These constants sit BESIDE the
// RDF defaults in prepare_rdf rather than replacing them: existing RDF callers depend on 0.2 Å.
export const PDF_DEFAULT_CUTOFF = 30
export const PDF_DEFAULT_N_BINS = 1500

// ?? rather than a spread default so an explicit `cutoff: undefined` still gets the PDF value
const with_pdf_defaults = <T extends RdfOptions>(options: T): T => ({
  ...options,
  cutoff: options.cutoff ?? PDF_DEFAULT_CUTOFF,
  n_bins: options.n_bins ?? PDF_DEFAULT_N_BINS,
})

// Occupancy-weighted composition of the physical sites used in RDF normalization.
export const site_composition: (structure: AnyStructure) => Record<string, number> =
  get_element_counts

// Number density ρ0 = N/V in atoms/Å³, using the original cell exactly as compute-rdf's
// normalization does — not the expanded image cloud.
export function number_density(structure: AnyStructure): number {
  if (!(`lattice` in structure && structure.lattice?.matrix)) {
    throw new Error(`Crystal must have a lattice to compute the PDF number density`)
  }
  const { volume } = compute_lattice_params(structure.lattice.matrix)
  const composition = Object.values(site_composition(structure))
  const n_atoms = composition.reduce((sum, count) => sum + count, 0)
  if (!(volume > 0)) {
    throw new Error(`Crystal lattice volume is ${volume} Å³, cannot form ρ0 = N/V`)
  }
  if (!(n_atoms > 0)) {
    throw new Error(
      `Crystal has ${n_atoms} atoms (occupancy-weighted) across ${structure.sites.length} sites, cannot form ρ0 = N/V`,
    )
  }
  return n_atoms / volume
}

// G(r) = 4π·r·ρ0·(g(r) − 1), the reduced pair distribution function (Keen 2001 nomenclature).
// A pure pointwise transform of g(r) — no Fourier transform is involved. It → 0 at large r,
// and below the distance of closest approach, where g(r) = 0, it is exactly the straight line
// −4π·r·ρ0, which is the standard sanity check on any measured PDF.
// For a PARTIAL g_ab(r) the convention is to keep the TOTAL ρ0 here, so that the partials add
// up to the total G(r) with the scattering weights and nothing else.
const reduced_pdf = (pattern: RdfPattern, rho_0: number): number[] =>
  pattern.r.map((radius, idx) => 4 * Math.PI * radius * rho_0 * (pattern.g_r[idx] - 1))

// n = ∫ 4π·r²·ρ·g(r) dr over [r_min, r_max), the coordination number in that shell. Summed
// with the same shell volumes compute-rdf normalized by, so it recovers the exact pair count.
// We expose this integral rather than the radial distribution R(r) = 4π·r²·ρ·g(r) as an array:
// R(r) carries no information beyond g(r) and ρ, and integrating it over a shell is the one
// thing it is actually used for. Pass the TOTAL density for a total g(r), and the NEIGHBOUR
// species density N_b/V for a partial g_ab(r), since n_ab counts b atoms around one a atom.
export function coordination_number(
  pattern: RdfPattern,
  density: number,
  options: { r_min?: number; r_max?: number } = {},
): number {
  const { r_min = 0, r_max = Infinity } = options
  if (r_max <= r_min) {
    throw new Error(`Empty integration window: r_max=${r_max} must exceed r_min=${r_min}`)
  }
  if (pattern.r.length < 2) {
    throw new Error(
      `Cannot infer a bin width from ${pattern.r.length} bin(s); need at least 2 uniformly spaced bin centres`,
    )
  }
  // compute-rdf emits uniformly spaced bin CENTRES, r[idx] = (idx + 0.5)·bin_size
  const bin_size = pattern.r[1] - pattern.r[0]
  let total = 0
  for (let bin_idx = 0; bin_idx < pattern.r.length; bin_idx++) {
    const radius = pattern.r[bin_idx]
    if (radius < r_min || radius >= r_max) continue
    total += shell_volume(radius, bin_size) * density * pattern.g_r[bin_idx]
  }
  return total
}

// Reduced PDF G(r) for one structure. With center_species/neighbor_species set this is the
// partial G_ab(r); without them it is the composition-averaged (unweighted) G(r).
export function compute_pdf(structure: Crystal, options: RdfOptions = {}): PdfPattern {
  const rho_0 = number_density(structure)
  const pattern = compute_rdf(structure, with_pdf_defaults(options))
  return { ...pattern, rho_0, reduced_g_r: reduced_pdf(pattern, rho_0) }
}

// Total scattering-weighted PDF: g(r) = Σ_ab w_ab·g_ab(r) and G(r) = 4π·r·ρ0·(g(r) − 1), with
// Faber-Ziman weights w_ab = c_a·c_b·b_a·b_b/<b>² supplied by #lib/scattering.
export function compute_total_pdf(
  structure: Crystal,
  { radiation, s_val, ...rdf_options }: TotalPdfOptions = {},
): TotalPdfPattern {
  // Rejects a lattice-less or empty structure with the PDF's own message before the search
  const rho_0 = number_density(structure)
  const partial_rdfs = compute_all_pair_rdfs(structure, with_pdf_defaults(rdf_options))
  return weight_pdf_partials(structure, partial_rdfs, { radiation, s_val, rho_0 })
}

// The weighting half of compute_total_pdf: combine a structure's partial g_ab(r) (from
// compute_all_pair_rdfs) into the total for one radiation, so switching radiation skips
// the expensive neighbour search.
export function weight_pdf_partials(
  structure: AnyStructure,
  partial_rdfs: readonly RdfPattern[],
  // `rho_0`: the structure's number_density, for callers that already computed it to reject
  // a lattice-less or empty structure before the neighbour search
  {
    radiation = `xray`,
    s_val = 0,
    rho_0 = number_density(structure),
  }: Pick<TotalPdfOptions, `radiation` | `s_val`> & { rho_0?: number } = {},
): TotalPdfPattern {
  // neutrons tell D and T from H
  const by_isotope = radiation === `neutron`
  const composition: Record<string, number> = by_isotope
    ? count_species(structure)
    : site_composition(structure)
  const isotopes_of = (element: string): string[] =>
    by_isotope && element === `H`
      ? [`H`, `D`, `T`].filter((isotope) => isotope in composition)
      : [element]

  let weighting: PdfWeighting
  try {
    weighting = pdf_scattering_weights(composition, radiation, s_val)
  } catch (exc) {
    // Re-throw with the structure's composition attached. #lib/scattering deliberately throws
    // on a missing nucleus or a null-matrix <b> = 0; swallowing that would hand back a
    // plausible-looking but physically wrong pattern.
    const formula = Object.entries(composition)
      .map(([element, count]) => `${element}${count}`)
      .join(``)
    const reason = to_error(exc).message
    throw new Error(`Cannot weight a total ${radiation} PDF for ${formula}: ${reason}`, {
      cause: exc,
    })
  }

  if (partial_rdfs.length === 0) throw new Error(`weight_pdf_partials got no partial RDFs`)
  const radii = partial_rdfs[0].r
  const n_bins = radii.length
  const g_r: number[] = Array(n_bins).fill(0)
  const pair_weights: Record<string, number> = {}

  for (const partial of partial_rdfs) {
    if (!partial.element_pair) {
      throw new Error(`compute_all_pair_rdfs returned a pattern with no element_pair`)
    }
    const [el_a, el_b] = partial.element_pair
    // The Faber-Ziman sum runs over ORDERED pairs (a, b), but compute_all_pair_rdfs emits
    // the E(E+1)/2 UNORDERED pairs. g_ab = g_ba by symmetry, so an unlike pair stands in for
    // two ordered terms and must carry twice the weight of a like pair. Dropping this factor
    // of 2 is the classic total-PDF bug: the weights then sum to less than 1, so the total
    // g(r) tends to something below 1 and every cross correlation is under-weighted.
    const multiplicity = el_a === el_b ? 1 : 2
    // the partials don't tell isotopes apart, so each counts as spread over all H sites
    let weight = 0
    for (const isotope_a of isotopes_of(el_a)) {
      for (const isotope_b of isotopes_of(el_b)) {
        weight += multiplicity * weighting.pair_weight(isotope_a, isotope_b)
      }
    }
    pair_weights[`${el_a}-${el_b}`] = weight
    for (let bin_idx = 0; bin_idx < n_bins; bin_idx++) {
      g_r[bin_idx] += weight * partial.g_r[bin_idx]
    }
  }

  return {
    r: radii,
    g_r,
    rho_0,
    reduced_g_r: reduced_pdf({ r: radii, g_r }, rho_0),
    radiation,
    pair_weights,
    mean_scattering_length: weighting.mean_scattering_length,
    // every partial's `r` is the same array instance as `radii` above (one shared grid), so
    // treat the r arrays on the result as read-only: mutating one mutates all of them
    partials: partial_rdfs.map((partial) => ({
      ...partial,
      rho_0,
      reduced_g_r: reduced_pdf(partial, rho_0),
    })),
  }
}
