// Web Worker branch of compute_rdfs_async (see structure-id/worker-path.test.ts for why a
// stub Worker is installed before the import): the payload must carry one element per site,
// which the structure-id payload omits, or every pair would histogram as X-X.
import type { compute_rdfs_async as ComputeRdfsAsync } from '#lib/rdf/async-compute.svelte.ts'
import { compute_all_pair_rdfs, compute_rdf, compute_rdfs } from '#lib/rdf/compute-rdf.ts'
import type { RdfsOptions } from '#lib/rdf/compute-rdf.ts'
import type { Pbc } from '#lib/structure/index.ts'
import type { StructureIdPayload } from '#lib/structure-id/worker-payload.ts'
import { structure_from_payload } from '#lib/structure-id/worker-payload.ts'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeAll, expect, test, vi } from 'vite-plus/test'
import { expect_module_worker, install_stub_worker } from '../setup.ts'
import { make_crystal } from '../test-fixtures.ts'

const stub = install_stub_worker<{
  id: number
  input: StructureIdPayload
  options: RdfsOptions
}>(({ input, options }) => compute_rdfs(structure_from_payload(input), options))
let compute_rdfs_async: typeof ComputeRdfsAsync

beforeAll(async () => {
  ;({ compute_rdfs_async } = await import(`#lib/rdf/async-compute.svelte.ts`))
})
afterEach(stub.reset)

test(`ships positions, lattice and species, and matches the sync per-pair and all-atom histograms`, async () => {
  const crystal = make_crystal(4, [
    [`Na`, [0, 0, 0]],
    [`Cl`, [0.5, 0.5, 0.5]],
  ])
  crystal.sites[0].properties.on_click = () => {}
  const displayed = {
    ...crystal,
    sites: [{ ...crystal.sites[0], provenance: { image_of: 1 } }, ...crystal.sites],
  }
  const result = await compute_rdfs_async(displayed, { cutoff: 5, n_bins: 50 })
  expect_module_worker(stub.instances, `src/lib/rdf/rdf-worker.ts`)
  const { input: payload } = stub.posted[0].message
  expect(Object.keys(payload).toSorted()).toStrictEqual([`lattice`, `species`, `xyz`])
  expect(payload.species?.table).toHaveLength(2) // one entry per distinct species
  expect(structure_from_payload(payload).sites.map((site) => site.species)).toStrictEqual(
    crystal.sites.map((site) => site.species),
  )
  expect(result.map((pattern) => pattern.element_pair)).toStrictEqual([
    [`Cl`, `Cl`],
    [`Cl`, `Na`],
    [`Na`, `Na`],
  ])
  expect(result).toStrictEqual(compute_all_pair_rdfs(crystal, { cutoff: 5, n_bins: 50 }))
  // the same workers serve the one all-atom g(r), so RdfPlot's `full` mode leaves the main thread
  const full = await compute_rdfs_async(displayed, { cutoff: 5, n_bins: 50, mode: `full` })
  expect(full).toStrictEqual([compute_rdf(crystal, { cutoff: 5, n_bins: 50 })])
  expect(stub.posted[1].message.options.mode).toBe(`full`)
})

// Each frame goes to the least-loaded worker of the pool: sequential requests keep reusing the
// idle first worker, concurrent ones spread out
test(`dispatches each request to the least-loaded pool worker, which idles until the last RdfPlot unmounts`, async () => {
  const crystal = make_crystal(4, [[`Na`, [0, 0, 0]]])
  const options = { cutoff: 4, n_bins: 10 }
  const posted_per_worker = () => stub.instances.map((worker) => worker.posted.length)
  for (let request = 0; request < 3; request++) await compute_rdfs_async(crystal, options)
  expect(posted_per_worker()).toStrictEqual([3])
  await Promise.all([0, 1].map(() => compute_rdfs_async(crystal, options)))
  expect(posted_per_worker()).toStrictEqual([4, 1])
  const { default: RdfPlot } = await import(`#lib/rdf/RdfPlot.svelte`)
  const plots = [0, 1].map(() => mount(RdfPlot, { target: document.body }))
  flushSync()
  for (const [terminated, plot] of plots.entries()) {
    await unmount(plot)
    expect(stub.instances.map((worker) => worker.terminated)).toStrictEqual([
      terminated,
      terminated,
    ])
  }
})

test(`PdfPlot searches neighbours in the RDF workers`, async () => {
  const { default: PdfPlot } = await import(`#lib/rdf/PdfPlot.svelte`)
  const structures = make_crystal(4, [[`Na`, [0, 0, 0]]])
  const options = { cutoff: 6, n_bins: 300, pbc: [true, true, false] as Pbc }
  const plot = mount(PdfPlot, { target: document.body, props: { structures, ...options } })
  expect(document.body.textContent).toContain(`Computing PDF…`)
  await vi.waitFor(() => expect(document.querySelector(`.scatter`)).not.toBeNull())
  expect(stub.posted.map(({ message }) => message.options)).toStrictEqual([options])
  await unmount(plot)
  expect(stub.instances.at(-1)?.terminated).toBe(1)
})
