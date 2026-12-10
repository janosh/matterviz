import { create_structure_batch } from '#lib/plot/core/structure-batch.svelte.ts'
import type { StructureEntry } from '#lib/plot/core/structure-input.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import { flushSync, tick } from 'svelte'
import { expect, test, vi } from 'vite-plus/test'
import { make_rocksalt } from '../test-fixtures.ts'

// While a batch computes, the last landed one shows whole (never a mix), whatever its
// structures or key; a batch in flight lands before the newest waiting one starts, and
// failures read as text. (SpacegroupSunburst and XrdPlot tests cover real moyo and XRD.)
test(`create_structure_batch keeps the last whole batch up until the newest lands`, async () => {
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
  // newer structures wait for the batch in flight, the newest replacing any waiting before it,
  // so a stream of updates faster than one batch still lands results
  entries = [{ label: `NaCl`, structure: nacl }]
  await settle()
  entries = [kcl_entry]
  await settle()
  expect(calls).toHaveLength(3)
  expect(calls.map(({ signal }) => signal.aborted)).toEqual([false, false, false])
  expect(snapshot()).toEqual({ computing: true, results: [[`NaCl`, 225]], failures: [] })
  calls[1].resolve(1)
  await settle()
  expect(snapshot()).toEqual({ computing: true, results: [[`NaCl`, 225]], failures: [] })
  calls[2].resolve(2) // the superseded batch lands whole, still flagged stale
  await settle()
  expect(snapshot()).toEqual({
    computing: true,
    results: [
      [`NaCl`, 1],
      [`<b>K</b>Cl`, 2],
    ],
    failures: [],
  })
  await settle() // then the newest starts
  expect(calls.map(({ structure }) => structure)).toEqual([nacl, nacl, kcl, kcl])
  calls[3].reject(new Error(`no lattice`))
  await settle()
  expect(snapshot()).toEqual({ computing: false, results: [], failures: [`KCl: no lattice`] })

  // a batch that throws (here naming its failure) is logged, and the one waiting still runs
  const console_error = vi.spyOn(console, `error`).mockImplementation(() => {})
  let label_broken = false
  const bad_entry = {
    structure: kcl,
    get label(): string {
      if (label_broken) throw new Error(`bad label`)
      return `KCl`
    },
  }
  entries = [bad_entry]
  await settle()
  entries = [{ label: `NaCl`, structure: nacl }]
  await settle()
  expect(calls).toHaveLength(5)
  label_broken = true
  calls[4].reject(new Error(`no lattice`))
  await vi.waitFor(() => expect(calls).toHaveLength(6))
  expect(calls[5].structure).toBe(nacl)
  expect(console_error).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: `bad label` }),
  )
  console_error.mockRestore()
  calls[5].resolve(225)
  await settle()
  expect(snapshot()).toEqual({ computing: false, results: [[`NaCl`, 225]], failures: [] })
  key = `b` // the other key's results stay up while it computes
  await settle()
  expect(snapshot()).toEqual({ computing: true, results: [[`NaCl`, 225]], failures: [] })
  entries = [] // nothing computes, and nothing earlier shows, before the empty batch lands
  flushSync()
  expect(snapshot()).toEqual({ computing: false, results: [], failures: [] })
  entries = [kcl_entry] // waits behind the batch in flight
  await settle()
  expect(calls).toHaveLength(7)
  expect(calls[6].signal.aborted).toBe(false)
  cleanup() // unmounting aborts the batch in flight and drops the waiting one
  expect(calls[6].signal.aborted).toBe(true)
  calls[6].resolve(1)
  for (let round = 0; round < 5; round++) await settle() // time for a next batch to start
  expect(calls).toHaveLength(7)
})
