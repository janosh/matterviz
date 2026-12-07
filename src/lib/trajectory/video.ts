// Video export of a GPU scene stepped through frames (a trajectory, a camera flight)
import type { CameraFlight } from '#lib/scene/camera-flight.ts'
import {
  lock_capture,
  renderer_registry,
  scene_registry,
  validate_capture_size,
  wait_for_renderer,
} from '#lib/scene/capture.ts'
import { download } from 'svelte-widgets/browser'
import { export_timeout_ms } from 'svelte-widgets/figure-export'
import { abortable, clamp, to_error } from 'svelte-widgets/utils'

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
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timeout = setTimeout(
        () => reject(new Error(`Recording timeout - recorder did not ${action}`)),
        timeout_ms,
      )
      const options = { signal: listeners.signal }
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
  } catch (error) {
    throw to_error(error)
  } finally {
    clearTimeout(timeout)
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
  on_step?: (step_idx: number, signal?: AbortSignal) => void | Promise<void>
  on_progress?: (progress: number) => void
  signal?: AbortSignal
}

// One bounded-memory frame producer for browser downloads, previews and offline encoding.
// The sink owns timing: offline sinks encode idx/fps regardless of how long a read takes.
// The capture canvas is reused, so sinks must consume it before their promise resolves.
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
    on_step,
    on_progress,
    signal = new AbortController().signal,
  }: VideoFrameOptions,
  sink: {
    start?: (canvas: HTMLCanvasElement) => Promise<void>
    frame: (canvas: HTMLCanvasElement, idx: number, signal: AbortSignal) => Promise<void>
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
  const [
    { Vector2, PerspectiveCamera, OrthographicCamera },
    { create_camera_flight_sampler },
    { set_pan_offset },
    { render_scene },
  ] = await Promise.all([
    import('three/webgpu'),
    import('#lib/scene/camera-flight.ts'),
    import('#lib/scene/pan.ts'),
    import('#lib/scene/lighting.ts'),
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
      await wait_for_video_tick(signal)
      await wait_for_video_tick(signal)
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
    const capture = (idx: number) => {
      signal.throwIfAborted()
      if (is_3d_camera) {
        const duration = camera_flight?.keyframes.at(-1)?.time ?? 0
        const pose = sample?.(total_frames <= 1 ? 0 : (duration * idx) / (total_frames - 1))
        if (pose) {
          if (
            export_camera instanceof PerspectiveCamera !==
            (pose.projection === `perspective`)
          )
            throw new TypeError(
              `Select ${pose.projection} projection before rendering this movie`,
            )
          export_camera.position.set(...pose.position)
          export_camera.quaternion.set(...pose.quaternion)
          export_camera.zoom = pose.zoom
          if (export_camera instanceof PerspectiveCamera) export_camera.fov = pose.fov
          set_pan_offset(
            export_camera,
            [pose.pan[0] * capture_canvas.width, pose.pan[1] * capture_canvas.height],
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
      if (renderer && view && export_camera) render_scene(renderer, view.scene, export_camera)
      context.clearRect(0, 0, capture_canvas.width, capture_canvas.height)
      if (background) {
        context.fillStyle = background
        context.fillRect(0, 0, capture_canvas.width, capture_canvas.height)
      }
      context.drawImage(canvas, 0, 0, capture_canvas.width, capture_canvas.height)
    }
    if (total_frames > 0) capture(0)
    await abortable(() => sink.start?.(capture_canvas), signal)
    for (let idx = 0; idx < total_frames; idx++) {
      if (idx > 0) {
        await prepare(idx)
        capture(idx)
      }
      await abortable(() => sink.frame(capture_canvas, idx, signal), signal)
      signal.throwIfAborted()
    }
    await abortable(() => sink.finish?.(), signal)
  } finally {
    restore_renderer?.()
    release?.()
  }
}

export async function export_trajectory_video(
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
      { ...frame_options, fps, total_frames, signal },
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
