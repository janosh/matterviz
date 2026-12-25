// Rendering, props, panes and events of Trajectory over a supplied TrajectoryRun.
// Playback mechanics are tested in svelte-widgets (sequence-player), frame loading/caching in
// session.test and file acquisition in Trajectory-loading.test; none of that is re-tested here.
import assert from 'node:assert/strict'
import type {
  TrajectoryController,
  TrajectoryRun,
  TrajectoryXQuantity,
  TrajHandlerData,
  HotspotRequest,
} from '#lib/trajectory/index.ts'
import Trajectory from '#lib/trajectory/Trajectory.svelte'
import { normalize_show_controls } from '#lib/controls.ts'
import { trajectory_from_frames } from '#lib/trajectory/runs/memory.ts'
import { type CoexistenceOptions, synthetic_coexistence_frames } from '#site/coexistence.ts'
import * as plotting from '#lib/trajectory/plotting.ts'
import * as calc_rdf from '#lib/rdf/compute-rdf.ts'
import type { Site } from '#lib/structure/index.ts'
import * as structure_component from '#lib/structure/Structure.svelte'
import * as scatter_component from '#lib/plot/scatter/ScatterPlot.svelte'
import * as msd_pane_module from '#lib/msd/TrajectoryMsdPane.svelte'
import * as rdf_pane_module from '#lib/rdf/TrajectoryRdfPane.svelte'
import * as structure_id_pane_module from '#lib/structure-id/TrajectoryStructureIdPane.svelte'
import { Matrix4 } from 'three/webgpu'
import { summarize_run, TrajectoryProperties } from '#lib/trajectory/run.ts'
import { host_run } from '#lib/trajectory/runs/host.ts'
import { create_warning_collector } from '#lib/trajectory/parse/shared.ts'
import { FrameView } from '#lib/trajectory/frame.ts'
import { FramePreparer, type DisplayFrame } from '#lib/trajectory/prepare.ts'
import {
  get_colorable_property_keys,
  get_property_colors,
} from '#lib/structure/atom-properties.ts'
import {
  resize_element,
  shown_text,
  trigger_resize_observer,
  mock_fullscreen,
  bind_props,
  doc_query,
  expect_shortcuts_in_pane,
  query,
  form_controls,
  fire,
  keydown,
  mock_clipboard_write,
  set_input,
  set_select,
  expect_axis_titles_placed,
  settle,
  settle_imports,
  clip_rect,
  flush_layout,
} from '../setup.ts'
import { make_rock_salt, with_random_displacements } from '../structure-id/lattices.ts'
import { make_run as make_shared_run, make_trajectory_frame } from '../test-fixtures.ts'
import type { Component, ComponentProps } from 'svelte'
import { createRawSnippet, flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

vi.mock(`$app/env`, () => ({ browser: false }))
vi.mock(`$app/state`, () => ({
  page: {
    url: {
      get searchParams(): never {
        throw new Error(`Cannot access url.searchParams on a page with prerendering enabled`)
      },
    },
  },
}))

type Props = ComponentProps<typeof Trajectory>
type Pane = Props[`active_pane`]

type RunOptions = {
  steps?: number[]
  filename?: string
  // null drops the time step (undefined would fall back to the default)
  time_step?: { value: number; unit: string } | null
  warnings?: string[]
  properties?: (frame_idx: number) => Record<string, number>
}
// Three frames with varying energy/force_max (plotted by default) and volume (hidden)
const make_run = ({
  steps = [0, 10, 20],
  filename = `movie.extxyz`,
  time_step = { value: 0.5, unit: `fs` },
  warnings = [],
  properties = (frame_idx) => ({
    energy: -3 + frame_idx,
    force_max: 0.3 - frame_idx / 10,
    volume: 10 + frame_idx,
  }),
}: RunOptions = {}): TrajectoryRun =>
  make_shared_run(steps, {
    frame_metadata: properties,
    provenance: { filename, format: `xyz`, source_bytes: 1234 },
    time_step: time_step ?? undefined,
    warnings,
  })

const mounted: ReturnType<typeof mount>[] = []
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// No spread of `props`: bind_props objects carry getter/setter pairs and $state proxies
// must keep their identity for external updates to reach the component
const mount_trajectory = (props: Props): HTMLElement => {
  const target = document.createElement(`div`)
  document.body.append(target)
  mounted.push(mount(Trajectory, { target, props }))
  flush_layout()
  return target
}
const mount_ticked = async (props: Props): Promise<HTMLElement> => {
  const target = mount_trajectory(props)
  await settle_imports()
  return target
}
const default_props = (overrides: Partial<Props> = {}): Props => ({
  trajectory: make_run(),
  display_mode: `structure+plot`,
  show_controls: `always`,
  ...overrides,
})

test(`trajectory page initializes without reading query parameters during prerendering`, async () => {
  // Exercise the page's prerender guard without mounting every 3D viewer in its gallery.
  const viewer = vi.fn()
  vi.doMock(`#lib/trajectory/index.ts`, () => ({ trajectory_from_frames, Trajectory: viewer }))
  try {
    const { default: TrajectoryTestPage } =
      await import('../../../src/routes/test/trajectory/+page.svelte')
    mounted.push(mount(TrajectoryTestPage, { target: document.body }))
    flushSync()
    expect(viewer).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: `loaded-trajectory` }),
    )
  } finally {
    vi.doUnmock(`#lib/trajectory/index.ts`)
  }
})

// Getter for the props a spied-on component module last rendered with
const last_props = <CompProps extends Record<string, unknown>>(module: unknown) => {
  const spy = vi.spyOn(module as { default: Component<CompProps> }, `default`)
  return (): Partial<CompProps> => spy.mock.lastCall?.[1] ?? {}
}
type StructureProps = ComponentProps<typeof structure_component.default>

// Structure renders its own view-mode/fullscreen buttons, so control queries stay in the bar
const CONTROLS = `.trajectory-controls`
const X_PICKER = `.scatter .x-label .axis-trigger`
const option_labels = (selector = `[role="option"]`) =>
  Array.from(document.querySelectorAll(selector), (option) => option.textContent.trim())
const menu_option = (target: ParentNode, text: string): HTMLButtonElement => {
  const option = [
    ...target.querySelectorAll<HTMLButtonElement>(`${CONTROLS} .view-mode-option`),
  ].find((button) => button.textContent?.includes(text))
  if (!option) throw new Error(`menu option ${text} not found`)
  return option
}
const open_analysis = async (target: ParentNode, label: string): Promise<void> => {
  target.querySelector<HTMLButtonElement>(`button[aria-label="Analysis"]`)?.click()
  await tick()
  menu_option(target, label).click()
  await settle_imports()
}
const legend_state = (target: ParentNode): Record<string, boolean> =>
  Object.fromEntries(
    [
      ...target.querySelectorAll<HTMLElement>(
        `.scatter .legend-item, .histogram .legend-item`,
      ),
    ].map((item) => [
      item.getAttribute(`aria-label`)?.replace(`Toggle visibility for `, ``) ?? ``,
      item.getAttribute(`aria-pressed`) === `true`,
    ]),
  )
const axis_labels = (target: ParentNode): string[] =>
  [...target.querySelectorAll(`.scatter text.axis-label`)].map(
    (element) => element.textContent?.trim() ?? ``,
  )

describe(`display modes`, () => {
  // A frame with image atoms is not the one its worker prepared (sites, bonds and atom records
  // were rebuilt on the main thread per frame), so they wait for pause while such frames play
  test.each([
    [`hide while worker-prepared frames play`, true, false],
    [`stay while unprepared frames play`, false, true],
  ])(`requested image atoms %s`, async (_desc, prepared, playing) => {
    const structure_props = last_props<StructureProps>(structure_component)
    const frames = [0, 10, 20].map((step) => make_trajectory_frame(step, 2))
    const run = trajectory_from_frames(frames)
    const preparer = new FramePreparer()
    const prepare_frame: TrajectoryRun[`prepare_frame`] = async (idx, preparation) =>
      preparer.prepare(await run.read_frame(idx), preparation)
    // assigned in place: a spread would turn the preview getter into a value $state proxies
    Object.assign(run, { atom_count: 2000, ...(prepared && { prepare_frame }) })
    const structure = { show_image_atoms: true }
    const props = $state(
      default_props({ trajectory: run, auto_play: true, structure_props: structure }),
    )
    await mount_ticked(props)
    const play_button = doc_query<HTMLButtonElement>(`.play-button`)
    await vi.waitFor(() => expect(play_button.getAttribute(`aria-label`)).toBe(`Pause`))
    expect(structure_props().show_image_atoms).toBe(playing)
    play_button.click()
    await vi.waitFor(() => expect(structure_props().show_image_atoms).toBe(true))
    // the structure pane's toggle is the user's choice: it survives the next play and pause
    for (const chosen of [false, true]) {
      structure_props().show_image_atoms = chosen
      for (const label of [`Pause`, `Play`]) {
        play_button.click()
        await vi.waitFor(() => expect(play_button.getAttribute(`aria-label`)).toBe(label))
        const paused = label === `Play`
        expect(structure_props().show_image_atoms).toBe(chosen && (paused || playing))
      }
    }
  })

  test(`large runs use complete structure frames`, async () => {
    const frames = [0, 10, 20].map((step) => make_trajectory_frame(step, 2))
    for (const frame of frames)
      for (const [idx, site] of frame.structure.sites.entries())
        site.properties.force = [idx + 1, 0, 0]
    const backing = trajectory_from_frames(frames)
    const compute_hotspots = vi.fn(backing.compute_hotspots)
    const read_frame = vi.fn(backing.read_frame)
    const preparer = new FramePreparer()
    let prepared: DisplayFrame | undefined
    const run: TrajectoryRun = {
      ...backing,
      atom_count: 333_200,
      signals: { force: { sample_shape: [333_200, 3], sample_count: 3, frame_aligned: true } },
      preview: {
        ...backing.preview,
        metadata: { render_sample: true },
        structure: { ...backing.preview.structure, sites: [] },
      },
      compute_hotspots,
      read_frame,
      prepare_frame: async (idx, preparation, signal) =>
        (prepared = preparer.prepare(
          await read_frame(idx, signal, preparation.channels),
          preparation,
        )),
    }
    const props = $state(
      default_props({
        trajectory: run,
        current_step_idx: 0,
        structure_props: {
          scene_props: {
            show_polyhedra: `always`,
            vector_configs: { force: { visible: true } },
          },
        },
      }),
    )
    const target = await mount_ticked(props)
    expect(target.querySelector(`.structure`)).not.toBeNull()
    expect(read_frame.mock.calls.map(([idx]) => idx)).toContain(0)
    props.structure_props = {
      scene_props: { show_polyhedra: `always`, vector_configs: { force: { visible: false } } },
    }
    props.current_step_idx = 1
    await tick()
    await vi.waitFor(() => expect(prepared?.frame.header.step).toBe(10))
    if (!prepared) throw new Error(`Expected a prepared frame`)
    expect(prepared.preparation?.polyhedra).toBeDefined()
    expect(prepared.polyhedra).toBeDefined()
    const { structure } = new FrameView().update(prepared.frame)
    expect(prepared.frame.vector_keys).toEqual([])
    expect(get_colorable_property_keys(structure)).toContain(`force`)
    props.structure_props.atom_color_config = {
      mode: `property`,
      property_key: `force`,
      color_scale: `interpolateViridis`,
      scale_type: `continuous`,
    }
    await vi.waitFor(() => expect(prepared?.frame.vector_keys).toEqual([`force`]))
    expect(
      get_property_colors(
        new FrameView().update(prepared.frame).structure,
        props.structure_props.atom_color_config,
      )?.values,
    ).toEqual([1, 2])
    expect(read_frame.mock.calls.map(([idx]) => idx)).toContain(1)
    expect(compute_hotspots).not.toHaveBeenCalled()
  })

  test(`channel selection follows viewer controls, inspection and custom coloring`, async () => {
    const frames = [0, 10].map((step) => make_trajectory_frame(step, 2))
    for (const frame of frames)
      for (const site of frame.structure.sites) {
        site.properties.force = [1, 2, 3]
        site.properties.velocity = [4, 5, 6]
      }
    const run = trajectory_from_frames(frames)
    const read = vi.spyOn(run, `read_frame`)
    const props = $state(default_props({ trajectory: run, active_pane: `controls` }))
    const target = mount_trajectory(props)
    const last_channels = () => read.mock.lastCall?.[2]?.vectors
    await tick()
    const toggle = (key: string) => {
      const checkbox = target.querySelector<HTMLInputElement>(
        `[data-key="vector_config:${key}"] input[type="checkbox"]`,
      )
      if (!checkbox) throw new Error(`Missing ${key} control`)
      checkbox.click()
    }
    // only the default arrow layer loads (forces outrank velocities)
    await vi.waitFor(() => expect(last_channels()).toEqual([`force`]))
    toggle(`force`)
    await vi.waitFor(() => expect(last_channels()).toEqual([]))
    toggle(`velocity`)
    await vi.waitFor(() => expect(last_channels()).toEqual([`velocity`]))
    toggle(`velocity`)
    await vi.waitFor(() => expect(last_channels()).toEqual([]))
    // Hiding a channel must leave its toggle available so it can be loaded again.
    toggle(`force`)
    await vi.waitFor(() => expect(last_channels()).toEqual([`force`]))
    props.data_inspector_open = true
    await vi.waitFor(() => expect(last_channels()).toBeUndefined())
    props.data_inspector_open = false
    await vi.waitFor(() => expect(last_channels()).toEqual([`force`]))
    // a pinned structure info pane keeps loading every channel beside the controls pane
    await fire(query(target, `.structure-info-toggle`))
    await fire(query(target, `.structure-info-pane button.pin-button`))
    await fire(query(target, `.structure-controls-toggle`))
    await settle()
    expect(last_channels()).toBeUndefined()
    await fire(query(target, `.structure-info-toggle`))
    await vi.waitFor(() => expect(last_channels()).toEqual([`force`]))
    props.structure_props = {
      scene_props: {
        vector_configs: { force: { visible: false }, velocity: { visible: false } },
      },
      atom_color_config: {
        mode: `custom`,
        color_fn: (site: Site) =>
          Array.isArray(site.properties.velocity) ? site.properties.velocity[0] : 0,
        color_scale: `interpolateViridis`,
        scale_type: `continuous`,
      },
    }
    await vi.waitFor(() => expect(last_channels()).toBeUndefined())
  })

  test.each([
    [`structure`, true, false],
    [`structure+plot`, true, true],
    [`plot`, false, true],
  ] as const)(
    `%s renders structure=%s plot=%s independently of plot type`,
    async (display_mode, structure, plot) => {
      // Even a flat plot must remain available when explicitly requested.
      const props = $state(
        default_props({
          display_mode,
          trajectory: make_run({ properties: () => ({ energy: -1 }) }),
        }),
      )
      const target = mount_trajectory(props)
      for (const plot_type of [`time-series`, `distribution`] as const) {
        props.plot_type = plot_type
        await tick()
        expect(Boolean(target.querySelector(`.structure`))).toBe(structure)
        expect(Boolean(target.querySelector(`.scatter`))).toBe(
          plot && plot_type === `time-series`,
        )
        expect(Boolean(target.querySelector(`.histogram`))).toBe(
          plot && plot_type === `distribution`,
        )
        expect(Boolean(target.querySelector(`.content-area > .pane-divider`))).toBe(
          structure && plot,
        )
      }
    },
  )

  // oxfmt-ignore
  test.each([
    [`single-frame`, make_run({ steps: [0] })],
    [`constant-value`, make_run({ properties: () => ({ energy: -1 }) })],
    [`no-properties`, make_run({ properties: () => ({}) })],
    [`visually-flat`, make_run({
      properties: (idx) =>
        ({ energy: -1_750_000 + idx, kinetic_energy: 9500 + idx, total_energy: -1_740_500 + 2 * idx }),
    })],
  ])(`defaults to structure-only for a %s run`, async (kind, trajectory) => {
    const target = await mount_ticked(default_props({ trajectory, display_mode: undefined }))
    expect(target.querySelector(`.scatter`)).toBeNull()
    expect(target.querySelector(`.structure`)).not.toBeNull()
    if (kind === `constant-value` || kind === `visually-flat`)
      expect(
        target.querySelector(`${CONTROLS} .view-mode-button`)?.getAttribute(`aria-label`),
      ).toBe(`Automatic: Structure-only (V / ⇧+V)`)
  })

  test(`automatic view waits for property sampling, rechecks new runs, and respects menu choices`, async () => {
    const visibility_check = vi.spyOn(plotting, `should_hide_plot`)
    const flat_run = make_run({ properties: () => ({ energy: -1 }) })
    const trajectory = {
      ...flat_run,
      get preview() {
        return flat_run.preview
      },
      properties: new TrajectoryProperties(flat_run.properties.rows.slice(0, 1)),
    }
    const props = $state(default_props({ trajectory, display_mode: `auto` }))
    const target = await mount_ticked(props)
    expect(target.querySelector(`.content-area`)?.classList.contains(`show-both`)).toBe(true)
    expect(target.textContent).toContain(`Sampling trajectory plot data`)
    trajectory.properties.push(flat_run.properties.rows.slice(1))
    await tick()
    expect(target.querySelector(`.scatter`)).not.toBeNull()
    trajectory.properties.finish()
    await tick()
    expect(target.querySelector(`.scatter`)).toBeNull()
    const checks = visibility_check.mock.calls.length
    props.current_step_idx = 1
    await tick()
    expect(visibility_check).toHaveBeenCalledTimes(checks)

    props.trajectory = make_run()
    await tick()
    expect(target.querySelector(`.scatter`)).not.toBeNull()
    props.trajectory = make_run({ properties: () => ({ energy: -1 }) })
    await tick()
    expect(target.querySelector(`.scatter`)).toBeNull()

    const display_button = target.querySelector<HTMLButtonElement>(
      `${CONTROLS} .view-mode-button`,
    )
    display_button?.click()
    await tick()
    menu_option(target, `Structure + Plot`).click()
    await tick()
    expect(target.querySelector(`.scatter`)).not.toBeNull()
    props.trajectory = make_run({ properties: () => ({ energy: 5 }) })
    await tick()
    expect(target.querySelector(`.scatter`)).not.toBeNull()

    display_button?.click()
    await tick()
    menu_option(target, `Automatic`).click()
    await tick()
    expect(target.querySelector(`.scatter`)).toBeNull()
  })

  test(`legend interactions keep the plot open when only flat traces remain`, async () => {
    const props = $state(
      default_props({
        display_mode: `auto`,
        trajectory: make_run({ properties: (idx) => ({ energy: -1, force_max: idx }) }),
      }),
    )
    const target = await mount_ticked(props)
    target
      .querySelector<HTMLElement>(`.legend-item[aria-label="Toggle visibility for Fmax"]`)
      ?.click()
    await tick()
    expect(props.display_mode).toBe(`structure+plot`)
    expect(legend_state(target)).toEqual({ Energy: true, Fmax: false })
    expect(target.querySelector(`.scatter`)).not.toBeNull()
  })

  test(`view-mode menu switches display_mode and reports the change`, async () => {
    const on_display_mode_change = vi.fn<(data: TrajHandlerData) => void>()
    const props = $state(default_props({ on_display_mode_change, plot_type: `distribution` }))
    const target = await mount_ticked(props)
    const view_mode_button = doc_query<HTMLButtonElement>(`${CONTROLS} .view-mode-button`)
    expect(view_mode_button.querySelectorAll(`svg`)).toHaveLength(1)
    view_mode_button.click()
    await tick()
    expect(view_mode_button.querySelectorAll(`svg`)).toHaveLength(1)
    // the selected mode is announced, not just styled
    expect(
      [...target.querySelectorAll(`${CONTROLS} .view-mode-option`)].map((option) => [
        option.textContent?.trim(),
        option.getAttribute(`aria-pressed`),
      ]),
    ).toEqual([
      [`Automatic`, `false`],
      [`Structure-only`, `false`],
      [`Structure + Plot`, `true`],
      [`Plot-only`, `false`],
    ])
    // each mode gets its own glyph, so Automatic doesn't pass for Structure + Plot
    const option_icons = [...target.querySelectorAll(`${CONTROLS} .view-mode-option svg`)].map(
      (svg) => svg.innerHTML,
    )
    expect(new Set(option_icons).size).toBe(4)
    menu_option(target, `Plot-only`).click()
    await tick()
    expect(props.display_mode).toBe(`plot`)
    expect(props.plot_type).toBe(`distribution`)
    expect(on_display_mode_change).toHaveBeenCalledExactlyOnceWith({
      step_idx: 0,
      frame_count: 3,
      frame: expect.objectContaining({ header: expect.objectContaining({ step: 0 }) }),
    })
    expect(view_mode_button.title).toBe(`Plot-only (V / ⇧+V)`)
    expect(target.querySelector(`.view-mode-dropdown`)).toBeNull()
    expect(target.querySelector(`.histogram`)).not.toBeNull()
    expect(target.querySelector(`.scatter`)).toBeNull()
    expect(target.querySelector(`.structure`)).toBeNull()
  })
})

describe(`controls`, () => {
  test.each([false, `never`, { mode: `never` }] as const)(
    `show_controls=%s hides parent and nested chrome`,
    async (show_controls) => {
      const props = $state(
        default_props({
          show_controls,
          structure_props: { show_controls: true },
          scatter_props: { show_controls: { mode: `hover`, style: `opacity: 0.5` } },
          histogram_props: { show_controls: { mode: `hover`, style: `opacity: 0.5` } },
        }),
      )
      const target = mount_trajectory(props)
      for (const plot_type of [`time-series`, `distribution`] as const) {
        props.plot_type = plot_type
        await vi.waitFor(() =>
          expect(
            target.querySelector(plot_type === `time-series` ? `.scatter` : `.histogram`),
          ).not.toBeNull(),
        )
        const plot = target.querySelector<HTMLElement>(`.scatter, .histogram`)
        if (!plot) throw new Error(`Missing ${plot_type} plot`)
        await resize_element(plot, 400, 300)
        expect(plot.querySelector(`svg`)).not.toBeNull()
        // no controls: neither header buttons nor axis-title pickers
        expect(
          plot.querySelector(`.fullscreen-button, .control-pane-toggle, .axis-trigger`),
        ).toBeNull()
        expect(target.querySelector(`.plot-type-toggle`)).toBeNull()
      }
      expect(target.querySelector(`.trajectory-controls`)).toBeNull()
      expect(target.querySelector(`.filename`)).toBeNull()
      expect(target.querySelector(`.structure`)).not.toBeNull()
      expect(
        target.querySelector(
          `.fullscreen-button, .control-pane-toggle, .structure-controls-toggle`,
        ),
      ).toBeNull()
      props.show_controls = true
      await tick()
      const header = target.querySelector<HTMLElement>(`.histogram .header-controls`)
      const toggle = target.querySelector<HTMLElement>(`.histogram .control-pane-toggle`)
      expect(header?.classList.contains(`hover-visible`)).toBe(true)
      expect(header?.style.opacity).toBe(`0.5`)
      expect(toggle?.classList.contains(`always-visible`)).toBe(true)
      expect(toggle?.style.opacity).toBe(``)
      expect(target.querySelector(`.structure-controls-toggle`)).not.toBeNull()
    },
  )

  // the x-axis quantity picker is the plot's axis title, the rest sit in the control bar
  const HIDEABLE_CONTROLS = [
    [`filename`, `${CONTROLS} .filename`],
    [`nav`, `${CONTROLS} .play-button`],
    [`step`, `${CONTROLS} .step-slider`],
    [`fps`, `${CONTROLS} .fps-section`],
    [`info-pane`, `${CONTROLS} .trajectory-info-toggle`],
    [`export-pane`, `${CONTROLS} .trajectory-export-toggle`],
    [`x-axis`, X_PICKER],
    [`view-mode`, `${CONTROLS} .view-mode-button`],
    [`fullscreen`, `${CONTROLS} .fullscreen-button`],
  ] as const

  test(`every hideable control renders by default`, async () => {
    const props = $state(default_props())
    const target = await mount_ticked(props)
    // a closed inspector: no sidebar, the info button back, the analysis button not lit
    expect(target.querySelector(`.analysis-button`)?.classList.contains(`active`)).toBe(false)
    expect(target.querySelector(`.trajectory-data-inspector-sidebar`)).toBeNull()
    expect(query(target, `.viewer-row`).classList.contains(`docked-sidebar-row`)).toBe(false)
    for (const [hidden, selector] of HIDEABLE_CONTROLS) {
      expect(target.querySelector(selector), hidden).not.toBeNull()
    }
    expect(target.querySelector(`${CONTROLS} .plot-type-toggle`)).toBeNull()
    for (const [plot, next_plot] of [
      [`.scatter`, `.histogram`],
      [`.histogram`, `.scatter`],
    ]) {
      expect(target.querySelector(`${plot} .x-label .axis-trigger`), plot).not.toBeNull()
      await fire(query(target, `${plot} .header-controls .plot-type-toggle`))
      expect(target.querySelector(next_plot), next_plot).not.toBeNull()
      expect(target.querySelector(plot), plot).toBeNull()
    }
  })

  // A render sample shows every n-th atom: inspector rows name source atoms, the scene numbers
  // its sites, so selection and hover map between the two in both directions
  // Closed by default. Opened, it still stays hidden where its menu entry is hidden (nothing
  // could close it there). Its Info tab shows the info pane's cards, so the info button hides while
  // it shows. The analysis button lights up for it only where its menu entry shows (null: no
  // button).
  // oxfmt-ignore
  test.each([
    [`default props`, {}, false, true, false],
    [`data_inspector_open=true`, { data_inspector_open: true }, true, false, true],
    [`a hidden menu entry`, { data_inspector_open: true, show_controls: { hidden: [`data-inspector-pane` as const] } }, false, true, false],
    [`no controls`, { data_inspector_open: true, show_controls: `never` as const }, false, false, null],
  ])(
    `with %s the inspector sidebar shows: %s, the info button: %s, analysis active: %s`,
    async (_name, overrides, shown, info_button, analysis_active) => {
      const target = await mount_ticked(default_props(overrides))
      const analysis_button = target.querySelector(`.analysis-button`)
      expect(analysis_button?.classList.contains(`active`) ?? null).toBe(analysis_active)
      expect(target.querySelector(`.trajectory-data-inspector-sidebar`) !== null).toBe(shown)
      expect(query(target, `.viewer-row`).classList.contains(`docked-sidebar-row`)).toBe(shown)
      expect(target.querySelector(`.trajectory-info-toggle`) !== null).toBe(info_button)
    },
  )

  // A row too narrow for the viewer's 320px floor plus a usable 260px sidebar (a phone) stacks
  // the inspector under the viewer: beside it, the inspector got a few dozen px
  test.each([
    [375, true],
    [1200, false],
  ])(`a %ipx viewer row stacks the inspector: %s`, async (row_width, stacked) => {
    vi.spyOn(HTMLElement.prototype, `clientWidth`, `get`).mockReturnValue(row_width)
    const target = await mount_ticked(default_props({ data_inspector_open: true }))
    const row = query(target, `.viewer-row`)
    await vi.waitFor(() =>
      expect(row.classList.contains(`docked-sidebar-stacked`)).toBe(stacked),
    )
    expect(row.querySelector(`.trajectory-data-inspector-sidebar`)).not.toBeNull()
  })

  // The inspector's Info tab stands in for the info pane while it shows: an `info` active_pane
  // opens that tab, and switching between other panes keeps whichever tab the user picked
  test(`active_pane="info" opens the inspector's Info tab`, async () => {
    const props = $state(
      default_props({ active_pane: `info` as Pane, data_inspector_open: true }),
    )
    await mount_ticked(props)
    const sidebar = doc_query(`.trajectory-data-inspector-sidebar`)
    const selected_tab = () =>
      sidebar.querySelector(`[role="tab"][aria-selected="true"]`)?.getAttribute(`data-value`)
    expect(selected_tab()).toBe(`info`)
    props.active_pane = `export`
    await tick()
    query<HTMLButtonElement>(sidebar, `[role="tab"][data-value="atoms"]`).click()
    await tick()
    props.active_pane = `flight`
    await tick()
    expect(selected_tab()).toBe(`atoms`)
    props.active_pane = `info`
    await tick()
    expect(selected_tab()).toBe(`info`)
  })

  test(`the inspector links render-sampled atom rows to scene sites`, async () => {
    const structure_props = last_props<StructureProps>(structure_component)
    const sample = { render_sample: true, total_atoms: 12, source_atom_indices: [3, 9] }
    const frames = [0, 10].map((step) => make_trajectory_frame(step, 2, sample))
    for (const frame of frames)
      for (const site of frame.structure.sites) site.properties.force = [1, 2, 3]
    const props = $state(
      default_props({
        trajectory: trajectory_from_frames(frames),
        data_inspector_open: true,
        active_pane: null,
      }),
    )
    const target = await mount_ticked(props)
    await vi.waitFor(() => expect(structure_props().selected_sites).toBeDefined())
    const sidebar = doc_query(`.trajectory-data-inspector-sidebar`)
    query<HTMLButtonElement>(sidebar, `[role="tab"][data-value="atoms"]`).click()
    const rows = () => [...sidebar.querySelectorAll<HTMLElement>(`tbody tr[data-row-idx]`)]
    await vi.waitFor(() => expect(rows()).toHaveLength(2))
    expect(
      rows().map((row) => row.querySelector(`td[data-col="Site"]`)?.textContent?.trim()),
    ).toEqual([`4`, `10`])
    expect(sidebar.querySelector(`thead`)?.textContent).toContain(`|force|`)
    rows()[1].click()
    await tick()
    expect(structure_props().selected_sites).toEqual([1])
    // a hovered row is the 3D hover of its sampled site, and a site hovered in 3D shades its row
    rows()[0].dispatchEvent(new PointerEvent(`pointerover`, { bubbles: true }))
    await tick()
    expect(structure_props().hovered_site_idx).toBe(0)
    structure_props().hovered_site_idx = 1
    await tick()
    expect(rows().map((row) => row.classList.contains(`hovered`))).toEqual([false, true])
    // a site selected in 3D marks the row of its source atom
    structure_props().selected_sites = [0]
    await tick()
    expect(rows().map((row) => row.classList.contains(`selected`))).toEqual([true, false])
    // the inner structure's own site table stays off: the inspector lists the sites
    expect(target.querySelector(`button[aria-label="Show the site table"]`)).toBeNull()
  })

  test(`linked views: inspector rows select atoms, analysis hovers highlight them, structure types seek`, async () => {
    const structure_props = last_props<StructureProps>(structure_component)
    const msd = last_props<ComponentProps<typeof msd_pane_module.default>>(msd_pane_module)
    const rdf = last_props<ComponentProps<typeof rdf_pane_module.default>>(rdf_pane_module)
    const structure_id = last_props<ComponentProps<typeof structure_id_pane_module.default>>(
      structure_id_pane_module,
    )
    // two H atoms 1 A apart in a 5 A box
    const props = $state(
      default_props({
        trajectory: make_shared_run(3, { lattice_params: { a: 5, b: 5, c: 5 } }),
        data_inspector_open: true,
        current_step_idx: 0,
      }),
    )
    await mount_ticked(props)
    await vi.waitFor(() => expect(structure_props().selected_sites).toBeDefined())

    // an inspector row selects its atom like a click in 3D; clicking it again deselects
    const atoms_tab = [...document.querySelectorAll<HTMLElement>(`[role="tab"]`)].find((tab) =>
      tab.textContent?.startsWith(`Atoms`),
    )
    atoms_tab?.click()
    await tick()
    const atom_row = (row_idx: number) =>
      doc_query(`.trajectory-data-inspector-sidebar tbody tr:nth-child(${row_idx})`)
    atom_row(2).click()
    await tick()
    expect(structure_props().selected_sites).toEqual([1])
    // Rows add to the selection, and a selected row's click removes its atom again
    atom_row(1).click()
    await tick()
    expect(structure_props().selected_sites).toEqual([1, 0])
    atom_row(2).click()
    atom_row(1).click()
    await tick()
    expect(structure_props().selected_sites).toEqual([])

    const shell_hover = (bin_idx: number | null) =>
      rdf().on_shell_hover?.({ element_pair: [`H`, `H`], cutoff: 2, n_bins: 4, bin_idx })
    const atoms_hover = (atom_indices: number[] | null) =>
      structure_id().on_atoms_hover?.(atom_indices && { atom_indices, frame_number: 0 })
    const hovers: [string, () => void, number[]][] = [
      [`MSD curve`, () => msd().on_curve_hover?.(`H`), [0, 1]],
      [`all-atom curve names no element`, () => msd().on_curve_hover?.(`Total`), []],
      // bin 2 spans [1, 1.5) A: the one H-H contact, seen from both atoms
      [`RDF bin`, () => shell_hover(2), [0, 1]],
      [`empty RDF bin`, () => shell_hover(0), []],
      [`RDF legend`, () => shell_hover(null), [0, 1]],
      [`structure type`, () => atoms_hover([1, 7]), [1]],
      [`structure type left`, () => atoms_hover(null), []],
    ]
    const index_rdf_bins = vi.spyOn(calc_rdf, `rdf_bin_site_index`)
    for (const [name, hover, expected] of hovers) {
      hover()
      await tick()
      const sites = structure_props().highlighted_sites
      expect(sites, name).toEqual(expected)
      // plots repeat a hover on every pointer move: an unchanged set keeps its identity
      hover()
      expect(structure_props().highlighted_sites, name).toBe(sites)
    }
    // one neighbour search indexes every bin of the frame, not one per bin hovered
    expect(index_rdf_bins).toHaveBeenCalledOnce()
    rdf().on_shell_hover?.({ element_pair: [`H`, `H`], cutoff: 2, n_bins: 8, bin_idx: 4 })
    expect(index_rdf_bins).toHaveBeenCalledTimes(2)
    expect(structure_props().highlighted_sites).toEqual([0, 1])

    // the structure-type plot seeks like the time-series plot and follows the playhead; a
    // highlight belongs to the frame it was found in, the same hover re-finds it in the next
    msd().on_curve_hover?.(`H`)
    expect(structure_props().highlighted_sites).toEqual([0, 1])
    expect(structure_id().current_frame_idx).toBe(0)
    structure_id().on_frame_select?.(2)
    await vi.waitFor(() => expect(props.current_step_idx).toBe(2))
    expect(structure_id().current_frame_idx).toBe(2)
    expect(structure_props().highlighted_sites).toEqual([])
    msd().on_curve_hover?.(`H`)
    expect(structure_props().highlighted_sites).toEqual([0, 1])
  })

  test(`the slider marks completed hotspot samples, stops animating on cancel and clears on source change`, async () => {
    const render_structure = last_props<StructureProps>(structure_component)
    const run = trajectory_from_frames(
      [0, 10, 20].map((step) => {
        const frame = make_trajectory_frame(step, 3)
        for (const site of frame.structure.sites) site.properties.velocity = [1, 0, 0]
        return frame
      }),
    )
    if (!run.compute_hotspots) throw new Error(`Missing hotspot computation`)
    const preview = await run.compute_hotspots({
      start_frame: 1,
      end_frame: 2,
      mass_source: `standard`,
      velocity_unit: `A/ps`,
    })
    let request: HotspotRequest | undefined
    run.compute_hotspots = (options) => {
      request = options
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener(`abort`, () => reject(new Error(`Cancelled`)), {
          once: true,
        })
      })
    }
    const props = $state(
      default_props({
        trajectory: run,
        active_pane: `hotspots`,
        current_step_idx: 1,
        display_mode: `structure+plot`,
        structure_props: {
          cutaway: {
            mode: `slab`,
            axis: 2,
            position: 0.5,
            thickness: 0.05,
            cartesian_to_fractional: new Matrix4(),
          },
        },
      }),
    )
    const target = await mount_ticked(props)
    const structure = target.querySelector(`.structure`)
    expect(structure).not.toBeNull()
    const pane = doc_query(`.hotspots-pane`)
    const { control, set_value } = form_controls(pane)
    await set_value(`Velocity units`, `A/ps`)
    await set_value(`Frame stride`, `2`)
    const button = (text: string) =>
      [...pane.querySelectorAll(`button`)].find((node) => node.textContent === text)
    button(`Calculate hotspots`)?.click()
    await tick()
    expect(request?.preview_frame).toBe(1)
    await request?.on_preview?.(preview)
    await vi.waitFor(() => expect(pane.querySelector(`.hotspot-map-status`)).not.toBeNull())
    const heat_status = pane.querySelector(`.hotspot-map-status`)
    expect(target.querySelector(`.hotspot-overlay`)).toBeNull()
    expect(pane.textContent).toContain(`Heatmap on atoms`)
    expect(target.querySelector(`.structure`)).toBe(structure)
    const structure_props = render_structure()
    expect(structure_props?.cutaway).toEqual(props.structure_props?.cutaway)
    await set_value(`Cutaway mode`, `plane`)
    expect(structure_props?.cutaway?.mode).toBe(`plane`)
    await set_value(`Cutaway mode`, `off`)
    expect(structure_props?.cutaway).toEqual(props.structure_props?.cutaway)
    expect(structure_props?.atom_opacity).toBe(1)
    control(`Volume cloud`).click()
    await tick()
    // The default occupancy filter hides this tiny fixture's bins: an empty cloud must
    // leave atoms opaque. Restore usable bins without re-running the analysis.
    expect(structure_props?.atom_opacity).toBe(1)
    for (const minimum of [`1`, `10`, `1`]) {
      await set_value(`Minimum average atoms/bin`, minimum)
      expect(structure_props?.atom_opacity).toBe(minimum === `10` ? 1 : 0.5)
      expect(Boolean(structure_props?.volume_color_field)).toBe(minimum !== `10`)
    }
    for (const value of [`0`, `0.8`]) {
      await set_value(`Cloud opacity`, value)
      expect(structure_props?.atom_opacity).toBe(value === `0` ? 1 : 0.5)
    }
    for (const opacity of [1, 0.5]) {
      control(`Volume cloud`).click()
      await tick()
      expect(structure_props?.atom_opacity).toBe(opacity)
    }
    props.current_step_idx = 2
    await tick()
    expect(pane.querySelector(`.hotspot-map-status`)).toBe(heat_status)
    expect(target.querySelector(`.structure`)).toBe(structure)
    // preview of frame index 1, numbered from 1 like the step input
    expect(heat_status?.textContent).toContain(`Frame 2 preview`)
    request?.on_progress?.({
      current: 1.8,
      completed: 1,
      total: 2,
      stage: `Binning kinetic energy`,
    })
    await tick()
    const coverage = target.querySelector(`.hotspot-coverage`)
    const slider = target.querySelector(`.step-slider`)
    if (!coverage || !slider) throw new Error(`Missing hotspot coverage or frame slider`)
    expect(Number(getComputedStyle(slider).zIndex)).toBeGreaterThan(
      Number(getComputedStyle(coverage).zIndex),
    )
    expect(coverage.getAttribute(`aria-label`)).toContain(`1/2 sampled frames complete`)
    expect(coverage.querySelector(`pattern`)?.getAttribute(`width`)).toBe(`2`)
    expect(coverage.querySelector(`.completed`)?.getAttribute(`width`)).toBe(`1`)
    expect(coverage.querySelector(`.active`)?.getAttribute(`x1`)).toBe(`2`)
    button(`Cancel`)?.click()
    await tick()
    expect(request?.signal?.aborted).toBe(true)
    expect(coverage.querySelector(`.active`)).toBeNull()
    expect(coverage.getAttribute(`aria-label`)).not.toContain(`calculating`)
    props.trajectory = make_run()
    await tick()
    expect(target.querySelector(`.hotspot-coverage`)).toBeNull()
    expect(structure_props?.atom_opacity).toBe(1)
    expect(structure_props?.cutaway).toEqual(props.structure_props?.cutaway)
  })

  // one viewer re-hidden per control: each hidden entry removes its own control, no other,
  // at mount and on every update (ending on the first again, so hidden controls come back)
  test(`hidden: [control] removes that control alone`, async () => {
    const names = HIDEABLE_CONTROLS.map(([name]) => name)
    const props = $state(default_props({ show_controls: { hidden: [names[0]] } }))
    const target = await mount_ticked(props)
    const shown = () =>
      HIDEABLE_CONTROLS.filter(([, selector]) => target.querySelector(selector) !== null).map(
        ([name]) => name,
      )
    expect(shown(), `${names[0]} at mount`).toEqual(names.slice(1))
    for (const hidden of [...names.slice(1), names[0]]) {
      props.show_controls = { hidden: [hidden] }
      await tick()
      expect(shown(), hidden).toEqual(names.filter((name) => name !== hidden))
    }
    // no formats, no export pane
    props.show_controls = `always`
    props.export_formats = []
    await tick()
    expect(shown(), `export_formats=[]`).toEqual(
      names.filter((name) => name !== `export-pane`),
    )
  })

  test(`hidden analysis entries leave the menu; hiding all removes the menu`, async () => {
    const target = mount_trajectory(
      default_props({ show_controls: { hidden: [`msd-pane`, `spectroscopy-pane`] } }),
    )
    const analysis_button = doc_query<HTMLButtonElement>(`button[aria-label="Analysis"]`)
    expect(analysis_button.querySelectorAll(`svg`)).toHaveLength(1)
    analysis_button.click()
    await tick()
    expect(analysis_button.querySelectorAll(`svg`)).toHaveLength(1)
    const labels = [
      ...target.querySelectorAll(`.analysis-dropdown .view-mode-option span`),
    ].map((span) => span.textContent)
    expect(labels).toEqual([
      `Velocity autocorrelation & VDOS`,
      `Radial distribution function`,
      `Thermal hotspots`,
      `Structure identification`,
      `Data inspector`,
    ])

    // oxfmt-ignore
    const hidden = [`msd-pane`, `vacf-pane`, `rdf-pane`, `spectroscopy-pane`, `hotspots-pane`,
      `structure-id-pane`, `data-inspector-pane`] as const
    const bare = mount_trajectory(default_props({ show_controls: { hidden: [...hidden] } }))
    expect(bare.querySelector(`button[aria-label="Analysis"]`)).toBeNull()
  })

  test(`a custom trajectory_controls snippet replaces the bar and drives the step`, async () => {
    type ControlsProps = {
      trajectory: TrajectoryRun
      current_step_idx: number
      total_frames: number
      on_step_change: (idx: number) => void
    }
    const trajectory_controls = createRawSnippet<[ControlsProps]>((get_props) => ({
      render: () =>
        `<div class="custom-controls"><span></span><button type="button">jump</button></div>`,
      setup: (element) => {
        const span = element.querySelector(`span`)
        const button = element.querySelector(`button`)
        if (!span || !button) throw new Error(`custom controls did not render`)
        $effect(() => {
          const { trajectory, current_step_idx, total_frames } = get_props()
          span.textContent = `${trajectory.provenance.filename} ${current_step_idx}/${total_frames}`
        })
        button.addEventListener(`click`, () => get_props().on_step_change(2))
      },
    }))
    const props = $state(default_props({ trajectory_controls, current_step_idx: 0 }))
    const target = mount_trajectory(props)
    expect(target.querySelector(`.step-slider`)).toBeNull()
    expect(target.querySelector(`.filename`)).toBeNull()
    expect(target.querySelector(`.plot-type-toggle`)).not.toBeNull()
    expect(doc_query(`.custom-controls span`).textContent).toBe(`movie.extxyz 0/3`)
    doc_query<HTMLButtonElement>(`.custom-controls button`).click()
    flushSync()
    expect(props.current_step_idx).toBe(2)
    expect(doc_query(`.custom-controls span`).textContent).toBe(`movie.extxyz 2/3`)
  })

  // Labels number frames from 1 like the step input: frame 1, then round numbers up to N.
  // Explicit arrays are 0-based indices. One viewer, its run and step_labels swapped per case.
  test(`step_labels`, () => {
    const props = $state(default_props())
    const target = mount_trajectory(props)
    for (const [kind, step_labels, expected, frame_count] of [
      [`count`, 3, [`1`, `5`, `10`], 11],
      [`single frame`, 5, [], 1], // right after visible labels, so stale ones would show
      [
        `count above frames`,
        50,
        [`1`, `2`, `3`, `4`, `5`, `6`, `7`, `8`, `9`, `10`, `11`],
        11,
      ],
      [`spacing`, -4, [`1`, `4`, `8`, `11`], 11],
      [`explicit (out of range dropped)`, [0, 7, 10, 99], [`1`, `8`, `11`], 11],
      [`explicit with repeats, unsorted`, [10, 0, 0, 4], [`1`, `5`, `11`], 11],
      [`disabled`, 0, [], 11],
    ] as [string, Props[`step_labels`], string[], number][]) {
      const steps = Array.from({ length: frame_count }, (_unused, idx) => idx * 5)
      props.trajectory = make_run({ steps })
      props.step_labels = step_labels
      flushSync()
      const labels = [...target.querySelectorAll(`.step-label`)].map((element) =>
        element.textContent?.trim(),
      )
      expect(labels, kind).toEqual(expected)
      // Ticks sit at the frame's fraction of the slider (1.5% inset, 98% span)
      const ticks = [...target.querySelectorAll<HTMLElement>(`.step-tick`)].map(
        (element) => element.style.left,
      )
      expect(ticks, kind).toEqual(
        expected.map((label) => `${1.5 + ((Number(label) - 1) / 10) * 98}%`),
      )
    }
  })
})

describe(`plot`, () => {
  test(`distributions isolate one property and report finite sampled frames as rows arrive`, async () => {
    const run = make_run({
      steps: [0, 1, 2, 3, 4],
      properties: (idx): Record<string, number> =>
        idx === 0 ? { energy: -1 } : { energy: -1, force_max: idx / 10 },
    })
    const read_frame = vi.spyOn(run, `read_frame`)
    const properties = new TrajectoryProperties(run.properties.rows.slice(0, 1))
    const props = $state(
      default_props({
        trajectory: {
          ...run,
          get preview() {
            return run.preview
          },
          properties,
        },
        display_mode: `auto`,
        plot_type: `distribution`,
        distribution_property: undefined,
        histogram_props: { controls_open: true },
      }),
    )
    const target = await mount_ticked(props)
    const reads = read_frame.mock.calls.length
    const coverage = () =>
      shown_text(target.querySelector(`.plot-controls-pane .distribution-coverage`))
    expect(target.querySelector(`.content-area > .distribution-coverage`)).toBeNull()
    expect(coverage()).toContain(`Frames with values: 1 / 5 · loading…`)
    properties.push(run.properties.rows.slice(4))
    properties.finish()
    await tick()
    expect(coverage()).toContain(`Frames with values: 2 / 5 · sampled`)
    expect(target.querySelector(`.histogram text.axis-label`)?.textContent).toBe(`Energy (eV)`)
    expect(target.querySelector(`.histogram .legend-item`)).toBeNull()
    expect(target.querySelector(`.histogram .y2-axis`)).toBeNull()

    props.distribution_property = `force_max`
    await tick()
    expect(coverage()).toContain(`Frames with values: 1 / 5 · sampled`)
    expect(target.querySelector(`.histogram text.axis-label`)?.textContent).toBe(`Fmax (eV/Å)`)
    // Axis options decode the host's HTML label to plain text.
    props.property_labels = { force_max: `&alpha; F<sub>max</sub>` }
    await tick()
    await fire(query(target, `.histogram .x-label .axis-trigger`))
    expect(option_labels()).toEqual([`Energy (eV)`, `α Fmax (eV/Å)`])
    await fire(doc_query(`[role="option"]:not([aria-selected="true"])`))
    expect(props.distribution_property).toBe(`energy`)
    props.distribution_property = `force_max`
    await tick()
    const count_ticks = [...target.querySelectorAll(`.histogram .y-axis .tick text`)].map(
      (label) => label.textContent,
    )
    expect(count_ticks.length).toBeGreaterThan(1)
    expect(new Set(count_ticks).size).toBe(count_ticks.length)
    expect(read_frame).toHaveBeenCalledTimes(reads)

    props.trajectory = make_run({ properties: () => ({ temperature: 300 }) })
    await tick()
    expect(coverage()).toContain(`Frames with values: 3 / 3`)
    expect(coverage()).not.toContain(`sampled`)
    expect(target.querySelector(`.histogram text.axis-label`)?.textContent).toBe(
      `Temperature (K)`,
    )
    // Flat distributions remain useful; only the automatic time plot should be hidden.
    expect(target.querySelector(`.histogram`)).not.toBeNull()
    expect(target.querySelector(`.histogram .axis-trigger`)).toBeNull()
    props.plot_type = `time-series`
    await tick()
    expect(target.querySelector(`.content-area > .plot-frame`)).toBeNull()
    query<HTMLButtonElement>(target, `${CONTROLS} .view-mode-button`).click()
    await tick()
    menu_option(target, `Plot-only`).click()
    await tick()
    expect(target.querySelector(`.plot-type-toggle`)).not.toBeNull()
  })

  test(`time-series visibility survives legend actions, parent writes and distribution selection`, async () => {
    const generate_series = vi.spyOn(plotting, `generate_plot_series`)
    const prepared_rows = () => generate_series.mock.calls.filter(([rows]) => rows.length)
    const prepare_scatter = vi.spyOn(plotting, `prepare_trajectory_scatter_series`)
    const on_toggle = vi.fn()
    const props = $state(
      default_props({
        visible_properties: undefined,
        display_mode: `plot`,
        scatter_props: { legend: { on_toggle } },
      }),
    )
    const target = await mount_ticked(props)
    // Unset: the default selection is written back once the series exist
    expect(props.visible_properties?.toSorted()).toEqual([`energy`, `force_max`])
    expect(legend_state(target)).toEqual({ Energy: true, Fmax: true, Volume: false })
    const preparations = prepare_scatter.mock.calls.length
    expect(preparations).toBeGreaterThan(0)
    expect(prepared_rows()).toHaveLength(1)

    const energy_item = () =>
      target.querySelector<HTMLElement>(
        `.legend-item[aria-label="Toggle visibility for Energy"]`,
      )
    energy_item()?.click()
    await tick()
    expect(legend_state(target)).toEqual({ Energy: false, Fmax: true, Volume: false })
    expect(props.visible_properties).toEqual([`force_max`])
    expect(on_toggle).toHaveBeenCalledOnce()
    energy_item()?.click()
    await tick()
    expect(props.visible_properties?.toSorted()).toEqual([`energy`, `force_max`])

    energy_item()?.dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }))
    await tick()
    expect(props.visible_properties).toEqual([`energy`])
    props.visible_properties = [`volume`]
    await tick()
    expect(legend_state(target)).toEqual({ Energy: false, Fmax: false, Volume: true })
    // Visibility changes re-run the (cached) scatter preparation over the same data arrays
    const first_prepared = prepare_scatter.mock.calls[preparations - 1][0]
    expect(prepare_scatter.mock.lastCall?.[0]).toHaveLength(first_prepared.length)
    prepare_scatter.mock.lastCall?.[0].forEach((srs, idx) =>
      expect(srs.y).toBe(first_prepared[idx].y),
    )
    props.plot_type = `distribution`
    props.distribution_property = `force_max`
    await tick()
    expect(target.querySelector(X_PICKER)).toBeNull()
    expect(target.querySelector(`.histogram text.axis-label`)?.textContent).toBe(`Fmax (eV/Å)`)
    expect(props.visible_properties).toEqual([`volume`])
    props.plot_type = `time-series`
    await tick()
    expect(legend_state(target)).toEqual({ Energy: false, Fmax: false, Volume: true })
    // oxfmt-ignore
    for (const [properties, expected] of [
      [[], [false, false, false]],
      [[`Energy`], [false, false, false]],
      [[`energy`], [true, false, false]],
      [[`ENERGY`, `force_max`, `volume`], [false, true, true]],
    ] as const) {
      props.visible_properties = [...properties]
      await tick()
      expect(Object.values(legend_state(target))).toEqual(expected)
    }
    expect(prepared_rows()).toHaveLength(2)
  })

  // 1500 frames are downsampled and smoothed, so each value comes with its raw one: sample 64
  // is frame 238 (5 fs each), where energy is -3 + 238 and force_max 0.3 - 23.8, both linear
  // and so left as they are by the moving average
  test.each([
    [`a lone property when turned off`, false, 3, `Time: 5 fs Energy: −2 eV`],
    [
      `every plotted property by default`,
      undefined,
      3,
      `Time: 5 fs Energy: −2 eV Fmax: 0.2 eV/Å`,
    ],
    [
      `them along x whatever axis is asked for`,
      `y`,
      3,
      `Time: 5 fs Energy: −2 eV Fmax: 0.2 eV/Å`,
    ],
    [
      `smoothed properties with their raw values`,
      true,
      1500,
      `Time: 1190 fs Energy: 235 eV (raw: 235 eV) Fmax: −23.5 eV/Å (raw: −23.5 eV/Å)`,
    ],
    // a tooltip snippet replacing the plot's keeps its single hover unless asked to share
    [`one property under a custom tooltip`, undefined, 3, `custom: alone`],
    [`every property under a custom tooltip asked to`, true, 3, `custom: 2`],
  ])(
    `time-series tooltip reads %s at the hovered frame`,
    async (_name, shared, n_frames, text) => {
      const steps = Array.from({ length: n_frames }, (_, idx) => 10 * idx)
      const props = $state(
        default_props({ display_mode: `plot`, trajectory: make_run({ steps }) }),
      )
      const target = await mount_ticked(props)
      // `hovered` and `tooltip_point` reach the plot through scatter_props, once it has series
      // (a point it cannot find is dropped)
      const custom = createRawSnippet<[{ shared?: { points: unknown[] } }]>((info) => ({
        render: () => `<span>custom: ${info().shared?.points.length ?? `alone`}</span>`,
      }))
      const guided = shared !== false && text !== `custom: alone`
      props.scatter_props = {
        hover_config: { shared },
        ...(text.startsWith(`custom`) && { tooltip: custom }),
        hovered: true,
        tooltip_point: { x: 5, y: -2, series_idx: 0, point_idx: n_frames > 3 ? 64 : 1 },
      } as Props[`scatter_props`]
      await tick()
      const tooltip = target.querySelector(`.scatter .plot-tooltip`)
      expect(tooltip?.textContent.replaceAll(/\s+/g, ` `).trim()).toBe(text)
      expect(target.querySelectorAll(`.shared-hover circle`)).toHaveLength(guided ? 2 : 0)
      const guide = target.querySelector(`.shared-hover line`)
      expect(guide?.getAttribute(`x1`)).toBe(guide?.getAttribute(`x2`))
    },
  )

  test(`re-derives default series visibility for a swapped-in run`, async () => {
    const props = $state(
      default_props({ visible_properties: undefined, display_mode: `plot` }),
    )
    const target = await mount_ticked(props)
    expect(legend_state(target)).toEqual({ Energy: true, Fmax: true, Volume: false })
    // defaults written for run A must not stick and hide run B's series
    props.trajectory = make_run({
      properties: (idx) => ({ temperature: 300 + idx, pressure: 1 - idx }),
    })
    await tick()
    await tick()
    expect(Object.values(legend_state(target))).toContain(true)
    expect(props.visible_properties?.length).toBeGreaterThan(0)
    // a host (or legend) choice is a standing request and survives the next swap
    props.visible_properties = [`pressure`]
    props.trajectory = make_run({
      properties: (idx) => ({ temperature: 310 + idx, pressure: 2 - idx }),
    })
    await tick()
    await tick()
    expect(props.visible_properties).toEqual([`pressure`])
  })

  test(`time-series can replace energy with a distinct SCF axis group`, async () => {
    const props = $state(
      default_props({
        visible_properties: undefined,
        property_labels: { scf_energy_delta: `SCF` },
        trajectory: make_run({
          properties: (idx) => ({
            energy: -3 + idx,
            force_max: 3 - idx,
            scf_energy_delta: 0.1 / (idx + 1),
          }),
        }),
      }),
    )
    const target = await mount_ticked(props)
    target
      .querySelector<HTMLElement>(`.legend-item[aria-label="Toggle visibility for SCF"]`)
      ?.click()
    await tick()
    expect(props.visible_properties?.toSorted()).toEqual([`force_max`, `scf_energy_delta`])
    expect(legend_state(target)).toEqual({ Energy: false, Fmax: true, SCF: true })
  })

  // oxfmt-ignore
  test.each([
    [`time when steps and a time step exist`, make_run(), `time`, [`Frame`, `Step`, `Time (fs)`]],
    [`step without a time step`, make_run({ time_step: null }), `step`, [`Frame`, `Step`]],
    [`frame when steps equal frame numbers`, make_run({ steps: [0, 1, 2], time_step: null }), `frame`, []],
  ] as const)(
    `x_quantity auto-picks %s and writes it back`,
    async (_kind, run, expected, options) => {
      const props = $state(default_props({ trajectory: run, x_quantity: undefined }))
      const target = await mount_ticked(props)
      expect(props.x_quantity).toBe(expected)
      const picker = target.querySelector(X_PICKER)
      expect(picker !== null).toBe(options.length > 0)
      if (picker) await fire(picker)
      expect(option_labels()).toEqual(options)
      expect(option_labels(`[role="option"][aria-selected="true"]`)).toEqual(options.slice(-1))
    },
  )

  test(`an explicit x_quantity is honoured and survives runs that cannot show it`, async () => {
    const on_axis_change = vi.fn()
    const header_controls = createRawSnippet(() => ({
      render: () => `<span class="host-header">host</span>`,
    }))
    const props = $state(
      default_props({
        x_quantity: `step` as TrajectoryXQuantity | undefined,
        scatter_props: { on_axis_change, header_controls },
      }),
    )
    const target = await mount_ticked(props)
    expect(props.x_quantity).toBe(`step`)
    expect(axis_labels(target)[0]).toBe(`Step`)
    expect(doc_query(X_PICKER).getAttribute(`aria-label`)).toBe(`x axis: Step`)
    expect(target.querySelector(`.scatter .header-controls .plot-type-toggle`)).not.toBeNull()
    expect(target.querySelector(`.scatter .header-controls .host-header`)).not.toBeNull()

    props.trajectory = make_run({ steps: [0, 1, 2], time_step: null })
    await tick()
    expect(props.x_quantity).toBe(`frame`)
    expect(axis_labels(target)[0]).toBe(`Frame`)
    props.trajectory = make_run()
    await tick()
    expect(props.x_quantity).toBe(`step`)

    props.x_quantity = `time`
    await tick()
    expect(axis_labels(target)[0]).toBe(`Time (fs)`)
    await fire(doc_query(X_PICKER))
    expect(option_labels(`[role="option"][aria-selected="true"]`)).toEqual([`Time (fs)`])
    await fire(doc_query(`[role="option"]`))
    expect(props.x_quantity).toBe(`frame`)
    expect(axis_labels(target)[0]).toBe(`Frame`)
    expect(on_axis_change).toHaveBeenCalledExactlyOnceWith(`x`, `frame`)
  })

  // oxfmt-ignore
  test.each([[`time-series`, 3], [`distribution`, 3], [`distribution`, 1]] as const)(
    `%s with %s frames switches energy references with custom labels and preserves source data`,
    async (plot_type, frame_count) => {
      const prepare_scatter = vi.spyOn(plotting, `prepare_trajectory_scatter_series`)
      const extra_controls = createRawSnippet(() => ({ render: () => `<p>Host control</p>` }))
      const run = make_run({
        steps: Array.from({ length: frame_count }, (_, idx) => idx * 10),
      })
      const read_frame = vi.spyOn(run, `read_frame`)
      const props = $state(
        default_props({
          trajectory: run,
          plot_type,
          relative_energy: false,
          property_labels: { energy: `Total E`, force_max: `Max |F|` },
          scatter_props: { controls_open: true, controls_extra: extra_controls },
          histogram_props: { controls_open: true, controls_extra: extra_controls },
        }),
      )
      const target = await mount_ticked(props)
      const reads = read_frame.mock.calls.length
      const toggle = doc_query<HTMLInputElement>(`input[name=relative_energy]`)
      expect(document.body.textContent).toContain(`Host control`)
      for (const relative of [false, true, false]) {
        if (relative) toggle.click()
        else props.relative_energy = false
        await tick()
        expect(props.relative_energy).toBe(relative)
        expect(toggle.checked).toBe(relative)
        const label = relative ? `Δ Total E` : `Total E`
        if (plot_type === `time-series`) {
          expect(Object.keys(legend_state(target))).toEqual([label, `Max |F|`, `Volume`])
          expect(axis_labels(target)).toEqual([`Time (fs)`, `${label} (eV)`, `Max |F| (eV/Å)`])
          expect_axis_titles_placed(target) // the y2 title sat 80 px below center
          expect(
            prepare_scatter.mock.lastCall?.[0].find((srs) => srs.id === `energy`)?.y,
          ).toEqual(relative ? [0, 1, 2] : [-3, -2, -1])
        } else {
          expect(target.querySelector(`.histogram text.axis-label`)?.textContent).toContain(
            `${label} (eV)`,
          )
        }
      }
      expect(read_frame).toHaveBeenCalledTimes(reads)
    },
  )
})

// ScatterPlot pads to fit the axes shown (the y2 axis here); a side the caller pins holds
// exactly, where fixed 60/100 px floors used to override it
test(`the time-series plot keeps a caller's pinned padding`, async () => {
  const plot_area = async (padding: { r: number; b: number }) => {
    const target = await mount_ticked(default_props({ scatter_props: { padding } }))
    return clip_rect(query(target, `.scatter`))
  }
  const [tight, loose] = await Promise.all([
    plot_area({ r: 30, b: 20 }),
    plot_area({ r: 80, b: 50 }),
  ])
  expect(tight.x).toBe(loose.x)
  expect(tight.width - loose.width).toBeCloseTo(50, 9)
  expect(tight.height - loose.height).toBeCloseTo(30, 9)
})

describe(`banners`, () => {
  // One failure as a rejected promise and as a synchronous throw
  const failing = (message: string) =>
    [
      [`rejected`, () => Promise.reject(new Error(message))],
      [
        `thrown`,
        () => {
          throw new Error(message)
        },
      ],
    ] as const

  test(`parse warnings render as a dismissible banner`, async () => {
    const collector = create_warning_collector(() => {}, [`odd header`, `missing cell`])
    const run = Object.assign(make_run({ warnings: collector.warnings }), {
      subscribe_warnings: collector.subscribe,
    })
    const props = $state(default_props({ trajectory: run }))
    const target = mount_trajectory(props)
    // scoped by content: analysis panes render warnings of their own (an RDF pane tells a
    // lattice-less run why g(r) is unavailable) and those are not this banner
    const find_parse_banner = (root: ParentNode) =>
      [...root.querySelectorAll<HTMLElement>(`.status-message.warning`)].find((node) =>
        node.textContent?.includes(`parse warning`),
      )
    const banner = find_parse_banner(document) as HTMLElement
    expect(banner.textContent).toContain(`2 parse warnings: odd header; missing cell`)
    // in the shared top-center notice column, clear of the bottom-edge AtomLegend
    expect(banner.closest(`.viewer-notices`)).toBeInstanceOf(HTMLElement)
    banner.querySelector<HTMLButtonElement>(`button[aria-label="Dismiss message"]`)?.click()
    await tick()
    expect(find_parse_banner(target)).toBeUndefined()
    const fresh_viewer = mount_trajectory(default_props())
    expect(find_parse_banner(fresh_viewer)).toBeUndefined()
    // a lazy read's warning after the open keeps the banner dismissed for this run
    collector.warn(`frame 2 skipped`)
    await Promise.resolve()
    await tick()
    expect(find_parse_banner(target)).toBeUndefined()
    expect(run.warnings).toHaveLength(3)
    // a new trajectory resets the dismissal
    props.trajectory = make_run({ warnings: [`bad cell`] })
    flushSync()
    expect(find_parse_banner(target)?.textContent).toContain(`1 parse warning: bad cell`)
  })

  test.each(failing(`disk on fire`))(
    `a %s frame read shows an error banner until the step changes`,
    async (_kind, request) => {
      vi.spyOn(console, `error`).mockImplementation(() => {})
      const run = host_run(summarize_run(make_run()), request)
      const props = $state(default_props({ trajectory: run, current_step_idx: 0 }))
      const target = mount_trajectory(props)
      props.current_step_idx = 1
      await vi.waitFor(() =>
        expect(target.querySelector(`.status-message.error`)?.textContent).toContain(
          `Failed to load frame 2: disk on fire`,
        ),
      )
      // Back on the preview frame (served synchronously) the banner goes away
      props.current_step_idx = 0
      await tick()
      expect(target.querySelector(`.status-message.error`)).toBeNull()
      props.current_step_idx = 2
      await vi.waitFor(() =>
        expect(target.querySelector(`.status-message.error`)?.textContent).toContain(
          `frame 3`,
        ),
      )
      doc_query<HTMLButtonElement>(`.status-message.error button`).click()
      await tick()
      expect(target.querySelector(`.status-message.error`)).toBeNull()
    },
  )

  test(`playback steps past an unreadable frame and lists it with the parse warnings`, async () => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {}) // its failed prefetch
    const base = make_run({ steps: [0, 10, 20, 30] })
    const run = host_run(summarize_run(base), (idx) =>
      idx === 2
        ? Promise.reject(new Error(`non-finite positions`))
        : Promise.resolve(base.read_frame(idx)),
    )
    const props = $state(
      default_props({ trajectory: run, auto_play: true, fps: 30, current_step_idx: 0 }),
    )
    const target = mount_trajectory(props)
    await vi.waitFor(() => expect(props.current_step_idx).toBe(3))
    const prefetch_logs = warn.mock.calls.length
    expect(prefetch_logs).toBeGreaterThan(0)
    // Later loops past the frame neither re-list it nor re-log its failed prefetch
    for (const idx of [0, 3]) await vi.waitFor(() => expect(props.current_step_idx).toBe(idx))
    expect(
      target.querySelector(`.viewer-notices .status-message.warning`)?.textContent,
    ).toContain(`1 parse warning: Playback skipped unreadable frame 3: non-finite positions`)
    expect(warn).toHaveBeenCalledTimes(prefetch_logs)
    expect(target.querySelector(`.status-message.error`)).toBeNull()
    expect(doc_query(`.play-button`).getAttribute(`aria-label`)).toBe(`Pause`)
  })

  test.each(failing(`no full pass`))(
    `a %s trail collection shows a retryable error and the viewer keeps rendering`,
    async (kind, collect) => {
      const run = make_run()
      const collect_positions = vi.fn(run.collect_positions).mockImplementationOnce(collect)
      const target = mount_trajectory(
        default_props({
          trajectory: { ...run, collect_positions },
          active_pane: `controls`,
          diff_reference: kind === `rejected` ? `first` : `off`,
          structure_props: { scene_props: { show_trajectory_lines: true } },
        }),
      )
      await vi.waitFor(() =>
        expect(target.querySelector(`.viewer-notices .error`)?.textContent).toContain(
          `no full pass`,
        ),
      )
      expect(target.textContent).not.toContain(`Collecting frame positions`)
      expect(target.querySelector(`.structure`)).not.toBeNull()
      const retry = [...target.querySelectorAll(`button`)].find(
        (button) => button.textContent.trim() === `Retry`,
      )
      expect(retry).toBeDefined()
      retry?.click()
      await vi.waitFor(() => expect(collect_positions).toHaveBeenCalledTimes(2))
      if (kind === `rejected`)
        await vi.waitFor(() => expect(shown_text(target)).toContain(`vs frame 1`))
      expect(target.textContent).not.toContain(`no full pass`)
    },
  )
})

describe(`panes`, () => {
  test(`active_pane opens exactly one pane at a time`, async () => {
    // passed, so the bound prop reads back the toggles
    const props = $state(
      default_props({ active_pane: null as Pane, data_inspector_open: false }),
    )
    const target = mount_trajectory(props)
    const open_panes = () =>
      [...target.querySelectorAll(`.viewer-pane-open`)].map((pane) =>
        [...pane.classList].find((cls) => /^(?:trajectory-|export-).*pane$/.test(cls)),
      )

    props.active_pane = `info`
    await tick()
    expect(open_panes()).toEqual([`trajectory-info-pane`])
    props.active_pane = `export`
    await tick()
    expect(open_panes()).toEqual([`export-pane`])
    for (const kind of [`structure`, `trajectory`]) {
      const flight_anchor = doc_query<HTMLButtonElement>(`.${kind}-flight-toggle`)
      expect(getComputedStyle(flight_anchor).visibility).toBe(`hidden`)
      expect(flight_anchor.tabIndex).toBe(-1)
      expect(flight_anchor.getAttribute(`aria-hidden`)).toBe(`true`)
    }
    const launch_flight = [...doc_query(`.export-pane`).querySelectorAll(`button`)].find(
      (button) => button.textContent?.includes(`Plan camera flight`),
    )
    expect(launch_flight).toBeDefined()
    launch_flight?.click()
    await tick()
    expect(props.active_pane).toBe(`flight`)
    expect(open_panes()).toEqual([`trajectory-flight-pane`])
    const planner = doc_query(`.trajectory-flight-pane`)
    // The paired frame controls synchronize number/slider edits and retain valid bounds.
    const frame_inputs = [...planner.querySelectorAll<HTMLInputElement>(`.input-row input`)]
    // oxfmt-ignore
    expect(frame_inputs.map((input) => input.type)).toEqual([`number`, `range`, `number`, `range`])
    const [first_number, first_slider, last_number, last_slider] = frame_inputs
    // numbered 1..N like the step input
    expect([first_number.value, first_number.min, last_number.value]).toEqual([`1`, `1`, `3`])
    set_input(first_number, `2`)
    await tick()
    expect(first_slider.value).toBe(`2`)
    expect(last_number.min).toBe(`2`)
    set_input(last_slider, `2`)
    await tick()
    expect(last_number.value).toBe(`2`)
    last_number.value = ``
    last_number.dispatchEvent(new Event(`change`, { bubbles: true }))
    await tick()
    expect(last_number.value).toBe(`2`)
    planner.style.left = `123px`
    planner.style.top = `234px`
    const content = doc_query(`.trajectory > .viewer-row > .content-area`)
    await resize_element(content, 1000, 600)
    trigger_resize_observer(content)
    await tick()
    expect(doc_query(`.trajectory`).style.getPropertyValue(`--traj-pane-max-height`)).toBe(
      `600px`,
    )
    expect([planner.style.left, planner.style.top]).toEqual([`123px`, `234px`])
    // the planner opens pinned, so only Escape (not the next pane) closes it
    await fire(planner, keydown(`Escape`))
    expect(open_panes()).toEqual([])
    doc_query<HTMLButtonElement>(`.structure-export-toggle`).click()
    await tick()
    const structure_export = doc_query(`.structure .export-pane`)
    const structure_flight = [...structure_export.querySelectorAll(`button`)].find((button) =>
      button.textContent?.includes(`Plan camera flight`),
    )
    expect(structure_flight).toBeDefined()
    // the flight is the trajectory's to record: no video the structure pane could never enable
    expect(structure_export.textContent).not.toContain(`Video · AV1`)
    structure_flight?.click()
    await tick()
    expect(props.active_pane).toBe(`flight`)
    expect(open_panes()).toEqual([`trajectory-flight-pane`])
    expect(target.querySelector(`.structure-flight-pane.viewer-pane-open`)).toBeNull()
    await fire(planner, keydown(`Escape`))

    await open_analysis(target, `Mean squared displacement`)
    expect(props.active_pane).toBe(`msd`)
    expect(open_panes()).toEqual([`trajectory-msd-pane`])
    expect(target.querySelector(`.analysis-dropdown`)).toBeNull()
    // The inspector is a sidebar beside the open pane, not a pane that replaces it, and its
    // menu entry toggles it. Closed, it unmounts and builds no tables.
    const sidebar = () => target.querySelector(`.trajectory-data-inspector-sidebar`)
    expect(sidebar()).toBeNull()
    await open_analysis(target, `Data inspector`)
    expect(props.data_inspector_open).toBe(true)
    expect(sidebar()?.querySelector(`table`)).not.toBeNull()
    // an analysis pane opened next leaves the sidebar open
    await open_analysis(target, `Mean squared displacement`)
    expect(props.active_pane).toBe(`msd`)
    expect(open_panes()).toEqual([`trajectory-msd-pane`])
    expect(props.data_inspector_open).toBe(true)
    expect(query(target, `.viewer-row`).classList.contains(`docked-sidebar-row`)).toBe(true)
    await open_analysis(target, `Data inspector`)
    expect(props.data_inspector_open).toBe(false)
    expect(sidebar()).toBeNull()
    props.active_pane = null
    await tick()
    expect(open_panes()).toEqual([])

    // A pane's own toggle reports through active_pane too
    doc_query<HTMLButtonElement>(`.trajectory-info-toggle`).click()
    await tick()
    expect(props.active_pane).toBe(`info`)
    doc_query<HTMLButtonElement>(`.trajectory-info-toggle`).click()
    await tick()
    expect(props.active_pane).toBeNull()
  })

  // The structure's controls pane is this viewer's `controls`, so it pins inside Structure
  test.each([
    [`info`, `msd`, `.trajectory-info-pane`],
    [`msd`, `export`, `.trajectory-msd-pane`],
    [`vacf`, `info`, `.trajectory-vacf-pane`],
    [`rdf`, `hotspots`, `.trajectory-rdf-pane`],
    [`structure-id`, `flight`, `.trajectory-structure-id-pane`],
    [`export`, `rdf`, `.info-section .export-pane`],
    [`hotspots`, `info`, `.hotspots-pane`],
    [`flight`, `structure-id`, `.trajectory-flight-pane`],
    [`controls`, `rdf`, `.controls-pane`],
  ] as const)(
    `a pinned %s pane stays open beside %s until closed`,
    async (pinned, opened, selector) => {
      const props = $state(default_props({ active_pane: pinned as Pane }))
      const target = await mount_ticked(props)
      const pin = () => query(target, `${selector} button.pin-button`)
      const opens_pinned = pinned === `flight` || pinned === `hotspots`
      if (!opens_pinned) await fire(pin())
      expect(pin().getAttribute(`aria-pressed`)).toBe(`true`)
      props.active_pane = opened
      await settle_imports()
      expect(query(target, selector).style.display).toBe(`grid`)
      expect(target.querySelectorAll(`.viewer-pane-open`)).toHaveLength(2)
      // Escape dismisses the pinned pane too (each press the topmost) and clears its pin
      await fire(query(target, `.trajectory`), keydown(`Escape`))
      await fire(query(target, `.trajectory`), keydown(`Escape`))
      expect(target.querySelectorAll(`.viewer-pane-open`)).toHaveLength(0)
      props.active_pane = pinned
      await tick()
      expect(pin().getAttribute(`aria-pressed`)).toBe(`${opens_pinned}`)
    },
  )

  test(`analysis panes that fail to load close with an error, and opening one again retries`, async () => {
    vi.doMock(`#lib/trajectory/analysis-panes.ts`, () => {
      throw new Error(`offline`)
    })
    const props = $state(
      default_props({ active_pane: `msd` as Pane, data_inspector_open: true }),
    )
    const target = await mount_ticked(props)
    await vi.waitFor(() =>
      expect(target.textContent).toContain(`Analysis panes failed to load`),
    )
    expect([props.active_pane, props.data_inspector_open]).toEqual([null, false])
    vi.doUnmock(`#lib/trajectory/analysis-panes.ts`)
    await open_analysis(target, `Mean squared displacement`)
    expect(target.querySelector(`.trajectory-msd-pane.viewer-pane-open`)).not.toBeNull()
    expect(target.textContent).not.toContain(`Analysis panes failed to load`)
  })

  test(`selecting a frame in the data inspector pauses playback and displays it`, async () => {
    const target = await mount_ticked(default_props({ data_inspector_open: true, fps: 1 }))
    const inspector = query(target, `.trajectory-data-inspector-sidebar`)
    await fire(query(inspector, `button[role="tab"][data-value="frames"]`))
    const play = query(target, `${CONTROLS} .play-button`)
    await fire(play)
    expect(play.getAttribute(`aria-label`)).toBe(`Pause`)
    await fire(query(inspector, `tbody tr[data-row-idx="2"] td`))
    expect(play.getAttribute(`aria-label`)).toBe(`Play`)
    expect(query(target, `.step-slider`).getAttribute(`aria-valuetext`)).toBe(`3 of 3`)
  })

  test(`the trajectory export pane notes disordered frames`, async () => {
    const structure_props = last_props<StructureProps>(structure_component)
    const frames = [0, 1].map((step) => make_trajectory_frame(step, 2))
    frames[1].structure.sites[0].species = [{ element: `H`, occu: 0.5 }]
    const trajectory = trajectory_from_frames(frames)
    const props = $state(
      default_props({ trajectory, active_pane: `export` as Pane, current_step_idx: 0 }),
    )
    const target = await mount_ticked(props)
    const note_shown = () =>
      query(target, `.info-section .export-pane`).textContent?.includes(`stacked full atoms`)
    expect(note_shown()).toBe(false)
    props.current_step_idx = 1
    await vi.waitFor(() => expect(note_shown()).toBe(true))
    expect(structure_props().enable_order_disorder).toBe(false)
  })

  test(`the spectroscopy pane pauses playback and takes over the plot region`, async () => {
    const on_pause = vi.fn()
    const props = $state(
      default_props({ auto_play: true, active_pane: null as Pane, on_pause }),
    )
    const target = await mount_ticked(props)
    expect(doc_query(`.play-button`).getAttribute(`aria-label`)).toBe(`Pause`)
    // Trajectory forwards its keys to playback, so the nav buttons name their shortcuts
    const nav_keys = [`Previous step`, `Pause`, `Next step`].map((label) =>
      doc_query(`[aria-label="${label}"]`).getAttribute(`aria-keyshortcuts`),
    )
    expect(nav_keys).toEqual([`ArrowLeft`, `Space`, `ArrowRight`])
    expect(target.querySelector(X_PICKER)).not.toBeNull()
    // the info pane ends with them all, `trajectory` (V) included since the run has a plot
    expect_shortcuts_in_pane(target, `.trajectory-info-pane`, [
      `viewer`,
      `sequence`,
      `trajectory`,
    ])

    props.active_pane = `spectroscopy`
    await settle_imports()
    expect(doc_query(`.play-button`).getAttribute(`aria-label`)).toBe(`Play`)
    expect(on_pause).toHaveBeenCalledOnce()
    expect(target.querySelector(`.trajectory.spectroscopy-mode`)).not.toBeNull()
    expect(target.querySelector(`.scatter`)).toBeNull()
    expect(target.querySelector(X_PICKER)).toBeNull()
    expect(doc_query(`.trajectory-spectroscopy-inline`).hidden).toBe(false)

    props.active_pane = null
    await tick()
    expect(target.querySelector(`.scatter`)).not.toBeNull()
    expect(doc_query(`.trajectory-spectroscopy-inline`).hidden).toBe(true)
    // auto_play is a standing request: playback resumes once the pane releases it
    expect(doc_query(`.play-button`).getAttribute(`aria-label`)).toBe(`Pause`)
  })
})

describe(`events`, () => {
  test(`focused viewer shortcuts step frames and cycle views without affecting a hovered sibling`, async () => {
    const changed = vi.fn()
    const props = $state(
      default_props({
        current_step_idx: 0,
        display_mode: `auto`,
        on_display_mode_change: changed,
      }),
    )
    const target = mount_trajectory(props)
    const sibling_props = $state(default_props())
    const sibling = query(mount_trajectory(sibling_props), `.trajectory`)
    const viewer = query(target, `.trajectory`)
    const view_button = query<HTMLButtonElement>(viewer, `${CONTROLS} .view-mode-button`)
    const sibling_button = query<HTMLButtonElement>(sibling, `${CONTROLS} .view-mode-button`)
    expect(viewer.getAttribute(`role`)).toBe(`application`)
    expect(viewer.getAttribute(`tabindex`)).toBe(`0`)
    expect(viewer.getAttribute(`aria-keyshortcuts`)).toBe(`V Shift+V`)
    sibling.dispatchEvent(new PointerEvent(`pointerenter`))
    viewer.focus()
    viewer.dispatchEvent(new KeyboardEvent(`keydown`, { key: `ArrowRight`, bubbles: true }))
    flushSync()
    expect(props.current_step_idx).toBe(1)
    vi.useFakeTimers({ toFake: [`setTimeout`, `clearTimeout`] })
    const modes: Props[`display_mode`][] = [`structure`, `structure+plot`, `plot`]
    for (const shift_key of [false, true]) {
      for (const mode of [...(shift_key ? modes.toReversed() : modes), `auto`]) {
        // Descendant focus must survive modes that remove the structure viewer entirely.
        const focused = viewer.querySelector<HTMLElement>(`.structure`) ?? viewer
        focused.focus()
        const event = keydown(shift_key ? `V` : `v`, { shiftKey: shift_key, cancelable: true })
        focused.dispatchEvent(event)
        await tick()
        expect(event.defaultPrevented).toBe(true)
        expect(props.display_mode).toBe(mode)
        expect(document.activeElement).toBe(viewer)
        expect(sibling_props.display_mode).toBe(`structure+plot`)
        expect(view_button.style.transition).toBe(`none`)
        expect(sibling_button.style.boxShadow).toBe(``)
        vi.advanceTimersByTime(250)
        await tick()
        expect(view_button.style.transition).toBe(`none`)
      }
    }
    expect(changed).toHaveBeenCalledTimes(8)
    vi.advanceTimersByTime(150)
    await tick()
    expect(view_button.style.boxShadow).toBe(``)
    // hovered without focus too, like `f`; only the hovered viewer reacts
    viewer.blur()
    sibling.dispatchEvent(new PointerEvent(`pointerleave`))
    viewer.dispatchEvent(new PointerEvent(`pointerenter`))
    window.dispatchEvent(keydown(`v`, { cancelable: true }))
    await tick()
    // oxfmt-ignore
    expect([props.display_mode, sibling_props.display_mode]).toEqual([`structure`, `structure+plot`])
  })

  // document.activeElement is the shadow host, so focus inside a widget's shadow root must
  // still be kept on the viewer when a mode change unmounts the focused structure
  test(`view shortcut keeps focus on a viewer in a shadow root`, async () => {
    const host = document.createElement(`div`)
    document.body.append(host)
    const shadow = host.attachShadow({ mode: `open` })
    const props = $state(default_props({ display_mode: `structure` }))
    mounted.push(mount(Trajectory, { target: shadow, props }))
    flushSync()
    const viewer = query(shadow, `.trajectory`)
    const structure = query(viewer, `.structure`)
    structure.focus()
    structure.dispatchEvent(keydown(`v`, { cancelable: true, bubbles: true }))
    await tick()
    expect(props.display_mode).toBe(`structure+plot`)
    expect(shadow.activeElement).toBe(viewer)
    host.remove()
  })

  // one viewer for every case: an ignored key leaves nothing behind for the next
  test(`view shortcut ignores modified, repeated, composing and editable-target keys`, async () => {
    const changed = vi.fn()
    const props = $state(default_props({ on_display_mode_change: changed }))
    const viewer = query(mount_trajectory(props), `.trajectory`)
    const cases: { name: string; init?: KeyboardEventInit; tag?: string }[] = [
      { name: `Ctrl`, init: { ctrlKey: true } },
      { name: `Meta`, init: { metaKey: true } },
      { name: `Alt`, init: { altKey: true } },
      { name: `autorepeat`, init: { repeat: true } },
      { name: `composition`, init: { isComposing: true } },
      { name: `input`, tag: `input` },
      { name: `textarea`, tag: `textarea` },
      { name: `select`, tag: `select` },
      { name: `editable text`, tag: `div` },
    ]
    for (const { name, init, tag } of cases) {
      const target = tag ? document.createElement(tag) : viewer
      if (tag) {
        if (tag === `div`) target.contentEditable = `true`
        viewer.append(target)
      }
      target.focus()
      const event = keydown(`v`, { cancelable: true, ...init })
      target.dispatchEvent(event)
      await tick()
      expect(props.display_mode, name).toBe(`structure+plot`)
      expect(changed, name).not.toHaveBeenCalled()
      expect(event.defaultPrevented, name).toBe(false)
      expect(
        viewer.querySelector(`${CONTROLS} .view-mode-button`)?.getAttribute(`style`),
        name,
      ).not.toContain(`transition: none`)
      if (tag) target.remove()
    }
  })

  const payload = (step_idx: number, step: number) => ({
    step_idx,
    frame_count: 3,
    frame: expect.objectContaining({ header: expect.objectContaining({ step }) }),
  })

  test(`playback events carry { step_idx, frame_count, frame }`, () => {
    const raf_callbacks: FrameRequestCallback[] = []
    vi.spyOn(globalThis, `requestAnimationFrame`).mockImplementation((callback) =>
      raf_callbacks.push(callback),
    )
    vi.spyOn(performance, `now`).mockReturnValue(0)
    const handlers = Object.fromEntries(
      [`on_play`, `on_pause`, `on_end`, `on_loop`, `on_step_change`].map((name) => [
        name,
        vi.fn<(data: TrajHandlerData) => void>(),
      ]),
    )
    let controller: TrajectoryController | null = null
    mount_trajectory(
      default_props({
        fps: 10,
        show_controls: `never`,
        ...handlers,
        on_controller: (next: TrajectoryController | null) => (controller = next),
      }),
    )
    if (!controller) throw new Error(`controller not registered`)
    const { set_step, play, pause } = controller as TrajectoryController
    set_step(1)
    flushSync()
    // Step events fire at commit time, before the new frame is resolved
    expect(handlers.on_step_change).toHaveBeenLastCalledWith({ step_idx: 1, frame_count: 3 })
    play()
    flushSync()
    expect(handlers.on_play).toHaveBeenCalledExactlyOnceWith(payload(1, 10))
    // One animation frame per 100 ms step at 10 fps: 1 -> 2 -> wrap. A frame runs every
    // callback queued before it (the plot's resize commit too), not those it queues itself.
    const step_frame = (now: number) => {
      for (const callback of raf_callbacks.splice(0)) callback(now)
      flushSync()
    }
    step_frame(100)
    expect(handlers.on_step_change).toHaveBeenLastCalledWith({ step_idx: 2, frame_count: 3 })
    expect(handlers.on_end).not.toHaveBeenCalled()
    step_frame(200)
    expect(handlers.on_end).toHaveBeenCalledExactlyOnceWith(payload(2, 20))
    expect(handlers.on_loop).toHaveBeenCalledExactlyOnceWith({ step_idx: 0, frame_count: 3 })
    pause()
    flushSync()
    expect(handlers.on_pause).toHaveBeenCalledExactlyOnceWith(payload(0, 0))
  })

  test(`fps is normalised to the range grid and reported through on_frame_rate_change`, async () => {
    const on_frame_rate_change = vi.fn<(data: TrajHandlerData) => void>()
    const props = $state(default_props({ fps: 7.26, on_frame_rate_change }))
    mount_trajectory(props)
    expect(props.fps).toBe(7.3)
    expect(on_frame_rate_change).toHaveBeenLastCalledWith(payload(0, 0))
    const calls_after_mount = on_frame_rate_change.mock.calls.length

    props.fps = 999
    await tick()
    expect(props.fps).toBe(300)
    expect(on_frame_rate_change.mock.calls.length).toBeGreaterThan(calls_after_mount)
    props.fps = -4
    await tick()
    expect(props.fps).toBe(0)
    expect(doc_query<HTMLInputElement>(`.fps-section input`).value).toBe(`0`)
    // an fps already on the grid is no change, so mounting with it reports nothing
    const on_grid_change = vi.fn<(data: TrajHandlerData) => void>()
    const on_grid = $state(default_props({ fps: 10, on_frame_rate_change: on_grid_change }))
    await mount_ticked(on_grid)
    expect(on_grid_change).not.toHaveBeenCalled()
  })

  test(`on_fullscreen_change fires with the toggled state`, async () => {
    mock_fullscreen()
    const on_fullscreen_change = vi.fn<(data: TrajHandlerData) => void>()
    const props = $state(default_props({ fullscreen: false, on_fullscreen_change }))
    mount_trajectory(props)
    doc_query<HTMLButtonElement>(`.fullscreen-button`).click()
    await vi.waitFor(() => expect(props.fullscreen).toBe(true))
    expect(on_fullscreen_change).toHaveBeenCalledWith({ ...payload(0, 0), fullscreen: true })
    expect(document.fullscreenElement).toBe(doc_query(`.trajectory`))
    props.show_controls = false
    await tick()
    expect(doc_query<HTMLButtonElement>(`.fullscreen-button`).hidden).toBe(true)
    await document.exitFullscreen()
    await tick()
    expect(props.fullscreen).toBe(false)
    expect(document.querySelector(`.trajectory > .sequence-control-bar`)).toBeNull()
  })

  // The bar's fullscreen and the inspector's site list stand in for the structure's own
  test.each([undefined, `always`, { style: `top: 0`, hidden: [`info-pane`] }] as const)(
    `structure_props.show_controls=%j keeps the structure's fullscreen and site table hidden`,
    async (show_controls) => {
      const structure_props = last_props<StructureProps>(structure_component)
      mount_trajectory(default_props({ structure_props: { show_controls } }))
      await vi.waitFor(() => expect(structure_props().show_controls).toBeDefined())
      const config = normalize_show_controls(structure_props().show_controls)
      const names = [`fullscreen`, `site-table`, `info-pane`, `controls`]
      expect(names.map(config.visible)).toEqual([
        false,
        false,
        typeof show_controls !== `object`,
        true,
      ])
    },
  )

  test.each([`analysis-button`, `view-mode-button`])(
    `Escape closes %s without flashing and leaves parent-owned fullscreen alone`,
    async (button_class) => {
      mock_fullscreen()
      const target = await mount_ticked(default_props())
      // a host app (e.g. a slide deck) owns fullscreen while the viewer is embedded inside it
      await target.requestFullscreen()
      const exit_fullscreen = vi.spyOn(document, `exitFullscreen`)
      const toggle = doc_query<HTMLButtonElement>(`${CONTROLS} .${button_class}`)
      await fire(toggle)
      expect(toggle.getAttribute(`aria-expanded`)).toBe(`true`)

      await fire(doc_query(`.trajectory`), keydown(`Escape`, { isComposing: true }))
      expect(toggle.getAttribute(`aria-expanded`)).toBe(`true`)
      await fire(doc_query(`.trajectory`), keydown(`Escape`))
      expect(exit_fullscreen).not.toHaveBeenCalled()
      expect(document.fullscreenElement).toBe(target)
      expect(toggle.getAttribute(`aria-expanded`)).toBe(`false`)
      expect(toggle.style.boxShadow).toBe(``)
    },
  )
})

describe(`bindings`, () => {
  // oxfmt-ignore
  test.each([[Number.MAX_SAFE_INTEGER, 2], [-5, 0], [1.7, 1]])(
    `clamps an initial current_step_idx of %s to %s and notifies`,
    async (initial, expected) => {
      const on_step_change = vi.fn<(data: TrajHandlerData) => void>()
      const props = $state(default_props({ current_step_idx: initial, on_step_change }))
      mount_trajectory(props)
      expect(props.current_step_idx).toBe(expected)
      expect(on_step_change).toHaveBeenCalledWith(
        expect.objectContaining({ step_idx: expected, frame_count: 3 }),
      )
      // the step input and slider announce the 1-based position; the binding stays 0-based
      const step_input = doc_query<HTMLInputElement>(`.step-input`)
      expect([step_input.value, step_input.min, step_input.max]).toEqual([
        String(expected + 1),
        `1`,
        `3`,
      ])
      expect(doc_query(`.step-slider`).getAttribute(`aria-valuetext`)).toBe(
        `${expected + 1} of 3`,
      )
      set_input(step_input, `1`)
      expect(props.current_step_idx).toBe(0)
      // an out-of-range entry that leaves the index unchanged snaps back on commit
      set_input(step_input, `3`)
      set_input(step_input, `99`)
      step_input.dispatchEvent(new Event(`change`, { bubbles: true }))
      await Promise.resolve()
      expect([props.current_step_idx, step_input.value]).toEqual([2, `3`])
    },
  )

  // `auto` splits by the measured content area (pick_pane_orientation), a fixed layout never
  test.each([
    [`auto`, 1000, 600, `horizontal`],
    [`auto`, 490, 500, `vertical`],
    [`horizontal`, 490, 500, `horizontal`],
    [`vertical`, 1000, 600, `vertical`],
  ] as const)(
    `pane_layout %s at %dx%d splits %s`,
    async (pane_layout, width, height, expected) => {
      mount_trajectory(default_props({ pane_layout }))
      const content = doc_query(`.trajectory > .viewer-row > .content-area`)
      await resize_element(content, width, height)
      trigger_resize_observer(content)
      await tick()
      expect(doc_query(`.trajectory`).classList.contains(expected)).toBe(true)
    },
  )

  test(`a run swap keeps the step index but clamps it to the new run`, async () => {
    const props = $state(default_props({ current_step_idx: 2 }))
    const target = mount_trajectory(props)
    props.trajectory = make_run({ steps: [0, 1], filename: `short.xyz` })
    await tick()
    expect(props.current_step_idx).toBe(1)
    expect(target.querySelector(`.filename`)?.textContent).toContain(`short.xyz`)
    props.trajectory = make_run({ steps: [0, 1, 2, 3, 4], filename: `long.xyz` })
    await tick()
    expect(props.current_step_idx).toBe(1)
    expect(doc_query(`.step-section span`).textContent).toBe(`/ 5`)
  })

  test.each([
    [`succeeds`, undefined, true],
    [`is denied`, new Error(`Write permission denied`), false],
  ])(`filename copy check shows only when the clipboard write %s`, async (_, error, shown) => {
    const write_text = mock_clipboard_write(error)
    const console_error = vi.spyOn(console, `error`).mockImplementation(() => {})
    const target = await mount_ticked(default_props())
    doc_query(`.filename`).click()
    await vi.waitFor(() => expect(write_text).toHaveBeenCalledWith(`movie.extxyz`))
    await tick()
    await tick()
    expect(target.querySelector(`.filename svg`) !== null).toBe(shown)
    expect(console_error).toHaveBeenCalledTimes(shown ? 0 : 1)
  })

  test(`hovered follows pointerenter/pointerleave and wrapper is the viewer element`, async () => {
    const state = { hovered: false, wrapper: undefined as HTMLDivElement | undefined }
    mount_trajectory(bind_props(default_props(), state))
    const wrapper = state.wrapper
    if (!wrapper) throw new Error(`wrapper not bound`)
    expect(wrapper.getAttribute(`role`)).toBe(`application`)
    expect(wrapper.getAttribute(`aria-label`)).toBe(`Trajectory viewer`)
    wrapper.dispatchEvent(new PointerEvent(`pointerenter`))
    await tick()
    expect(state.hovered).toBe(true)
    wrapper.dispatchEvent(new PointerEvent(`pointerleave`))
    await tick()
    expect(state.hovered).toBe(false)
  })

  test.each([`always`, `never`] as const)(
    `the controller navigates with %s controls and clears on unmount`,
    async (show_controls) => {
      const on_step_change = vi.fn<(data: TrajHandlerData) => void>()
      const on_controller = vi.fn<(controller: TrajectoryController | null) => void>()
      const props = $state(
        default_props({ current_step_idx: 0, on_step_change, on_controller, show_controls }),
      )
      const target = mount_trajectory(props)
      expect(on_controller).toHaveBeenCalledOnce()
      const controller = on_controller.mock.calls[0][0]
      expect(controller?.state()).toEqual({ current_step_idx: 0, total_frames: 3 })
      expect(controller?.set_step(2)).toBe(2)
      await tick()
      expect(props.current_step_idx).toBe(2)
      expect(on_step_change).toHaveBeenLastCalledWith({ step_idx: 2, frame_count: 3 })
      expect(target.querySelector<HTMLInputElement>(`.step-input`)?.value).toBe(
        show_controls === `never` ? undefined : `3`,
      )
      expect(controller?.state()).toEqual({ current_step_idx: 2, total_frames: 3 })
      expect(controller?.set_step(99)).toBe(2)
      for (const component of mounted.splice(0)) await unmount(component)
      expect(on_controller).toHaveBeenLastCalledWith(null)
    },
  )
})

// Runs are rune-free, so `run.properties.rows` is invisible to the reactivity graph: panes that
// read the run directly must still follow rows pushed after mount
describe(`panes track progressively loaded property rows`, () => {
  const rows_for = (idxs: number[]) =>
    idxs.map((idx) => ({
      frame_number: idx,
      step: idx * 10,
      properties: { energy: -1 - idx },
    }))

  // oxfmt-ignore
  test.each([
    [`info`, { active_pane: `info` }, /Property Rows\s*(?<count>\d+(?: loaded)?)/,
      [`2 loaded`, `5 loaded`, `5`]],
    [`data inspector`, { data_inspector_open: true }, /Frames \((?<count>\d+)\)/, [`2`, `5`, `5`]],
  ] as const)(
    `%s follows rows pushed and finished after mount`,
    async (_name, pane_props, pattern, expected) => {
      const properties = new TrajectoryProperties(rows_for([0, 1]), false)
      const trajectory = {
        ...make_shared_run([0, 10, 20, 30, 40]),
        frame_count: 5,
        properties,
      }
      const target = await mount_ticked(default_props({ trajectory, ...pane_props }))
      const row_count = () => pattern.exec(target.textContent ?? ``)?.groups?.count
      expect(row_count()).toBe(expected[0])
      properties.push(rows_for([2, 3, 4]))
      flushSync()
      await tick()
      expect(row_count()).toBe(expected[1]) // used to stay at 2 for the life of the run
      // Completion removes the info pane's `loaded` suffix without dropping inspector rows.
      properties.finish()
      flushSync()
      await tick()
      expect(row_count()).toBe(expected[2])
    },
  )
})

describe(`local_order`, () => {
  // 512-atom synthetic slab, crystal below c = 1/2 in frame 1, then receding to c = 0.35
  // (8 frames so the default 25% plateau tail holds 2 samples)
  const SLAB: CoexistenceOptions = { reps: [4, 4, 8], n_frames: 8, relax_frames: 1 }
  const frames = synthetic_coexistence_frames(SLAB)
  test.each([`solid`, `q_bar`] as const)(
    `%s: colors atoms per frame, plots the solid fraction beside T and reports plateaus`,
    async (local_order) => {
      const structure_props = last_props<StructureProps>(structure_component)
      type Axis = { label?: string; range?: [number | null, number | null] }
      const scatter_props = last_props<{ y_axis?: Axis; y2_axis?: Axis }>(scatter_component)
      const props = $state(
        default_props({
          trajectory: trajectory_from_frames(frames),
          local_order,
          active_pane: `controls`,
          visible_properties: [],
        }),
      )
      const target = mount_trajectory(props)
      // the solid-fraction series joins the plot and is revealed beside the temperature
      await vi.waitFor(() =>
        expect(axis_labels(target)).toEqual(
          expect.arrayContaining([`Temperature (K)`, `Solid fraction`]),
        ),
      )
      const group = [...target.querySelectorAll(`label`)].find((label) =>
        label.textContent?.includes(`Color atoms by`),
      )?.parentElement
      const notes = () =>
        [...(group?.querySelectorAll(`small`) ?? [])].map((note) =>
          note.textContent?.replaceAll(/\s+/g, ` `).trim(),
        )
      await vi.waitFor(() =>
        expect(notes()).toEqual(
          expect.arrayContaining([
            expect.stringMatching(
              /^Frame 1: solid fraction 0\.4\d+ · cutoff 3\.\d+ Å · q6 · resolved on frame 1$/,
            ),
            // ± is the block-averaged standard error of the mean, σ the spread of the tail
            expect.stringMatching(/^T plateau: [\d.]+ ± [\d.]+ K \(±SEM; σ [\d.]+ K\)$/),
            expect.stringMatching(
              /^Solid fraction plateau: 0\.3\d* ± [\d.]+ \(±SEM; σ [\d.]+\)$/,
            ),
          ]),
        ),
      )
      const config = structure_props().atom_color_config
      if (config?.mode !== `custom`) throw new Error(`expected local-order coloring`)
      const { sites } = frames[0].structure
      const values = sites.map((site, idx) => config.color_fn(site, idx))
      // labels follow the slab two layers (c = 1/8) away from its interfaces at c = 0 and 1/2
      // in frame 1; atoms next to an interface see mixed neighbors either way
      const below = sites.flatMap((site, idx) =>
        site.abc[2] > 0.12 && site.abc[2] < 0.38 ? [values[idx]] : [],
      )
      const above = sites.flatMap((site, idx) =>
        site.abc[2] > 0.62 && site.abc[2] < 0.88 ? [values[idx]] : [],
      )
      if (local_order === `solid`) {
        expect(new Set(below)).toEqual(new Set([1]))
        expect(new Set(above)).toEqual(new Set([0]))
      } else {
        expect(Math.min(...below.map(Number))).toBeGreaterThan(Math.max(...above.map(Number)))
      }
      // the slab half melted, so no "no crystalline order/froze completely" warning
      expect(group?.querySelector(`[role="alert"]`)).toBeNull()
      // the select names the resolved degree, the solid fraction's axis spans 0-1
      expect(
        [...(group?.querySelectorAll(`select option`) ?? [])].map((opt) => opt.textContent),
      ).toEqual([`element (off)`, `local order (q̄6)`, `solid / liquid`])
      const { y_axis, y2_axis } = scatter_props()
      expect(
        [y_axis, y2_axis].find((axis) => axis?.label === `Solid fraction`)?.range,
      ).toEqual([0, 1])
      expect(
        [y_axis, y2_axis].find((axis) => axis?.label === `Temperature (K)`)?.range,
      ).toBeUndefined()

      // A scheme pick in the color controls restyles the local-order colors and keeps them
      structure_props().atom_color_config = { ...config, color_scale: `interpolatePlasma` }
      await tick()
      const restyled = structure_props().atom_color_config
      expect(restyled?.mode).toBe(`custom`)
      expect(restyled?.color_scale).toMatchObject({ scheme: `interpolatePlasma` })
      // any other pick hands coloring back: the select snaps to off instead of the pick
      // snapping back to local order
      const element_config = {
        mode: `element`,
        color_scale: `interpolateViridis`,
        scale_type: `categorical`,
      } as const
      structure_props().atom_color_config = element_config
      await tick()
      expect(structure_props().atom_color_config).toEqual(element_config)
      expect(group?.querySelector(`select`)?.value).toBe(`off`)
      // and the plot gets back the selection the reveal replaced
      expect(props.visible_properties).toEqual([])
    },
  )

  test(`reports the T plateau only once the property rows finished streaming`, async () => {
    const run = trajectory_from_frames(frames)
    const properties = new TrajectoryProperties(run.properties.rows.slice(0, 4), false)
    const target = mount_trajectory(
      default_props({
        trajectory: { ...run, properties },
        local_order: `solid`,
        active_pane: `controls`,
      }),
    )
    const plateaus = () => target.textContent?.match(/\w+ plateau/g) ?? []
    await vi.waitFor(() => expect(plateaus()).toEqual([`fraction plateau`]))
    // the first half's tail was the transient, not the plateau
    properties.push(run.properties.rows.slice(4))
    properties.finish()
    await vi.waitFor(() => expect(plateaus()).toEqual([`T plateau`, `fraction plateau`]))
  })

  test(`names the unlike-neighbor shell an ionic crystal is classified on`, async () => {
    const rock_salt = make_rock_salt()
    const hot_frames = [1, 2].map((seed) => ({
      step: seed,
      metadata: {},
      structure: with_random_displacements(rock_salt, 0.2, seed),
    }))
    const trajectory = trajectory_from_frames(hot_frames)
    const target = mount_trajectory(
      default_props({ trajectory, local_order: `solid`, active_pane: `controls` }),
    )
    // 3.86 Å = 1.37 d, past the like pairs at √2 d the species-blind g(r) is cut before
    await vi.waitFor(() =>
      expect(target.textContent?.replaceAll(/\s+/g, ` `)).toMatch(
        /Frame 1: solid fraction 1 · cutoff 3\.8\d* Å · q4 · unlike neighbors/,
      ),
    )
  })

  // The melting slab played backwards starts without a shell to resolve (no g(r) peak) and
  // ends half crystal, and its log spells the temperature as LAMMPS does
  test(`a freezing run is classified on its most ordered frame, its T read under an alias`, async () => {
    const freezing = synthetic_coexistence_frames({ ...SLAB, solid_end: 0 })
      .toReversed()
      .map(({ structure, metadata }, step) => ({
        step,
        structure,
        metadata: { Temp: metadata?.temperature },
      }))
    const target = mount_trajectory(
      default_props({
        trajectory: trajectory_from_frames(freezing),
        local_order: `solid`,
        active_pane: `controls`,
      }),
    )
    await vi.waitFor(() => {
      expect(target.textContent?.replaceAll(/\s+/g, ` `)).toMatch(
        /Frame 1: solid fraction 0(?:\.0\d*)? · cutoff 3\.\d+ Å · q6 · resolved on frame 8 .*T plateau: 14\d\d(?:\.\d)? ± /,
      )
      expect(axis_labels(target)).toEqual(
        expect.arrayContaining([`Temperature (K)`, `Solid fraction`]),
      )
    })
  })

  // 0% solid need not mean melted (icosahedral clusters and glasses read 0 too), so the warning
  // says no crystalline order was found instead of claiming the run melted
  test(`warns that a run without crystalline order has no coexistence plateau`, async () => {
    const melting = synthetic_coexistence_frames({ ...SLAB, solid_end: 0 })
    const target = mount_trajectory(
      default_props({
        trajectory: trajectory_from_frames(melting),
        local_order: `solid`,
        active_pane: `controls`,
      }),
    )
    await vi.waitFor(() =>
      expect(
        [...target.querySelectorAll(`[role="alert"]`)].map((alert) =>
          alert.textContent?.replaceAll(/\s+/g, ` `).trim(),
        ),
      ).toContainEqual(
        expect.stringMatching(
          /^No crystalline order detected \(solid fraction 0(?:\.0\d*)?\): local order detects crystal-like environments, not solidity, .* not a crystal-liquid coexistence temperature\.$/,
        ),
      ),
    )
  })
})

describe(`diff_reference`, () => {
  // Two H atoms, the second moving +0.5 Å along x per frame: with the mean (drift) removed
  // each sits half the separation change off, so RMSD = |Δx| / 2
  const moving_run = () =>
    trajectory_from_frames(
      [0, 1, 2].map((frame_idx) => {
        const frame = make_trajectory_frame(frame_idx, 2)
        frame.structure.sites[1].xyz = [1 + 0.5 * frame_idx, 0, 0]
        return frame
      }),
    )
  test(`an invalid adjacent packet is retryable without repeating the full sweep`, async () => {
    const run = moving_run()
    const collect = run.collect_positions
    if (!collect) throw new Error(`Missing in-memory position reader`)
    let attempts = 0
    let sweeps = 0
    const trajectory: TrajectoryRun = {
      ...run,
      collect_positions: async (options) => {
        if (options?.start_frame === undefined) {
          sweeps++
          return collect({ ...options, frame_stride: 2 })
        }
        const pair = await collect(options)
        return ++attempts === 1 ? { ...pair, positions: new Float64Array(0) } : pair
      },
    }
    const target = mount_trajectory(
      default_props({
        trajectory,
        diff_reference: `previous`,
        current_step_idx: 2,
        active_pane: `controls`,
      }),
    )
    await vi.waitFor(() =>
      expect(target.querySelector(`.viewer-notices .error`)?.textContent).toContain(
        `positions has 0`,
      ),
    )
    doc_query<HTMLButtonElement>(`.viewer-notices div > button:not([aria-label])`).click()
    await vi.waitFor(() => expect(shown_text(target)).toContain(`0.25 Å vs frame 2`))
    expect(attempts).toBe(2)
    expect(sweeps).toBe(1)
    expect(target.querySelector(`.viewer-notices .error`)).toBeNull()
  })

  test(`a sampled plot identifies its stride and stale adjacent-frame reads can't replace the current diff`, async () => {
    const run = moving_run()
    const collect = run.collect_positions
    if (!collect) throw new Error(`Missing in-memory position reader`)
    const pending = Promise.withResolvers<undefined>()
    let stale: AbortSignal | undefined
    const trajectory: TrajectoryRun = {
      ...run,
      collect_positions: async (options) => {
        if (options?.start_frame === undefined) return collect({ ...options, frame_stride: 2 })
        if (options.start_frame === 0) {
          stale = options.signal
          await pending.promise
          throw new Error(`stale error`)
        }
        expect([options.start_frame, options.end_frame]).toEqual([1, 3])
        return collect(options)
      },
    }
    const state = $state({ current_step_idx: 1 })
    const props = default_props({
      trajectory,
      diff_reference: `previous`,
      active_pane: `controls`,
      visible_properties: [`rmsd`],
    })
    const target = mount_trajectory(bind_props(props, state))
    await vi.waitFor(() => expect(stale).toBeDefined())
    expect(axis_labels(target)).toContain(`RMSD vs frame 1 · stride 2 (Å)`)
    state.current_step_idx = 2
    await vi.waitFor(() => expect(shown_text(target)).toContain(`0.25 Å vs frame 2`))
    expect(stale?.aborted).toBe(true)
    pending.resolve(undefined)
    await settle()
    expect(target.textContent).not.toContain(`stale error`)
    expect(shown_text(target)).toContain(`0.25 Å vs frame 2`)
  })

  test.each([
    [`first`, 2, `RMSD 0.5 Å vs frame 1 · drift 0.5 Å removed`],
    [`previous`, 2, `RMSD 0.25 Å vs frame 2 · drift 0.25 Å removed`],
    [`previous`, 0, `The first frame has no previous frame`],
  ] as const)(
    `%s, frame index %s: RMSD series on the plot and the frame's diff in the settings`,
    async (mode, current_step_idx, status) => {
      const target = mount_trajectory(
        default_props({
          trajectory: moving_run(),
          diff_reference: mode,
          current_step_idx,
          active_pane: `controls`,
          visible_properties: [`rmsd`],
        }),
      )
      // a lone series shows no legend: its y axis names it
      await vi.waitFor(() => expect(axis_labels(target)).toContain(`RMSD vs frame 1 (Å)`))
      const group = [...target.querySelectorAll(`label`)].find((label) =>
        label.textContent?.includes(`Compare with`),
      )?.parentElement
      await vi.waitFor(() =>
        expect(
          group?.querySelector(`small`)?.textContent?.replaceAll(/\s+/g, ` `).trim(),
        ).toBe(status),
      )
    },
  )
})

// The largest force sits mid-run, so neither the first frame nor the frames seen so far give
// it, and the arrows scale to the site forces themselves, whatever force_max a frame claims.
// While the run's scan is pending, frames scale to themselves and "Scale to" shows disabled.
test.each([
  [`no force_max`, undefined],
  [`too small a force_max`, 0.01],
  [`too large a force_max`, 99],
])(
  `run-wide vector maxima of Structure and worker preparation with %s`,
  async (_label, force_max) => {
    const expected = { force: 0.8 }
    const structure_props = last_props<StructureProps>(structure_component)
    const frames = [0.2, 0.8, 0.05].map((force, idx) => {
      const frame = make_trajectory_frame(idx, 2)
      if (force_max !== undefined) frame.metadata = { force_max }
      frame.structure.sites[0].properties = { force: [force, 0, 0] }
      frame.structure.sites[1].properties = { force: [-force, 0, 0] }
      return frame
    })
    const run = trajectory_from_frames(frames)
    const scanned = run.properties
    const pending = new TrajectoryProperties([...scanned.rows], true, `pending`)
    const preparer = new FramePreparer()
    type Preparation = Parameters<NonNullable<TrajectoryRun[`prepare_frame`]>>[1]
    let last_preparation: Preparation | undefined
    let prepared_idx = -1
    Object.assign(run, {
      properties: pending,
      atom_count: 2000,
      prepare_frame: async (idx: number, preparation: Preparation) => {
        last_preparation = preparation
        prepared_idx = idx
        return preparer.prepare(await run.read_frame(idx), preparation)
      },
    })
    const props = $state(default_props({ trajectory: run, active_pane: `controls` }))
    const target = await mount_ticked(props)
    await vi.waitFor(() => expect(last_preparation?.vector_geometry).toBeDefined())
    expect(last_preparation?.vector_geometry?.vector_max_magnitudes).toBeUndefined()
    expect(structure_props().vector_maxima_pending).toBe(true)
    const mode_row = () => target.querySelector<HTMLElement>(`[data-key="vector_scale_mode"]`)
    expect(mode_row()?.querySelector(`select`)?.disabled).toBe(true)
    pending.settle_vector_maxima(scanned.vector_max_magnitudes)
    await vi.waitFor(() =>
      expect(last_preparation?.vector_geometry?.vector_max_magnitudes).toEqual(expected),
    )
    expect(structure_props().vector_maxima_pending).toBe(false)
    // one scale across frames: the last frame (force 0.05) still gets the run max
    props.current_step_idx = 2
    await vi.waitFor(() => expect(prepared_idx).toBe(2))
    expect(structure_props().vector_max_magnitudes).toEqual(expected)
    expect(last_preparation?.vector_geometry?.vector_max_magnitudes).toEqual(expected)
    const mode_select = mode_row()?.querySelector(`select`)
    assert(mode_select && !mode_select.disabled, `the scale mode row is usable once scanned`)
    set_select(mode_select, `frame`)
    await vi.waitFor(() =>
      expect(last_preparation?.vector_geometry?.vector_scale_mode).toBe(`frame`),
    )
    // still offered, so the user can switch back
    expect(target.querySelector(`[data-key="vector_scale_mode"]`)).not.toBeNull()
  },
)
