import { is_concrete_color, is_opaque_color } from '#lib/colors/index.ts'
import { get_bg_color } from 'svelte-widgets/attachments'
import { resolve_color_token, watch_theme_changes } from 'svelte-widgets/theme-core'
import type { Attachment } from 'svelte/attachments'

const DEFAULT_BACKDROP_VAR = `--page-bg`

interface ColorOptions {
  // used while no token resolves; a function gets the node once there is one
  fallback?: string | ((node?: Element) => string)
  require_opaque?: boolean
  // A usable caller-supplied color skips token lookup and observation (an ancestor walk and
  // observer for every repeated child)
  override?: () => string | undefined
  // Inline custom properties the color depends on through the stylesheet (e.g. a canvas whose
  // CSS color is var(--x)), so an ancestor setting --x inline re-reads it (see watch_theme_changes)
  watch?: readonly string[]
}

type CssColorOptions = ColorOptions & { css_var?: string | readonly string[] }

const resolve_live_color = (
  get_node: () => Element | null | undefined,
  read_colors: (node: Element) => readonly string[],
  watched_props: readonly string[],
  options: ColorOptions,
): { readonly current: string } => {
  const { fallback = `white`, require_opaque = false, override, watch = [] } = options
  const resolve_fallback = (node?: Element) =>
    typeof fallback === `function` ? fallback(node) : fallback
  const is_usable = require_opaque ? is_opaque_color : is_concrete_color
  let color = $state(resolve_fallback())
  const override_color = $derived.by(() => {
    const supplied = override?.()
    return is_usable(supplied) ? supplied : undefined
  })

  const node = $derived(override_color === undefined ? get_node() : undefined)
  const read = () => {
    if (node) color = read_colors(node).find(is_usable) ?? resolve_fallback(node)
  }
  // Observers live as long as the node does. The read runs in its own effect so a reactive
  // `fallback` (e.g. a per-point tooltip color) re-reads without rebuilding the observers.
  $effect(() =>
    node ? watch_theme_changes(node, read, [...watched_props, ...watch]) : undefined,
  )
  $effect(read)

  return {
    get current() {
      return override_color ?? color
    },
  }
}

// Live CSS color token on `node`, re-read after theme and ancestor-attribute changes.
export function resolve_css_color(
  get_node: () => Element | null | undefined,
  options: CssColorOptions = {},
): { readonly current: string } {
  const { css_var = DEFAULT_BACKDROP_VAR, ...color_options } = options
  const css_vars = typeof css_var === `string` ? [css_var] : css_var
  return resolve_live_color(
    get_node,
    (node) => {
      const style = getComputedStyle(node)
      return css_vars.map((name) =>
        resolve_color_token(node, style.getPropertyValue(name).trim()),
      )
    },
    css_vars,
    color_options,
  )
}

// Live computed CSS property on `node`, used when the authored color may be a var().
export const resolve_computed_color = (
  get_node: () => Element | null | undefined,
  css_property: string,
  options: ColorOptions = {},
): { readonly current: string } =>
  resolve_live_color(
    get_node,
    (node) => [getComputedStyle(node).getPropertyValue(css_property).trim()],
    [css_property],
    options,
  )

// Resolve an opaque backdrop, rejecting translucent tokens and overrides. Without a token it
// falls back to what the node actually shows (svelte-widgets' get_bg_color, down to the page
// canvas, which is dark under a dark root color-scheme), not an assumed white page.
export const resolve_backdrop = (
  get_node: () => Element | null | undefined,
  options: Omit<CssColorOptions, `require_opaque`> = {},
): { readonly current: string } =>
  resolve_css_color(get_node, {
    fallback: (node) => get_bg_color(node ?? null),
    ...options,
    require_opaque: true,
  })

// A docked sidebar is see-through, so its viewer's scene well continues under it, but sticky
// table cells must hide the rows scrolling beneath them: they take the opaque color the sidebar
// shows (the well composited over the host page), re-read on theme and background changes
export const see_through_sidebar: Attachment<HTMLElement> = (node) => {
  node.style.background = `transparent`
  const paint = () => node.style.setProperty(`--table-sticky-cell-bg`, get_bg_color(node))
  paint()
  return watch_theme_changes(node, paint, [
    `--scene-bg`,
    `--struct-bg`,
    `--traj-bg`,
    `background`,
    `background-color`,
  ])
}
