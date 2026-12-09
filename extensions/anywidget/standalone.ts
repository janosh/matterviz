// MatterViz widgets outside a notebook, through a static model (no kernel): standalone HTML pages
// (Python's to_html) mount one; headless exports (to_img, render_report) capture, probe and export
// one widget at a time in a warm Playwright page. Loaded by the build entry's standalone().

import type { AnyModel } from 'anywidget/types'
import { is_binary_envelope } from 'matterviz/io'
import { is_plain_object, to_error } from 'svelte-widgets/utils'
import { export_svg, render_widget, WIDGETS } from './anywidget.ts'

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms)
  })
const base64_bytes = (text: string) =>
  Uint8Array.from(atob(text), (char) => char.codePointAt(0) ?? 0)

// Binary envelopes arrive with base64 buffers (JSON carries no bytes): decode each in place to the
// DataView a live comm hands over, wherever it sits in the traits
const revive_buffers = (value: unknown): void => {
  if (Array.isArray(value)) for (const item of value) revive_buffers(item)
  else if (is_plain_object(value) && !is_binary_envelope(value))
    for (const item of Object.values(value)) revive_buffers(item)
  else if (is_plain_object(value) && is_plain_object(value.arrays)) {
    for (const spec of Object.values(value.arrays)) {
      if (is_plain_object(spec) && typeof spec.data === `string`)
        spec.data = new DataView(base64_bytes(spec.data).buffer)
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
  const dispose = await render_widget(static_model(traits), element)
  // Svelte's bind:clientWidth/Height can miss a size the element already has at mount: briefly
  // widening the wrapper makes its ResizeObserver fire with the real size
  const wrapper = element.firstElementChild
  if (wrapper instanceof HTMLElement) {
    const { width } = wrapper.style
    wrapper.style.width = `${wrapper.clientWidth + 1}px`
    await sleep(50)
    wrapper.style.width = width
    await sleep(50)
  }
  return dispose
}

// === Headless capture ===
// Python's _headless.py calls these: capture() mounts a widget into a fresh #widget-root (which
// Playwright screenshots), probe() and capture_svg() read it, unmount() frees it

let dispose_widget: (() => void) | undefined
// WebGL contexts the widget created, to probe and to free on unmount: calling getContext() on its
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
  const dispose = dispose_widget
  dispose_widget = undefined
  dispose?.()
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

// Mount a widget into a fresh #widget-root styled `style` and wait up to max_wait ms for it to
// paint capturable content. Resolves to an error message, or null on success (returned, not
// thrown, so Playwright needn't translate them)
export async function capture(
  traits: Record<string, unknown>,
  { style, max_wait }: { style: string; max_wait: number },
): Promise<string | null> {
  install_hooks()
  unmount()
  uncaught = []
  const element = Object.assign(document.createElement(`div`), { id: `widget-root` })
  element.style.cssText = style
  const old_root = document.querySelector(`#widget-root`)
  if (old_root) old_root.replaceWith(element)
  else document.body.append(element)
  const uncaught_error = () => (uncaught.length ? uncaught.join(`; `) : null)
  const two_frames = () =>
    new Promise((done) => {
      requestAnimationFrame(() => requestAnimationFrame(done))
    })
  try {
    dispose_widget = await mount(element, traits)
    // HTML-built figures (tile grids) may draw neither canvas nor SVG: their laid-out figure counts
    const { html_figure } = WIDGETS[String(traits.widget_type)]
    for (const deadline = Date.now() + max_wait; Date.now() < deadline; await sleep(100)) {
      await two_frames()
      if (uncaught.length) return uncaught_error()
      if (element.querySelector(busy_selector)) continue
      const figure = html_figure ? element.querySelector(html_figure) : null
      if (element.querySelector(`canvas, svg`) || figure?.getBoundingClientRect().height) {
        await sleep(500) // let Three.js scenes finish their first paint
        return uncaught_error()
      }
    }
    return element.querySelector(busy_selector)
      ? `Widget still busy (loading spinner or aria-busy) after ${max_wait}ms`
      : `No capturable content (canvas, SVG or HTML figure) after ${max_wait}ms`
  } catch (error) {
    return String(error)
  }
}

// Content kind, WebGL use, size and overflow of the captured widget. Canvases under 50 px and SVGs
// under 20 px are decorations, as in export_svg
export function probe() {
  const root = capture_root()
  const min_size = (node: Element, px: number): boolean => {
    const { width, height } = node.getBoundingClientRect()
    return width >= px && height >= px
  }
  const canvases = [...root.querySelectorAll(`canvas`)].filter((node) => min_size(node, 50))
  const has_svg = [...root.querySelectorAll(`svg`)].some((svg) => min_size(svg, 20))
  const has_text = Boolean(root.textContent.trim())
  const rect = root.getBoundingClientRect()
  const [root_w, root_h] = [Math.round(rect.width), Math.round(rect.height)]
  return {
    content_type: canvases.length ? `canvas` : has_svg ? `svg` : has_text ? `html` : `empty`,
    webgl: [...gl_contexts].some((ctx) => canvases.some((node) => node === ctx.canvas)),
    root_w,
    root_h,
    clipped:
      (root_w > 0 && root.scrollWidth > root_w + 4) ||
      (root_h > 0 && root.scrollHeight > root_h + 4),
  }
}

// The captured widget as a standalone SVG file (export_svg), canvas layers embedded at dpi. With a
// pad, the viewBox shrinks to the painted pixels plus that pad (see trim_svg). Resolves to { svg },
// or { error } with the reason there is none (e.g. a figure without vector form)
export async function capture_svg(
  dpi: number,
  pad: number,
): Promise<{ svg: string } | { error: string }> {
  let svg: string
  try {
    svg = await export_svg(capture_root(), dpi)
  } catch (error) {
    return { error: to_error(error).message }
  }
  try {
    return { svg: pad ? await trim_svg(svg, pad) : svg }
  } catch (error) {
    return { error: `trim failed: ${to_error(error).message}` }
  }
}

// Shrink the viewBox to the painted pixels of the SVG drawn on a canvas at 1 px per unit
// (getBBox() would count clipped-away geometry), plus `pad` units. The root's numeric width and
// height (export_svg's figure size) scale along; its sizing rule stays. Exported for tests
export async function trim_svg(svg: string, pad: number): Promise<string> {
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
  const canvas = Object.assign(document.createElement(`canvas`), { width, height })
  const ctx = canvas.getContext(`2d`, { willReadFrequently: true })
  if (!ctx) throw new Error(`no 2D canvas context`)
  ctx.drawImage(img, 0, 0, width, height)
  const alpha = ctx.getImageData(0, 0, width, height).data
  let [x0, y0, x1, y1] = [width, height, -1, -1]
  for (let idx = 0; idx < width * height; idx++) {
    if (!alpha[idx * 4 + 3]) continue
    const [px, py] = [idx % width, Math.floor(idx / width)]
    x0 = Math.min(x0, px)
    x1 = Math.max(x1, px)
    y0 = Math.min(y0, py)
    y1 = Math.max(y1, py)
  }
  if (x1 < 0) throw new Error(`transparent export painted no pixels`)
  const [scale_x, scale_y] = [vb_w / width, vb_h / height]
  const box = [
    vb_x + x0 * scale_x - pad,
    vb_y + y0 * scale_y - pad,
    (x1 + 1 - x0) * scale_x + 2 * pad,
    (y1 + 1 - y0) * scale_y + 2 * pad,
  ].map(round)
  node.setAttribute(`viewBox`, box.join(` `))
  node.setAttribute(`width`, `${round((width_attr * box[2]) / vb_w)}`)
  node.setAttribute(`height`, `${round((height_attr * box[3]) / vb_h)}`)
  return new XMLSerializer().serializeToString(node)
}

// RGBA bytes (base64) of a base64 PNG, with its width and height, decoded by the browser. Read
// back from a WebGL texture uploaded without premultiplying: 2D canvases store premultiplied
// alpha, which rounds the colors of semi-transparent pixels
export async function png_rgba(png: string): Promise<[string, number, number]> {
  const bitmap = await createImageBitmap(new Blob([base64_bytes(png)]), {
    premultiplyAlpha: `none`,
    colorSpaceConversion: `none`,
  })
  const { width, height } = bitmap
  const gl = new OffscreenCanvas(width, height).getContext(`webgl2`)
  if (!gl) throw new Error(`no WebGL2 context to decode the PNG`)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap)
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer())
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
  const pixels = new Uint8Array(width * height * 4)
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
  gl.getExtension(`WEBGL_lose_context`)?.loseContext()
  let binary = ``
  for (let idx = 0; idx < pixels.length; idx += 0x8000)
    binary += String.fromCodePoint(...pixels.subarray(idx, idx + 0x8000))
  return [btoa(binary), width, height]
}
