// GPU scene capture: which renderer, scene and camera draw a canvas, and that canvas as a PNG
// at any resolution
import { dpi_to_scale, encode_canvas } from 'svelte-widgets/figure-export'
import { clamp, with_timeout } from 'svelte-widgets/utils'
// three.js itself is imported dynamically where a capture needs it
import type { Camera, Scene, Vector2, WebGPURenderer } from 'three/webgpu'
import type { DepthCue } from './lighting.ts'

// Maps a Threlte canvas to its renderer so PNG export can look up the renderer for a
// given canvas without mutating the DOM element. Populated by bind_renderer (scene/).
export const renderer_registry = new WeakMap<HTMLCanvasElement, WebGPURenderer>()

// Companion scene+camera mapping: the drawing buffer is cleared after present, so any
// capture of a live canvas must re-render it first — which needs the scene and active camera.
// `ready` resolves once the scene shows what was requested (e.g. isosurfaces still meshing).
// Name of the group whose local frame is the scene's own coordinates (a structure's Cartesian
// Å), placed in the world by any rotation the viewer applies: exports map points through it
export const CONTENT_FRAME = `matterviz-content-frame`

export const scene_registry = new WeakMap<
  HTMLCanvasElement,
  { scene: Scene; camera: Camera; ready?: () => Promise<void> }
>()

const device_timeout_ms = 5000
// Wait for the GPU device, but never indefinitely: an unfulfilled device request would leave
// the export promise pending forever, giving the user neither a file nor an error.
// init() caches its own promise, so repeat calls are free.
export async function wait_for_renderer(renderer: WebGPURenderer): Promise<void> {
  await with_timeout(() => renderer.init(), device_timeout_ms, `GPU initialization`)
}

// The capture's pixel size and the GPU's per-dimension texture limit, checked before resizing:
// an oversized drawing buffer can invalidate the live viewer.
export function validate_capture_size(
  renderer: WebGPURenderer,
  size: Vector2,
  pixel_ratio: number,
): { width: number; height: number; max_dimension: number } {
  // rounded, as export_figure sizes the figure a capture is drawn into
  const width = Math.round(size.width * pixel_ratio)
  const height = Math.round(size.height * pixel_ratio)
  const context = renderer.getContext() as GPUCanvasContext | WebGL2RenderingContext
  const max_dimension =
    `getConfiguration` in context
      ? context.getConfiguration()?.device.limits.maxTextureDimension2D
      : Math.min(
          Number(context.getParameter(context.MAX_TEXTURE_SIZE)),
          Number(context.getParameter(context.MAX_RENDERBUFFER_SIZE)),
        )
  if (!max_dimension) throw new Error(`GPU canvas is not configured for export`)
  if (width > max_dimension || height > max_dimension)
    throw new Error(
      `Export resolution ${width}×${height} exceeds this GPU's ${max_dimension}px limit per dimension. Select a lower resolution or resize the viewer.`,
    )
  return { width, height, max_dimension }
}

// GPU PNG exports render at up to this multiple of their pixel size (as far as the GPU's
// texture limit allows) and downscale, for edges smoother than MSAA alone gives
const PNG_SUPERSAMPLE = 2
// Most pixels a supersampled render may hold (16 MP, ~64 MB at 4 bytes each, before the GPU's
// own render targets): larger captures use the largest factor that fits, down to none
const PNG_SUPERSAMPLE_PIXELS = 16e6

// The depth cue a capture suspends: on a transparent one it would fade toward the page color and
// leave faded parts grey. Captures over a background (their own, or the scene's) keep it.
export async function cue_to_suspend(
  canvas: HTMLCanvasElement,
  background: string | undefined,
): Promise<DepthCue | undefined> {
  const { depth_cues } = await import('./lighting.ts')
  const scene = scene_registry.get(canvas)?.scene
  const clear_alpha = renderer_registry.get(canvas)?.getClearAlpha() ?? 1
  if (!scene || background !== undefined || scene.background || clear_alpha >= 1) return
  return depth_cues.get(scene)
}

// PNG of a GPU canvas at `png_dpi` (72 DPI = one pixel per CSS pixel), independent of the
// screen's devicePixelRatio: its registered scene re-rendered at that pixel ratio times the
// supersampling factor (the drawing buffer is cleared after present, so even a same-size
// capture renders first). Figure exports call it for the canvases bind_renderer registers,
// with the `background` they paint behind the figure, if any.
export async function canvas_to_png_blob(
  canvas: HTMLCanvasElement,
  png_dpi: number,
  background?: string,
): Promise<Blob> {
  const renderer = renderer_registry.get(canvas)
  if (!renderer) throw new Error(`No GPU renderer is registered for this canvas`)
  const scale = dpi_to_scale(png_dpi)
  // the DPI the scale realizes, after dpi_to_scale's clamping
  const export_dpi = scale * 72

  const [{ Vector2 }, { render_scene }] = await Promise.all([
    import('#lib/scene/three-classes.ts'),
    import('#lib/scene/lighting.ts'),
    wait_for_renderer(renderer),
  ])
  await scene_registry.get(canvas)?.ready?.()
  const release = await lock_capture(renderer)
  try {
    const view = scene_registry.get(canvas)
    const orig_pixel_ratio = renderer.getPixelRatio()
    const orig_size = renderer.getSize(new Vector2())
    const { width, height, max_dimension } = validate_capture_size(renderer, orig_size, scale)
    const fits = Math.floor(max_dimension / Math.max(width, height))
    const fits_budget = Math.floor(Math.sqrt(PNG_SUPERSAMPLE_PIXELS / (width * height)))
    const factor = clamp(Math.min(fits, fits_budget), 1, PNG_SUPERSAMPLE)
    // three floors the drawing buffer's size: where that falls short of the rounded width,
    // aim half a pixel past it
    const exact_ratio = scale * factor
    const render_ratio =
      Math.floor(orig_size.width * exact_ratio) === width * factor
        ? exact_ratio
        : (width * factor + 0.5) / orig_size.width
    const resize = Math.abs(render_ratio - orig_pixel_ratio) > 1e-6
    const cue = await cue_to_suspend(canvas, background)
    try {
      if (cue) cue.shown.value = 0
      if (resize)
        renderer.setDrawingBufferSize(orig_size.width, orig_size.height, render_ratio)
      if (view) render_scene(renderer, view.scene, view.camera)
      const rendered = await encode_canvas(canvas, export_dpi)
      if (canvas.width === width && canvas.height === height) return rendered
      // resample the encoded render (supersampled, or a pixel off in height after the width
      // was matched): drawing the GPU canvas itself into a 2D context reads
      // back blank under software WebGPU (CI's SwiftShader), while its toBlob is reliable
      const bitmap = await createImageBitmap(rendered)
      const target = Object.assign(document.createElement(`canvas`), { width, height })
      const ctx = target.getContext(`2d`)
      if (!ctx) throw new Error(`Canvas 2D context not available`)
      ctx.imageSmoothingQuality = `high`
      ctx.drawImage(bitmap, 0, 0, width, height)
      bitmap.close()
      return await encode_canvas(target, export_dpi)
    } finally {
      if (cue) cue.shown.value = 1
      if (resize)
        renderer.setDrawingBufferSize(orig_size.width, orig_size.height, orig_pixel_ratio)
      // the canvas shows the capture frame (or a cleared buffer) until redrawn
      if (view) render_scene(renderer, view.scene, view.camera)
    }
  } finally {
    release()
  }
}

// Captures of one renderer take turns: each restores the drawing buffer size it found, so one
// starting mid-capture would "restore" the export size and leave the live viewer stuck at it
const capture_queues = new WeakMap<WebGPURenderer, Promise<undefined>>()
export async function lock_capture(renderer: WebGPURenderer): Promise<() => void> {
  const previous = capture_queues.get(renderer)
  const turn = Promise.withResolvers<undefined>()
  capture_queues.set(renderer, turn.promise)
  await previous
  return () => turn.resolve(undefined)
}
