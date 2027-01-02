import FillArea from '#lib/plot/core/components/FillArea.svelte'
import type { FillGradient, FillRegion } from '#lib/plot/core/types.ts'
import { type ComponentProps, mount } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import { doc_query, fire, keydown, mouse } from '../setup.ts'

const mock_x_scale = Object.assign((val: number) => val * 10, {
  invert: (pixel_x: number) => pixel_x / 10,
})
const mock_y_scale = Object.assign((val: number) => 100 - val * 10, {
  invert: (pixel_y: number) => (100 - pixel_y) / 10,
})

const base_region: FillRegion = {
  id: `test-fill`,
  label: `Test Fill Region`,
  upper: { type: `constant`, value: 10 },
  lower: { type: `constant`, value: 0 },
  // not the component default (steelblue) so the explicit-fill test can tell them apart
  fill: `tomato`,
  fill_opacity: 0.3,
}

const sample_paths = {
  area: `M0,0L100,0L100,100L0,100Z`,
  upper: `M0,0L100,0`,
  lower: `M100,100L0,100`,
}

const mount_fill = (props: Partial<ComponentProps<typeof FillArea>> = {}) =>
  mount(FillArea, {
    target: document.body,
    props: {
      region: base_region,
      region_idx: 0,
      paths: sample_paths,
      clip_path_id: `clip-0`,
      x_scale_fn: mock_x_scale,
      y_scale_fn: mock_y_scale,
      ...props,
    },
  })

describe(`FillArea`, () => {
  // a hover handler alone must also put the region in the tab order for keyboard users;
  // without a label the aria-label falls back to the region index
  test.each([
    [`a click handler`, `0`, { on_click: () => {} }],
    [`a hover handler only`, `0`, { on_hover: () => {} }],
    [`no handlers`, `-1`, {}],
  ])(`a region with %s has tabindex %s`, (_name, expected, handlers) => {
    mount_fill({ ...handlers, region: { ...base_region, label: undefined }, region_idx: 5 })
    const region = doc_query(`g.fill-region`)
    expect(region.getAttribute(`tabindex`)).toBe(expected)
    expect(region.getAttribute(`aria-label`)).toBe(`Fill region 6`)
  })

  // A region split by gaps renders one FillArea per segment, but N segments must not become
  // N tab stops or N pattern tiles: only the first emits <defs>, the rest share defs_id
  test.each([
    [`first segment`, true, `0`, null, 1],
    [`later segment`, false, `-1`, `true`, 0],
  ])(`a %s carries tabindex %s`, (_name, is_first_segment, tabindex, hidden, n_defs) => {
    mount_fill({
      on_hover: () => {},
      is_first_segment,
      defs_id: `plot-fill-3`,
      region: { ...base_region, pattern: `/` },
    })
    const region = doc_query(`g.fill-region`)
    expect(region.getAttribute(`tabindex`)).toBe(tabindex)
    expect(region.getAttribute(`aria-hidden`)).toBe(hidden)
    expect(region.querySelectorAll(`defs pattern`)).toHaveLength(n_defs)
    expect(doc_query(`.fill-region > path`).getAttribute(`fill`)).toMatch(
      /^url\(#plot-fill-3-pat-[0-9a-z]+\)$/,
    )
  })

  // Every hover payload comes from a pointer event, so without this a keyboard user
  // reaches the region and sees nothing
  test(`focus reports a hover at the region center, blur clears it`, async () => {
    const on_hover = vi.fn()
    mount_fill({ on_hover })
    const region = doc_query(`g.fill-region`)
    await fire(region, new FocusEvent(`focus`))
    expect(on_hover).toHaveBeenCalledOnce()
    expect(on_hover.mock.calls[0][0]).toMatchObject({ region_idx: 0 })
    await fire(region, new FocusEvent(`blur`))
    expect(on_hover).toHaveBeenLastCalledWith(null)
  })

  test.each([
    [{ fill: `tomato` }, false, `tomato`, 0.3],
    [{ fill: undefined }, false, `steelblue`, 0.3],
    [{ hover_style: { fill: `red`, fill_opacity: 0.8 } }, true, `red`, 0.8, true],
    // default emphasis: a small step, since a strong fill hides an error band's line
    [{}, true, `tomato`, 0.45, true],
    [{ fill_opacity: 1 }, true, `tomato`, 0.85, true],
    [{ hover_style: null }, true, `tomato`, 0.3, false], // background shading opts out
  ] as const)(
    `renders %j (hovered=%s) with clip and label`,
    (props, is_hovered, fill, opacity, lit = false) => {
      mount_fill({ region: { ...base_region, ...props }, is_hovered })
      const group = doc_query(`.fill-region`)
      expect(group.classList.contains(`hovered`)).toBe(lit)
      expect(group.getAttribute(`clip-path`)).toBe(`url(#clip-0)`)
      expect(group.getAttribute(`aria-label`)).toBe(`Test Fill Region`)
      const path = doc_query(`.fill-region path`)
      expect(path.getAttribute(`fill`)).toBe(fill)
      expect(Number(path.getAttribute(`fill-opacity`))).toBeCloseTo(opacity, 12)
    },
  )

  test.each([
    [{}, []],
    [
      { edge_style: {} },
      [
        [`upper`, `tomato`, `1`, null],
        [`lower`, `tomato`, `1`, null],
      ],
    ],
    [
      { edge_style: { color: `red`, width: 2 }, edge_lower: { dash: `4 2` } },
      [
        [`upper`, `red`, `2`, null],
        [`lower`, `tomato`, `1`, `4 2`],
      ],
    ],
  ] as const)(`region with %j draws edges %j`, (styles, expected) => {
    mount_fill({ region: { ...base_region, ...styles } })
    const edges = [...document.querySelectorAll(`.fill-region > .fill-edge`)].map((edge) => [
      edge.getAttribute(`d`) === sample_paths.upper ? `upper` : `lower`,
      ...[`stroke`, `stroke-width`, `stroke-dasharray`].map((attr) => edge.getAttribute(attr)),
    ])
    expect(edges).toStrictEqual(expected)
  })

  test(`pattern bakes the fill opacity into the tile so the texture stays legible`, () => {
    mount_fill({
      region: { ...base_region, fill: `rgb(70, 130, 180)`, pattern: { shape: `x`, size: 6 } },
    })
    const group = doc_query(`.fill-region`)
    const def = group.querySelector(`defs pattern`)
    expect(def?.id).toMatch(/^fill-[0-9a-f-]+-pat-[0-9a-z]+$/)
    // the tile backdrop is the region color at the region's fill opacity and the mark is
    // painted at full opacity; the texture inherits currentColor over the translucent tint
    expect(def?.querySelector(`rect`)?.getAttribute(`fill`)).toBe(`rgba(70, 130, 180, 0.3)`)
    expect(def?.querySelector(`path`)?.getAttribute(`stroke`)).toBe(`currentColor`)
    expect(def?.getAttribute(`patternTransform`)).toBe(`rotate(45)`)
    const path = group.querySelector(`:scope > path`)
    expect(path?.getAttribute(`fill`)).toBe(`url(#${def?.id})`)
    expect(path?.getAttribute(`fill-opacity`)).toBe(`1`)
  })

  // oxfmt-ignore
  const gradient_fill: FillGradient = { type: `linear`, stops: [[0, `red`], [1, `blue`]] }
  test.each([
    // a gradient has no single color to texture
    [gradient_fill, /^url\(#fill-[0-9a-f-]+-gradient\)$/, false],
    // a CSS variable cannot carry the opacity in the tile, so the mark keeps its 0.3
    [`var(--accent)`, /^url\(#fill-[0-9a-f-]+-pat-/, true],
  ])(`pattern with fill %j`, (fill, fill_attr, has_pattern) => {
    mount_fill({ region: { ...base_region, fill, pattern: `/` } })
    const path = doc_query(`.fill-region > path`)
    expect(path.getAttribute(`fill`)).toMatch(fill_attr)
    expect(path.getAttribute(`fill-opacity`)).toBe(`0.3`)
    expect(document.querySelector(`pattern`) !== null).toBe(has_pattern)
  })

  test.each<[FillGradient, Record<string, string>]>([
    [{ ...gradient_fill, angle: 45 }, { gradientTransform: `rotate(45, 0.5, 0.5)` }],
    // oxfmt-ignore
    [{ type: `radial`, center: { x: 0.3, y: 0.7 }, stops: [[0, `white`], [0.5, `gray`], [1, `black`]] }, { cx: `0.3`, cy: `0.7` }],
  ])(`renders gradient %j with its attributes and stops`, (gradient, attributes) => {
    mount_fill({ region: { ...base_region, fill: gradient } })
    const element = doc_query(`${gradient.type}Gradient`)
    for (const [name, value] of Object.entries(attributes))
      expect(element.getAttribute(name)).toBe(value)
    expect(doc_query(`.fill-region > path`).getAttribute(`fill`)).toBe(`url(#${element.id})`)
    expect(
      Array.from(element.querySelectorAll(`stop`), (stop) => [
        stop.getAttribute(`offset`),
        stop.getAttribute(`stop-color`),
      ]),
    ).toStrictEqual(gradient.stops.map(([offset, color]) => [`${offset * 100}%`, color]))
  })

  test.each([`click`, `hover`] as const)(
    `region.on_%s called alongside prop`,
    async (type) => {
      const region_handler = vi.fn()
      const prop_handler = vi.fn()
      const region = { ...base_region, [`on_${type}`]: region_handler }
      mount_fill({ region, region_idx: 2, [`on_${type}`]: prop_handler })

      const group = doc_query(`.fill-region`)
      const event_type = type === `click` ? `click` : `mouseenter`
      await fire(group, mouse(event_type, { clientX: 50, clientY: 50 }))
      for (const handler of [region_handler, prop_handler]) {
        expect(handler).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            region_idx: 2,
            region_id: `test-fill`,
            label: `Test Fill Region`,
            px: 50,
            py: 50,
            x: 5,
            y: 5,
          }),
        )
      }
      // hover also clears on mouseleave
      if (type === `hover`) {
        await fire(group, mouse(`mouseleave`))
        expect(region_handler).toHaveBeenLastCalledWith(null)
        expect(prop_handler).toHaveBeenLastCalledWith(null)
      }
    },
  )

  test.each([
    [`pointer`, base_region, { on_click: () => {} }], // on_click prop
    [`pointer`, { ...base_region, on_click: () => {} }, {}], // region.on_click
    [`grab`, { ...base_region, hover_style: { cursor: `grab` } }, { on_click: () => {} }], // override
    [`crosshair`, { ...base_region, hover_style: { cursor: `crosshair` } }, {}],
    [`default`, base_region, {}], // no click, no hover_style
  ])(`cursor is '%s'`, (expected, region, extra) => {
    mount_fill({ region, ...extra })
    expect(doc_query(`.fill-region`).style.cursor).toBe(expected)
  })

  // Enter and Space activate like a button; any other key must not fire a click, and a
  // hover-only (focusable but not clickable) region must not swallow Space's page scroll
  test.each([
    [`Enter`, 1],
    [` `, 1],
    [`a`, 0],
  ])(`keydown %j fires the click handler %i times`, async (key, n_calls) => {
    const on_click = vi.fn()
    mount_fill({ on_click })
    mount_fill({ on_hover: () => {} })
    const [clickable, hover_only] = document.querySelectorAll(`.fill-region`)
    const event = keydown(key, { cancelable: true })
    await fire(clickable, event)
    expect(event.defaultPrevented).toBe(n_calls > 0)
    const hover_only_event = keydown(key, { cancelable: true })
    await fire(hover_only, hover_only_event)
    expect(hover_only_event.defaultPrevented).toBe(false)
    expect(on_click).toHaveBeenCalledTimes(n_calls)
    if (n_calls > 0) {
      expect(on_click).toHaveBeenCalledWith(
        expect.objectContaining({ region_idx: 0, region_id: `test-fill` }),
      )
    }
  })
})
