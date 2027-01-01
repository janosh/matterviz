import element_data from '#lib/element/data.ts'
import ElementTile from '#lib/element/ElementTile.svelte'
import { SPLIT_LAYOUTS, SPLIT_LINES, SPLIT_SHAPES } from '#lib/element/helpers.ts'
import type { SplitLayout } from '#lib/element/index.ts'
import { DEFAULT_CATEGORY_COLORS } from '#lib/colors/index.ts'
import { colors } from '#lib/state.svelte.ts'
import { type ComponentProps, flushSync, mount, tick } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import { doc_query } from '../setup.ts'

const rand_element = element_data[0]
const TEST_COLORS = [`red`, `green`, `blue`, `yellow`] as const
const mount_tile = (
  props: Omit<ComponentProps<typeof ElementTile>, `element`> = {},
): ReturnType<typeof mount> =>
  mount(ElementTile, { target: document.body, props: { element: rand_element, ...props } })

describe(`ElementTile`, () => {
  test(`renders name, symbol, number, category and forwards rest props`, () => {
    mount_tile({ 'data-testid': `custom-test-id`, 'aria-label': `Custom aria label` })
    expect(doc_query(`.name`).textContent).toBe(rand_element.name)
    expect(doc_query(`.symbol`).textContent).toBe(rand_element.symbol)
    expect(doc_query(`.number`).textContent).toBe(rand_element.number.toString())
    expect(document.querySelector(`.value`)).toBeNull()
    const node = doc_query(`.element-tile`)
    expect(node.getAttribute(`data-category`)).toBe(rand_element.category)
    expect(node.getAttribute(`data-testid`)).toBe(`custom-test-id`)
    expect(node.getAttribute(`aria-label`)).toBe(`Custom aria label`)
    // a plain tile is not interactive
    expect(node.getAttribute(`tabindex`)).toBeNull()
    expect(node.getAttribute(`role`)).toBeNull()
  })

  test(`a tile with onclick is a keyboard-operable button`, () => {
    const [onclick, onkeydown] = [vi.fn(), vi.fn()]
    mount_tile({ onclick, onkeydown })
    const node = doc_query(`.element-tile`)
    expect([node.getAttribute(`role`), node.getAttribute(`tabindex`)]).toStrictEqual([
      `button`,
      `0`,
    ])
    // dispatchEvent returns false when the default was prevented
    const press = (key: string) =>
      !node.dispatchEvent(
        new KeyboardEvent(`keydown`, { key, bubbles: true, cancelable: true }),
      )
    expect([press(`Enter`), press(` `), press(`a`)]).toStrictEqual([true, true, false])
    expect([onkeydown.mock.calls.length, onclick.mock.calls.length]).toStrictEqual([3, 2])
    const click = { element: rand_element, event: expect.any(MouseEvent) }
    expect(onclick).toHaveBeenLastCalledWith(click)
  })

  test(`renders as anchor when href is provided`, () => {
    const href = `/element/${rand_element.symbol}`
    mount_tile({ href })
    const node = doc_query(`.element-tile`)
    expect(node.tagName).toBe(`A`)
    expect(node.getAttribute(`href`)).toBe(href)
    expect([node.getAttribute(`role`), node.getAttribute(`tabindex`)]).toStrictEqual([
      `link`,
      `0`,
    ])
  })

  // each show_* flag independently toggles its span; label replaces the element name
  test.each([
    [{}, `${rand_element.number} ${rand_element.symbol} ${rand_element.name}`],
    [{ show_number: false, show_name: false, show_symbol: false }, ``],
    [{ show_name: false }, `${rand_element.number} ${rand_element.symbol}`],
    [{ show_number: false, show_symbol: false }, rand_element.name],
    [{ label: `Custom Label` }, `${rand_element.number} ${rand_element.symbol} Custom Label`],
  ])(`props %j render text %j`, (props, expected) => {
    mount_tile(props)
    const actual_text = doc_query(`.element-tile`).textContent?.replaceAll(/\s+/g, ` `).trim()
    expect(actual_text).toBe(expected)
  })

  // a segment value replaces the name; float_fmt formats it (empty string = format_num default)
  test.each([
    [42.5, undefined, `42.5`],
    [0, undefined, `0`],
    [42.123456, `.2f`, `42.12`],
    [42.123, ``, `42.1`],
  ])(`segment value %s with float_fmt %j shows %s`, (value, float_fmt, expected) => {
    mount_tile({ segments: [{ value }], float_fmt })
    expect(doc_query(`.value`).textContent).toBe(expected)
    expect(document.querySelector(`.name`)).toBeNull()
  })

  test(`applies segment color, explicit text_color, style and symbol_style`, () => {
    const symbol_style = `font-weight: bold; color: purple;`
    mount_tile({
      segments: [{ color: `#000000` }], // dark background would otherwise get white text
      text_color: `#ff0000`,
      style: `border: 2px solid green; padding: 10px;`,
      symbol_style,
    })
    const node = doc_query(`.element-tile`)
    expect(node.style.backgroundColor).toBe(`#000000`)
    expect(node.style.color).toBe(`#ff0000`)
    expect(node.getAttribute(`style`)).toContain(`border: 2px solid green`)
    expect(node.getAttribute(`style`)).toContain(`padding: 10px`)
    expect(doc_query(`.symbol`).getAttribute(`style`)).toBe(symbol_style)
  })

  test.each([true, false])(`applies active class when active=%s`, (active) => {
    // a host's class joins the tile's own instead of replacing it
    mount_tile({ active, text_color: `white`, class: `host-tile` })

    const node = doc_query(`.element-tile`)
    expect(node.classList.contains(`active`)).toBe(active)
    // an element, not a pseudo-element, which exported figures would leave out
    expect(node.querySelectorAll(`.outline`)).toHaveLength(Number(active))
    expect(node.classList.contains(`host-tile`)).toBe(true)
    expect(getComputedStyle(node).color).toBe(`white`)
  })

  describe(`multi-value support`, () => {
    const test_cases: {
      name: string
      value: number[]
      segments: string[]
      positions: string[]
      split_layout?: SplitLayout
    }[] = [
      {
        name: `automatic diagonal`,
        value: [0, 20], // 0 is a real value and keeps its label
        segments: [`polygon(0% 0%, 100% 0%, 0% 100%)`, `polygon(100% 0%, 100% 100%, 0% 100%)`],
        positions: [`top-left`, `bottom-right`],
      },
      {
        name: `automatic horizontal`,
        value: [1, 2, 3],
        segments: [`0% 0% 66.67% 0%`, `33.33% 0% 33.33% 0%`, `66.67% 0% 0% 0%`],
        positions: [`bar-top-left`, `bar-middle-right`, `bar-bottom-left`],
      },
      {
        name: `automatic quadrant`,
        value: [1, 2, 3, 4],
        segments: [`0% 50% 50% 0%`, `0% 0% 50% 50%`, `50% 50% 0% 0%`, `50% 0% 0% 50%`],
        positions: [
          `value-quadrant-tl`,
          `value-quadrant-tr`,
          `value-quadrant-bl`,
          `value-quadrant-br`,
        ],
      },
      {
        name: `explicit vertical`,
        value: [1, 2, 3],
        split_layout: `vertical`,
        segments: [`0% 66.67% 0% 0%`, `0% 33.33% 0% 33.33%`, `0% 0% 0% 66.67%`],
        positions: [`bar-left-top`, `bar-middle-bottom`, `bar-right-top`],
      },
      {
        name: `explicit triangular`,
        value: [1, 2, 3, 4],
        split_layout: `triangular`,
        segments: [
          `polygon(0% 0%, 100% 0%, 50% 50%)`,
          `polygon(100% 0%, 100% 100%, 50% 50%)`,
          `polygon(100% 100%, 0% 100%, 50% 50%)`,
          `polygon(0% 100%, 0% 0%, 50% 50%)`,
        ],
        positions: [
          `triangle-top-pos`,
          `triangle-right-pos`,
          `triangle-bottom-pos`,
          `triangle-left-pos`,
        ],
      },
    ]

    test.each(test_cases)(
      `renders $name layout`,
      ({ value, split_layout, segments, positions }) => {
        mount_tile({
          segments: value.map((segment_value, idx) => ({
            color: TEST_COLORS[idx],
            value: segment_value,
          })),
          split_layout,
        })

        // rects as pixel-snapping insets, other shapes clipped (to 2 decimals)
        const shapes = [...document.querySelectorAll<HTMLElement>(`.segment`)].map(
          ({ style }) =>
            (style.clipPath || style.inset).replaceAll(/\d+\.\d+/g, (num) =>
              String(Math.round(100 * Number(num)) / 100),
            ),
        )
        expect(shapes).toStrictEqual(segments)
        const labels = positions.map((cls) => doc_query(`.multi-value.${cls}`))
        expect(labels.map((label) => label.textContent)).toStrictEqual(value.map(String))
        // the label length drives the CSS shrink that keeps e.g. 0.0000899 inside the tile
        expect(
          labels.map((label) => label.style.getPropertyValue(`--value-chars`)),
        ).toStrictEqual(value.map((val) => String(String(val).length)))
        expect(doc_query(`.element-tile`).style.backgroundColor).toBe(`transparent`)
        expect(document.querySelector(`.number`)).toBeNull()
      },
    )

    // equal colors paint one flat fill, whose segments still need telling apart
    test.each(test_cases)(
      `split_lines separate segments of equal color in $name layout`,
      ({ value, split_layout }) => {
        const segments = value.map((val) => ({ value: val, color: `red` }))
        mount_tile({ segments, split_layout, split_lines: true, backdrop: `#123456` })
        expect(document.querySelector(`.segment`)).toBeNull()
        const layout = split_layout ?? SPLIT_LAYOUTS[value.length][0]
        // a second copy blurs behind the symbol, unless three labels cover that
        const n_copies = value.length === 3 ? 1 : 2
        expect(
          [...document.querySelectorAll(`.split-lines path`)].map((path) => [
            path.getAttribute(`d`),
            path.getAttribute(`stroke`),
          ]),
        ).toStrictEqual(
          Array.from({ length: n_copies }, () => [SPLIT_LINES[layout], `#123456`]),
        )
        // lines end where two segments meet at the tile's edge
        const corners = SPLIT_SHAPES[layout].flatMap((shape) =>
          shape.map((corner) => corner.join(` `)),
        )
        const shared = corners.filter(
          (corner, idx) => corner !== `50 50` && corners.indexOf(corner) !== idx,
        )
        expect(SPLIT_LINES[layout].split(/[ML]/).slice(1).toSorted()).toStrictEqual(
          shared.toSorted(),
        )
      },
    )

    test.each([
      [true, [1, 2, 3], false],
      [false, [1, 2, 3], undefined],
      [undefined, [undefined, undefined, undefined], false],
      [undefined, [1, undefined, 3], false],
      [undefined, [undefined, 2, undefined], true],
    ])(`show_symbol=%s with values %j: covered=%s`, (show_symbol, values, covered) => {
      const segments = values.map((value, idx) => ({ value, color: TEST_COLORS[idx] }))
      mount_tile({ segments, show_symbol })
      expect(document.querySelector(`.symbol`)?.classList.contains(`covered`)).toBe(covered)
    })

    // oxfmt-ignore
    test.each([
      [`one value`, [{ value: 42 }], undefined, true],
      [`multiple colors without values`, [{ color: `red` }, { color: `green` }], undefined, true],
      [`multiple values`, [{ value: 1 }, { value: 2 }], undefined, false],
      [`explicitly shown`, [{ value: 1 }, { value: 2 }], true, true],
      [`explicitly hidden`, [{ value: 42 }], false, false],
    ])(`atomic number: %s`, (_desc, segments, show_number, expected) => {
      mount_tile({ segments, show_number })
      expect(Boolean(document.querySelector(`.number`))).toBe(expected)
    })
  })

  describe(`background color fallback`, () => {
    test(`segment values and omitted colors are explicit`, () => {
      mount_tile({ segments: [{ value: `#ff0000` }, { color: `white`, value: 2 }] })

      const [first_segment] = document.querySelectorAll<HTMLElement>(`.segment`)
      const [first_value] = document.querySelectorAll<HTMLElement>(`.multi-value`)
      expect(first_segment.style.backgroundColor).toBe(
        DEFAULT_CATEGORY_COLORS[rand_element.category],
      )
      expect([first_value.textContent, first_value.style.color]).toStrictEqual([
        `#ff0000`,
        `black`,
      ])
    })

    test(`empty segments paint the reactive category color`, async () => {
      const { category } = rand_element
      mount_tile({ segments: [] })
      const node = doc_query(`.element-tile`)
      expect(node.style.backgroundColor).toBe(DEFAULT_CATEGORY_COLORS[category])
      try {
        colors.category[category] = `#abcdef`
        await tick()
        expect(node.style.backgroundColor).toBe(`#abcdef`)
      } finally {
        colors.category[category] = DEFAULT_CATEGORY_COLORS[category]
      }
    })
  })

  const colored_segments = (n_segments: number) =>
    Array.from({ length: n_segments }, (_unused, idx) => ({ color: `rgb(${idx}, 0, 0)` }))
  test(`5 segments render the first 4 with a warning`, () => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    mount_tile({ segments: colored_segments(5) })
    expect(document.querySelectorAll(`.segment`)).toHaveLength(4)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`at most 4 segments`))
  })

  // a layout for another segment count throws, as SplitLegend does for the same labels; an
  // unsplit tile ignores it (PeriodicTable passes one layout to every tile, placeholders too)
  test.each([
    [0, `vertical`, null],
    [1, `vertical`, null],
    [2, `quadrant`, `(diagonal)`],
    [3, `triangular`, `(horizontal, vertical)`],
    [4, `vertical`, `(quadrant, triangular)`],
  ] as const)(`%s segments with split_layout=%s`, (n_segments, split_layout, valid) => {
    const render_tile = () =>
      mount_tile({ segments: colored_segments(n_segments), split_layout })
    if (valid === null) expect(render_tile).not.toThrow()
    else
      expect(render_tile).toThrow(
        `ElementTile split_layout "${split_layout}" is not valid for ${n_segments} segments of H ${valid}`,
      )
  })

  test.each([
    [`string`, `†`, `†`, `†`, ``, ``],
    [
      `object with title and color`,
      { text: `TP`, title: `triple point, not 1 atm`, color: `rgb(0, 0, 0)` },
      `TP`,
      `triple point, not 1 atm`,
      `rgb(0, 0, 0)`,
      `white`, // contrasting text on a set background
    ],
  ] as const)(
    `badge from a %s: text, accessible title, colors`,
    (_kind, badge, text, title, bg, fg) => {
      mount_tile({ badge })
      const node = doc_query(`.element-tile .badge`)
      expect(node.textContent).toBe(text)
      expect([node.getAttribute(`role`), node.getAttribute(`aria-label`)]).toStrictEqual([
        `img`,
        title,
      ])
      expect(node.getAttribute(`title`)).toBe(title)
      expect([node.style.backgroundColor, node.style.color]).toStrictEqual([bg, fg])
    },
  )

  // The badge takes a spot no value label holds (quadrant splits label the top-right corner,
  // so their badge sits right-center; vertical stripes are full-height rotated labels, so it
  // sits bottom-left below the left one); without value labels it stays top-right. Each
  // label's --value-room (characters it fits before shrinking) keeps labels sharing a row
  // apart and shrinks the one beside the badge (null: no badge).
  // oxfmt-ignore
  test.each([
    [0, undefined, true, `badge-top-right`, []],
    [2, undefined, true, `badge-top-right`, [5.5, 7]],
    [2, undefined, true, null, [7, 7]],
    [3, `horizontal`, true, `badge-top-right`, [5.5, 7, 7]],
    [3, `vertical`, true, `badge-bottom-left`, [6, 7, 7]],
    [3, `vertical`, true, null, [7, 7, 7]],
    [3, `vertical`, false, `badge-top-right`, []],
    [4, `quadrant`, true, `badge-right-center`, [4, 4, 4, 4]],
    [4, `triangular`, true, `badge-top-right`, [3.5, 4, 7, 4]],
    [4, `triangular`, true, null, [7, 4, 7, 4]],
  ] as const)(
    `badge on %i segments (%s, values=%s) sits at %s, label rooms %j`,
    (n_segments, split_layout, with_values, position, rooms) => {
      const segments = Array.from({ length: n_segments }, (_unused, idx) => ({
        color: `rgb(${idx}, 0, 0)`,
        value: with_values ? -1234.5 : undefined,
      }))
      mount_tile({ segments, split_layout, badge: position ? `TP` : undefined })
      const badge = document.querySelector(`.element-tile .badge`)
      expect(
        badge && [...badge.classList].filter((name) => name.startsWith(`badge-`)),
      ).toStrictEqual(position && [position])
      const labels = [...document.querySelectorAll<HTMLElement>(`.multi-value`)]
      expect(labels.map((label) => Number(label.style.getPropertyValue(`--value-room`)))).toStrictEqual(
        rooms,
      )
    },
  )

  // a stripe is a third of the tile wide, too narrow for a 7-character label to shrink into
  // readably, so vertical labels run up their stripe's height, centered in it
  test(`vertical split labels are rotated and centered in their stripes`, () => {
    mount_tile({
      segments: [1, 2, 3].map((value) => ({ value, color: `rgb(${value}, 0, 0)` })),
      split_layout: `vertical`,
    })
    flushSync() // injected component CSS lands in document.head from an effect
    const css = document.head.innerHTML.replaceAll(/\s+/g, ` `)
    const rule = (selector: string) =>
      new RegExp(`${selector}[^{]*\\{([^}]*)\\}`).exec(css)?.[1] ?? ``
    expect(rule(`\\.bar-right-top\\.svelte-[\\w-]+`)).toMatch(/writing-mode: vertical-rl/)
    expect(rule(`\\.bar-right-top\\.svelte-[\\w-]+`)).toMatch(/rotate\(180deg\)/)
    for (const [cls, left] of [
      [`bar-left-top`, `16.67%`],
      [`bar-middle-bottom`, `50%`],
      [`bar-right-top`, `83.33%`],
    ])
      expect(css).toMatch(new RegExp(`\\.${cls}\\.svelte-[\\w-]+ \\{[^}]*left: ${left}`))
  })

  test.each([``, `  `, { title: `no text` }, null])(
    `badge %j without text throws`,
    (badge) => {
      expect(() => mount_tile({ badge: badge as never })).toThrow(
        `Tile badge needs non-empty text`,
      )
    },
  )
})
