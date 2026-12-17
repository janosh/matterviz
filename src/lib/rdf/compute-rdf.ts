// Radial distribution function g(r) of a periodic structure: pair distances (periodic images
// included) binned over [0, cutoff) and normalised by the ideal-gas expectation
// N_a · N_b · V_shell / V (exact shell volume), so g(r) → 1 for an uncorrelated system.
import { compute_lattice_params, is_valid_index, sorted_numbers } from '#lib/math.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import {
  distance_bin,
  upper_triangle_row,
  visit_neighbor_distances,
} from '#lib/structure/neighbor-list.ts'
import { site_count, site_species, without_image_sites } from '#lib/structure/site.ts'
import { has_usable_lattice, lattice_unavailable_reason } from '#lib/structure/validation.ts'
import type { RdfOptions, RdfPattern } from './index.ts'

// Accumulate both ends in one pass, sharing weights for full and same-element RDFs.
// Each unfiltered end sums all species on its site, including partial occupancies.
function species_weights(structure: AnyStructure, center?: string, neighbor?: string) {
  const species_at = site_species(structure)
  const centers = new Float64Array(site_count(structure))
  const neighbors = center === neighbor ? centers : new Float64Array(centers.length)
  for (let idx = 0; idx < centers.length; idx++) {
    for (const { element, occu } of species_at(idx)) {
      if (!center || element === center) centers[idx] += occu
      if (neighbors !== centers && (!neighbor || element === neighbor)) neighbors[idx] += occu
    }
  }
  return [centers, neighbors] as const
}

// The all-pair calculation holds both the packed counters and the returned curves.
const MAX_RDF_BINS = 1_000_000
const MAX_RDF_HISTOGRAM_BYTES = 128 * 1024 ** 2

// Only the histogram grid is retained. Neighbours stream into it so wide cutoffs on large
// frames never allocate pair lists, displacement vectors or per-contact bin indices. Takes any
// structure (an MD frame off the worker payload too) and rejects one without a usable cell,
// since the ideal-gas normalisation needs its volume.
function prepare_rdf(structure: AnyStructure, options: RdfOptions) {
  const { cutoff = 15, n_bins = 75 } = options
  // finite too: Infinity passes `> 0` and resurfaces as a neighbor_query error naming no caller
  if (!(cutoff > 0) || !Number.isFinite(cutoff)) {
    throw new Error(`cutoff must be a positive finite number, got cutoff=${cutoff}`)
  }
  if (!Number.isInteger(n_bins) || n_bins <= 0 || n_bins > MAX_RDF_BINS) {
    throw new Error(
      `n_bins must be a positive integer <= ${MAX_RDF_BINS}, got n_bins=${n_bins}`,
    )
  }
  if (!has_usable_lattice(structure)) {
    throw new Error(`RDF calculation: ${lattice_unavailable_reason(structure, true)}`)
  }
  const { volume } = compute_lattice_params(structure.lattice.matrix)
  const bin_size = cutoff / n_bins
  return {
    cutoff,
    pbc: options.pbc,
    n_bins,
    bin_size,
    volume,
    bin_of: (distance: number) => distance_bin(distance, bin_size, n_bins),
    make_radii: () => Array.from({ length: n_bins }, (_unused, idx) => (idx + 0.5) * bin_size),
  }
}

// Exact volume of the shell [r - Δ/2, r + Δ/2): 4π/3·((r + Δ/2)³ − (r − Δ/2)³). The midpoint
// rule 4π·r²·Δ undercounts it by Δ²/12, which inflates g(r) by 1/(12·(k + ½)²) in bin k, e.g.
// 33% in the first bin of an ideal gas.
export const shell_volume = (radius: number, bin_size: number): number =>
  4 * Math.PI * bin_size * (radius ** 2 + bin_size ** 2 / 12)

// The first coordination shell of a smoothed g(r) on equal bins, as bin indices: the first local
// maximum above the uncorrelated g = 1 at or after `from_bin`, and the run [start, end] of equal
// minimal bins the curve falls into after it (an ideal crystal's empty gap between shells is one
// such run). The curve turns once it has moved by 2 standard errors (`error` of a bin, none by
// default), so shot noise ends no shell. null without that maximum. `min` is null while the curve
// hasn't risen again at the last bin, unless it reached 0.
export function first_shell(
  smooth: readonly number[],
  from_bin = 1,
  error: (bin: number) => number = () => 0,
): { peak: number; min: [number, number] | null } | null {
  const n_bins = smooth.length
  const turned = (extremum: number, idx: number) =>
    Math.abs(smooth[idx] - smooth[extremum]) > 2 * Math.hypot(error(extremum), error(idx))
  let peak = -1
  let idx = Math.max(from_bin, 1)
  for (; idx < n_bins; idx++) {
    const value = smooth[idx]
    if (value > 1 && value >= smooth[peak < 0 ? idx - 1 : peak]) peak = idx
    else if (peak >= 0 && turned(peak, idx)) break
  }
  if (idx >= n_bins) return null
  let end = peak
  for (idx = peak + 1; idx < n_bins; idx++) {
    if (smooth[idx] <= smooth[end]) end = idx
    else if (turned(end, idx)) break
  }
  let start = end
  while (start - 1 > peak && smooth[start - 1] === smooth[end]) start--
  return { peak, min: idx < n_bins || smooth[end] === 0 ? [start, end] : null }
}

function normalize_histogram(
  { n_bins, bin_size, volume }: ReturnType<typeof prepare_rdf>,
  radius: number[],
  counts: number[] | Float64Array,
  pair_weight: number,
  element_pair: [string, string] | undefined,
): RdfPattern {
  const g_r = Array.isArray(counts) ? counts : Array<number>(n_bins)
  for (let idx = 0; idx < n_bins; idx++) {
    g_r[idx] =
      pair_weight > 0
        ? counts[idx] / ((pair_weight * shell_volume(radius[idx], bin_size)) / volume)
        : counts[idx]
  }
  return { r: radius, g_r, element_pair }
}

// g(r) of one structure: the full RDF, or the partial g_ab(r) with center_species a and
// neighbor_species b (either may be omitted to leave that end unfiltered). With both ends
// alike (full g(r), or a-a) the sweep bins contacts itself (PairHistogram, 1.2-1.8x faster).
export function compute_rdf(structure: AnyStructure, options: RdfOptions = {}): RdfPattern {
  const { center_species, neighbor_species } = options
  const prepared = prepare_rdf(structure, options)
  structure = without_image_sites(structure)
  const { n_bins, bin_size } = prepared
  const [center_weights, neighbor_weights] = species_weights(
    structure,
    center_species,
    neighbor_species,
  )
  const same = center_weights === neighbor_weights
  const g_r = new Float64Array(n_bins)
  visit_neighbor_distances(
    structure,
    prepared,
    same
      ? {
          kinds: Int32Array.from(center_weights, (weight) => (weight === 0 ? -1 : 0)),
          weights: center_weights,
          n_kinds: 1,
          bin_size,
          n_bins,
          counts: g_r,
        }
      : (center, neighbor, distance) => {
          const center_weight = center_weights[center]
          if (center_weight === 0) return
          const bin = prepared.bin_of(distance)
          if (bin >= 0) g_r[bin] += center_weight * neighbor_weights[neighbor]
        },
  )
  // The original cell's occupancy-weighted density includes self images. Only the
  // unshifted self and coincident sites were excluded when binning above.
  const center_count = center_weights.reduce((sum, occu) => sum + occu, 0)
  const pair_weight =
    center_count *
    (same ? center_count : neighbor_weights.reduce((sum, occu) => sum + occu, 0))
  return normalize_histogram(
    prepared,
    prepared.make_radii(),
    g_r,
    pair_weight,
    center_species && neighbor_species ? [center_species, neighbor_species] : undefined,
  )
}

// Atoms behind one RDF bin (centres and their partners, images mapped to base sites, sorted)
// for highlighting a hovered bin. The kernels keep only the histogram, so this re-runs the
// neighbour search for the one bin with the histogram's own bin_of and weights, so it finds
// exactly the pairs counted there. `n_pairs` counts contacts, not weighted by occupancy.
export function rdf_bin_sites(
  structure: AnyStructure,
  options: Omit<RdfOptions, `center_species` | `neighbor_species`> & {
    bin_idx: number
    element_pair?: readonly [string, string]
  },
): { site_indices: number[]; neighbor_indices: number[]; n_pairs: number } {
  const { bin_idx, element_pair } = options
  const prepared = prepare_rdf(structure, options)
  const source_indices: number[] = []
  structure = without_image_sites(structure, source_indices)
  if (!is_valid_index(bin_idx, prepared.n_bins)) {
    throw new Error(`bin_idx must be an integer in [0, ${prepared.n_bins}), got ${bin_idx}`)
  }
  const [center_weights, neighbor_weights] = species_weights(
    structure,
    element_pair?.[0],
    element_pair?.[1],
  )
  const centers = new Set<number>()
  const neighbors = new Set<number>()
  let n_pairs = 0
  // bin_of floors, so the search never needs to reach past the bin's upper edge
  const cutoff = Math.min(prepared.cutoff, (bin_idx + 1) * prepared.bin_size)
  visit_neighbor_distances(structure, { ...prepared, cutoff }, (center, neighbor, dist) => {
    if (!center_weights[center] || !neighbor_weights[neighbor]) return
    if (prepared.bin_of(dist) !== bin_idx) return
    n_pairs++
    centers.add(source_indices[center] ?? center)
    neighbors.add(source_indices[neighbor] ?? neighbor)
  })
  return {
    site_indices: sorted_numbers(centers),
    neighbor_indices: sorted_numbers(neighbors),
    n_pairs,
  }
}

// Past this the bitsets would outweigh the search they save (10k sites on 100k bins: 250 MB),
// so each bin is answered by its own search instead
const MAX_RDF_BIN_INDEX_BYTES = 32 * 1024 ** 2

// rdf_bin_sites for every bin from one full-cutoff neighbour search, for hovering bin after
// bin: each bin's centres and partners are kept as bitsets (n_bins · n_sites / 4 bytes, 38 KB
// for 2048 sites on 75 bins) with its contact count, and a bin reads back in O(n_sites / 32).
export function rdf_bin_site_index(
  structure: AnyStructure,
  options: Omit<RdfOptions, `center_species` | `neighbor_species`> & {
    element_pair?: readonly [string, string]
  },
): (bin_idx: number) => ReturnType<typeof rdf_bin_sites> {
  const { element_pair } = options
  const prepared = prepare_rdf(structure, options)
  const source_indices: number[] = []
  const cell = without_image_sites(structure, source_indices)
  const { n_bins } = prepared
  const n_words = Math.ceil(site_count(cell) / 32)
  if (2 * Int32Array.BYTES_PER_ELEMENT * n_bins * n_words > MAX_RDF_BIN_INDEX_BYTES)
    return (bin_idx) => rdf_bin_sites(structure, { ...options, bin_idx })
  const [centers, neighbors] = [0, 1].map(() => new Int32Array(n_bins * n_words))
  const n_pairs = new Float64Array(n_bins)
  const [center_weights, neighbor_weights] = species_weights(
    cell,
    element_pair?.[0],
    element_pair?.[1],
  )
  visit_neighbor_distances(cell, prepared, (center, neighbor, dist) => {
    if (!center_weights[center] || !neighbor_weights[neighbor]) return
    const bin = prepared.bin_of(dist)
    if (bin < 0) return
    n_pairs[bin]++
    centers[bin * n_words + (center >>> 5)] |= 1 << (center & 31)
    neighbors[bin * n_words + (neighbor >>> 5)] |= 1 << (neighbor & 31)
  })
  // set bits of one bin's words in ascending site order
  const sites_of = (bits: Int32Array, bin_idx: number): number[] => {
    const sites: number[] = []
    for (let word_idx = 0; word_idx < n_words; word_idx++) {
      let word = bits[bin_idx * n_words + word_idx]
      while (word !== 0) {
        const low_bit = word & -word
        const idx = word_idx * 32 + 31 - Math.clz32(low_bit)
        sites.push(source_indices[idx] ?? idx)
        word ^= low_bit
      }
    }
    return sites
  }
  return (bin_idx) => {
    if (!is_valid_index(bin_idx, n_bins)) {
      throw new Error(`bin_idx must be an integer in [0, ${n_bins}), got ${bin_idx}`)
    }
    return {
      site_indices: sites_of(centers, bin_idx),
      neighbor_indices: sites_of(neighbors, bin_idx),
      n_pairs: n_pairs[bin_idx],
    }
  }
}

// One structure's curves as RdfPlot draws them and the RDF workers compute them: the partial
// g_ab(r) of every element pair, or the single all-atom g(r) with `mode: 'full'`
export type RdfsOptions = PairRdfOptions & { mode?: `element_pairs` | `full` }
export const compute_rdfs = (
  structure: AnyStructure,
  { mode, ...options }: RdfsOptions = {},
): RdfPattern[] =>
  mode === `full`
    ? [compute_rdf(structure, options)]
    : compute_all_pair_rdfs(structure, options)

// What the trajectory RDF worker computes per MD frame (compute_all_pair_rdfs)
export type FrameRdfOptions = Pick<RdfOptions, `cutoff` | `n_bins`>

export type PairRdfOptions = Omit<RdfOptions, `center_species` | `neighbor_species`>

// Partial g_ab(r) for every unordered element pair, elements sorted alphabetically. Mixed
// occupancy sites contribute to every element they carry. Each pattern shares one `r` array.
export function compute_all_pair_rdfs(
  structure: AnyStructure,
  options: PairRdfOptions = {},
): RdfPattern[] {
  const prepared = prepare_rdf(structure, options)
  structure = without_image_sites(structure)
  const n_sites = site_count(structure)
  const species_at = site_species(structure)
  const element_set = new Set<string>()
  for (let idx = 0; idx < n_sites; idx++) {
    for (const { element } of species_at(idx)) element_set.add(element)
  }
  const elements = [...element_set].toSorted()
  const n_elements = elements.length
  const n_pairs = (n_elements * (n_elements + 1)) / 2
  const { n_bins, bin_size } = prepared
  const bytes = (2 * n_pairs + 1) * n_bins * Float64Array.BYTES_PER_ELEMENT
  if (bytes > MAX_RDF_HISTOGRAM_BYTES)
    throw new RangeError(
      `RDF histogram for ${n_pairs} pairs × ${n_bins} bins needs ${bytes} bytes, above the ${MAX_RDF_HISTOGRAM_BYTES}-byte limit`,
    )
  const element_ids = new Map(elements.map((element, idx) => [element, idx]))
  const counts = new Float64Array(elements.length)
  const site_offsets = new Int32Array(n_sites + 1)
  const species_ids: number[] = []
  const site_weights: number[] = []
  // The element and weight of each single-element site, for the sweep's own histogram (-1:
  // vacant); any mixed-occupancy site needs the per-contact visitor below instead
  const kinds = new Int32Array(n_sites).fill(-1)
  const weights = new Float64Array(n_sites)
  const occupied_weights = new Float64Array(elements.length)
  let ordered = true
  for (let site_idx = 0; site_idx < n_sites; site_idx++) {
    occupied_weights.fill(0)
    // Aggregate repeated species before multiplying, as the single-pair kernel does.
    for (const { element, occu } of species_at(site_idx)) {
      const element_idx = element_ids.get(element)
      if (element_idx !== undefined) occupied_weights[element_idx] += occu
    }
    for (let element_idx = 0; element_idx < elements.length; element_idx++) {
      const weight = occupied_weights[element_idx]
      counts[element_idx] += weight
      if (weight === 0) continue
      species_ids.push(element_idx)
      site_weights.push(weight)
      kinds[site_idx] = element_idx
      weights[site_idx] = weight
    }
    site_offsets[site_idx + 1] = species_ids.length
    if (site_offsets[site_idx + 1] - site_offsets[site_idx] > 1) ordered = false
  }
  // Store only the directed center <= neighbor counts used by the output.
  const histogram = new Float64Array(n_pairs * n_bins)
  visit_neighbor_distances(
    structure,
    prepared,
    ordered
      ? {
          kinds,
          weights,
          n_kinds: n_elements,
          bin_size,
          n_bins,
          counts: histogram,
          upper_triangle: true,
        }
      : (center, neighbor, distance) => {
          const bin = prepared.bin_of(distance)
          if (bin < 0) return
          for (
            let center_slot = site_offsets[center];
            center_slot < site_offsets[center + 1];
            center_slot++
          ) {
            const center_species = species_ids[center_slot]
            const center_weight = site_weights[center_slot]
            for (
              let neighbor_slot = site_offsets[neighbor];
              neighbor_slot < site_offsets[neighbor + 1];
              neighbor_slot++
            ) {
              const neighbor_species = species_ids[neighbor_slot]
              if (center_species <= neighbor_species) {
                histogram[
                  upper_triangle_row(center_species, neighbor_species) * n_bins + bin
                ] += center_weight * site_weights[neighbor_slot]
              }
            }
          }
        },
  )
  const radii = prepared.make_radii()
  return elements.flatMap((el_a, idx_a) =>
    elements.slice(idx_a).map((el_b, offset) => {
      const idx_b = idx_a + offset
      const row = upper_triangle_row(idx_a, idx_b) * n_bins
      return normalize_histogram(
        prepared,
        radii,
        histogram.subarray(row, row + n_bins),
        counts[idx_a] * counts[idx_b],
        [el_a, el_b],
      )
    }),
  )
}
