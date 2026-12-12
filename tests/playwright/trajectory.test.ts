import { type Locator, expect, test } from '@playwright/test'
import type * as ElementModule from '#lib/element/types.ts'
import type * as H5UtilsModule from '#lib/trajectory/parse/h5-utils.ts'
import type * as OpenTrajectoryModule from '#lib/trajectory/open.ts'
import type * as FrameModule from '#lib/trajectory/frame.ts'
import type { TrajectoryFrame } from '#lib/trajectory/index.ts'
import type * as ParseWorkerModule from '#lib/file-viewer/parse-in-worker.ts'
import { readFile } from 'node:fs/promises'
import {
  collect_console_errors,
  load_all_demos,
  drag_canvas,
  drop_file,
  require_bbox,
  expect_centered,
  expect_inline_spinner,
  scroll_until_visible,
} from './helpers.ts'

// Extended timeout for elements that load after trajectory data (plots, controls)
const LOAD_TIMEOUT = 15_000
const HYDRATION_TIMEOUT = 30_000
// SequenceControls' 1-based frame number input, by role rather than its private class
const step_input_of = (viewer: Locator) =>
  viewer.getByRole(`spinbutton`, { name: `step input`, exact: true })

test(`homepage keeps the compressed trajectory source URL after loading`, async ({ page }) => {
  const compressed_path = `/trajectories/Cr0.25Fe0.25Co0.25Ni0.25-mace-omat-qha.xyz.gz`
  const compressed_data = await readFile(`src/site${compressed_path}`)
  const trajectory_requests: string[] = []
  await page.route(`**${compressed_path}`, (route) =>
    route.fulfill({ body: compressed_data, contentType: `application/gzip` }),
  )
  page.on(`request`, (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith(compressed_path.replace(/\.gz$/, ``))) trajectory_requests.push(path)
  })

  await page.goto(`/`, { waitUntil: `domcontentloaded` })
  await scroll_until_visible(
    page.getByRole(`region`, { name: `Trajectory viewer`, exact: true }),
    page.locator(`.trajectory button.filename`),
    LOAD_TIMEOUT,
  )

  expect(trajectory_requests).toEqual([compressed_path])
})

// A tall inspector table grew the row past the viewer's clipped bottom (Ag run: +149px); the
// sticky column showed the page's background instead of the sidebar's; the undragged inspector
// is capped at a quarter of the row
// the error card takes the content row below the controls, not an auto-height row of its own
test(`a load error fills the viewer below its controls`, async ({ page }) => {
  await page.goto(`/test/trajectory`, { waitUntil: `domcontentloaded` })
  await expect(page.locator(`h1`)).toHaveAttribute(`data-hydrated`, `true`, {
    timeout: HYDRATION_TIMEOUT,
  })
  const viewer = page.locator(`.trajectory`).first()
  await drop_file(page, viewer, `not a trajectory`, `broken.xyz`)
  const error = viewer.locator(`.trajectory-error`)
  await expect(error).toContainText(`Failed to parse trajectory`)
  await error.evaluate((el) => {
    el.style.cssText += `; --error-btn-bg: initial; color-scheme: light`
  })
  await expect(error.getByRole(`button`, { name: `Dismiss` })).toHaveCSS(
    `background-color`,
    `rgb(220, 38, 38)`,
  )
  const [viewer_box, error_box] = await Promise.all([
    viewer.boundingBox(),
    error.boundingBox(),
  ])
  if (!viewer_box || !error_box) throw new Error(`Missing viewer or error card geometry`)
  expect(error_box.y + error_box.height).toBeCloseTo(viewer_box.y + viewer_box.height, 0)
  expect(error_box.height).toBeGreaterThan(viewer_box.height * 0.8)
})

test(`demo viewers keep a data inspector within its box, a quarter wide (260px at least), evenly shaded`, async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 1200 })
  await page.goto(`/trajectory`, { waitUntil: `domcontentloaded` })
  const viewers = page.locator(`.trajectory:has(.trajectory-data-inspector-sidebar)`)
  await load_all_demos(page)
  // closed by default: open each demo's inspector from its analysis menu
  const analysis_buttons = page.locator(`.trajectory-controls button[aria-label="Analysis"]`)
  await expect(analysis_buttons).toHaveCount(6, { timeout: HYDRATION_TIMEOUT })
  for (const button of await analysis_buttons.all()) {
    await button.click()
    await page.locator(`.analysis-dropdown button`, { hasText: `Data inspector` }).click()
  }
  await expect(viewers).toHaveCount(6)
  for (const viewer of await viewers.all()) {
    await viewer.scrollIntoViewIfNeeded()
    const { overflow, sidebar_width, row_width, sidebar_bg, sticky_bgs } =
      await viewer.evaluate((element) => {
        const row = element.querySelector(`:scope > .viewer-row`)
        const sidebar = element.querySelector(`.trajectory-data-inspector-sidebar`)
        const sticky_cells = sidebar?.querySelectorAll(
          `tbody tr:nth-child(-n + 2) td:first-child`,
        )
        if (!row || !sidebar || sticky_cells?.length !== 2)
          throw new Error(`no viewer row or inspector cells`)
        return {
          overflow:
            row.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom,
          sidebar_width: sidebar.getBoundingClientRect().width,
          row_width: row.getBoundingClientRect().width,
          sidebar_bg: getComputedStyle(sidebar).backgroundColor,
          // [color, image] of the sticky cells in an odd (striped) and an even row
          sticky_bgs: [...sticky_cells].map((cell) => {
            const { backgroundColor, backgroundImage } = getComputedStyle(cell)
            return [backgroundColor, backgroundImage.split(`(`)[0]]
          }),
        }
      })
    expect(overflow).toBeLessThanOrEqual(1)
    // wider, it squashes the structure and plot panes in a 1000px window; floored at the
    // sidebar's 260px drag minimum, which narrow viewers' quarter falls below
    expect(sidebar_width).toBeLessThanOrEqual(Math.max(0.25 * row_width, 260) + 1)
    // the sidebar is see-through (the viewer's well continues under it); its sticky cells
    // paint the opaque color that well shows, the same in striped and plain rows
    expect(sidebar_bg).toBe(`rgba(0, 0, 0, 0)`)
    const [[striped_bg], [plain_bg]] = sticky_bgs
    expect(striped_bg).toMatch(/^rgb\(/)
    expect(sticky_bgs).toEqual([
      [striped_bg, `linear-gradient`],
      [striped_bg, `none`],
    ])
    expect(plain_bg).toBe(striped_bg)
  }
  const viewer = viewers.first()
  const inspector = viewer.getByRole(`complementary`, { name: `data inspector` })
  await inspector.getByRole(`tab`, { name: /Frames/ }).click()
  await inspector.getByRole(`button`, { name: `Export`, exact: true }).click()
  const [download] = await Promise.all([
    page.waitForEvent(`download`),
    inspector.getByRole(`button`, { name: `Download JSON` }).click(),
  ])
  expect(download.suggestedFilename()).toBe(`trajectory-frames.json`)
  // narrow, the inspector stacks under the viewer, ruled off in place of the hidden divider
  await page.setViewportSize({ width: 560, height: 1200 })
  await viewer.scrollIntoViewIfNeeded()
  await expect(viewer.locator(`:scope > .viewer-row`)).toHaveClass(/docked-sidebar-stacked/)
  await expect(viewer.locator(`.trajectory-data-inspector-sidebar`)).toHaveCSS(
    `border-top-width`,
    `1px`,
  )
})

async function select_display_mode(trajectory: Locator, mode_name: string) {
  await trajectory.locator(`.view-mode-dropdown-wrapper .view-mode-button`).click()
  const dropdown = trajectory.locator(`.view-mode-dropdown`)
  await dropdown.locator(`.view-mode-option`).filter({ hasText: mode_name }).click()
  await expect(dropdown).toBeHidden()
  return trajectory.locator(`.content-area`)
}

test.describe(`Trajectory Component`, () => {
  let trajectory_viewer: Locator
  let controls: Locator
  let step_input: Locator
  const open_analysis = async (label: string): Promise<void> => {
    await controls.locator(`.analysis-button`).click()
    await trajectory_viewer.getByRole(`button`, { name: label, exact: true }).click()
  }

  test.beforeEach(async ({ page }, test_info) => {
    test_info.setTimeout(test_info.timeout + HYDRATION_TIMEOUT)
    trajectory_viewer = page.locator(`#loaded-trajectory`)
    controls = trajectory_viewer.locator(`.trajectory-controls`)
    step_input = step_input_of(controls)
    const query = test_info.tags.includes(`@single-viewer`) ? `?single-viewer` : ``
    if (test_info.tags.includes(`@file-destination`)) {
      await page.addInitScript(() => {
        // Keep the native writable handle and stream; replace only the OS picker in automation.
        Object.defineProperty(window, `showDirectoryPicker`, {
          value: async () =>
            (await navigator.storage.getDirectory()).getDirectoryHandle(`chosen-exports`, {
              create: true,
            }),
        })
      })
    }
    if (query) await page.setViewportSize({ width: 1500, height: 1400 })
    await page.goto(`/test/trajectory${query}`, { waitUntil: `domcontentloaded` })
    await expect(trajectory_viewer).toBeVisible({ timeout: 30_000 })
    await expect(page.locator(`h1`)).toHaveAttribute(`data-hydrated`, `true`, {
      timeout: HYDRATION_TIMEOUT,
    })
    if (query) await expect(page.locator(`.trajectory`)).toHaveCount(1)
  })

  test(
    `toolbar icons stay consistent and analysis anchors stay hidden`,
    { tag: `@single-viewer` },
    async ({ page }) => {
      // The MSD/VACF/RDF/hotspots/structure-id panes keep their ViewerPane toggles inside
      // the Analysis ToolbarMenu only as layout anchors; #439 moved the wrapper into a child
      // component and a scoped selector stopped hiding them (stray toolbar icons)
      const anchors = controls.locator(`.analysis-dropdown-wrapper .analysis-toggle-anchor`)
      await expect(anchors).toHaveCount(5)
      for (const anchor of await anchors.all()) {
        await expect(anchor).toHaveCSS(`opacity`, `0`)
        await expect(anchor).toHaveCSS(`pointer-events`, `none`)
      }
      await expect(controls.locator(`.analysis-button`)).toBeVisible()
      await expect(controls.locator(`.analysis-button > svg`)).toHaveCount(1)
      await expect(controls.locator(`.view-mode-button > svg`)).toHaveCount(1)
      const check_icon_sizes = async () => {
        // the invisible analysis anchors (checked above) stretch over the Analysis button and
        // squeeze their icons, so only visible toggles count; the data inspector's table
        // toolbar and embedded plots' header controls are deliberately compact, so only the
        // viewer's own toolbars count
        const icons = trajectory_viewer.locator(
          `button:is(.fullscreen-btn, .viewer-pane-toggle, .analysis-button, .view-mode-button):not(.analysis-toggle-anchor, .docked-sidebar button, .header-controls button) > svg`,
        )
        // Resizing can unmount panes: read the current icons and sizes in one DOM snapshot.
        await expect(async () => {
          const sizes = await icons.evaluateAll((elements) => {
            const size = getComputedStyle(document.documentElement).fontSize
            return elements.map((icon) => {
              const { width, height } = getComputedStyle(icon)
              return { width, height, size }
            })
          })
          expect(sizes.length).toBeGreaterThan(8)
          for (const { width, height, size } of sizes)
            expect([width, height]).toEqual([size, size])
        }).toPass()
      }
      await check_icon_sizes()
      const fullscreen = controls.locator(`.fullscreen-button`)
      await fullscreen.click()
      await expect(fullscreen).toHaveAttribute(`aria-pressed`, `true`)
      await check_icon_sizes()
      await fullscreen.click()
      await expect(fullscreen).toHaveAttribute(`aria-pressed`, `false`)
      await page.setViewportSize({ width: 390, height: 844 })
      await check_icon_sizes()
    },
  )

  test(`empty state loads and scrubs a local HDF5 File through the lazy worker loader`, async ({
    page,
  }) => {
    const empty_trajectory = page.locator(`#empty-state`)
    await expect(empty_trajectory.locator(`.empty-state h3`)).toHaveText(
      `Drop a trajectory file`,
    )
    await expect(empty_trajectory.locator(`.empty-state > p`)).toContainText(
      `multi-frame (ext)XYZ`,
    )
    await expect(empty_trajectory).toHaveAttribute(
      `aria-label`,
      `Drop trajectory file here to load`,
    )

    await empty_trajectory.evaluate(async (target) => {
      const response = await fetch(`/trajectories/flame-gold-cluster-55-atoms.h5`)
      const source = await response.blob()
      const transfer = new DataTransfer()
      transfer.items.add(new File([source], `gold.h5`))
      target.dispatchEvent(new DragEvent(`drop`, { bubbles: true, dataTransfer: transfer }))
    })

    await expect(empty_trajectory.locator(`button.filename`)).toContainText(`gold.h5`, {
      timeout: LOAD_TIMEOUT,
    })
    // the step input numbers frames 1..N
    const empty_step_input = step_input_of(empty_trajectory)
    await expect(empty_step_input).toHaveValue(`1`)
    await empty_step_input.fill(`20`)
    await empty_step_input.press(`Enter`)
    await expect(empty_step_input).toHaveValue(`20`)
  })

  test(`loads a remote HDF5 Blob once through the lazy worker loader`, async ({ page }) => {
    const empty_trajectory = page.locator(`#empty-state`)
    const source_url = `/trajectories/flame-gold-cluster-55-atoms.h5`
    const load_gate = Promise.withResolvers<undefined>()
    await page.route(`**${source_url}`, async (route) => {
      await load_gate.promise
      await route.continue()
    })
    let source_requests = 0
    page.on(`request`, (request) => {
      if (new URL(request.url()).pathname === source_url) source_requests++
    })
    await empty_trajectory.evaluate((target, url) => {
      const transfer = new DataTransfer()
      transfer.setData(`text/uri-list`, url)
      target.dispatchEvent(new DragEvent(`drop`, { bubbles: true, dataTransfer: transfer }))
    }, source_url)

    const loading = empty_trajectory.locator(`.trajectory-loading`)
    await expect(loading.getByRole(`status`)).toHaveText(`Loading trajectory...`)
    try {
      for (const width of [1200, 420]) {
        await page.setViewportSize({ width, height: 900 })
        const [viewer, panel, cancel] = await Promise.all(
          [empty_trajectory, loading, loading.getByRole(`button`, { name: `Cancel` })].map(
            (locator) => require_bbox(locator),
          ),
        )
        // no progress reported yet: the spinner stands in for the bar
        await expect(loading.getByRole(`progressbar`)).toHaveCount(0)
        const { label } = await expect_inline_spinner(loading)
        for (const box of [panel, cancel]) expect_centered(box, viewer, `x`)
        expect_centered(panel, viewer, `y`)
        expect(cancel.y).toBeGreaterThan(label.y + label.height)
        expect(panel.width).toBeLessThan(viewer.width - 24)
        const font_size = await loading.evaluate((element) =>
          Number(getComputedStyle(element).fontSize.replace(`px`, ``)),
        )
        expect(panel.width).toBeLessThanOrEqual(24 * font_size)
      }
    } finally {
      load_gate.resolve(undefined)
    }

    await expect(empty_trajectory.locator(`button.filename`)).toContainText(
      `flame-gold-cluster-55-atoms.h5`,
      { timeout: LOAD_TIMEOUT },
    )
    expect(source_requests).toBe(1)
    await expect(step_input_of(empty_trajectory)).toHaveAttribute(`max`, `20`)
  })

  test(`HDF5 worker and main-thread data match exactly @source`, async ({ page }) => {
    const source_url = `/trajectories/gold-nanoparticle-md.h5`
    const comparison = await page.evaluate(async (url) => {
      const worker_module_path = `/src/lib/file-viewer/parse-in-worker.ts`
      const open_module_path = `/src/lib/trajectory/open.ts`
      const h5_utils_module_path = `/src/lib/trajectory/parse/h5-utils.ts`
      const element_module_path = `/src/lib/element/types.ts`
      const frame_module_path = `/src/lib/trajectory/frame.ts`
      const { materialize_frame_result } = (await import(
        frame_module_path
      )) as typeof FrameModule
      const [{ parse_in_worker }, { open_trajectory }, { with_h5_file }, { ELEM_SYMBOLS }] =
        await Promise.all([
          import(worker_module_path) as Promise<typeof ParseWorkerModule>,
          import(open_module_path) as Promise<typeof OpenTrajectoryModule>,
          import(h5_utils_module_path) as Promise<typeof H5UtilsModule>,
          import(element_module_path) as Promise<typeof ElementModule>,
        ])
      const source = await (await fetch(url)).blob()
      const source_buffer = await source.arrayBuffer()
      const raw = await with_h5_file(source_buffer, `oracle.h5`, (h5_file) => {
        const numeric = (path: string): number[] => {
          const dataset = h5_file.get(path)
          if (!dataset || !(`to_array` in dataset)) {
            throw new Error(`missing oracle dataset ${path}`)
          }
          const values = dataset.to_array()
          if (!Array.isArray(values) && !ArrayBuffer.isView(values)) {
            throw new TypeError(`oracle dataset ${path} is not numeric`)
          }
          return Array.from(values as ArrayLike<number | bigint>)
            .flat(Infinity)
            .map(Number)
        }
        return {
          positions: numeric(`/data/positions`),
          atomic_numbers: numeric(`/data/atomic_numbers`),
          cell: numeric(`/data/cell`),
          pbc: numeric(`/data/pbc`),
          velocity: numeric(`/data/velocities`),
          velocity_steps: numeric(`/steps/velocities`),
          forces: numeric(`/data/forces`),
          force_steps: numeric(`/steps/forces`),
          position_steps: numeric(`/steps/positions`),
        }
      })
      const memfs = await open_trajectory(source_buffer, { filename: `gold.h5` })
      const result = await parse_in_worker(source, `gold.h5`)
      if (result.type !== `trajectory`) throw new Error(`Expected HDF5 trajectory`)
      const workerfs = result.data
      // TorchSim's /data/forces dataset is exposed as the `force` signal, like every other reader
      const request = { signal_keys: [`velocity`, `force`] }
      const memfs_stream = await memfs.collect_positions?.(request)
      const workerfs_stream = await workerfs.collect_positions?.(request)
      if (!memfs_stream || !workerfs_stream) throw new Error(`missing HDF5 position stream`)
      const serialize_frame = (frame: TrajectoryFrame | null | undefined) =>
        frame
          ? {
              step: frame.step,
              sites: frame.structure.sites.map(({ xyz, species }) => ({
                xyz,
                elements: species.map(({ element }) => element),
              })),
              lattice:
                `lattice` in frame.structure
                  ? {
                      matrix: frame.structure.lattice.matrix,
                      pbc: frame.structure.lattice.pbc,
                    }
                  : null,
            }
          : null
      const frame_indices = [0, Math.floor(memfs.frame_count / 2), memfs.frame_count - 1]
      const [memfs_frames, workerfs_frames] = await Promise.all(
        [memfs, workerfs].map((run) =>
          Promise.all(
            frame_indices.map(async (frame_idx) =>
              serialize_frame(await materialize_frame_result(run.read_frame(frame_idx))),
            ),
          ),
        ),
      )
      const stream_values = (stream: typeof memfs_stream) => [
        ...stream.positions,
        ...[`velocity`, `force`].flatMap((key) => [...(stream.signals?.[key]?.values ?? [])]),
      ]
      const expected = [...raw.positions, ...raw.velocity, ...raw.forces]
      const streams = [memfs_stream, workerfs_stream]
      const stream_value_counts = streams.map((stream) => stream_values(stream).length)
      const errors = streams.flatMap((stream) =>
        stream_values(stream).map((value, value_idx) => Math.abs(value - expected[value_idx])),
      )
      const relative_errors = errors.map((error, value_idx) => {
        const expected_value = expected[value_idx % expected.length]
        return expected_value === 0 ? error : error / Math.abs(expected_value)
      })
      const stream_metadata = (stream: typeof memfs_stream) => ({
        n_frames: stream.n_frames,
        n_atoms: stream.n_atoms,
        elements: stream.elements,
        steps: stream.steps,
        pbc: stream.pbc,
        lattice_matrices: stream.lattice_matrices,
        signals: Object.fromEntries(
          Object.entries(stream.signals ?? {}).map(([key, signal]) => [
            key,
            {
              sample_shape: signal.sample_shape,
              steps: signal.steps,
              unit: signal.unit,
            },
          ]),
        ),
      })
      const exact = (left: unknown, right: unknown) =>
        JSON.stringify(left) === JSON.stringify(right)
      const n_atoms = raw.atomic_numbers.length
      const elements = raw.atomic_numbers.map(
        (atomic_number) => ELEM_SYMBOLS[atomic_number - 1],
      )
      if (elements.some((element) => !element)) {
        throw new Error(`oracle fixture contains invalid atomic numbers`)
      }
      const pbc = Array.from({ length: 3 }, () => Boolean(raw.pbc[0]))
      const lattice = Array.from({ length: 3 }, (_unused, row_idx) =>
        Array.from(
          { length: 3 },
          (_unused_2, column_idx) => raw.cell[column_idx * 3 + row_idx],
        ),
      )
      const volume = Math.abs(
        lattice[0][0] * (lattice[1][1] * lattice[2][2] - lattice[1][2] * lattice[2][1]) -
          lattice[0][1] * (lattice[1][0] * lattice[2][2] - lattice[1][2] * lattice[2][0]) +
          lattice[0][2] * (lattice[1][0] * lattice[2][1] - lattice[1][1] * lattice[2][0]),
      )
      const oracle_frame = (frame_idx: number) => ({
        step: raw.position_steps[frame_idx],
        sites: Array.from({ length: n_atoms }, (_unused, atom_idx) => ({
          xyz: raw.positions.slice(
            (frame_idx * n_atoms + atom_idx) * 3,
            (frame_idx * n_atoms + atom_idx + 1) * 3,
          ),
          elements: [elements[atom_idx]],
        })),
        lattice: {
          matrix: lattice,
          pbc,
        },
      })
      const oracle_frames = frame_indices.map(oracle_frame)
      const oracle_metadata = {
        n_frames: raw.position_steps.length,
        n_atoms,
        elements,
        steps: raw.position_steps,
        pbc,
        lattice_matrices: raw.position_steps.map(() => lattice),
        signals: {
          velocity: {
            sample_shape: [n_atoms, 3],
            steps: raw.velocity_steps,
          },
          force: {
            sample_shape: [n_atoms, 3],
            steps: raw.force_steps,
          },
        },
      }
      const oracle_plot_metadata = raw.position_steps.map((step, frame_number) => ({
        frame_number,
        step,
        properties: { volume },
      }))
      const preview_equal = exact(
        serialize_frame(memfs.preview),
        serialize_frame(workerfs.preview),
      )
      const plot_metadata_equal = exact(memfs.properties.rows, workerfs.properties.rows)
      const stream_metadata_equal = exact(
        stream_metadata(memfs_stream),
        stream_metadata(workerfs_stream),
      )
      const random_frames_equal = exact(memfs_frames, workerfs_frames)
      const descriptors_equal = exact(memfs.signals, workerfs.signals)
      const oracle_frames_equal = exact(memfs_frames, oracle_frames)
      const oracle_metadata_equal = exact(stream_metadata(memfs_stream), oracle_metadata)
      const oracle_plot_metadata_equal = exact(memfs.properties.rows, oracle_plot_metadata)
      workerfs.dispose()
      memfs.dispose()
      // All reads reject after disposal; the stored preview remains available directly.
      const disposed_error = await Promise.resolve(
        materialize_frame_result(workerfs.read_frame(1)),
      ).then(() => `missing error`, String)
      return {
        max_absolute_error: errors.reduce((maximum, error) => Math.max(maximum, error), 0),
        max_relative_error: relative_errors.reduce(
          (maximum, error) => Math.max(maximum, error),
          0,
        ),
        stream_value_counts_equal: stream_value_counts.every(
          (value_count) => value_count === expected.length,
        ),
        // lazy HDF5 signals cross the worker boundary as descriptors, never with `values`
        loaded_signals: Object.values({ ...memfs.signals, ...workerfs.signals }).some(
          (signal) => `values` in signal,
        ),
        descriptors: Object.keys(workerfs.signals ?? {}).toSorted(),
        descriptors_equal,
        oracle_frames_equal,
        oracle_metadata_equal,
        oracle_plot_metadata_equal,
        disposed: disposed_error.includes(`disposed`),
        plot_metadata_equal,
        preview_equal,
        random_frames_equal,
        stream_metadata_equal,
      }
    }, source_url)

    expect(comparison).toEqual({
      max_absolute_error: 0,
      max_relative_error: 0,
      stream_value_counts_equal: true,
      loaded_signals: false,
      descriptors: [`force`, `velocity`],
      descriptors_equal: true,
      oracle_frames_equal: true,
      oracle_metadata_equal: true,
      oracle_plot_metadata_equal: true,
      disposed: true,
      plot_metadata_equal: true,
      preview_equal: true,
      random_frames_equal: true,
      stream_metadata_equal: true,
    })
  })

  test(`step navigation, play/pause and FPS input controls work`, async () => {
    await expect(step_input).toHaveValue(`1`)
    await expect(controls.getByLabel(`3 total steps`)).toHaveText(`/ 3`)

    await controls.getByRole(`button`, { name: `Next step`, exact: true }).click()
    await expect(step_input).toHaveValue(`2`)
    await controls.getByRole(`button`, { name: `Previous step`, exact: true }).click()
    await expect(step_input).toHaveValue(`1`)
    await step_input.fill(`3`)
    await step_input.press(`Enter`)
    await expect(step_input).toHaveValue(`3`)

    const play_button = controls.locator(`.play-button`)
    await expect(play_button).toHaveAccessibleName(`Play`)
    await play_button.click()
    await expect(play_button).toHaveAccessibleName(`Pause`)
    await play_button.click()
    await expect(play_button).toHaveAccessibleName(`Play`)

    // FPS input uses 0.1 increments and shared bounds
    await play_button.click() // Start playing to show FPS controls
    const fps_section = trajectory_viewer.locator(`.fps-section`)
    await expect(fps_section).toBeVisible()
    const fps_input = fps_section.locator(`input[type="number"]`)
    for (const [input, expected] of [
      [`12.34`, `12.3`],
      [`300`, `300`],
      [`0`, `0`],
    ]) {
      await fps_input.fill(input)
      await fps_input.press(`Enter`)
      await expect(fps_input, `FPS input ${input}`).toHaveValue(expected)
    }
    await expect(fps_input).toHaveAttribute(`min`, `0`)
    await expect(fps_input).toHaveAttribute(`max`, `300`)
    await expect(fps_input).toHaveAttribute(`step`, `0.1`)
    await expect(fps_section.locator(`input[type="range"]`)).toHaveCount(0)
    await expect(play_button, `0 FPS pauses playback`).toHaveAccessibleName(`Play`)
  })

  test(
    `hotspot settings fit the pane and explain missing units`,
    { tag: `@single-viewer` },
    async ({ page }) => {
      // Reserve scrollbar space on macOS too, matching Linux's narrower pane content.
      await page.addStyleTag({
        content: `.pane-content { scrollbar-gutter: stable; } ::-webkit-scrollbar { width: 15px; }`,
      })
      const trajectory_xyz = [0, 1]
        .map(
          (step) =>
            `2\nProperties=species:S:1:pos:R:3:mass:R:1:velocity:R:3 step=${step}\nSi 0 0 0 28 1 0 0\nSi 1 0 0 28 0 1 0\n`,
        )
        .join(``)
      await drop_file(page, trajectory_viewer, trajectory_xyz, `hotspot-settings.xyz`)
      await expect(step_input).toHaveAttribute(`max`, `2`)
      await open_analysis(`Thermal hotspots`)
      const pane = trajectory_viewer.locator(`.hotspots-pane`)
      const calculate = pane.getByRole(`button`, { name: `Calculate hotspots`, exact: true })
      await expect(pane.getByText(`Inferred from recorded masses`)).toBeVisible()
      await expect(calculate).toBeDisabled()
      await expect(calculate).toHaveAccessibleDescription(/Select velocity units/)
      await expect(pane.getByRole(`heading`, { name: `Thermal hotspots` })).toHaveCSS(
        `margin-top`,
        `0px`,
      )
      const advanced = pane.locator(`.advanced-settings`)
      await expect(advanced).not.toHaveAttribute(`open`)
      await expect(pane.getByLabel(/^Velocity units/)).toBeVisible()
      await expect(pane.getByLabel(/^Motion/)).not.toBeVisible()
      await advanced.locator(`summary`).first().click()
      for (const width of [1200, 390]) {
        await page.setViewportSize({ width, height: 844 })
        await expect(async () => {
          const overflow = await pane.locator(`.pane-content`).evaluate((content) => {
            const bounds = content.getBoundingClientRect()
            const style = getComputedStyle(content)
            const left = bounds.left + Number(style.paddingLeft.slice(0, -2))
            const right = bounds.right - Number(style.paddingRight.slice(0, -2))
            return [...content.querySelectorAll(`input, select, .hotspot-controls label`)]
              .filter((element) => {
                const rect = element.getBoundingClientRect()
                if (!rect.width || !rect.height) return false
                const label = element.closest(`label`)?.getBoundingClientRect()
                return (
                  rect.left < left - 1 ||
                  rect.right > right + 1 ||
                  (label && (rect.left < label.left - 1 || rect.right > label.right + 1))
                )
              })
              .map((element) => element.outerHTML)
          })
          expect(overflow).toEqual([])
        }).toPass()
        if (width === 1200) {
          for (const [left, right] of [
            [`Source`, `Velocity units`],
            [`Masses`, `Mass units`],
            [`Frame stride`, `Grid resolution`],
            [`Velocity property`, `Motion`],
            [`Grid frame`, `Mobile-atom selection property`],
            [`Dimensions`, `Degrees of freedom per atom`],
          ]) {
            const left_bounds = await require_bbox(pane.getByLabel(new RegExp(`^${left}`)))
            const right_bounds = await require_bbox(pane.getByLabel(new RegExp(`^${right}`)))
            expect(Math.abs(left_bounds.y - right_bounds.y)).toBeLessThan(1)
            expect(right_bounds.x).toBeGreaterThan(left_bounds.x)
          }
        }
        await calculate.scrollIntoViewIfNeeded()
        await expect(calculate).toBeInViewport()
        await expect(pane.getByRole(`status`)).toBeInViewport()
        const button_bounds = await require_bbox(calculate)
        const pane_bounds = await require_bbox(pane)
        expect(button_bounds.width).toBeLessThan(pane_bounds.width * 0.75)
      }
      await advanced.locator(`summary`).first().click()
      await pane.getByLabel(/^Velocity units/).selectOption(`A/fs`)
      await expect(calculate).toBeEnabled()
      await expect(calculate).not.toHaveAttribute(`aria-describedby`)
    },
  )

  test(
    `floating panes cover embedded controls in Structure-only and fullscreen Structure + Plot`,
    { tag: `@single-viewer` },
    async ({ page }, test_info) => {
      test_info.setTimeout(test_info.timeout + 30_000) // two display modes, four panes
      await page.setViewportSize({ width: 1000, height: 900 })
      const structure = trajectory_viewer.locator(`.structure`)
      const toolbar = structure.locator(`.control-buttons`)
      const pane = controls.locator(`.viewer-pane-open`)
      for (const [mode, fullscreen] of [
        [`Structure-only`, false],
        [`Structure + Plot`, true],
      ] as const) {
        await select_display_mode(trajectory_viewer, mode)
        if (fullscreen) {
          await controls.locator(`.fullscreen-button`).click()
          await expect(controls.locator(`.fullscreen-button`)).toHaveAttribute(
            `aria-pressed`,
            `true`,
          )
        }
        // the data inspector is a sidebar, not a floating pane
        // hotspots opens pinned, so it goes last: opening it closes the unpinned MSD pane
        for (const label of [`Mean squared displacement`, `Thermal hotspots`]) {
          await open_analysis(label)
          await expect(pane, `${mode}: ${label}`).toBeVisible()
          // Focus keeps the underlying hover toolbar visible even though the pane covers it.
          await structure.focus()
          await expect(toolbar, `${mode}: ${label}`).toHaveCSS(`opacity`, `1`)
          await expect(async () => {
            const covered = await pane.evaluate((element) => {
              const rect = element.getBoundingClientRect()
              const viewer = element.closest(`.trajectory`)
              if (!viewer) throw new Error(`Missing trajectory viewer`)
              return [
                ...viewer.querySelectorAll(`.structure .control-buttons button`),
              ].flatMap((button) => {
                const button_bounds = button.getBoundingClientRect()
                const coord_x = button_bounds.x + button_bounds.width / 2
                const coord_y = button_bounds.y + button_bounds.height / 2
                if (
                  !button_bounds.width ||
                  !button_bounds.height ||
                  coord_x <= rect.left ||
                  coord_x >= rect.right ||
                  coord_y <= rect.top ||
                  coord_y >= rect.bottom
                )
                  return []
                return [element.contains(document.elementFromPoint(coord_x, coord_y))]
              })
            })
            expect(covered.length).toBeGreaterThan(0)
            expect(covered.every(Boolean)).toBe(true)
          }, `${mode}: ${label} covers the structure toolbar`).toPass({ timeout: 5000 })
        }
        // Close the pane so the next mode starts with only the analysis menu, as on a fresh load
        await page.keyboard.press(`Escape`)
        await expect(pane).toBeHidden()
      }
    },
  )

  test(
    `hotspot coverage preserves sampled gaps and leaves the slider usable`,
    { tag: `@single-viewer` },
    async ({ page }) => {
      const console_errors = collect_console_errors(page)
      const content = [0, 1, 2, 3]
        .map(
          (step) =>
            `2\nLattice="4 0 0 0 4 0 0 0 4" Properties=species:S:1:pos:R:3:velocities:R:3 step=${step}\nSi 1 1 1 ${step + 1} 0 0\nSi 2 2 2 0 1 0\n`,
        )
        .join(``)
      await drop_file(page, trajectory_viewer, content, `hotspots.xyz`)
      await expect(step_input).toHaveAttribute(`max`, `4`)
      await step_input.fill(`2`) // frame index 1
      await step_input.press(`Enter`)
      await open_analysis(`Thermal hotspots`)
      const pane = trajectory_viewer.locator(`.hotspots-pane`)
      await pane.getByLabel(/^Velocity units/).selectOption(`A/ps`)
      await pane.getByLabel(/^Masses/).selectOption(`standard`)
      await pane.getByLabel(/^Frame stride/).fill(`2`)
      // Heatmap results must keep the normal atom canvas and its camera mounted.
      const atom_canvas = trajectory_viewer.locator(`.structure canvas`).first()
      await expect(atom_canvas).toBeVisible()
      await atom_canvas.evaluate((element) =>
        element.setAttribute(`data-test-mounted`, `true`),
      )
      await pane.getByRole(`button`, { name: `Calculate hotspots`, exact: true }).click()
      await expect(pane.locator(`.hotspot-map-status`)).toHaveText(`Time average · 2 frames`)
      const coverage = controls.locator(`.hotspot-coverage`)
      await expect(coverage).toHaveAttribute(
        `aria-label`,
        `Hotspot analysis: 2/2 sampled frames complete`,
      )
      await expect(coverage.locator(`pattern`)).toHaveAttribute(`width`, `2`)
      await expect(coverage.locator(`.completed`)).toHaveAttribute(`width`, `3`)
      // the finished time average replaced the frame preview, so neither marker remains
      await expect(coverage.locator(`line`)).toHaveCount(0)
      const slider = controls.locator(`.step-slider`)
      expect(
        await slider.evaluate((element) => Number(getComputedStyle(element).zIndex)),
      ).toBeGreaterThan(
        await coverage.evaluate((element) => Number(getComputedStyle(element).zIndex)),
      )
      const bounds = await require_bbox(slider, `frame slider`)
      await slider.click({ position: { x: bounds.width - 2, y: bounds.height - 2 } })
      await expect(step_input).toHaveValue(`4`)
      await controls.getByRole(`button`, { name: `Play`, exact: true }).click()
      await expect(step_input).not.toHaveValue(`4`)
      await controls.getByRole(`button`, { name: `Pause`, exact: true }).click()
      await expect(atom_canvas).toHaveAttribute(`data-test-mounted`, `true`)
      const heat_toggle = pane.getByLabel(`Heatmap on atoms`)
      await expect(heat_toggle).toBeChecked()
      await heat_toggle.uncheck()
      await expect(atom_canvas).toHaveAttribute(`data-test-mounted`, `true`)
      await heat_toggle.check()
      await expect(pane.locator(`.hotspot-map-status`)).toHaveText(`Time average · 2 frames`)
      await pane.getByLabel(/^Minimum average atoms\/bin/).fill(`1`)
      const legend = pane.getByLabel(`Thermal color legend`)
      await expect(legend).toContainText(`eV/atom`)
      const scale_lock = pane.getByLabel(`Lock numeric color ranges`)
      await scale_lock.check()
      await expect(legend).toContainText(`Ranges locked`)
      await pane.getByLabel(/^Display/).selectOption(`temperature`)
      await expect(scale_lock).not.toBeChecked()
      await expect(legend).toContainText(`kinetic temperature`)
      await expect(legend.locator(`small`).filter({ hasText: /^K$/ }).first()).toBeVisible()
      await pane.getByLabel(/^Display/).selectOption(`energy`)
      await pane.getByLabel(`Volume cloud`, { exact: true }).check()
      const opacity = pane.getByLabel(/^Cloud opacity/).locator(`..`)
      const atom_opacity = pane.getByLabel(/^Atom opacity/)
      await expect(atom_opacity).toHaveValue(`0.5`)
      await atom_opacity.press(`ArrowLeft`)
      await expect(atom_opacity).toHaveValue(`0.49`)
      await expect(atom_canvas).toHaveAttribute(`data-test-mounted`, `true`)
      const base_color = pane.getByRole(`group`, { name: `Cloud base color`, exact: true })
      const hot_color = pane.getByRole(`group`, { name: `Hotspot color`, exact: true })
      for (const [left, right] of [
        [opacity, atom_opacity.locator(`..`)],
        [base_color, hot_color],
      ]) {
        const left_bounds = await require_bbox(left)
        const right_bounds = await require_bbox(right)
        expect(Math.abs(left_bounds.y - right_bounds.y)).toBeLessThan(1)
      }
      const cutaway_mode = pane.getByLabel(/^Cutaway mode/)
      await expect(cutaway_mode).toHaveValue(`off`)
      await cutaway_mode.selectOption(`slab`)
      await pane.getByLabel(/^Cutaway axis/).selectOption(`0`)
      await expect(pane.getByLabel(/^Slab thickness/)).toHaveValue(`0.25`)
      await pane.getByLabel(/^Cutaway position/).press(`ArrowRight`)
      await expect(pane.getByLabel(/^Cutaway position/)).toHaveValue(`0.51`)
      await expect(atom_canvas).toHaveAttribute(`data-test-mounted`, `true`)
      await expect(pane.locator(`.hotspot-map-status`)).toHaveText(`Time average · 2 frames`)
      await page.setViewportSize({ width: 390, height: 844 })
      await expect
        .poll(() =>
          pane
            .locator(`.pane-content`)
            .evaluate((element) => element.scrollWidth - element.clientWidth),
        )
        .toBeLessThanOrEqual(0)
      await cutaway_mode.selectOption(`off`)
      await expect(pane.getByLabel(/^Slab thickness/)).toHaveCount(0)
      await page.keyboard.press(`Escape`)
      await page.setViewportSize({ width: 1500, height: 1400 })
      await expect(pane).not.toBeVisible()
      const thermal_tooltip = page.getByRole(`tooltip`).filter({ hasText: `Bin-average` })
      // Probe the canvas itself: the volume must not intercept the underlying atom hover. The
      // canvas and its camera settle after the viewport change, and the raycast hover shows the
      // tooltip a frame or more after a move, so each sweep re-measures and waits briefly.
      const spots = [0.5, 0.4, 0.6, 0.3, 0.7].flatMap((row) =>
        [0.5, 0.4, 0.6, 0.3, 0.7].map((col) => [col, row]),
      )
      await expect(async () => {
        const atom_bounds = await require_bbox(atom_canvas)
        for (const [col, row] of spots) {
          await page.mouse.move(
            atom_bounds.x + col * atom_bounds.width,
            atom_bounds.y + row * atom_bounds.height,
          )
          const shown = thermal_tooltip.waitFor({ state: `visible`, timeout: 300 })
          if (await shown.then(() => true).catch(() => false)) return
        }
        throw new Error(`no thermal tooltip at any of ${JSON.stringify(spots)}`)
      }).toPass({ timeout: 30_000 })
      await expect(thermal_tooltip).toContainText(`Bin-average kinetic energy:`)
      await expect(
        thermal_tooltip.locator(`small`).filter({ hasText: `eV/atom` }),
      ).toBeVisible()
      await expect(thermal_tooltip).toContainText(`Analysis: 2 frames`)
      await expect(thermal_tooltip).toContainText(`average atoms/bin`)
      expect(console_errors).toEqual([])
    },
  )

  test(`spectroscopy settings remain usable after a failed calculation`, async ({ page }) => {
    const content = Array.from(
      { length: 8 },
      (_unused, frame_idx) =>
        `2\nLattice="2 0 0 0 2 0 0 0 2" Properties=species:S:1:pos:R:3\nH ${frame_idx * 0.01} 0 0\nO 1 1 1\n`,
    ).join(``)
    await drop_file(page, trajectory_viewer, content, `spectroscopy.xyz`)
    await expect(step_input).toHaveAttribute(`max`, `8`)
    await open_analysis(`Trajectory IR/Raman & VDOS`)
    const analysis = trajectory_viewer.locator(`.trajectory-spectroscopy-inline`)
    await expect(analysis.locator(`.scatter`)).toBeVisible({ timeout: LOAD_TIMEOUT })
    await analysis.locator(`.plot-controls-toggle`).click()
    await analysis.getByLabel(`Simulation timestep`).fill(`1`)
    await analysis.getByLabel(`Simulation time unit`).fill(`invalid`)
    await analysis
      .getByRole(`button`, { name: `Recompute spectroscopy`, exact: true })
      .press(`Enter`)
    await expect(analysis).toContainText(`time_unit 'invalid' cannot be converted`)
    await analysis.getByLabel(`Simulation time unit`).fill(`fs`)
    await analysis
      .getByRole(`button`, { name: `Compute spectroscopy`, exact: true })
      .press(`Enter`)
    await expect(analysis.locator(`.scatter`)).toBeVisible({ timeout: LOAD_TIMEOUT })
    await expect(analysis).not.toContainText(`time_unit 'invalid' cannot be converted`)
  })

  // === Export pane ===
  // The export pane mounts its alert only while it has an error to show
  const expect_no_alerts = (pane: Locator) =>
    expect(pane.getByRole(`alert`, { includeHidden: true })).toHaveCount(0)
  const video_inputs = [`Width (px)`, `Height (px)`, `Frame Rate (FPS)`]
  // Opens the export pane, names the file and optionally sets the video [width, height, fps]
  const open_export_pane = async (video: [number, number, number] | [] = []) => {
    await trajectory_viewer.locator(`.trajectory-export-toggle`).click()
    const pane = trajectory_viewer.locator(`.export-pane.viewer-pane-open`)
    await pane.getByRole(`textbox`, { name: `File name`, exact: true }).fill(`My trajectory`)
    for (const [idx, value] of video.entries())
      await pane.getByRole(`spinbutton`, { name: video_inputs[idx] }).fill(`${value}`)
    return pane
  }

  test(
    `export pane spaces its settings rows at every width and defaults to 1080p video`,
    { tag: `@single-viewer` },
    async ({ page }) => {
      const pane = await open_export_pane()
      for (const [name, value] of [
        [`Width (px)`, `1920`],
        [`Height (px)`, `1080`],
      ])
        await expect(pane.getByRole(`spinbutton`, { name })).toHaveValue(value)
      const sections = pane.getByRole(`region`, { name: /^(?:Frame Range|Video Settings)$/ })
      await expect(sections).toHaveCount(2)
      for (const width of [390, 1200]) {
        await page.setViewportSize({ width, height: 1000 })
        // Both adjacent frame inputs and mixed FPS/resolution controls need breathing room.
        for (const section of await sections.all()) {
          const gaps = await section.evaluate((element) => {
            const rows = [...element.children].map((row) => row.getBoundingClientRect())
            return rows.slice(1).map((row, idx) => row.top - rows[idx].bottom)
          })
          expect(gaps.length).toBeGreaterThan(0)
          for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(7.5)
        }
      }
    },
  )

  test(
    `cancelling a video export centers its progress, restores the frame and saves nothing`,
    { tag: `@single-viewer` },
    async ({ page }) => {
      // Export paces itself at no more than 10 fps, so 200 frames take >= 20 s however fast the
      // machine encodes: the run is still going when Cancel is clicked, unlike the 3-frame demo.
      const n_frames = 200
      const content = Array.from(
        { length: n_frames },
        (_unused, idx) =>
          `1\nLattice="4 0 0 0 4 0 0 0 4" Properties=species:S:1:pos:R:3 step=${idx}\nH ${idx / 100} 1 1\n`,
      ).join(``)
      await drop_file(page, trajectory_viewer, content, `long-run.xyz`)
      await expect(step_input).toHaveAttribute(`max`, `${n_frames}`)
      await step_input.fill(`150`)
      await step_input.press(`Enter`)
      const pane = await open_export_pane([160, 90, 10])
      let downloads = 0
      page.on(`download`, () => downloads++)
      const export_button = pane.getByRole(`button`, { name: `Download WebM`, exact: true })
      await export_button.click()
      // Recording starts from frame 1, so leaving frame 150 shows the export is mid-run.
      await expect(step_input).not.toHaveValue(`150`)
      const cancel = pane.getByRole(`button`, { name: `Cancel export`, exact: true })
      const [progress, label, cancel_box] = await Promise.all(
        [pane.locator(`.export-progress`), pane.getByText(`Exporting WEBM…`), cancel].map(
          (locator) => require_bbox(locator),
        ),
      )
      for (const box of [label, cancel_box]) expect_centered(box, progress, `x`)
      expect(cancel_box.y - label.y - label.height).toBeGreaterThanOrEqual(8)
      await cancel.click()
      await expect(export_button).toBeEnabled()
      await expect(cancel).toHaveCount(0)
      await expect(step_input).toHaveValue(`150`)
      await expect_no_alerts(pane)
      expect(downloads).toBe(0)
    },
  )

  test(
    `exports save into a chosen folder instead of downloading`,
    { tag: [`@single-viewer`, `@file-destination`] },
    async ({ page }) => {
      const pane = await open_export_pane()
      let downloads = 0
      page.on(`download`, () => downloads++)
      await pane.getByRole(`button`, { name: `Choose folder…`, exact: true }).click()
      await expect(pane.getByRole(`radio`, { name: `chosen-exports/` })).toBeChecked()
      await pane.getByRole(`button`, { name: `Download extXYZ`, exact: true }).click()
      // Each saved frame's atom lines: none until the export creates the file, all once its
      // writable commits on close
      const saved_atoms = () =>
        page.evaluate(async () => {
          const root = await navigator.storage.getDirectory()
          const folder = await root.getDirectoryHandle(`chosen-exports`)
          const file = await folder.getFileHandle(`My trajectory.extxyz`).catch(() => null)
          const frames = file ? (await (await file.getFile()).text()).split(/\n(?=2\n)/) : []
          return frames.map((frame) => frame.trim().split(`\n`).slice(2))
        })
      // all three frames, the H atom moving 0.2 Å along x each step
      const [origin, oxygen] = [`0.00000000`, `O ${`1.00000000 `.repeat(3).trim()}`]
      const atoms = [0, 0.2, 0.4].map((x) => [`H ${x.toFixed(8)} ${origin} ${origin}`, oxygen])
      await expect.poll(saved_atoms).toEqual(atoms)
      await expect_no_alerts(pane)
      expect(downloads).toBe(0)
    },
  )

  for (const label of [`WebM`, `MP4`])
    test(
      `AV1 ${label} export downloads a decodable video of the trajectory`,
      { tag: `@single-viewer` },
      async ({ page }, test_info) => {
        const pane = await open_export_pane([640, 360, 10])
        const export_button = pane.getByRole(`button`, { name: `Download ${label}` })
        const download_event = page.waitForEvent(`download`)
        await export_button.click()
        const download = await download_event
        await expect(export_button).toBeEnabled()
        await expect_no_alerts(pane)
        const format = label.toLowerCase()
        const path = test_info.outputPath(`trajectory.${format}`)
        await download.saveAs(path)
        const video_data = await readFile(path)
        expect(download.suggestedFilename()).toBe(`My trajectory.${format}`)
        // Assert the encoded track, not just the requested MIME type or file extension.
        expect(video_data.includes(format === `webm` ? `V_AV1` : `av01`)).toBe(true)
        // Decode the first frame in the browser: its size and the span of its RGB channels
        const decoded = await page.evaluate(
          async ({ encoded, mime_type }) => {
            const video = Object.assign(document.createElement(`video`), { muted: true })
            const failed = new Promise<never>((_resolve, reject) =>
              video.addEventListener(`error`, () =>
                reject(new Error(`AV1 decode: ${video.error?.message}`)),
              ),
            )
            const shown = new Promise((resolve) => video.requestVideoFrameCallback(resolve))
            video.src = `data:${mime_type};base64,${encoded}`
            await Promise.race([Promise.all([video.play(), shown]), failed])
            video.pause()
            const { videoWidth: width, videoHeight: height } = video
            const context = new OffscreenCanvas(width, height).getContext(`2d`)
            if (!context) throw new Error(`Canvas 2D context not available`)
            context.drawImage(video, 0, 0)
            const { data } = context.getImageData(0, 0, width, height)
            const rgb = data.filter((_value, idx) => idx % 4 < 3).toSorted()
            return { width, height, color_span: rgb[rgb.length - 1] - rgb[0] }
          },
          { encoded: video_data.toString(`base64`), mime_type: `video/${format}` },
        )
        expect(decoded).toMatchObject({ width: 640, height: 360 })
        // A valid container holding only a blank frame is still a broken trajectory export.
        expect(decoded.color_span).toBeGreaterThan(40)
      },
    )

  test.describe(`layout and configuration options`, () => {
    test(
      `distribution selection stays independent of layout and the bar stays one row`,
      { tag: `@single-viewer` },
      async ({ page }) => {
        const content = await select_display_mode(trajectory_viewer, `Plot-only`)
        // the plot's header toggle and x-axis title pick plot type and property, not the bar
        const plot_type_toggle = trajectory_viewer.locator(`.plot-type-toggle`)
        const property = trajectory_viewer.locator(`.histogram .x-label .axis-trigger`)
        await plot_type_toggle.click()
        await expect(property).toContainText(`Energy (eV)`)
        await expect(trajectory_viewer.locator(`.histogram-series`)).toHaveCount(1)
        const coverage = trajectory_viewer.locator(
          `.plot-controls-pane .distribution-coverage`,
        )
        await expect(coverage).toBeHidden()
        const plot_toggle = trajectory_viewer.locator(`.histogram .control-pane-toggle`)
        await plot_toggle.click()
        await expect(coverage).toBeVisible()
        await expect(coverage).toHaveText(`Frames with values: 3 / 3`)
        await plot_toggle.click()
        await expect(coverage).toBeHidden()
        await property.click()
        await page.getByRole(`option`, { name: `Fmax (eV/Å)`, exact: true }).click()
        await expect(property).toContainText(`Fmax (eV/Å)`)
        for (const width of [1200, 750, 500]) {
          await page.setViewportSize({ width, height: 1000 })
          // with no plot pickers in it, the control bar stays one row
          await expect(async () => {
            const bar = await require_bbox(controls)
            const play = await require_bbox(controls.locator(`.play-button`))
            expect(bar.height).toBeLessThan(2 * play.height)
          }).toPass()
          // to the time series and back to the distribution
          for (const _toggle of [0, 1]) {
            await plot_type_toggle.click()
            await expect(async () => {
              const bounds = await require_bbox(content)
              const chart = await require_bbox(content.locator(`.plot-frame`))
              expect(Math.abs(chart.y - bounds.y)).toBeLessThan(1)
              expect(Math.abs(chart.height - bounds.height)).toBeLessThan(1)
              const gear = await require_bbox(content.locator(`.control-pane-toggle > svg`))
              const fullscreen = await require_bbox(content.locator(`.fullscreen-btn > svg`))
              expect_centered(gear, fullscreen, `y`)
              expect(gear.height).toBe(fullscreen.height)
            }).toPass()
          }
          await expect(content).toHaveClass(/show-plot-only/)
        }
        await page.setViewportSize({ width: 1200, height: 1000 })
        await select_display_mode(trajectory_viewer, `Structure + Plot`)
        await expect(property).toContainText(`Fmax (eV/Å)`)
        await plot_type_toggle.click()
        await expect(content).toHaveClass(/show-both/)
        await expect(trajectory_viewer.locator(`.scatter`)).toBeVisible()
        await expect(trajectory_viewer.locator(`.scatter .legend-item`)).toHaveCount(2)
        await plot_type_toggle.click()
        await expect(property).toContainText(`Fmax (eV/Å)`)
      },
    )

    test(`step labels clear ticks within the control bar and a narrow viewer hides the filename`, async ({
      page,
    }) => {
      // numbered 1..N like the step input; explicit step_labels are 0-based indices
      for (const [viewer, labels] of [
        [`loaded-trajectory`, [`1`, `2`, `3`]],
        [`negative-step-labels`, [`1`, `2`, `3`]],
        [`array-step-labels`, [`1`, `3`]],
      ] as const)
        await expect(page.locator(`#${viewer} .step-label`)).toHaveText(labels)
      const { controls_bottom, label_bottoms, tick_label_gaps } = await controls.evaluate(
        (control_bar) => {
          const labels = Array.from(control_bar.querySelectorAll(`.step-label`))
          return {
            controls_bottom: control_bar.getBoundingClientRect().bottom,
            label_bottoms: labels.map((label) => label.getBoundingClientRect().bottom),
            tick_label_gaps: labels.map((label) => {
              const tick = label.previousElementSibling
              if (!(tick instanceof HTMLElement)) throw new TypeError(`step tick not found`)
              return label.getBoundingClientRect().top - tick.getBoundingClientRect().bottom
            }),
          }
        },
      )
      expect(Math.max(...label_bottoms)).toBeLessThanOrEqual(controls_bottom)
      expect(Math.min(...tick_label_gaps)).toBeGreaterThanOrEqual(1)

      // A narrow viewer hides the filename and keeps the step slider off the FPS input
      const set_width = (width: string) =>
        trajectory_viewer.evaluate(
          (element, value) => element.style.setProperty(`width`, value),
          width,
        )
      await set_width(`1200px`)
      await expect(trajectory_viewer.locator(`button.filename`)).toBeVisible()
      await set_width(`800px`)
      await expect(trajectory_viewer.locator(`button.filename`)).toBeHidden()
      const slider = trajectory_viewer.locator(`.slider-container`)
      const slider_box = await require_bbox(slider)
      const fps_box = await require_bbox(trajectory_viewer.locator(`.fps-section`))
      expect(slider_box.x + slider_box.width).toBeLessThanOrEqual(fps_box.x + 1)
      // At 520px and below the FPS input (its +/- keys remain) gives its room to the slider
      await set_width(`360px`)
      await expect(trajectory_viewer.locator(`.fps-section`)).toBeHidden()
      await expect(async () => {
        expect((await require_bbox(slider)).width).toBeGreaterThanOrEqual(100)
      }).toPass()
      // Narrower still, the step section starts a row below the transport buttons rather
      // than squeezing the slider (SequenceControls' content-sized basis)
      await set_width(`260px`)
      await expect(async () => {
        const nav_box = await require_bbox(trajectory_viewer.locator(`.nav-section`))
        const narrow_slider = await require_bbox(slider)
        expect(narrow_slider.y).toBeGreaterThanOrEqual(nav_box.y + nav_box.height)
        expect(narrow_slider.width).toBeGreaterThanOrEqual(100)
      }).toPass()
    })

    test(`viewer surface contrasts the page and hover controls overlay it`, async ({
      page,
    }) => {
      // show_controls=false renders no bar, so first prove the viewer itself is there
      await expect(page.locator(`#no-controls .structure`)).toBeVisible()
      await expect(page.locator(`#no-controls .trajectory-controls`)).toHaveCount(0)
      const hover_viewer = page.locator(`#vertical-layout`)
      const hover_controls = hover_viewer.locator(`.trajectory-controls`)
      const surface_bg = await hover_viewer.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      )
      const page_bg = await page
        .locator(`body`)
        .evaluate((element) => getComputedStyle(element).backgroundColor)
      expect(surface_bg).not.toBe(page_bg)
      // one scene well around structure and plot: neither tints it again
      for (const pane of [
        `.content-area .structure-site-layout > .structure`,
        `.content-area > .scatter`,
      ]) {
        await expect(hover_viewer.locator(pane)).toHaveCSS(
          `background-color`,
          `rgba(0, 0, 0, 0)`,
        )
      }
      await expect(hover_controls).toHaveCSS(`position`, `absolute`)
      await hover_viewer.hover()
      await expect(hover_controls).toBeVisible()
      const structure_controls = hover_viewer.locator(
        `.content-area .structure-site-layout > .structure > .control-buttons`,
      )
      await expect(structure_controls).toBeVisible()
      const [trajectory_box, structure_box] = await Promise.all(
        [hover_controls, structure_controls].map((locator) => require_bbox(locator)),
      )
      expect(structure_box.y).toBeGreaterThanOrEqual(trajectory_box.y + trajectory_box.height)
    })
  })

  test.describe(`plot and data visualization`, () => {
    test(`legend toggle keeps a series hidden`, async () => {
      const scatter_plot = trajectory_viewer.locator(`.scatter`)
      await expect(scatter_plot).toBeVisible({ timeout: LOAD_TIMEOUT })

      const legend_items = scatter_plot.locator(`.legend .legend-item`)
      await expect(legend_items).toHaveCount(2)

      const first_item = legend_items.first()
      await expect(first_item).not.toHaveClass(/hidden/)

      await first_item.click()
      await expect(first_item).toHaveClass(/hidden/)

      // Regression: trigger a reactive update and verify hidden state persists.
      await controls.getByRole(`button`, { name: `Next step`, exact: true }).click()
      await expect(first_item).toHaveClass(/hidden/)
    })

    test(`plot hover never navigates and a click navigates only when enabled`, async ({
      page,
    }) => {
      for (const [selector, navigation_enabled] of [
        [`#no-plot-skimming`, false],
        [`#loaded-trajectory`, true],
      ] as const) {
        const trajectory = page.locator(selector)
        const scatter_plot = trajectory.locator(`.scatter`)
        const viewer_step = step_input_of(trajectory)
        await expect(scatter_plot, selector).toBeVisible({ timeout: LOAD_TIMEOUT })
        const plot_points = scatter_plot.locator(`.marker`)
        expect(await plot_points.count(), selector).toBeGreaterThan(1)
        const initial_step = await viewer_step.inputValue()
        await plot_points.nth(1).hover()
        await expect(viewer_step, `${selector} hover`).toHaveValue(initial_step)
        await plot_points.nth(1).click()
        const click_step = expect(viewer_step, `${selector} click`)
        if (navigation_enabled) await click_step.not.toHaveValue(initial_step)
        else await click_step.toHaveValue(initial_step)
      }
    })
  })

  test.describe(`advanced features`, () => {
    // role, tabindex and which toggles render are pinned in tests/vitest/trajectory/Trajectory
    test(`info pane opened after closing the data inspector gives values more room than labels`, async () => {
      // The open data inspector's Info tab replaces the info button; closing it brings it back
      const info_toggle = controls.locator(`.trajectory-info-toggle`)
      await open_analysis(`Data inspector`)
      await expect(
        trajectory_viewer.locator(`.trajectory-data-inspector-sidebar`),
      ).toBeVisible()
      await expect(info_toggle).toHaveCount(0)
      await open_analysis(`Data inspector`)
      await info_toggle.click()
      const info_pane = trajectory_viewer.locator(`.trajectory-info-pane`)
      const info_row = info_pane.locator(`.info-row`).first()
      await expect(info_row.locator(`span`).first()).toHaveCSS(`text-align`, `left`)
      const widths = await info_row
        .locator(`span`)
        .evaluateAll((spans) => spans.map((span) => span.getBoundingClientRect().width))
      expect(widths).toHaveLength(2)
      const [label_width, value_width] = widths
      expect(value_width).toBeGreaterThan(label_width)
    })

    test(`keyboard shortcuts skip inputs and V cycles only the focused viewer, keeping its focus`, async ({
      page,
    }) => {
      const trajectory = page.locator(`#loaded-trajectory`)
      await select_display_mode(trajectory, `Structure-only`)
      await expect(step_input).toHaveValue(`1`)
      await step_input.fill(`2`) // fill leaves the input focused
      await expect(step_input).toHaveValue(`2`)
      await page.keyboard.press(`Space`)
      const play_button = trajectory.locator(`.play-button`)
      await expect(play_button, `Space in the step input must not play`).toHaveAccessibleName(
        `Play`,
      )
      await page.keyboard.press(`v`)
      await expect(
        trajectory.locator(`.content-area`),
        `v in the step input must not cycle the display mode`,
      ).toHaveClass(/show-structure-only/)

      // V cycles only the focused viewer
      const sibling = page.locator(`#vertical-layout`)
      const content = await select_display_mode(trajectory, `Structure + Plot`)
      const view_button = trajectory.locator(`.trajectory-controls .view-mode-button`)
      await trajectory.locator(`.structure`).focus()
      await sibling.hover()
      const resting_background = await view_button.evaluate(
        (button) => getComputedStyle(button).backgroundColor,
      )
      const icon_box = await require_bbox(view_button.locator(`svg`))
      await page.keyboard.press(`v`)
      await expect(view_button).not.toHaveCSS(`background-color`, resting_background)
      await expect(view_button).toHaveCSS(`box-shadow`, /0px 0px 0px 1px$/)
      expect(await require_bbox(view_button.locator(`svg`))).toMatchObject({
        width: icon_box.width,
        height: icon_box.height,
      })
      await expect(content).toHaveClass(/show-plot-only/)
      await expect(trajectory.locator(`.scatter`)).toBeVisible()
      await expect(trajectory).toBeFocused()
      await expect(view_button).toHaveCSS(`background-color`, resting_background)
      await page.keyboard.press(`v`)
      await expect(content).toHaveClass(/show-both/)
      await page.keyboard.press(`Shift+V`)
      await expect(view_button).not.toHaveCSS(`background-color`, resting_background)
      await expect(trajectory.locator(`.scatter`)).toBeVisible()
      await expect(trajectory).toBeFocused()
      await expect(sibling.locator(`.trajectory-controls .view-mode-button`)).toHaveAttribute(
        `aria-label`,
        /^Automatic:/,
      )
      await sibling.focus()
      await page.keyboard.press(`v`)
      await expect(sibling.locator(`.content-area`)).toHaveClass(/show-structure-only/)
      await expect(trajectory.locator(`.scatter`)).toBeVisible()
    })

    test(
      `playback shortcuts flash their controls without resizing them`,
      { tag: `@single-viewer` },
      async ({ page }) => {
        await trajectory_viewer.focus()
        const button = (name: string | RegExp) => controls.getByRole(`button`, { name })
        const fps_input = controls.getByRole(`spinbutton`, { name: `FPS`, exact: true })
        for (const [key, control] of [
          [`ArrowRight`, button(`Next step`)],
          [`ArrowLeft`, button(`Previous step`)],
          [`End`, step_input],
          [`Home`, step_input],
          [`+`, fps_input],
          [`-`, fps_input],
          [`Space`, button(/^(?:Play|Pause)$/)],
          [`Space`, button(/^(?:Play|Pause)$/)],
        ] as const) {
          await page.keyboard.press(key)
          await expect(control, key).toHaveCSS(`box-shadow`, /0px 0px 0px 1px$/)
          const { width, height } = await require_bbox(control)
          await expect(control, key).toHaveCSS(`box-shadow`, `none`)
          expect(await require_bbox(control), key).toMatchObject({ width, height })
        }
      },
    )
  })

  test.describe(`responsive design and viewport-based layout`, () => {
    test(
      `viewer height stays compact across viewport orientations`,
      { tag: `@single-viewer` },
      async ({ page }) => {
        await expect(trajectory_viewer.locator(`.scatter`)).toBeVisible()
        for (const intrinsic_height of [500, 420]) {
          if (intrinsic_height !== 500) {
            await trajectory_viewer.evaluate((element, height) => {
              element.style.setProperty(`--traj-intrinsic-height`, `${height}px`)
            }, intrinsic_height)
          }
          // Cross the portrait/landscape boundary in both directions, then a phone width.
          for (const width of [1200, 899, 901, 390, 1200]) {
            await page.setViewportSize({ width, height: 900 })
            await expect(trajectory_viewer).toHaveCSS(`height`, `${intrinsic_height}px`)
          }
        }
      },
    )

    test(`display mode menu overrides visually flat automatic plots`, async ({ page }) => {
      const trajectory = page.locator(`#empty-state`)
      const content_area = trajectory.locator(`.content-area`)
      const display_button = trajectory.locator(
        `.view-mode-dropdown-wrapper .view-mode-button`,
      )
      await expect(trajectory.locator(`.empty-state`)).toBeVisible()
      const content = [0, 1, 2]
        .map(
          (step) =>
            `2\nProperties=species:S:1:pos:R:3 energy=${-1_750_000 + step} kinetic_energy=${9500 + step} total_energy=${-1_740_500 + 2 * step}\nSi 0 0 0\nSi 1 1 ${1 + step / 10}\n`,
        )
        .join(``)
      await drop_file(page, trajectory, content, `flat-energy-traces.xyz`)
      await expect(content_area).toHaveClass(/show-structure-only/)
      await expect(display_button).toHaveAttribute(
        `aria-label`,
        `Automatic: Structure-only (V / ⇧+V)`,
      )
      await expect(trajectory.locator(`.scatter`)).toHaveCount(0)
      await select_display_mode(trajectory, `Structure-only`)
      await expect(content_area).toHaveClass(/show-structure-only/)
      await select_display_mode(trajectory, `Plot-only`)
      await expect(content_area).toHaveClass(/show-plot-only/)
      await select_display_mode(trajectory, `Structure + Plot`)
      await expect(content_area).toHaveClass(/show-both/)
      await expect(trajectory.locator(`.scatter`)).toBeVisible()
      await select_display_mode(trajectory, `Automatic`)
      await expect(content_area).toHaveClass(/show-structure-only/)
    })

    test(`narrow container stacks the panes and widening it unstacks them`, async ({
      page,
    }) => {
      // Three resize cycles, each waiting on a ResizeObserver, does not fit the
      // default 30s budget when the whole suite shares one software GPU.
      test.slow()
      const trajectory = page.locator(`#auto-layout`)

      await trajectory.scrollIntoViewIfNeeded()
      // Wait for the plot, not the controls: controls render as soon as the
      // trajectory loads, but the scatter only appears once plot metadata is
      // sampled, and both panes have to exist before either can be measured.
      await expect(trajectory.locator(`.scatter`)).toBeVisible({ timeout: 30_000 })

      // 500px tall is what a chat sidebar card really measures, and minHeight has
      // to go for any height below that to stick: .trajectory's own 500px floor
      // outranks an inline height, exactly as it does in a desktop host's card.
      const set_size = (width: number, height = 500) =>
        trajectory.evaluate(
          (element: HTMLElement, size) => Object.assign(element.style, size),
          {
            width: `${width}px`,
            height: `${height}px`,
            minHeight: `0`,
          },
        )

      // The class comes from a ResizeObserver, which a page full of software-WebGPU
      // canvases can leave waiting well past the default 5s expect timeout.
      const resize_timeout = { timeout: 20_000 }

      await set_size(480)
      await expect(trajectory).toHaveClass(/vertical/, resize_timeout)
      await expect(trajectory).not.toHaveClass(/horizontal/)

      // Stacked means structure on top, plot below, splitting the box evenly.
      // The layout class alone would still pass if the grid ordered them the
      // other way round, or handed the plot its 350px floor and the structure
      // whatever was left.
      const panes = await trajectory.evaluate((element) => {
        const rect = (sel: string) => element.querySelector(sel)?.getBoundingClientRect()
        return { structure: rect(`.structure`), plot: rect(`.scatter`) }
      })
      if (!panes.structure || !panes.plot) throw new Error(`panes not found`)
      expect(panes.plot.top).toBeGreaterThan(panes.structure.top)
      expect(panes.structure.height).toBeCloseTo(panes.plot.height, 0)

      // Widening the sidebar puts them back side by side without a remount
      await set_size(890)
      await expect(trajectory).toHaveClass(/horizontal/, resize_timeout)
      await expect(trajectory).not.toHaveClass(/vertical/)

      // This viewer's controls bar takes ~32px the panes never get. At 380px tall
      // that leaves 174px rows, under the readable minimum, so it stays side by
      // side. Measuring the wrapper would see 190px rows and stack it instead.
      await set_size(520, 380)
      await expect(trajectory).toHaveClass(/horizontal/, resize_timeout)
    })

    test(`plot and structure start equal and resize live in both layouts`, async ({
      page,
    }) => {
      const check_viewer = async (
        selector: string,
        orientation: `horizontal` | `vertical`,
      ) => {
        const viewer = page.locator(selector)
        await expect(viewer).toBeVisible()
        await expect(viewer).toHaveClass(new RegExp(orientation))
        for (const pane of [`.structure`, `.scatter`])
          await expect(viewer.locator(pane)).toBeVisible({ timeout: LOAD_TIMEOUT })
        const pane_dimensions = () =>
          viewer.locator(`.content-area`).evaluate((element) => {
            const structure = element.querySelector(`.structure`)
            const plot = element.querySelector(`.scatter`)
            if (!(structure instanceof HTMLElement) || !(plot instanceof HTMLElement)) {
              throw new TypeError(`trajectory panes not found`)
            }
            return {
              structure: structure.getBoundingClientRect(),
              plot: plot.getBoundingClientRect(),
            }
          })
        const dimensions = await pane_dimensions()
        for (const dimension of [`width`, `height`] as const) {
          expect(dimensions.structure[dimension] / dimensions.plot[dimension]).toBeCloseTo(
            1,
            1,
          )
        }

        const divider = viewer.getByRole(`separator`, {
          name: `Resize structure and plot panes`,
        })
        const drag_divider = async (delta_x: number, delta_y: number) => {
          await divider.scrollIntoViewIfNeeded()
          const bounds = await require_bbox(divider, `pane divider`)
          const start = {
            x: bounds.x + bounds.width / 2,
            y: bounds.y + bounds.height / 2,
          }
          await page.mouse.move(start.x, start.y)
          await page.mouse.down()
          await page.mouse.move(start.x + delta_x, start.y + delta_y)
          const resized = await pane_dimensions()
          await page.mouse.up()
          return { bounds, resized }
        }
        const { resized } = await drag_divider(
          orientation === `horizontal` ? 40 : 0,
          orientation === `vertical` ? 40 : 0,
        )
        const dimension = orientation === `horizontal` ? `width` : `height`
        expect(resized.structure[dimension]).toBeGreaterThan(dimensions.structure[dimension])
        expect(resized.plot[dimension]).toBeLessThan(dimensions.plot[dimension])

        if (orientation === `horizontal`) {
          await viewer.evaluate((element) => element.setAttribute(`dir`, `rtl`))
          const rtl_dimensions = await pane_dimensions()
          const { bounds, resized: rtl_resized } = await drag_divider(-40, 0)
          expect(bounds.x + bounds.width / 2).toBeCloseTo(rtl_dimensions.structure.x, 0)
          expect(rtl_resized.structure.width).toBeGreaterThan(rtl_dimensions.structure.width)
          expect(rtl_resized.plot.width).toBeLessThan(rtl_dimensions.plot.width)
        }
      }

      await check_viewer(`#auto-layout`, `horizontal`)
      await check_viewer(`#vertical-layout`, `vertical`)
    })
  })
})

// Orbits the viewer's canvas and returns the camera pose the page echoed into `output`.
const orbit = async (
  viewer: Locator,
  output: Locator,
): Promise<{ target: number[]; position: number[] }> => {
  const before = await output.textContent()
  await drag_canvas(viewer.locator(`canvas`).first(), { dx: 80 })
  await expect(output).not.toHaveText(before ?? ``, { timeout: LOAD_TIMEOUT })
  return JSON.parse((await output.textContent()) ?? `null`)
}

test(`a trajectory frame or plain Structure with another cell orbits and frames that cell`, async ({
  page,
}, test_info) => {
  // two viewers' orbit sequences, each given the default budget
  test_info.setTimeout(2 * test_info.timeout)
  await page.goto(`/test/trajectory`, { waitUntil: `domcontentloaded` })
  await expect(page.locator(`h1`)).toHaveAttribute(`data-hydrated`, `true`, {
    timeout: HYDRATION_TIMEOUT,
  })
  // A dataset of unrelated structures read as one trajectory: stepping to a frame with another
  // cell must orbit that cell's center (the first frame's sat at its corner), and a cell three
  // times the size gets a camera backed off to fit it rather than the first frame's close-up.
  await test.step(`stepping to a frame with another cell`, async () => {
    const viewer = page.locator(`#dataset-trajectory`)
    const camera = page.locator(`#dataset-camera`)
    const distance = ({ target, position }: { target: number[]; position: number[] }) =>
      Math.hypot(...position.map((coord, axis) => coord - target[axis]))
    const first = await orbit(viewer, camera)
    const step_input = step_input_of(viewer)
    await step_input.fill(`2`) // second frame
    await step_input.press(`Enter`)
    await expect(step_input).toHaveValue(`2`)
    const second = await orbit(viewer, camera)
    // The 6 Å cell's center, where the 2 Å first frame's center [1, 1, 1] would sit at its corner.
    expect(second.target).toEqual([3, 3, 3].map((coord) => expect.closeTo(coord, 1)))
    expect(distance(second) / distance(first)).toBeGreaterThan(2)
  })
  // A new structure (a new file) is framed afresh on its own center; the frame follow must not
  // shift that fresh framing again by the offset between the old and new cell centers.
  await test.step(`a plain Structure given a new cell`, async () => {
    const viewer = page.locator(`#swapped-structure`)
    const camera = page.locator(`#swap-camera`)
    expect((await orbit(viewer, camera)).target).toEqual(
      [2, 2, 2].map((coord) => expect.closeTo(coord, 1)),
    )
    await page.locator(`#swap-structure`).click()
    expect((await orbit(viewer, camera)).target).toEqual(
      [3, 3, 3].map((coord) => expect.closeTo(coord, 1)),
    )
  })
})
