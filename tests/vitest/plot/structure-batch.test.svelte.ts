import { create_structure_batch } from '#lib/plot/core/structure-batch.svelte.ts'
import type { StructureEntry } from '#lib/plot/core/structure-input.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import { flushSync, tick } from 'svelte'
import { expect, test } from 'vite-plus/test'
import { make_rocksalt } from '../test-fixtures.ts'

// While a batch computes, the last landed one shows whole (never a mix) under the current key;
// a superseded batch never lands, a new key hides all, failures read as text.
// (SpacegroupSunburst and XrdPlot tests cover it on real moyo and XRD computes.)
test(`create_structure_batch lands whole batches and drops superseded ones`, async () => {
  const [nacl, kcl] = [make_rocksalt(), make_rocksalt(6.3, `K`)]
  const calls: ({
    structure: AnyStructure
    signal: AbortSignal
  } & PromiseWithResolvers<number>)[] = []
  let entries = $state.raw<StructureEntry[]>([{ label: `NaCl`, structure: nacl }])
  let key = $state(`a`)
  const batches: ReturnType<typeof create_structure_batch<number>>[] = []
  const cleanup = $effect.root(() => {
    const batch = create_structure_batch(
      () => entries,
      (structure, signal) => {
        const call = { structure, signal, ...Promise.withResolvers<number>() }
        calls.push(call)
        return call.promise
      },
      () => key,
    )
    batches.push(batch)
  })
  const [batch] = batches
  const settle = async () => {
    flushSync()
    await tick()
  }
  const snapshot = () => ({
    computing: batch.computing,
    results: batch.results.map(({ label, data }) => [label, data]),
    failures: batch.failures,
  })
  await settle()
  expect(snapshot()).toEqual({ computing: true, results: [], failures: [] })
  calls[0].resolve(225)
  await settle()
  expect(snapshot()).toEqual({ computing: false, results: [[`NaCl`, 225]], failures: [] })

  const kcl_entry = { label: `<b>K</b>Cl`, structure: kcl }
  entries = [{ label: `NaCl`, structure: nacl }, kcl_entry]
  await settle()
  expect(snapshot()).toEqual({ computing: true, results: [[`NaCl`, 225]], failures: [] })
  entries = [kcl_entry] // supersedes the batch in flight
  await settle()
  expect(calls.map(({ signal }) => signal.aborted)).toEqual([true, true, true, false])
  expect(snapshot()).toEqual({ computing: true, results: [[`NaCl`, 225]], failures: [] })
  for (const call of calls.slice(1, 3)) call.resolve(1) // the aborted batch never lands
  await settle()
  expect(snapshot()).toEqual({ computing: true, results: [[`NaCl`, 225]], failures: [] })
  calls[3].reject(new Error(`no lattice`))
  await settle()
  expect(snapshot()).toEqual({ computing: false, results: [], failures: [`KCl: no lattice`] })

  entries = [{ label: `NaCl`, structure: nacl }]
  await settle()
  calls[4].resolve(225)
  await settle()
  key = `b`
  await settle()
  expect(snapshot()).toEqual({ computing: true, results: [], failures: [] })
  entries = [] // nothing computes, and nothing earlier shows, before the empty batch lands
  flushSync()
  expect(snapshot()).toEqual({ computing: false, results: [], failures: [] })
  cleanup()
})
