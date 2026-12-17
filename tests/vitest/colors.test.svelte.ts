import { resolve_backdrop, resolve_css_color } from '#lib/colors/backdrop.svelte.ts'
import { flushSync } from 'svelte'
import { afterEach, expect, test, vi } from 'vite-plus/test'

let roots: (() => void)[] = []

afterEach(() => {
  roots.forEach((cleanup) => cleanup())
  roots = []
  document.body.innerHTML = ``
  delete document.documentElement.dataset.theme
  document.documentElement.removeAttribute(`style`)
  vi.restoreAllMocks() // even when an assertion threw mid-test
})

// Let the observer/storage callback land, then flush the effect it invalidated
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0))
  flushSync()
}

const make_node = (css_var?: string, value = ``): HTMLElement => {
  const node = document.createElement(`div`)
  if (css_var) node.style.setProperty(css_var, value)
  document.body.append(node)
  return node
}

// An effect root, so the resolver's internal $effect runs and stays subscribed until cleanup.
// The resolver object itself is returned, so assertions read the live value rather than a copy.
const observe = <Color extends { readonly current: string }>(resolve: () => Color): Color => {
  let color: Color | undefined
  roots.push($effect.root(() => void (color = resolve())))
  flushSync()
  if (!color) throw new Error(`resolver did not run`)
  return color
}

// The old one-shot DOM read left text at its previous contrast after a theme change.
test(`resolve_backdrop re-reads its token when the theme changes`, async () => {
  const node = make_node(`--page-bg`, `#000000`)
  const backdrop = observe(() => resolve_backdrop(() => node))
  expect(backdrop.current).toBe(`#000000`)

  node.style.setProperty(`--page-bg`, `#ffffff`)
  document.documentElement.dataset.theme = `light`
  await settle()

  expect(backdrop.current).toBe(`#ffffff`)
})

// Layout writes on an ancestor (a sidebar width, a toolbar's inline size) must not make every
// color read below re-run getComputedStyle; a real theme change re-reads each once
test(`ancestor layout writes trigger no color re-reads, a theme change one per resolver`, async () => {
  const child_of = (parent: HTMLElement): HTMLElement => {
    const child = document.createElement(`div`)
    parent.append(child)
    return child
  }
  const depth = 8
  let parent: HTMLElement = document.body
  for (let level = 0; level < depth; level++) parent = child_of(parent)
  const nodes = Array.from({ length: 20 }, () => child_of(parent))
  for (const node of nodes) observe(() => resolve_backdrop(() => node))
  const reads = vi.spyOn(globalThis, `getComputedStyle`)
  const ancestor = parent.parentElement ?? parent
  for (let step = 0; step < 50; step++) {
    ancestor.style.setProperty(`--docked-sidebar-width`, `${step}px`)
    ancestor.style.left = `${step}px`
  }
  await settle()
  expect(reads).not.toHaveBeenCalled()
  document.documentElement.dataset.theme = `dark`
  await settle()
  expect(reads.mock.calls.length).toBeGreaterThanOrEqual(nodes.length)
  // without a token each falls back to what it shows: its token read, then get_bg_color's walk
  // over itself, its ancestors (depth + body + html) and the page-canvas probe
  expect(reads.mock.calls.length).toBeLessThanOrEqual(nodes.length * (1 + 1 + depth + 2 + 1))
})

// The ancestor observer only sees the node's own attribute mutations. Watching the theme
// separately is what catches the root's color-scheme flipping (apply_theme_to_dom, another tab's
// saved preference, an OS dark-mode change), and a function fallback is how PeriodicTable's
// tooltip re-resolves its light-dark() default.
test(`theme-dependent fallback re-resolves when the root scheme changes`, async () => {
  const node = make_node() // no token, so the fallback supplies the color
  let theme_color = `#000000`
  const backdrop = observe(() => resolve_backdrop(() => node, { fallback: () => theme_color }))
  expect(backdrop.current).toBe(`#000000`)

  theme_color = `#ffffff`
  document.documentElement.style.colorScheme = `dark`
  await settle()

  expect(backdrop.current).toBe(`#ffffff`)
})

test.each([
  // to what the node shows: here nothing painted, so the page canvas (white in happy-dom)
  [`unset token falls back`, ``, `rgb(255 255 255)`],
  // a translucent token cannot serve as the opaque base for compositing
  [`translucent token falls back`, `rgba(0, 0, 0, 0.5)`, `rgb(255 255 255)`],
  [`opaque token is used`, `#123456`, `#123456`],
])(`resolve_backdrop: %s`, (_desc, value, expected) => {
  const node = make_node(`--page-bg`, value)
  const backdrop = observe(() => resolve_backdrop(() => node))
  expect(backdrop.current).toBe(expected)
})

test(`resolve_backdrop without a token takes the painted ancestor behind the node`, () => {
  const node = make_node()
  const panel = document.createElement(`section`)
  panel.style.backgroundColor = `rgb(10, 20, 30)`
  document.body.append(panel)
  panel.append(node)
  expect(observe(() => resolve_backdrop(() => node)).current).toBe(`rgb(10, 20, 30)`)
})

test.each([
  [`#123456`, `#123456`],
  [`rgba(255, 255, 255, 0.5)`, `#000000`],
  [`not-a-color`, `#000000`],
])(`resolve_backdrop override %s resolves to %s`, (override, expected) => {
  const node = make_node(`--page-bg`, `#000000`)
  const backdrop = observe(() => resolve_backdrop(() => node, { override: () => override }))
  expect(backdrop.current).toBe(expected)
})

// Fill tokens may be translucent even though backdrop tokens may not.
test(`resolve_css_color keeps translucent tokens`, () => {
  const node = make_node(`--plot-tooltip-bg`, `rgba(0, 0, 0, 0.85)`)
  const fill = observe(() =>
    resolve_css_color(() => node, { css_var: `--plot-tooltip-bg`, fallback: `white` }),
  )
  expect(fill.current).toBe(`rgba(0, 0, 0, 0.85)`)
})

// happy-dom rejects light-dark(). Keep the supplied expression until the probe has
// a parent so the computed color can follow the nearest color-scheme.
const emulate_browser_probe = (): void => {
  const probe = document.createElement(`span`)
  const style = {
    color: ``,
    setProperty(name: string, value: string) {
      if (name === `color`) style.color = value
    },
  }
  Object.defineProperty(probe, `style`, { value: style })
  vi.spyOn(document, `createElement`).mockReturnValueOnce(probe)
  const real = globalThis.getComputedStyle
  vi.spyOn(globalThis, `getComputedStyle`).mockImplementation((element) => {
    if (element !== probe) return real(element)
    const { color } = style
    const branches = /^light-dark\((?<light>.+), (?<dark>.+)\)$/.exec(color)?.groups
    const { light = color, dark = color } = branches ?? {}
    let scheme = ``
    for (let node = element.parentElement; node && !scheme; node = node.parentElement)
      scheme = node.style.colorScheme
    return { color: scheme === `dark` ? dark : light } as CSSStyleDeclaration
  })
}

// The structure viewer's measure lines and label swatch take --text-color from the viewer, not
// the page root: a widget or fullscreen viewer can sit in a dark subtree of a light page
test.each([
  [`transparent`, `dark`, `#808080`],
  [`not-a-color`, `dark`, `#808080`],
  [`#123456`, `dark`, `#123456`],
  [`light-dark(#123456, #eee)`, `light`, `#123456`],
  [`light-dark(#123456, #eee)`, `dark`, `#eee`],
])(`resolve_css_color: --text-color %j in a %s subtree -> %s`, (token, scheme, expected) => {
  document.documentElement.style.colorScheme = `light`
  const subtree = make_node()
  subtree.style.colorScheme = scheme
  const node = document.createElement(`div`)
  node.style.setProperty(`--text-color`, token)
  subtree.append(node)
  if (token.startsWith(`light-dark(`)) emulate_browser_probe()
  const text = observe(() =>
    resolve_css_color(() => node, { css_var: `--text-color`, fallback: `#808080` }),
  )
  expect(text.current).toBe(expected)
})
