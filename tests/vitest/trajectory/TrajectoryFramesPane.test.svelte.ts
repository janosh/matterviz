import type { Site } from '#lib/structure/index.ts'
import type {
  TrajectoryFrame,
  TrajectoryMetadata,
  TrajectoryRun,
} from '#lib/trajectory/index.ts'
import { trajectory_from_frames } from '#lib/trajectory/runs/memory.ts'
import TrajectoryFramesPane from '#lib/trajectory/TrajectoryFramesPane.svelte'
import { flushSync, mount, tick } from 'svelte'
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import { doc_query, fire, keydown, set_input } from '../setup.ts'
import { make_crystal, make_trajectory_frame, with_property_rows } from '../test-fixtures.ts'

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

const FORMULAS = [`Cr4 Te8 O22`, `Na1 Cl1`, `Fe2 O3`, `Cu1 Au1`]
// A structure collection: each frame a different crystal (cell, site count) with its ICSD id,
// every second one with a half-occupied site, and every third one with no formula
const collection_frame = (frame_idx: number): TrajectoryFrame => ({
  structure: make_crystal(4 + (frame_idx % 3), [
    { element: `Na`, abc: [0, 0, 0], occu: frame_idx % 2 ? 0.5 : 1 },
    ...Array.from({ length: frame_idx % 4 }, (_unused, idx) => ({
      element: `Cl`,
      abc: [0.5, 0.1 * idx, 0.5] as const,
    })),
  ]),
  step: frame_idx,
  metadata: {
    icsd_id: `icsd_${String(frame_idx + 1).padStart(6, `0`)}`,
    ...(frame_idx % 3 !== 2 && { formula: FORMULAS[frame_idx % FORMULAS.length] }),
    energy: -frame_idx,
  },
})
const collection = (n_frames: number) =>
  trajectory_from_frames(
    Array.from({ length: n_frames }, (_unused, idx) => collection_frame(idx)),
  )

// Rendered body rows (not the virtual spacers) and the frame number in their first cell
const body_rows = () =>
  [...document.querySelectorAll<HTMLElement>(`.trajectory-frames-pane tbody tr`)].filter(
    (row) => row.querySelector(`td`) && !row.matches(`.virtual-spacer, .empty-row`),
  )
const row_texts = () => body_rows().map((row) => row.textContent?.trim() ?? ``)
const frame_of = (row: HTMLElement) => row.querySelector(`td`)?.textContent?.trim()
const header_texts = () =>
  [...document.querySelectorAll(`.trajectory-frames-pane thead th`)].map(
    (cell) => cell.textContent?.trim() ?? ``,
  )
const heading = () => doc_query(`.trajectory-frames-pane h4`).textContent

type PaneProps = {
  run: TrajectoryRun
  current_step_idx: number
  pane_open: boolean
  property_rows?: readonly TrajectoryMetadata[]
  properties_complete?: boolean
  on_frame_select: (frame_idx: number) => void
}
const mount_pane = async (run: TrajectoryRun, overrides: Partial<PaneProps> = {}) => {
  const props = $state<PaneProps>({
    run,
    current_step_idx: 0,
    pane_open: true,
    on_frame_select: vi.fn(),
    ...overrides,
  })
  mount(TrajectoryFramesPane, { target: document.body, props })
  await tick()
  return props
}

test(`lists frames with label, sites and the leading varying property columns`, async () => {
  await mount_pane(collection(4))
  // labels as the union over rows (frame 3 has no formula); steps equal frame indices, so no
  // step column; energy, volume and density lead the varying properties, a/b/c start hidden
  const headers = header_texts()
  expect(headers.slice(0, 4)).toEqual([`Frame`, `icsd_id`, `formula`, `Sites`])
  expect(headers.slice(4).map((text) => text.split(/[\s(]/)[0])).toEqual([
    `Energy`,
    `Volume`,
    `Density`,
  ])
  expect(heading()).toContain(`4 frames`)
  // Cr4 rendered with a subscript
  expect(document.querySelector(`.trajectory-frames-pane tbody sub`)?.textContent).toBe(`4`)
  // site counts and disorder arrive as visible rows are decoded
  await vi.waitFor(() => expect(row_texts()[3]).toMatch(/icsd_000004.*\b4\b\s*disordered/))
  expect(row_texts().map((text) => text.includes(`disordered`))).toEqual([
    false,
    true,
    false,
    true,
  ])
})

test(`a step column shows where recorded steps differ from frame indices`, async () => {
  const run = collection(2)
  const rows = run.properties.rows.map((row) => ({ ...row, step: row.frame_number * 10 }))
  await mount_pane(with_property_rows(run, rows))
  expect(header_texts().slice(0, 2)).toEqual([`Frame`, `Step`])
  expect(body_rows()[1].querySelectorAll(`td`)[1].textContent?.trim()).toBe(`10`)
})

// The Sites cell flags a site of several elements or below full occupancy, as the exporters do
const species = (...entries: [string, number, number?][]): Site[`species`] =>
  entries.map(([element, occu, oxidation_state]) => ({
    element: element as Site[`species`][number][`element`],
    occu,
    ...(oxidation_state !== undefined && { oxidation_state }),
  }))
// oxfmt-ignore
test.each([
  [`fully occupied`, species([`H`, 1]), false],
  [`half occupied site`, species([`H`, 0.5]), true],
  [`mixed elements`, species([`H`, 0.5], [`Li`, 0.5]), true],
  // one element over two oxidation states is still one full site
  [`mixed valence`, species([`Fe`, 0.5, 2], [`Fe`, 0.5, 3]), false],
  // printed to 3 decimals
  [`occupancies summing to 0.999`, species([`H`, 0.333], [`H`, 0.333], [`H`, 0.333]), false],
])(`%s: disordered %s`, async (_name, site_species, disordered) => {
  const frames = [0, 1].map((step) => make_trajectory_frame(step, 3))
  frames[1].structure.sites[0].species = site_species
  await mount_pane(trajectory_from_frames(frames))
  await vi.waitFor(() => expect(row_texts()[1]).toMatch(/\b3\b/))
  expect(row_texts()[1].includes(`disordered`)).toBe(disordered)
})

describe(`search`, () => {
  const search = async (query: string) => {
    set_input(
      doc_query<HTMLInputElement>(`.trajectory-frames-pane input[type="search"]`),
      query,
    )
    flushSync()
    await vi.advanceTimersByTimeAsync(200)
    await tick()
  }

  // oxfmt-ignore
  test.each([
    [`icsd_000002`, [`2`], `1 of 12 frames match`],
    [`Fe2`, [`7`, `11`], `2 of 12 frames match`], // frame 3 has no formula
    [`cl`, [`2`, `10`], `2 of 12 frames match`], // case-insensitive; frame 6 has no formula
    [`12`, [`12`], `1 of 12 frames match`], // frame number (icsd ids are zero-padded: 000012)
    [`nothing`, [], `0 of 12 frames match`],
  ])(`%s matches frames %j`, async (query, frames, count) => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    await mount_pane(collection(12))
    await search(query)
    expect(body_rows().map(frame_of)).toEqual(frames)
    expect(heading()).toContain(count)
  })
})

test(`click or Enter on a row selects its frame, the current frame row is highlighted`, async () => {
  const props = await mount_pane(collection(6), { current_step_idx: 2 })
  const highlighted = () =>
    body_rows()
      .filter((row) => row.classList.contains(`hovered`))
      .map(frame_of)
  expect(highlighted()).toEqual([`3`])
  await fire(body_rows()[4].querySelector(`td`))
  expect(props.on_frame_select).toHaveBeenLastCalledWith(4)
  await fire(body_rows()[1], keydown(`Enter`))
  expect(props.on_frame_select).toHaveBeenLastCalledWith(1)
  props.current_step_idx = 5
  await tick()
  expect(highlighted()).toEqual([`6`])
})

test(`rows streaming in update the table and its loading notice`, async () => {
  const run = collection(5)
  const rows = run.properties.rows
  const props = await mount_pane(run, {
    property_rows: rows.slice(0, 2),
    properties_complete: false,
  })
  expect(heading()).toContain(`2 frames`)
  expect(document.body.textContent).toContain(`Reading frames: 2 of 5 so far`)
  props.property_rows = rows
  props.properties_complete = true
  await tick()
  expect(heading()).toContain(`5 frames`)
  expect(document.body.textContent).not.toContain(`Reading frames`)
  // a complete sample (HDF5's sampled_property_rows) still says it is not the whole run
  props.property_rows = [rows[0], rows[2], rows[4]]
  await tick()
  expect(document.body.textContent).toContain(`Sampled frames: 3 of 5`)
})

test(`decodes only frames whose rows render, none of frames over 5000 sites`, async () => {
  const n_frames = 2000
  const run = collection(4)
  const read_frame = vi.fn(run.read_frame)
  // 2000 rows pointing at 4 real frames: the virtual window renders a few dozen of them
  const big = with_property_rows(
    { ...run, read_frame: (idx, ...rest) => read_frame(idx % 4, ...rest) },
    Array.from({ length: n_frames }, (_unused, frame_number) => ({
      frame_number,
      step: frame_number,
      properties: {},
    })),
    n_frames,
  )
  await mount_pane(big)
  await vi.waitFor(() => expect(read_frame).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(read_frame.mock.calls.length).toBeLessThan(200)
  document.body.replaceChildren()

  const too_big = vi.fn(run.read_frame)
  await mount_pane({ ...run, atom_count: 5001, read_frame: too_big })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(too_big).not.toHaveBeenCalled()
  expect(header_texts()).not.toContain(`Sites`)
})

test(`a closed pane builds no table`, async () => {
  await mount_pane(collection(3), { pane_open: false })
  expect(document.querySelector(`.trajectory-frames-pane table`)).toBeNull()
  expect(doc_query(`.trajectory-frames-toggle`).getAttribute(`aria-label`)).toBe(
    `Open frame list`,
  )
})
