import {
  bind_props,
  fire,
  keydown,
  mock_fullscreen,
  mount_in_test,
  mount_sized,
  query,
} from '../setup.ts'
import { normalize_show_controls, type ShowControlsProp } from '#lib/controls.ts'
import FullscreenButton from '#lib/layout/FullscreenButton.svelte'
import PanelsFullscreenButton from '#lib/layout/PanelsFullscreenButton.svelte'
import MiddleEllipsis from '#lib/layout/MiddleEllipsis.svelte'
import ViewerChrome from '#lib/layout/ViewerChrome.svelte'
import ScatterPlot from '#lib/plot/scatter/ScatterPlot.svelte'
import Sankey from '#lib/plot/sankey/Sankey.svelte'
import { createRawSnippet, flushSync, tick } from 'svelte'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

beforeEach(() => {
  mock_fullscreen()
})
afterEach(() => void vi.restoreAllMocks())

const create_wrapper = (parent = document.body) => {
  const wrapper = document.createElement(`div`)
  parent.append(wrapper)
  return wrapper
}

// Mount with a two-way bound `fullscreen` flag like every viewer does
const mount_button = (wrapper?: HTMLElement) => {
  const state = $state({ fullscreen: false, hidden: false })
  const on_change = vi.fn<(fullscreen: boolean) => void>()
  const target = mount_in_test(FullscreenButton, bind_props({ wrapper, on_change }, state))
  flushSync()
  const button = query(target, `button.fullscreen-btn`, HTMLButtonElement)
  return { state, on_change, button }
}

describe(`FullscreenButton`, () => {
  test(`without a wrapper the flag is the state and every flip is reported`, async () => {
    const { state, on_change, button } = mount_button()
    const glyph = () => button.querySelector(`svg`)?.innerHTML
    expect(button.getAttribute(`aria-pressed`)).toBe(`false`)
    // no wrapper, so no key to advertise
    expect(button.title).toBe(`Enter fullscreen`)
    expect(button.hasAttribute(`aria-keyshortcuts`)).toBe(false)
    const enter_glyph = glyph()
    button.click()
    flushSync()
    await tick()
    expect(state.fullscreen).toBe(true)
    expect(button.getAttribute(`aria-pressed`)).toBe(`true`)
    expect(button.title).toBe(`Exit fullscreen`)
    expect(glyph()).not.toBe(enter_glyph) // the icon swaps to the exit glyph
    button.click()
    flushSync()
    await tick()
    expect(state.fullscreen).toBe(false)
    expect(on_change.mock.calls).toEqual([[true], [false]])
  })

  test(`with a wrapper only real browser transitions are reported`, async () => {
    const wrapper = create_wrapper()
    vi.spyOn(console, `error`).mockImplementation(() => undefined)
    const request_fullscreen = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error(`denied`))
    wrapper.requestFullscreen = request_fullscreen
    const { state, on_change, button } = mount_button(wrapper)

    // rejected request: the flag flips back and the host hears nothing
    button.click()
    await vi.waitFor(() => expect(request_fullscreen).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(state.fullscreen).toBe(false))
    expect(on_change).not.toHaveBeenCalled()

    // granted request (the setup's requestFullscreen stub fires fullscreenchange)
    request_fullscreen.mockImplementation(() =>
      HTMLElement.prototype.requestFullscreen.call(wrapper),
    )
    button.click()
    await vi.waitFor(() => expect(on_change).toHaveBeenLastCalledWith(true))
    expect(document.fullscreenElement).toBe(wrapper)
    // The widget supplies the backdrop even when the host loads no MatterViz CSS.
    expect(wrapper.style.getPropertyValue(`--fullscreen-bg`)).not.toBe(``)
    const rules = document.adoptedStyleSheets.flatMap((sheet) => [...sheet.cssRules])
    expect(
      rules.filter((rule) => /::backdrop.*var\(--fullscreen-bg\)/su.test(rule.cssText)),
    ).toHaveLength(1)

    // A hidden active controller still observes exit, but has neither a button nor shortcut.
    state.hidden = true
    flushSync()
    expect(button.hidden).toBe(true)
    wrapper.dispatchEvent(new PointerEvent(`pointerenter`))
    await fire(globalThis, keydown(`f`))
    expect(state.fullscreen).toBe(true)

    // Esc/F11: the browser leaves fullscreen, the flag follows and the host is told once
    Object.defineProperty(document, `fullscreenElement`, { configurable: true, value: null })
    await fire(document, new Event(`fullscreenchange`))
    expect(state.fullscreen).toBe(false)
    expect(wrapper.style.getPropertyValue(`--fullscreen-bg`)).toBe(``)
    expect(on_change.mock.calls).toEqual([[true], [false]])
  })

  test.each([`cartesian`, `chart`] as const)(
    `%s keeps an active fullscreen controller when chrome hides, then removes it on exit`,
    async (kind) => {
      const state = $state<{
        fullscreen: boolean
        show_controls: ShowControlsProp<`fullscreen`>
      }>({ fullscreen: false, show_controls: true })
      const sankey_data = {
        nodes: [{ label: `A` }, { label: `B` }],
        links: [{ source: 0, target: 1, value: 1 }],
      }
      const series = [{ x: [0, 1], y: [0, 1] }]
      const plot =
        kind === `cartesian`
          ? await mount_sized(ScatterPlot, bind_props({ series }, state), {
              selector: `.scatter`,
            })
          : await mount_sized(Sankey, bind_props({ data: sankey_data }, state), {
              selector: `.sankey`,
            })
      const button = () => plot.querySelector<HTMLButtonElement>(`.fullscreen-btn`)
      for (const hidden of [false, { hidden: [`fullscreen` as const] }]) {
        state.show_controls = true
        flushSync()
        button()?.click()
        await vi.waitFor(() => expect(document.fullscreenElement).toBe(plot))
        state.show_controls = hidden
        flushSync()
        expect(button()?.hidden).toBe(true)
        await document.exitFullscreen()
        flushSync()
        expect(state.fullscreen).toBe(false)
        expect(plot.classList.contains(`fullscreen`)).toBe(false)
        expect(button()).toBeNull()
      }
      // An external request still works while chrome starts hidden.
      state.show_controls = false
      state.fullscreen = true
      flushSync()
      await vi.waitFor(() => expect(document.fullscreenElement).toBe(plot))
      expect(button()?.hidden).toBe(true)
      await document.exitFullscreen()
      flushSync()
      expect(button()).toBeNull()
    },
  )

  // a host app (e.g. a slide deck) owning fullscreen around an embedded viewer
  test(`fullscreen owned by another element is neither reported nor taken over`, async () => {
    const host = create_wrapper()
    const wrapper = create_wrapper(host)
    const exit_fullscreen = vi.spyOn(document, `exitFullscreen`)
    const { state, on_change } = mount_button(wrapper)

    // mounting inside an already-fullscreen host leaves it alone
    await host.requestFullscreen()
    await tick()
    expect(document.fullscreenElement).toBe(host)
    expect(state.fullscreen).toBe(false)
    expect(on_change).not.toHaveBeenCalled()
    expect(exit_fullscreen).not.toHaveBeenCalled()
  })

  // `f` (svelte-widgets' hotkey, tested there) is the one fullscreen shortcut of every viewer
  test(`plain f fullscreens the hovered viewer and flashes its button`, async () => {
    const wrapper = create_wrapper()
    const { state, button } = mount_button(wrapper)
    wrapper.dispatchEvent(new PointerEvent(`pointerenter`))
    await fire(globalThis, keydown(`f`))
    expect(state.fullscreen).toBe(true)
    expect(button.style.boxShadow).toContain(`1px`)
    expect([button.title, button.getAttribute(`aria-keyshortcuts`)]).toEqual([
      `Exit fullscreen (F)`,
      `F`,
    ])
  })
})

describe.each([`ViewerChrome`, `PanelsFullscreenButton`])(`%s fullscreen toggle`, (name) => {
  test.each([
    [`hover`, false, `shown`],
    [{ hidden: [`fullscreen`] }, false, `absent`],
    // hidden chrome keeps the active controller mounted so Esc still syncs the flag
    [{ hidden: [`fullscreen`] }, true, `hidden`],
    [`never`, true, `hidden`],
  ] satisfies [ShowControlsProp, boolean, `shown` | `hidden` | `absent`][])(
    `show_controls=%j fullscreen=%s: button %s`,
    async (show_controls, fullscreen, expected) => {
      const state = $state({ fullscreen })
      const wrapper = create_wrapper()
      const on_fullscreen_change = vi.fn<(fullscreen: boolean) => void>()
      if (name === `ViewerChrome`) {
        const controls_config = normalize_show_controls(show_controls)
        mount_in_test(
          ViewerChrome,
          bind_props({ wrapper, controls_config, on_fullscreen_change }, state),
        )
      } else {
        mount_in_test(
          PanelsFullscreenButton,
          bind_props({ wrapper, controls: show_controls }, state),
        )
      }
      flushSync()
      const button = document.querySelector<HTMLButtonElement>(`button.fullscreen-btn`)
      expect(!button ? `absent` : button.hidden ? `hidden` : `shown`).toBe(expected)
      if (expected !== `shown`) return
      await fire(button)
      expect(state.fullscreen).toBe(true)
      if (name === `ViewerChrome`) expect(on_fullscreen_change.mock.calls).toEqual([[true]])
    },
  )
})

test.each([
  [`hover`, true, true],
  [{ hidden: [`filename`] }, false, true],
  [`never`, false, false],
] satisfies [ShowControlsProp, boolean, boolean][])(
  `ViewerChrome with show_controls=%j: filename %s, viewer controls %s`,
  (show_controls, filename_shown, children_shown) => {
    const target = mount_in_test(ViewerChrome, {
      controls_config: normalize_show_controls(show_controls),
      filename: `cell.cif`,
      children: createRawSnippet(() => ({ render: () => `<button class="extra">x</button>` })),
    })
    flushSync()
    expect(target.querySelector(`.filename`)?.textContent ?? null).toBe(
      filename_shown ? `cell.cif` : null,
    )
    expect(target.querySelector(`.extra`) !== null).toBe(children_shown)
  },
)

// (the browser test in a11y.test.ts checks that both ends show when the name is too long)
test.each([
  [`cell.cif`, `cell`, `.cif`],
  [`Bi2Zr2O8-Fm3m.json`, `Bi2Zr2O8-F`, `m3m.json`],
  // the cut falls inside these for code points
  [`crystal-flag🇩🇪234.cif`, `crystal-flag`, `🇩🇪234.cif`],
  [`structure-e\u0301234.cif`, `structure-`, `e\u0301234.cif`],
])(`MiddleEllipsis splits %s between graphemes`, (text, start, end) => {
  const ends = mount_in_test(MiddleEllipsis, { text }).querySelector<HTMLElement>(`.ends`)
  expect([ends?.dataset.start, ends?.dataset.end]).toEqual([start, end])
})

// The toolbar's own compositing layer (will-change: transform) would be the containing block
// of a fixed pane inside it (notebook hosts), landing the pane offset by the toolbar's
// position, off-screen. An open pane drops the layer (happy-dom drops nested CSS and computes
// no containing blocks: read the injected sheet).
test(`ViewerChrome drops its compositing layer under an open pane`, () => {
  mount_in_test(ViewerChrome, { controls_config: normalize_show_controls(`hover`) })
  flushSync()
  const css = document.head.innerHTML.replaceAll(/\s+/g, ` `)
  expect(css).toMatch(
    /section\.control-buttons\.svelte-\w+ \{[^}]*&:has\(\.draggable-pane\.pane-open\) \{ will-change: auto; \}/,
  )
})
