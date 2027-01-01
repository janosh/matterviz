import ConvexHullControls from '#lib/convex-hull/ConvexHullControls.svelte'
import { hull_style_css } from '#lib/convex-hull/helpers.ts'
import { default_controls } from '#lib/convex-hull/index.ts'
import type { ConvexHullEntry } from '#lib/convex-hull/types.ts'
import { STABILITY_CLASS_CATEGORY } from '#lib/convex-hull/types.ts'
import { flushSync, mount, type ComponentProps } from 'svelte'
import { describe, expect, test } from 'vite-plus/test'
import { bind_props, doc_query, set_input } from '../setup.ts'

const mag = (magnetic_ordering?: string): ConvexHullEntry => ({
  composition: { Fe: 1, O: 1 },
  energy: -1,
  x: 0.5,
  y: -0.5,
  z: 0,
  is_element: false,
  magnetic_ordering,
})

const mount_controls = (
  props: Partial<ComponentProps<typeof ConvexHullControls>> = {},
  state: Partial<ComponentProps<typeof ConvexHullControls>> = {},
  target = document.body,
) =>
  mount(ConvexHullControls, {
    target,
    props: bind_props(
      {
        controls_open: true,
        stable_entries: [],
        unstable_entries: [],
        merged_controls: default_controls,
        ...props,
      },
      state,
    ),
  })

const magnetic_toggles = () => [
  ...document.querySelectorAll<HTMLElement>(`.category-filters .legend-item`),
]
const press = (toggle: HTMLElement, key: string): KeyboardEvent => {
  const event = new KeyboardEvent(`keydown`, { key, bubbles: true, cancelable: true })
  toggle.dispatchEvent(event)
  flushSync()
  return event
}

test(`category colors fill the legend swatches (stability classes)`, () => {
  const entry = (stability_class: string) => ({ ...mag(), stability_class })
  mount_controls({
    entry_category: STABILITY_CLASS_CATEGORY,
    stable_entries: [entry(`TP`), entry(`FN`)],
    unstable_entries: [entry(`FP`), entry(`TN`), entry(`TN`)],
  })
  expect(
    document.querySelector(`.category-filters`)?.previousElementSibling?.textContent,
  ).toBe(`Stability`)
  expect(
    magnetic_toggles().map((toggle) => [
      toggle.textContent?.trim(),
      toggle.querySelector(`svg`)?.style.fill,
    ]),
  ).toStrictEqual([
    [`TP (1)`, `#009E73`],
    [`FP (1)`, `#D55E00`],
    [`FN (1)`, `#CC79A7`],
    [`TN (2)`, `#999999`],
  ])
})

describe(`ConvexHullControls category filters (magnetic default)`, () => {
  test(`shows one toggle per ordering in data with counts, swatches, initial hidden state`, () => {
    mount_controls({
      stable_entries: [mag(`FM`), mag(`AFM`)],
      unstable_entries: [mag(`FM`), mag()], // ordering-less entry -> no toggle
      hidden_categories: [`AFM`], // initially hidden -> inactive + 0/total count
    })
    const toggles = magnetic_toggles()
    const texts = () => toggles.map((toggle) => toggle.textContent?.trim())
    expect(texts()).toStrictEqual([`FM (2)`, `AFM (0/1)`])
    expect(toggles.map((toggle) => toggle.classList.contains(`active`))).toStrictEqual([
      true,
      false,
    ])
    // Each toggle renders a non-empty SVG shape swatch (d3 paths start with M). NB: don't
    // assert via toBeTruthy() -- oxlint rewrites it to toBe(true), failing on string|null
    for (const toggle of toggles) {
      expect(toggle.querySelector(`svg path`)?.getAttribute(`d`)).toMatch(/^M/)
      expect(toggle.querySelector(`svg`)?.style.fill).toBe(``) // no category colors: currentColor
    }
    // FiM/NM absent from data -> no toggles
    expect(document.body.textContent).not.toContain(`FiM`)
    expect(document.body.textContent).not.toContain(`NM`)

    // clicking toggles visibility both ways; a hidden ordering shows shown/total
    const [fm_toggle, afm_toggle] = toggles
    afm_toggle.click()
    fm_toggle.click()
    flushSync()
    expect(texts()).toStrictEqual([`FM (0/2)`, `AFM (1)`])
    expect(toggles.map((toggle) => toggle.getAttribute(`aria-pressed`))).toStrictEqual([
      `false`,
      `true`,
    ])
    expect(fm_toggle.classList.contains(`inactive`)).toBe(true)
  })

  // preventDefault stops Space from scrolling the page on keyboard activation
  test.each([
    [`Enter`, true],
    [` `, true],
    [`a`, false],
  ])(`keydown '%s' on category toggle: toggled=%s`, (key, expect_toggled) => {
    mount_controls({ stable_entries: [mag(`FM`)] })
    const [fm_toggle] = magnetic_toggles()
    const event = press(fm_toggle, key)
    expect(event.defaultPrevented).toBe(expect_toggled)
    expect(fm_toggle.classList.contains(`inactive`)).toBe(expect_toggled)
  })

  // camera rows are data-driven per dimensionality: ternary tilts in degrees, quaternary in radians
  // oxfmt-ignore
  test.each([
    [{ elevation: 30.4, azimuth: -15.6, zoom: 1, center_x: 0, center_y: 0 },
      `Elev°|30|5|false;Azim°|-16|15|false`, `elevation`],
    [{ rotation_x: 0.456, rotation_y: -0.123, zoom: 1, center_x: 0, center_y: 0 },
      `φ|0.46|0.1|true;θ|-0.12|0.1|false`, `rotation_x`],
  ] as const)(`camera rows render and write back`, (camera, expected, key) => {
    const state = { ...camera }
    mount_controls({ camera: state })
    const camera_row = [...document.querySelectorAll<HTMLElement>(`.setting`)].find(
      (row) => row.querySelector(`.control-label`)?.textContent === `Camera`,
    )
    const inputs = [...(camera_row?.querySelectorAll<HTMLInputElement>(`input`) ?? [])]
    expect(
      inputs
        .map((input) =>
          [
            input.closest(`label`)?.textContent?.replaceAll(/\s/g, ``),
            input.value,
            input.step,
            input.hasAttribute(`min`),
          ].join(`|`),
        )
        .join(`;`),
    ).toBe(expected)
    const [first_input] = inputs
    if (!first_input) throw new Error(`missing ${expected.split(`|`)[0]} camera input`)
    set_input(first_input, `12`)
    expect(state).toMatchObject({ [key]: 12 })
    set_input(first_input, ``)
    expect(state).toMatchObject({ [key]: 12 })
  })

  test(`legend swatches read the CSS vars that hull_style_css defines on the wrapper`, () => {
    // Same wiring as the hull components: hull_style_css goes on the wrapper, the controls
    // render inside it, so each swatch must pick up its colour through the inherited var
    const wrapper = document.createElement(`div`)
    wrapper.setAttribute(`style`, hull_style_css({ stable: `#111`, unstable: `#222` }))
    document.body.append(wrapper)
    mount_controls({ stable_entries: [mag()], unstable_entries: [mag()] }, {}, wrapper)
    const swatch_background = (kind: string) =>
      getComputedStyle(doc_query(`.marker.${kind}`)).background
    expect(swatch_background(`stable`)).toBe(`#111`)
    expect(swatch_background(`unstable`)).toBe(`#222`)
  })

  test(`legend toggles and threshold inputs preserve valid display settings`, () => {
    const state = { max_hull_dist_show_phases: 0.1 }
    mount_controls({ stable_entries: [mag()], unstable_entries: [mag(), mag()] }, state)
    // no entry has a magnetic ordering, so there is no category row
    expect(document.querySelector(`.category-filters`)).toBeNull()
    // Points row (stability mode) renders stable + unstable toggles outside .category-filters
    const point_toggles = [...document.querySelectorAll<HTMLElement>(`.legend-item`)]
    const labels = () => point_toggles.map((item) => item.textContent?.trim())
    expect(labels()).toStrictEqual([`Stable (1)`, `Above hull (2/2)`])
    expect(
      [`stable`, `unstable`].map((marker, idx) =>
        point_toggles[idx].querySelector(`.marker`)?.classList.contains(marker),
      ),
    ).toStrictEqual([true, true])
    const [stable_toggle, unstable_toggle] = point_toggles
    expect(stable_toggle.getAttribute(`aria-pressed`)).toBe(`true`)
    const event = press(stable_toggle, ` `)
    expect(event.defaultPrevented).toBe(true)
    expect(stable_toggle.getAttribute(`aria-pressed`)).toBe(`false`)
    unstable_toggle.click()
    flushSync()
    // hidden stable keeps its total, hidden unstable shows 0/total
    expect(labels()).toStrictEqual([`Stable (1)`, `Above hull (0/2)`])

    const threshold = doc_query<HTMLInputElement>(
      `input[aria-label="Points threshold (eV/atom)"][type="number"]`,
    )
    for (const [draft, committed] of [
      [`0.2`, 0.2],
      [``, 0.2],
      [`-1`, 0.2],
      [`0.6`, 0.2],
      [`0`, 0],
    ] as const) {
      set_input(threshold, draft)
      flushSync()
      expect(state.max_hull_dist_show_phases).toBe(committed)
      threshold.dispatchEvent(new Event(`change`, { bubbles: true }))
      flushSync()
      expect(threshold.value).toBe(String(committed))
    }
  })

  test(`face color buttons follow hull_face_color_mode and show the swatch only for uniform`, () => {
    const buttons = () => [
      ...document.querySelectorAll<HTMLButtonElement>(`.face-color-mode-buttons button`),
    ]
    const swatch = () => document.querySelector(`input[type="color"]`)
    mount_controls({ show_hull_faces: true, hull_face_color_mode: `dominant_element` })
    // the selected mode is highlighted (active) and announced (aria-pressed) alike
    const selected = () =>
      [`.active`, `[aria-pressed="true"]`].map((state) =>
        buttons().flatMap((btn) => (btn.matches(state) ? [btn.textContent?.trim()] : [])),
      )
    expect(buttons().map((btn) => btn.textContent?.trim())).toStrictEqual([
      `Uniform`,
      `Formation energy`,
      `Element`,
      `Index`,
    ])
    expect(selected()).toStrictEqual([[`Element`], [`Element`]])
    expect(swatch()).toBeNull()
    buttons()[0].click()
    flushSync()
    expect(selected()).toStrictEqual([[`Uniform`], [`Uniform`]])
    expect(swatch()).not.toBeNull()
  })

  test(`color mode buttons swap the Points legend for the color scale picker`, () => {
    mount_controls({ stable_entries: [mag()] })
    const mode_button = (text: string) =>
      [...document.querySelectorAll<HTMLButtonElement>(`.toggle-btn`)].find(
        (btn) => btn.textContent?.trim() === text,
      )
    expect(mode_button(`Stability`)?.classList.contains(`active`)).toBe(true)
    expect(document.querySelector(`.color-scale-row`)).toBeNull()
    mode_button(`Energy above hull`)?.click()
    flushSync()
    expect(mode_button(`Energy above hull`)?.classList.contains(`active`)).toBe(true)
    expect(document.querySelector(`.color-scale-row`)).not.toBeNull()
    expect(document.querySelector(`.legend-item`)).toBeNull()
  })
})
