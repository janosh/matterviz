import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'

// Periodic lookup of sites within `tolerance` Å of a fractional position (minimum image), which
// need not lie in the unit cell. Positions are bucketed at least `tolerance` wide per cell height,
// so one that close is in the 27 neighbouring buckets, visited in (a, b, c) offset order. Entries
// sit in one linear-probing table under their packed bucket key, sized once for `max_entries` at
// load <= 1/2: probing from a bucket's hash meets all its entries, in insertion order, before the
// next empty slot. Allocation-free: string keys made 1M-atom P1 files take 20+ s, a Map of buckets
// 4-7 s.
export const create_site_index = (
  lattice_matrix: Matrix3x3,
  tolerance: number,
  max_entries: number,
) => {
  const [[m00, m01, m02], [m10, m11, m12], [m20, m21, m22]] = lattice_matrix
  let [n_a, n_b, n_c] = math
    .cell_heights(lattice_matrix)
    .map((height) =>
      Number.isFinite(height) ? Math.max(1, Math.floor(height / tolerance)) : 1,
    )
  // Packed keys are exact while n_a * n_b * n_c stays a safe integer; beyond that (cells of
  // ~10^4 Å per axis) coarsen every axis, which keeps buckets at least `tolerance` wide
  const excess = Math.cbrt((n_a * n_b * n_c) / Number.MAX_SAFE_INTEGER)
  if (excess > 1)
    [n_a, n_b, n_c] = [n_a, n_b, n_c].map((n_bins) => Math.max(1, Math.floor(n_bins / excess)))
  const slot_mask = 2 ** Math.ceil(Math.log2(2 * max_entries + 2)) - 1
  const slot_key = new Float64Array(slot_mask + 1).fill(-1) // -1 = empty
  const slot_abc = new Float64Array(3 * (slot_mask + 1))
  const slot_site = new Int32Array(slot_mask + 1)
  // First slot to probe for bucket `column + bin_c` (column = packed (a, b) part, a multiple
  // of n_c). Only the column is hashed (low/high 32 bits mixed Murmur3-finalizer style) and
  // bin_c added on, so the three c-neighbours `near` probes share a cache line.
  const first_slot = (column: number, bin_c: number): number => {
    const hash = Math.imul(
      (column >>> 0) ^ Math.imul(Math.floor(column / 4294967296), 0x9e3779b1),
      0x85ebca6b,
    )
    return ((hash ^ (hash >>> 15)) + bin_c) & slot_mask
  }
  const bin_of = (coord: number, n_bins: number): number =>
    Math.min(Math.floor((coord - Math.floor(coord)) * n_bins), n_bins - 1)
  // Visit each site near a position with its distance in Å, until `visit` returns true
  const near = (
    [coord_a, coord_b, coord_c]: Vec3,
    visit: (site_idx: number, distance: number) => boolean,
  ): void => {
    const bin_a = bin_of(coord_a, n_a)
    const bin_b = bin_of(coord_b, n_b)
    const bin_c = bin_of(coord_c, n_c)
    for (const off_a of [-1, 0, 1]) {
      const key_a = ((bin_a + off_a + n_a) % n_a) * n_b
      for (const off_b of [-1, 0, 1]) {
        const column = (key_a + ((bin_b + off_b + n_b) % n_b)) * n_c
        for (const off_c of [-1, 0, 1]) {
          const bin = (bin_c + off_c + n_c) % n_c
          for (
            let slot = first_slot(column, bin);
            slot_key[slot] !== -1;
            slot = (slot + 1) & slot_mask
          ) {
            if (slot_key[slot] !== column + bin) continue
            let delta_a = coord_a - slot_abc[3 * slot]
            let delta_b = coord_b - slot_abc[3 * slot + 1]
            let delta_c = coord_c - slot_abc[3 * slot + 2]
            delta_a -= Math.round(delta_a)
            delta_b -= Math.round(delta_b)
            delta_c -= Math.round(delta_c)
            // Cartesian delta = lattice^T · fractional delta
            const cart_x = m00 * delta_a + m10 * delta_b + m20 * delta_c
            const cart_y = m01 * delta_a + m11 * delta_b + m21 * delta_c
            const cart_z = m02 * delta_a + m12 * delta_b + m22 * delta_c
            const distance = Math.hypot(cart_x, cart_y, cart_z)
            if (distance <= tolerance && visit(slot_site[slot], distance)) return
          }
        }
      }
    }
  }
  return {
    // The first site found that `accept` lets through
    site_at: (abc: Vec3, accept?: (site_idx: number) => boolean): number | undefined => {
      let found: number | undefined
      near(abc, (site_idx) => {
        if (accept && !accept(site_idx)) return false
        found = site_idx
        return true
      })
      return found
    },
    // The nearest site, the lowest index on a tie
    nearest: (abc: Vec3): number | undefined => {
      let [best_idx, best_distance]: [number | undefined, number] = [undefined, Infinity]
      near(abc, (site_idx, distance) => {
        if (
          distance < best_distance ||
          (distance === best_distance && site_idx < (best_idx ?? 0))
        )
          [best_idx, best_distance] = [site_idx, distance]
        return false
      })
      return best_idx
    },
    add: (abc: Vec3, site_idx: number): void => {
      const column = (bin_of(abc[0], n_a) * n_b + bin_of(abc[1], n_b)) * n_c
      const bin_c = bin_of(abc[2], n_c)
      let slot = first_slot(column, bin_c)
      while (slot_key[slot] !== -1) slot = (slot + 1) & slot_mask
      slot_key[slot] = column + bin_c
      slot_abc.set(abc, 3 * slot)
      slot_site[slot] = site_idx
    },
  }
}
