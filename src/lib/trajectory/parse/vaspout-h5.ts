// Parser for VASP 6.x HDF5 output (vaspout.h5, written with LH5=.TRUE.).
// Reads the ionic-relaxation trajectory from intermediate/ion_dynamics (with
// per-frame energy/forces so convergence plots come for free) and falls back
// to the final structure in results/positions for static (NSW=0) runs, whose
// SCF steps become pseudo-frames when there are at least two.
//
// Tolerates files from incomplete/running calculations: datasets flushed
// mid-write may disagree on step counts (e.g. 5 energies but 4 position
// frames), so frame count is the minimum over required datasets and per-step
// reads never index past any dataset's end.
//
// Electronic results (results/electron_dos, results/electron_eigenvalues*)
// are read by ./vaspout-electronic.ts; trajectories attach only the DOS as
// metadata.electronic;
// vaspwave.h5 charge density is handled by isosurface/parse-vaspwave.ts.
//
// Schema reference: py4vasp's VASP 6.x schema definitions.
import { is_finite_number } from '#lib/utils.ts'
import { EV_PER_A3_TO_GPA } from '#lib/constants.ts'
import { create_frac_to_cart, det_3x3, type Vec3 } from '#lib/math.ts'
import type * as h5wasm from 'h5wasm'
import { mat3x3_from_rows } from '#lib/structure/parsers/shared.ts'
import {
  compute_force_stats,
  checked_site_forces,
  create_trajectory_frame,
  expand_ion_types,
} from '#lib/trajectory/helpers.ts'
import type { TrajectoryFrame } from '#lib/trajectory/index.ts'
import {
  is_hdf5_group,
  read_dataset,
  scale_matrix,
  squeeze_leading_axis,
  to_finite_number,
  to_number_array,
  to_scalar_number,
  to_string_array,
} from './h5-utils.ts'
import type { ParsedTrajectory, WarnFn } from './shared.ts'
import type { VaspoutElectronicData } from './vaspout-electronic.ts'
import { read_vaspout_dos, read_vaspout_electronic } from './vaspout-electronic.ts'

// A vaspout.h5 with renderable electronic results but no (complete) structure: not a
// trajectory at all, so open_trajectory throws this and the file viewer routes the
// results to the DOS/bands components.
export class VaspoutElectronicOnlyError extends Error {
  constructor(
    readonly electronic: VaspoutElectronicData,
    readonly missing: string,
  ) {
    super(`vaspout.h5 has no structure data (missing ${missing}); electronic results only`)
    this.name = 'VaspoutElectronicOnlyError'
  }
}

const FORMAT = `vaspout.h5`
const FINAL_ION_TYPES = `results/positions/ion_types`
const FINAL_ION_COUNTS = `results/positions/number_ion_types`
const FINAL_LATTICE = `results/positions/lattice_vectors`
const FINAL_POSITIONS = `results/positions/position_ions`
const FINAL_SCALE = `results/positions/scale`
const TRAJ_SCALE = `intermediate/ion_dynamics/scale`
const TRAJ_LATTICE = `intermediate/ion_dynamics/lattice_vectors`
const TRAJ_POSITIONS = `intermediate/ion_dynamics/position_ions`
const TRAJ_FORCES = `intermediate/ion_dynamics/forces`
const ENERGY_VALUES = `intermediate/ion_dynamics/energies`
const ENERGY_LABELS = `intermediate/ion_dynamics/energies_tags`
const OSZICAR_ROWS = `intermediate/ion_dynamics/oszicar`
const OSZICAR_LABELS = `intermediate/ion_dynamics/oszicar_label`
const ELECTRONIC_STEP_ENERGIES = `intermediate/electronic_steps/energies`
const INCAR_POTIM = `input/incar/POTIM`
const INCAR_IBRION = `input/incar/IBRION`
const INCAR_PSTRESS = `input/incar/PSTRESS`

// vaspout.h5 root groups per the VASP 6.x schema. torch-sim files use flat
// dataset names (positions/atomic_numbers/...) and never these groups.
export const is_vaspout_h5_file = (h5_file: h5wasm.File): boolean =>
  [`results`, `intermediate`].some((name) => is_hdf5_group(h5_file.get(name))) &&
  [`input`, `version`, `results`, `intermediate`].filter((name) =>
    is_hdf5_group(h5_file.get(name)),
  ).length >= 2

// VASP writes several energy kinds per step; energies_tags names the columns.
// Prefer the free energy (TOTEN), then energy(sigma->0), then column 0.
const pick_energy_column = (tags: string[] | null): { idx: number; tag: string | null } => {
  if (!tags) return { idx: 0, tag: null }
  for (const needle of [`TOTEN`, `sigma->0`]) {
    const idx = tags.findIndex((tag) => tag.includes(needle))
    if (idx !== -1) return { idx, tag: tags[idx] }
  }
  return { idx: 0, tag: tags[0] ?? null }
}

// Per-SCF-step convergence data for one ionic step, from VASP's OSZICAR
// mirror in vaspout.h5. rms is the density residual, charge_rms the charge
// density residual (OSZICAR's rms(c) column — the "how converged is the
// charge density" signal).
interface ScfIonicStep {
  energies: number[]
  energy_deltas: (number | null)[]
  rms: (number | null)[]
  charge_rms: (number | null)[]
}

// OSZICAR rows are [total_scf_rows, n_cols] with oszicar_label naming columns
// (N, E, dE, d eps, ncg, rms, rms(c)). The N counter resets to 1 at each new
// ionic step, which is how rows group into ionic steps.
const read_oszicar_history = (h5_file: h5wasm.File): ScfIonicStep[] | null => {
  const rows = read_dataset(h5_file, OSZICAR_ROWS) as number[][] | null
  const labels = to_string_array(read_dataset(h5_file, OSZICAR_LABELS))
  if (!rows || !labels) return null
  const col = (name: string) => labels.findIndex((label) => label.trim() === name)
  const [n_col, energy_col] = [col(`N`), col(`E`)]
  if (n_col < 0 || energy_col < 0) return null
  const [delta_col, rms_col, charge_rms_col] = [col(`dE`), col(`rms`), col(`rms(c)`)]

  const ionic_steps: ScfIonicStep[] = []
  let current: ScfIonicStep | null = null
  let previous_scf_counter = Infinity
  for (const row of rows) {
    const scf_counter = row[n_col]
    const energy = to_finite_number(row[energy_col])
    if (energy === null || !Number.isFinite(scf_counter)) return null
    if (scf_counter <= previous_scf_counter || !current) {
      current = { energies: [], energy_deltas: [], rms: [], charge_rms: [] }
      ionic_steps.push(current)
    }
    current.energies.push(energy)
    current.energy_deltas.push(delta_col >= 0 ? to_finite_number(row[delta_col]) : null)
    current.rms.push(rms_col >= 0 ? to_finite_number(row[rms_col]) : null)
    current.charge_rms.push(charge_rms_col >= 0 ? to_finite_number(row[charge_rms_col]) : null)
    previous_scf_counter = scf_counter
  }
  return ionic_steps.length > 0 ? ionic_steps : null
}

// Fallback when the OSZICAR mirror is absent: the explicit per-ionic-step SCF
// energy dataset (shape [n_ionic, n_scf]); deltas derived from consecutive
// energies, no density residuals available.
const read_electronic_step_history = (h5_file: h5wasm.File): ScfIonicStep[] | null => {
  const rows = read_dataset(h5_file, ELECTRONIC_STEP_ENERGIES) as number[][] | null
  if (!rows) return null
  const ionic_steps = rows
    .map((row) => {
      const energies = (Array.isArray(row) ? row : [row]).filter((val): val is number =>
        is_finite_number(val),
      )
      return {
        energies,
        energy_deltas: energies.map((energy, idx) =>
          idx > 0 ? energy - energies[idx - 1] : null,
        ),
        rms: energies.map(() => null),
        charge_rms: energies.map(() => null),
      }
    })
    .filter((step) => step.energies.length > 0)
  return ionic_steps.length > 0 ? ionic_steps : null
}

const read_scf_history = (h5_file: h5wasm.File): ScfIonicStep[] | null =>
  read_oszicar_history(h5_file) ?? read_electronic_step_history(h5_file)

// Convergence fields (|dE|, density residuals) for one SCF step; negative idx
// counts from the end (-1 = final step). Shared by the per-frame summary below
// and the SCF pseudo-frame expansion for single-point runs.
const scf_step_metadata = (scf: ScfIonicStep, idx: number): Record<string, number> => {
  const metadata: Record<string, number> = {}
  const delta = scf.energy_deltas.at(idx)
  if (delta != null) metadata.scf_energy_delta = Math.abs(delta)
  const rms = scf.rms.at(idx)
  if (rms != null) metadata.scf_rms = rms
  const charge_rms = scf.charge_rms.at(idx)
  if (charge_rms != null) metadata.scf_charge_rms = charge_rms
  return metadata
}

// Final-SCF-step summary attached to each ionic frame so relax trajectories
// plot SCF effort/residuals alongside energy and force_max.
const scf_frame_metadata = (scf: ScfIonicStep | undefined): Record<string, number> => {
  if (!scf || scf.energies.length === 0) return {}
  const metadata: Record<string, number> = {
    n_scf_steps: scf.energies.length,
    ...scf_step_metadata(scf, -1),
  }
  // interrupted writers can drop the final dE entry: derive it from the last two energies
  if (!(`scf_energy_delta` in metadata) && scf.energies.length >= 2) {
    metadata.scf_energy_delta = Math.abs(
      (scf.energies.at(-1) as number) - (scf.energies.at(-2) as number),
    )
  }
  return metadata
}

// Bands/DOS-only outputs (e.g. phelel band-path files) carry no (complete)
// structure datasets but still have renderable electronic results. Files with
// neither structure nor electronic data throw a plain error.
const electronic_only_error = (h5_file: h5wasm.File, missing: string): Error => {
  const electronic = read_vaspout_electronic(h5_file)
  if (!electronic) {
    return new Error(
      `vaspout.h5 file has no structure data (missing ${missing}) — ` +
        `and no electron_dos/electron_eigenvalues results either`,
    )
  }
  return new VaspoutElectronicOnlyError(electronic, missing)
}

export function parse_vaspout_h5_file(h5_file: h5wasm.File, warn: WarnFn): ParsedTrajectory {
  const ion_types = to_string_array(read_dataset(h5_file, FINAL_ION_TYPES))
  const ion_counts = to_number_array(read_dataset(h5_file, FINAL_ION_COUNTS))
  if (!ion_types || !ion_counts) {
    throw electronic_only_error(h5_file, `${FINAL_ION_TYPES} / ${FINAL_ION_COUNTS}`)
  }
  // expand_ion_types throws on length mismatch and unknown symbols (fail loudly)
  const elements = expand_ion_types(ion_types, ion_counts)

  // POSCAR-style universal scaling factor; scalar in real files, but some
  // writers store it as a 1-element array. Intermediate ion-dynamics frames
  // carry their own scale (py4vasp's trajectory Cell reads
  // intermediate/ion_dynamics/scale), distinct from the final-structure scale.
  const scale = to_scalar_number(read_dataset(h5_file, FINAL_SCALE)) ?? 1
  const traj_scale = to_scalar_number(read_dataset(h5_file, TRAJ_SCALE)) ?? scale
  const pstress_kbar = to_scalar_number(read_dataset(h5_file, INCAR_PSTRESS)) ?? 0

  // Checked against the whole-dataset budget: the only reads here big enough to hang the tab
  const read_bounded = (path: string) => read_dataset(h5_file, path, FORMAT)
  const traj_positions = read_bounded(TRAJ_POSITIONS) as number[][][] | null
  const traj_lattices = read_bounded(TRAJ_LATTICE) as number[][][] | null
  const traj_forces = read_bounded(TRAJ_FORCES) as number[][][] | null
  const energies = read_dataset(h5_file, ENERGY_VALUES) as number[][] | null
  const energy_tags = to_string_array(read_dataset(h5_file, ENERGY_LABELS))
  const { idx: energy_col, tag: energy_tag } = pick_energy_column(energy_tags)
  const scf_history = read_scf_history(h5_file)

  const frames: TrajectoryFrame[] = []
  let dropped_steps = 0

  // Shared frame assembly for the per-step trajectory path and the
  // final-structure fallback: validate + scale the lattice, convert fractional
  // positions to Cartesian, attach volume/SCF/energy (and optional forces).
  const build_frame = (
    lattice_data: unknown,
    frac_positions: number[][],
    step: number,
    scf: ScfIonicStep | undefined,
    raw_energy: unknown,
    forces: unknown,
    frame_scale: number, // traj_scale for ion-dynamics steps, scale for the final structure
  ) => {
    const lattice = scale_matrix(mat3x3_from_rows(lattice_data, `lattice matrix`), frame_scale)
    const frac_to_cart = create_frac_to_cart(lattice)
    const positions = frac_positions.map((frac) => frac_to_cart(frac as Vec3))
    const metadata: Record<string, unknown> = { ...scf_frame_metadata(scf) }
    const energy = to_finite_number(raw_energy)
    if (energy !== null) {
      // With PSTRESS set, the TOTEN column holds the enthalpy F + PV; `energy` is F, as
      // the OUTCAR and vasprun readers report it (PSTRESS in kB, 10 kB = 1 GPa)
      const pv = ((pstress_kbar / 10) * Math.abs(det_3x3(lattice))) / EV_PER_A3_TO_GPA
      metadata.energy = energy - pv
      if (pv !== 0) metadata.enthalpy = energy
    }
    // Per-atom vectors on the sites, like every other parser; only the statistics are metadata
    const site_forces = checked_site_forces(
      forces,
      positions.length,
      `vaspout.h5 forces of ionic step ${step}`,
      warn,
    )
    if (site_forces) Object.assign(metadata, compute_force_stats(site_forces))
    return create_trajectory_frame(
      positions,
      elements,
      lattice,
      [true, true, true],
      step,
      metadata,
      site_forces?.map((force) => ({ force })),
      warn,
    )
  }

  if (traj_positions && traj_lattices) {
    // A torn file's datasets may disagree on step count; never index past the
    // shortest required one (forces/energies are optional per step).
    const n_steps = Math.min(traj_positions.length, traj_lattices.length)
    for (let step = 0; step < n_steps; step++) {
      try {
        frames.push(
          build_frame(
            traj_lattices[step],
            traj_positions[step],
            // ionic steps count from 1, as VASP and the OUTCAR/vasprun/XDATCAR readers number
            // them; from 0 the same run's time axis (step × POTIM) sat one step earlier
            step + 1,
            scf_history?.[step],
            energies?.[step]?.[energy_col],
            traj_forces?.[step],
            traj_scale,
          ),
        )
      } catch (error) {
        // Torn final step: keep the frames parsed so far and say what was lost.
        dropped_steps = n_steps - step
        warn(
          `Dropping ${dropped_steps} torn vaspout.h5 ionic step(s) from ${TRAJ_POSITIONS} starting at step ${step + 1}`,
          error,
        )
        break
      }
    }
  }

  // Static (NSW=0) runs have no intermediate/ion_dynamics group at all; fall
  // back to the final structure so the file still opens as a 1-frame view.
  if (frames.length === 0) {
    const final_lattice_data = squeeze_leading_axis(read_bounded(FINAL_LATTICE))
    const final_positions_data = squeeze_leading_axis(read_bounded(FINAL_POSITIONS)) as
      | number[][]
      | null
    if (!final_lattice_data || !final_positions_data) {
      // Ion species exist but geometry is missing/torn — a bands/DOS-only
      // file can still render its electronic results.
      throw electronic_only_error(h5_file, `${TRAJ_POSITIONS} / ${FINAL_POSITIONS}`)
    }
    try {
      frames.push(
        build_frame(
          final_lattice_data,
          final_positions_data,
          1,
          scf_history?.at(-1),
          energies?.at(-1)?.[energy_col],
          undefined,
          scale,
        ),
      )
    } catch {
      // Geometry datasets present but malformed (file torn mid-write): same
      // electronic-only fallback as when they're missing entirely.
      throw electronic_only_error(h5_file, `${FINAL_LATTICE} / ${FINAL_POSITIONS}`)
    }
  }

  // Static/single-point runs (one ionic step) get their SCF electronic steps
  // expanded into pseudo-frames: the structure stays fixed while energy, |dE|,
  // and the density residuals (incl. OSZICAR's rms(c) charge-density residual)
  // plot per SCF step — the convergence view that matters when watching a
  // running static job. Multi-point plots need >=2 frames, so this also makes
  // single-point files plottable at all.
  let frames_are_scf_steps = false
  const only_scf = scf_history?.length === 1 ? scf_history[0] : null
  if (frames.length === 1 && only_scf && only_scf.energies.length >= 2) {
    const base_frame = frames[0]
    frames.length = 0
    for (const [scf_idx, scf_energy] of only_scf.energies.entries()) {
      const metadata: Record<string, unknown> = {
        energy: scf_energy,
        volume: base_frame.metadata?.volume,
        ...scf_step_metadata(only_scf, scf_idx),
      }
      frames.push({ structure: base_frame.structure, step: scf_idx, metadata })
    }
    frames_are_scf_steps = true
  }

  // Trajectory views only ever render the DOS panel, so skip reading the
  // (potentially large) eigenvalue arrays here — bands are read only on the
  // electronic-only paths above, which are the sole consumers.
  const dos = read_vaspout_dos(h5_file)

  // POTIM is the MD time step in fs only for IBRION=0 (VASP's default whenever NSW>0); for
  // relaxations (IBRION=1/2/3) it scales the ionic step and carries no time.
  const potim = to_scalar_number(read_dataset(h5_file, INCAR_POTIM))
  const ibrion = to_scalar_number(read_dataset(h5_file, INCAR_IBRION))
  const is_md_run = ibrion === null || ibrion === 0

  return {
    format: `vaspout-h5`,
    frames,
    ...(potim !== null && potim > 0 && is_md_run && !frames_are_scf_steps
      ? { time_step: { value: potim, unit: `fs` } }
      : {}),
    metadata: {
      ...(energy_tag ? { energy_tag } : {}),
      ...(dropped_steps > 0 ? { dropped_steps } : {}),
      ...(frames_are_scf_steps ? { frames_are_scf_steps: true } : {}),
      ...(dos ? { electronic: { dos, bands: null } } : {}),
    },
  }
}
