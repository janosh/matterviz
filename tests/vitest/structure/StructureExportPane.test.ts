import type { AnyStructure } from '#lib'
import app_css from '#lib/app.css?inline'
import { renderer_registry, scene_registry } from '#lib/scene/capture.ts'
import { export_figure } from 'svelte-widgets/figure-export'
import type { CameraFlight } from '#lib/scene/camera-flight.ts'
import {
  camera_flight_registry,
  create_camera_flight_controller,
} from '#lib/scene/camera-flight.ts'
import { OBJ_SAVE_AS_REASON } from '#lib/scene/export.ts'
import StructureExportPane from '#lib/structure/StructureExportPane.svelte'
import * as export_funcs from '#lib/structure/export.ts'
import * as video from '#lib/scene/video.ts'
import { mount, tick, type ComponentProps } from 'svelte'
import { fromStore, writable } from 'svelte/store'
import { type WebGPURenderer, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { set_download_handler } from 'svelte-widgets/browser'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import { doc_query, mock_canvas_context, set_input } from '../setup.ts'
import { simple_structure } from '../test-fixtures.ts'

const mount_pane = (props: ComponentProps<typeof StructureExportPane>) =>
  mount(StructureExportPane, {
    target: document.body,
    props: { export_pane_open: true, ...props },
  })

// Saves reach `download`'s global hook (the one VS Code webviews install), also from inside
// svelte-widgets' FileExportState, which a module mock of svelte-widgets/browser can't reach
const download = vi.fn()
beforeEach(() => set_download_handler(download))
afterEach(() => void vi.unstubAllGlobals())

// what each mocked serializer returns
const mock_contents = vi.hoisted(() => ({
  json: `{"test": "json"}`,
  xyz: `3\ntest\nH 0 0 0`,
  cif: `data_test\n_cell_length_a 1.0`,
  poscar: `test\n1.0\n1 0 0`,
}))
type MockFormat = keyof typeof mock_contents

vi.mock(`#lib/structure/export.ts`, async (import_original) => {
  const original = await import_original<typeof export_funcs>()
  const formats = Object.entries(original.STRUCT_TEXT_FORMATS).map(([fmt, spec]) => [
    fmt,
    { ...spec, to_str: vi.fn(() => mock_contents[fmt as MockFormat]) },
  ])
  return {
    ...original,
    create_structure_filename: vi.fn(() => `structure-basename`),
    STRUCT_TEXT_FORMATS: Object.fromEntries(formats),
  }
})

vi.mock(`#lib/scene/video.ts`, async (import_original) => ({
  ...(await import_original<typeof video>()),
  record_video: vi.fn().mockResolvedValue(undefined),
}))

// happy-dom lays nothing out: the drawing is svelte-widgets', here only what it is asked for
vi.mock(`svelte-widgets/figure-export`, async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  export_figure: vi.fn(async () => new Blob([`png`], { type: `image/png` })),
}))

describe(`StructureExportPane`, () => {
  let wrapper_div: HTMLDivElement
  const mock_scene = new Scene()

  beforeEach(() => {
    // the viewer's 3D stage: the camera flight drives the canvas inside it
    wrapper_div = Object.assign(document.createElement(`div`), {
      className: `viewport-stage`,
    })
    wrapper_div.append(document.createElement(`canvas`))
    document.body.append(wrapper_div)
  })

  const get_button = (title_part: string) => {
    const matches = Array.from(document.querySelectorAll(`button`)).filter((btn) =>
      btn.title?.includes(title_part),
    )
    expect(matches, `buttons with title containing "${title_part}"`).toHaveLength(1)
    return matches[0]
  }

  test(`text export actions and camera planning share the export pane`, async () => {
    const validate = vi.spyOn(export_funcs.STRUCT_TEXT_FORMATS.xyz, `unavailable_reason`)
    mount_pane({
      structure: simple_structure,
      export_pane_open: false,
      export_filename: `my-crystal`,
    })
    expect(validate).not.toHaveBeenCalled()
    expect(document.querySelector(`.export-item`)).toBeNull()
    const flight_anchor = doc_query<HTMLButtonElement>(`.structure-flight-toggle`)
    expect(getComputedStyle(flight_anchor).visibility).toBe(`hidden`)
    expect(flight_anchor.tabIndex).toBe(-1)
    expect(flight_anchor.getAttribute(`aria-hidden`)).toBe(`true`)
    doc_query<HTMLButtonElement>(`.structure-export-toggle`).click()
    await tick()
    expect(validate).toHaveBeenCalledOnce()
    validate.mockRestore()
    doc_query(`.export-item span[aria-haspopup]`).dispatchEvent(new MouseEvent(`mouseenter`))
    await vi.waitFor(() =>
      expect(document.querySelector(`.popover a`)?.getAttribute(`href`)).toBe(
        `https://pymatgen.org`,
      ),
    )
    const launch_flight = [...doc_query(`.export-pane`).querySelectorAll(`button`)].find(
      (button) => button.textContent?.includes(`Plan camera flight`),
    )
    expect(launch_flight).toBeDefined()
    launch_flight?.click()
    await tick()
    expect(document.querySelector(`.export-pane.viewer-pane-open`)).toBeNull()
    // the flight's files are named like the viewer's other exports
    doc_query<HTMLButtonElement>(`.structure-flight-pane [aria-expanded=false]`).click()
    await tick()
    const path_name = `.structure-flight-pane .files input[title^="Base file name"]`
    expect(doc_query<HTMLInputElement>(path_name).value).toBe(`my-crystal-camera`)
    doc_query<HTMLButtonElement>(
      `.structure-flight-pane.viewer-pane-open footer button`,
    ).click()
    await tick()
    expect(document.querySelector(`.structure-flight-pane.viewer-pane-open`)).toBeNull()
    expect(document.querySelector(`.export-pane.viewer-pane-open`)).not.toBeNull()
  })

  // oxfmt-ignore
  test.each([[false, false], [true, false], [false, true], [true, true]])(`prediction actions require their callbacks (clear=%s, reset=%s)`, (clear, reset) => {
    const on_clear_prediction = vi.fn()
    const on_reset_prediction_surfaces = vi.fn()
    mount_pane({
      prediction: {
        input: simple_structure,
        run_id: 1,
        provenance: { model: `test`, version: `1`, units: {}, settings: {} },
      },
      on_clear_prediction: clear ? on_clear_prediction : undefined,
      on_reset_prediction_surfaces: reset ? on_reset_prediction_surfaces : undefined,
    })
    expect(get_button(`Download Export prediction`).disabled).toBe(false)
    for (const [label, enabled, callback] of [
      [`Clear prediction`, clear, on_clear_prediction],
      [`Reset prediction surfaces`, reset, on_reset_prediction_surfaces],
    ] as const) {
      const button = [...document.querySelectorAll(`button`)].find(
        (candidate) => candidate.textContent === label,
      )
      expect(Boolean(button), label).toBe(enabled)
      button?.click()
      expect(callback).toHaveBeenCalledTimes(enabled ? 1 : 0)
    }
  })

  test.each(
    (Object.keys(mock_contents) as MockFormat[]).flatMap((format) =>
      [`Download`, `Copy`].map((action) => ({ format, action })),
    ),
  )(`$action $format uses its serializer and chosen filename`, async ({ format, action }) => {
    const content = mock_contents[format]
    vi.mocked(download).mockClear()
    mount_pane({ structure: simple_structure })
    const name_input = doc_query<HTMLInputElement>(`.export-destination input`)
    set_input(name_input, `Relaxed structure`)
    await tick()
    get_button(`${action} ${format.toUpperCase()}`).click()
    const { to_str, ext, mime } = export_funcs.STRUCT_TEXT_FORMATS[format]
    await vi.waitFor(() => {
      // with the viewer's symmetry analysis (none here), read by the symmetrized CIF only
      expect(to_str).toHaveBeenCalledWith(simple_structure, null)
      if (action === `Download`)
        expect(download).toHaveBeenCalledWith(content, `Relaxed structure.${ext}`, mime)
      else expect(navigator.clipboard.writeText).toHaveBeenCalledWith(content)
    })
  })

  // the viewer's png_dpi (which a notebook widget drives) reaches the pane's DPI field
  test(`png_dpi seeds the pane's DPI`, () => {
    mount_pane({ structure: simple_structure, wrapper: wrapper_div, png_dpi: 150 })
    expect(doc_query<HTMLInputElement>(`label[title*="dots per inch"] input`).value).toBe(
      `150`,
    )
  })

  test(`camera flight waits for the scene canvas through one observer`, async () => {
    wrapper_div.innerHTML = ``
    const style = document.createElement(`style`)
    style.textContent = app_css
    document.body.append(style)
    const observe = vi.spyOn(MutationObserver.prototype, `observe`)
    mount_pane({
      structure: simple_structure,
      wrapper: wrapper_div,
      pane_props: { style: `font-size: 12px` },
    })
    await tick()
    const export_styles = getComputedStyle(doc_query(`.export-pane .pane-content`))
    const flight_styles = getComputedStyle(doc_query(`.camera-flight`))
    expect(export_styles.fontSize).toBe(`12px`)
    expect(flight_styles.fontSize).toBe(export_styles.fontSize)
    const flight_disabled = () =>
      doc_query<HTMLButtonElement>(`.camera-flight .actions button`).disabled
    expect(observe.mock.calls.filter(([target]) => target === wrapper_div)).toHaveLength(1)
    expect(flight_disabled()).toBe(true)
    wrapper_div.append(document.createElement(`canvas`))
    await vi.waitFor(() => expect(flight_disabled()).toBe(false))
    wrapper_div.innerHTML = ``
    await vi.waitFor(() => expect(flight_disabled()).toBe(true))
  })

  // The viewer canvas as a flight planner drives it: a camera, its controller and a renderer
  const register_flight_canvas = () => {
    mock_canvas_context()
    vi.spyOn(HTMLCanvasElement.prototype, `toDataURL`).mockReturnValue(
      `data:image/webp;base64,thumbnail`,
    )
    const canvas = wrapper_div.querySelector(`canvas`)
    if (!canvas) throw new Error(`Missing viewer canvas`)
    const camera = new PerspectiveCamera(50)
    camera.position.set(0, 0, 10)
    const controller = create_camera_flight_controller(
      { object: camera, target: new Vector3() },
      () => ({ width: 800, height: 600 }),
      vi.fn(),
      vi.fn(),
    )
    camera_flight_registry.set(canvas, controller)
    renderer_registry.set(canvas, {
      init: async () => {},
      render: vi.fn(),
    } as unknown as WebGPURenderer)
    scene_registry.set(canvas, { scene: mock_scene, camera })
    return { canvas, controller }
  }

  test(`records the planned flight as video, in the containers the browser encodes`, async () => {
    vi.stubGlobal(`MediaRecorder`, {
      isTypeSupported: (mime: string) => mime.startsWith(`video/webm`),
    })
    const { canvas } = register_flight_canvas()
    mount_pane({
      structure: simple_structure,
      wrapper: wrapper_div,
      export_filename: `orbit`,
      flight_pane_open: true,
    })
    await tick()
    const pane = doc_query(`.export-pane`)
    const why_disabled = () =>
      [...pane.querySelectorAll<HTMLElement>(`.export-item`)]
        .filter((item) => /^(?:WebM|MP4)/.test(item.textContent?.trim() ?? ``))
        .map((item) => item.title)
    // nothing to record yet, and MP4 never in this browser
    const no_mp4 = `This browser does not record AV1 as MP4`
    expect(why_disabled()).toEqual([`Plan a camera flight to record`, no_mp4])
    expect(pane.textContent).not.toContain(`Video Settings`)
    get_button(`Create a complete orbit`).click()
    await vi.waitFor(() => expect(document.querySelectorAll(`.waypoint`)).toHaveLength(9))
    doc_query<HTMLButtonElement>(`.structure-flight-pane footer button`).click()
    await vi.waitFor(() => expect(why_disabled()).toEqual([``, no_mp4]))
    expect(pane.textContent).toContain(`Video Settings`)
    expect(pane.textContent?.replaceAll(/\s+/g, ` `)).toContain(
      `10.0 s camera flight · 300 video frames · ~24 MiB`,
    )

    // a recording shows its progress, and cancelling it is no error
    const record = vi.mocked(video.record_video)
    record.mockImplementationOnce(async (_canvas, _name, { signal, on_progress }) => {
      on_progress?.(40)
      await new Promise((resolve) => signal?.addEventListener(`abort`, resolve))
      throw new Error(`recorder stopped`) // whatever a stopped recorder throws is a cancel
    })
    get_button(`Download WebM`).click()
    await vi.waitFor(() => expect(pane.textContent).toContain(`Exporting WebM…`))
    expect(doc_query<HTMLProgressElement>(`.export-pane progress`).value).toBe(40)
    const cancel = [...pane.querySelectorAll(`button`)].find(
      (button) => button.textContent === `Cancel export`,
    )
    cancel?.click()
    await vi.waitFor(() => expect(pane.textContent).not.toContain(`Exporting WebM…`))
    expect(pane.querySelector(`[role="alert"]`)).toBeNull()

    get_button(`Download WebM`).click()
    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(2))
    const [recorded_canvas, name, options] = record.mock.lastCall ?? []
    expect([recorded_canvas, name]).toEqual([canvas, `orbit.webm`])
    expect(options).toMatchObject({
      format: `webm`,
      fps: 30,
      total_frames: 300,
      width: 1920,
      height: 1080,
      bitrate: 20e6,
    })
    expect(options?.camera_flight?.keyframes).toHaveLength(9)
  })

  // a trajectory's frames replace the structure under one series key: only a new series
  // rebuilds the flight session (per frame, that leaked every frame its batch had shown)
  test.each([
    [`discards the flight origin on structure replacement`, undefined, true],
    [`keeps the flight across the frames of one series`, `run`, false],
  ])(`imports validated paths and %s`, async (_desc, series_key, discards) => {
    const { controller } = register_flight_canvas()
    const source = writable(simple_structure)
    const structure = fromStore(source)
    mount(StructureExportPane, {
      target: document.body,
      props: {
        get structure() {
          return structure.current
        },
        series_key,
        wrapper: wrapper_div,
        flight_pane_open: true,
      },
    })
    await tick()
    get_button(`Create a complete orbit`).click()
    await vi.waitFor(() => expect(document.querySelectorAll(`.waypoint`)).toHaveLength(9))
    const pose = controller.capture()
    const imported: CameraFlight = {
      interpolation: `linear`,
      keyframes: [0, 2].map((time) => ({ ...pose, time, zoom: 2 })),
    }
    const input = doc_query<HTMLInputElement>(`.camera-flight input[type="file"]`)
    for (const content of [`{`, `{}`, JSON.stringify(imported)]) {
      Object.defineProperty(input, `files`, {
        value: [new File([content], `flight.json`, { type: `application/json` })],
        configurable: true,
      })
      input.dispatchEvent(new Event(`change`, { bubbles: true }))
      await tick()
      const valid = content === JSON.stringify(imported)
      await vi.waitFor(() => {
        expect(doc_query<HTMLFieldSetElement>(`.camera-flight fieldset`).disabled).toBe(false)
        expect(document.querySelectorAll(`.waypoint`)).toHaveLength(valid ? 2 : 9)
        expect(document.querySelectorAll(`.camera-flight [role="alert"]`)).toHaveLength(
          valid ? 0 : 1,
        )
      })
      expect(input.value).toBe(``)
    }
    doc_query<HTMLButtonElement>(`[aria-label="Undo flight edit"]`).click()
    await vi.waitFor(() => expect(document.querySelectorAll(`.waypoint`)).toHaveLength(9))
    doc_query<HTMLButtonElement>(`[aria-label="Go to view 3"]`).click()
    const home = [...document.querySelectorAll(`button`)].find((button) =>
      button.textContent?.includes(`Return to original view`),
    )
    await vi.waitFor(() => expect(home?.disabled).toBe(false))
    const inspected = controller.capture()
    source.set(structuredClone(simple_structure))
    await tick()
    await vi.waitFor(() => expect(home?.disabled).toBe(discards))
    expect(controller.capture()).toEqual(inspected)
  })

  test(`slice export names files after the slice and hides 3D formats`, async () => {
    const on_export = vi.fn()
    mount_pane({
      structure: simple_structure,
      wrapper: wrapper_div,
      export_filename: `charge-density-slice`,
      enable_3d_export: false,
      on_export,
    })
    get_button(`PNG`).click()
    await vi.waitFor(() => {
      expect(on_export).toHaveBeenCalledExactlyOnceWith(
        `png`,
        expect.objectContaining({ filename: `charge-density-slice.png`, png_dpi: 144 }),
      )
    })
    expect(document.body.textContent).not.toContain(`3D model`)
    expect(document.body.textContent).not.toContain(`Plan camera flight`)
    expect(document.querySelector(`.structure-flight-toggle`)).toBeNull()
  })

  // the scene's model files (OBJ with its material file) under the structure's name
  test.each([
    [`glb`, [`structure-basename.glb`]],
    [`obj`, [`structure-basename.obj`, `structure-basename.mtl`]],
  ] as const)(`%s 3D export saves the scene as %j`, async (format, filenames) => {
    mount_pane({ structure: simple_structure, scene: mock_scene })
    const download_btn = get_button(`Download ${format.toUpperCase()}`)
    expect(download_btn.disabled).toBe(false)
    download_btn.dispatchEvent(new Event(`click`, { bubbles: true }))
    await vi.waitFor(() =>
      expect(new Set(download.mock.calls.map(([, filename]) => filename))).toEqual(
        new Set(filenames),
      ),
    )
    expect(export_funcs.create_structure_filename).toHaveBeenCalledWith(simple_structure)
  })

  // the pane's own formats (structure files, 3D models) answer to export_formats and
  // on_export like the image ones: on_export gets every file a format writes
  test.each([
    [`cif`, `CIF`, [`structure-basename.cif`]],
    [`obj`, `OBJ`, [`structure-basename.obj`, `structure-basename.mtl`]],
  ] as const)(
    `export_formats=[png, %s] offers PNG and %s, whose files %j on_export takes`,
    async (format, label, filenames) => {
      const on_export = vi.fn()
      mount_pane({
        structure: simple_structure,
        scene: mock_scene,
        wrapper: wrapper_div,
        export_formats: [`png`, format],
        on_export,
      })
      const offered = [...document.querySelectorAll(`button[aria-label^="Download "]`)].map(
        (button) => button.getAttribute(`aria-label`),
      )
      expect(offered).toEqual([`Download PNG`, `Download ${label}`])
      get_button(`Download ${label}`).dispatchEvent(new Event(`click`, { bubbles: true }))
      await vi.waitFor(() => expect(on_export).toHaveBeenCalledTimes(filenames.length))
      expect(on_export.mock.calls.map(([called]) => called)).toEqual(
        filenames.map(() => format),
      )
      expect(new Set(on_export.mock.calls.map(([, { filename }]) => filename))).toEqual(
        new Set(filenames),
      )
      if (format === `cif`) expect(on_export.mock.calls[0][1].data).toBe(mock_contents.cif)
      expect(download).not.toHaveBeenCalled()
    },
  )

  test(`3D export buttons are disabled without scene`, () => {
    mount_pane({ structure: simple_structure, scene: undefined })
    expect(get_button(`Download GLB`).disabled).toBe(true)
    expect(get_button(`Download OBJ`).disabled).toBe(true)
  })

  // OBJ writes .obj + .mtl, which one Save As dialog can't name: only its download is blocked
  test(`Save As disables OBJ download with its reason, GLB stays enabled`, async () => {
    vi.stubGlobal(`showSaveFilePicker`, vi.fn())
    mount_pane({ structure: simple_structure, scene: mock_scene })
    expect(get_button(`Download OBJ`).disabled).toBe(false)
    const ask = [...document.querySelectorAll(`input[type="radio"]`)].find(
      (radio) => radio.parentElement?.textContent?.trim() === `Ask each time`,
    )
    if (!(ask instanceof HTMLInputElement)) throw new TypeError(`Save As radio missing`)
    ask.click()
    await tick()
    const obj_btn = get_button(`Download OBJ`)
    expect(obj_btn.disabled).toBe(true)
    expect(obj_btn.title).toBe(`Download OBJ — ${OBJ_SAVE_AS_REASON}`)
    expect(get_button(`Download GLB`).disabled).toBe(false)
  })

  // oxfmt-ignore
  test.each([[false, `Export Structure`], [true, ``]])(`toggle button title when export_pane_open=%s`, (export_pane_open, expected_title) => {
    mount_pane({ export_pane_open })
    expect(doc_query(`.structure-export-toggle`).title).toBe(expected_title)
  })

  const without_abc = simple_structure.sites.map(({ abc: _abc, ...site }) => site)
  const [first_site, ...other_sites] = simple_structure.sites
  const cu_half = [{ element: `Cu` as const, occu: 0.5 }]
  const fe_mixed_valence = [2, 3].map((oxidation_state) => ({
    element: `Fe` as const,
    occu: 0.5,
    oxidation_state,
  }))
  // Each format's eligibility reason disables its download and copy buttons, shown in the
  // title and the aria-describedby hint; the other formats stay enabled. A disordered site
  // XYZ can write (as `occu` lines) adds a note on how other readers show it.
  // oxfmt-ignore
  test.each([
    { name: `no structure`, structure: undefined, disabled: [`JSON`, `XYZ`, `CIF`, `POSCAR`], reason: `No structure loaded` },
    { name: `no lattice`, structure: { sites: without_abc }, disabled: [`CIF`, `POSCAR`], reason: `this structure has no lattice` },
    { name: `non-finite lattice`, structure: { sites: without_abc, lattice: { matrix: [[NaN, 0, 0], [0, 1, 0], [0, 0, 1]] } },
      disabled: [`XYZ`, `CIF`, `POSCAR`], reason: `finite 3x3 lattice matrix` },
    { name: `singular lattice`, structure: { sites: without_abc, lattice: { matrix: [[1, 0, 0], [0, 1, 0], [0, 0, 0]] } },
      disabled: [`CIF`, `POSCAR`], reason: `nonsingular unit cell` },
    { name: `invalid abc`, structure: { ...simple_structure, sites: simple_structure.sites.map((site) => ({ ...site, abc: [NaN, 0, 0] })) },
      disabled: [`CIF`, `POSCAR`], reason: `three finite numeric components` },
    { name: `invalid xyz`, structure: { ...simple_structure, sites: simple_structure.sites.map((site) => ({ ...site, xyz: [NaN, 0, 0] })) },
      disabled: [`XYZ`], reason: `three finite numeric components` },
    // POSCAR holds one fully occupied element per site; CIF, JSON and extXYZ (`occu`) keep it
    { name: `partial occupancy`, structure: { ...simple_structure, sites: [{ ...first_site, species: cu_half }, ...other_sites] },
      disabled: [`POSCAR`], reason: `Site 1 has partial or mixed occupancy`, xyz_note: true },
    { name: `partial occupancy with invalid xyz`, structure: { ...simple_structure, sites: [{ ...first_site, species: cu_half, xyz: [NaN, 0, 0] }, ...other_sites] },
      disabled: [`XYZ`, `POSCAR`], reason: `ite 1` }, // XYZ: `site 1` coordinates, POSCAR: `Site 1` occupancy
    // one element over both oxidation states is one fully occupied site. XYZ writes Fe2+ and
    // Fe3+ a line each while every species is charged (the note), else one Fe line
    { name: `mixed valence`, structure: { ...simple_structure, sites: [{ ...first_site, species: fe_mixed_valence }, ...other_sites] },
      disabled: [] as string[], reason: ``, xyz_note: true },
    { name: `mixed valence beside an uncharged site`, structure: { ...simple_structure, sites: [{ ...first_site, species: fe_mixed_valence }, { ...first_site, species: [{ element: `O`, occu: 1 }] }] },
      disabled: [] as string[], reason: `` },
  ])(`$name disables $disabled`, ({ structure, disabled, reason, xyz_note = false }) => {
    mount_pane({ structure: structure as AnyStructure | undefined })
    expect(document.body.textContent?.includes(`ASE, OVITO and VMD show stacked full atoms`)).toBe(xyz_note)
    for (const label of [`JSON`, `XYZ`, `CIF`, `POSCAR`]) {
      for (const action of [`Download`, `Copy`]) {
        const button = get_button(`${action} ${label}`)
        expect(button.disabled, `${action} ${label}`).toBe(disabled.includes(label))
        if (!disabled.includes(label)) continue
        expect(button.title).toContain(reason)
        const hint_id = button.getAttribute(`aria-describedby`)
        expect(document.querySelector(`[id="${hint_id}"]`)?.textContent).toContain(reason)
      }
    }
  })

  test.each([`Download`, `Copy`])(
    `a throwing serializer on %s is logged, not thrown from the click handler`,
    async (action) => {
      vi.mocked(export_funcs.STRUCT_TEXT_FORMATS.cif.to_str).mockImplementationOnce(() => {
        throw new Error(`serializer exploded`)
      })
      const console_error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
      mount_pane({ structure: simple_structure })
      expect(() => get_button(`${action} CIF`).click()).not.toThrow()
      // a download serializes once its file is open, after the click handler returned
      await vi.waitFor(() =>
        expect(console_error_spy).toHaveBeenCalledWith(
          expect.stringContaining(
            action === `Download`
              ? `Export structure-basename failed`
              : `Failed to copy CIF to clipboard`,
          ),
          expect.any(Error),
        ),
      )
      console_error_spy.mockRestore()
    },
  )

  test(`custom props are applied correctly`, () => {
    mount_pane({
      pane_props: { style: `max-height: 400px`, class: `custom-export-pane` },
      export_pane_open: false,
      toggle_props: { class: `custom-export-toggle` },
    })
    const pane = doc_query(`.export-pane`)
    expect(pane.classList.contains(`custom-export-pane`)).toBe(true)
    expect(pane.style.maxHeight).toBe(`400px`)
    const toggle = doc_query(`.structure-export-toggle`)
    expect(toggle.classList.contains(`custom-export-toggle`)).toBe(true)
  })

  test.each([
    { desc: `explicit dpi`, props: { png_dpi: 200 } },
    { desc: `default dpi (144 = 2x)`, props: {} },
  ])(`PNG export draws the whole viewer with $desc`, async ({ props }) => {
    mount_pane({
      structure: simple_structure,
      wrapper: wrapper_div,
      scene: mock_scene,
      ...props,
    })
    const png_btn = get_button(`PNG`)
    await vi.waitFor(() => expect(png_btn.disabled).toBe(false))
    png_btn.dispatchEvent(new Event(`click`, { bubbles: true }))
    await vi.waitFor(() => {
      // the viewer's root, not its canvas: legends and labels over the scene are in the image
      expect(export_figure).toHaveBeenCalledExactlyOnceWith(wrapper_div, {
        format: `png`,
        dpi: props.png_dpi ?? 144,
        background: undefined,
      })
    })
  })
})

test(`prediction export reports invalid metadata in the pane until the prediction goes`, async () => {
  const prediction = writable<ComponentProps<typeof StructureExportPane>[`prediction`]>({
    input: simple_structure,
    run_id: 1,
    provenance: { model: `test`, version: `1`, units: {}, settings: { invalid: new Map() } },
  })
  const current = fromStore(prediction)
  // a getter, not mount_pane's spread, so the pane sees the prediction change
  mount(StructureExportPane, {
    target: document.body,
    props: {
      export_pane_open: true,
      get prediction() {
        return current.current
      },
    },
  })
  doc_query<HTMLButtonElement>(`button[title="Download Export prediction"]`).click()
  vi.spyOn(console, `error`).mockImplementation(() => {})
  await vi.waitFor(() =>
    expect(doc_query(`[role="alert"]`).textContent).toContain(`provenance.settings.invalid`),
  )
  expect(doc_query(`[role="alert"]`).textContent).toContain(`retry`)
  // clearing it removes the section whose next export would have reset the alert
  prediction.set(undefined)
  await tick()
  expect(document.querySelector(`[role="alert"]`)).toBeNull()
})
