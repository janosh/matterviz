import { create_structure_batch } from '#lib/plot/core/structure-batch.svelte.ts'
import type { StructureEntry } from '#lib/plot/core/structure-input.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import { flushSync, tick } from 'svelte'
import { expect, test, vi } from 'vite-plus/test'
import { make_rocksalt } from '../test-fixtures.ts'

// While a batch computes, the last landed one shows whole (never a mix), whatever its
// structures or options; a batch in flight lands before the newest waiting one starts, a
// structure's last result is reused while its options hold, and failures read as text. (SpacegroupSunburst and XrdPlot tests cover real moyo and XRD.)
test(`create_structure_batch keeps the last whole batch up until the newest lands`, async () => {
  const [nacl, kcl] = [make_rocksalt(), make_rocksalt(6.3, `K`)]
  const calls: ({
    structure: AnyStructure
    signal: AbortSignal
    options: string
  } & PromiseWithResolvers<number>)[] = []
  let entries = $state.raw<StructureEntry[]>([{ label: `NaCl`, structure: nacl }])
  let opts = $state(`a`)
  const batches: ReturnType<typeof create_structure_batch<number, string>>[] = []
  const cleanup = $effect.root(() => {
    const batch = create_structure_batch(
      () => entries,
      (structure, signal, options) => {
        const call = { structure, signal, options, ...Promise.withResolvers<number>() }
        calls.push(call)
        return call.promise
      },
      () => opts,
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
  expect(snapshot()).toStrictEqual({ computing: true, results: [], failures: [] })
  calls[0].resolve(225)
  await settle()
  expect(snapshot()).toStrictEqual({
    computing: false,
    results: [[`NaCl`, 225]],
    failures: [],
  })

  // one more structure computes alone: the landed one is reused
  const kcl_entry = { label: `<b>K</b>Cl`, structure: kcl }
  entries = [{ label: `NaCl`, structure: nacl }, kcl_entry]
  await settle()
  expect(snapshot()).toStrictEqual({ computing: true, results: [[`NaCl`, 225]], failures: [] })
  // newer requests wait for the batch in flight, the newest replacing any waiting before it,
  // so a stream of updates faster than one batch still lands results
  opts = `b`
  await settle()
  entries = [kcl_entry]
  await settle()
  expect(calls.map(({ structure }) => structure)).toStrictEqual([nacl, kcl])
  expect(calls.map(({ signal }) => signal.aborted)).toStrictEqual([false, false])
  calls[1].resolve(2) // the superseded batch lands whole, still flagged stale
  await settle()
  expect(snapshot()).toStrictEqual({
    computing: true,
    results: [
      [`NaCl`, 225],
      [`<b>K</b>Cl`, 2],
    ],
    failures: [],
  })
  await settle() // then the newest starts: new options miss the reuse
  expect(calls.map((call) => [call.structure, call.options])).toStrictEqual([
    [nacl, `a`],
    [kcl, `a`],
    [kcl, `b`],
  ])
  calls[2].reject(new Error(`no lattice`))
  await settle()
  expect(snapshot()).toStrictEqual({
    computing: false,
    results: [],
    failures: [`KCl: no lattice`],
  })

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
  expect(calls).toHaveLength(4)
  label_broken = true
  calls[3].reject(new Error(`no lattice`))
  await vi.waitFor(() => expect(calls).toHaveLength(5))
  expect(calls[4].structure).toBe(nacl)
  expect(console_error).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: `bad label` }),
  )
  console_error.mockRestore()
  calls[4].resolve(225)
  await settle()
  expect(snapshot()).toStrictEqual({
    computing: false,
    results: [[`NaCl`, 225]],
    failures: [],
  })
  opts = `c` // the other options' results stay up while they compute
  await settle()
  expect(snapshot()).toStrictEqual({ computing: true, results: [[`NaCl`, 225]], failures: [] })
  entries = [] // nothing computes, and nothing earlier shows, before the empty batch lands
  flushSync()
  expect(snapshot()).toStrictEqual({ computing: false, results: [], failures: [] })
  entries = [kcl_entry] // waits behind the batch in flight
  await settle()
  expect(calls).toHaveLength(6)
  expect(calls[5].signal.aborted).toBe(false)
  cleanup() // unmounting aborts the batch in flight and drops the waiting one
  expect(calls[5].signal.aborted).toBe(true)
  calls[5].resolve(1)
  for (let round = 0; round < 5; round++) await settle() // time for a next batch to start
  expect(calls).toHaveLength(6)
})

// An analysis that takes options gets them from a getter, never an undefined default
test(`create_structure_batch requires options once its analysis takes them`, () => {
  const analyze = async (
    _structure: AnyStructure,
    _signal: AbortSignal,
    options: { width: number },
  ) => options.width
  const cleanup = $effect.root(() => {
    // @ts-expect-error the options getter is missing
    create_structure_batch(() => [], analyze)
    expect(
      create_structure_batch(
        () => [],
        analyze,
        () => ({ width: 1 }),
      ).results,
    ).toStrictEqual([])
    expect(
      create_structure_batch(
        () => [],
        async () => 1,
      ).results,
    ).toStrictEqual([])
  })
  cleanup()
})

// Each structure keeps results for its last 8 option sets, so switching back reuses them, and
// once 8 others were used more recently an option set computes again
test(`create_structure_batch reuses results across recent option sets`, async () => {
  const analyze = vi.fn(
    async (_structure: AnyStructure, _signal: AbortSignal, options: string) => options.length,
  )
  const entries = [{ label: `NaCl`, structure: make_rocksalt() }]
  let opts = $state(`a`)
  const batches: ReturnType<typeof create_structure_batch<number, string>>[] = []
  const cleanup = $effect.root(() => {
    batches.push(
      create_structure_batch(
        () => entries,
        analyze,
        () => opts,
      ),
    )
  })
  const [batch] = batches
  const fresh = Array.from({ length: 7 }, (_unused, idx) => `c`.repeat(idx + 3))
  const sequence = [`a`, `bb`, `a`, ...fresh, `a`, `bb`]
  for (const options of sequence) {
    opts = options
    flushSync()
    await vi.waitFor(() =>
      expect(batch.results.map(({ data }) => data)).toStrictEqual([options.length]),
    )
    await vi.waitFor(() => expect(batch.computing).toBe(false))
  }
  // reusing a made it more recent than bb, so the 7 fresh sets displace bb alone
  expect(analyze.mock.calls.map(([, , options]) => options)).toStrictEqual([
    `a`,
    `bb`,
    ...fresh,
    `bb`,
  ])
  cleanup()
})
