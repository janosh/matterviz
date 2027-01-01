// oxlint-disable-next-line eslint-plugin-import/no-unassigned-import -- side-effect only
import '#lib/app.css'
// oxlint-disable-next-line eslint-plugin-import/no-unassigned-import -- side-effect only
import './vscode-theme.css'
import { host } from '#lib/host.ts'
import { legend_mode_to_prop } from '#lib/plot/core/utils/series-visibility.ts'
import {
  merge,
  build_structure_props_from_settings as structure_props,
} from '#lib/settings.ts'
import type { DefaultSettings } from '#lib/settings.ts'
import { set_download_handler, type DownloadData } from 'svelte-widgets/browser'
import { set_moyo_wasm_source } from '#lib/symmetry/index.ts'
import { apply_theme_to_dom, is_valid_theme_name } from '#lib/theme/index.ts'
import type {
  TrajectoryController,
  TrajectoryRun,
  TrajHandlerData,
} from '#lib/trajectory/index.ts'
import type { VaspoutElectronicData } from '#lib/trajectory/parse/vaspout-electronic.ts'
import Trajectory from '#lib/trajectory/Trajectory.svelte'
import { mount, unmount } from 'svelte'
import { create_prepare_pool } from '#lib/trajectory/prepare-pool.ts'
import type { DosData } from '#lib/spectral/index.ts'
import { lazy_module } from '#lib/utils.ts'
import { AlertCircle } from 'svelte-widgets/icons'
import { can_create_worker } from 'svelte-widgets/worker-client'
import { tooltip } from 'svelte-widgets/attachments'
import {
  get_vscode_api,
  host_prepare_transfers,
  telemetry,
  use_host_preparation,
} from './host-bridge.ts'
import type {
  FileChangeMessage,
  FileData,
  HostToWebviewMessage,
  SettingsChangedMessage,
} from './host-protocol.ts'
import { TYPE_LABELS } from './types.ts'
import { load_viewer, mount_viewer, spectral, VIEWER_COMMON_PROPS } from './mount-viewer.ts'
import type { ParseResult, TrajectoryLoadOptions } from './parse.ts'
import { MaterialOpenError, open_material, type OpenedMaterial } from './open.ts'
import { escape_html, is_plain_object, to_error } from 'svelte-widgets/utils'

export type MatterVizApp = ReturnType<typeof mount>

// Host-provided options for create_display. Only the trajectory branch consumes
// them (viewer position restore across reloads); other result types ignore them.
interface DisplayOptions {
  // Initial frame to show. Out-of-range values (e.g. Number.MAX_SAFE_INTEGER)
  // are clamped by the Trajectory component to the last frame.
  initial_step_idx?: number
  // Reports every step change with the new index and the trajectory's frame count.
  on_step_change?: (step_idx: number, total_frames: number) => void
  // Exposes stable imperative navigation without reaching into component DOM.
  on_trajectory_controller?: (controller: TrajectoryController | null) => void
}

// The host's bootstrap script inlines `window.matterviz_data = ...` and calls the two
// lifecycle functions this module installs below (matterviz_data is declared in host-protocol.ts)
declare global {
  var initializeMatterViz: (() => Promise<MatterVizApp | null>) | undefined
  var cleanupMatterViz: (() => Promise<void>) | undefined
}

// host-bridge.ts owns the single acquireVsCodeApi() call; VS Code throws on a
// second one.
const vscode_api = get_vscode_api()
// Host-served frames are decoded and get their bonds, polyhedra and vector geometry in a few
// workers, sparing the main thread for rendering (worker-parsed runs prepare next to their
// decoder instead)
use_host_preparation(() =>
  can_create_worker()
    ? create_prepare_pool({
        create_worker: () =>
          new Worker(new URL(`./host-prepare-worker.js`, import.meta.url), { type: `module` }),
        transfers: host_prepare_transfers,
        on_timing: telemetry.prepared,
      })
    : undefined,
)

// This entry's viewer fills a VS Code tab or JupyterLab document: no page to scroll, so every
// wheel zooms instead of waiting for a click (see WheelZoomGate)
host.wheel_zoom = `always`

// VS Code serves the bundle from a resource origin (https://*.vscode-cdn.net) that differs
// from the webview document's origin. Webview resources are served by a service worker that
// only intercepts the document's own requests, so a worker can neither be constructed from
// that origin nor import() from it: Chromium resolves the fake host over DNS and hangs ~20 s
// (#451). The document itself can fetch() the script, so cross-origin workers start from a
// blob URL of the fetched script (the webview CSP allows `worker-src blob:`). That only works
// for self-contained scripts, which is why the VS Code build disables code splitting in
// workers. Same-origin and blob URLs (desktop hosts, the docs site) construct as-is.
// Fetched once per script; the blob URLs live as long as the webview.
const worker_blob_urls = new Map<string, Promise<string>>()
const worker_blob_url = (href: string): Promise<string> => {
  const cached = worker_blob_urls.get(href)
  if (cached) return cached
  const blob_url = fetch(href).then(async (response) => {
    if (!response.ok)
      throw new Error(`Fetching worker script ${href} failed: HTTP ${response.status}`)
    const script = new Blob([await response.arrayBuffer()], { type: `text/javascript` })
    return URL.createObjectURL(script)
  })
  // The next worker retries a failed fetch instead of inheriting its error
  blob_url.catch(() => worker_blob_urls.delete(href))
  worker_blob_urls.set(href, blob_url)
  return blob_url
}

// Stands in for a Worker while its script is fetched, since the constructor must return
// synchronously: queues posts until the real worker starts, then re-dispatches its events as
// copies (an event that is being dispatched cannot be dispatched again).
class FetchedScriptWorker extends EventTarget implements Worker {
  onmessage: Worker[`onmessage`] = null
  onmessageerror: Worker[`onmessageerror`] = null
  onerror: Worker[`onerror`] = null
  #worker: Worker | null = null
  #queue: [unknown, StructuredSerializeOptions | undefined][] = []
  #terminated = false

  constructor(NativeWorker: typeof Worker, href: string, options?: WorkerOptions) {
    super()
    worker_blob_url(href)
      .then((blob_url) => {
        if (this.#terminated) return
        const worker = new NativeWorker(blob_url, options)
        for (const type of [`message`, `messageerror`] as const) {
          worker.addEventListener(type, ({ data, ports }) => {
            const event = new MessageEvent(type, { data, ports: [...ports] })
            this.dispatchEvent(event)
            this[`on${type}`]?.(event)
          })
        }
        worker.addEventListener(`error`, (event) => {
          if (this.#dispatch_error(event)) event.preventDefault()
        })
        for (const [message, post_options] of this.#queue)
          worker.postMessage(message, post_options)
        this.#queue = []
        this.#worker = worker
      })
      .catch((error: unknown) => {
        if (this.#terminated) return
        this.#dispatch_error(
          new ErrorEvent(`error`, { message: to_error(error).message, error }),
        )
      })
  }

  // Returns whether a listener called preventDefault()
  #dispatch_error({ message, filename, lineno, colno, error }: ErrorEvent): boolean {
    const event = new ErrorEvent(`error`, {
      message,
      filename,
      lineno,
      colno,
      error,
      cancelable: true,
    })
    this.dispatchEvent(event)
    this.onerror?.(event)
    return event.defaultPrevented
  }

  postMessage(message: unknown, options?: StructuredSerializeOptions | Transferable[]): void {
    if (this.#terminated) return
    const post_options = Array.isArray(options) ? { transfer: options } : options
    if (this.#worker) this.#worker.postMessage(message, post_options)
    else this.#queue.push([message, post_options])
  }

  terminate(): void {
    this.#terminated = true
    this.#queue = []
    this.#worker?.terminate()
  }
}

const install_fetched_worker_scripts = (): void => {
  if (typeof Worker === `undefined`) return
  globalThis.Worker = new Proxy(Worker, {
    construct: (NativeWorker, [script_url, options]: [string | URL, WorkerOptions?]) => {
      const href = String(script_url)
      return /^https?:/i.test(href) && new URL(href).origin !== globalThis.location.origin
        ? new FetchedScriptWorker(NativeWorker, href, options)
        : new NativeWorker(script_url, options)
    },
  })
}
if (vscode_api) install_fetched_worker_scripts()
// Display state, with the invariant current_result ⇒ current_app ⇒ current_file:
// - current_file: the file the host last asked to show (bootstrap payload or a fileUpdated
//   body); null after fileDeleted/cleanup
// - current_result: its parsed form, kept so a host settings change remounts with the new
//   defaults instead of re-parsing (or the host re-reading the file from disk). Null from the
//   moment a new file or remount is requested until its mount succeeds, so after a failed parse
//   or mount a settings change re-parses current_file instead (the new defaults may be exactly
//   what the parse needed)
// - current_app: the mounted component; outlives current_result after a failed reload so the
//   previous file stays on screen
let current_app: MatterVizApp | null = null
let current_result: OpenedMaterial | null = null
let current_file: FileData | null = null
// Bumped on init, cleanup and every host file change; in-flight work captures the value it
// started under and bails once superseded (a stale parse, a remount after cleanup, ...)
let generation = 0
// Host messages are handled one at a time so a settings remount never races a reload
let work_queue: Promise<void> = Promise.resolve()
let active_parse_controller: AbortController | null = null
// Removed on cleanup so no host message reaches a torn-down viewer
let message_listener: AbortController | null = null
const replace_parse_controller = (): AbortController => {
  active_parse_controller?.abort()
  return (active_parse_controller = new AbortController())
}
const is_current = (gen: number): boolean => gen === generation
const get_container = (): HTMLElement | null =>
  document.querySelector<HTMLElement>(`#matterviz-app`)
// Tell the host (VS Code shows `error` as a toast and logs `info` to its output channel); a
// no-op outside a host
const post_to_host = (command: `info` | `error`, text: string): void => {
  vscode_api?.postMessage({ command, text })
}

// Route svelte-widgets' `download` (and every downloads export) through the host's save dialog;
// returns the disposer that restores browser downloads
export const setup_vscode_download = (): (() => void) | undefined => {
  if (!vscode_api) return undefined
  const download = (data: DownloadData, filename: string): void => {
    if (!filename?.trim()) {
      console.error(`Invalid filename provided to download`)
      return
    }
    const send_message = (content: string | ArrayBuffer) =>
      vscode_api.postMessage({ command: `saveAs`, content, filename })
    try {
      if (typeof data === `string`) {
        send_message(data)
      } else {
        // The shared `download` contract admits a Blob, an ArrayBuffer or a view (the STL and
        // GLB scene exports pass the latter two): a Blob over any of them yields its own bytes
        new Blob([data]).arrayBuffer().then(send_message, () => {
          console.error(`Failed to read binary data for download`)
          post_to_host(`error`, `Failed to read binary data for download`)
        })
      }
    } catch (error) {
      console.error(`VSCode download failed:`, error)
      post_to_host(`error`, `Download failed: ${error}`)
    }
  }
  return set_download_handler(download)
}

// Runs behind mounted trajectory displays: a worker-served run holds a worker and a port, a
// host-served one a message listener, so unmounting the display must dispose it too
const display_disposers = new WeakMap<MatterVizApp, () => void>()

export const unmount_display = async (app: MatterVizApp): Promise<void> => {
  display_disposers.get(app)?.()
  display_disposers.delete(app)
  await unmount(app)
}

// Unmount the existing component before replacement to prevent memory leaks.
async function unmount_current_app(): Promise<void> {
  const app = current_app
  current_app = null
  current_result = null
  if (app) await unmount_display(app)
}

const mount_result = (container: HTMLElement, result: OpenedMaterial): void => {
  try {
    current_app = create_display(container, result)
    current_result = result
  } catch (error) {
    result.dispose()
    throw error
  }
}

// Run `task` after the queued host work, unless the viewer moved on in the meantime; a
// failure is reported to the host under `failure_label`
const enqueue = (gen: number, task: () => Promise<void>, failure_label: string): void => {
  work_queue = work_queue
    .then(() => (is_current(gen) ? task() : undefined))
    .catch((error: unknown) => {
      if (!is_current(gen)) return
      console.error(`${failure_label}:`, error)
      post_to_host(`error`, `${failure_label}: ${error}`)
    })
}

// Parse `file_data` and show it: the bootstrap render, host file reloads and the
// settings-change retry all go through here. On failure the previous display (if any) stays
// up, otherwise the error display replaces it; either way the host is told
const display_file = async (
  container: HTMLElement,
  file_data: FileData,
  gen: number,
  signal: AbortSignal,
): Promise<void> => {
  current_file = file_data
  current_result = null // whatever is on screen is no longer the host's file
  try {
    if (!file_data.content) throw new Error(`${file_data.filename} is empty`)
    const result = await parse_file_data(file_data, signal)
    try {
      // the previous display stays up while the new one's code loads
      if (is_current(gen)) await load_display(result)
      if (is_current(gen)) await unmount_current_app()
    } catch (error) {
      result.dispose()
      throw error
    }
    if (!is_current(gen)) return result.dispose()
    mount_result(container, result)
  } catch (error) {
    if (is_current(gen)) report_display_error(container, to_error(error), file_data.filename)
  }
}

// Rebuild the display from the parsed result under the current defaults, without re-parsing,
// so an unsaved editor buffer rendered via fileUpdated survives and a host-served run stays open
const remount_current = async (container: HTMLElement, gen: number): Promise<void> => {
  const app = current_app
  const result = current_result
  if (!app || !result) return
  // Detached until mount_result re-registers them for the new app: the run behind a trajectory
  // display must outlive the unmount, and until then nothing else owns it
  current_app = null
  current_result = null
  const dispose = display_disposers.get(app)
  display_disposers.delete(app)
  await unmount(app)
  if (!is_current(gen)) return dispose?.()
  try {
    mount_result(container, result)
  } catch (error) {
    report_display_error(container, to_error(error), result.filename)
  }
}

// Theme and defaults apply immediately (a queued reload then mounts with them); only the
// display update waits its turn. Only a defaults change touches the display (theme is pure
// CSS and cannot affect a parse either), and a message without defaults (a host that only
// pushes theme) must not reset to DEFAULTS
const process_settings_change = ({ theme, defaults }: SettingsChangedMessage): void => {
  const bootstrap = globalThis.matterviz_data
  if (is_valid_theme_name(theme)) {
    apply_theme_to_dom(theme)
    // initialize() re-reads the theme from the bootstrap on re-init
    if (bootstrap) bootstrap.theme = theme
  }
  const defaults_changed =
    bootstrap !== undefined &&
    defaults !== undefined &&
    JSON.stringify(bootstrap.defaults) !== JSON.stringify(defaults)
  if (!defaults_changed) return
  bootstrap.defaults = defaults
  const gen = generation
  enqueue(
    gen,
    async () => {
      const container = get_container()
      if (!container) return
      if (current_result) await remount_current(container, gen)
      else if (current_file)
        await display_file(container, current_file, gen, replace_parse_controller().signal)
    },
    `Failed to apply settings`,
  )
}

// A newer file change supersedes any pending one: its parse is aborted and its handler bails
const process_file_change = (message: FileChangeMessage): void => {
  const gen = ++generation
  const { signal } = replace_parse_controller()
  enqueue(
    gen,
    async () => {
      const container = get_container()
      if (message.command === `fileDeleted`) {
        current_file = null
        await unmount_current_app()
        if (!is_current(gen) || !container) return
        container.innerHTML = `
          <div style="padding: 2rem; text-align: center; color: var(--error-color);">
            <h2>File Deleted</h2>
            <p>The file "${escape_html(message.file_path)}" has been deleted.</p>
          </div>
        `
        return
      }
      if (message.theme && is_valid_theme_name(message.theme))
        apply_theme_to_dom(message.theme)
      if (container) await display_file(container, message.data, gen, signal)
    },
    `Failed to process file change`,
  )
}

// Host settings (VS Code matterviz.trajectory.*) reach the parser here; everything else about
// loading is decided by open_trajectory from DEFAULTS
const parse_file_data = (
  { content, filename, is_base64 }: FileData,
  signal: AbortSignal,
): Promise<OpenedMaterial> => {
  const { index_above_bytes, atom_type_mapping } = merge(
    globalThis.matterviz_data?.defaults,
  ).trajectory
  // An empty map (or a settings.json `null`, which merge() passes through) is "not
  // configured": the LAMMPS reader then guesses and warns as usual
  const load_options: TrajectoryLoadOptions = { index_above_bytes }
  if (is_plain_object(atom_type_mapping) && Object.keys(atom_type_mapping).length > 0)
    load_options.atom_type_mapping = atom_type_mapping
  return open_material(
    { data: content, filename, is_base64, source_filename: filename },
    { ...load_options, signal },
  )
}

const create_error_display = (
  container: HTMLElement,
  error: Error,
  filename: string,
): void => {
  // Only a parser that read the file and rejected it earns the format list
  const rejected = error instanceof MaterialOpenError && error.stage === `parse`
  container.innerHTML = `
    <div style="padding: 20px; text-align: center;
                background: var(--page-bg);
                color: var(--text-color);
                height: 100%;
                display: flex; flex-direction: column; justify-content: center; align-items: center;">
      <svg viewBox="${AlertCircle.viewBox}" width="48" height="48" aria-hidden="true"
           style="margin-bottom: 16px; color: var(--error-color);"><path fill="currentColor" d="${AlertCircle.d}"/></svg>
      <h2 style="margin: 0 0 15px 0; color: var(--error-color);">Failed to ${rejected ? `Parse` : `Open`} File</h2>
      <div style="background: color-mix(in srgb, currentColor 8%, transparent); padding: 20px; border-radius: 8px; max-width: 600px;">
        <p style="margin: 0 0 10px 0;"><strong>File:</strong> ${escape_html(filename)}</p>
        <p style="margin: 0 0 10px 0;"><strong>Error:</strong> ${escape_html(error.message)}</p>
        <p style="margin: 0; font-size: 14px; opacity: 0.8;">
          ${rejected ? `Supported formats: XYZ, CIF, JSON, POSCAR, trajectory files (.traj, .h5, .extxyz), etc.` : ``}
        </p>
      </div>
    </div>`
}

const json_browser = lazy_module(() => import('./JsonBrowser.svelte'))
const trajectory_with_dos = lazy_module(() => import('./TrajectoryWithDos.svelte'))

const electronic_dos = (run: TrajectoryRun): DosData | null | undefined =>
  (run.metadata?.electronic as VaspoutElectronicData | undefined)?.dos

// Import the viewer create_display mounts for `result`. Only trajectories and structures, the
// bulk of opened files, have theirs in the entry bundle
export const load_display = async (result: ParseResult): Promise<void> => {
  if (result.type === `trajectory`) {
    if (electronic_dos(result.data)) await trajectory_with_dos.load()
  } else if (result.type === `json_browser`) await json_browser.load()
  else await load_viewer(result.type === `vaspout_electronic` ? `bands_and_dos` : result.type)
}

// Mounts `result` once load_display(result) has resolved
export const create_display = (
  container: HTMLElement,
  result: ParseResult | OpenedMaterial,
  display_options?: DisplayOptions,
): MatterVizApp => {
  const { filename } = result
  // MatterViz theme tokens, onto which each host maps its own palette (VS Code's vscode-theme.css,
  // JupyterLab's index.css)
  Object.assign(container.style, {
    width: `100%`,
    height: `100%`,
    position: `absolute`,
    inset: `0`,
    background: `var(--page-bg)`,
    color: `var(--text-color)`,
    overflow: `hidden`,
  })
  container.innerHTML = ``

  const defaults = merge(globalThis.matterviz_data?.defaults)

  let app: MatterVizApp
  let log_message: string

  if (result.type === `trajectory`) {
    const final_trajectory = result.data

    const { initial_step_idx, on_step_change, on_trajectory_controller } =
      display_options ?? {}
    const trajectory_mount_props = {
      trajectory: final_trajectory,
      ...trajectory_props(defaults),
      ...VIEWER_COMMON_PROPS,
      allow_file_drop: false,
      ...(initial_step_idx !== undefined && { current_step_idx: initial_step_idx }),
      ...(on_step_change && {
        on_step_change: (data: TrajHandlerData) =>
          on_step_change(data.step_idx ?? 0, data.frame_count ?? 0),
      }),
      on_controller: telemetry.enabled
        ? (controller: TrajectoryController | null) => {
            watch_shown_steps(controller)
            on_trajectory_controller?.(controller)
          }
        : on_trajectory_controller,
    }
    // vaspout.h5 files carrying results/electron_dos get a DOS panel below the trajectory
    const dos = electronic_dos(final_trajectory)
    if (dos) {
      app = mount(trajectory_with_dos().default, {
        target: container,
        props: { dos, trajectory_props: trajectory_mount_props },
      })
    } else {
      app = mount(Trajectory, { target: container, props: trajectory_mount_props })
    }
    log_message = `Trajectory rendered: ${filename} (${final_trajectory.frame_count} frames)`
  } else if (result.type === `vaspout_electronic`) {
    const { dos, bands } = result.data
    if (!bands && !dos) throw new Error(`No bands or DOS in electronic result for ${filename}`)
    const spectral_props = { style: `height: 100%`, class: `vaspout-electronic` }
    app = spectral().mount_spectral(container, { bands, dos }, spectral_props)
    const parts = [bands ? `bands` : null, dos ? `DOS` : null].filter(Boolean).join(` + `)
    log_message = `Electronic structure rendered: ${filename} (${parts})`
  } else if (result.type === `json_browser`) {
    app = mount(json_browser().default, {
      target: container,
      props: { value: result.data, defaults, filename },
    })
    log_message = `JSON browser opened: ${filename}`
  } else {
    // Single-viewer results share the dispatch table with JsonBrowser panels
    app = mount_viewer(container, result.type, result.data, {
      defaults,
      parse_warnings: result.warnings,
      ...(result.type === `structure` && { prediction: result.prediction, cif: result.cif }),
    })
    const detail =
      result.type === `convex_hull`
        ? ` (${result.data.length} entries)`
        : result.type === `structure`
          ? ` (${result.data.sites?.length ?? 0} sites)`
          : ``
    // isosurface is the mounted form of the `volumetric` JSON shape
    const label = TYPE_LABELS[result.type === `isosurface` ? `volumetric` : result.type]
    log_message = `${label} rendered: ${filename}${detail}`
  }

  post_to_host(`info`, log_message)
  const dispose =
    `dispose` in result
      ? result.dispose
      : result.type === `trajectory`
        ? () => result.data.dispose()
        : undefined
  if (dispose) display_disposers.set(app, dispose)
  return app
}

// Telemetry's displayed-frame clock: the committed step, sampled once per animation frame
// (an on_step_change callback would make the viewer request every vector channel, skewing
// the very transport it measures)
let stop_step_watch: (() => void) | undefined
const watch_shown_steps = (controller: TrajectoryController | null): void => {
  stop_step_watch?.()
  stop_step_watch = undefined
  if (!controller) return
  let last_idx = -1
  let last_tick: number | undefined
  let handle = requestAnimationFrame(function tick(time) {
    const { current_step_idx } = controller.state()
    if (current_step_idx !== last_idx) telemetry.shown((last_idx = current_step_idx))
    if (last_tick !== undefined) telemetry.animation_frame(time - last_tick)
    last_tick = time
    handle = requestAnimationFrame(tick)
  })
  // Main-thread work blocking the page for 50 ms or more at a time (rendering, bond prep or
  // decoding on the main thread), where Chromium reports it
  const long_tasks = PerformanceObserver.supportedEntryTypes.includes(`longtask`)
    ? new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) telemetry.long_task(entry.duration)
      })
    : undefined
  long_tasks?.observe({ type: `longtask` })
  stop_step_watch = () => {
    cancelAnimationFrame(handle)
    long_tasks?.disconnect()
  }
}

// Map defaults to trajectory component props
const trajectory_props = (defaults: DefaultSettings) => {
  const { trajectory, plot, scatter, histogram } = defaults
  // This host owns acquisition; only playback settings reach the mounted Trajectory.
  const {
    index_above_bytes: _index_above_bytes,
    atom_type_mapping: _atom_type_mapping,
    ...trajectory_component_props
  } = trajectory
  // Every key below is a declared ScatterPlot/Histogram prop; anything else would be spread
  // onto the plot's wrapper div as an unknown HTML attribute
  const { show_points, show_lines, point, line, symbol_type } = scatter
  return {
    ...trajectory_component_props,
    structure_props: { ...structure_props(defaults), persist_settings: false },
    scatter_props: {
      display: plot.display,
      // matterviz.scatter.symbol_type is the marker shape for every point without its own
      styles: { show_points, show_lines, point: { ...point, symbol_type }, line },
      show_legend: legend_mode_to_prop(scatter.show_legend),
    },
    histogram_props: {
      display: plot.display,
      normalize: histogram.normalize,
      mode: histogram.mode,
      bar: histogram.bar,
      show_legend: legend_mode_to_prop(histogram.show_legend),
    },
    property_labels: {},
  }
}

// Tell the host; a failed reload keeps the previous display, otherwise the error replaces it
const report_display_error = (
  container: HTMLElement | null,
  err: Error,
  filename: string | undefined,
): void => {
  const label = filename?.trim() ? filename : `Unknown file`
  if (container && !current_app) create_error_display(container, err, label)
  post_to_host(`error`, `Error rendering ${label}: ${err.message}`)
}

// Host file-change and settings messages go through the work queue like the bootstrap display,
// so none of them can race it. Registered before anything that can fail, so a bootstrap that
// throws (no data, no container) still leaves a webview the host can reload into
const listen_to_host = (): void => {
  if (!vscode_api || message_listener) return
  message_listener = new AbortController()
  globalThis.addEventListener(
    `message`,
    ({ data: message }: MessageEvent<HostToWebviewMessage | undefined>) => {
      if (message?.command === `fileUpdated` || message?.command === `fileDeleted`)
        process_file_change(message)
      else if (message?.command === `settingsChanged`) process_settings_change(message)
    },
    { signal: message_listener.signal },
  )
}

async function initialize(gen: number): Promise<MatterVizApp | null> {
  listen_to_host()
  const { data: file_data, theme, moyo_wasm_url } = globalThis.matterviz_data ?? {}
  if (!file_data?.filename) throw new Error(`No data provided to MatterViz app`)

  // Where the extension serves the symmetry WASM; fetched only once an analysis needs it, so
  // the first render doesn't wait for it
  if (moyo_wasm_url) set_moyo_wasm_source(moyo_wasm_url)

  setup_vscode_download()
  if (theme) apply_theme_to_dom(theme)

  const container = get_container()
  if (!container) throw new Error(`Target container not found in DOM`)

  // Queued so a settings change arriving mid-parse waits for the mount (and then remounts it)
  // instead of starting a second parse that aborts this one
  enqueue(
    gen,
    () => display_file(container, file_data, gen, replace_parse_controller().signal),
    `Failed to display file`,
  )
  await work_queue
  return is_current(gen) ? current_app : null
}

async function cleanup_matterviz(): Promise<void> {
  generation++
  message_listener?.abort()
  message_listener = null
  active_parse_controller?.abort()
  active_parse_controller = null
  work_queue = Promise.resolve()
  current_file = null
  await unmount_current_app()
}

// titled icons and controls get the styled tooltip, not the browser's slow native one, once
// per webview document
let tooltips_attached = false

globalThis.initializeMatterViz = async (): Promise<MatterVizApp | null> => {
  if (!tooltips_attached) {
    tooltip({ delegate: `[title]` })(document.body)
    tooltips_attached = true
  }
  if (!globalThis.matterviz_data) {
    console.warn(`No matterviz_data found on window`)
    return null
  }

  const gen = ++generation
  try {
    // initialize() already records the app in current_app
    return await initialize(gen)
  } catch (error) {
    if (!is_current(gen)) return null
    report_display_error(
      get_container(),
      to_error(error),
      globalThis.matterviz_data.data?.filename,
    )
    return null
  }
}
globalThis.cleanupMatterViz = cleanup_matterviz
