// Trajectory acquisition: `source` as URL / File / bytes, drag-and-drop (OS drags
// carry a File plus a text/plain path to ignore, FilePicker drags a URL), worker parsing with
// progress, superseded loads, run ownership, the HDF5 group picker, errors and the empty state.
import * as parse_worker from '#lib/file-viewer/parse-in-worker.ts'
import type {
  TrajectoryController,
  TrajectoryRun,
  TrajHandlerData,
} from '#lib/trajectory/index.ts'
import { Hdf5GroupSelectionRequiredError } from '#lib/trajectory/parse/h5-utils.ts'
import Trajectory from '#lib/trajectory/Trajectory.svelte'
import { summarize_run } from '#lib/trajectory/run.ts'
import { host_run } from '#lib/trajectory/runs/host.ts'
import { serve_run_over_port, worker_run } from '#lib/trajectory/runs/worker.ts'
import { type ComponentProps, flushSync, mount, tick, unmount } from 'svelte'
import { afterEach, beforeEach, beforeAll, describe, expect, test, vi } from 'vite-plus/test'
import {
  bind_props,
  mock_parse_worker,
  create_drop_event,
  doc_query,
  hdf5_group_option,
  query,
} from '../setup.ts'
import {
  gzip_bytes,
  make_run as make_shared_run,
  MULTI_FRAME_XYZ,
  read_binary_test_file,
} from '../test-fixtures.ts'

import { make_ambiguous_hdf5 } from './fixtures.ts'

beforeEach(mock_parse_worker)

type Props = ComponentProps<typeof Trajectory>
type WorkerParse = (
  ...args: Parameters<typeof parse_worker.parse_in_worker>
) => Promise<TrajectoryRun>

const BLOB_URL = `blob:http://localhost:5173/8a3bf2c4-d1e2-4f5a-9b8c-7d6e5f4a3b2c`
const BLOB_FILENAME = BLOB_URL.split(`/`).at(-1) ?? BLOB_URL
const ASE_FIXTURE = `ase-LiMnO2-chgnet-relax.traj`

const make_run = (filename: string, frame_count = 3): TrajectoryRun =>
  make_shared_run(frame_count, {
    frame_metadata: (frame_idx) => ({ energy: -frame_idx }),
    provenance: { filename, format: `xyz` },
  })

const mounted: ReturnType<typeof mount>[] = []
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component)
  vi.restoreAllMocks()
})

// No spread of `props`: bind_props getters/setters and $state proxies must keep their identity
const mount_viewer = (props: Props = {}): HTMLElement => {
  if (!(`display_mode` in props)) props.display_mode = `structure`
  if (!(`show_controls` in props)) props.show_controls = `never`
  const target = document.createElement(`div`)
  document.body.append(target)
  mounted.push(mount(Trajectory, { target, props }))
  flushSync()
  return target
}
const drop = (target: ParentNode, file: File, text_plain = ``): void => {
  const zone = query(target, `.trajectory`)
  zone.dispatchEvent(create_drop_event(file, { text_plain }))
}

const stub_worker = (implementation: WorkerParse) =>
  vi
    .spyOn(parse_worker, `parse_in_worker`)
    .mockImplementation(async (data, filename, is_base64, options) => ({
      type: `trajectory`,
      filename,
      data: await implementation(data, filename, is_base64, options),
    }))
// Worker stub whose results are released by hand, to order races deliberately
const deferred_worker = () => {
  const pending: {
    filename: string
    signal?: AbortSignal
    options?: Parameters<WorkerParse>[3]
    resolve: (run: TrajectoryRun) => void
  }[] = []
  stub_worker(
    (_data, filename, _is_base64, options) =>
      new Promise<TrajectoryRun>((resolve) => {
        pending.push({ filename, signal: options?.signal, options, resolve })
      }),
  )
  return pending
}
const cancel_button = (target: ParentNode): HTMLButtonElement => {
  const button = [
    ...target.querySelectorAll<HTMLButtonElement>(`.hdf5-group-picker button`),
  ].find((candidate) => candidate.textContent?.trim() === `Cancel`)
  if (!button) throw new Error(`HDF5 picker Cancel button not found`)
  return button
}

describe(`source`, () => {
  test(`file chooser loads once and the task cancel button disposes late results`, async () => {
    const pending = deferred_worker()
    const on_file_load = vi.fn()
    const target = mount_viewer({ on_file_load })
    const input = target.querySelector<HTMLInputElement>(`input[type="file"]`)
    if (!input) throw new Error(`Missing file picker`)
    Object.defineProperty(input, `files`, {
      value: [new File([MULTI_FRAME_XYZ], `picked.xyz`)],
    })
    input.dispatchEvent(new Event(`change`, { bubbles: true }))
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    const loading_status = query(target, `.trajectory-loading [role="status"]`)
    expect(loading_status.textContent?.trim()).toBe(`Loading trajectory...`)
    // the spinner alone signals unknown progress; a bar waits for a value
    expect(target.querySelector(`.trajectory-loading progress`)).toBeNull()
    query<HTMLButtonElement>(target, `.trajectory-loading button`).click()
    await vi.waitFor(() => expect(pending[0].signal?.aborted).toBe(true))
    expect(target.querySelector(`.trajectory-empty-state`)).not.toBeNull()
    const late = make_run(`picked.xyz`)
    const dispose = vi.spyOn(late, `dispose`)
    pending[0].resolve(late)
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
    expect(on_file_load).not.toHaveBeenCalled()
  })

  // open_source read loading_options inside the source effect, so a parent re-render with a
  // fresh but equal options object aborted the running load and never restarted it, while a
  // real option change never reloaded the source
  test(`reloads the source on changed loading_options values, not on a fresh equal object`, async () => {
    const pending = deferred_worker()
    const on_file_load = vi.fn()
    const props = $state<Props>({
      source: new File([MULTI_FRAME_XYZ], `slow.xyz`),
      loading_options: { atom_type_mapping: { 1: `H` } },
      on_file_load,
    })
    mount_viewer(props)
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    props.loading_options = { atom_type_mapping: { 1: `H` } }
    flushSync()
    expect(pending[0].signal?.aborted).toBe(false)
    pending[0].resolve(make_run(`slow.xyz`))
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
    props.loading_options = { atom_type_mapping: { 1: `Li` } }
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    expect(pending[1].options?.load_options?.atom_type_mapping).toEqual({ 1: `Li` })
    pending[1].resolve(make_run(`slow.xyz`))
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledTimes(2))
  })

  const XYZ_FILE = new File([MULTI_FRAME_XYZ], `dropped.xyz`)
  const ASE_BYTES = read_binary_test_file(ASE_FIXTURE)
  // oxfmt-ignore
  test.each([
    [`a blob: URL with a UUID basename`, BLOB_URL, `xyz`,
      { frame_count: 2, total_atoms: 2, filename: BLOB_FILENAME, source_filename: BLOB_FILENAME, source_url: BLOB_URL }],
    [`a File`, XYZ_FILE, `xyz`, { frame_count: 2, filename: `dropped.xyz`, source_filename: `dropped.xyz`, file: XYZ_FILE }],
    // binary payloads rely on the filename for format detection
    [`bytes with a filename`, { data: ASE_BYTES, filename: ASE_FIXTURE }, `ase`,
      { frame_count: 2, total_atoms: 8, filename: ASE_FIXTURE, source_filename: ASE_FIXTURE, file_size: ASE_BYTES.byteLength }],
  ] as const)(`loads %s and reports its identity`, async (_label, source, format, expected) => {
    vi.spyOn(globalThis, `fetch`).mockImplementation(async () => new Response(MULTI_FRAME_XYZ))
    const on_file_load = vi.fn<(data: TrajHandlerData) => void>()
    const on_error = vi.fn()
    const target = mount_viewer({ source, show_controls: `always`, on_file_load, on_error })
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
    const [payload] = on_file_load.mock.calls[0]
    expect(payload).toMatchObject(expected)
    expect(payload.trajectory?.provenance).toMatchObject({ format, filename: expected.filename })
    expect(on_error).not.toHaveBeenCalled()
    expect(target.querySelector(`.spinner`)).toBeNull()
    expect(target.querySelector(`.filename`)?.textContent).toContain(expected.filename)
  })

  // One frame loads like more: a one-frame extXYZ parses as a trajectory (its energy row and
  // format as with two frames), a structure format opens as a one-frame run (a 1-atom POSCAR,
  // whose last lines read like an XYZ frame, included)
  // oxfmt-ignore
  test.each([
    [`one-frame extXYZ`, `fe-ni.extxyz`, [`Fe`, `Ni`], `xyz`, -3.25,
      `2\nLattice="3 0 0 0 3 0 0 0 3" Properties=species:S:1:pos:R:3 energy=-3.25 pbc="T T T"\nFe 0 0 0\nNi 1.5 1.5 1.5\n`],
    [`POSCAR`, `POSCAR`, [`Cu`], undefined, undefined,
      `Cu\n1.0\n3.6 0 0\n0 3.6 0\n0 0 3.6\nCu\n1\nDirect\n0 0 0\n`],
  ])(`loads a %s as a one-frame run`, async (_label, filename, elements, format, energy, text) => {
    const on_file_load = vi.fn<(data: TrajHandlerData) => void>()
    const on_error = vi.fn()
    mount_viewer({ source: new File([text], filename), on_file_load, on_error })
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
    const [{ trajectory, frame_count, total_atoms }] = on_file_load.mock.calls[0]
    if (!trajectory) throw new Error(`no run for ${filename}`)
    expect({ frame_count, total_atoms }).toEqual({ frame_count: 1, total_atoms: elements.length })
    const { provenance, preview, properties } = trajectory
    expect([provenance.filename, provenance.format]).toEqual([filename, format])
    const sites = preview?.structure.sites ?? []
    expect(sites.map(({ species }) => species[0].element)).toEqual(elements)
    await vi.waitFor(() => expect(properties.rows).toHaveLength(1))
    expect(properties.rows[0].properties.energy).toBe(energy)
    expect(on_error).not.toHaveBeenCalled()
  })

  test(`refuses a file that is neither a trajectory nor a structure`, async () => {
    vi.spyOn(console, `error`).mockImplementation(() => {})
    const on_file_load = vi.fn()
    const on_error = vi.fn<(data: TrajHandlerData) => void>()
    mount_viewer({ source: new File([`{"foo": 1}`], `notes.json`), on_file_load, on_error })
    await vi.waitFor(() => expect(on_error).toHaveBeenCalledOnce())
    expect(on_error.mock.calls[0][0].error_msg).toContain(
      `notes.json is json_browser, not a trajectory`,
    )
    expect(on_file_load).not.toHaveBeenCalled()
  })

  // oxfmt-ignore
  test.each([
    [`unparsable blob URL content`, BLOB_URL, () => new Response(`not a trajectory in any format`), { source_filename: BLOB_FILENAME }],
    [`unparsable compressed URL content`, `https://example.com/bad.xyz.gz`,
      () => new Response(`not a trajectory in any format`, { headers: { 'content-encoding': `gzip` } }), { source_filename: `bad.xyz.gz` }],
    [`a failed fetch`, `https://example.com/missing.xyz`, () => new Response(null, { status: 404, statusText: `Not Found` }),
      { error_msg: expect.stringMatching(/^Failed to load trajectory: missing\.xyz: .*HTTP 404 Not Found/), filename: `missing.xyz`, source_filename: `missing.xyz` }],
  ])(`reports source identity for %s`, async (_label, url, make_response, expected) => {
    vi.spyOn(globalThis, `fetch`).mockImplementation(async () => make_response())
    vi.spyOn(console, `error`).mockImplementation(() => {})
    const on_file_load = vi.fn()
    const on_error = vi.fn<(data: TrajHandlerData) => void>()
    mount_viewer({ source: url, on_file_load, on_error })
    await vi.waitFor(() => expect(on_error).toHaveBeenCalledOnce())
    expect(on_error.mock.calls[0][0]).toMatchObject({ ...expected, source_url: url })
    expect(on_file_load).not.toHaveBeenCalled()
    expect(doc_query(`h3`).textContent).toBe(`Error`)
  })

  test.each([``, undefined])(`source %j is no source, not a URL to fetch`, async (source) => {
    // notebook hosts clear a URL trait to "" / null; fetching that resolves to the page itself
    const fetch_spy = vi.spyOn(globalThis, `fetch`)
    const on_error = vi.fn<(data: TrajHandlerData) => void>()
    mount_viewer({ source, on_error })
    await tick()
    expect(fetch_spy).not.toHaveBeenCalled()
    expect(on_error).not.toHaveBeenCalled()
    // the empty-state prompt shows, not the error banner
    expect(doc_query(`h3`).textContent).not.toBe(`Error`)
  })

  // loading_options.atom_type_mapping is how hosts (the anywidget's trait, the VS Code
  // setting) name the bare integer types of a LAMMPS dump; string keys (JSON) must work too
  test.each([
    [{ '1': `Si`, '2': `O` }, [`Si`, `O`, `O`]],
    [undefined, [`H`, `He`, `He`]],
  ] as const)(
    `LAMMPS source with atom_type_mapping %o`,
    async (atom_type_mapping, elements) => {
      const dump = `ITEM: TIMESTEP\n0\nITEM: NUMBER OF ATOMS\n3\nITEM: BOX BOUNDS pp pp pp\n0 5\n0 5\n0 5
ITEM: ATOMS id type x y z\n1 1 0 0 0\n2 2 1 1 1\n3 2 2 2 2`
      const on_file_load = vi.fn<(data: TrajHandlerData) => void>()
      mount_viewer({
        source: new File([dump], `dump.lammpstrj`),
        loading_options: { atom_type_mapping },
        on_file_load,
      })
      await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
      const run = on_file_load.mock.calls[0][0].trajectory
      expect(run?.preview.structure.sites.map((site) => site.species[0].element)).toEqual(
        elements,
      )
      expect(run?.warnings).toHaveLength(atom_type_mapping ? 0 : 1)
    },
  )

  // the sniff of a transferred (detached) ArrayBuffer or an unreadable Blob must not mask the error
  test.each([
    [`transferred buffer`, new ArrayBuffer(8), `relax.traj`],
    [`unreadable Blob`, new Blob([`garbage`]), `run.xyz`],
  ])(`a parse error with a %s payload keeps its message`, async (_label, data, filename) => {
    stub_worker((input) => {
      if (input instanceof ArrayBuffer) structuredClone(input, { transfer: [input] })
      else if (input instanceof Blob) {
        const unreadable = new Blob()
        vi.spyOn(unreadable, `text`).mockRejectedValue(new Error(`NotReadableError`))
        vi.spyOn(input, `slice`).mockReturnValue(unreadable)
      }
      return Promise.reject(new Error(`unreadable frame table`))
    })
    const on_error = vi.fn<(data: TrajHandlerData) => void>()
    mount_viewer({ source: { data, filename }, on_error })
    await vi.waitFor(() => expect(on_error).toHaveBeenCalledOnce())
    expect(on_error.mock.calls[0][0].error_msg).toContain(`unreadable frame table`)
  })

  test(`parse errors render TrajectoryError with the on_error payload and dismiss`, async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]).buffer
    const on_error = vi.fn<(data: TrajHandlerData) => void>()
    const target = mount_viewer({ source: { data: bytes, filename: `mystery.bin` }, on_error })
    await vi.waitFor(() => expect(on_error).toHaveBeenCalledOnce())
    expect(on_error.mock.calls[0][0]).toMatchObject({
      error_msg: `Binary format not supported: mystery.bin`,
      filename: `mystery.bin`,
      file_size: 4,
      source_filename: `mystery.bin`,
    })
    expect(doc_query(`h3`).textContent).toBe(`Error`)
    expect(doc_query(`p`).textContent).toContain(`Binary format not supported: mystery.bin`)
    expect(target.querySelector(`.trajectory-empty-state`)).toBeNull()
    doc_query<HTMLButtonElement>(`button`).click()
    await tick()
    expect(target.querySelector(`h3`)?.textContent).toBe(`Load Trajectory`)
    expect(target.querySelector(`.trajectory-empty-state`)).not.toBeNull()
  })

  test.each([0, 42.4])(
    `replacement loading pauses playback and shows %s% progress until the run arrives`,
    async (current) => {
      const on_controller = vi.fn<(controller: TrajectoryController | null) => void>()
      let release: ((run: TrajectoryRun) => void) | undefined
      stub_worker(
        (_data, filename, _is_base64, options) =>
          new Promise<TrajectoryRun>((resolve) => {
            options?.on_progress?.({ current, total: 100, stage: `Indexing frames` })
            release = () => resolve(make_run(filename))
          }),
      )
      const target = mount_viewer({
        spinner_props: { title: `Parsing in a worker` },
        trajectory: make_run(`previous.xyz`),
        on_controller,
      })
      drop(target, new File([MULTI_FRAME_XYZ], `big.xyz`))
      // the label names the stage; the bar carries the percentage, so it isn't re-announced
      await vi.waitFor(() =>
        expect(doc_query(`.trajectory-loading [role="status"]`).textContent?.trim()).toBe(
          `Indexing frames`,
        ),
      )
      const controller = on_controller.mock.calls.at(-1)?.[0]
      expect(controller?.state().total_frames).toBe(0)
      expect(doc_query<HTMLProgressElement>(`progress`).value).toBe(current)
      // a visible percentage beside the bar, kept out of the live region
      const percent = document.querySelector(`.trajectory-loading span[aria-hidden="true"]`)
      expect(percent?.textContent?.trim() ?? null).toBe(current > 0 ? `42%` : null)
      expect(percent?.closest(`[aria-live]`) ?? null).toBeNull()
      // known progress replaces the spinner with the bar
      expect(document.querySelector(`.trajectory-loading .spinner`)).toBeNull()
      if (!release) throw new Error(`worker stub never ran`)
      release(make_run(`big.xyz`))
      await vi.waitFor(() => expect(target.querySelector(`.trajectory-loading`)).toBeNull())
      expect(controller?.state().total_frames).toBe(3)
    },
  )

  test.each([`a source change`, `a drop`])(
    `%s aborts the in-flight load and disposes its late result`,
    async (trigger) => {
      const pending = deferred_worker()
      const on_file_load = vi.fn<(data: TrajHandlerData) => void>()
      const props = $state<Props>({
        source: new File([MULTI_FRAME_XYZ], `first.xyz`),
        trajectory: undefined,
        on_file_load,
      })
      const target = mount_viewer(props)
      await vi.waitFor(() => expect(pending).toHaveLength(1))
      expect(pending[0].signal?.aborted).toBe(false)

      const replacement = new File([MULTI_FRAME_XYZ], `second.xyz`)
      if (trigger === `a drop`) drop(target, replacement)
      else props.source = replacement
      await vi.waitFor(() => expect(pending).toHaveLength(2))
      expect(pending[0].signal?.aborted).toBe(true)
      expect(pending[0].signal?.reason).toMatchObject({ name: `AbortError` })
      expect(target.querySelector(`.spinner`)).not.toBeNull()

      const second = make_run(`second.xyz`)
      const second_dispose = vi.spyOn(second, `dispose`)
      pending[1].resolve(second)
      await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
      expect(props.trajectory?.provenance.filename).toBe(`second.xyz`)

      // The stale result is disposed on arrival and never shown
      const first = make_run(`first.xyz`)
      const first_dispose = vi.spyOn(first, `dispose`)
      pending[0].resolve(first)
      await vi.waitFor(() => expect(first_dispose).toHaveBeenCalledOnce())
      expect(on_file_load).toHaveBeenCalledOnce()
      expect(props.trajectory?.provenance.filename).toBe(`second.xyz`)
      expect(second_dispose).not.toHaveBeenCalled()
    },
  )
})

describe(`run ownership`, () => {
  test(`caller-supplied trajectories are shown and never disposed, replaced or unmounted`, async () => {
    const runs = [make_run(`mine.xyz`), make_run(`yours.xyz`)]
    const disposes = runs.map((run) => vi.spyOn(run, `dispose`))
    const props = $state<Props>({ trajectory: runs[0], show_controls: `always` })
    const target = mount_viewer(props)
    expect(target.querySelector(`.filename`)?.textContent).toContain(`mine.xyz`)
    expect(target.querySelector(`.trajectory-empty-state`)).toBeNull()
    props.trajectory = runs[1]
    await tick()
    for (const component of mounted.splice(0)) await unmount(component)
    for (const dispose of disposes) expect(dispose).not.toHaveBeenCalled()
  })

  test(`a run opened here stays live while shown and is disposed on unmount`, async () => {
    const on_file_load = vi.fn<(data: TrajHandlerData) => void>()
    // `trajectory` deliberately unbound: the viewer owns the run outright
    const source = new File([MULTI_FRAME_XYZ], `owned.xyz`)
    const target = mount_viewer({ source, show_controls: `always`, on_file_load })
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
    const run = on_file_load.mock.calls[0][0].trajectory
    if (!run) throw new Error(`on_file_load carried no run`)
    const dispose = vi.spyOn(run, `dispose`)
    await tick()
    // stepping reads frame 1 from the run, which would surface an error if it were disposed
    target.querySelector<HTMLButtonElement>(`[aria-label="Next step"]`)?.click()
    await tick()
    expect(target.querySelector(`.status-message.error`)).toBeNull()
    expect(doc_query<HTMLInputElement>(`.step-input`).value).toBe(`2`) // 1-based display
    for (const component of mounted.splice(0)) await unmount(component)
    expect(dispose).toHaveBeenCalledOnce()
  })

  test(`a replaced run is disposed only after the new one is adopted`, async () => {
    const state: { trajectory: TrajectoryRun | undefined } = { trajectory: undefined }
    const on_file_load = vi.fn<(data: TrajHandlerData) => void>()
    const target = mount_viewer(
      bind_props({ source: new File([MULTI_FRAME_XYZ], `first.xyz`), on_file_load }, state),
    )
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
    const first = state.trajectory
    if (!first) throw new Error(`first run not adopted`)
    const shown_at_dispose: (string | undefined)[] = []
    vi.spyOn(first, `dispose`).mockImplementation(() => {
      shown_at_dispose.push(state.trajectory?.provenance.filename)
    })

    drop(target, new File([MULTI_FRAME_XYZ], `second.xyz`))
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledTimes(2))
    expect(state.trajectory?.provenance.filename).toBe(`second.xyz`)
    expect(shown_at_dispose).toEqual([`second.xyz`])
  })

  test(`a caller swapping in its own run through bind:trajectory releases the owned one`, async () => {
    const on_file_load = vi.fn<(data: TrajHandlerData) => void>()
    const props = $state<Props>({
      source: new File([MULTI_FRAME_XYZ], `owned.xyz`),
      trajectory: undefined,
      on_file_load,
    })
    const target = mount_viewer(props)
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
    const owned = on_file_load.mock.calls[0][0].trajectory
    if (!owned) throw new Error(`on_file_load carried no run`)
    const owned_dispose = vi.spyOn(owned, `dispose`)
    const mine = make_run(`mine.xyz`)
    const mine_dispose = vi.spyOn(mine, `dispose`)
    props.trajectory = mine
    await tick()
    expect(owned_dispose).toHaveBeenCalledOnce()
    expect(target.querySelector(`.trajectory`)).not.toBeNull()
    for (const component of mounted.splice(0)) await unmount(component)
    expect(mine_dispose).not.toHaveBeenCalled()
  })
})

describe(`drops`, () => {
  test.each([`test.xyz`, `test.xyz.gz`])(
    `loads %s with stable source identity`,
    async (source_filename) => {
      const on_file_load = vi.fn<(data: TrajHandlerData) => void>()
      const on_error = vi.fn()
      const content = source_filename.endsWith(`.gz`)
        ? await gzip_bytes(MULTI_FRAME_XYZ)
        : MULTI_FRAME_XYZ
      const target = mount_viewer({ on_file_load, on_error })
      // IDE/file-manager drags also set text/plain to the source path
      drop(target, new File([content], source_filename), `/home/user/${source_filename}`)
      await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
      expect(on_file_load.mock.calls[0][0]).toMatchObject({
        frame_count: 2,
        filename: `test.xyz`,
        source_filename,
      })
      expect(on_error).not.toHaveBeenCalled()
    },
  )

  test(`reports corrupt compressed files with stable source identity`, async () => {
    const on_error = vi.fn<(data: TrajHandlerData) => void>()
    const target = mount_viewer({ on_error })
    drop(target, new File([`not gzip data`], `broken.xyz.gz`))
    await vi.waitFor(() =>
      expect(on_error).toHaveBeenCalledWith(
        expect.objectContaining({
          error_msg: expect.stringContaining(`broken.xyz.gz: Failed to decompress gzip file`),
        }),
      ),
    )
    expect(doc_query(`p`).textContent).toContain(`broken.xyz.gz`)
  })

  test(`allow_file_drop=false ignores drops`, async () => {
    const on_file_load = vi.fn()
    const on_error = vi.fn()
    const target = mount_viewer({ allow_file_drop: false, on_file_load, on_error })
    drop(target, new File([MULTI_FRAME_XYZ], `ignored.xyz`))
    await tick()
    await tick()
    expect(target.querySelector(`.trajectory-empty-state`)).not.toBeNull()
    expect(target.querySelector(`.spinner`)).toBeNull()
    expect(on_file_load).not.toHaveBeenCalled()
    expect(on_error).not.toHaveBeenCalled()
  })
})

// Each group choice mounts the full <Trajectory> viewer (~0.4 s cold for the first 3D mount
// in a worker, 5-10x that under CPU contention) and the first test does so three times.
// Parsing a group itself takes ~5 ms.
describe(`HDF5 group picker`, () => {
  // Writing the fixture loads and initialises h5wasm (the same instance the passthrough
  // parse then reuses). That WASM compile is the one slow step here: ~0.7 s alone, several
  // seconds under CPU contention, so it runs once up front under its own timeout instead
  // of inside the first test's budget.
  let ambiguous_bytes: ArrayBuffer
  beforeAll(async () => {
    ambiguous_bytes = await make_ambiguous_hdf5()
  }, 60_000)

  const drop_ambiguous = async (props: Props = {}) => {
    const on_file_load = vi.fn<(data: TrajHandlerData) => void>()
    const on_error = vi.fn<(data: TrajHandlerData) => void>()
    const target = mount_viewer({ on_file_load, on_error, ...props })
    drop(target, new File([ambiguous_bytes], `ambiguous.h5`))
    await vi.waitFor(() =>
      expect(target.querySelectorAll(`button[data-hdf5-group]`)).toHaveLength(8),
    )
    return { target, on_file_load, on_error }
  }

  test(`an ambiguous file opens the picker; a choice loads that group`, async () => {
    const on_controller = vi.fn<(controller: TrajectoryController | null) => void>()
    const { target, on_file_load, on_error } = await drop_ambiguous({
      show_controls: `always`,
      on_controller,
    })
    const picker = doc_query(`.hdf5-group-picker`)
    expect(picker.getAttribute(`role`)).toBe(`dialog`)
    // an inline panel, not an overlay: nothing else on the page is inert while it shows
    expect(picker.hasAttribute(`aria-modal`)).toBe(false)
    expect(picker.textContent).toContain(`ambiguous.h5`)
    expect(
      [...target.querySelectorAll(`.hdf5-path-trunk`)].map((trunk) => trunk.textContent),
    ).toEqual([`/molecules/h2o/replicas`, `/molecules/nh3/replicas`])
    expect(
      [...target.querySelectorAll(`.hdf5-path-group`)].map((group) =>
        [...group.querySelectorAll(`button[data-hdf5-group]`)].map(
          (option) => option.textContent,
        ),
      ),
    ).toEqual([
      [`0`, `1`, `2`, `10`],
      [`0`, `1`, `2`, `10`],
    ])
    expect(target.querySelector(`.spinner`)).toBeNull()

    hdf5_group_option(target, `/molecules/nh3/replicas/0`).click()
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
    expect(target.querySelector(`button[data-hdf5-group]`)).toBeNull()
    const run = on_file_load.mock.calls[0][0].trajectory
    const controller = on_controller.mock.calls.at(-1)?.[0]
    expect(controller?.state().total_frames).toBeGreaterThan(0)
    expect(controller?.state().total_frames).toBe(run?.frame_count)
    expect(run?.provenance).toMatchObject({
      filename: `ambiguous.h5`,
      hdf5_group: `/molecules/nh3/replicas/0`,
    })
    expect(run?.preview.structure.sites[0]).toMatchObject({
      xyz: [9, 0, 0],
      species: [{ element: `H` }],
    })
    expect(on_error).not.toHaveBeenCalled()

    // The back button reopens the picker over the loaded run; Cancel returns to it
    doc_query<HTMLButtonElement>(`[data-hdf5-group-picker-back]`).click()
    await tick()
    expect(target.querySelectorAll(`button[data-hdf5-group]`)).toHaveLength(8)
    expect(controller?.state().total_frames).toBe(0)
    cancel_button(target).click()
    await tick()
    expect(target.querySelector(`button[data-hdf5-group]`)).toBeNull()
    expect(target.querySelector(`.filename`)?.textContent).toContain(`ambiguous.h5`)
    expect(controller?.state().total_frames).toBe(run?.frame_count)

    // Picking another group swaps the run and disposes the previous one
    const first_dispose = run ? vi.spyOn(run, `dispose`) : undefined
    doc_query<HTMLButtonElement>(`[data-hdf5-group-picker-back]`).click()
    await tick()
    hdf5_group_option(target, `/molecules/h2o/replicas/10`).click()
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledTimes(2))
    expect(on_file_load.mock.calls[1][0].trajectory?.provenance.hdf5_group).toBe(
      `/molecules/h2o/replicas/10`,
    )
    expect(first_dispose).toHaveBeenCalledOnce()
  })

  // Picking a group re-parses the payload already in hand: re-fetching (and re-inflating) a
  // multi-GB HDF5 just to read a different group would double the wait
  test(`a group pick reuses the fetched payload instead of downloading again`, async () => {
    const grid_z = await new Response(
      new Blob([ambiguous_bytes]).stream().pipeThrough(new CompressionStream(`gzip`)),
    ).arrayBuffer()
    const fetch_spy = vi
      .spyOn(globalThis, `fetch`)
      .mockImplementation(() => Promise.resolve(new Response(grid_z)))
    const on_file_load = vi.fn<(data: TrajHandlerData) => void>()
    const target = mount_viewer({
      source: `https://example.com/ambiguous.h5.gz`,
      on_file_load,
    })
    await vi.waitFor(() =>
      expect(target.querySelectorAll(`button[data-hdf5-group]`)).toHaveLength(8),
    )
    expect(fetch_spy).toHaveBeenCalledOnce()

    hdf5_group_option(target, `/molecules/nh3/replicas/0`).click()
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
    expect(fetch_spy).toHaveBeenCalledOnce()
    expect(on_file_load.mock.calls[0][0].trajectory?.provenance).toMatchObject({
      hdf5_group: `/molecules/nh3/replicas/0`,
    })
  })

  test(`Cancel without a loaded run returns to the empty state`, async () => {
    const { target, on_file_load } = await drop_ambiguous()
    cancel_button(target).click()
    await tick()
    expect(target.querySelector(`.trajectory-empty-state`)).not.toBeNull()
    expect(target.querySelector(`[data-hdf5-group-picker-back]`)).toBeNull()
    expect(on_file_load).not.toHaveBeenCalled()
  })

  test(`replaces a pending HDF5 group selection with a new drop`, async () => {
    const { target, on_file_load, on_error } = await drop_ambiguous()
    drop(target, new File([MULTI_FRAME_XYZ], `replacement.xyz`))
    await vi.waitFor(() =>
      expect(on_file_load).toHaveBeenCalledWith(
        expect.objectContaining({ filename: `replacement.xyz`, frame_count: 2 }),
      ),
    )
    expect(target.querySelector(`button[data-hdf5-group]`)).toBeNull()
    expect(target.querySelector(`[data-hdf5-group-picker-back]`)).toBeNull()
    expect(on_error).not.toHaveBeenCalled()
  })

  test(`a failing group choice shows the error inside the picker and keeps the shown run`, async () => {
    const run_0 = make_run(`groups.h5`)
    const run_0_dispose = vi.spyOn(run_0, `dispose`)
    stub_worker(
      async (
        _data,
        _filename,
        _is_base64,
        { load_options }: Parameters<WorkerParse>[3] = {},
      ) => {
        if (!load_options?.hdf5_group_path) {
          throw new Hdf5GroupSelectionRequiredError([`/run/0`, `/run/1`])
        }
        if (load_options.hdf5_group_path === `/run/1`) throw new Error(`broken group /run/1`)
        return run_0
      },
    )
    const on_file_load = vi.fn<(data: TrajHandlerData) => void>()
    const on_error = vi.fn<(data: TrajHandlerData) => void>()
    const target = mount_viewer({ show_controls: `always`, on_file_load, on_error })
    drop(target, new File([new Uint8Array(8)], `groups.h5`))
    await vi.waitFor(() =>
      expect(hdf5_group_option(target, `/run/0`)).toBeInstanceOf(HTMLElement),
    )
    expect(doc_query(`.hdf5-path-trunk`).textContent).toBe(`/run`)

    hdf5_group_option(target, `/run/1`).click()
    await vi.waitFor(() =>
      expect(
        target.querySelector(`.hdf5-group-picker .status-message.error`)?.textContent,
      ).toContain(`broken group /run/1`),
    )
    expect(target.querySelectorAll(`button[data-hdf5-group]`)).toHaveLength(2)
    expect(on_error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        error_msg: `Failed to parse trajectory: groups.h5: broken group /run/1`,
        filename: `groups.h5`,
      }),
    )

    hdf5_group_option(target, `/run/0`).click()
    await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
    expect(target.querySelector(`.status-message.error`)).toBeNull()
    expect(target.querySelector(`.filename`)?.textContent).toContain(`groups.h5`)

    // Failing again from the back button leaves the loaded run in place
    doc_query<HTMLButtonElement>(`[data-hdf5-group-picker-back]`).click()
    await tick()
    hdf5_group_option(target, `/run/1`).click()
    await vi.waitFor(() =>
      expect(target.querySelector(`.hdf5-group-picker .status-message.error`)).not.toBeNull(),
    )
    cancel_button(target).click()
    await tick()
    expect(target.querySelector(`.status-message.error`)).toBeNull()
    expect(target.querySelector(`.filename`)?.textContent).toContain(`groups.h5`)
    expect(target.querySelector(`[data-hdf5-group-picker-back]`)).not.toBeNull()
    expect(run_0_dispose).not.toHaveBeenCalled()
    expect(on_file_load).toHaveBeenCalledOnce()
  })
})

describe(`bindable re-exposure`, () => {
  test.each([`memory`, `worker`, `host`])(
    `current_step_idx, display_mode, active_pane and trajectory round-trip (%s)`,
    async (kind) => {
      const backing = make_run(`bound.xyz`, 2)
      const summary = summarize_run(backing)
      const run =
        kind === `worker`
          ? worker_run(serve_run_over_port(backing), summary)
          : kind === `host`
            ? host_run(
                summary,
                async (frame_idx) => backing.read_frame(frame_idx),
                () => backing.dispose(),
              )
            : backing
      stub_worker(async () => run)
      const on_file_load = vi.fn<(data: TrajHandlerData) => void>()
      const props = $state<Props>({
        source: new File([MULTI_FRAME_XYZ], `bound.xyz`),
        trajectory: undefined,
        current_step_idx: 0,
        display_mode: `structure`,
        active_pane: null,
        show_controls: `always`,
        on_file_load,
      })
      const target = mount_viewer(props)
      await vi.waitFor(() => expect(on_file_load).toHaveBeenCalledOnce())
      expect(props.trajectory?.provenance.filename).toBe(`bound.xyz`)
      expect(props.trajectory?.frame_count).toBe(2)
      // Binding a run must not turn its immutable preview into millions of reactive fields.
      const opened_run = on_file_load.mock.calls[0][0].trajectory
      expect(props.trajectory?.preview).toBe(opened_run?.preview)
      expect(props.trajectory?.preview.structure.sites[0]).toBe(
        opened_run?.preview.structure.sites[0],
      )

      props.current_step_idx = 1
      await tick()
      expect(doc_query<HTMLInputElement>(`.step-input`).value).toBe(`2`)
      target.querySelector<HTMLButtonElement>(`[aria-label="Previous step"]`)?.click()
      await tick()
      expect(props.current_step_idx).toBe(0)

      props.display_mode = `plot`
      await tick()
      expect(target.querySelector(`.structure`)).toBeNull()

      doc_query<HTMLButtonElement>(`.trajectory-info-toggle`).click()
      await tick()
      expect(props.active_pane).toBe(`info`)
      props.active_pane = null
      await tick()
      expect(target.querySelector(`.viewer-pane-open`)).toBeNull()
    },
  )
})
