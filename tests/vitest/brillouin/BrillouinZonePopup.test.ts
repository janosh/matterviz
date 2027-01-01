import type * as bz_component from '#lib/brillouin/BrillouinZone.svelte'
import BrillouinZonePopup from '#lib/brillouin/BrillouinZonePopup.svelte'
import BrillouinZoneTooltip from '#lib/brillouin/BrillouinZoneTooltip.svelte'
import type { Matrix3x3 } from '#lib/math.ts'
import { type ComponentProps, flushSync, mount } from 'svelte'
import { expect, test, vi } from 'vite-plus/test'
import { doc_query } from '../setup.ts'

// Pass-through spy recording the zone's props (its WebGPU scene does not render here)
type BZProps = ComponentProps<typeof bz_component.default>
const bz_spy = vi.hoisted(() => ({ props: undefined as BZProps | undefined }))
vi.mock(`#lib/brillouin/BrillouinZone.svelte`, async (import_original) => {
  const original = await import_original<typeof bz_component>()
  const BrillouinZone = (...args: Parameters<typeof original.default>) => {
    bz_spy.props = args[1]
    return original.default(...args)
  }
  return { default: BrillouinZone }
})

// The dismissal/drag shell is covered by tests/vitest/overlays/FloatingPopup.test.ts
// cubic reciprocal lattice, |b| = 1: the zone is a unit cube
const k_lattice: Matrix3x3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
]
const points: ComponentProps<typeof BrillouinZonePopup>[`points`] = [
  { label: `K`, frac_coords: [3 / 8, 3 / 8, 3 / 4], position: [0.5, 0.5, 0] },
  { label: `U`, frac_coords: [5 / 8, 1 / 4, 5 / 8], position: [0, 0.5, 0.5] },
  // repeated label: the list must not be keyed by label
  { label: `U`, frac_coords: [1 / 4, 5 / 8, 5 / 8], position: [0.5, 0, 0.5] },
]

test(`lists every marked point and closes from its own button`, () => {
  const on_close = vi.fn()
  mount(BrillouinZonePopup, {
    target: document.body,
    props: { k_lattice, points, on_close, width: 200, height: 150, class: `custom` },
  })
  flushSync()

  const popup = doc_query(`.bz-popup`)
  expect(popup.classList.contains(`floating-popup`)).toBe(true)
  expect(popup.classList.contains(`custom`)).toBe(true)

  // one entry per point sharing the clicked x (a K | U discontinuity label)
  const stats = doc_query(`.bz-popup-stats`)
  expect(
    [...stats.querySelectorAll(`strong`)].map((element) => element.textContent),
  ).toStrictEqual([`K`, `U`, `U`])
  // Cartesian and fractional rows come from the shared KCoords tooltip rows
  expect(stats.querySelectorAll(`.k-coord-row`)).toHaveLength(6)
  expect(stats.textContent).toContain(`(0.5, 0.5, 0)`)
  expect(stats.textContent).toContain(`(0.375, 0.375, 0.75)`)

  // the zone is built from the k lattice alone: no structure, no file-drop empty state
  expect(document.querySelector(`.bz-popup .brillouin-zone .empty-state`)).toBeNull()
  const bz_style = doc_query(`.bz-popup .brillouin-zone`).style
  expect(bz_style.getPropertyValue(`--bz-width`)).toBe(`200px`)
  expect(bz_style.getPropertyValue(`--bz-height`)).toBe(`150px`)

  doc_query<HTMLButtonElement>(`.bz-popup-close .close-btn`).click()
  expect(on_close).toHaveBeenCalledOnce()
})

// a 70px gizmo would crowd the small popup zone; bz_props can still ask for one
test.each([
  [{}, { gizmo: false }],
  [{ scene_controls: { gizmo: true, fov: 30 } }, { gizmo: true, fov: 30 }],
])(`bz_props %o gives the zone scene_controls %o`, (bz_props, expected) => {
  mount(BrillouinZonePopup, { target: document.body, props: { k_lattice, points, bz_props } })
  flushSync()
  expect(bz_spy.props?.scene_controls).toStrictEqual(expected)
})

test(`a singular reciprocal lattice shows the error where the zone would be`, () => {
  const on_close = vi.fn()
  // parsers only check for finite entries, so a degenerate lattice can reach the popup
  const singular: Matrix3x3 = [
    [1, 0, 0],
    [2, 0, 0],
    [0, 0, 1],
  ]
  mount(BrillouinZonePopup, {
    target: document.body,
    props: { k_lattice: singular, points, on_close },
  })
  flushSync()
  expect(doc_query(`.bz-popup .viewer-error`).textContent).toMatch(/singular/)
  // the point list and close button still work
  expect(doc_query(`.bz-popup-stats`).querySelectorAll(`strong`)).toHaveLength(3)
  doc_query<HTMLButtonElement>(`.bz-popup-close .close-btn`).click()
  expect(on_close).toHaveBeenCalledOnce()
})

// the IBZ volume and symmetry fraction show only on the wedge, next to the zone's volume
test.each([
  [false, [`BZVolume:8Å−3`]],
  [true, [`BZVolume:8Å−3`, `IBZVolume:0.1667Å−3`, `Symmetry:1/48ofBZ`]],
])(`BrillouinZoneTooltip is_ibz=%s`, (is_ibz, expected) => {
  const hover_data = {
    position_cartesian: [0, 0, 0],
    position_fractional: [0, 0, 0],
    screen_position: { x: 0, y: 0 },
    is_ibz,
    bz_order: 1,
    bz_volume: 8,
    ibz_volume: 1 / 6,
    symmetry_multiplicity: 48,
  } satisfies ComponentProps<typeof BrillouinZoneTooltip>[`hover_data`]
  mount(BrillouinZoneTooltip, { target: document.body, props: { hover_data } })
  const text = document.body.textContent?.replaceAll(/\s+/g, ``) ?? ``
  for (const line of expected) expect(text).toContain(line)
  expect(text.includes(`IBZVolume`)).toBe(is_ibz)
})
