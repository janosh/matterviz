// The vitest environment has no Worker, so these exercise the synchronous SSR fallback path
// of compute_structure_id_async — including that a thrown error becomes a rejection rather
// than a synchronous throw, which is the contract every caller's .catch() relies on.
import { compute_structure_id } from '#lib/structure-id/compute-structure-id.ts'
import { compute_structure_id_async } from '#lib/structure-id/async-compute.svelte.ts'
import {
  structure_from_payload,
  to_structure_id_payload,
} from '#lib/structure-id/worker-payload.ts'
import type { Species } from '#lib/structure/index.ts'
import { describe, expect, test } from 'vite-plus/test'
import { make_bcc, make_fcc } from './lattices.ts'

describe(`worker payload`, () => {
  const bulk = make_fcc([2, 2, 2])
  // both queries (fixed cutoff and k-nearest), periodic and not, must see the same geometry
  test.each([
    [`periodic fcc`, bulk, {}],
    [`periodic bcc, fixed`, make_bcc([2, 2, 2]), { cna_mode: `fixed` as const, cutoff: 3.5 }],
    [`slab`, { ...bulk, lattice: { ...bulk.lattice, pbc: [true, true, false] as const } }, {}],
    [`lattice-less cluster`, { sites: make_fcc([3, 3, 3]).sites }, {}],
  ])(`round-trips %s to an identical result`, (_label, structure, options) => {
    const payload = to_structure_id_payload(structure)
    expect(payload.xyz).toHaveLength(structure.sites.length * 3)
    // only the analysed keys cross the worker boundary, and no lattice key without a lattice
    expect(Object.keys(payload).toSorted()).toStrictEqual(
      `lattice` in structure ? [`lattice`, `xyz`] : [`xyz`],
    )
    expect(compute_structure_id(structure_from_payload(payload), options)).toStrictEqual(
      compute_structure_id(structure, options),
    )
  })

  // one table entry per distinct species list, non-finite occupancies kept
  test(`round-trips each site's species through the deduped table`, () => {
    const species: Species[][] = [
      [{ element: `Fe`, occu: NaN }],
      [{ element: `Fe`, occu: Infinity }],
      [
        { element: `Fe`, occu: 0.5, oxidation_state: 0 },
        { element: `Ni`, occu: 0.5 },
      ],
      [],
      [{ element: `Fe`, occu: NaN }],
    ]
    const sites = species.map((entry) => ({ ...bulk.sites[0], species: entry }))
    const payload = to_structure_id_payload({ sites }, true)
    expect(payload.species?.table).toHaveLength(4)
    expect(structure_from_payload(payload).sites.map((site) => site.species)).toStrictEqual(
      species,
    )
  })

  test(`rejects a position buffer that is not a whole number of sites`, () => {
    expect(() => structure_from_payload({ xyz: new Float64Array(4) })).toThrow(
      /4 numbers, not a multiple of 3/,
    )
  })
})

describe(`compute_structure_id_async`, () => {
  test(`matches the sync result, dedupes in-flight requests, never reuses a settled one`, async () => {
    const crystal = make_fcc([2, 2, 2])
    const first = compute_structure_id_async(crystal, { skip_csp: true })
    const second = compute_structure_id_async(crystal, { skip_csp: true })
    expect(second).toBe(first)
    // Differing options must NOT collapse onto the same entry
    const third = compute_structure_id_async(crystal, { skip_cna: true })
    expect(third).not.toBe(first)
    const [first_result] = await Promise.all([first, second, third])
    expect(first_result).toStrictEqual(compute_structure_id(crystal, { skip_csp: true }))

    const after_settle = compute_structure_id_async(crystal, { skip_csp: true })
    expect(after_settle).not.toBe(first)
    expect(await after_settle).toStrictEqual(first_result)
  })

  test(`rejects rather than throwing synchronously`, async () => {
    // No try/catch around the call itself: a synchronous throw would fail the test here.
    // compute_structure_id's individual validation paths are covered in structure-id.test.ts.
    const promise = compute_structure_id_async({ sites: [] })
    await expect(promise).rejects.toThrow(/structure has no sites/)
  })
})
