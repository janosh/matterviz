// Electronic-structure results (DOS + band eigenvalues) from VASP 6.x vaspout.h5.
//
// Reads results/electron_dos* into the ElectronicDos shape and
// results/electron_eigenvalues* (incl. the _kpoints_opt variants written for
// band paths from KPOINTS_OPT, e.g. by phelel) into the matterviz
// ElectronicBandStructure shape consumed by the spectral components.
//
// Schema reference: py4vasp's VASP 6.x schema definitions.
import { create_frac_to_cart, euclidean_dist, reciprocal_lattice } from '#lib/math.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import { pretty_sym_point } from '#lib/spectral/helpers.ts'
import type {
  Branch,
  ElectronicBandStructure,
  ElectronicDos,
  QPoint,
} from '#lib/spectral/index.ts'
import type * as h5wasm from 'h5wasm'
import {
  read_dataset,
  read_scaled_lattice,
  to_number_array,
  to_scalar_number,
  to_string_array,
} from './h5-utils.ts'

const DOS_GROUPS = [`results/electron_dos`, `results/electron_dos_kpoints_opt`]
const DOS_ENERGY_NAMES = [`energies`, `energy`]
const DOS_TOTAL_NAMES = [`dos`, `total`]
// The KPOINTS_OPT band path wins over the SCF k-points, which VASP 6.3+ writes on every run
// and are usually a uniform mesh. Each group reads labels and segment lengths from its own
// input/kpoints* group: mixing them misplaces labels or rejects a valid path.
const BANDS_SOURCES = [
  {
    group: `results/electron_eigenvalues_kpoints_opt`,
    input: `input/kpoints_opt`,
    coord_fallbacks: [],
    // KPOINTS_OPT exists to sample a path, labelled or as an explicit k-point list
    needs_line_mode: false,
  },
  {
    group: `results/electron_eigenvalues`,
    input: `input/kpoints`,
    coord_fallbacks: [`results/kpoints/coordinates`],
    needs_line_mode: true,
  },
]
const EIGENVALUE_NAMES = [`eigenvalues`, `eigenvalue`]
const KPOINT_COORD_NAMES = [`kpoints`, `kpoint_coords`]

export interface VaspoutElectronicData {
  dos: ElectronicDos | null
  bands: ElectronicBandStructure | null
}

const read_first_dataset = (h5_file: h5wasm.File, paths: string[]): unknown => {
  for (const path of paths) {
    const data = read_dataset(h5_file, path)
    if (data !== null) return data
  }
  return null
}

export const read_vaspout_dos = (h5_file: h5wasm.File): ElectronicDos | null => {
  for (const group of DOS_GROUPS) {
    const energies = read_first_dataset(
      h5_file,
      DOS_ENERGY_NAMES.map((name) => `${group}/${name}`),
    )
    const total = read_first_dataset(
      h5_file,
      DOS_TOTAL_NAMES.map((name) => `${group}/${name}`),
    )
    // to_number_array, not typeof: it rejects NaN/Infinity sentinels before the DOS plot
    const energy_values = to_number_array(energies)
    if (!energy_values || !Array.isArray(total)) continue

    // Total DOS is (n_spin, n_energies) in real files but tolerate a flat array
    const flat_total = to_number_array(total)
    const spin_channels: unknown[] = flat_total ? [flat_total] : total
    const densities = to_number_array(spin_channels[0])
    if (!densities || densities.length !== energy_values.length) continue
    const spin_down = to_number_array(spin_channels[1])
    const spin_down_densities = spin_down?.length === energy_values.length ? spin_down : null

    const efermi = to_scalar_number(read_dataset(h5_file, `${group}/efermi`))
    return {
      type: `electronic`,
      energies: energy_values,
      energy_unit: `eV`, // VASP writes the DOS energy axis in eV
      densities,
      ...(spin_down_densities ? { spin_down_densities, spin_polarized: true } : {}),
      ...(efermi !== null ? { efermi } : {}),
    }
  }
  return null
}

// Real (row-vector) lattice for k-path distances: prefer the relaxed structure's
// lattice, fall back to the POSCAR input one (bands-only files keep only the latter)
const read_lattice = (h5_file: h5wasm.File): Matrix3x3 | null => {
  for (const [lattice_path, scale_path] of [
    [`results/positions/lattice_vectors`, `results/positions/scale`],
    [`input/poscar/lattice_vectors`, `input/poscar/scale`],
  ]) {
    try {
      const lattice = read_scaled_lattice(h5_file, lattice_path, scale_path)
      if (lattice) return lattice
    } catch {} // torn or malformed cell: try the POSCAR input one
  }
  return null
}

// Only a measured, invertible cell can define a Brillouin zone.
const band_recip_lattice = (lattice: Matrix3x3 | null): Matrix3x3 | undefined => {
  try {
    return lattice ? reciprocal_lattice(lattice, { two_pi: true }) : undefined
  } catch {
    return undefined
  }
}

// VASP line-mode label layout: 2 labels per path segment of `per_segment` points
// (e.g. 12 labels + 51 points/segment = 306 k-points). Returns per-kpoint labels
// (null between endpoints) or null when the layout doesn't match. When the
// input/kpoints*/number_kpoints dataset is absent (not all writers emit it),
// the segment length is inferred from the label/k-point counts instead; without
// labels it alone splits the path (all labels null).
export const line_mode_labels = (
  labels: string[] | null,
  per_segment_dataset: number | null,
  n_kpoints: number,
): { labels: (string | null)[]; per_segment: number } | null => {
  if (labels && (labels.length < 2 || labels.length % 2 !== 0)) return null
  const n_segments = labels ? labels.length / 2 : n_kpoints / (per_segment_dataset ?? NaN)
  const per_segment = per_segment_dataset ?? n_kpoints / n_segments
  if (!Number.isInteger(per_segment) || per_segment < 2) return null
  if (!Number.isInteger(n_segments) || n_segments * per_segment !== n_kpoints) return null

  const per_kpoint: (string | null)[] = Array.from({ length: n_kpoints }, () => null)
  // label 2·seg starts segment seg, label 2·seg + 1 ends it
  labels?.forEach((label, label_idx) => {
    const seg_start = Math.floor(label_idx / 2) * per_segment
    per_kpoint[seg_start + (label_idx % 2) * (per_segment - 1)] = pretty_sym_point(label)
  })
  return { labels: per_kpoint, per_segment }
}

// KPOINTS mode as py4vasp reads it: the first character of input/kpoints*/mode, `l` for line
const is_line_mode = (mode: unknown): boolean =>
  /^l/i.test(to_string_array(Array.isArray(mode) ? mode : [mode])?.[0] ?? ``)

export const read_vaspout_bands = (
  h5_file: h5wasm.File,
  dos: ElectronicDos | null = read_vaspout_dos(h5_file),
): ElectronicBandStructure | null => {
  for (const { group, input, coord_fallbacks, needs_line_mode } of BANDS_SOURCES) {
    const eigenvalues = read_first_dataset(
      h5_file,
      EIGENVALUE_NAMES.map((name) => `${group}/${name}`),
    ) as number[][][] | null
    const kpoint_data = read_first_dataset(h5_file, [
      ...KPOINT_COORD_NAMES.map((name) => `${group}/${name}`),
      ...coord_fallbacks,
    ]) as number[][] | null
    if (!Array.isArray(eigenvalues) || !Array.isArray(kpoint_data)) continue

    // eigenvalues shape: (n_spin, n_kpoints, n_bands)
    const n_kpoints = kpoint_data.length
    const spin_up = eigenvalues[0]
    if (!Array.isArray(spin_up) || spin_up.length !== n_kpoints || n_kpoints === 0) continue
    const n_bands = spin_up[0]?.length ?? 0
    if (n_bands === 0) continue

    // [n_kpoints][n_bands] -> [n_bands][n_kpoints] as the spectral components expect
    const transpose = (spin_eigs: number[][], width = n_bands): number[][] =>
      Array.from({ length: width }, (_, band_idx) =>
        spin_eigs.map((kpt_eigs) => kpt_eigs[band_idx]),
      )
    const bands = transpose(spin_up)
    const spin_down = eigenvalues[1]
    const spin_down_bands =
      Array.isArray(spin_down) && spin_down.length === n_kpoints
        ? transpose(spin_down)
        : undefined
    // Occupations (FERWE, 0..1) decide the band gap when E_F from the SCF mesh misses a
    // band-path VBM. They are transposed on their OWN shape, so any mismatch with the
    // eigenvalue grid (an extra band, a non-2D spin: empty) reaches electronic_band_gap, whose
    // error Bands shows over the still-plotted bands, instead of being cut to a plausible table.
    const fermiweights = read_dataset(h5_file, `${group}/fermiweights`) as unknown[] | null
    const transpose_weights = (spin: unknown): number[][] =>
      Array.isArray(spin) && spin.every((kpt): kpt is number[] => Array.isArray(kpt))
        ? transpose(spin, Math.max(0, ...spin.map((kpt) => kpt.length)))
        : []

    const recip_lattice = band_recip_lattice(read_lattice(h5_file))
    const kpoint_labels = to_string_array(
      read_first_dataset(h5_file, [`${group}/kpoints_labels`, `${input}/labels_kpoints`]),
    )
    const in_line_mode = is_line_mode(read_dataset(h5_file, `${input}/mode`))
    // unlabelled points split into segments only in line mode: elsewhere number_kpoints is a
    // mesh setting (automatic mode's length), not points per segment
    const line_mode =
      kpoint_labels || in_line_mode
        ? line_mode_labels(
            kpoint_labels,
            to_scalar_number(read_dataset(h5_file, `${input}/number_kpoints`)),
            n_kpoints,
          )
        : null
    // An SCF mesh (Gamma/Monkhorst/automatic mode) is no band path: drawing its eigenvalues
    // along a fake "path" branch looks like a band structure but is not one
    if (needs_line_mode && !line_mode && !in_line_mode) continue
    const labels = line_mode?.labels ?? null

    const distance: number[] = []
    const qpoints: QPoint[] = []
    let path_length = 0
    let prev_cart: Vec3 | null = null
    const labels_dict: Record<string, Vec3> = {}
    // Keep the existing fractional-distance scale for cell-less band paths, without
    // presenting the placeholder as a physical lattice to the Brillouin zone viewer.
    const frac_to_cart = create_frac_to_cart(
      recip_lattice ?? [
        [2 * Math.PI, 0, 0],
        [0, 2 * Math.PI, 0],
        [0, 0, 2 * Math.PI],
      ],
    )
    for (const [kpt_idx, kpt] of kpoint_data.entries()) {
      const frac = [kpt[0] ?? 0, kpt[1] ?? 0, kpt[2] ?? 0] as Vec3
      const cart = frac_to_cart(frac)
      // A line-mode segment start is a boundary, not path: zero length at a junction (X, X)
      // and, as pymatgen has it, no length across a jump (U|K) either
      const segment_start = line_mode !== null && kpt_idx % line_mode.per_segment === 0
      if (prev_cart && !segment_start) path_length += euclidean_dist(cart, prev_cart)
      prev_cart = cart
      distance.push(path_length)
      const label = labels?.[kpt_idx] ?? null
      qpoints.push({ label, frac_coords: frac })
      if (label) labels_dict[label] = frac
    }

    // One branch per line-mode segment, else a single whole-path branch
    const branches: Branch[] = []
    if (line_mode) {
      for (let start = 0; start < n_kpoints; start += line_mode.per_segment) {
        const end = start + line_mode.per_segment - 1
        branches.push({
          start_index: start,
          end_index: end,
          name: `${qpoints[start]?.label ?? `?`}-${qpoints[end]?.label ?? `?`}`,
        })
      }
    } else branches.push({ start_index: 0, end_index: n_kpoints - 1, name: `path` })

    const efermi = dos?.efermi
    return {
      type: `electronic`,
      qpoints,
      recip_lattice,
      branches,
      distance,
      bands,
      ...(spin_down_bands ? { spin_down_bands } : {}),
      ...(fermiweights ? { occupations: transpose_weights(fermiweights[0]) } : {}),
      ...(fermiweights?.[1] !== undefined
        ? { spin_down_occupations: transpose_weights(fermiweights[1]) }
        : {}),
      nb_bands: n_bands,
      labels_dict,
      ...(efermi !== undefined ? { efermi } : {}),
    }
  }
  return null
}

// Bundle DOS + bands; null when the file carries neither (so callers can keep
// their "no structure data" error for files with nothing to show).
export const read_vaspout_electronic = (
  h5_file: h5wasm.File,
): VaspoutElectronicData | null => {
  const dos = read_vaspout_dos(h5_file)
  const bands = read_vaspout_bands(h5_file, dos)
  return dos || bands ? { dos, bands } : null
}
