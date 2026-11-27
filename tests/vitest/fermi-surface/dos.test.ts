// band_grid_dos: Gaussian-broadened DOS of a band grid's bands over its unique k-points
import { band_grid_dos, DOS_SIGMA_SPAN_FRACTION } from '#lib/fermi-surface/dos.ts'
import { parse_fermi_file, with_energy_unit } from '#lib/fermi-surface/parse.ts'
import type { BandEnergyGrid, BandGridData } from '#lib/fermi-surface/types.ts'
import type { Vec3 } from '#lib/math.ts'
import { dos_density_label, spectral_value_label } from '#lib/spectral/frequency-units.ts'
import { describe, expect, test } from 'vite-plus/test'
import { IDENTITY_MATRIX3, read_maybe_gz } from '../test-fixtures.ts'

// energy of grid point (ix, iy, iz), stored in `order`
const band = (
  dims: Vec3,
  energy: (ix: number, iy: number, iz: number) => number,
  order: BandEnergyGrid[`order`] = `z_fastest`,
): BandEnergyGrid => {
  const [nx, ny, nz] = dims
  const values = new Float64Array(nx * ny * nz)
  for (let ix = 0; ix < nx; ix++)
    for (let iy = 0; iy < ny; iy++)
      for (let iz = 0; iz < nz; iz++)
        values[order === `x_fastest` ? (iz * ny + iy) * nx + ix : (ix * ny + iy) * nz + iz] =
          energy(ix, iy, iz)
  return { values, dims, order }
}
const make_grid = (bands: BandEnergyGrid[][], periodic: boolean): BandGridData => ({
  energies: bands,
  k_grid: bands[0][0].dims,
  k_lattice: IDENTITY_MATRIX3,
  fermi_energy: 0.5,
  energy_unit: `eV`,
  n_bands: bands[0].length,
  n_spins: bands.length,
  periodic,
})
// trapezoid integral of the density over energy
const integral = (energies: number[], densities: number[]): number =>
  densities
    .slice(1)
    .reduce(
      (sum, density, idx) =>
        sum + 0.5 * (density + densities[idx]) * (energies[idx + 1] - energies[idx]),
      0,
    )
// Truncating the Gaussians at 5 sigma drops 5.7e-7 of their weight; the trapezoid rule on a
// Gaussian sampled at <= sigma/4 is exact to far below that, so 2e-6 bounds both
const WEIGHT_TOL = 2e-6

describe(`band_grid_dos`, () => {
  // a flat band is one unit-area Gaussian at its energy holding two electrons, or one in each
  // channel of a polarized grid
  test(`flat bands: unit-area Gaussians, two electrons per band or one per spin`, () => {
    const sigma = 0.2
    const flat = (energy: number) => band([2, 2, 2], () => energy)
    const dos = band_grid_dos(make_grid([[flat(1)]], true), { sigma })
    expect(Math.abs(integral(dos.energies, dos.densities) - 2)).toBeLessThan(WEIGHT_TOL)
    const peak_idx = dos.densities.indexOf(Math.max(...dos.densities))
    const step = dos.energies[1] - dos.energies[0]
    expect(Math.abs(dos.energies[peak_idx] - 1)).toBeLessThanOrEqual(step / 2)
    expect(dos.energies[0]).toBeCloseTo(1 - 5 * sigma, 12)
    expect(dos.energies.at(-1)).toBeCloseTo(1 + 5 * sigma, 12)
    expect(dos).toMatchObject({ type: `electronic`, efermi: 0.5 })
    expect(dos.spin_polarized).toBeUndefined()
    const polarized = band_grid_dos(make_grid([[flat(0)], [flat(1)]], true), { sigma })
    expect(polarized.spin_polarized).toBe(true)
    for (const densities of [polarized.densities, polarized.spin_down_densities ?? []]) {
      expect(Math.abs(integral(polarized.energies, densities) - 1)).toBeLessThan(WEIGHT_TOL)
    }
  })

  // the k = 1 planes of an endpoint-inclusive grid repeat k = 0, so a value only they hold
  // (50 eV here) must not count, whichever axis runs fastest in storage
  test.each([`z_fastest`, `x_fastest`] as const)(`%s endpoint grid skips copies`, (order) => {
    const dims: Vec3 = [3, 4, 2]
    const energy = (ix: number, iy: number, iz: number) =>
      ix === 2 || iy === 3 || iz === 1 ? 50 : ix + 0.1 * iy
    const dos = band_grid_dos(make_grid([[band(dims, energy, order)]], false), {
      sigma: 0.05,
      n_points: 2000,
    })
    expect(Math.max(...dos.energies)).toBeLessThan(2.3) // highest unique energy: 1 + 0.2
    expect(Math.abs(integral(dos.energies, dos.densities) - 2)).toBeLessThan(WEIGHT_TOL)
    // 2 x-planes x 3 y-rows x 1 z-layer = 6 unique points, energies 0, 0.1, 0.2, 1, 1.1, 1.2
    const below_half = dos.energies.findIndex((value) => value > 0.5)
    const lower = integral(
      dos.energies.slice(0, below_half),
      dos.densities.slice(0, below_half),
    )
    expect(Math.abs(lower - 1)).toBeLessThan(1e-3)
  })

  // the binned-and-convolved DOS against one Gaussian summed per k-point at every output
  // energy, on a dispersive two-band grid in both spin channels
  test(`matches the direct Gaussian sum`, () => {
    const sigma = 0.1
    const energy = (ix: number, iy: number, iz: number) =>
      Math.cos(ix) + 0.7 * Math.sin(2 * iy) - 0.3 * iz ** 1.5
    const bands = [band([7, 6, 5], energy), band([7, 6, 5], (...idx) => 2 + energy(...idx))]
    const grid = make_grid([bands, bands.toReversed()], true)
    const dos = band_grid_dos(grid, { sigma })
    const norm = 1 / (sigma * Math.sqrt(2 * Math.PI))
    const direct = dos.energies.map((at) => {
      let sum = 0
      for (const { values } of bands) {
        for (const value of values) sum += Math.exp(-0.5 * ((at - value) / sigma) ** 2)
      }
      return (norm * sum) / bands[0].values.length // both bands hold 7 x 6 x 5 k-points
    })
    const peak = Math.max(...direct)
    // linear binning at step h smooths a Gaussian by at most ~(h/σ)²/8 of its peak (2e-3 at
    // this grid's h ≈ σ/7.7; measured 4.7e-4), the grid-normalized kernel adds far less
    const step = dos.energies[1] - dos.energies[0]
    for (const densities of [dos.densities, dos.spin_down_densities ?? []]) {
      const max_err = Math.max(...densities.map((value, idx) => Math.abs(value - direct[idx])))
      expect(max_err / peak).toBeLessThan((step / sigma) ** 2 / 8)
    }
  })

  // FRMSF names no energy unit and FermiSurfer's samples come in whatever their producer wrote
  // (MgB2's 3 bands span 0.91, SrVO3's t2g 0.09): the DOS stays of unknown unit, and the default
  // smearing follows the bandwidth where a fixed 0.1 "eV" was 11% of MgB2's and wider than SrVO3's
  test.each([
    [`mgb2_b2pz.frmsf`, 0.914],
    [`srvo3_orb.frmsf`, 0.0918],
  ])(`shipped %s: unknown unit, sigma 1%% of its %f span`, (name, span) => {
    const grid = parse_fermi_file(read_maybe_gz(`src/site/fermi-surfaces/${name}.gz`), name)
    if (`isosurfaces` in grid) throw new Error(`${name} is not a band grid`)
    expect(grid.energy_unit).toBeNull()
    const values = grid.energies.flat().flatMap((band_grid) => [...band_grid.values])
    const measured_span = Math.max(...values) - Math.min(...values)
    expect(measured_span).toBeCloseTo(span, 3)
    const dos = band_grid_dos(grid)
    const sigma = DOS_SIGMA_SPAN_FRACTION * measured_span
    expect(dos.energies[0]).toBeCloseTo(Math.min(...values) - 5 * sigma, 12)
    // each of the 3 bands still holds its two electrons whatever the unit
    expect(Math.abs(integral(dos.energies, dos.densities) - 6)).toBeLessThan(3 * WEIGHT_TOL)
    // labels never claim eV for it
    expect(dos.energy_unit).toBeNull()
    expect(spectral_value_label(false, dos.energy_unit)).toBe(`Electron energy (unknown unit)`)
    expect(dos_density_label(false, false, null, dos.energy_unit)).toBe(
      `Electron DOS (states/unknown unit)`,
    )
    // a caller that knows the producer's unit declares it
    const declared = band_grid_dos(with_energy_unit(grid, `Ry`))
    expect(spectral_value_label(false, declared.energy_unit)).toBe(`Electron energy (Ry)`)
  })

  test(`the default sigma needs energies spanning something`, () => {
    const grid = make_grid([[band([2, 2, 2], () => 1)]], true)
    expect(() => band_grid_dos(grid)).toThrow(/span nothing/)
    expect(band_grid_dos(grid, { sigma: 0.1 }).energy_unit).toBe(`eV`)
  })

  test.each([
    [{ sigma: 0 }, `sigma > 0, got 0`],
    [{ sigma: Number.NaN }, `sigma > 0, got NaN`],
    [{ n_points: 1 }, `n_points >= 2, got 1`],
    [{ n_points: 2.5 }, `n_points >= 2, got 2.5`],
    [{}, `band 0 (spin 0) has 8 of 8 energies missing`, () => Number.NaN],
    // one missing k-point would otherwise leave the band short of its two electrons
    [{}, `band 0 (spin 0) has 1 of 8 energies missing`, (ix: number) => (ix ? 1 : Infinity)],
  ])(`rejects %j: %s`, (options, message, energy = () => 0) => {
    expect(() =>
      band_grid_dos(
        make_grid([[band([2, 2, 2], (ix, iy, iz) => energy(ix + iy + iz))]], true),
        options,
      ),
    ).toThrow(message)
  })
})
