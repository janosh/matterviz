import type { SaedOptions, SaedPatternData, SaedSpot } from '#lib/xrd/index.ts'
import type { Vec3 } from '#lib/math.ts'
import { rects_overlap } from '#lib/plot/core/layout.ts'
import { DEFAULT_FONT_SPEC } from '#lib/plot/core/text-metrics.ts'
import { measure_text_width } from '#lib/plot/core/tick-layout.ts'
import { compute_saed_pattern } from '#lib/xrd/saed.ts'
import SaedPattern from '#lib/xrd/SaedPattern.svelte'
import { mount, tick, unmount } from 'svelte'
import { expect, test, vi } from 'vite-plus/test'
import {
  bind_props,
  count_attribute_updates,
  export_via_pane,
  mount_in_test,
  query,
  resize_element,
  settle,
} from '../setup.ts'
import { make_crystal } from '../test-fixtures.ts'

// Simple cubic Al, by default down [001]: a square net of hk0 spots, strongest first
const crystal = make_crystal(4, [{ element: `Al`, abc: [0, 0, 0], label: `A1` }])
const saed = (options: SaedOptions = {}): SaedPatternData =>
  compute_saed_pattern(crystal, { zone_axis: [0, 0, 1], max_g: 0.6, ...options })
const pattern = saed()

test(`spots expose hover and a toggling pin matched by hkl, by pointer and keyboard`, async () => {
  const [first, second, third] = pattern.spots
  // pinned as a structurally equal copy, as a recomputed pattern would hand back
  const state = $state<{
    pattern: SaedPatternData
    hovered_spot: SaedSpot | null
    selected_spot: SaedSpot | null
  }>({ pattern, hovered_spot: null, selected_spot: { ...third, hkl: [...third.hkl] } })
  const component = mount(SaedPattern, { target: document.body, props: bind_props({}, state) })
  await resize_element(query(document.body, `.saed-pattern`), 400, 400)
  const circles = [...document.querySelectorAll<SVGCircleElement>(`circle.spot`)]
  expect(circles).toHaveLength(pattern.spots.length)
  const flags = (attr: string, value: string) =>
    circles.map((circle) => circle.getAttribute(attr) === value)
  const only = (spot_idx: number) => circles.map((_, idx) => idx === spot_idx)
  expect(flags(`aria-pressed`, `true`)).toEqual(only(2))

  const updates = count_attribute_updates(circles)
  circles[1].dispatchEvent(new MouseEvent(`mouseenter`))
  await tick()
  expect(state.hovered_spot).toEqual(second)
  expect(circles[1].classList.contains(`hovered`)).toBe(true)
  // only the hovered spot re-applies its attributes, not every spot
  expect(updates.map(Boolean)).toEqual(only(1))
  circles[1].dispatchEvent(new MouseEvent(`mouseleave`))
  expect(state.hovered_spot).toBeNull()

  // a click moves the pin, a second click on the pinned spot releases it
  for (const expected of [second, null]) {
    circles[1].dispatchEvent(new MouseEvent(`click`, { bubbles: true }))
    await tick()
    expect(state.selected_spot).toEqual(expected)
    expect(flags(`aria-pressed`, `true`)).toEqual(only(expected ? 1 : -1))
  }

  // one tab stop; focus is the keyboard's hover, arrows step and Enter pins
  expect(flags(`tabindex`, `0`)).toEqual(only(0))
  circles[0].focus()
  await tick()
  expect(state.hovered_spot).toEqual(first)
  circles[0].dispatchEvent(new KeyboardEvent(`keydown`, { key: `ArrowRight`, bubbles: true }))
  await tick()
  expect(document.activeElement).toBe(circles[1])
  expect(state.hovered_spot).toEqual(second)
  circles[1].dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }))
  await tick()
  expect(state.selected_spot).toEqual(second)
  expect(circles[1].getAttribute(`aria-label`)).toBe(`(${second.hkl.join(`, `)}), ZOLZ`)

  // a new pattern re-resolves hover and pin by hkl: one still holding that reflection (down
  // [100], at another in-plane position) hands back its own spot, one lacking it drops both
  const side_view = saed({ zone_axis: [1, 0, 0] })
  const resolved = side_view.spots.find((spot) => spot.hkl.join(`,`) === second.hkl.join(`,`))
  expect(resolved?.position_2d).not.toEqual(second.position_2d)
  state.pattern = side_view
  await tick()
  expect(state).toMatchObject({ hovered_spot: resolved, selected_spot: resolved })
  state.pattern = saed({ zone_axis: [1, 1, 1] })
  await tick()
  expect(state).toMatchObject({ hovered_spot: null, selected_spot: null })
  await unmount(component)
})

// On a phone the spots crowd: a label stays off every spot and stronger label, or is left out
test.each([
  [600, 12],
  [160, 6],
])(`hkl labels in a %ipx pattern cover no spot or other label`, async (size, min_labels) => {
  mount_in_test(SaedPattern, { pattern, annotate_spots: 12 })
  await resize_element(query(document.body, `.saed-pattern`), size, size)
  const num = (el: Element, attr: string) => Number(el.getAttribute(attr))
  const spots = [...document.querySelectorAll(`circle.spot`)].map((el) => {
    const [cx, cy, radius] = [num(el, `cx`), num(el, `cy`), num(el, `r`)]
    return { x: cx - radius, y: cy - radius, width: 2 * radius, height: 2 * radius }
  })
  const labels = [...document.querySelectorAll(`.hkl-label`)].map((el) => ({
    x: num(el, `x`),
    y: num(el, `y`) - 9,
    width: measure_text_width(el.textContent ?? ``, { ...DEFAULT_FONT_SPEC, font_size: 10 }),
    height: 10,
  }))
  // the zone label in the corner is as much in the way as a spot
  const text_width = (selector: string, font_size: number) =>
    measure_text_width(query(document.body, selector).textContent?.trim() ?? ``, {
      ...DEFAULT_FONT_SPEC,
      font_size,
    })
  const zone_y = num(query(document.body, `.zone-label`), `y`)
  spots.push({
    x: num(query(document.body, `.zone-label`), `x`),
    y: zone_y - 10,
    width: text_width(`.zone-label`, 12),
    height: 12,
  })
  expect(labels.length).toBeGreaterThanOrEqual(min_labels)
  const covered = labels.filter((label, idx) =>
    [...spots, ...labels.slice(0, idx)].some((other) => rects_overlap(label, other)),
  )
  expect(covered).toEqual([])
})

test(`a pattern without spots overlays the shared empty state`, async () => {
  const component = mount(SaedPattern, {
    target: document.body,
    props: { pattern: { ...pattern, spots: [] } },
  })
  await resize_element(query(document.body, `.saed-pattern`), 400, 400)
  expect(
    document.querySelector(`.saed-pattern .empty-state.overlay[role="status"]`)?.textContent,
  ).toMatch(/No reflections satisfy the excitation condition/)
  // the pattern's one piece of chrome, which export_formats=[] removes
  expect(document.querySelector(`.saed-pattern button.export-toggle`)).not.toBeNull()
  await unmount(component)
  mount_in_test(SaedPattern, { pattern, export_formats: [] })
  expect(document.querySelector(`.saed-pattern button.export-toggle`)).toBeNull()
  document.body.innerHTML = ``
  // besides its images, the pattern as given (spots, zone axis, wavelength) as JSON
  const on_export = vi.fn()
  mount_in_test(SaedPattern, { pattern, on_export })
  const result = await export_via_pane(on_export, `JSON`)
  expect(result.offered).toEqual([`PNG`, `WebP`, `JPEG`, `SVG`, `JSON`])
  expect(result.filename).toBe(`saed-pattern.json`)
  expect(result.data).toBe(JSON.stringify(pattern, null, 2))
  expect(pattern.spots.length).toBeGreaterThan(0)
})

test(`computes the pattern of a structure, keeping the pin across option edits`, async () => {
  const state = $state<{
    structure?: typeof crystal
    zone_axis?: Vec3
    crystal_thickness?: number
    debye_waller_factors?: { Al: number }
    intensity_tol?: number
    pattern?: SaedPatternData
    selected_spot: SaedSpot | null
    error_msg?: string
  }>({
    structure: undefined,
    zone_axis: undefined,
    crystal_thickness: undefined,
    debye_waller_factors: undefined,
    intensity_tol: undefined,
    pattern: undefined,
    selected_spot: null,
    error_msg: undefined,
  })
  const root = mount_in_test(SaedPattern, bind_props({ max_g: 0.6 }, state))
  expect(root.textContent).toContain(`No structure to diffract`)
  const edit = async (values: Partial<typeof state>) => {
    Object.assign(state, values)
    await settle(6)
  }
  await edit({ structure: crystal })
  expect(state.pattern).toEqual(pattern)
  await edit({ selected_spot: state.pattern?.spots[1], crystal_thickness: 20 })
  const thinner = saed({ crystal_thickness: 20 })
  expect(state.pattern).toEqual(thinner)
  const pin = thinner.spots.find(({ hkl }) => `${hkl}` === `${pattern.spots[1].hkl}`)
  expect(state.selected_spot).toEqual(pin)
  expect(pin?.excitation_error).toBe(pattern.spots[1].excitation_error)
  const damping = { debye_waller_factors: { Al: 2 }, intensity_tol: 20 }
  await edit(damping)
  const damped = saed({ crystal_thickness: 20, ...damping })
  expect(damped.spots.length).toBeLessThan(thinner.spots.length)
  expect(state.pattern).toEqual(damped)
  // an error ends the pattern, and with it the pin
  await edit({ zone_axis: [0.5, 0, 0] })
  expect(state.selected_spot).toBeNull()
  expect([state.pattern, state.error_msg]).toEqual([
    undefined,
    expect.stringContaining(`Expected three integer components`),
  ])
  expect(root.textContent).toContain(state.error_msg)
  await edit({ structure: undefined })
  expect(root.textContent).toContain(`No structure to diffract`)
  await edit({ structure: crystal, zone_axis: [1, 0, 0] })
  expect(state.pattern?.zone_axis).toEqual([1, 0, 0])
  expect(root.querySelector(`.saed-pattern`)?.getAttribute(`aria-busy`)).toBe(`false`)
})
