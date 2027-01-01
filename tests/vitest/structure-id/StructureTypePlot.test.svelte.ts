import type { StructureIdResult } from '#lib/structure-id/index.ts'
import { compute_structure_id } from '#lib/structure-id/compute-structure-id.ts'
import StructureTypePlot from '#lib/structure-id/StructureTypePlot.svelte'
import * as async_compute from '#lib/structure-id/async-compute.svelte.ts'
import type { StructureInput } from '#lib/plot/core/structure-input.ts'
import { type ComponentProps, flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vite-plus/test'
import { bind_props, create_drop_event, mount_sized } from '../setup.ts'
import { BAD_ROW_CIF } from '../test-fixtures.ts'
import { make_bcc, make_fcc, make_hcp } from './lattices.ts'

// Mounting BarPlot in happy-dom costs seconds, so every case here earns its mount
describe(`StructureTypePlot`, () => {
  let mounted: ReturnType<typeof mount>[] = []
  afterEach(async () => {
    await Promise.all(mounted.map((component) => unmount(component)))
    mounted = []
    document.body.replaceChildren()
  })

  const mount_plot = (props: ComponentProps<typeof StructureTypePlot>) =>
    mount_sized(StructureTypePlot, props, {
      selector: `.bar-plot, .status-message, section`,
      on_mount: (component) => mounted.push(component),
    })
  // Mount with every prop bound to `state`; returns an early unmount, else afterEach unmounts
  const mount_bound = (state: Partial<ComponentProps<typeof StructureTypePlot>>) => {
    const component = mount(StructureTypePlot, {
      target: document.body,
      props: bind_props({}, state),
    })
    mounted.push(component)
    return () => {
      mounted = mounted.filter((other) => other !== component)
      return unmount(component)
    }
  }

  const fcc_result = compute_structure_id(make_fcc([2, 2, 2]), { skip_csp: true })
  const bcc_result = compute_structure_id(make_bcc([2, 2, 2]), { skip_csp: true })
  const hcp_result = compute_structure_id(make_hcp([2, 2, 2]), { skip_csp: true })
  const frames: StructureIdResult[] = [fcc_result, hcp_result, bcc_result]

  // `over_frames` without labels is covered by the explicit frame_labels case below
  test.each<[string, ComponentProps<typeof StructureTypePlot>]>([
    // the playhead and click-to-seek are over_frames only
    [
      `one result, by_structure`,
      { id_results: [fcc_result], current_frame: 1, on_frame_click: () => {} },
    ],
    [`normalized`, { id_results: frames, normalize: true }],
    [
      `over_frames with labels`,
      { id_results: frames, layout: `over_frames`, frame_labels: [10, 20, 30] },
    ],
  ])(`renders %s`, async (_name, props) => {
    const root = await mount_plot(props)
    expect(root.querySelector(`svg`)).toBeInstanceOf(SVGSVGElement)
    expect(root.textContent).toContain(props.normalize ? `Fraction of atoms` : `Atoms`)
    expect(root.textContent).toContain(props.layout === `over_frames` ? `Frame` : `Structure`)
    // One series per CNA type in the legend: only populated types (plus always-kept Other)
    if (props.id_results?.length === 1) {
      expect(root.textContent).toContain(`FCC`)
      expect(root.textContent).toContain(`Other`)
      expect(root.textContent).not.toContain(`Icosahedral`)
      expect(root.textContent).not.toContain(`BCC`)
    }
    for (const label of props.frame_labels ?? []) {
      expect(root.textContent).toContain(String(label))
    }
    expect(root.querySelector(`.current-frame-guide, .frame-seek-area`)).toBeNull()
  })

  // In either layout every series is one populated CNA type (the previous per-result series
  // cycled the type palette by result index, so "frame 1" was painted in the FCC colour), and
  // the shared x_axis/y_axis props override the layout's own axis label/range defaults
  test.each([`by_structure`, `over_frames`] as const)(
    `%s layout draws one series per populated type and applies x_axis/y_axis overrides`,
    async (layout) => {
      const root = await mount_plot({
        id_results: frames,
        layout,
        x_axis: { label: `Custom primary` },
        y_axis: { label: `Custom value`, range: [0, 1000] },
      })
      const legend_labels = Array.from(
        root.querySelectorAll(`.legend-item .legend-label`),
      ).map((item) => item.textContent?.trim())
      expect(legend_labels).toStrictEqual([`Other`, `FCC`, `HCP`, `BCC`])
      expect(root.textContent).toContain(`Custom primary`)
      expect(root.textContent).toContain(`Custom value`)
      expect(root.textContent).not.toContain(layout === `over_frames` ? `Frame` : `Structure`)
      expect(root.textContent).not.toContain(`Atoms`)
      // the forced y range shows up in the tick labels
      expect(root.textContent).toContain(`1000`)
    },
  )

  test(`over_frames marks the current frame, seeks on click and reports the hovered type`, async () => {
    const [on_frame_click, on_type_hover] = [vi.fn(), vi.fn()]
    const state = $state<{ current_frame: number | null }>({ current_frame: 20 })
    const props = {
      id_results: frames,
      layout: `over_frames` as const,
      frame_labels: [10, 20, 30],
    }
    const root = await mount_plot(
      bind_props({ ...props, on_frame_click, on_type_hover }, state),
    )
    const guide = () => root.querySelector(`.current-frame-guide`)
    const mid_x = Number(guide()?.getAttribute(`x1`))
    expect(mid_x).toBeGreaterThan(0)
    // a frame between analysed ones still sits at its own x position
    state.current_frame = 25
    flushSync()
    expect(Number(guide()?.getAttribute(`x1`))).toBeGreaterThan(mid_x)
    state.current_frame = null
    flushSync()
    expect(guide()).toBeNull()

    // a click anywhere on the plot area snaps to the analysed frame nearest the pointer
    const seek_area = root.querySelector(`.frame-seek-area`)
    const svg_left = seek_area?.closest(`svg`)?.getBoundingClientRect().left ?? 0
    for (const offset of [-200, 10, 1000]) {
      const clientX = svg_left + mid_x + offset
      seek_area?.dispatchEvent(new MouseEvent(`click`, { bubbles: true, clientX }))
    }
    expect(on_frame_click.mock.calls).toStrictEqual([[10], [20], [30]])
    // the click a browser fires after a drag (e.g. a zoom rectangle) on the area is no seek
    const drag_x = svg_left + mid_x
    seek_area?.dispatchEvent(new MouseEvent(`mousedown`, { bubbles: true, clientX: drag_x }))
    globalThis.dispatchEvent(new MouseEvent(`mouseup`, { clientX: drag_x + 80 }))
    seek_area?.dispatchEvent(new MouseEvent(`click`, { bubbles: true, clientX: drag_x + 80 }))
    expect(on_frame_click).toHaveBeenCalledTimes(3)

    const hcp_item = [...root.querySelectorAll(`.legend-item`)].find((item) =>
      item.textContent?.includes(`HCP`),
    )
    hcp_item?.dispatchEvent(new MouseEvent(`mouseenter`))
    hcp_item?.dispatchEvent(new MouseEvent(`mouseleave`))
    expect(on_type_hover.mock.calls).toStrictEqual([[`hcp`], [null]])
    // the hovered type is all it reports: bars map to no sites, so on_sites_hover is no prop
    expectTypeOf<
      Extract<keyof ComponentProps<typeof StructureTypePlot>, `on_sites_hover`>
    >().toBeNever()
  })

  // a dropped structure reaches the compute as plain data, not a $state proxy
  test(`analyses a dropped file's structure as plain data`, async () => {
    const compute_spy = vi.spyOn(async_compute, `compute_structure_id_async`)
    const root = await mount_plot({ structures: {} })
    root.dispatchEvent(create_drop_event(new File([BAD_ROW_CIF], `si.cif`)))
    await vi.waitFor(() => expect(compute_spy).toHaveBeenCalledTimes(1))
    const [[dropped]] = compute_spy.mock.calls
    expect(() => structuredClone(dropped.sites)).not.toThrow()
  })

  // Results-only mode (no `structures`): the parent drives `loading` one-way while it collects
  // results, and the compute effect must not reset it to false
  test.each([
    [false, `No structure-type data to display`, `Identifying structure types`],
    [true, `Identifying structure types`, `No structure-type data to display`],
  ] as const)(`results-only mount preserves loading=%s`, async (loading, visible, absent) => {
    const root = await mount_plot({ id_results: [], loading, allow_file_drop: false })
    expect(root.textContent).toContain(visible)
    expect(root.textContent).not.toContain(absent)
  })

  test.each<[string, StructureInput, string[]]>([
    [`single structure`, make_fcc([2, 2, 2]), [`Structure`]],
    [
      `labelled record`,
      { small: make_fcc([2, 2, 2]), large: make_fcc([3, 3, 3]) },
      [`small`, `large`],
    ],
    [`entry array`, [{ label: `fcc cell`, structure: make_fcc([2, 2, 2]) }], [`fcc cell`]],
  ])(
    `computes from a %s and labels the x axis by entry`,
    async (_name, structures, labels) => {
      mount_bound({ structures })
      flushSync()
      // The loading message is replaced by the plot once the promise settles.
      const loading_status = document.querySelector<HTMLElement>(`.status-message`)
      expect(loading_status?.isConnected).toBe(true)
      expect(loading_status?.textContent).toContain(`Identifying structure types`)
      await vi.waitFor(() => {
        for (const text of [`FCC`, ...labels])
          expect(document.body.textContent).toContain(text)
      })
    },
  )

  test.each([`resolve`, `reject`] as const)(
    `ignores late %s after inputs clear or unmount`,
    async (settlement) => {
      const pending_compute = Promise.withResolvers<StructureIdResult>()
      const signals: (AbortSignal | undefined)[] = []
      vi.spyOn(async_compute, `compute_structure_id_async`).mockImplementation(
        (_structure, _options, request_options) => {
          const signal = request_options?.signal
          signals.push(signal)
          // A computation may finish despite cancellation; its settlement must stay stale.
          return pending_compute.promise
        },
      )
      const state = $state({
        structures: [{ label: `a`, structure: make_fcc([1, 1, 1]) }] as
          | StructureInput
          | undefined,
        id_results: [] as StructureIdResult[],
        loading: false,
        error_msg: undefined as string | undefined,
      })
      const unmount_plot = mount_bound(state)
      flushSync()
      expect(state.loading).toBe(true)
      expect(signals[0]?.aborted).toBe(false)
      state.structures = undefined
      flushSync()
      expect(state.loading).toBe(false)
      expect(signals[0]?.aborted).toBe(true)

      if (settlement === `resolve`) pending_compute.resolve(fcc_result)
      else pending_compute.reject(new Error(`late failure`))
      await tick()
      await Promise.resolve()
      expect(state.id_results).toStrictEqual([])
      expect(state.error_msg).toBeUndefined()

      state.structures = [{ label: `a`, structure: make_fcc([1, 1, 1]) }]
      flushSync()
      expect(signals).toHaveLength(2)
      expect(signals[1]?.aborted).toBe(false)
      await unmount_plot()
      // unmount aborts the worker request without reporting the abort as an error
      expect(signals[1]?.aborted).toBe(true)
      await tick()
      expect(state.error_msg).toBeUndefined()
    },
  )

  // A failed compute's message, and a successful one's results, must not outlive their inputs:
  // once replaced (while the replacement computes) or removed
  test(`clears the error and results once their structures are replaced or removed`, async () => {
    const compute_spy = vi
      .spyOn(async_compute, `compute_structure_id_async`)
      .mockRejectedValueOnce(new Error(`synthetic failure`))
    const state = $state<{
      structures: StructureInput | undefined
      error_msg: string | undefined
      id_results: StructureIdResult[]
    }>({ structures: make_fcc([1, 1, 1]), error_msg: undefined, id_results: [] })
    mount_bound(state)
    await vi.waitFor(() => expect(state.error_msg).toBe(`synthetic failure`))
    expect(document.body.textContent).toContain(`synthetic failure`)

    state.structures = undefined
    flushSync()
    expect(state.error_msg).toBeUndefined()

    state.structures = make_fcc([2, 2, 2])
    await vi.waitFor(() => expect(state.id_results).toHaveLength(1))
    expect(compute_spy).toHaveBeenCalledTimes(2)
    expect(state.error_msg).toBeUndefined()
    expect(document.body.textContent).not.toContain(`synthetic failure`)

    state.structures = undefined
    flushSync()
    expect(state.id_results).toStrictEqual([])
    state.structures = make_fcc([2, 2, 2])
    await vi.waitFor(() => expect(state.id_results).toHaveLength(1))
    compute_spy.mockReturnValueOnce(new Promise(() => {}))
    state.structures = make_bcc([1, 1, 1])
    flushSync()
    expect(state.id_results).toStrictEqual([])
  })

  test(`equivalent recreated ID options and kept structures do not recompute`, async () => {
    const compute_spy = vi.spyOn(async_compute, `compute_structure_id_async`)
    const structure = make_fcc([1, 1, 1])
    const props = $state({
      structures: [{ label: `cell`, structure }],
      id_options: { skip_csp: true },
    })
    await mount_plot(props)
    expect(compute_spy).toHaveBeenCalledOnce()

    props.id_options = { skip_csp: true }
    flushSync()
    await tick()
    expect(compute_spy).toHaveBeenCalledOnce()

    props.id_options = { skip_csp: false }
    flushSync()
    await tick()
    expect(compute_spy).toHaveBeenCalledTimes(2)
    expect(compute_spy).toHaveBeenLastCalledWith(
      structure,
      { skip_csp: false },
      { signal: expect.any(AbortSignal) },
    )
    // the superseded request was told to stop; the live one was not
    expect(compute_spy.mock.calls.map(([, , opts]) => opts?.signal?.aborted)).toStrictEqual([
      true,
      false,
    ])
    // one more structure (a dropped file) computes only that one, reusing the others' results
    await compute_spy.mock.results[1]?.value
    const added = make_bcc([1, 1, 1])
    props.structures = [...props.structures, { label: `added`, structure: added }]
    await vi.waitFor(() => expect(compute_spy).toHaveBeenCalledTimes(3))
    expect(compute_spy).toHaveBeenLastCalledWith(added, { skip_csp: false }, expect.anything())
  })
})
