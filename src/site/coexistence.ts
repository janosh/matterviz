// SYNTHETIC demo data, not molecular dynamics: frames that mimic an NPH solid-liquid
// coexistence run of an fcc Cu slab so the local-order overlay has something to show. Atoms
// below the interface sit on their fcc sites plus uniform thermal noise (±0.06 d per axis);
// atoms above it are displaced so far (±0.45 d) that no crystalline order survives. The
// interface recedes from c = 0.5 to `solid_end` (the slab partly melts) while the temperature
// relaxes from 1480 K onto a 1358 K "melting point" plateau, both as exponentials with seeded
// Gaussian noise on T.
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import { compute_lattice_params, mulberry32 } from '#lib/math.ts'
import { make_site } from '#lib/structure/site.ts'
import type { TrajectoryFrame } from '#lib/trajectory/index.ts'

const LATTICE_CONST = 3.615 // Å
const FCC_BASIS: Vec3[] = [
  [0, 0, 0],
  [0, 0.5, 0.5],
  [0.5, 0, 0.5],
  [0.5, 0.5, 0],
]

export interface CoexistenceOptions {
  reps?: [number, number, number] // fcc cells along a, b, c (the interface is normal to c)
  n_frames?: number
  solid_end?: number // fraction of the c axis that is crystal once the interface has settled
  relax_frames?: number // e-folding time of T and the interface, in frames
}

export function synthetic_coexistence_frames({
  reps = [5, 5, 10],
  n_frames = 60,
  solid_end = 0.35,
  relax_frames = 15,
}: CoexistenceOptions = {}): TrajectoryFrame[] {
  const random = mulberry32(7)
  const gaussian = () =>
    Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
  const matrix = reps.map((count, axis) =>
    [0, 1, 2].map((col) => (col === axis ? count * LATTICE_CONST : 0)),
  ) as Matrix3x3
  const lattice = {
    matrix,
    pbc: [true, true, true] as const,
    ...compute_lattice_params(matrix),
  }
  const nn_distance = LATTICE_CONST / Math.SQRT2
  const sites_abc: Vec3[] = []
  for (let rep_a = 0; rep_a < reps[0]; rep_a++) {
    for (let rep_b = 0; rep_b < reps[1]; rep_b++) {
      for (let rep_c = 0; rep_c < reps[2]; rep_c++) {
        for (const basis of FCC_BASIS) {
          const cell: Vec3 = [rep_a, rep_b, rep_c]
          sites_abc.push(cell.map((rep, axis) => (rep + basis[axis]) / reps[axis]) as Vec3)
        }
      }
    }
  }
  return Array.from({ length: n_frames }, (_unused, frame_idx) => {
    const relax = Math.exp(-frame_idx / relax_frames)
    const interface_c = solid_end + (0.5 - solid_end) * relax
    const temperature = 1358 + (1480 - 1358) * relax + 6 * gaussian()
    const sites = sites_abc.map((abc) => {
      const amplitude = (abc[2] < interface_c ? 0.06 : 0.45) * nn_distance
      // displaced, then wrapped back into the cell
      const wrapped = abc.map((frac, axis) => {
        const moved = frac + ((2 * random() - 1) * amplitude) / matrix[axis][axis]
        return moved - Math.floor(moved)
      }) as Vec3
      const xyz = wrapped.map((frac, axis) => frac * matrix[axis][axis]) as Vec3
      return make_site(`Cu`, wrapped, xyz, `Cu`)
    })
    return { step: frame_idx * 100, metadata: { temperature }, structure: { sites, lattice } }
  })
}
