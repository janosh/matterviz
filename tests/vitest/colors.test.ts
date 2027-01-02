import { pick_contrast_color } from 'svelte-widgets/attachments'
import { contrast_overlays, ink_over } from '#lib/colors/overlay-contrast.ts'
import { color_stops_interpolator } from '#lib/colors/scale-names.ts'
import type { ColorStops } from '#lib/plot/core/types.ts'
import type { Paint } from '#lib/colors/index.ts'
import {
  add_alpha,
  CONTRAST_MEMO_LIMIT,
  contrast_color_memo,
  contrast_text_color,
  css_color_to_hex,
  DEFAULT_CATEGORY_COLORS,
  ELEMENT_COLOR_SCHEMES,
  get_d3_interpolator,
  is_color,
  is_color_scale,
  is_concrete_color,
  is_d3_interpolate_name,
  is_opaque_color,
  perceived_brightness,
  PLOT_COLORS,
  oklab_lightness,
  tooltip_paint,
} from '#lib/colors/index.ts'
import { ELEM_SYMBOLS } from '#lib/element/types.ts'
import { rgb as d3_rgb } from 'd3-color'
import * as d3_sc from 'd3-scale-chromatic'
import { describe, expect, it, test, vi } from 'vite-plus/test'

test(`every d3-scale-chromatic interpolate* export is a registered interpolator`, () => {
  const names = Object.keys(d3_sc).filter((name) => name.startsWith(`interpolate`))
  expect(names.length).toBeGreaterThan(20)
  for (const name of names) {
    expect(is_d3_interpolate_name(name)).toBe(true)
    if (is_d3_interpolate_name(name)) expect(get_d3_interpolator(name)).toBeTypeOf(`function`)
  }
  expect(is_d3_interpolate_name(`schemeViridis`)).toBe(false)
  // @ts-expect-error exercise the runtime guard for JavaScript callers
  expect(() => get_d3_interpolator(`invalid`)).toThrow(
    `Unknown D3 color interpolator: invalid`,
  )
})

test.each([
  [[`white`, `red`], 0.5, `rgb(255, 128, 128)`],
  [[`#000`, `#f00`, `#fff`], 0.25, `rgb(128, 0, 0)`],
  [
    [
      [0, `white`],
      [0.8, `white`],
      [1, `black`],
    ],
    0.9,
    `rgb(128, 128, 128)`,
  ],
  [[`white`, `red`], 2, `rgb(255, 0, 0)`], // clamped
] as [ColorStops, number, string][])(
  `color stops %j at %f give %s`,
  (scheme, at, expected) => {
    expect(color_stops_interpolator(scheme)(at)).toBe(expected)
    expect(is_color_scale({ scheme })).toBe(true)
  },
)

test.each([
  [[`red`], `needs at least two colors`],
  [[`red`, `nope`], `"nope" is not a hex, rgb, hsl or named color`],
  [[[0, `red`], `blue`], `is not a hex`],
  [
    [
      [0, `red`],
      [0.5, `blue`],
    ],
    `fractions must ascend from 0 to 1, got 0, 0.5`,
  ],
  [
    [
      [0, `red`],
      [0.7, `tan`],
      [0.3, `tan`],
      [1, `blue`],
    ],
    `fractions must ascend`,
  ],
])(`color stops %j throw: %s`, (scheme, message) => {
  expect(() => color_stops_interpolator(scheme as ColorStops)).toThrow(message)
  expect(is_color_scale({ scheme })).toBe(false)
})

describe(`Element Color Schemes`, () => {
  test(`all schemes have identical, complete element coverage`, () => {
    const schemes = [`Alloy`, `Dark Mode`, `Jmol`, `Muted`, `Pastel`, `Vesta`]
    expect(Object.keys(ELEMENT_COLOR_SCHEMES).toSorted()).toStrictEqual(schemes)
    const expected_keys = Object.keys(ELEMENT_COLOR_SCHEMES.Vesta).toSorted()
    expect(expected_keys).toStrictEqual(expect.arrayContaining(ELEM_SYMBOLS.slice(0, 109)))
    for (const [scheme_name, colors] of Object.entries(ELEMENT_COLOR_SCHEMES)) {
      expect(Object.keys(colors).toSorted(), `${scheme_name} coverage`).toStrictEqual(
        expected_keys,
      )
    }
  })

  test(`pastel scheme has pastel characteristics`, () => {
    for (const element of [`H`, `C`, `O`, `Fe`, `Au`]) {
      const color = ELEMENT_COLOR_SCHEMES.Pastel[element]
      const channels = [1, 3, 5].map((idx) => parseInt(color.slice(idx, idx + 2), 16))
      const lightness = (Math.max(...channels) + Math.min(...channels)) / 2
      expect(lightness, `${element} Pastel lightness`).toBeGreaterThan(120)
    }
  })
})

describe(`color constants`, () => {
  it.each<[string, readonly string[]]>([
    ...Object.entries(ELEMENT_COLOR_SCHEMES).map(([scheme, colors]): [string, string[]] => [
      `${scheme} element`,
      Object.values(colors),
    ]),
    [`category`, Object.values(DEFAULT_CATEGORY_COLORS)],
    [`plot`, PLOT_COLORS],
  ])(`%s colors are all valid 6-digit hex`, (_label, colors) => {
    for (const color of colors) expect(color).toMatch(/^#[0-9a-f]{6}$/i)
  })

  it(`PLOT_COLORS are unique`, () => {
    expect(new Set(PLOT_COLORS).size).toBe(PLOT_COLORS.length)
  })
})

describe(`is_color function`, () => {
  // oxfmt-ignore
  test.each([
    [`#ff0000`, true], [`#FF0000`, true], [`#f00`, true],
    [`#00ff00ab`, true], // 8-digit hex with alpha
    [`rgb(255, 0, 0)`, true], [`rgb(255,0,0)`, true], [`rgba(255, 0, 0, 0.5)`, true],
    // rgb/rgba are aliases, as for the browser's canvas parser used where a DOM exists
    [`rgb(255, 0, 0, 0.5)`, true], [`rgba(255, 0, 0)`, true],
    [`hsl(120, 100%, 50%)`, true], [`hsla(120, 100%, 50%, 0.8)`, true], [`var(--my-color)`, true],
    [`color(srgb 1 0 0)`, true], [`color(display-p3 1 0.5 0)`, true],
    [`var(--my-color, rgb(255 0 0))`, true], // a fallback nests parentheses
    [`var(--a, var(--b, rgb(0 0 0)))`, true],
    // the call must span the whole string, with nothing after its closing parenthesis
    [`var(--a) var(--b)`, false], [`var(--a))`, false], [`var(--a`, false],
    [`color(srgb 1 0 0) foo(1)`, false], [`var(--a); background: url(x)`, false],
    [`red`, true], [`rebeccapurple`, true], [`transparent`, true], [`currentcolor`, true],
    [`RED`, true], // named colors are case-insensitive
    [`RGB(255, 0, 0)`, true], // function names are case-insensitive
    [` #ff0000 `, true], // whitespace is trimmed
    [`pending`, false], // arbitrary words are not colors
    [`hello world`, false], [``, false], [123, false], [null, false],
    // incomplete or malformed functions and hex
    [`rgb`, false], [`var`, false], [`color`, false], [`#gg0000`, false], [`#12`, false],
    // incomplete rgb values are rejected, as are empty and non-decimal channels
    [`rgb(255, 0)`, false],
    [`rgb(,,)`, false],
    [`rgba(255, 0, 0, )`, false],
    [`rgb(0x10, 0, 0)`, false],
    [`#12345`, false], // 5-digit hex is invalid (regression vs old COLOR_FN_REGEX)
    [`#1234567`, false], // 7-digit hex is invalid (regression vs old COLOR_FN_REGEX)
  ])(`%s -> %s`, (input, expected) => {
    expect(is_color(input)).toBe(expected)
  })

  // concrete: renders with some opacity, opaque: with full opacity
  // oxfmt-ignore
  test.each([
    [`#4fc3f7`, true, true], [`rgb(79 195 247)`, true, true],
    [`rgb(79 195 247 / 50%)`, true, false], [`rgba(79, 195, 247, 0.5)`, true, false],
    [`var(--accent)`, false, false], [`currentcolor`, false, false], [`transparent`, false, false],
  ])(`%s: is_concrete_color=%s, is_opaque_color=%s`, (color, concrete, opaque) => {
    expect(is_concrete_color(color)).toBe(concrete)
    expect(is_opaque_color(color)).toBe(opaque)
  })
})

// oxfmt-ignore
test.each([
  // hex passes through lowercased, short hex expanded
  [`#ff0000`, `#ff0000`], [`#FF0000`, `#ff0000`], [`#f00`, `#ff0000`],
  // CSS color functions are parsed, alpha ignored
  [`rgb(255, 0, 0)`, `#ff0000`], [`rgb(0 128 255)`, `#0080ff`], [`rgb(0, 128, 255)`, `#0080ff`],
  [`rgba(255, 0, 0, 0.5)`, `#ff0000`], [`rgba(255, 0, 0, 0)`, `#ff0000`],
  [`hsl(0, 100%, 50%)`, `#ff0000`], [`hsl(120, 100%, 50%)`, `#00ff00`],
  [`hsla(240, 100%, 50%, 0.8)`, `#0000ff`], [`red`, `#ff0000`],
  [`green`, `#008000`], // CSS green is #008000, not #00ff00
  // transparent maps to white, whatever its case or padding
  [`transparent`, `#ffffff`], [` Transparent `, `#ffffff`],
  // unresolvable inputs (CSS vars included) return the fallback
  [undefined, `#abcdef`], [``, `#abcdef`], [`var(--color)`, `#abcdef`],
  [`not-a-color`, `#abcdef`], [`#gggggg`, `#abcdef`], [`rgb(invalid)`, `#abcdef`],
] as const)(`css_color_to_hex(%s) = %s`, (input, expected) => {
  expect(css_color_to_hex(input, `#abcdef`)).toBe(expected)
})

// oxfmt-ignore
test.each([
  [`#000000`, 0], [`#ffffff`, 1], [`#ff0000`, 0.299], [`#00ff00`, 0.587],
  [`#0000ff`, 0.114], [`#808080`, 0.502], [`#ff8000`, 0.594], [`red`, 0.299],
])(`perceived_brightness(%s) = %s`, (color, expected_brightness) => {
  expect(perceived_brightness(color)).toBeCloseTo(expected_brightness, 3)
})

describe(`pick_contrast_color`, () => {
  it(`prefers white at AA, else the higher ratio, on every element-scheme and d3-scale color`, () => {
    // independent oracle: WCAG 2 relative luminance and contrast ratio
    const luminance = (color: string): number => {
      const { r: red, g: green, b: blue } = d3_rgb(color)
      const [lin_r, lin_g, lin_b] = [red, green, blue].map((channel) => {
        const fraction = channel / 255
        return fraction <= 0.04045 ? fraction / 12.92 : ((fraction + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * lin_r + 0.7152 * lin_g + 0.0722 * lin_b
    }
    const ratio = (lum_a: number, lum_b: number) =>
      (Math.max(lum_a, lum_b) + 0.05) / (Math.min(lum_a, lum_b) + 0.05)
    const scale_names = Object.keys(d3_sc).filter(is_d3_interpolate_name)
    const backgrounds = new Set([
      ...Object.values(ELEMENT_COLOR_SCHEMES).flatMap(Object.values),
      ...PLOT_COLORS,
      ...scale_names.flatMap((name) =>
        Array.from({ length: 21 }, (_, idx) => get_d3_interpolator(name)(idx / 20)),
      ),
    ])
    expect(backgrounds.size).toBeGreaterThan(1000)
    const failures = [...backgrounds].flatMap((background) => {
      const bg_lum = luminance(background)
      const picked = pick_contrast_color({ bg_color: background })
      const [black, white] = [ratio(0, bg_lum), ratio(1, bg_lum)]
      const picked_ratio = picked === `black` ? black : white
      // white whenever it reaches AA, otherwise whichever contrasts more; black or white
      // always reaches ≥ 4.58:1, so the pick meets AA too
      const expected_ratio = white >= 4.5 ? white : Math.max(black, white)
      return picked_ratio !== expected_ratio || picked_ratio < 4.5
        ? [`${background}: ${picked} at ${picked_ratio} (black ${black}, white ${white})`]
        : []
    })
    expect(failures).toStrictEqual([])
  })

  it.each<[Paint, string]>([
    // CSS vars cannot be resolved in JS, so inherit rather than guess
    [{ bg_color: `var(--some-bg)` }, `currentColor`],
    [{ bg_color: `#000000` }, `white`],
  ])(`contrast_text_color(%o) = %s`, (paint, expected) => {
    expect(contrast_text_color(paint)).toBe(expected)
  })

  // opaque fills dress the tooltip as is, translucent ones flattened to their hue; fills JS
  // can't resolve keep the neutral themed chip
  it.each([
    [`#59a14f`, { background: `#59a14f`, color: `black` }],
    [`#1f3a5f`, { background: `#1f3a5f`, color: `white` }],
    [`rgba(255, 255, 255, 0.5)`, { background: `rgb(255, 255, 255)`, color: `black` }],
    [`rgba(0, 0, 0, 0.85)`, { background: `rgb(0, 0, 0)`, color: `white` }],
    [`var(--fill)`, null],
    [`transparent`, null],
    [`none`, null],
    [null, null],
  ])(`tooltip_paint(%s) = %o`, (fill, expected) => {
    expect(tooltip_paint(fill)).toStrictEqual(expected)
  })

  // CSS Color 4 reference values: oklch(from <color> l ...) reads the same l
  it.each([
    [`white`, 1],
    [`black`, 0],
    [`#ff0000`, 0.62796],
    [`rgba(255, 0, 0, 0.3)`, 0.62796], // the opaque hue, as tooltip_paint flattens it
    [`var(--fill)`, null],
  ])(`oklab_lightness(%s) = %s`, (color, expected) => {
    const lightness = oklab_lightness(color)
    if (expected === null) expect(lightness).toBeNull()
    else expect(lightness).toBeCloseTo(expected, 4)
  })

  it(`contrast_color_memo matches pick_contrast_color and follows backdrop/alpha changes`, () => {
    let backdrop = `white`
    let alpha = 0.1
    const memo = contrast_color_memo({ backdrop: () => backdrop, alpha: () => alpha })
    expect(memo(`var(--bg)`)).toBeNull()
    // a faint black wash over white reads as a light cell
    expect(memo(`#000000`)).toBe(`black`)
    // the cached answer is dropped when the backdrop changes
    backdrop = `black`
    expect(memo(`#000000`)).toBe(`white`)
    alpha = 1
    expect(memo(`#ffffff`)).toBe(`black`)
  })

  it(`contrast_color_memo evicts FIFO past the cap instead of dropping the whole cache`, () => {
    const pick = vi.fn(pick_contrast_color)
    const plain = contrast_color_memo({ pick })
    const color_at = (idx: number) => `rgb(${idx % 256}, ${Math.floor(idx / 256)}, 128)`
    const n_colors = CONTRAST_MEMO_LIMIT + 5
    const colors = Array.from({ length: n_colors }, (_, idx) => color_at(idx))
    // past the cache limit every answer still agrees with the unmemoized pick
    const mismatches = colors.filter(
      (color) => plain(color) !== pick_contrast_color({ bg_color: color }),
    )
    expect(mismatches).toStrictEqual([])
    expect(pick).toHaveBeenCalledTimes(n_colors)
    // the 5 oldest entries were evicted one by one; the rest are still hits. A clear-all
    // would have dropped everything up to the cap and made these all misses.
    for (const color of colors.slice(5)) plain(color)
    expect(pick).toHaveBeenCalledTimes(n_colors)
    for (const color of colors.slice(0, 5)) plain(color)
    expect(pick).toHaveBeenCalledTimes(n_colors + 5)
  })
})

describe(`add_alpha`, () => {
  it.each([
    [`#ff0000`, 0.5, `rgba(255, 0, 0, 0.5)`],
    [`#abc`, 0.3, `rgba(170, 187, 204, 0.3)`],
    [`rgb(100, 150, 200)`, 0.8, `rgba(100, 150, 200, 0.8)`],
    [`rgba(100, 150, 200, 0.2)`, 0.9, `rgba(100, 150, 200, 0.9)`],
    [`rgb(100, 150, 200, 0.2)`, 0.9, `rgba(100, 150, 200, 0.9)`],
    [`rgba(255, 0, 0, 0)`, 0.5, `rgba(255, 0, 0, 0.5)`],
    [`rgba(100, 100, 100, 1e-5)`, 0.6, `rgba(100, 100, 100, 0.6)`], // scientific notation
    [`rgba(50, 50, 50, 1.5E+2)`, 0.1, `rgba(50, 50, 50, 0.1)`], // uppercase E with +
    [`unknown-format`, 0.5, `unknown-format`], // passthrough unknown
  ])(`add_alpha(%s, %s) = %s`, (color, alpha, expected) => {
    expect(add_alpha(color, alpha)).toBe(expected)
  })
})

const [dark, light] = [`#111`, `#eee`]
test.each([
  [`one dark fill`, [dark, dark], { ink: `white` }],
  [`one light fill`, [light], { ink: `black` }],
  [`mostly dark fills`, [dark, dark, light], { ink: `white`, halo: `black` }],
  [`fills ending under the mark`, [light, light, null], { ink: `black`, halo: `white` }],
  [`mostly off the fills`, [light, null], null],
  [`no fills`, [null, null], null],
  [`nothing sampled`, [], null],
  [`unresolvable fills`, [`var(--x)`, `#0008`], null],
])(`ink_over %s`, (_name, fills, expected) => {
  expect(ink_over(fills)).toStrictEqual(expected)
})

test(`contrast_overlays colors marked parts by what each covers, until cleaned up`, async () => {
  const at = (node: HTMLElement, x: number, y: number) => {
    node.getBoundingClientRect = () => new DOMRect(x, y, 10, 10)
    return node
  }
  document.body.innerHTML = `<div id="host">
    <div id="picture"></div>
    <div data-overlay-parts=":scope > b"><b></b><b></b><b></b><b></b><i><b></b></i></div>
    <p data-overlay-parts=""></p><p></p>
  </div>`
  const [host] = document.querySelectorAll<HTMLElement>(`#host`)
  const [picture] = document.querySelectorAll<HTMLElement>(`#picture`)
  picture.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
  const nodes = [...document.querySelectorAll<HTMLElement>(`#host :is(b, p)`)]
  const positions = [
    [0, 0],
    [90, 0],
    [200, 0],
    [0, 200],
    [0, 0],
    [90, 90],
    [0, 0],
  ]
  for (const [idx, [x, y]] of positions.entries()) at(nodes[idx], x, y)
  const colors = () => nodes.map(({ style }) => style.color)

  nodes[0].style.color = `red` // the component's own
  // white on the left half, black on the right
  const stop = contrast_overlays(host, picture, ({ x, y }) => ({
    bg_color: x < 50 && y >= 0 ? `white` : `black`, // relative to the picture
  }))
  // beside or below the picture, not a listed part, or unmarked: untouched
  const expected = [`black`, `white`, ``, ``, ``, `white`, ``]
  expect(colors()).toStrictEqual(expected)
  expect(nodes[0].style.textShadow).toContain(`white`)

  // scrolling moves the picture and what covers it alike
  for (const node of [picture, ...nodes]) {
    const { x, y, width, height } = node.getBoundingClientRect()
    node.getBoundingClientRect = () => new DOMRect(x, y - 500, width, height)
  }
  const late = at(document.createElement(`b`), 0, -500)
  nodes[0].before(late)
  await vi.waitFor(() => expect(late.style.color).toBe(`black`))
  at(nodes[0], 200, -500) // moved off the picture
  late.remove()
  await vi.waitFor(() => expect(colors()).toStrictEqual([`red`, ...expected.slice(1)]))
  expect(late.style.color).toBe(``)
  at(nodes[1], 0, -500) // moved by a class
  nodes[1].className = `left`
  await vi.waitFor(() => expect(nodes[1].style.color).toBe(`black`))

  stop()
  expect(colors()).toStrictEqual([`red`, ...expected.slice(1).fill(``)])
  expect(nodes.every(({ style }) => !style.textShadow)).toBe(true)
})
