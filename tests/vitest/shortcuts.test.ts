import BrillouinZone from '#lib/brillouin/BrillouinZone.svelte'
import FermiSurface from '#lib/fermi-surface/FermiSurface.svelte'
import ControlPane from '#lib/overlays/ControlPane.svelte'
import ShortcutsList from 'svelte-widgets/ShortcutsList.svelte'
import ScatterPlot3D from '#lib/plot/scatter-3d/ScatterPlot3D.svelte'
import type * as camera_reset from '#lib/scene/camera-reset.ts'
import { reset_scene_cameras } from '#lib/scene/camera-reset.ts'
import { SHORTCUTS, shortcut_entries, shortcuts_for } from '#lib/shortcuts.ts'
import type { ShortcutScope } from '#lib/shortcuts.ts'
import { format_shortcut_keys, shortcut_attrs, type Shortcut } from 'svelte-widgets/shortcuts'
import { type Component, mount, tick, unmount } from 'svelte'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'
import { fire, keydown, query } from './setup.ts'

const {
  fullscreen: full,
  close,
  help,
  reset_camera,
  wheel_zoom,
  hover_walk,
  info_pane,
} = SHORTCUTS

vi.mock(`#lib/scene/camera-reset.ts`, async (original) => ({
  ...(await original<typeof camera_reset>()),
  reset_scene_cameras: vi.fn(() => true),
}))

const mounted: ReturnType<typeof mount>[] = []
afterEach(async () => {
  for (const component of mounted.splice(0)) await unmount(component)
  document.body.replaceChildren()
  vi.clearAllMocks()
})

const create_root = (parent: HTMLElement = document.body): HTMLDivElement => {
  const root = document.createElement(`div`)
  parent.append(root)
  return root
}
const key_event = (key: string, init: KeyboardEventInit = {}) =>
  keydown(key, { cancelable: true, ...init })
const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = globalThis) =>
  fire(target, key_event(key, init))

describe(`shortcut registry`, () => {
  test.each([
    [SHORTCUTS.reset_camera, `R`],
    [SHORTCUTS.first, `Home / Ctrl+←`],
    [SHORTCUTS.speed, `- / +`],
    [SHORTCUTS.redo, `Ctrl+Y / ⌘+Y / Ctrl+⇧+Z / ⌘+⇧+Z`],
    [SHORTCUTS.jump, `0-9`],
    [SHORTCUTS.close, `Esc`],
    [SHORTCUTS.wheel_zoom, `⌘/Ctrl + scroll`],
  ])(`formats %j as %s`, (shortcut, expected) => {
    expect(format_shortcut_keys(shortcut)).toBe(expected)
  })

  test(`buttons take aria-keyshortcuts and a title hint from the registry`, () => {
    expect(shortcut_attrs(SHORTCUTS.reset_camera)).toStrictEqual({
      'aria-keyshortcuts': `R`,
      title: `Reset camera (R)`,
    })
    expect(shortcut_attrs(SHORTCUTS.view_mode, `Plot-only`).title).toBe(`Plot-only (V / ⇧+V)`)
  })

  test(`shortcuts_for lists each matching entry once, in registry order`, () => {
    const listed = shortcuts_for([`camera`, `brillouin`, `brillouin`])
    expect(listed).toStrictEqual([reset_camera, wheel_zoom, hover_walk, info_pane])
    expect(shortcuts_for([])).toStrictEqual([])
  })

  // a Structure lists its mode's scope: no key twice, so none a mode doesn't handle
  test.each([`structure-view`, `structure-edit-atoms`, `structure-edit-bonds`] as const)(
    `a Structure in %s lists each key once`,
    (mode) => {
      const keys = shortcuts_for([`viewer`, `structure`, `camera`, mode]).flatMap((shortcut) =>
        shortcut.keys.split(` `),
      )
      expect(keys.filter((key, idx) => keys.indexOf(key) !== idx)).toStrictEqual([])
    },
  )
})

describe(`shortcut_entries in ShortcutsList`, () => {
  // Lists exactly the given scopes' entries, collapsed until opened; `F` only where the host
  // can fullscreen
  test.each([
    [[`viewer`, `camera`], true, [full, close, help, reset_camera, wheel_zoom, hover_walk]],
    [
      [`viewer`, `camera`, `brillouin`],
      false,
      [close, help, reset_camera, wheel_zoom, hover_walk, info_pane],
    ],
    [[`viewer`], false, [close, help]],
  ] as [ShortcutScope[], boolean, Shortcut[]][])(
    `scopes %j (fullscreen %s)`,
    async (scopes, fullscreen, expected) => {
      const target = create_root()
      const shortcuts = shortcut_entries(scopes, fullscreen)
      mounted.push(mount(ShortcutsList, { target, props: { shortcuts } }))
      await tick()
      const details = target.querySelector<HTMLDetailsElement>(`details.shortcuts-list`)
      expect(details?.open).toBe(false)
      expect(details?.querySelector(`summary`)?.textContent).toBe(`Keyboard shortcuts`)
      const listed = [...target.querySelectorAll(`dd`)].map((node) => node.textContent)
      expect(listed).toStrictEqual(expected.map((shortcut) => shortcut.description))
      const keys = [...target.querySelectorAll(`dt`)].map((node) =>
        node.textContent?.replaceAll(/\s+/g, ` `).trim(),
      )
      expect(keys).toStrictEqual(expected.map(format_shortcut_keys))
    },
  )
})

test.each([
  [`application`, { metaKey: true }],
  [`img`, { ctrlKey: true }],
] as const)(`help opens the shortcuts in the active %s only`, async (role, modifier) => {
  const viewers = [create_root(), create_root()]
  for (const target of viewers) {
    target.role = role
    mounted.push(mount(ControlPane, { target, props: { shortcut_scopes: [`viewer`] } }))
  }
  await tick()
  const [viewer] = viewers
  const [list, other] = viewers.map((root) => query(root, `details`, HTMLDetailsElement))
  const input = document.createElement(`input`)
  viewer.append(input)
  await press(`/`, modifier)
  await press(`/`, modifier, input)
  await press(`/`, {}, viewer)
  await press(`/`, { ...modifier, repeat: true }, viewer)
  expect(list.open).toBe(false)
  await fire(viewer, new PointerEvent(`pointerenter`))
  const event = key_event(`/`, modifier)
  await fire(globalThis, event)
  expect(event.defaultPrevented).toBe(true)
  expect(list.open).toBe(true)
  expect(other.open).toBe(false)
  expect(document.activeElement).toBe(query(list, `summary`))
  await fire(query(list, `summary`))
  expect(list.open).toBe(false)
  await press(`/`, modifier, viewer)
  expect(list.open).toBe(true)
})

// `r` resets the camera of every 3D viewer through SceneCamera's shared reset, only while
// that viewer is hovered (or holds focus)
test.each([
  [`BrillouinZone`, BrillouinZone, `.brillouin-zone`],
  [`FermiSurface`, FermiSurface, `.fermi-surface`],
  [`ScatterPlot3D`, ScatterPlot3D, `.scatter-3d`],
] as [string, Component, string][])(
  `%s resets its camera on r`,
  async (_name, comp, selector) => {
    mounted.push(mount(comp, { target: document.body, props: {} }))
    await tick()
    const root = document.querySelector<HTMLElement>(selector)
    if (!root) throw new Error(`${selector} missing`)
    await press(`r`)
    expect(reset_scene_cameras).not.toHaveBeenCalled()
    root.dispatchEvent(new PointerEvent(`pointerenter`))
    await press(`r`)
    expect(reset_scene_cameras).toHaveBeenCalledExactlyOnceWith(root)
  },
)
