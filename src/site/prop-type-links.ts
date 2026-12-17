import { source_href, source_location } from './source-links.ts'
import component_types from 'virtual:component-types'

const mdn = `https://developer.mozilla.org/en-US/docs/Web`
const javascript = `${mdn}/JavaScript/Reference`
const globals = `${javascript}/Global_Objects`
const handbook = `https://www.typescriptlang.org/docs/handbook/utility-types.html`
const svelte = `https://svelte.dev/docs/svelte`
// Pin the source revision so future edits to the export module cannot move the lines.
const widget_exports = `https://github.com/janosh/svelte-widgets/blob/8ffd33f4a13cc7035b0cd54a09ab66caf510fc1b/src/lib/export.ts`

// Only link known globals. A capitalized name can also be a local type parameter.
const references = new Map<string, string>([
  [`ArrayLike`, `${globals}/Array#array-like_objects`],
  [`Iterable`, `${javascript}/Iteration_protocols#the_iterable_protocol`],
  [`ReadonlyArray`, `${globals}/Array`],
  [`ReadonlyMap`, `${globals}/Map`],
  [`ReadonlySet`, `${globals}/Set`],
  [`ComponentProps`, `${svelte}/svelte#ComponentProps`],
  [`ExportFormat`, `${widget_exports}#L61`],
  [`ExportContext`, `${widget_exports}#L84`],
  [`Snippet`, `${svelte}/svelte#Snippet`],
  [`SvelteMap`, `${svelte}/svelte-reactivity#SvelteMap`],
  [`SvelteSet`, `${svelte}/svelte-reactivity#SvelteSet`],
])
// oxfmt-ignore
for (const name of [
  `Array`, `ArrayBuffer`, `DataView`, `Date`, `Error`, `Map`, `Promise`, `RegExp`, `Set`,
  `WeakMap`, `WeakSet`, `Float32Array`, `Float64Array`, `Int8Array`, `Int16Array`,
  `Int32Array`, `Uint8Array`, `Uint8ClampedArray`, `Uint16Array`, `Uint32Array`,
]) references.set(name, `${globals}/${name}`)
// oxfmt-ignore
for (const name of [
  `AbortController`, `AbortSignal`, `Blob`, `CanvasRenderingContext2D`, `CustomEvent`,
  `Document`, `DOMRect`, `DragEvent`, `Element`, `Event`, `EventTarget`, `File`, `FileList`,
  `FocusEvent`, `HTMLButtonElement`, `HTMLCanvasElement`, `HTMLDivElement`, `HTMLElement`,
  `HTMLInputElement`, `HTMLSelectElement`, `HTMLTextAreaElement`, `ImageData`, `InputEvent`,
  `KeyboardEvent`, `MouseEvent`, `Node`, `NodeList`, `PointerEvent`, `Request`, `ResizeObserver`,
  `Response`, `SVGElement`, `SVGPathElement`, `SVGSVGElement`, `TouchEvent`, `URL`,
  `URLSearchParams`, `WebGLRenderingContext`, `WheelEvent`, `Window`, `Worker`,
]) references.set(name, `${mdn}/API/${name}`)
for (const [name, fragment] of Object.entries({
  Awaited: `awaitedtype`,
  Partial: `partialtype`,
  Required: `requiredtype`,
  Readonly: `readonlytype`,
  Record: `recordkeys-type`,
  Pick: `picktype-keys`,
  Omit: `omittype-keys`,
  Exclude: `excludeuniontype-excludedmembers`,
  Extract: `extracttype-union`,
  NonNullable: `nonnullabletype`,
  Parameters: `parameterstype`,
  ReturnType: `returntypetype`,
}))
  references.set(name, `${handbook}#${fragment}`)

// Consume quoted values and comments whole so Pick<T, 'Site'> links no property keys.
// Match complete identifiers at any nesting depth, skipping object and parameter names.
const type_tokens =
  /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\/\*[^]*?\*\/|\/\/.*|[\w$]+/gu

function link_type(code: HTMLElement, component: string) {
  if (code.querySelector(`a:not([data-source-link])`)) return
  const text = code.textContent
  const parts: (string | HTMLAnchorElement)[] = []
  let start = 0
  for (const { 0: name, index } of text.matchAll(type_tokens)) {
    if (text[index - 1] === `.`) continue
    const before = text.slice(0, index)
    if (!/^[A-Z]/.test(name) && !/\btypeof\s+$/.test(before)) continue
    const end = index + name.length
    if (/[({,;[]\s*(?:readonly\s+)?$/.test(before) && /^\s*\??\s*[:(]/.test(text.slice(end)))
      continue
    const line = component_types[`${component}.${name}`]
    const symbol = line ? component : name
    const fragment = line ? `#L${line}` : ``
    const source = source_href(symbol)
    const href = source ? source + fragment : references.get(name)
    if (!href) continue
    const link = document.createElement(`a`)
    link.href = href
    const location = source && source_location(symbol)
    if (location) link.title = `Source: ${location.slice(1)}${fragment}`
    link.target = `_blank`
    link.rel = `noopener`
    link.textContent = name
    parts.push(text.slice(start, index), link)
    start = end
  }
  if (!parts.length) return
  code.replaceChildren(...parts, text.slice(start))

  // Keep the table's expand button and its reactive aria-expanded state, but make
  // the linked signature a sibling so every anchor is independently operable.
  const toggle = code.closest(`button.long-type`)
  if (toggle) {
    const prop = toggle.closest(`tr`)?.children[1]?.querySelector(`code`)?.textContent
    toggle.setAttribute(`aria-label`, `Toggle full type for ${prop}`)
    toggle.after(code)
  }
}

// Each lazily mounted PropsTable owns one scroll container. Limit tokenization to
// the Type column and generic initializers in Default, leaving prose and values alone.
export function link_prop_types(table: HTMLElement, component: string) {
  for (const row of table.querySelectorAll(`tbody tr`)) {
    const type = row.children[2]?.querySelector(`code`)
    if (type) link_type(type, component)
    const initializer = row.children[3]?.querySelector(`code`)
    if (initializer?.textContent.includes(`<`)) link_type(initializer, component)
  }
}
