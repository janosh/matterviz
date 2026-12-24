// Video export of a GPU scene stepped through frames (a trajectory, a camera flight)
import type { Camera } from 'three/webgpu'
import type { CameraFlight, CameraPose } from './camera-flight.ts'
import {
  lock_capture,
  renderer_registry,
  scene_registry,
  validate_capture_size,
  wait_for_renderer,
} from './capture.ts'
import { get_bg_color } from 'svelte-widgets/attachments'
import { download } from 'svelte-widgets/browser'
import { export_timeout_ms } from 'svelte-widgets/figure-export'
import { abortable, clamp, to_error, with_timeout } from 'svelte-widgets/utils'

// Bitrate target (bits/s) for AV1 exports without an explicit `bitrate`, clamped to
// [1, 200] Mbps. A pixel-rate heuristic: actual sizes vary by scene.
const estimate_video_bitrate = (pixel_count: number, fps: number): number =>
  clamp(pixel_count * fps * 0.1, 1_000_000, 200_000_000)

// Both containers use AV1. MP4 requires its registered sample-entry code, av01.
const video_mime_types = {
  webm: `video/webm;codecs=av1`,
  mp4: `video/mp4;codecs=av01`,
} as const
export type VideoFormat = keyof typeof video_mime_types

export const is_video_export_supported = (format: VideoFormat): boolean =>
  typeof MediaRecorder !== `undefined` &&
  MediaRecorder.isTypeSupported(video_mime_types[format])

// The containers an export pane offers (both, less what `export_formats` leaves out), each
// with its label and, in a browser that cannot record it, why its export item is disabled
export const offered_video_formats = (export_formats?: readonly string[]) =>
  (
    [
      [`webm`, `WebM`],
      [`mp4`, `MP4`],
    ] as const
  )
    .filter(([format]) => export_formats?.includes(format) ?? true)
    .map(([format, label]) => ({
      format,
      label,
      disabled_reason: is_video_export_supported(format)
        ? undefined
        : `This browser does not record AV1 as ${label}`,
    }))

// Frame rate, frame size and bitrate of a recording, as an export pane's Video Settings start
export const DEFAULT_VIDEO_SETTINGS = { fps: 30, width: 1920, height: 1080, bitrate_mbps: 20 }
export type VideoSettings = typeof DEFAULT_VIDEO_SETTINGS
// The settings as the recorder takes them (bitrate in bits/s), and the size of the file they
// give `n_frames`
export const recorder_settings = ({ bitrate_mbps, ...frame }: VideoSettings) => ({
  ...frame,
  bitrate: bitrate_mbps * 1e6,
})
export const video_size_bytes = ({ bitrate_mbps, fps }: VideoSettings, n_frames: number) =>
  (bitrate_mbps * 1e6 * n_frames) / fps / 8

// Recorder state changes synchronously; its encoder starts and stops asynchronously.
async function run_recorder_action(
  recorder: MediaRecorder,
  action: 'start' | 'stop',
  timeout_ms: number,
  signal?: AbortSignal,
  after_action?: () => void,
): Promise<void> {
  signal?.throwIfAborted()
  const listeners = new AbortController()
  const options = { signal: listeners.signal }
  const settled = () =>
    new Promise<void>((resolve, reject) => {
      recorder.addEventListener(action, () => resolve(), options)
      signal?.addEventListener(`abort`, () => reject(to_error(signal.reason)), options)
      recorder.addEventListener(
        `error`,
        (event) => {
          const message =
            event instanceof ErrorEvent && event.error instanceof Error
              ? event.error.message
              : event.type
          reject(new Error(`MediaRecorder error: ${message}`))
        },
        options,
      )
      recorder[action]()
      after_action?.()
    })
  try {
    await with_timeout(settled, timeout_ms, `MediaRecorder ${action}`)
  } finally {
    listeners.abort()
  }
}

// Cancel scheduled work too: animation frames may never fire in a hidden/unmounted viewer.
function wait_for_video_tick(signal?: AbortSignal, duration?: number): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const finish = () => {
      signal?.removeEventListener(`abort`, abort)
      resolve()
    }
    const handle =
      duration === undefined
        ? requestAnimationFrame(finish)
        : window.setTimeout(finish, duration)
    const abort = () => {
      if (duration === undefined) cancelAnimationFrame(handle)
      else clearTimeout(handle)
      reject(to_error(signal?.reason))
    }
    signal?.addEventListener(`abort`, abort, { once: true })
  })
}

// Resolution and frame preparation shared by realtime and offline video sinks.
export type VideoFrameOptions = {
  fps: number
  total_frames: number
  // Output size in pixels, both or neither (default: the canvas's own drawing buffer)
  width?: number
  height?: number
  background?: string
  camera_flight?: CameraFlight
  camera_viewport_height?: number
  // Scale every pose of camera_flight by one factor (distance from its target, zoom for an
  // orthographic camera) so the scene's farthest painted pixel from the frame's center lies this
  // share (0-1], at most 0.98, of the way to the frame's edge, over probe frames spread along the
  // film. The scene is measured as it is at the first frame, on a transparent canvas.
  fit?: number
  on_step?: (step_idx: number, signal?: AbortSignal) => void | Promise<void>
  on_progress?: (progress: number) => void
  signal?: AbortSignal
}

// One bounded-memory frame producer for browser downloads, previews and offline encoding.
// The sink owns timing: offline sinks encode idx/fps regardless of how long a read takes.
// The capture canvas is reused, so sinks must consume it before their promise resolves. Each
// frame comes with the camera that rendered it (a 3D scene's), its matrices up to date.
export async function render_video_frames(
  canvas: HTMLCanvasElement,
  {
    fps,
    total_frames,
    width,
    height,
    background,
    camera_flight,
    camera_viewport_height,
    fit,
    on_step,
    on_progress,
    signal = new AbortController().signal,
  }: VideoFrameOptions,
  sink: {
    start?: (canvas: HTMLCanvasElement) => Promise<void>
    frame: (
      canvas: HTMLCanvasElement,
      idx: number,
      signal: AbortSignal,
      camera: Camera | undefined,
    ) => Promise<void>
    finish?: () => Promise<void>
  },
): Promise<void> {
  signal.throwIfAborted()
  if (
    !Number.isFinite(fps) ||
    fps <= 0 ||
    !Number.isSafeInteger(total_frames) ||
    total_frames < 0
  )
    throw new RangeError(`Invalid video timing: ${total_frames} frames at ${fps} fps`)
  if (
    (width !== undefined || height !== undefined) &&
    ![width, height].every((value) => Number.isInteger(value) && Number(value) > 0)
  )
    throw new RangeError(`Invalid video dimensions: ${width}×${height}`)
  if (fit !== undefined && !(camera_flight && Number.isFinite(fit) && fit > 0 && fit <= 1))
    throw new RangeError(
      `Fitting a video needs a camera flight and a share in (0, 1], got ${fit}`,
    )
  const [
    { Vector2, Vector3, PerspectiveCamera, OrthographicCamera },
    { create_camera_flight_sampler },
    { set_pan_offset },
    { render_capture, render_scene },
  ] = await Promise.all([
    import('./three-classes.ts'),
    import('./camera-flight.ts'),
    import('./pan.ts'),
    import('./lighting.ts'),
  ])
  const sample = camera_flight && create_camera_flight_sampler(camera_flight)
  const renderer = renderer_registry.get(canvas)
  if (renderer) await wait_for_renderer(renderer)
  signal.throwIfAborted()
  // the drawing buffer stays at the video size for the whole recording
  const release = renderer && (await lock_capture(renderer))
  let restore_renderer: (() => void) | undefined
  try {
    const prepare = async (idx: number) => {
      signal.throwIfAborted()
      on_progress?.((idx / Math.max(1, total_frames)) * 100)
      signal.throwIfAborted()
      await abortable(() => on_step?.(idx, signal), signal)
      // the page needs two frames to show a step; without steps only the export camera moves
      if (on_step || idx === 0) {
        await wait_for_video_tick(signal)
        await wait_for_video_tick(signal)
      }
      await abortable(() => scene_registry.get(canvas)?.ready?.(), signal)
    }
    if (total_frames > 0) await prepare(0)
    const view = scene_registry.get(canvas)
    const export_camera =
      view && (sample || width !== undefined) ? view.camera.clone() : view?.camera
    const is_3d_camera =
      export_camera instanceof PerspectiveCamera || export_camera instanceof OrthographicCamera
    if (sample && !is_3d_camera)
      throw new Error(`A registered 3D camera is required to render a camera flight`)
    if (renderer && width !== undefined && height !== undefined) {
      const size = renderer.getSize(new Vector2())
      const ratio = renderer.getPixelRatio()
      validate_capture_size(renderer, new Vector2(width, height), 1)
      restore_renderer = () => renderer.setDrawingBufferSize(size.width, size.height, ratio)
      renderer.setDrawingBufferSize(width, height, 1)
    }
    const capture_canvas = document.createElement(`canvas`)
    capture_canvas.width = width ?? canvas.width
    capture_canvas.height = height ?? canvas.height
    const context = capture_canvas.getContext(`2d`)
    if (!context) throw new Error(`Canvas 2D context not available for video export`)
    const aspect = capture_canvas.width / capture_canvas.height
    const duration = camera_flight?.keyframes.at(-1)?.time ?? 0
    // the fit's factor on every pose's distance from its target (zoom for orthographic)
    let scale = 1
    const scaled = (pose: CameraPose): CameraPose => {
      if (scale === 1) return pose
      if (pose.projection === `orthographic`) return { ...pose, zoom: pose.zoom / scale }
      const position = pose.position.map(
        (value, axis) => pose.target[axis] + scale * (value - pose.target[axis]),
      ) as CameraPose[`position`]
      return { ...pose, position }
    }
    // Point the export camera along the flight at frame idx and draw the scene, returning the
    // pose it took
    const render_frame = (idx: number): CameraPose | undefined => {
      signal.throwIfAborted()
      const time = total_frames <= 1 ? 0 : (duration * idx) / (total_frames - 1)
      const pose = is_3d_camera ? sample?.(time) : undefined
      if (is_3d_camera) {
        if (pose) {
          if (
            export_camera instanceof PerspectiveCamera !==
            (pose.projection === `perspective`)
          )
            throw new TypeError(
              `Select ${pose.projection} projection before rendering this movie`,
            )
          const { position, quaternion, zoom, fov, pan } = scaled(pose)
          export_camera.position.set(...position)
          export_camera.quaternion.set(...quaternion)
          export_camera.zoom = zoom
          if (export_camera instanceof PerspectiveCamera) export_camera.fov = fov
          set_pan_offset(
            export_camera,
            [pan[0] * capture_canvas.width, pan[1] * capture_canvas.height],
            capture_canvas.width,
            capture_canvas.height,
          )
        }
        if (export_camera !== view?.camera) {
          if (export_camera instanceof PerspectiveCamera) export_camera.aspect = aspect
          else {
            const half_height =
              (camera_viewport_height ?? export_camera.top - export_camera.bottom) / 2
            const center = (export_camera.left + export_camera.right) / 2
            export_camera.top = half_height
            export_camera.bottom = -half_height
            export_camera.left = center - half_height * aspect
            export_camera.right = center + half_height * aspect
          }
          export_camera.updateProjectionMatrix()
          export_camera.updateMatrixWorld()
        }
      }
      if (renderer && view && export_camera)
        render_capture(renderer, view.scene, export_camera, background)
      return pose
    }
    const capture = (idx: number) => {
      render_frame(idx)
      context.clearRect(0, 0, capture_canvas.width, capture_canvas.height)
      if (background) {
        context.fillStyle = background
        context.fillRect(0, 0, capture_canvas.width, capture_canvas.height)
      }
      context.drawImage(canvas, 0, 0, capture_canvas.width, capture_canvas.height)
    }
    if (fit !== undefined) {
      const key_idxs = (camera_flight?.keyframes ?? []).map(({ time }) =>
        Math.round((time / duration) * (total_frames - 1)),
      )
      scale = fit_scale(fit, total_frames, key_idxs, canvas, (idx, factor) => {
        scale = factor
        const pose = render_frame(idx)
        if (!pose || !export_camera)
          throw new Error(`Fitting a video needs a 3D camera flight`)
        // the point the scene shrinks towards as the camera backs off: its target, which a pan
        // moves off the frame's center
        const { x, y } = new Vector3(...pose.target).project(export_camera)
        return [x, y]
      })
    }
    if (total_frames > 0) capture(0)
    await abortable(() => sink.start?.(capture_canvas), signal)
    for (let idx = 0; idx < total_frames; idx++) {
      if (idx > 0) {
        await prepare(idx)
        capture(idx)
      }
      await abortable(() => sink.frame(capture_canvas, idx, signal, export_camera), signal)
      signal.throwIfAborted()
    }
    await abortable(() => sink.finish?.(), signal)
  } finally {
    try {
      restore_renderer?.()
      // the canvas shows the last filmed frame (or a cleared buffer) until redrawn. An
      // unmount, which ends the film too, leaves nothing to redraw.
      const live = scene_registry.get(canvas)
      if (renderer && live && canvas.isConnected)
        render_scene(renderer, live.scene, live.camera)
    } finally {
      release?.()
    }
  }
}

// The factor VideoFrameOptions.fit asks for, measured on up to 24 probe frames spread along
// the film plus the frames at the flight's keyframes (where a close-up peaks). Backing off
// shrinks the scene towards its target's place in the frame, off center under a pan, so each
// round solves for the factor that brings every frame's extremes, about that point, to the
// share. Perspective views are not proportional to distance (near parts grow faster), so
// rounds repeat until the reach is within 1% of `fit` or half a probe pixel, whichever is
// more, bisecting where a step overshoots a scale already measured. render(idx, scale) draws
// frame idx onto `canvas` with its pose scaled by `scale` and returns where the target lands,
// in normalized device coordinates.
function fit_scale(
  fit: number,
  total_frames: number,
  key_idxs: readonly number[],
  canvas: HTMLCanvasElement,
  render: (idx: number, scale: number) => [number, number],
): number {
  // measured on a copy at most 480 px wide
  const shrink = Math.min(1, 480 / canvas.width)
  const [width, height] = [canvas.width, canvas.height].map((size) =>
    Math.max(2, Math.round(size * shrink)),
  )
  const probe = new OffscreenCanvas(width, height)
  const context = probe.getContext(`2d`, { willReadFrequently: true })
  if (!context) throw new Error(`Canvas 2D context not available to fit the video`)
  const n_probes = Math.min(total_frames, 24)
  const probe_idxs = new Set([
    ...Array.from({ length: n_probes }, (_unused, idx) =>
      Math.round((idx * (total_frames - 1)) / Math.max(1, n_probes - 1)),
    ),
    ...key_idxs,
  ])
  const target = Math.min(fit, 0.98)
  // reaches are pixel centers, steps of 2/size apart: half a step on the coarser axis, and a
  // little more for shares exactly between two pixels
  const tolerance = Math.max(0.01 * target, 1.01 / Math.min(width, height))
  // The farthest painted pixel's share of the way to the edge and the factor on the scale that
  // moves it to `target`, or null where the scene is cut off by the frame's edge (paints its
  // outermost pixels). Shares are signed per axis: x right, y down, from the frame's center.
  const measure = (scale: number): { reach: number; factor: number } | null => {
    let [reach, factor] = [0, 0]
    for (const idx of probe_idxs) {
      const [center_x, center_y] = render(idx, scale)
      context.clearRect(0, 0, width, height)
      context.drawImage(canvas, 0, 0, width, height)
      const { data } = context.getImageData(0, 0, width, height)
      // painted extremes along x and y
      const extremes = [
        [Infinity, -Infinity],
        [Infinity, -Infinity],
      ]
      for (let row = 0; row < height; row++) {
        for (let col = 0; col < width; col++) {
          if (data[4 * (row * width + col) + 3] <= 8) continue
          if (row === 0 || col === 0 || row === height - 1 || col === width - 1) return null
          const shares = [(col + 0.5) / (width / 2) - 1, (row + 0.5) / (height / 2) - 1]
          for (const [axis, share] of shares.entries()) {
            extremes[axis][0] = Math.min(extremes[axis][0], share)
            extremes[axis][1] = Math.max(extremes[axis][1], share)
          }
        }
      }
      // a scale factor k moves a share s to center + (s - center) / k
      for (const [axis, center] of [center_x, -center_y].entries()) {
        const [low, high] = extremes[axis]
        if (low > high) continue // nothing painted in this frame
        if (Math.abs(center) >= target)
          throw new Error(
            `Could not fit the video to ${fit}: a pan puts the camera's target ${Math.abs(center).toFixed(3)} of the way to the frame's edge`,
          )
        reach = Math.max(reach, -low, high)
        if (high > center) factor = Math.max(factor, (high - center) / (target - center))
        if (low < center) factor = Math.max(factor, (center - low) / (target + center))
      }
    }
    return { reach, factor }
  }
  let [scale, reached] = [1, 0]
  // the largest scale found too close, the smallest found too far
  let [too_close, too_far] = [0, Infinity]
  const max_rounds = 16
  for (let round = 0; round < max_rounds; round++) {
    const measured = measure(scale)
    reached = measured?.reach ?? Infinity
    if (reached === 0) throw new Error(`The scene paints nothing to fit the video to`)
    if (Math.abs(reached - target) <= tolerance) return scale
    if (reached > target) too_close = scale
    else too_far = scale
    // cut off: back off fast (a camera deep inside the scene may need a hundredfold)
    scale *= measured ? measured.factor : 4
    if (scale <= too_close || scale >= too_far) scale = Math.sqrt(too_close * too_far)
  }
  const state =
    reached === Infinity
      ? `is still cut off by the frame's edge`
      : `reaches ${reached.toFixed(3)}`
  throw new Error(
    `Could not fit the video to ${fit}: after ${max_rounds} tries the scene ${state}`,
  )
}

export async function record_video(
  canvas: HTMLCanvasElement,
  filename: string,
  {
    format = `webm`,
    fps,
    total_frames,
    on_finish,
    on_save,
    bitrate,
    signal,
    background = get_bg_color(canvas), // recordings hold no transparency
    ...frame_options
  }: VideoFrameOptions & {
    format?: VideoFormat
    // Restore caller-owned state after recording cleanup, before any download.
    on_finish?: () => void | Promise<void>
    // Save the completed video to a caller-selected destination instead of downloading it.
    on_save?: (blob: Blob) => void | Promise<void>
    bitrate?: number
  },
): Promise<void> {
  signal?.throwIfAborted()
  const mime_type = video_mime_types[format]
  if (!is_video_export_supported(format))
    throw new Error(`AV1 recording (${mime_type}) is not supported in this browser`)

  if (bitrate !== undefined && (!Number.isFinite(bitrate) || bitrate <= 0))
    throw new RangeError(`Invalid video bitrate: ${bitrate}`)
  let recorder: MediaRecorder | undefined
  let stream: MediaStream | undefined
  let recording_start = 0
  let frame_start = 0
  let actual_bitrate = 0
  const chunks: Blob[] = []
  const stop_recorder = () => {
    if (recorder && recorder.state !== `inactive`) recorder.stop()
  }
  const request_frame = () =>
    (
      stream?.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined
    )?.requestFrame?.()
  signal?.addEventListener(`abort`, stop_recorder, { once: true })
  try {
    await render_video_frames(
      canvas,
      { ...frame_options, background, fps, total_frames, signal },
      {
        start: async (capture_canvas) => {
          actual_bitrate =
            bitrate ??
            estimate_video_bitrate(capture_canvas.width * capture_canvas.height, fps)
          stream = capture_canvas.captureStream(fps)
          recorder = new MediaRecorder(stream, {
            mimeType: mime_type,
            videoBitsPerSecond: actual_bitrate,
          })
          recorder.addEventListener(`dataavailable`, (event) => {
            if (event.data.size > 0) chunks.push(event.data)
          })
          await run_recorder_action(recorder, `start`, 5000, signal, () => {
            if (total_frames > 0) request_frame()
          })
          recording_start = performance.now()
          frame_start = recording_start
        },
        frame: async (_canvas, idx) => {
          if (idx > 0) request_frame()
          await wait_for_video_tick(
            signal,
            Math.max(0, 1000 / fps - (performance.now() - frame_start)),
          )
          frame_start = performance.now()
        },
        finish: async () => {
          if (!recorder) throw new Error(`Video recorder was not initialized`)
          const estimated_megabytes =
            (actual_bitrate * (performance.now() - recording_start)) / 8e9
          // finalization deadline: 30s plus 1s per estimated MB, capped at 5min
          await run_recorder_action(
            recorder,
            `stop`,
            export_timeout_ms(estimated_megabytes),
            signal,
          )
        },
      },
    )
  } catch (error) {
    stop_recorder()
    throw error
  } finally {
    signal?.removeEventListener(`abort`, stop_recorder)
    try {
      for (const track of stream?.getTracks() ?? []) track.stop()
    } finally {
      await on_finish?.()
    }
  }
  signal?.throwIfAborted()
  const container_mime = `video/${format}`
  const blob = new Blob(chunks, { type: container_mime })
  if (on_save) await on_save(blob)
  else download(blob, `${filename.replace(/\.(?:mp4|webm)$/i, ``)}.${format}`, container_mime)
  frame_options.on_progress?.(100)
}
