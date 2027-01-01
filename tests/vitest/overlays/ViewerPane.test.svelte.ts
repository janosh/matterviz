import app_css from '#lib/app.css?raw'
import type { ShowControlsProp } from '#lib/controls.ts'
import { host } from '#lib/host.ts'
import ControlPane from '#lib/overlays/ControlPane.svelte'
import ViewerPane from '#lib/overlays/ViewerPane.svelte'
import { createRawSnippet, flushSync } from 'svelte'
import { Expand } from 'svelte-widgets/icons'
import { expect, onTestFinished, test } from 'vite-plus/test'
import { bind_props, doc_query, fire, mount_in_test } from '../setup.ts'

// ViewerPane's own layer over DraggablePane (which owns positioning): the viewer's names, the
// export exclusion, the container-aware width cap of absolute panes and the viewer's pin state.
// position defaults to host.pane_position, which an explicit prop overrides.
test.each([
  [
    undefined,
    `absolute`,
    undefined,
    `min(450px, max(100cqw - 32px, var(--viewer-pane-min-width, 0px)))`,
  ],
  [
    `absolute`,
    `fixed`,
    `300px`,
    `min(300px, max(100cqw - 32px, var(--viewer-pane-min-width, 0px)))`,
  ],
  [undefined, `fixed`, `300px`, `300px`],
] as const)(
  `ViewerPane position=%s on a %s host with max_width=%s caps the pane at %s`,
  async (position, host_position, max_width, cap) => {
    host.pane_position = host_position
    onTestFinished(() => {
      host.pane_position = `absolute`
    })
    const state = $state({ pinned: false })
    const pin = { get: () => state.pinned, set: (pinned: boolean) => (state.pinned = pinned) }
    mount_in_test(ViewerPane, {
      pane_name: `export options`,
      class_prefix: `test-export`,
      closed_icon: Expand,
      position,
      max_width,
      pin,
      persistent: true, // the viewer's pin state wins
    })
    flushSync()
    const toggle = doc_query<HTMLButtonElement>(`.test-export-toggle.viewer-pane-toggle`)
    const pane = doc_query(`.test-export-pane`)
    expect(pane.hasAttribute(`data-export-exclude`)).toBe(true)
    expect(pane.style.maxWidth).toBe(cap)
    expect(pane.classList.contains(`viewer-pane-open`)).toBe(false)
    expect(pane.classList.contains(`viewer-pane`)).toBe(true) // app.css sizes its font

    await fire(toggle)
    expect(pane.classList.contains(`viewer-pane-open`)).toBe(true)
    const pin_button = doc_query(`.test-export-pane .pin-button`)
    expect(pin_button.getAttribute(`aria-pressed`)).toBe(`false`)
    await fire(pin_button)
    expect([state.pinned, pin_button.getAttribute(`aria-pressed`)]).toStrictEqual([
      true,
      `true`,
    ])
  },
)

// --pane-bg is a theme token of its own: aliased to --page-bg, panes would blend into the page
// on the site while standing off it in widgets (:host) and the white/black themes
test(`app.css never aliases --pane-bg to the page background`, () => {
  const values = [...app_css.matchAll(/--pane-bg:\s*(?<value>[^;]+);/g)].map(
    (match) => match.groups?.value,
  )
  expect(values[0]).toMatch(/^light-dark\(/)
  expect(values.filter((value) => value?.includes(`--page-bg`))).toStrictEqual([])
})

test.each([
  [`hover`, true],
  [`never`, false],
  [{ hidden: [`controls`] }, false],
  [{ mode: `always`, hidden: [`fullscreen`] }, true],
] satisfies [ShowControlsProp, boolean][])(
  `ControlPane with show_controls=%j renders its toggle: %s`,
  (show_controls, shown) => {
    const target = mount_in_test(ControlPane, { show_controls, controls_name: `test` })
    flushSync()
    expect(target.querySelector(`.test-controls-toggle`) !== null).toBe(shown)
  },
)

// Closed panes cost nothing, but once opened their controls keep state across close/reopen
test(`ControlPane mounts children on first open and keeps them mounted`, async () => {
  const state = $state({ controls_open: false })
  const children = createRawSnippet(() => ({ render: () => `<input class="pane-input" />` }))
  mount_in_test(ControlPane, bind_props({ controls_name: `test`, children }, state))
  flushSync()
  const toggle = doc_query<HTMLButtonElement>(`.test-controls-toggle`)
  expect(document.querySelector(`.pane-input`)).toBeNull()

  await fire(toggle)
  expect([state.controls_open, toggle.getAttribute(`aria-expanded`)]).toStrictEqual([
    true,
    `true`,
  ])
  const input = doc_query<HTMLInputElement>(`.pane-input`)
  input.value = `edited`

  await fire(toggle)
  expect([state.controls_open, toggle.getAttribute(`aria-expanded`)]).toStrictEqual([
    false,
    `false`,
  ])
  state.controls_open = true
  flushSync()
  expect(doc_query<HTMLInputElement>(`.pane-input`)).toBe(input)
  expect(input.value).toBe(`edited`)
})
