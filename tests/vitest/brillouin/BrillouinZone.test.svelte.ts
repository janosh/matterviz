import BrillouinZone from '#lib/brillouin/BrillouinZone.svelte'
import { compute_brillouin_zone } from '#lib/brillouin/compute.ts'
import { high_symmetry_kpath, kpath_to_k_path_data } from '#lib/brillouin/kpath.ts'
import type { BrillouinZoneData, BZOrder } from '#lib/brillouin/types.ts'
import { cross_3d, dot, type Matrix3x3, reciprocal_lattice, subtract } from '#lib/math.ts'
import type * as symmetry from '#lib/symmetry/analyze.ts'
import { type ComponentProps, createRawSnippet, flushSync, mount, tick, unmount } from 'svelte'
import { set_download_handler } from 'svelte-widgets/browser'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vite-plus/test'
import {
  bind_props,
  click_export,
  create_drop_event,
  doc_query,
  keydown,
  mock_fullscreen,
  mock_parse_worker,
  expect_shortcuts_in_pane,
} from '../setup.ts'
import { cubic_matrix, fcc_cell, init_moyo_for_tests, make_crystal } from '../test-fixtures.ts'
import type { SimpleSite } from '../test-fixtures.ts'

beforeEach(mock_parse_worker)

// The IBZ needs moyo's point group; stand in for the WASM analysis so a test can make it fail
const analyze_structure_symmetry = vi.hoisted(() => vi.fn())
vi.mock(`#lib/symmetry/analyze.ts`, async (original) => ({
  ...(await original<typeof symmetry>()),
  analyze_structure_symmetry,
}))
// moyo's real analysis, for tests that let it run
const real_analyze = async () => {
  await init_moyo_for_tests()
  const actual = await vi.importActual<typeof symmetry>(`#lib/symmetry/analyze.ts`)
  return actual.analyze_structure_symmetry
}

let mounted_component: ReturnType<typeof mount> | undefined

const unmount_zone = async () => {
  if (mounted_component) await unmount(mounted_component)
  mounted_component = undefined
}
afterEach(async () => {
  await unmount_zone()
})
// mounts the viewer on (possibly live $state) props, unmounted again after each test
const mount_zone = (props: ComponentProps<typeof BrillouinZone>) => {
  mounted_component = mount(BrillouinZone, { target: document.body, props })
}

const si_site: SimpleSite[] = [[`Si`, [0, 0, 0]]]
const poscar = `cubic
1.0
3 0 0
0 3 0
0 0 3
Si
1
Direct
0 0 0
`
const cubic = make_crystal(3, si_site)
// A coplanar lattice has no reciprocal lattice, so no zone can be derived from it
const coplanar = make_crystal(
  [
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
  ],
  si_site,
)
// A zone of a different lattice so it cannot be confused with one computed from `cubic`
const external = compute_brillouin_zone(
  reciprocal_lattice(cubic_matrix(5), { two_pi: true }),
  1,
)

// for the first draw's camera: the resize observer first reports after a frame
test(`the shell is sized before the first resize report`, () => {
  const spies = ([`clientWidth`, `clientHeight`] as const).map((side, idx) =>
    vi.spyOn(HTMLElement.prototype, side, `get`).mockReturnValue([320, 240][idx]),
  )
  onTestFinished(() => spies.forEach((spy) => spy.mockRestore()))
  const size = $state({ width: 0, height: 0 })
  mount_zone(bind_props({ structure: cubic }, size))
  flushSync()
  expect(size).toStrictEqual({ width: 320, height: 240 })
})

test(`loads dropped structures and reports their provenance`, async () => {
  const on_file_load = vi.fn()
  const props = $state({ structure: undefined as typeof cubic | undefined, on_file_load })
  mount_zone(props)
  await tick()
  const file = new File([poscar], `cubic.poscar`)
  document.querySelector(`.brillouin-zone`)?.dispatchEvent(create_drop_event(file))
  await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
  expect(props.structure?.lattice.a).toBe(3)
  expect(on_file_load).toHaveBeenCalledWith(
    expect.objectContaining({
      filename: file.name,
      source_filename: file.name,
      file,
      bz_data: expect.objectContaining({ order: 1 }),
    }),
  )
})

// A dropped file is no stream: with the IBZ shown, the second file's load must report its own
// zone, not the one of the last analyzed structure kept up for streamed updates
test(`a second dropped file reports its own zone while the IBZ is shown`, async () => {
  const analyze = await real_analyze()
  analyze_structure_symmetry.mockImplementation(analyze)
  const on_file_load = vi.fn()
  const props = $state({
    structure: undefined as typeof cubic | undefined,
    show_ibz: true,
    on_file_load,
    ibz_data: null as ComponentProps<typeof BrillouinZone>[`ibz_data`],
  })
  mount_zone(props)
  await tick()
  const drop = (text: string, name: string) =>
    document
      .querySelector(`.brillouin-zone`)
      ?.dispatchEvent(create_drop_event(new File([text], name)))
  drop(poscar, `a3.poscar`)
  await vi.waitFor(() => expect(props.ibz_data).not.toBeNull())
  drop(
    poscar.replaceAll(`3 0 0`, `5 0 0`).replace(`0 3 0`, `0 5 0`).replace(`0 0 3`, `0 0 5`),
    `a5.poscar`,
  )
  await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledTimes(2))
  expect(props.structure?.lattice.a).toBe(5)
  expect(on_file_load.mock.calls[1][0].bz_data.volume).toBeCloseTo(external.volume, 8)
})

// A host on_file_drop owns whatever it stores in `structure`; that value must not read as a
// caller-supplied one that cancels the URL, or a second source would never be fetched (the
// on_file_load path is covered by the failing-callback test below)
test(`loads a second source when a host on_file_drop set the structure`, async () => {
  vi.spyOn(globalThis, `fetch`).mockImplementation(() => Promise.resolve(new Response(poscar)))
  const on_file_drop = vi.fn((_content: string | ArrayBuffer, _filename: string) => {
    props.structure = cubic
  })
  const props = $state({
    source: `http://x/a.poscar`,
    structure: undefined as typeof cubic | undefined,
    on_file_drop,
  })
  mount_zone(props)
  await vi.waitFor(() => expect(on_file_drop).toHaveBeenCalledTimes(1))
  await tick()
  props.source = `http://x/b.poscar`
  await vi.waitFor(() => expect(on_file_drop).toHaveBeenCalledTimes(2))
  expect(on_file_drop.mock.calls.map((call) => call[1])).toStrictEqual([
    `a.poscar`,
    `b.poscar`,
  ])
})

test(`a failing load callback keeps the parsed value and URL ownership`, async () => {
  vi.spyOn(globalThis, `fetch`).mockImplementation(() => Promise.resolve(new Response(poscar)))
  const on_file_load = vi.fn((data: { filename?: string }) => {
    if (data.filename === `a.poscar`) throw new Error(`host exploded`)
  })
  const on_error = vi.fn()
  const props = $state({
    source: `http://x/a.poscar`,
    structure: undefined as typeof cubic | undefined,
    on_file_load,
    on_error,
  })
  mount_zone(props)
  await vi.waitFor(() =>
    expect(on_error).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: `a.poscar`,
        error_msg: `on_file_load failed for a.poscar: host exploded`,
      }),
    ),
  )
  expect(props.structure?.sites).toHaveLength(1)
  props.source = `http://x/b.poscar`
  await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledTimes(2))
  expect(on_file_load).toHaveBeenLastCalledWith(
    expect.objectContaining({ filename: `b.poscar` }),
  )
})

test.each([{ data: poscar, filename: `inline.poscar` }, new File([poscar], `local.poscar`)])(
  `reports loading while source %o is parsed`,
  async (source) => {
    const on_file_load = vi.fn()
    const props = $state({ source, loading: false, on_file_load })
    mount_zone(props)
    flushSync()
    // Parsing is asynchronous, so the spinner covers at least one microtask
    expect(props.loading).toBe(true)
    expect(doc_query(`.task-status.overlay [role="status"]`).textContent?.trim()).toBe(
      `Loading structure...`,
    )
    expect(document.querySelector(`.task-status.overlay :is(progress, button)`)).toBeNull()
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledTimes(1))
    expect(props.loading).toBe(false)
    expect(on_file_load.mock.calls[0][0].bz_data?.order).toBe(1)
  },
)

test(`ignores a stale async on_file_drop failure`, async () => {
  vi.spyOn(globalThis, `fetch`).mockImplementation(() => Promise.resolve(new Response(poscar)))
  const first_drop = Promise.withResolvers<undefined>()
  const second_drop = Promise.withResolvers<undefined>()
  const completed_filenames: string[] = []
  const on_file_drop = vi.fn(async (_content: string | ArrayBuffer, filename: string) => {
    await (filename === `a.poscar` ? first_drop.promise : second_drop.promise)
    completed_filenames.push(filename)
  })
  const on_error = vi.fn()
  const props = $state({ source: `http://x/a.poscar`, on_file_drop, on_error })
  mount_zone(props)
  await vi.waitFor(() => expect(on_file_drop).toHaveBeenCalledTimes(1))

  props.source = `http://x/b.poscar`
  await vi.waitFor(() => expect(on_file_drop).toHaveBeenCalledTimes(2))
  first_drop.reject(new Error(`stale parse failure`))
  second_drop.resolve(undefined)
  await vi.waitFor(() => {
    expect(completed_filenames).toStrictEqual([`b.poscar`])
    expect(on_error).not.toHaveBeenCalled()
  })
})

// The file viewer mounts the component with only {k_lattice, vertices, faces}: the zone renders
// on its own rather than asking for a structure file
test(`a caller-supplied bz_data without a structure renders the zone`, async () => {
  const { children, rendered } = zone_probe()
  mount_zone({ bz_data: external, children, info_pane_open: true })
  await tick()
  await tick()
  expect(rendered()).toBe(external)
  const viewer = document.body.querySelector(`.brillouin-zone`)
  expect(viewer?.textContent).not.toContain(`Drop a structure file`)
  expect(viewer?.querySelector(`.control-buttons`)).not.toBeNull()
  // Zone-only info rows; the real lattice needs a structure
  expect(viewer?.textContent).toContain(`Vertices / Faces`)
  expect(viewer?.textContent).not.toContain(`Real Lattice`)
})

// A coplanar lattice has no reciprocal lattice: the viewer must report that (error_msg +
// on_error) rather than render NaN geometry or quietly show nothing
test(`reports a singular lattice and clears the error once a structure derives again`, async () => {
  const { props, rendered, error } = await mount_until_error({ structure: coplanar })
  expect(error).toMatch(/BZ computation failed: .*singular/)
  expect(props.error_msg).toMatch(/singular/)
  expect(doc_query(`.brillouin-zone > .viewer-error [role="alert"]`).textContent).toMatch(
    /singular/,
  )

  props.structure = cubic
  await vi.waitFor(() => expect(rendered()?.order).toBe(1))
  expect(props.error_msg).toBeUndefined()
})

test(`reports an out-of-range bz_order instead of clamping it`, async () => {
  // e.g. a JSON file's order, which the BZOrder type can't vet
  const { error } = await mount_until_error({ structure: cubic, bz_order: 4 as BZOrder })
  expect(error).toMatch(/BZ computation failed: .*order must be 1, 2 or 3, got 4/)
})

// The zone the component renders, observed through its `children` snippet (the derived zone
// is never written back to the `bz_data` prop). The snippet type is intersected with
// HTMLAttributes' argument-less Snippet, hence the cast.
function zone_probe() {
  let rendered: BrillouinZoneData | undefined
  const children = createRawSnippet<[{ bz_data?: BrillouinZoneData }]>((get) => ({
    render: () => `<span></span>`,
    setup: () => {
      $effect(() => {
        rendered = get().bz_data
      })
    },
  })) as ComponentProps<typeof BrillouinZone>[`children`]
  return { children, rendered: () => rendered }
}

// Mounts the viewer with a zone probe and waits for its first on_error report
async function mount_until_error(init: {
  structure: typeof cubic
  show_ibz?: boolean
  bz_order?: BZOrder
}) {
  const on_error = vi.fn()
  const { children, rendered } = zone_probe()
  const props = $state({
    ...init,
    on_error,
    children,
    error_msg: undefined as string | undefined,
  })
  mount_zone(props)
  await vi.waitFor(() => expect(on_error).toHaveBeenCalledTimes(1))
  return { props, rendered, error: on_error.mock.calls[0][0].error_msg }
}

test(`recomputes the zone when bz_order or the structure changes`, async () => {
  const { children, rendered } = zone_probe()
  const props = $state<{
    structure: typeof cubic
    bz_order: BZOrder
    children: typeof children
  }>({ structure: cubic, bz_order: 1, children })
  mount_zone(props)
  await vi.waitFor(() => expect(rendered()?.order).toBe(1))
  const first_volume = rendered()?.volume ?? 0
  expect(first_volume).toBeCloseTo(((2 * Math.PI) / 3) ** 3, 8)

  props.bz_order = 2
  await vi.waitFor(() => expect(rendered()?.order).toBe(2))
  expect(rendered()?.volume).toBeGreaterThan(first_volume)

  props.bz_order = 1
  props.structure = make_crystal(6, si_site)
  // Doubling the cell halves every reciprocal vector: 1/8 of the first zone's volume
  await vi.waitFor(() => expect(rendered()?.volume).toBeCloseTo(first_volume / 8, 8))
})

// the Python package's BrillouinZoneWidget(structure=..., bz_data=...) hands over both: the user's zone
// must be rendered as-is and never overwritten by (or replaced with) the structure-derived one
test(`a caller-supplied bz_data wins over the structure-derived zone and is never written back`, async () => {
  const { children, rendered } = zone_probe()
  // Getter/setter props stand in for a bound parent: the getter hands the zone over by
  // identity (a deep $state would proxy it) and any write-back would hit the setter
  const set_bz_data = vi.fn()
  const props = $state<{ bz_order: BZOrder; supplied: boolean }>({
    bz_order: 1,
    supplied: true,
  })
  mount_zone({
    structure: cubic,
    children,
    get bz_order() {
      return props.bz_order
    },
    set bz_order(value) {
      props.bz_order = value
    },
    get bz_data() {
      return props.supplied ? external : undefined
    },
    set bz_data(value) {
      set_bz_data(value)
    },
  })
  await tick()
  await tick()
  expect(rendered()).toBe(external)

  // Order changes only affect the derived zone; the external one keeps rendering
  props.bz_order = 2
  await tick()
  await tick()
  expect(rendered()).toBe(external)

  // Clearing it falls back to the zone derived from the structure at the current order
  props.supplied = false
  await vi.waitFor(() => expect(rendered()?.order).toBe(2))
  expect(rendered()?.volume).toBeGreaterThan(((2 * Math.PI) / 3) ** 3)
  expect(set_bz_data).not.toHaveBeenCalled()
})

// The caller's zone is what renders, so a structure whose own zone cannot be derived must not
// raise the fatal error that blanks the viewer
test(`a caller-supplied bz_data keeps rendering when the structure's zone fails to compute`, async () => {
  const on_error = vi.fn()
  const props = $state({
    structure: coplanar,
    bz_data: external,
    on_error,
    error_msg: undefined as string | undefined,
  })
  mount_zone(props)
  await tick()
  await tick()
  expect(props.error_msg).toBeUndefined()
  expect(on_error).not.toHaveBeenCalled()
  // deep $state proxies the zone, so compare by value
  expect(props.bz_data.volume).toBe(external.volume)
  expect(document.body.querySelector(`.brillouin-zone`)?.textContent).not.toMatch(/singular/)
})

// The IBZ is an optional overlay, so its failure must not blank the whole viewer
test(`an IBZ failure keeps the zone rendered and clears once show_ibz is off`, async () => {
  analyze_structure_symmetry.mockRejectedValue(new Error(`degenerate point group`))
  const { props, rendered, error } = await mount_until_error({
    structure: cubic,
    show_ibz: true,
  })
  expect(error).toMatch(/IBZ computation failed: .*degenerate/)
  expect(props.error_msg).toBeUndefined()
  expect(rendered()?.vertices).toHaveLength(8) // a cube
  const viewer = document.body.querySelector(`.brillouin-zone`)
  expect(viewer?.querySelector(`.status-message.warning`)?.textContent).toMatch(/degenerate/)
  expect(viewer?.querySelector(`.control-buttons`)).not.toBeNull() // zone chrome still up

  props.show_ibz = false
  await vi.waitFor(() => expect(viewer?.querySelector(`.status-message`)).toBeNull())
})

// A structure change (a notebook slider streaming it) keeps the previous zone, IBZ wedge and
// default k-path, all of the structure the last symmetry result belongs to, until the new one
// lands: no blink of wedge and path, no flip of a conventional cell's primitive zone to its own
// and back, and never the new zone with the old wedge. A slow info-pane analysis for a replaced
// structure never overwrites the current space group.
const identity_op = { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] }
test(`a structure change keeps the previous zone and IBZ until its symmetry lands`, async () => {
  const analyze = await real_analyze()
  const pending = Promise.withResolvers<unknown>()
  analyze_structure_symmetry
    .mockImplementationOnce(analyze)
    .mockReturnValueOnce(pending.promise)
  const { children, rendered } = zone_probe()
  const state = $state({
    structure: fcc_cell(4),
    show_ibz: true,
    default_k_path: true,
    children,
    ibz_data: null as ComponentProps<typeof BrillouinZone>[`ibz_data`],
  })
  mount_zone(state)
  await vi.waitFor(() => expect(state.ibz_data).not.toBeNull())
  const [zone, wedge] = [rendered(), state.ibz_data]
  // the default path's primitive zone: a quarter of the conventional cell's reciprocal volume
  expect(zone?.volume).toBeCloseTo(4 * ((2 * Math.PI) / 4) ** 3, 8)
  const next = fcc_cell(4.2)
  state.structure = next
  flushSync()
  expect([rendered(), state.ibz_data]).toStrictEqual([zone, wedge])
  pending.resolve(await analyze(next))
  await vi.waitFor(() =>
    expect(rendered()?.volume).toBeCloseTo(4 * ((2 * Math.PI) / 4.2) ** 3, 8),
  )
  expect(state.ibz_data?.volume).toBeCloseTo((rendered()?.volume ?? 0) / 48, 8)
})

// A caller's zone follows its structure at once, so a previous structure's symmetry must not
// meet it: no wedge cut with the old rotations, no default path rejecting the new zone
test(`a caller's bz_data updated with its structure never meets the old symmetry`, async () => {
  const analyze = await real_analyze()
  const primitive_zone = async (structure: ReturnType<typeof fcc_cell>) =>
    compute_brillouin_zone(
      high_symmetry_kpath(structure.lattice.matrix, await analyze(structure)).k_lattice,
      1,
    )
  const [first, next] = [fcc_cell(4), fcc_cell(4.2)]
  const pending = Promise.withResolvers<unknown>()
  analyze_structure_symmetry
    .mockImplementationOnce(analyze)
    .mockReturnValueOnce(pending.promise)
  const state = $state({
    structure: first,
    bz_data: await primitive_zone(first),
    show_ibz: true,
    default_k_path: true,
    ibz_data: null as ComponentProps<typeof BrillouinZone>[`ibz_data`],
  })
  mount_zone(state)
  const wedge_ratio = () => ((state.ibz_data?.volume ?? 0) * 48) / state.bz_data.volume
  await vi.waitFor(() => expect(wedge_ratio()).toBeCloseTo(1, 9))
  Object.assign(state, { structure: next, bz_data: await primitive_zone(next) })
  flushSync()
  expect(document.body.querySelector(`.k-path-error`)).toBeNull()
  expect(state.ibz_data).toBeNull()
  pending.resolve(await analyze(next))
  await vi.waitFor(() => expect(wedge_ratio()).toBeCloseTo(1, 9))
})

test(`the info pane ignores a symmetry result for a replaced structure`, async () => {
  const late = Promise.withResolvers<unknown>()
  analyze_structure_symmetry
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ operations: [identity_op], hm_symbol: `NEW` })
  const state = $state({ structure: cubic, info_pane_open: true })
  mount_zone(state)
  await tick()
  state.structure = make_crystal(4, si_site)
  await vi.waitFor(() => expect(document.body.textContent).toContain(`(NEW)`))
  late.resolve({ operations: [identity_op], hm_symbol: `OLD` })
  await tick()
  await tick()
  expect(document.body.textContent).toContain(`(NEW)`)
  expect(document.body.textContent).not.toContain(`(OLD)`)
})

// Wiring check that a real viewer picks up the shared shortcut; the full key contract
// (chords, repeats, nesting) is covered in layout/FullscreenButton.test
test(`hovering the zone and pressing f fullscreens it`, async () => {
  mock_fullscreen()
  const props = $state({ structure: cubic, fullscreen: false })
  mount_zone(props)
  await tick()
  const zone = doc_query(`.brillouin-zone`)
  zone.dispatchEvent(new PointerEvent(`pointerenter`))
  globalThis.dispatchEvent(new KeyboardEvent(`keydown`, { key: `f` }))
  await tick()
  expect(props.fullscreen).toBe(true)
})

// hovered follows the pointer without displacing a caller's own pointer handlers
test(`hovered tracks the pointer alongside a caller's onpointerenter/leave`, async () => {
  const [onpointerenter, onpointerleave] = [vi.fn(), vi.fn()]
  const props = $state({ structure: cubic, hovered: false, onpointerenter, onpointerleave })
  mount_zone(props)
  await tick()
  const zone = doc_query(`.brillouin-zone`)
  for (const [type, handler, hovered] of [
    [`pointerenter`, onpointerenter, true],
    [`pointerleave`, onpointerleave, false],
  ] as const) {
    zone.dispatchEvent(new PointerEvent(type))
    await tick()
    expect([props.hovered, handler.mock.calls.length]).toStrictEqual([hovered, 1])
  }
})

test.each([
  [false, false, undefined],
  [true, false, undefined],
  [false, true, undefined],
  [false, false, { hidden: [`info-pane` as const] }],
])(
  `i toggles the info pane unless canceled=%s, composing=%s or show_controls=%j hides it`,
  async (canceled, is_composing, show_controls) => {
    const state = $state({ info_pane_open: true, show_controls })
    mount_zone(state)
    await tick()
    const event = new KeyboardEvent(`keydown`, {
      key: `i`,
      isComposing: is_composing,
      cancelable: true,
      bubbles: true,
    })
    if (canceled) event.preventDefault()
    doc_query(`.brillouin-zone`).dispatchEvent(event)
    await tick()
    expect(state.info_pane_open).toBe(canceled || is_composing || Boolean(show_controls))
  },
)

// No viewer binding: the mounted pane's own Escape layer claims the key first
test(`Escape closes the open info pane`, async () => {
  const state = $state({ bz_data: external, info_pane_open: true })
  mount_zone(state)
  await tick()
  expect_shortcuts_in_pane(document, `.bz-info-pane`, [`viewer`, `camera`, `brillouin`])
  doc_query(`.brillouin-zone`).dispatchEvent(keydown(`Escape`, { cancelable: true }))
  await tick()
  expect(state.info_pane_open).toBe(false)
})

test(`export pane saves the zone geometry as JSON named by its order`, async () => {
  const save = vi.fn()
  onTestFinished(set_download_handler(save))
  mount_zone({ structure: cubic })
  await vi.waitFor(() => expect(document.querySelector(`.bz-export-toggle`)).not.toBeNull())
  expect(await click_export(`JSON`)).toStrictEqual([`PNG`, `WebP`, `JPEG`, `SVG`, `JSON`])
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
  const [json, filename, mime] = save.mock.calls[0]
  expect([filename, mime]).toStrictEqual([
    `brillouin-zone-bz-order-1.json`,
    `application/json`,
  ])
  expect(Object.keys(JSON.parse(json))).toStrictEqual([
    `order`,
    `volume`,
    `vertices`,
    `faces`,
    `edges`,
    `reciprocal_lattice`,
  ])
})

// The default high-symmetry path needs symmetry only while no band k_path is given; its
// failures are a notice over the still-rendered zone, like the IBZ's
test.each([
  [`analyzes symmetry and reports a failed default path`, undefined, 1],
  [
    `skips the analysis when a band k_path is given`,
    { points: [], labels: [], branches: [] },
    0,
  ],
])(`default_k_path %s`, async (_desc, k_path, n_calls) => {
  analyze_structure_symmetry.mockRejectedValue(new Error(`no space group`))
  const { children, rendered } = zone_probe()
  mount_zone({ structure: cubic, default_k_path: true, k_path, children })
  await vi.waitFor(() => expect(rendered()?.order).toBe(1))
  await tick()
  expect(analyze_structure_symmetry).toHaveBeenCalledTimes(n_calls)
  const notice = () => document.body.querySelector(`.k-path-error`)?.textContent
  if (n_calls)
    await vi.waitFor(() => expect(notice()).toMatch(/Default k-path failed: no space group/))
  else expect(notice()).toBeUndefined()
})

// On a conventional cell some standard path points (fcc X, bcc H) lie outside the cell's own
// zone, so with the default path shown the zone and IBZ are its primitive cell's
const bcc_sites: SimpleSite[] = [
  [`Fe`, [0, 0, 0]],
  [`Fe`, [0.5, 0.5, 0.5]],
]
test.each([
  [`fcc`, fcc_cell(4)],
  [`bcc`, make_crystal(4, bcc_sites)],
])(`default k-path of a conventional %s cell lies in the zone`, async (_name, structure) => {
  const analyze = await real_analyze()
  analyze_structure_symmetry.mockImplementationOnce(analyze)
  const { matrix } = structure.lattice
  const { points } = kpath_to_k_path_data(
    high_symmetry_kpath(matrix, await analyze(structure)),
  )
  // path points outside a convex zone: in front of a face plane (Γ is inside) by over 1e-9
  const n_outside = ({ vertices, faces }: BrillouinZoneData) =>
    points.filter((point) =>
      faces.some(([idx0, idx1, idx2]) => {
        const [v0, v1, v2] = [idx0, idx1, idx2].map((idx) => vertices[idx])
        const normal = cross_3d(subtract(v1, v0), subtract(v2, v0))
        const height = Math.sign(dot(normal, v0)) * dot(normal, subtract(point, v0))
        return height > 1e-9 * Math.hypot(...normal)
      }),
    ).length
  const own_zone = compute_brillouin_zone(reciprocal_lattice(matrix, { two_pi: true }), 1)
  expect(n_outside(own_zone)).toBeGreaterThan(0)
  const { children, rendered } = zone_probe()
  const ibz_data = null as ComponentProps<typeof BrillouinZone>[`ibz_data`]
  const source = { data: JSON.stringify(structure), filename: `cell.json` }
  const on_file_load = vi.fn()
  const ibz = { show_ibz: true, ibz_data, on_file_load }
  const props = $state({ source, default_k_path: true, children, ...ibz })
  mount_zone(props)
  // the point group, carried into the primitive basis, still cuts the 1/48 wedge
  const wedge_ratio = (wedge?: typeof ibz_data, zone?: BrillouinZoneData) =>
    ((wedge?.volume ?? 0) * 48) / (zone?.volume ?? 1)
  await vi.waitFor(() => {
    const zone = rendered()
    expect([zone && n_outside(zone), wedge_ratio(props.ibz_data, zone)]).toStrictEqual([
      0,
      expect.closeTo(1, 9),
    ])
  })
  // a load publishes the input cell's zone, then once more the primitive one it switched to
  expect(on_file_load.mock.calls.map(([data]) => data.bz_data)).toStrictEqual([
    own_zone,
    rendered(),
  ])
  // a supplied zone gets the IBZ rotations in its own basis (the primitive one still cuts 1/48),
  // and one of another lattice (even of equal volume) rejects the standard path rather than
  // drawing it outside the zone
  const primitive_zone = rendered()
  const equal_volume = primitive_zone?.k_lattice.map((row, idx) =>
    row.map((val) => val * [2, 0.5, 1][idx]),
  ) as Matrix3x3
  for (const [bz_data, path] of [
    [primitive_zone, false],
    [own_zone, true],
    [compute_brillouin_zone(equal_volume, 1), true],
  ] as const) {
    await unmount_zone()
    analyze_structure_symmetry.mockImplementationOnce(analyze)
    const supplied = $state({ structure, bz_data, default_k_path: path, ...ibz })
    mount_zone(supplied)
    const path_error = () => document.body.querySelector(`.k-path-error`)?.textContent
    await vi.waitFor(() =>
      path
        ? expect(path_error()).toMatch(/not the primitive zone/)
        : expect(wedge_ratio(supplied.ibz_data, bz_data)).toBeCloseTo(1, 9),
    )
  }
  // a throw from the delayed primitive-zone notification reaches on_error like the first one's
  await unmount_zone()
  analyze_structure_symmetry.mockImplementationOnce(analyze)
  const on_error = vi.fn()
  const throw_second = vi.fn(() => {
    if (throw_second.mock.calls.length > 1) throw new Error(`host exploded`)
  })
  const loader = { source, default_k_path: true, on_file_load: throw_second, on_error }
  mount_zone(loader)
  await vi.waitFor(() =>
    expect(on_error).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: `cell.json`,
        error_msg: `on_file_load failed for cell.json: host exploded`,
      }),
    ),
  )
})
