// An atomic nucleus as a ball of protons and neutrons. Lengths are in femtometers (1e-5 Å).
import type { Vec3 } from '#lib/math.ts'

export type NucleonKind = `proton` | `neutron`
export type Nucleon = { kind: NucleonKind; position: Vec3 }

export const NUCLEON_COLORS: Readonly<Record<NucleonKind, string>> = {
  proton: `#f2762e`,
  neutron: `#cbd5e1`,
}

// Nuclei all have about the same density, so their volume grows with the number of nucleons
export const nuclear_radius = (n_nucleons: number): number => 1.2 * Math.cbrt(n_nucleons)

// Radius at which randomly packed spheres (64% dense) fill a nucleus. A proton's charge radius
// is 0.84 fm.
export const NUCLEON_RADIUS = 1.2 * Math.cbrt(0.64)

const RELAX_STEPS = 80
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

// Touching spheres packed around the origin, with protons and neutrons mixed evenly. A
// schematic: real nucleons have no fixed places. The same counts always pack the same way.
export function pack_nucleons(n_protons: number, n_neutrons: number): Nucleon[] {
  for (const count of [n_protons, n_neutrons]) {
    if (!Number.isInteger(count) || count < 0)
      throw new RangeError(
        `Expected whole numbers of nucleons, got ${n_protons} protons and ${n_neutrons} neutrons`,
      )
  }
  const n_nucleons = n_protons + n_neutrons
  // a loose ball, along a spiral that spreads neighboring indices far apart
  const points = Array.from({ length: n_nucleons }, (_, idx): Vec3 => {
    const radius = 1.3 * nuclear_radius(n_nucleons) * Math.cbrt((idx + 0.5) / n_nucleons)
    // steps through the heights out of order, or each layer would be a ring
    const height = 2 * (((idx + 0.5) * Math.SQRT2) % 1) - 1
    const ring = Math.sqrt(1 - height ** 2)
    const angle = idx * GOLDEN_ANGLE
    return [radius * ring * Math.cos(angle), radius * ring * Math.sin(angle), radius * height]
  })
  // Pull all spheres inward, less and less, and push overlapping ones apart
  for (let step = 0; step < RELAX_STEPS; step++) {
    const shrink = 1 - 0.06 * (1 - step / RELAX_STEPS)
    for (const point of points) for (const axis of [0, 1, 2]) point[axis] *= shrink
    for (const [idx, first] of points.entries()) {
      for (let other = 0; other < idx; other++) {
        // plain numbers: heavy nuclei test 2 million pairs
        const second = points[other]
        const dx = first[0] - second[0]
        const dy = first[1] - second[1]
        const dz = first[2] - second[2]
        const distance = Math.sqrt(dx * dx + dy * dy + dz * dz)
        if (distance >= 2 * NUCLEON_RADIUS || distance === 0) continue
        const push = NUCLEON_RADIUS / distance - 0.5
        for (const [axis, delta] of [dx, dy, dz].entries()) {
          first[axis] += push * delta
          second[axis] -= push * delta
        }
      }
    }
  }
  const center = [0, 1, 2].map(
    (axis) => points.reduce((sum, point) => sum + point[axis], 0) / n_nucleons,
  )
  const protons_until = (idx: number) => Math.floor((idx * n_protons) / n_nucleons)
  return points.map(([x, y, z], idx) => ({
    kind: protons_until(idx + 1) > protons_until(idx) ? `proton` : `neutron`,
    position: [x - center[0], y - center[1], z - center[2]],
  }))
}
