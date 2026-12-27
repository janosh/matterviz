import type { Pseudopotential } from './parse.ts'

export * from './parse.ts'
export * from './potcar.ts'
export * from './sources.ts'
export * from './radial.ts'
export type { EnergyUnit } from './curves.ts'
export { default as PseudopotentialViewer } from './PseudopotentialViewer.svelte'

// What a library like PseudoDojo publishes on a potential's convergence and accuracy
export interface PseudopotentialTests {
  cutoffs?: Record<`low` | `normal` | `high`, number> // suggested wavefunction cutoffs in Ry
  // Difference to all-electron energy-volume curves (delta gauge) in meV per atom, and the
  // same as if all elements were equally stiff and large
  delta?: number
  delta_norm?: number
  lattice_error?: number // % from the all-electron fcc and bcc lattice constants
}
export interface PseudopotentialEntry {
  label: string
  id?: string // kept on pins, e.g. to name them in a link
  text?: string // of its file, by which the viewer knows the same one dropped again
  data: Pseudopotential
  tests?: PseudopotentialTests
}
// What the viewer's radial plot shows
export type PseudopotentialView = `orbitals` | `projectors` | `local` | `density` | `cutoff`
