// MatterViz widgets outside a notebook, through a static model (no kernel): standalone HTML pages
// (Python's to_html) mount them; headless exports (to_img, to_frames, to_video) capture, inspect,
// export and film a widget, or a grid of them as one figure, in a warm Playwright page. Loaded by the build entry's
// standalone().

import type { AnyModel } from 'anywidget/types'
import { is_binary_envelope } from 'matterviz/io'
import type { MovieRequest } from 'matterviz/trajectory'
import { base64_to_array_buffer } from 'matterviz/utils'
import type { Camera, Matrix4, Object3D } from 'three/webgpu'
import { export_figure } from 'svelte-widgets/figure-export'
import { is_plain_object, to_error } from 'svelte-widgets/utils'
import { export_svg, render_widget, WIDGETS } from './anywidget.ts'

// Binary envelopes arrive with base64 buffers (JSON carries no bytes): decode each in place to the
// DataView a live comm hands over, wherever it sits in the traits
const revive_buffers = (value: unknown): void => {
  if (Array.isArray(value)) for (const item of value) revive_buffers(item)
  else if (is_plain_object(value) && !is_binary_envelope(value))
    for (const item of Object.values(value)) revive_buffers(item)
  else if (is_plain_object(value) && is_plain_object(value.arrays)) {
    for (const spec of Object.values(value.arrays)) {
      if (is_plain_object(spec) && typeof spec.data === `string`)
        spec.data = new DataView(base64_to_array_buffer(spec.data))
    }
  }
}

// The anywidget model widgets read their traits from, minus the kernel: writes go nowhere
const static_model = (traits: Record<string, unknown>): AnyModel => ({
  get: (key: string) => traits[key],
  set: () => {},
  on: () => {},
  off: () => {},
  save_changes: () => {},
  send: () => {},
  widget_manager: {
    get_model: () => Promise.reject(new Error(`No kernel outside a notebook`)),
  },
})

// Mount a widget from its trait values (Python's _frontend_state) into element. Resolves to its
// disposer once mounted
export async function mount(
  element: HTMLElement,
  traits: Record<string, unknown>,
): Promise<() => void> {
  revive_buffers(traits)
  return render_widget(static_model(traits), element)
}

// === Headless capture ===
// Python's _headless.py calls these: load_fonts() prepares the page, capture() mounts widgets into
// a fresh #widget-root (which Playwright screenshots), mark_webgl() and capture_svg() read it,
// painted_clip() inspects its screenshot, unmount() frees it

const disposers: (() => void)[] = []
// @font-face rules of the page's loaded fonts, which SVG files carry along
let font_css = ``

// Load font files (base64, by family name) before anything is measured with them
export async function load_fonts(fonts: [family: string, data: string][]): Promise<void> {
  for (const [family, data] of fonts) {
    const face = new FontFace(family, base64_to_array_buffer(data))
    document.fonts.add(await face.load())
    font_css += `@font-face{font-family:${JSON.stringify(family)};src:url(data:font/opentype;base64,${data})}`
  }
}
// WebGL contexts the widget created, to report and to free on unmount: calling getContext() on its
// canvases instead would create contexts on bare ones
const gl_contexts = new Set<WebGLRenderingContext | WebGL2RenderingContext>()
// Uncaught errors and rejections of the mounted widget (e.g. a crashing $effect) fail the capture
let uncaught: string[] = []
let hooked = false

// On the first capture, not at import: notebooks load this module too (single-file build)
function install_hooks(): void {
  if (hooked) return
  hooked = true
  // oxlint-disable-next-line typescript/unbound-method -- called with the canvas as this below
  const native_get_context = HTMLCanvasElement.prototype.getContext
  Object.defineProperty(HTMLCanvasElement.prototype, `getContext`, {
    value(this: HTMLCanvasElement, kind: string, options?: unknown) {
      const ctx = native_get_context.call(this, kind, options)
      if (ctx && `getExtension` in ctx) gl_contexts.add(ctx) // WebGL contexts alone have it
      return ctx
    },
  })
  const on_uncaught = (error: unknown): void => {
    const message = String(error) // ResizeObserver loop notices are benign browser warnings
    if (!message.startsWith(`ResizeObserver loop`)) uncaught.push(`Uncaught ${message}`)
  }
  window.addEventListener(`error`, (event) => on_uncaught(event.error ?? event.message))
  window.addEventListener(`unhandledrejection`, (event) => on_uncaught(event.reason))
}

export function unmount(): void {
  for (const dispose of disposers.splice(0)) dispose()
  // free WebGL contexts now, not at GC: Chromium caps live contexts per page
  for (const ctx of gl_contexts) ctx.getExtension(`WEBGL_lose_context`)?.loseContext()
  gl_contexts.clear()
}

const capture_root = (): HTMLElement => {
  const root = document.querySelector(`#widget-root`)
  if (root instanceof HTMLElement) return root
  throw new Error(`No captured widget`)
}

// Loading spinners and roots marking themselves busy (aria-busy while XRD, RDF, hulls etc.
// compute): a transient "Computing..." state is never captured
const busy_selector = `.spinner[role="status"], [aria-busy="true"]`

// Transparent exports read on any background: no backdrops, and a mid gray for the theme's text
// (3.9:1 contrast on white, 4.8:1 on GitHub's dark #0d1117)
const transparent_theme =
  `color: #808080; --text-color: #808080; --text-color-muted: #808080; --text-muted: #808080; ` +
  `--plot-legend-item-color: #808080; background: transparent; --page-bg: transparent; ` +
  `--surface-bg: transparent; --scene-bg: transparent; --plot-legend-bg-color: transparent; ` +
  `--elem-label-halo: transparent`
const trim_pad = 4 // CSS px of margin kept around the painted content of transparent exports

// Mount widgets, their controls hidden, their playback held and their site tables closed unless the
// traits open them (an `auto` one would dock into wide exports), into a fresh #widget-root and wait
// up to max_wait ms for each to paint capturable content, then until they stop changing. Several
// fill the `.panel` elements of `body` (Python's grid markup) in order, a single one without a
// body the root. The root takes the transparent theme if asked for, then width and height. Where
// these are unset a lone widget's css (which may override the theme) sizes the root, else 800x600
// (a self-sized figure keeps its own height: a large tile grid is taller than 600 px), and a grid
// is as tall as its rows.
// Resolves to an error message, or null on success (returned, not thrown, so Playwright needn't
// translate them)
export async function capture(
  widgets: Record<string, unknown>[],
  options: {
    max_wait: number
    width: number | null
    height: number | null
    transparent: boolean
    body?: string
  },
): Promise<string | null> {
  const { max_wait, width, height, transparent, body = `` } = options
  install_hooks()
  unmount()
  uncaught = []
  const element = Object.assign(document.createElement(`div`), { id: `widget-root` })
  // The root is only the box the widgets fill: its size and the transparent theme. The rest of the
  // css is the widget's alone, as in a notebook: on both, a padding or border applied twice and a
  // relative width compounded
  const user_css = ({ css }: Record<string, unknown>) => (typeof css === `string` ? css : ``)
  const styled = document.createElement(`div`)
  styled.style.cssText = body ? `height: auto` : user_css(widgets[0])
  element.style.cssText = transparent ? transparent_theme : ``
  element.style.width = width ? `${width}px` : styled.style.width || `800px`
  element.style.height = height ? `${height}px` : styled.style.height || `600px`
  element.innerHTML = body
  const panels = body ? [...element.querySelectorAll<HTMLElement>(`.panel`)] : [element]
  const old_root = document.querySelector(`#widget-root`)
  if (old_root) old_root.replaceWith(element)
  else document.body.append(element)
  let changed = false
  const changes = new MutationObserver(() => (changed = true))
  const two_frames = () =>
    new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    })
  try {
    for (const [idx, traits] of widgets.entries()) {
      // the widget fills its panel, borders and padding included: without a size, charts
      // shrink to their 300 px minimum
      const css = `${user_css(traits)}; width: 100%; height: 100%; box-sizing: border-box; margin: 0`
      const site_sidebar = traits.site_sidebar ?? false
      const held = { css, show_controls: false, auto_play: false, site_sidebar }
      disposers.push(await mount(panels[idx], { ...traits, ...held }))
    }
    // HTML-built figures (tile grids) may draw neither canvas nor SVG: their laid-out figure counts.
    // An unknown widget_type has no spec: mount threw naming it.
    const painted = (panel: HTMLElement, idx: number) => {
      const { widget_type } = widgets[idx]
      if (widget_type === `shared_legend`) return true // empty if no plot has entries
      const { html_figure } = WIDGETS[String(widget_type)]
      const figure = html_figure ? panel.querySelector(html_figure) : null
      return panel.querySelector(`canvas, svg`) ?? figure?.getBoundingClientRect().height
    }
    changes.observe(element, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    })
    const deadline = Date.now() + max_wait
    let [quiet_rounds, painted_at] = [0, 0]
    // until 6 frames pass without a change (frames stretch on a busy machine, a time would not),
    // or 500 ms for a widget that never stops changing
    while (Date.now() < deadline && quiet_rounds < 3) {
      changed = false
      await two_frames()
      if (uncaught.length) return uncaught.join(`; `)
      if (!panels.every(painted) || element.querySelector(busy_selector)) {
        ;[quiet_rounds, painted_at] = [0, 0]
        continue
      }
      painted_at ||= Date.now()
      if (Date.now() - painted_at > 500) break
      quiet_rounds = changed ? 0 : quiet_rounds + 1
    }
    if (painted_at) return null
    return element.querySelector(busy_selector)
      ? `Widget still busy (loading spinner or aria-busy) after ${max_wait}ms`
      : `No capturable content (canvas, SVG or HTML figure) after ${max_wait}ms`
  } catch (error) {
    return String(error)
  } finally {
    changes.disconnect()
  }
}

// The camera that filmed a frame, in the scene's own coordinates (a structure's Cartesian Å):
// where it is, where it looks, which way is up, and the 4x4 matrices (rows) taking a point to
// the camera's space (view_matrix) and on to clip space (projection_matrix)
export type FrameCamera = {
  position: number[]
  direction: number[]
  up: number[]
  projection: `perspective` | `orthographic`
  fov: number
  zoom: number
  view_matrix: number[][]
  projection_matrix: number[][]
}

// Python's page binding (_headless.py) takes each frame as a data URL with its camera and
// resolves once it is written
declare global {
  interface Window {
    matterviz_frame?: (data_url: string, camera: FrameCamera) => Promise<void>
  }
}

const matrix_rows = ({ elements }: Matrix4): number[][] =>
  [0, 1, 2, 3].map((row) => [0, 1, 2, 3].map((col) => elements[4 * col + row]))

// `content` places the scene's own coordinates in the world (unset: they are world coordinates)
const frame_camera = (camera: Camera, content: Object3D | undefined): FrameCamera => {
  if (!(`isPerspectiveCamera` in camera || `isOrthographicCamera` in camera))
    throw new Error(`Filmed frames need a perspective or orthographic camera`)
  content?.updateWorldMatrix(true, false)
  const view = content
    ? camera.matrixWorldInverse.clone().multiply(content.matrixWorld)
    : camera.matrixWorldInverse.clone()
  // the camera's own axes and place, in the scene's coordinates
  const { elements } = view.clone().invert()
  const length = (start: number) => Math.hypot(...elements.slice(start, start + 3))
  const axis = (start: number, sign: number) =>
    elements.slice(start, start + 3).map((value) => (sign * value) / length(start))
  const perspective = `isPerspectiveCamera` in camera
  return {
    position: elements.slice(12, 15),
    direction: axis(8, -1), // a camera looks down its -z axis
    up: axis(4, 1),
    projection: perspective ? `perspective` : `orthographic`,
    fov: perspective && `fov` in camera ? Number(camera.fov) : 0,
    zoom: `zoom` in camera ? Number(camera.zoom) : 1,
    view_matrix: matrix_rows(view),
    projection_matrix: matrix_rows(camera.projectionMatrix),
  }
}

// The color a screenshot shows behind `node`: the CSS backgrounds from the page down to it
// (translucent ones included) and an optional `top` color, blended over the page's own on a 2D
// canvas, which parses any CSS color. Always opaque.
const backdrop = (node: Element, top?: string): string => {
  const ctx = new OffscreenCanvas(1, 1).getContext(`2d`, { willReadFrequently: true })
  if (!ctx) throw new Error(`no 2D canvas context`)
  // a color the canvas can't paint (a typo, `inherit`, `var()`) leaves fillStyle as it was
  const paints = (base: string): string => {
    ctx.fillStyle = base
    if (top !== undefined) ctx.fillStyle = top
    return ctx.fillStyle
  }
  if (top !== undefined && paints(`#000`) !== paints(`#fff`))
    throw new Error(`Invalid background color: ${top}`)
  const layers = top === undefined ? [] : [top]
  for (let parent: Element | null = node; parent; parent = parent.parentElement)
    layers.unshift(getComputedStyle(parent).backgroundColor)
  ctx.fillStyle = `white`
  for (const color of [`Canvas`, ...layers]) {
    ctx.fillStyle = color // an unsupported color keeps the previous one
    ctx.fillRect(0, 0, 1, 1)
  }
  const [red, green, blue] = ctx.getImageData(0, 0, 1, 1).data
  return `rgb(${red} ${green} ${blue})`
}

// Encoding a frame takes longer than drawing it: up to this many workers encode side by side,
// each one frame at a time, which also caps the frames held in memory
const max_encoders = 8
// A classic worker: Chromium loads no module worker into Python's pages, whose origin is null
const encoder_source = `onmessage = async ({ data: { bitmap, ...options } }) => {
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    canvas.getContext('bitmaprenderer').transferFromImageBitmap(bitmap)
    const blob = await canvas.convertToBlob(options)
    postMessage({ data_url: new FileReaderSync().readAsDataURL(blob) })
  } catch (error) {
    postMessage({ error: String(error) })
  }
}`

const start_encoder = (): Worker => {
  const url = URL.createObjectURL(new Blob([encoder_source]))
  const worker = new Worker(url)
  URL.revokeObjectURL(url) // its fetch has started
  return worker
}

const encode_frame = (
  worker: Worker,
  bitmap: ImageBitmap,
  options: ImageEncodeOptions,
): Promise<string> =>
  new Promise((resolve, reject) => {
    // assigned, so each frame's handlers replace (and free) the last frame's
    // oxlint-disable-next-line unicorn/prefer-add-event-listener
    worker.onmessage = ({ data }: MessageEvent<{ data_url: string; error?: string }>) => {
      if (data.error) reject(new Error(`Frame encoding failed: ${data.error}`))
      else resolve(data.data_url)
    }
    // oxlint-disable-next-line unicorn/prefer-add-event-listener
    worker.onerror = ({ message }) => reject(new Error(`Frame encoder failed: ${message}`))
    worker.postMessage({ bitmap, ...options }, [bitmap])
  })

// Film the captured widget's 3D scene: video.duration_s * video.fps frames of video.width x
// video.height px along `camera` (a CameraFlight, or an orbit or turntable preset resolved by
// plan_movie from the mounted view; unset holds that view), each handed to
// window.matterviz_frame as a PNG or JPEG (quality 1-100) data URL with its FrameCamera. `fit`
// scales the path to the scene (see MovieRequest). Frames arrive in order, up to max_encoders
// behind the one being drawn. Only the scene is filmed, over
// video.background blended over the widget's backdrop (`transparent` leaves PNGs their alpha),
// never DOM legends or controls.
// Resolves to an error message, or null on success
export async function capture_frames(options: {
  video: MovieRequest[`video`]
  camera?: MovieRequest[`camera`]
  fit?: number
  format: `png` | `jpeg`
  quality: number
}): Promise<string | null> {
  const { video, camera, fit, format, quality } = options
  const n_encoders = Math.min(max_encoders, navigator.hardwareConcurrency)
  const encoders: Worker[] = []
  // per frame, settled once Python wrote it
  const sent: Promise<void>[] = []
  // Frames are handed over in order without waiting for Python to write the previous one: the
  // browser, Playwright's driver and Python each work on another frame
  let handed_over = Promise.resolve({ written: Promise.resolve() })
  try {
    const send_frame = window.matterviz_frame
    if (!send_frame) throw new Error(`window.matterviz_frame is not bound`)
    const [
      { camera_flight_registry, CONTENT_FRAME, render_video_frames, scene_registry },
      { plan_movie },
    ] = await Promise.all([import(`matterviz/scene`), import(`matterviz/trajectory`)])
    const canvas = [...capture_root().querySelectorAll(`canvas`)].find((node) =>
      camera_flight_registry.has(node),
    )
    const pose = canvas && camera_flight_registry.get(canvas)?.capture()
    if (!canvas || !pose) throw new Error(`Widget has no 3D scene with a camera to film`)
    const request = { video, camera, fit, camera_viewport_height: canvas.clientHeight }
    const plan = plan_movie(request, 1, pose)
    const content = scene_registry.get(canvas)?.scene.getObjectByName(CONTENT_FRAME)
    for (let idx = 0; idx < n_encoders; idx++) encoders.push(start_encoder())
    await render_video_frames(
      canvas,
      {
        ...plan.video,
        background:
          video.background?.trim().toLowerCase() === `transparent`
            ? undefined
            : backdrop(canvas, video.background),
        total_frames: plan.video.frame_count,
        camera_flight: plan.camera,
        camera_viewport_height: plan.camera_viewport_height,
        fit: plan.fit,
      },
      {
        frame: async (frame, idx, _signal, frame_cam) => {
          if (!frame_cam) throw new Error(`Filmed frame has no camera`)
          const view = frame_camera(frame_cam, content)
          await sent[idx - n_encoders] // its encoder is this frame's
          const bitmap = await createImageBitmap(frame)
          const encoding = { type: `image/${format}`, quality: quality / 100 }
          const encoded = encode_frame(encoders[idx % n_encoders], bitmap, encoding)
          handed_over = Promise.all([encoded, handed_over]).then(([data_url]) => ({
            written: send_frame(data_url, view),
          }))
          sent[idx] = handed_over.then(({ written }) => written)
          sent[idx].catch(() => {}) // thrown where it is awaited
        },
        finish: async () => void (await Promise.all(sent)),
      },
    )
    return uncaught.length ? uncaught.join(`; `) : null
  } catch (error) {
    return to_error(error).message
  } finally {
    await Promise.allSettled(sent) // a late frame would reach the page's next film
    for (const encoder of encoders) encoder.terminate()
  }
}

// Mark the root or panels drawing with WebGL, whose canvas printing to PDF leaves blank, as
// `data-webgl`: on a canvas of at least 50 px (smaller ones are decorations, as in export_svg)
export function mark_webgl(): void {
  for (const { canvas } of gl_contexts) {
    if (!(canvas instanceof HTMLCanvasElement) || !capture_root().contains(canvas)) continue
    const { width, height } = canvas.getBoundingClientRect()
    if (width < 50 || height < 50) continue
    const panel = canvas.closest<HTMLElement>(`.panel`) ?? capture_root()
    panel.dataset.webgl = ``
  }
}

// Show a screenshot of a marked panel in its place, which prints
export async function show_image(panel: HTMLElement, png: string): Promise<void> {
  const { width, height } = panel.getBoundingClientRect()
  const img = new Image()
  img.src = `data:image/png;base64,${png}`
  img.style.cssText = `display: block; width: ${width}px; height: ${height}px`
  await img.decode()
  panel.replaceChildren(img)
}

// The captured widget (export_svg) or grid of them as a standalone SVG file, canvas layers and a
// grid's 3D panels embedded at dpi, with trim its viewBox shrunk to the painted pixels (see
// trim_svg). Resolves to { svg }, or { error } with the reason there is none (e.g. a figure
// without vector form)
export async function capture_svg(
  dpi: number,
  trim: boolean,
): Promise<{ svg: string } | { error: string }> {
  let svg: string
  try {
    const root = capture_root()
    svg = root.querySelector(`.panel`)
      ? await (await export_figure(root, { format: `svg`, dpi })).text()
      : await export_svg(root, dpi)
    if (font_css) svg = svg.replace(/<svg[^>]*>/, (tag) => `${tag}<style>${font_css}</style>`)
  } catch (error) {
    return { error: to_error(error).message }
  }
  try {
    return { svg: trim ? await trim_svg(svg) : svg }
  } catch (error) {
    return { error: `trim failed: ${to_error(error).message}` }
  }
}

// RGBA pixels of an image drawn at width x height. 2D canvases store premultiplied alpha, which
// rounds the colors of semi-transparent pixels but keeps every alpha, and opaque pixels exactly
function image_pixels(image: CanvasImageSource, width: number, height: number): ImageData {
  const ctx = new OffscreenCanvas(width, height).getContext(`2d`, { willReadFrequently: true })
  if (!ctx) throw new Error(`no 2D canvas context`)
  ctx.drawImage(image, 0, 0, width, height)
  return ctx.getImageData(0, 0, width, height)
}

// Pixels of a base64 PNG (a Playwright screenshot)
async function png_pixels(png: string): Promise<ImageData> {
  const blob = new Blob([base64_to_array_buffer(png)], { type: `image/png` })
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: `none` })
  return image_pixels(bitmap, bitmap.width, bitmap.height)
}

// [left, top, right, bottom) bounds of the pixels with alpha > 0, or null if there are none
type Box = [left: number, top: number, right: number, bottom: number]
function painted_box({ data, width, height }: ImageData): Box | null {
  let [left, top, right, bottom] = [width, height, 0, 0]
  for (let idx = 0; idx < width * height; idx++) {
    if (!data[idx * 4 + 3]) continue
    const [px, py] = [idx % width, Math.floor(idx / width)]
    left = Math.min(left, px)
    right = Math.max(right, px + 1)
    top = Math.min(top, py)
    bottom = Math.max(bottom, py + 1)
  }
  return right ? [left, top, right, bottom] : null
}

// Shrink the viewBox to the painted pixels of the SVG drawn on a canvas at 1 px per unit
// (getBBox() would count clipped-away geometry), plus trim_pad units. The root's numeric width and
// height (export_svg's figure size) scale along; its sizing rule stays. Exported for tests
export async function trim_svg(svg: string): Promise<string> {
  const round = (num: number) => Number(num.toFixed(2))
  const node = new DOMParser().parseFromString(svg, `image/svg+xml`).documentElement
  const view_box = node.getAttribute(`viewBox`)
  if (!view_box) throw new Error(`exported SVG has no viewBox`)
  const [vb_x = 0, vb_y = 0, vb_w = 0, vb_h = 0] = view_box.split(/[\s,]+/).map(Number)
  const [width, height] = [Math.ceil(vb_w), Math.ceil(vb_h)]
  const [width_attr, height_attr] = [`width`, `height`].map((attr) =>
    Number(node.getAttribute(attr) ?? NaN),
  )
  if (!(width_attr > 0 && height_attr > 0))
    throw new Error(`exported SVG has no numeric width and height`)
  node.setAttribute(`width`, `${width}`)
  node.setAttribute(`height`, `${height}`)
  const source = new XMLSerializer().serializeToString(node)
  const url = URL.createObjectURL(new Blob([source], { type: `image/svg+xml` }))
  const img = new Image()
  img.src = url
  try {
    await img.decode()
  } finally {
    URL.revokeObjectURL(url)
  }
  const painted = painted_box(image_pixels(img, width, height))
  if (!painted) throw new Error(`transparent export painted no pixels`)
  const [left, top, right, bottom] = painted
  const [scale_x, scale_y] = [vb_w / width, vb_h / height]
  const box = [
    vb_x + left * scale_x - trim_pad,
    vb_y + top * scale_y - trim_pad,
    (right - left) * scale_x + 2 * trim_pad,
    (bottom - top) * scale_y + 2 * trim_pad,
  ].map(round)
  node.setAttribute(`viewBox`, box.join(` `))
  node.setAttribute(`width`, `${round((width_attr * box[2]) / vb_w)}`)
  node.setAttribute(`height`, `${round((height_attr * box[3]) / vb_h)}`)
  return new XMLSerializer().serializeToString(node)
}

// Where the captured widget painted, from a transparent screenshot of its root (base64 PNG): the
// page region in CSS px (Playwright's screenshot clip) of the pixels with alpha > 0 plus trim_pad,
// on whole device pixels within the root. Null if nothing is painted
export async function painted_clip(
  png: string,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  const image = await png_pixels(png)
  const painted = painted_box(image)
  if (!painted) return null
  const scale = window.devicePixelRatio
  const pad = Math.round(trim_pad * scale)
  const [left, top] = [Math.max(0, painted[0] - pad), Math.max(0, painted[1] - pad)]
  const right = Math.min(image.width, painted[2] + pad)
  const bottom = Math.min(image.height, painted[3] + pad)
  const root = capture_root().getBoundingClientRect()
  return {
    x: root.left + window.scrollX + left / scale,
    y: root.top + window.scrollY + top / scale,
    width: (right - left) / scale,
    height: (bottom - top) / scale,
  }
}
