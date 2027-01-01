// Web Worker branch of analyze_structure_symmetry (see structure-id/worker-path.test.ts for why
// a stub Worker is installed before the import): moyo's analyze_cell held the main thread for
// 16-19 s on a 47k-site supercell, so it must run in the worker whenever one can be created.
import type * as Analyze from '#lib/symmetry/analyze.ts'
import type { MoyoWorkerOptions, MoyoWorkerResult } from '#lib/symmetry/analyze.ts'
import type * as MoyoWasm from '@spglib/moyo-wasm'
import type { MoyoCell } from '@spglib/moyo-wasm'
import {
  analyze_cell,
  hall_symbol_entries_from_number,
  wyckoff_positions,
} from '@spglib/moyo-wasm'
import { wyckoff_positions_from_moyo } from '#lib/symmetry/wyckoff.ts'
import { afterEach, beforeAll, expect, test, vi } from 'vite-plus/test'
import { expect_module_worker, install_stub_worker } from '../setup.ts'
import { init_moyo_for_tests, make_rocksalt } from '../test-fixtures.ts'

// The worker's compute is the real moyo build; the module's own import is a spy that must stay
// untouched while the worker path is taken
const { real_analyze_cell } = vi.hoisted(() => ({
  real_analyze_cell: { current: null as null | typeof analyze_cell },
}))
vi.mock(`@spglib/moyo-wasm`, async (import_original) => {
  const actual = await import_original<typeof MoyoWasm>()
  real_analyze_cell.current = actual.analyze_cell
  return { ...actual, analyze_cell: vi.fn(actual.analyze_cell) }
})

const stub = install_stub_worker<{
  id: number
  input: { cell: MoyoCell }
  options: MoyoWorkerOptions
}>(({ input, options }) => ({
  dataset: real_analyze_cell.current?.(
    JSON.stringify(input.cell),
    options.symprec,
    options.setting,
  ),
  // a marked database: the page's lookups must serve the worker's, not their own WASM's
  database: { settings: [], wyckoff_positions: { 523: [{ letter: `worker` }] } },
}))
let analyze: typeof Analyze

beforeAll(async () => {
  analyze = await import(`#lib/symmetry/analyze.ts`)
  await init_moyo_for_tests()
})
afterEach(() => {
  stub.reset()
  vi.mocked(analyze_cell).mockClear()
})

test(`analyzes in the moyo worker, never on the main thread, with the main-thread result`, async () => {
  const crystal = make_rocksalt()
  // a viewer's structure is $state, whose proxies cannot be structured-cloned
  for (const site of crystal.sites) site.abc = new Proxy(site.abc, {})
  const sym_data = await analyze.analyze_structure_symmetry(crystal, { symprec: 1e-4 })
  expect_module_worker(stub.instances, `src/lib/symmetry/moyo-worker.ts`)
  expect(analyze_cell).not.toHaveBeenCalled()
  const [{ message }] = stub.posted
  expect(message.options).toStrictEqual({ symprec: 1e-4, setting: `Standard` })
  expect(message.input.cell.positions).toStrictEqual(crystal.sites.map((site) => site.abc))
  const { cell } = message.input
  const main_thread = real_analyze_cell.current?.(JSON.stringify(cell), 1e-4, `Standard`)
  expect([sym_data.number, sym_data.operations]).toStrictEqual([225, main_thread?.operations])
  // the Wyckoff legend reads its rows off the worker's dataset
  expect(sym_data.wyckoffs).toStrictEqual(main_thread?.wyckoffs)
  const rows = wyckoff_positions_from_moyo(sym_data)
  expect(rows.map(({ wyckoff, elem }) => `${elem} ${wyckoff}`)).toStrictEqual([
    `Na 4a`,
    `Cl 4b`,
  ])
  expect(sym_data.hall_number).toBe(523)
  expect(analyze.spacegroup_wyckoff_positions(523)).toStrictEqual([{ letter: `worker` }])

  // the real worker sends that database along, so the page never loads the WASM for lookups
  const replies = vi.spyOn(self, `postMessage`).mockImplementation(() => {})
  await import(`#lib/symmetry/moyo-worker.ts`)
  self.dispatchEvent(new MessageEvent(`message`, { data: message }))
  await vi.waitFor(() => expect(replies).toHaveBeenCalledOnce())
  const reply = replies.mock.calls[0][0] as {
    id: number
    result: MoyoWorkerResult
    error: null
  }
  const { id, result, error } = reply
  expect([id, error, result.dataset.number]).toStrictEqual([message.id, null, 225])
  const settings = hall_symbol_entries_from_number(225)
  expect(result.database).toStrictEqual({
    settings,
    wyckoff_positions: Object.fromEntries(
      settings.map(({ hall_number }) => [hall_number, wyckoff_positions(hall_number)]),
    ),
  })
})

// A superseded viewer run must not queue another multi-second analysis behind the live one
test(`an aborted analysis rejects and drops its worker job`, async () => {
  const controller = new AbortController()
  const pending = analyze.analyze_structure_symmetry(make_rocksalt(), {}, controller.signal)
  controller.abort()
  await expect(pending).rejects.toThrow(`aborted`)
  // its sole waiter gone, the worker running it is torn down
  expect(stub.posted).toHaveLength(1)
  expect(stub.instances.at(-1)?.terminated).toBe(1)
})

// Last in this file: a registered source cannot be unregistered.
// The worker loads the WASM from its default location, so a host serving it elsewhere runs here:
// the VS Code webview (its workers fetch nothing), bytes, or a relative URL the worker would
// resolve against itself instead of the page
test.each([
  [`a registered URL`, async () => analyze.set_moyo_wasm_source(`./assets/moyo.wasm`)],
  [`registered bytes`, async () => analyze.set_moyo_wasm_source(new Uint8Array([0]))],
  [
    `a source passed to ensure_moyo_wasm_ready`,
    () => analyze.ensure_moyo_wasm_ready(`/m.wasm`),
  ],
])(`%s keeps the analysis on the main thread`, async (_label, register) => {
  await register()
  await analyze.analyze_structure_symmetry(make_rocksalt(), { symprec: 1e-4 })
  expect(stub.posted).toStrictEqual([])
  expect(analyze_cell).toHaveBeenCalledOnce()
})
