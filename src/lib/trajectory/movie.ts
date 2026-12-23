import { type Vec3, is_valid_index } from '#lib/math.ts'
import type { CameraFlight, CameraPose } from '#lib/scene/camera-flight.ts'
import { validate_camera_flight } from '#lib/scene/camera-flight.ts'
import { Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import type { MaterialSource } from '#lib/file-viewer/open.ts'
import type { TrajectoryController } from './index.ts'
import type { VideoFormat } from '#lib/scene/video.ts'

export type MovieRenderOptions = {
  signal?: AbortSignal
  on_progress?: (progress: number) => void
}

// Handed out by Trajectory's on_controller and the /trajectory/render page (as
// window.matterviz_movie, plus configure(structure_props)). cancel_movie() only signals the
// abort: await the active render's promise before starting another.
export interface TrajectoryViewerController extends TrajectoryController {
  // Resolves once the first scene has rendered
  load: (
    source: MaterialSource,
    options?: { hdf5_group_path?: string; signal?: AbortSignal },
  ) => Promise<void>
  prepare_frame: (idx: number, signal?: AbortSignal) => Promise<void>
  // camera is the interactive camera, separate from the export camera; bounds cover displayed atoms
  inspect: () => Promise<{
    frame_count: number
    atom_count: number
    filename?: string
    camera: CameraPose
    viewport_height: number
    bounds: { min: Vec3; max: Vec3 }
    warnings: readonly string[]
  }>
  plan_movie: (request: MovieRequest) => Promise<MoviePlan>
  // The same canvas is reused; finish consuming each frame before resolving the callback and
  // stop once its signal aborts. Cancellation releases the viewer even if on_frame is still
  // pending. Every render (also cancelled ones) restores the original frame and playback state.
  render_movie: (
    plan: MoviePlan,
    on_frame: (canvas: HTMLCanvasElement, idx: number, signal: AbortSignal) => Promise<void>,
    options?: MovieRenderOptions,
  ) => Promise<void>
  // Browser export (as in the export pane): same frame producer, AV1 MediaRecorder encoding,
  // so elapsed duration grows with slow frame reads. Use the movie CLI for exact timing.
  // Captures only the 3D canvas, not DOM legends, plots or controls.
  export_movie: (
    plan: MoviePlan,
    options?: MovieRenderOptions & {
      format?: VideoFormat
      on_save?: (blob: Blob) => void | Promise<void>
    },
  ) => Promise<void>
  cancel_movie: () => void
}

export type MovieRequest = {
  // Preserve a saved plan's orthographic framing when editing its FPS or duration.
  camera_viewport_height?: number
  // Zero-based source frames, start inclusive and end exclusive. Repeated video frames
  // hold a source frame; atomic coordinates are never interpolated.
  frames?: { start: number; end: number }
  // One exact source index per encoded frame, useful for irregular simulation timestamps.
  // Repeated indices hold recorded coordinates; no atomic motion is synthesized.
  source_frames?: number[]
  // orbit circles the target from a set elevation and azimuth (defaults 25° and 35°);
  // turntable turns the viewer's current view rigidly about `up` through the target. Whole
  // turns stop a step short of the end, so their films loop without a repeated frame.
  camera?:
    | CameraFlight
    | {
        preset: 'orbit'
        turns?: number
        elevation_deg?: number
        azimuth_deg?: number
        distance_scale?: number
        up?: Vec3
      }
    | { preset: 'turntable'; turns?: number; distance_scale?: number; up?: Vec3 }
  // Scale every pose's distance from its target (zoom for orthographic cameras) by one factor,
  // so that the scene's farthest painted pixel from the frame's center, over the whole film,
  // lies this share (0-1], at most 0.98, of the way to the frame's edge. Pass it or a preset's
  // distance_scale, not both.
  fit?: number
  video: {
    width: number
    height: number
    fps: number
    duration_s: number
    background?: string
    bitrate?: number
  }
}

export type MoviePlan = {
  frames: { start: number; end: number }
  source_frames?: number[]
  camera: CameraFlight
  // Orthographic poses store zoom in CSS pixels. Retain their reference frustum height
  // so reopening this plan in a different-sized viewer preserves world-space framing.
  camera_viewport_height: number
  fit?: number
  video: MovieRequest['video'] & { frame_count: number }
}

// Resolve presets once, so the preview, final render and saved plan share exact poses.
export function plan_movie(
  request: MovieRequest,
  total_frames: number,
  pose: CameraPose,
): MoviePlan {
  const { video, camera } = request
  const camera_viewport_height = request.camera_viewport_height ?? video.height
  if (!Number.isFinite(camera_viewport_height) || camera_viewport_height <= 0)
    throw new RangeError(`Invalid camera viewport height: ${camera_viewport_height}`)
  const frames = request.frames ?? { start: 0, end: total_frames }
  if (
    !Number.isSafeInteger(total_frames) ||
    total_frames < 1 ||
    !Number.isInteger(frames.start) ||
    !Number.isInteger(frames.end) ||
    frames.start < 0 ||
    frames.end <= frames.start ||
    frames.end > total_frames
  )
    throw new RangeError(
      `Invalid movie frame range ${frames.start}..${frames.end} for ${total_frames} frames`,
    )
  for (const [name, value] of Object.entries({ width: video.width, height: video.height })) {
    if (!Number.isInteger(value) || value < 2 || value % 2 !== 0)
      throw new RangeError(`Movie ${name} must be a positive even integer, got ${value}`)
  }
  if (!Number.isFinite(video.fps) || video.fps <= 0 || video.fps > 240)
    throw new RangeError(`Movie fps must be in (0, 240], got ${video.fps}`)
  const frame_count = Math.round(video.duration_s * video.fps)
  if (
    !Number.isFinite(video.duration_s) ||
    video.duration_s <= 0 ||
    !Number.isSafeInteger(frame_count) ||
    frame_count < 1
  )
    throw new RangeError(`Invalid movie duration ${video.duration_s} at ${video.fps} fps`)
  if (video.bitrate !== undefined && (!Number.isFinite(video.bitrate) || video.bitrate <= 0))
    throw new RangeError(`Movie bitrate must be positive, got ${video.bitrate}`)
  // Quantize duration to whole video frames and report the actual encoded duration.
  const duration_s = frame_count / video.fps
  if (request.source_frames) {
    // Array.from turns holes into undefined, which fails the integer check too
    const schedule = Array.from(request.source_frames)
    const bad_idx = schedule.findIndex(
      (idx) => !Number.isInteger(idx) || idx < frames.start || idx >= frames.end,
    )
    if (schedule.length !== frame_count || bad_idx !== -1)
      throw new RangeError(
        `Movie source_frames must contain ${frame_count} indices in ${frames.start}..${frames.end - 1}, got ${schedule.length}${bad_idx === -1 ? `` : ` with ${schedule[bad_idx]} at ${bad_idx}`}`,
      )
  }
  const { fit } = request
  if (fit !== undefined && !(Number.isFinite(fit) && fit > 0 && fit <= 1))
    throw new RangeError(`Movie fit must be in (0, 1], got ${fit}`)
  if (fit !== undefined && camera && `distance_scale` in camera)
    throw new RangeError(`Movie fit replaces the camera's distance_scale: pass one of them`)
  let flight: CameraFlight
  if (camera && `keyframes` in camera) {
    validate_camera_flight(camera)
    const duration = camera.keyframes[camera.keyframes.length - 1].time
    flight = {
      ...camera,
      keyframes: camera.keyframes.map((frame) => ({
        ...structuredClone(frame),
        time: frame.time === duration ? duration_s : frame.time * (duration_s / duration),
      })),
    }
  } else if (camera) {
    const { preset, turns = 1, distance_scale = 1, up = [0, 1, 0], ...angles } = camera
    if (preset !== `orbit` && preset !== `turntable`)
      throw new Error(`Unknown camera preset: ${String(preset)}`)
    const known = preset === `orbit` ? [`elevation_deg`, `azimuth_deg`] : []
    const unknown = Object.keys(angles).filter((key) => !known.includes(key))
    if (unknown.length)
      throw new Error(`Camera preset ${preset} does not take ${unknown.join(`, `)}`)
    const [elevation_deg, azimuth_deg] =
      camera.preset === `orbit`
        ? [camera.elevation_deg ?? 25, camera.azimuth_deg ?? 35]
        : [0, 0]
    if (
      ![turns, distance_scale, elevation_deg, azimuth_deg, ...up].every(Number.isFinite) ||
      distance_scale <= 0 ||
      Math.abs(turns) > 20 ||
      Math.abs(elevation_deg) >= 89 ||
      Math.hypot(...up) === 0
    )
      throw new RangeError(`Invalid orbit settings: ${JSON.stringify(camera)}`)
    const target = new Vector3(...pose.target)
    const axis = new Vector3(...up).normalize()
    // the first pose, relative to the target: a turntable's is the viewer's own (roll and
    // all), an orbit's looks at the target from its elevation and azimuth about the axis
    let offset = new Vector3(...pose.position).sub(target).multiplyScalar(distance_scale)
    let start = new Quaternion(...pose.quaternion)
    if (!offset.length()) throw new Error(`Camera position coincides with orbit target`)
    if (camera.preset === `orbit`) {
      const basis = new Vector3(1, 0, 0)
      if (Math.abs(basis.dot(axis)) > 0.9) basis.set(0, 0, 1)
      basis.addScaledVector(axis, -basis.dot(axis)).normalize()
      const [elevation, azimuth] = [elevation_deg, azimuth_deg].map(
        (deg) => (deg * Math.PI) / 180,
      )
      offset = basis
        .applyAxisAngle(axis, azimuth)
        .multiplyScalar(offset.length() * Math.cos(elevation))
        .addScaledVector(axis, offset.length() * Math.sin(elevation))
      start = new Quaternion().setFromRotationMatrix(
        new Matrix4().lookAt(offset, new Vector3(), axis),
      )
    }
    // whole turns stop a step short of the end, so that their first frame follows the last
    const sweep = Number.isInteger(turns) ? (turns * (frame_count - 1)) / frame_count : turns
    const count = Math.max(8, Math.ceil(Math.abs(turns) * 16))
    flight = {
      interpolation: `smooth`,
      keyframes: Array.from({ length: count + 1 }, (_unused, idx) => {
        // the first pose turned rigidly about the axis through the target
        const turn = new Quaternion().setFromAxisAngle(
          axis,
          (2 * Math.PI * sweep * idx) / count,
        )
        return {
          ...structuredClone(pose),
          time: (duration_s * idx) / count,
          position: offset.clone().applyQuaternion(turn).add(target).toArray(),
          zoom: pose.projection === `orthographic` ? pose.zoom / distance_scale : pose.zoom,
          quaternion: turn.multiply(start).toArray(),
        }
      }),
    }
  } else
    flight = {
      interpolation: `linear`,
      keyframes: [
        { ...structuredClone(pose), time: 0 },
        { ...structuredClone(pose), time: duration_s },
      ],
    }
  validate_camera_flight(flight)
  return {
    frames: { ...frames },
    ...(request.source_frames ? { source_frames: [...request.source_frames] } : {}),
    camera: flight,
    camera_viewport_height,
    ...(fit === undefined ? {} : { fit }),
    video: { ...video, duration_s, frame_count },
  }
}

// Source-frame index, camera time and microsecond timestamp of video frame idx. Source frames
// are held or skipped to fit the duration; coordinates are never interpolated.
// Include both endpoints in the picture sequence; timestamps remain idx / fps. This also
// makes a one-frame source useful for a full camera flight without synthesizing atom motion.
export const movie_frame = (plan: MoviePlan, idx: number) => {
  if (!is_valid_index(idx, plan.video.frame_count))
    throw new RangeError(`Movie frame ${idx} is outside 0..${plan.video.frame_count - 1}`)
  const progress = plan.video.frame_count === 1 ? 0 : idx / (plan.video.frame_count - 1)
  return {
    source_frame: plan.source_frames
      ? plan.source_frames[idx]
      : Math.round(plan.frames.start + progress * (plan.frames.end - plan.frames.start - 1)),
    camera_time: progress * plan.video.duration_s,
    timestamp_us: Math.round((idx * 1e6) / plan.video.fps),
  }
}
