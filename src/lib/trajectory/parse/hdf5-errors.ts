// Errors the HDF5 trajectory parsers throw for callers to tell apart, kept apart from the
// parsers so an `instanceof` check doesn't load them (open.ts imports those on demand)
import type { VaspoutElectronicData } from './vaspout-electronic.ts'

// The file holds several trajectories and the caller gave no `hdf5_group_path`; the file
// viewer maps this to its group picker.
export class Hdf5GroupSelectionRequiredError extends Error {
  constructor(
    readonly groups: string[],
    message = `Ambiguous HDF5 trajectory: positions and atomic numbers occur together in ${groups.join(`, `)}`,
  ) {
    super(message)
    this.name = 'Hdf5GroupSelectionRequiredError'
  }
}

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
