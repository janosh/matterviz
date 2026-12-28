import { expect, type Page } from '@playwright/test'
import {
  decode_canvas_png,
  IS_CI,
  require_bbox,
  test_without_errors as test,
} from './helpers.ts'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import process from 'node:process'
import type * as SceneCapture from '#lib/scene/capture.ts'
import type * as AtomModule from '#lib/structure/atom-instances.ts'
import { write_torchsim_si_frames } from '../fixtures/torchsim-h5.ts'

// The page builds a seeded synthetic run from ?frames=&atoms= (see
// src/routes/test/trajectory-performance), so there is no fixture to host. Thresholds are
// tripwires for gross regressions on a software-rendered headless browser, not benchmarks.
type Metrics = {
  frames: number
  atoms: number
  build_ms: number
  mount_ms: number | null
  current_step_idx: number
}

const read_metrics = async (page: Page): Promise<Metrics> =>
  JSON.parse((await page.getByTestId(`perf-metrics`).textContent()) ?? `{}`) as Metrics

const load_page = async (page: Page, frames: number, atoms: number) => {
  await page.goto(`/test/trajectory-performance?frames=${frames}&atoms=${atoms}`)
  // The viewer is client-only, so nothing renders before the bundle has loaded and mounted
  // (mount_ms is set in onMount); a cold vite dev server can take several seconds to serve it
  await expect
    .poll(async () => (await read_metrics(page)).mount_ms ?? -1, { timeout: 30_000 })
    .toBeGreaterThanOrEqual(0)
  const trajectory = page.locator(`.trajectory`)
  await expect(trajectory.locator(`.trajectory-controls`)).toBeVisible()
  return trajectory
}

test.describe(`Trajectory performance`, () => {
  test(`overlays hotspots on all 21k atom spheres without replacing the scene @source`, async ({
    page,
    errors,
  }) => {
    // This checks full rendering, including on CI's CPU renderer; timing is covered below.
    test.skip(
      IS_CI && process.env.MATTERVIZ_PERF !== `1`,
      `CPU rendering is slow; CI runs it outside pull requests (MATTERVIZ_PERF=1)`,
    )
    test.setTimeout(IS_CI ? 900_000 : 90_000)
    const { default: h5 } = await import(`h5wasm/node`)
    await h5.ready
    const directory = await mkdtemp(`${tmpdir()}/matterviz-hotspot-test-`)
    const filename = `${directory}/device.h5`
    // above the test page's 20k cache_max_site_records, so no frame fits the frame cache (the
    // uncached path); 210k atoms took ~8 min on CI's CPU renderer
    const n_atoms = 21_000
    const cell_depth = Math.ceil(n_atoms / 10_000)
    try {
      const file = new h5.File(filename, `w`)
      try {
        const { data, steps } = write_torchsim_si_frames(
          file,
          n_atoms,
          [300, 0, 0, 0, 300, 0, 0, 0, 3 * cell_depth],
          (row_idx) => {
            const atom_idx = row_idx % n_atoms
            return [
              3 * ((atom_idx % 100) + 0.5),
              3 * ((Math.floor(atom_idx / 100) % 100) + 0.5),
              3 * (Math.floor(atom_idx / 10_000) + 0.5),
              (atom_idx % 2 ? 1 : -1) * (atom_idx % 100 >= 50 ? 2 : 1),
            ]
          },
        )
        data.create_dataset({ name: `energy`, data: [-10, -9], shape: [2] })
        steps.create_dataset({ name: `energy`, data: [0, 1], shape: [2] })
      } finally {
        file.close()
      }
      const bytes = await readFile(filename)
      await page.route(`**/hotspot-device.h5`, (route) =>
        route.fulfill({ body: bytes, contentType: `application/x-hdf5` }),
      )
      await page.setViewportSize({ width: 1400, height: 1000 })
      await page.goto(`/test/trajectory?single-viewer`)
      await expect(page.locator(`h1`)).toHaveAttribute(`data-hydrated`, `true`, {
        timeout: 30_000,
      })
      const viewer = page.locator(`#loaded-trajectory`)
      const atom_canvas = viewer.locator(`.structure canvas`)
      const pane = viewer.locator(`.hotspots-pane`)
      // CI's software renderer emits no frame for ~55 s after each heatmap or cloud change
      // (measured from trace screencast gaps), so anything waiting on a rendering step (a
      // screenshot, a ResizeObserver-driven layout class) needs that long; DOM reads don't.
      const frame_timeout = IS_CI ? 300_000 : 30_000
      const open_hotspots = async () => {
        await viewer.getByRole(`button`, { name: `Analysis`, exact: true }).click()
        await viewer.getByRole(`button`, { name: `Thermal hotspots`, exact: true }).click()
      }
      const expect_3d_pixels = async (heat = false): Promise<void> => {
        // Inspect the scene itself, regardless of the floating pane's width or position.
        const pane_was_open = await pane.isVisible()
        await atom_canvas.scrollIntoViewIfNeeded()
        await page.mouse.move(0, 0)
        // Hover tooltips consume Escape before the pane underneath them.
        await expect(page.getByRole(`tooltip`)).toHaveCount(0)
        if (pane_was_open) await page.keyboard.press(`Escape`)
        await expect(pane).toBeHidden()
        const box = await require_bbox(atom_canvas)
        // The center excludes controls/gizmos; color excludes the gray lattice and background.
        const clip = {
          x: box.x + box.width / 4,
          y: box.y + box.height / 4,
          width: box.width / 2,
          height: box.height / 2,
        }
        await expect
          .poll(
            async () => {
              const pixels = await decode_canvas_png(page, await page.screenshot({ clip }))
              try {
                return await pixels.evaluate(({ data }, warm_colors) => {
                  let colored = 0
                  for (let idx = 0; idx < data.length; idx += 4) {
                    const [red, green, blue] = [data[idx], data[idx + 1], data[idx + 2]]
                    if (
                      warm_colors
                        ? red - blue > 40
                        : Math.max(red, green, blue) - Math.min(red, green, blue) > 40
                    )
                      colored++
                  }
                  return colored
                }, heat)
              } finally {
                await pixels.dispose()
              }
            },
            { timeout: frame_timeout },
          )
          // Only the exposed hot face contributes warm pixels; the rest stays cooler.
          .toBeGreaterThan(heat ? 100 : 1000)
        if (pane_was_open) await open_hotspots()
      }
      // A link drop, as a FilePicker chip sends it: svelte-widgets' file_drop reads
      // text/uri-list and ignores any other payload, which would leave the 2-atom run shown
      await viewer.evaluate((target) => {
        const transfer = new DataTransfer()
        transfer.setData(`text/uri-list`, `/hotspot-device.h5`)
        target.dispatchEvent(new DragEvent(`drop`, { bubbles: true, dataTransfer: transfer }))
      })
      // In-page read of the structure scene: visible atom count, whether a point cloud replaced
      // the atoms, and the identity of its atom meshes and camera (null before it mounts)
      const read_scene = () =>
        viewer.evaluate(async (element) => {
          const export_path = `/src/lib/scene/capture.ts`
          const atoms_path = `/src/lib/structure/atom-instances.ts`
          const { scene_registry } = (await import(export_path)) as typeof SceneCapture
          const { AtomInstances } = (await import(atoms_path)) as typeof AtomModule
          const canvas = element.querySelector<HTMLCanvasElement>(`.structure canvas`)
          const view = canvas && scene_registry.get(canvas)
          if (!view) return null
          let count = 0
          let has_points = false
          const atoms: string[] = []
          view.scene.traverseVisible((object) => {
            if (object instanceof AtomInstances) {
              count += object.count
              atoms.push(object.uuid)
            }
            if (`isPoints` in object) has_points = true
          })
          const { camera } = view
          return {
            count,
            has_points,
            snapshot: {
              atoms,
              camera: camera.uuid,
              position: camera.position.toArray(),
              rotation: camera.quaternion.toArray(),
            },
          }
        })
      const atom_count = async () => (await read_scene())?.count ?? 0
      await expect.poll(atom_count, { timeout: 30_000 }).toBe(n_atoms)
      await expect_3d_pixels()
      await atom_canvas.evaluate((element) =>
        element.setAttribute(`data-test-mounted`, `true`),
      )
      const scene_snapshot = async () => {
        const scene = await read_scene()
        if (!scene) throw new Error(`Missing structure scene`)
        if (scene.has_points) throw new Error(`Heatmap replaced atoms with points`)
        return scene.snapshot
      }
      const original_scene = await scene_snapshot()
      await open_hotspots()
      await expect(viewer.locator(`.structure`)).toBeVisible()
      await pane.getByLabel(`Velocity units`).selectOption(`A/ps`)
      await pane.getByLabel(`Mass units`).selectOption(`amu`)
      await pane.getByLabel(`Grid resolution`).fill(`5`)
      await pane.getByRole(`button`, { name: `Calculate hotspots` }).click()
      await expect(pane.locator(`.hotspot-map-status`)).toBeVisible({ timeout: 30_000 })
      await expect(pane.getByLabel(/^Display/)).toHaveValue(`energy`)
      await expect(viewer.getByLabel(`Heatmap on atoms`)).toBeChecked()
      await expect.poll(atom_count).toBe(n_atoms)
      expect(await scene_snapshot()).toEqual(original_scene)
      await expect_3d_pixels(true)
      const cloud_id = () =>
        atom_canvas.evaluate(async (canvas) => {
          if (!(canvas instanceof HTMLCanvasElement))
            throw new TypeError(`Expected atom canvas`)
          const export_path = `/src/lib/scene/capture.ts`
          const { scene_registry } = (await import(export_path)) as typeof SceneCapture
          return scene_registry.get(canvas)?.scene.getObjectByName(`ColorFieldVolume`)?.uuid
        })
      expect(await cloud_id()).toBeUndefined()
      await pane.getByLabel(`Volume cloud`, { exact: true }).check()
      await expect.poll(cloud_id).toEqual(expect.any(String))
      const cloud_mesh = await cloud_id()
      await pane.getByLabel(`Cloud opacity`).fill(`0.8`)
      await pane.getByRole(`textbox`, { name: `Cloud base color hex` }).fill(`#ff0000`)
      await pane.getByRole(`textbox`, { name: `Hotspot color hex` }).fill(`#ff0000`)
      await viewer.getByLabel(`Heatmap on atoms`).uncheck()
      await expect_3d_pixels(true)
      expect(await cloud_id()).toBe(cloud_mesh)
      expect(await scene_snapshot()).toEqual(original_scene)
      await pane.getByRole(`textbox`, { name: `Hotspot color hex` }).fill(`#00ff00`)
      expect(await cloud_id()).toBe(cloud_mesh)
      await expect(pane).not.toContainText(`Settings changed`)
      await viewer.getByLabel(`Heatmap on atoms`).check()
      await pane.getByLabel(`Hotspot threshold`).fill(`2`)
      await expect(pane).not.toContainText(`Settings changed`)
      await page.setViewportSize({ width: 390, height: 900 })
      // the threshold change above starts one of those frameless stretches
      await expect(viewer).toHaveClass(/vertical/, { timeout: frame_timeout })
      await expect(viewer).toHaveCSS(`height`, `640px`) // the default on narrow screens
      const [structure, plot] = await Promise.all(
        [`.structure`, `.scatter`].map((selector) => require_bbox(viewer.locator(selector))),
      )
      // Both panes must fit their equal grid rows while heatmap analysis is open.
      expect(Math.abs(structure.height - plot.height)).toBeLessThan(1)
      expect(structure.y + structure.height).toBeLessThanOrEqual(plot.y + 1)
      await page.setViewportSize({ width: 1400, height: 1000 })
      const step_input = viewer.getByRole(`spinbutton`, { name: `step input`, exact: true })
      await step_input.fill(`2`) // second frame
      await step_input.press(`Enter`)
      await expect.poll(atom_count).toBe(n_atoms)
      // Hotspots opens pinned, so it would stay open over the export pane's buttons: close it
      // (its heatmap stays on) before hopping between panes
      await page.mouse.move(0, 0)
      await page.keyboard.press(`Escape`)
      await expect(pane).toBeHidden()
      // Hopping between the export and camera-flight panes keeps the heatmap scene mounted
      const export_pane = viewer.locator(`.export-pane.viewer-pane-open`)
      await viewer.locator(`.trajectory-export-toggle`).click()
      for (const [shown, next] of [
        [export_pane, `Plan camera flight`],
        [viewer.locator(`.trajectory-flight-pane.viewer-pane-open`), `Export options →`],
        [export_pane, null],
      ] as const) {
        await expect(shown).toBeVisible()
        await expect(atom_canvas).toHaveAttribute(`data-test-mounted`, `true`)
        await expect(viewer.getByLabel(`Heatmap on atoms`)).toBeChecked()
        if (next) await shown.getByRole(`button`, { name: next }).click()
      }
      await page.keyboard.press(`Escape`)
      await expect(viewer.getByLabel(`Heatmap on atoms`)).toBeChecked()
      await open_hotspots()
      await pane.getByLabel(`Heatmap on atoms`).uncheck()
      await expect(atom_canvas).toHaveAttribute(`data-test-mounted`, `true`)
      await expect.poll(atom_count, { timeout: 30_000 }).toBe(n_atoms)
      expect(await cloud_id()).toBe(cloud_mesh)
      await expect_3d_pixels()
      expect(errors).toEqual({ console: [], page: [] })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test(`mounts a 300x64 synthetic run and auto-plays it without falling below 0.5 fps`, async ({
    page,
  }) => {
    test.setTimeout(120_000)
    const trajectory = await load_page(page, 300, 64)
    const { build_ms, mount_ms } = await read_metrics(page)
    await expect(
      trajectory.locator(`.trajectory-controls span`).filter({ hasText: `/ 300` }),
      `controls report every frame`,
    ).toBeVisible()
    console.info(`build ${build_ms.toFixed(0)} ms, mount ${mount_ms?.toFixed(0)} ms`)
    expect(build_ms, `build time`).toBeLessThan(IS_CI ? 5000 : 1500)
    expect(mount_ms ?? Infinity, `mount time`).toBeLessThan(IS_CI ? 15_000 : 5000)

    // Read the start step right before the clock starts so earlier waits can't inflate the fps
    const start_step = (await read_metrics(page)).current_step_idx
    const frames_to_measure = 10
    const start_time = performance.now()
    await expect
      .poll(async () => (await read_metrics(page)).current_step_idx, { timeout: 60_000 })
      .toBeGreaterThanOrEqual(start_step + frames_to_measure)
    const elapsed_ms = performance.now() - start_time
    // pause before reading memory
    await page.getByRole(`button`, { name: `Pause`, exact: true }).click()
    const actual_fps = (frames_to_measure / elapsed_ms) * 1000
    console.info(
      `${frames_to_measure} frames in ${elapsed_ms.toFixed(0)} ms (${actual_fps.toFixed(2)} fps)`,
    )
    // Software WebGPU renders a 64-atom scene at a few fps; anything under 0.5 is a regression
    expect(actual_fps, `playback fps`).toBeGreaterThan(0.5)

    // Chromium-only heap probe: playback must not accumulate per-frame garbage
    const heap_mb = await page.evaluate(() => {
      const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } })
        .memory
      return memory ? memory.usedJSHeapSize / 2 ** 20 : null
    })
    if (heap_mb !== null) expect(heap_mb).toBeLessThan(500)
  })
})
