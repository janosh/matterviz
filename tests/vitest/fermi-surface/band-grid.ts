import type { BandEnergyGrid, BandGridData } from '#lib/fermi-surface/types.ts'
import { flatten_grid } from '#lib/isosurface/grid.ts'
import type { Vec3 } from '#lib/math.ts'
import { IDENTITY_MATRIX3, make_grid } from '../test-fixtures.ts'

// Flat z-fastest band grid from a per-index function
export const make_band_grid = (
  dims: Vec3,
  energy: (idx_x: number, idx_y: number, idx_z: number) => number,
): BandEnergyGrid => flatten_grid(make_grid(...dims, energy))

// BandGridData around [spin][band] energy grids, by default in eV on a unit cubic k-lattice with
// E_F = 0
export const make_band_grid_data = (
  energies: BandEnergyGrid[][],
  overrides: Partial<BandGridData> = {},
): BandGridData => ({
  energies,
  k_grid: energies[0][0].dims,
  k_lattice: IDENTITY_MATRIX3,
  fermi_energy: 0,
  energy_unit: `eV`,
  n_bands: energies[0].length,
  n_spins: energies.length,
  ...overrides,
})
