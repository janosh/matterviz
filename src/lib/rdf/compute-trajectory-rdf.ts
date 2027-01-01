// Time-averaged radial distribution functions of an MD run: every element pair's g_ab(r)
// averaged over evenly spaced frames, plus the shell summary a materials scientist reads off
// each curve (first-peak position, first minimum, coordination number out to it).
//
// Frames are analysed one at a time in the RDF worker and only the n_pairs x n_bins
// histograms come back, so a 100k-frame run never needs its positions in memory at once
// (unlike MSD/VACF, which are lag analyses and need the whole series).
import { get_element_counts } from '#lib/structure/density.ts'
import { without_image_sites } from '#lib/structure/site.ts'
import { display_idx } from '#lib/labels.ts'
import { compute_lattice_params } from '#lib/math.ts'
import { has_usable_lattice, lattice_unavailable_reason } from '#lib/structure/validation.ts'
import type { FrameRange, TrajectoryRun } from '#lib/trajectory/index.ts'
import { sweep_frames } from '#lib/trajectory/analysis.ts'
import { compute_rdfs_async, RDF_WORKER_COUNT } from './async-compute.svelte.ts'
import { coordination_number } from './compute-pdf.ts'
import { type FrameRdfOptions, first_shell, shell_volume } from './compute-rdf.ts'

// Default sample: neighbour lists at the 10 A cutoff cost ~30-60 ms per 2000-atom frame, so
// 100 frames stay a wait a user will sit through; a liquid's g(r) converges well within that.
export const DEFAULT_RDF_MAX_FRAMES = 100
export const DEFAULT_RDF_CUTOFF = 10
export const DEFAULT_RDF_BINS = 200

export interface TrajectoryRdfOptions extends FrameRdfOptions, FrameRange {
  max_frames?: number
  on_progress?: (done: number, total: number) => void
  signal?: AbortSignal
}

export interface RdfShell {
  // Position and height of the first maximum of g(r), or null when the curve never rises
  // above 1 within the cutoff and falls again, both beyond its counting noise
  first_peak_r: number | null
  first_peak_height: number | null
  // First minimum after that peak: where the first coordination shell ends. Null when the
  // curve hasn't risen again by the cutoff.
  first_min_r: number | null
  // Neighbours of the second element around one atom of the first, out to first_min_r:
  // 4π ∫ <ρ_b g_ab(r)> r² dr, averaging density and RDF together for a changing cell
  coordination: number | null
}

export interface TrajectoryRdfCurve {
  element_pair: [string, string]
  // `A-B`
  label: string
  // Mean over analysed frames, one entry per bin of `TrajectoryRdf.r`
  g_r: number[]
  // Shell of B atoms around an A atom (`shell.coordination` counts B neighbours of A)
  shell: RdfShell
  // A neighbours of a B atom out to the same first minimum: CN_ab · N_a / N_b
  coordination_reverse: number | null
}

export interface TrajectoryRdf {
  // Captured at collection start; later edits to the run cannot relabel existing results.
  source: Pick<TrajectoryRun, `provenance` | `frame_count` | `time_step`>
  max_frames: number
  // Recorded MD steps corresponding to frame_numbers, not inferred from source indices.
  frame_steps: number[]
  start_frame: number
  end_frame: number
  // Bin centres in A
  r: number[]
  curves: TrajectoryRdfCurve[]
  // SOURCE frame index of each analysed frame
  frame_numbers: number[]
  frame_stride: number
  cutoff: number
  n_bins: number
  n_atoms: number
  // Mean cell volume over analysed frames, A^3
  mean_volume: number
}

const EMPTY_SHELL: RdfShell = {
  first_peak_r: null,
  first_peak_height: null,
  first_min_r: null,
  coordination: null,
}

// Shell extrema are located on a 3-bin running mean, past the counting noise of the sampled
// pairs, so a thin-sample wiggle is not taken for a shell boundary; the coordination integral
// uses the raw curve. `pair_density` is the number of distinct pairs an uncorrelated sample has
// per Å³ of shell, summed over frames (Infinity: a curve without noise).
export function rdf_shell(
  radius: number[],
  g_r: number[],
  rho_b: number,
  coordination_g_r = g_r,
  pair_density = Infinity,
): RdfShell {
  const n_bins = g_r.length
  if (n_bins < 3 || radius.length !== n_bins) return EMPTY_SHELL
  const smooth = g_r.map(
    (_unused, idx) =>
      (g_r[Math.max(idx - 1, 0)] + g_r[idx] + g_r[Math.min(idx + 1, n_bins - 1)]) / 3,
  )
  const bin_size = radius[1] - radius[0]
  // Poisson error of the pairs counted in the 3 bins, at least that of a single pair
  const error = (bin: number) => {
    const uncorrelated = 3 * pair_density * shell_volume(radius[bin], bin_size)
    return Math.sqrt(Math.max(smooth[bin], 1 / uncorrelated) / uncorrelated)
  }
  const found = first_shell(smooth, 1, error)
  if (!found) return EMPTY_SHELL
  const { peak, min } = found
  // the raw bin of the peak within the smoothed maximum's neighbourhood
  let raw_peak = peak
  for (const idx of [peak - 1, peak + 1]) if (g_r[idx] > g_r[raw_peak]) raw_peak = idx
  const shell = {
    ...EMPTY_SHELL,
    first_peak_r: radius[raw_peak],
    first_peak_height: g_r[raw_peak],
  }
  // The shell closes at the start of the minimum (an ideal crystal's gap between shells may run
  // to the cutoff without the curve ever rising again)
  if (!min) return shell
  const first_min = min[0]
  // far edge of the first-minimum bin: coordination_number's window is half-open [0, r_max)
  const coordination = coordination_number({ r: radius, g_r: coordination_g_r }, rho_b, {
    r_max: radius[first_min] + bin_size / 2,
  })
  return { ...shell, first_min_r: radius[first_min], coordination }
}

export async function collect_trajectory_rdf(
  run: TrajectoryRun,
  options: TrajectoryRdfOptions = {},
): Promise<TrajectoryRdf> {
  const {
    max_frames = DEFAULT_RDF_MAX_FRAMES,
    cutoff = DEFAULT_RDF_CUTOFF,
    n_bins = DEFAULT_RDF_BINS,
    on_progress,
    signal,
    start_frame,
    end_frame,
  } = options
  const source = {
    provenance: { ...run.provenance },
    frame_count: run.frame_count,
    ...(run.time_step && { time_step: { ...run.time_step } }),
  }
  const frame_steps: number[] = []
  // Snapshot every species and occupancy once. Later frames compare these values directly,
  // avoiding a composition string and fresh count map for every atom in every frame.
  let reference:
    | {
        frame_number: number
        species: { element: string; occu: number }[][]
        counts: Record<string, number>
      }
    | undefined
  const {
    results: frames,
    frame_numbers,
    frame_stride,
  } = await sweep_frames(
    run,
    // Frames are independent, so each worker in the RDF pool gets one
    { max_frames, on_progress, signal, start_frame, end_frame, concurrency: RDF_WORKER_COUNT },
    async ({ structure: displayed, step }, frame_number) => {
      const structure = without_image_sites(displayed)
      if (!Number.isFinite(step)) {
        throw new TypeError(
          `collect_trajectory_rdf: frame ${display_idx(frame_number)} has invalid step ${step}`,
        )
      }
      frame_steps.push(step)
      if (!reference) {
        const species = structure.sites.map((site) =>
          site.species.map(({ element, occu }) => ({ element, occu })),
        )
        reference = { frame_number, species, counts: get_element_counts(structure) }
      }
      const reference_species = reference.species
      const composition_changed =
        structure.sites.length !== reference_species.length ||
        structure.sites.some(({ species }, site_idx) => {
          const expected = reference_species[site_idx]
          return (
            species.length !== expected.length ||
            species.some(({ element, occu }, species_idx) => {
              const expected_species = expected[species_idx]
              return (
                element !== expected_species.element ||
                (occu !== expected_species.occu &&
                  !(Number.isNaN(occu) && Number.isNaN(expected_species.occu)))
              )
            })
          )
        })
      if (composition_changed) {
        throw new Error(
          `collect_trajectory_rdf: frame ${display_idx(frame_number)} has a different composition or atom ` +
            `order than frame ${display_idx(reference.frame_number)}; a time-averaged g(r) needs one composition`,
        )
      }
      if (!has_usable_lattice(structure)) {
        throw new Error(
          `collect_trajectory_rdf: frame ${display_idx(frame_number)}: ${lattice_unavailable_reason(structure, true)}`,
        )
      }
      const volume = compute_lattice_params(structure.lattice.matrix).volume
      const patterns = await compute_rdfs_async(structure, { cutoff, n_bins }, { signal })
      return { patterns, volume }
    },
  )
  const n_frames = frame_numbers.length
  if (!reference) throw new Error(`collect_trajectory_rdf: no frames were sampled`)
  // Summed in frame order after the sweep: frames finish out of order across the worker pool,
  // and float addition order would otherwise make repeated runs differ in the last bits
  const radius = frames[0].patterns[0]?.r ?? []
  const accumulators = frames[0].patterns.map((pattern) => {
    if (!pattern.element_pair) {
      throw new Error(
        `collect_trajectory_rdf: frame ${display_idx(frame_numbers[0])} returned an unlabeled g(r)`,
      )
    }
    return {
      pair: pattern.element_pair,
      sum: new Float64Array(n_bins),
      density_sum: new Float64Array(n_bins),
    }
  })
  for (const { patterns, volume } of frames) {
    for (const [pair_idx, pattern] of patterns.entries()) {
      const { sum, density_sum } = accumulators[pair_idx]
      for (let bin = 0; bin < n_bins; bin++) {
        sum[bin] += pattern.g_r[bin]
        density_sum[bin] += pattern.g_r[bin] / volume
      }
    }
  }
  // Occupancy-weighted atom counts, as the per-frame normalisation weighted them
  const { counts } = reference
  const mean_volume = frames.reduce((total, { volume }) => total + volume, 0) / n_frames
  const curves = accumulators.map(
    ({ pair: [el_a, el_b], sum, density_sum }): TrajectoryRdfCurve => {
      const g_r = Array.from(sum, (value) => value / n_frames)
      const [n_a, n_b] = [counts[el_a] ?? 0, counts[el_b] ?? 0]
      // Integrate N_b<g/V> directly, with the mean RDF's shell boundary.
      const coordination_g_r = Array.from(density_sum, (value) => value / n_frames)
      // g(r) counts a like pair from both of its atoms
      const n_pairs = (n_a * n_b) / (el_a === el_b ? 2 : 1)
      const pair_density = (n_frames * n_pairs) / mean_volume
      const shell = rdf_shell(radius, g_r, n_b, coordination_g_r, pair_density)
      return {
        element_pair: [el_a, el_b],
        label: `${el_a}-${el_b}`,
        g_r,
        shell,
        coordination_reverse:
          shell.coordination === null || n_b === 0 ? null : (shell.coordination * n_a) / n_b,
      }
    },
  )
  return {
    source,
    max_frames,
    frame_steps,
    r: radius,
    curves,
    frame_numbers,
    start_frame: start_frame ?? 0,
    end_frame: end_frame ?? source.frame_count,
    frame_stride,
    cutoff,
    n_bins,
    n_atoms: reference.species.length,
    mean_volume,
  }
}
