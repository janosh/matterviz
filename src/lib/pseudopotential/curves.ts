// The radial plot under the 3D panes: axes, curves and marked radii or cutoffs of each view
import type { AxisConfig, DataSeries, RefLine } from '#lib/plot/index.ts'
import { EV_PER_ENERGY_UNIT } from '#lib/spectral/frequency-units.ts'
import { format_num } from 'svelte-widgets/format'
import { channels_of } from './compare.ts'
import type { PseudopotentialEntry, PseudopotentialView } from './index.ts'
import type { RadialChannel } from './parse.ts'
import {
  LENGTH_UNITS,
  type LengthUnit,
  missed_kinetic_energy,
  resample_radial,
} from './radial.ts'

export const ENERGY_UNITS = { eV: EV_PER_ENERGY_UNIT.Ry, Ry: 1 } as const // per Rydberg
export type EnergyUnit = keyof typeof ENERGY_UNITS
export type Units = { length_unit: LengthUnit; energy_unit: EnergyUnit }
// A pseudopotential on display, with its function that is compared in 3D
export type Pane = PseudopotentialEntry & { color: string; shown?: RadialChannel }

export const VIEW_LABELS: Record<PseudopotentialView, string> = {
  orbitals: `Orbitals`,
  projectors: `Projectors`,
  local: `Local potential`,
  density: `Density`,
  cutoff: `Cutoff convergence`,
}

// Axes of a view, and `y_scale` from the units of the parsed tables, or from meV in the cutoff
// view, to those of the y-axis
export function plot_axes(
  view: PseudopotentialView,
  { length_unit, energy_unit }: Units,
  r_max: number, // Bohr
): { x_axis: AxisConfig; y_axis: AxisConfig; y_scale: number } {
  const per_bohr = LENGTH_UNITS[length_unit]
  const per_rydberg = ENERGY_UNITS[energy_unit]
  if (view === `cutoff`) {
    return {
      x_axis: {
        label: `Plane-wave cutoff (${energy_unit})`,
        description: `Highest kinetic energy of the plane waves a calculation uses. A higher cutoff is more accurate but costs more.`,
      },
      y_axis: {
        label: `Missed kinetic energy (m${energy_unit})`,
        description: `Kinetic energy a calculation leaves out by using no plane waves above the cutoff, per orbital (UPF files) or for the whole atom (POTCAR). Lower is better converged.`,
        scale_type: `log`,
        format: `~g`,
      },
      y_scale: per_rydberg / ENERGY_UNITS.eV,
    }
  }
  const y_axes = {
    orbitals: {
      label: `r·φ(r) (${length_unit}<sup>−½</sup>)`,
      description: `Radial part φ of each orbital times the distance r. Beyond the core radius, its square is the chance per length of finding the electron at that distance.`,
    },
    projectors: {
      label: `r·β(r) (${length_unit}<sup>−½</sup>)`,
      description: `Radial part β of each projector times the distance r. Projectors pick out the s, p, d or f part of a wavefunction near the nucleus, so that each can feel its own potential.`,
    },
    local: {
      label: `V<sub>loc</sub>(r) (${energy_unit})`,
      description: `Potential energy of a valence electron at each distance, in the part of the pseudopotential that acts on all orbitals alike.`,
    },
    density: {
      label: `4πr²ρ(r) (e/${length_unit})`,
      description: `Valence electrons per length at each distance: the density ρ times the area of a sphere of radius r. The area under the curve is the number of electrons.`,
    },
  }
  const amplitude = per_bohr ** -0.5
  const y_scales = {
    orbitals: amplitude,
    projectors: amplitude,
    local: per_rydberg,
    density: 1 / per_bohr,
  }
  return {
    x_axis: {
      label: `r (${length_unit})`,
      description: `Distance from the nucleus`,
      range: [0, r_max * per_bohr],
    },
    y_axis: y_axes[view],
    y_scale: y_scales[view],
  }
}

const DASHES = [undefined, `6 4`, `2 3`, `8 3 2 3`, `12 3`, `8 3 2 3 2 3`]
const CUTOFFS = Array.from({ length: 59 }, (_, idx) => 5 + 2.5 * idx) // Ry
// Several ms per orbital, and the same in every unit
const missed_energies = new WeakMap<RadialChannel, number[]>()
const missed_at_cutoffs = (radii: Float64Array, orbital: RadialChannel): number[] => {
  const known = missed_energies.get(orbital) ?? missed_kinetic_energy(radii, orbital, CUTOFFS)
  missed_energies.set(orbital, known)
  return known
}

// `curve` is what a line shows of its file, e.g. `2S`, and sets its dashes
export type RadialSeries = DataSeries & { curve?: string }

export function radial_series(
  panes: Pane[],
  view: PseudopotentialView,
  { units, r_max, all_electron }: { units: Units; r_max: number; all_electron: boolean },
): RadialSeries[] {
  const { y_scale } = plot_axes(view, units, r_max)
  const per_bohr = LENGTH_UNITS[units.length_unit]
  const per_rydberg = ENERGY_UNITS[units.energy_unit]
  const curves: string[] = []
  const dash_of = (curve: string) => {
    if (!curves.includes(curve)) curves.push(curve)
    return DASHES[curves.indexOf(curve) % DASHES.length]
  }
  const series = panes.flatMap(({ data, label, color, shown }): RadialSeries[] => {
    const line = (
      curve: string,
      x: number[],
      y: ArrayLike<number>,
      is_true = false, // an all-electron orbital
    ): RadialSeries => {
      const name = `${label} ${curve}${is_true ? ` all-electron` : ``}`
      return {
        x,
        y: Array.from(y),
        curve,
        id: name,
        label: name,
        legend_id: label,
        legend_label: label,
        markers: `line`,
        line_style: { color, width: is_true ? 1 : 2, dash: dash_of(curve) },
      }
    }
    const radial = (curve: string, values: Float64Array, is_true = false) => {
      // all-electron orbitals wiggle quickly near the nucleus
      const uniform = resample_radial(data.radii, values, r_max, is_true ? 0.005 : 0.02)
      const table_end = Math.floor(data.radii[values.length - 1] / uniform.step) + 1
      const y = uniform.values.subarray(0, table_end).map((value) => value * y_scale)
      const x = Array.from(y, (_, idx) => idx * uniform.step * per_bohr)
      return line(curve, x, y, is_true)
    }
    if (view === `orbitals`) {
      return data.orbitals.flatMap((orbital) => [
        radial(orbital.label, orbital.values),
        ...(all_electron && orbital.all_electron
          ? [radial(orbital.label, orbital.all_electron, true)]
          : []),
      ])
    }
    if (view === `projectors`) {
      return channels_of(data, view)
        .filter(({ l }) => l === shown?.l)
        .map((projector) => radial(projector.label, projector.values))
    }
    if (view === `local`) return [radial(`V<sub>loc</sub>`, data.local)]
    if (view === `density`) {
      const { core_density, radii } = data
      const core = core_density?.map((density, idx) => 4 * Math.PI * radii[idx] ** 2 * density)
      return [
        radial(`valence`, data.valence_density),
        ...(core ? [radial(`core correction`, core)] : []),
      ]
    }
    const convergence = data.cutoff_errors
      ? [{ name: `whole atom`, ...data.cutoff_errors }]
      : data.orbitals.map((orbital) => ({
          name: orbital.label,
          cutoffs: CUTOFFS,
          errors: missed_at_cutoffs(data.radii, orbital),
        }))
    return convergence.map(({ name, cutoffs, errors }) => {
      // log axis: the tables of VASP end in zeros
      const kept = errors.flatMap((error, row) => (error > 0 ? [row] : []))
      const x = kept.map((row) => cutoffs[row] * per_rydberg)
      return line(
        name,
        x,
        kept.map((row) => errors[row] * y_scale),
      )
    })
  })
  if (view !== `local`) return series
  // The bare ions' potentials, which every local potential follows outside its core
  const depth = 1.5 * Math.max(...panes.map(({ data }) => Math.abs(data.local[0])))
  for (const charge of new Set(panes.map(({ data }) => data.z_valence))) {
    const start = (2 * charge) / depth
    const x = Array.from({ length: 200 }, (_, idx) => start * (r_max / start) ** (idx / 199))
    series.push({
      x: x.map((radius) => radius * per_bohr),
      y: x.map((radius) => (-2 * charge * per_rydberg) / radius),
      label: `bare ${charge}+ ion`,
      markers: `line`,
      line_style: { color: `gray`, width: 1.5, dash: `2 3` },
    })
  }
  return series
}

// Core radius of each shown function, or the cutoff its file suggests, one line for all files
// that share it. The labels sit right of their lines, if there is room, clear of most curves.
// Lines are close together, so each label is below that of the next line right, which its
// background covers.
export function marked_lines(
  panes: Pane[],
  view: PseudopotentialView,
  { length_unit, energy_unit }: Units,
): RefLine[] {
  if (view === `density` || view === `local`) return []
  const is_cutoff = view === `cutoff`
  const kind = is_cutoff ? `suggested` : `r<sub>core</sub>`
  const unit = is_cutoff ? energy_unit : length_unit
  const marks = panes.flatMap(({ data, tests, shown, color, label }) => {
    const at = is_cutoff ? (tests?.cutoffs?.normal ?? data.wfc_cutoff) : shown?.cutoff_radius
    const scale = is_cutoff ? ENERGY_UNITS[energy_unit] : LENGTH_UNITS[length_unit]
    return at === undefined ? [] : [{ at: at * scale, color, label }]
  })
  // a label right of a line near the plot's edge would be cut off on phones
  const max_right = is_cutoff
    ? 0.75 * CUTOFFS[CUTOFFS.length - 1] * ENERGY_UNITS[energy_unit]
    : Infinity
  const by_value = Map.groupBy(marks, ({ at }) => format_num(at, is_cutoff ? `.3~r` : `.3~g`))
  let n_rows = 0 // of the labels so far
  return [...by_value]
    .toSorted(([, [first]], [, [second]]) => second.at - first.at)
    .map(([value, files], idx): RefLine => {
      const [{ at, label }] = files
      const color = files.length > 1 ? `var(--text-color, currentColor)` : files[0].color
      // more than three names would cover the plot, the legend has their colors
      const name = `${idx === 0 ? `${kind} = ` : ``}${value} ${unit}`
      const count = files.length > 1 ? ` (${files.length} files)` : ``
      const rows =
        marks.length > 3 ? [`${name}${count}`] : [...files.map((file) => file.label), kind]
      const offset = { y: 18 * n_rows + 9 * rows.length - 2 } // of the label's center
      n_rows += rows.length
      const background = `color-mix(in srgb, var(--page-bg, light-dark(white, black)) 80%, transparent)`
      const text = rows.join(`\n`)
      const side = at > max_right ? `left` : `right`
      return {
        type: `vertical`,
        x: at,
        id: label,
        z_index: `below-points`, // above the curves, so labels stay readable
        style: { color, width: 1, dash: `4 4` },
        annotation: { text, color, position: `end`, side, offset, background },
      }
    })
}
