// Exercises the Web Worker branch of the structure-id and local-order clients. happy-dom has no Worker, so
// async-compute.test.ts only ever reaches the synchronous fallback; here a stub Worker is
// installed before the module is imported so the real postMessage plumbing runs — including the
// structured clone, which is where a Svelte $state proxy or a non-cloneable site property would
// blow up in a browser. The generic client (request ids, dedupe, abort, error replies) is
// covered by svelte-widgets' worker-client tests; only the payload contract is asserted here.
import type * as AsyncCompute from '#lib/structure-id/async-compute.svelte.ts'
import { compute_local_order } from '#lib/structure-id/compute-local-order.ts'
import { compute_structure_id } from '#lib/structure-id/compute-structure-id.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import type { StructureIdPayload } from '#lib/structure-id/worker-payload.ts'
import {
  structure_from_payload,
  to_structure_id_payload,
} from '#lib/structure-id/worker-payload.ts'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vite-plus/test'
import { expect_module_worker, install_stub_worker } from '../setup.ts'
import { make_fcc, make_rock_salt } from './lattices.ts'

// Both clients share the payload; the stub plays whichever worker the test row calls
let play_worker: (structure: AnyStructure, options: never) => unknown = () => undefined
const stub = install_stub_worker<{ id: number; input: StructureIdPayload; options: never }>(
  ({ input, options }) => play_worker(structure_from_payload(input), options),
)
let clients: typeof AsyncCompute

beforeAll(async () => {
  // Imported after the stub so the module-level singletons pick it up
  clients = await import(`#lib/structure-id/async-compute.svelte.ts`)
})
afterEach(stub.reset)

describe(`worker code path`, () => {
  it.each([
    [`structure-id`, `compute_structure_id_async`, compute_structure_id, make_fcc([2, 2, 2])],
    // default options: the payload's species must resolve rock salt's unlike-neighbor shell
    [
      `local-order`,
      `compute_local_order_async`,
      compute_local_order,
      make_rock_salt([2, 2, 2]),
    ],
  ] as const)(
    `%s round-trips a cloneable payload through the worker and matches the sync result`,
    async (name, client, compute, crystal) => {
      play_worker = compute
      // A non-cloneable site property would throw inside structuredClone if it were forwarded
      crystal.sites[0].properties.on_click = () => {}
      const result = await clients[client](crystal, {})
      expect(stub.posted).toHaveLength(1)
      expect(result).toStrictEqual(compute(crystal, {}))
      expect_module_worker(
        stub.instances.filter(({ url }) => url.includes(`/${name}-worker`)),
        `src/lib/structure-id/${name}-worker.ts`,
      )
      // Only what the analysis reads crosses the thread: one flat position buffer + lattice,
      // and for local order's neighbor rule the species as a table plus an index per site
      const { input: payload } = stub.posted[0].message
      const with_species = name === `local-order`
      expect(Object.keys(payload).toSorted()).toStrictEqual(
        with_species ? [`lattice`, `species`, `xyz`] : [`lattice`, `xyz`],
      )
      if (with_species) {
        expect(result).toMatchObject({ neighbors: `unlike` })
        expect(payload.species?.table.map(([{ element }]) => element)).toStrictEqual([
          `Na`,
          `Cl`,
        ])
        expect(payload.species?.site_idx).toBeInstanceOf(Uint32Array)
      }
      expect(payload.xyz).toBeInstanceOf(Float64Array)
      expect(payload.xyz).toHaveLength(crystal.sites.length * 3)
      expect(Array.from(payload.xyz.subarray(3, 6))).toStrictEqual(crystal.sites[1].xyz)
      expect(payload.lattice?.matrix).toStrictEqual(crystal.lattice.matrix)
      // Nothing is transferred: detaching a caller's buffer would break the dedupe cache
      expect(stub.posted[0].transfer).toHaveLength(0)
    },
  )

  it(`the local-order worker script replies with the result and moves its per-atom arrays`, async () => {
    const listeners = new Map<string, (event: unknown) => void>()
    const post_message = vi.fn()
    vi.stubGlobal(`self`, {
      addEventListener: (type: string, handler: (event: unknown) => void) =>
        listeners.set(type, handler),
      postMessage: post_message,
    })
    await import(`#lib/structure-id/local-order-worker.ts`)
    const crystal = make_fcc([2, 2, 2])
    const options = { cutoff: 3.1 }
    listeners.get(`message`)?.({
      data: { id: 3, input: to_structure_id_payload(crystal), options },
    })
    const [reply, { transfer }] = post_message.mock.lastCall ?? []
    expect(reply).toStrictEqual({
      id: 3,
      result: compute_local_order(crystal, options),
      error: null,
    })
    // q_l, q̄_l, the neighbor and solid-bond counts and the label: fresh per request, so moved
    const { q_l, q_l_bar, n_neighbors, n_solid_bonds, solid } = reply.result
    expect(transfer).toStrictEqual(
      [q_l, q_l_bar, n_neighbors, n_solid_bonds, solid].map(({ buffer }) => buffer),
    )
  })
})
