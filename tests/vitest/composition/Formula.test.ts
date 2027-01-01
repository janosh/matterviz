import { ELEMENT_COLOR_SCHEMES } from '#lib/colors/index.ts'
import type { OxiComposition } from '#lib/composition/index.ts'
import Formula from '#lib/composition/Formula.svelte'
import { parse_formula_with_oxidation } from '#lib/composition/parse.ts'
import { rgb } from 'd3-color'
import { type ComponentProps, mount } from 'svelte'
import { expect, test, vi } from 'vite-plus/test'
import { doc_query } from '../setup.ts'

// Mount Formula into document.body and return its rendered `.formula` root (or null)
const mount_formula = (props: ComponentProps<typeof Formula>): HTMLElement | null => {
  mount(Formula, { target: document.body, props })
  return document.querySelector<HTMLElement>(`.formula`)
}

// Rendered element symbols and oxidation-state superscripts for string and OxiComposition
// input: both charge syntaxes render, same-element species of different valence stay
// separate, and a zero oxidation state draws no superscript
test.each<[string | OxiComposition, string[], string[]]>([
  [`H2O`, [`H`, `O`], []],
  [`Fe^2+O3`, [`Fe`, `O`], [`+2`]],
  [`Fe[2+]O3`, [`Fe`, `O`], [`+2`]],
  [`Fe^2+O^2-`, [`Fe`, `O`], [`+2`, `-2`]],
  [`Fe^2+Fe^3+2O^2-4`, [`Fe`, `Fe`, `O`], [`+2`, `+3`, `-2`]],
  [`Fe^3+2O^2-3`, [`Fe`, `O`], [`+3`, `-2`]],
  // bare +/- charges, in both syntaxes, render as +1/-1
  [`Ca[2+]Cl[-]2`, [`Ca`, `Cl`], [`+2`, `-1`]],
  [`Na^+Cl^-`, [`Na`, `Cl`], [`+1`, `-1`]],
  // a charge on only one element leaves the other without a superscript
  [`SO^2-4`, [`S`, `O`], [`-2`]],
  [
    { Fe: { amount: 2, oxidation_state: 3 }, O: { amount: 3, oxidation_state: -2 } },
    [`Fe`, `O`],
    [`+3`, `-2`],
  ],
  [
    { Fe: { amount: 1, oxidation_state: 0 }, O: { amount: 1, oxidation_state: 0 } },
    [`Fe`, `O`],
    [],
  ],
])(`Formula renders %j`, (formula, symbols, sups) => {
  const element = mount_formula({ formula })
  expect(element).toBeInstanceOf(HTMLElement)
  expect(
    [...document.querySelectorAll(`.element-symbol`)].map((node) => node.textContent),
  ).toStrictEqual(symbols)
  expect([...document.querySelectorAll(`sup`)].map((node) => node.textContent)).toStrictEqual(
    sups,
  )
})

test.each([
  [`OHFe`, `original`, `OHFe`],
  [`OHFe`, `alphabetical`, `FeHO`],
  // Na has lower electronegativity than O, so it should come first
  [`ONa`, `electronegativity`, `NaO`],
  // Hill notation: C first, H second (if C present), then alphabetical
  [`C2H6O`, `hill`, `CHO`],
] as const)(`Formula component ordering: %s %s -> %s`, (formula, ordering, expected) => {
  mount_formula({ formula, ordering })
  const symbols = Array.from(document.querySelectorAll(`.element-symbol`))
  expect(symbols.map((elem) => elem.textContent).join(``)).toBe(expected)
})

test.each([
  [`H2O`, undefined, [`2`]], // subscript for amounts > 1
  [`HO`, undefined, []], // no subscript for amount = 1
  [`H2O`, `.2f`, [`2.00`]],
])(
  `Formula subscripts for %s (amount_format=%s) -> %j`,
  (formula, amount_format, expected) => {
    mount_formula({ formula, amount_format })
    expect([...document.querySelectorAll(`sub`)].map((sub) => sub.textContent)).toStrictEqual(
      expected,
    )
  },
)

test.each([`span`, `h1`])(`Formula renders with as="%s"`, (asymmetry) => {
  mount_formula({ formula: `H2O`, as: asymmetry })
  const element = document.querySelector(asymmetry)
  expect(element).toBeInstanceOf(HTMLElement)
  expect(element?.classList.contains(`formula`)).toBe(true)
  expect(element?.textContent).toContain(`H`)
  expect(element?.textContent).toContain(`O`)
})

test.each([`Vesta`, `Jmol`, `Dark Mode`] as const)(
  `Formula renders with color scheme "%s" applied to element symbols`,
  (scheme) => {
    const element = mount_formula({ formula: `H2O`, color_scheme: scheme })
    const symbols = element?.querySelectorAll<HTMLElement>(`.element-symbol`) ?? []
    // each symbol is painted with the scheme's color for its own element
    expect([...symbols].map((symbol) => rgb(symbol.style.color).formatHex())).toStrictEqual(
      [`H`, `O`].map((symbol) => ELEMENT_COLOR_SCHEMES[scheme][symbol].toLowerCase()),
    )
  },
)

// Element symbols are buttons (focusable, tooltip on focus) only when a click does something;
// a plain formula used to put every symbol in the tab order as a button that did nothing
test.each([
  { desc: `without on_click`, on_click: undefined, role: null, tabindex: null },
  { desc: `with on_click`, on_click: vi.fn(), role: `button`, tabindex: `0` },
])(
  `Formula symbols $desc: role=$role tabindex=$tabindex`,
  async ({ on_click, role, tabindex }) => {
    mount_formula({ formula: `Fe2O3`, on_click })
    const group = doc_query(`.element-group`)
    expect([group.getAttribute(`role`), group.getAttribute(`tabindex`)]).toStrictEqual([
      role,
      tabindex,
    ])
    if (!on_click) return
    group.dispatchEvent(new FocusEvent(`focus`))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.querySelector(`.plot-tooltip`)?.textContent).toContain(`Iron`)
    group.dispatchEvent(new FocusEvent(`blur`))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.querySelector(`.plot-tooltip`)).toBeNull()
  },
)

test.each([`Vesta`, `Jmol`] as const)(
  `Formula tooltip is one chip in the symbol's color scheme (%s)`,
  async (color_scheme) => {
    mount_formula({ formula: `Fe2O3`, color_scheme })
    doc_query(`.element-group`).dispatchEvent(new MouseEvent(`mouseenter`, { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const tooltip = doc_query(`.plot-tooltip`)
    expect(rgb(tooltip.style.backgroundColor).formatHex()).toBe(
      ELEMENT_COLOR_SCHEMES[color_scheme].Fe.toLowerCase(),
    )
    expect(tooltip.children).toHaveLength(1) // just the <strong> symbol, no nested tile
    expect(tooltip.textContent?.replaceAll(/\s+/g, ` `).trim()).toBe(`Fe Iron`)
  },
)

// The tooltip sits beside the hovered symbol on tooltip_side, tooltip_offset away, and flips
// to the opposite side where the viewport (1024x768 in happy-dom) has no room
test.each([
  [`bottom`, { x: 100, y: 50 }, [110, 79]],
  [`top`, { x: 100, y: 50 }, [110, 45]],
  [`right`, { x: 100, y: 50 }, [125, 62]],
  [`left`, { x: 100, y: 50 }, [95, 62]],
  [`bottom`, { x: 100, y: 760 }, [110, 755]], // no room below: above
  [`right`, { x: 1010, y: 50 }, [1005, 62]], // no room right: left
] as const)(`tooltip_side=%s at %o lands at %j`, async (tooltip_side, origin, [left, top]) => {
  mount_formula({ formula: `Fe`, tooltip_side, tooltip_offset: 5 })
  const group = doc_query(`.element-group`)
  group.getBoundingClientRect = () => DOMRect.fromRect({ ...origin, width: 20, height: 24 })
  group.dispatchEvent(new MouseEvent(`mouseenter`, { bubbles: true }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  const tooltip = doc_query(`.plot-tooltip`)
  expect([tooltip.style.left, tooltip.style.top]).toStrictEqual([`${left}px`, `${top}px`])
})

// Helper to simulate copy event and return clipboard data
function simulate_copy(
  is_collapsed = false,
  selection_outside = false,
): { text: string; type: string; prevented: boolean } {
  const formula_el = doc_query(`.formula`)
  // Mock selection with anchorNode/focusNode inside or outside formula
  const node_inside = formula_el.firstChild
  const node_outside = document.body
  vi.spyOn(window, `getSelection`).mockReturnValue({
    isCollapsed: is_collapsed,
    anchorNode: selection_outside ? node_outside : node_inside,
    focusNode: selection_outside ? node_outside : node_inside,
  } as unknown as Selection)

  let text = ``
  let type = ``
  const event = new ClipboardEvent(`copy`, { bubbles: true, cancelable: true })
  Object.defineProperty(event, `clipboardData`, {
    value: {
      setData: (format: string, data: string) => {
        type = format
        text = data
      },
    },
  })

  formula_el.dispatchEvent(event)
  vi.restoreAllMocks()
  return { text, type, prevented: event.defaultPrevented }
}

// Test copy functionality - clipboard should contain plain text with spaces between elements
test.each([
  [`H2O`, `H2 O`],
  [`Fe2O3`, `Fe2 O3`],
  [`NaCl`, `Na Cl`],
  [`Li2SO4`, `Li2 S O4`],
  [`Ca(OH)2`, `Ca O2 H2`],
  [`Fe^3+2O^2-3`, `Fe[+3]2 O[-2]3`],
  [`Fe^2+Fe^3+2O4`, `Fe[+2] Fe[+3]2 O4`],
  [`Li0.123456Na0.876544Cl`, `Li0.123456 Na0.876544 Cl`],
  [`Li1.0001O2`, `Li1.0001 O2`],
])(`Formula copy: "%s" -> "%s"`, (formula, expected) => {
  mount_formula({ formula })
  const { text, type, prevented } = simulate_copy()
  expect(prevented).toBe(true)
  expect(type).toBe(`text/plain`)
  expect(text).toBe(expected)
  expect(parse_formula_with_oxidation(text)).toStrictEqual(
    parse_formula_with_oxidation(formula),
  )
})

test.each([
  [`collapsed`, true, false],
  [`extends outside the formula`, false, true],
])(
  `Formula copy is left to the browser when the selection %s`,
  (_desc, collapsed, outside) => {
    mount_formula({ formula: `H2O` })
    const { text, prevented } = simulate_copy(collapsed, outside)
    expect(prevented).toBe(false)
    expect(text).toBe(``)
  },
)

test(`Formula copy respects ordering prop`, () => {
  mount_formula({ formula: `OHFe`, ordering: `alphabetical` })
  expect(simulate_copy().text).toBe(`Fe H O`)
})

test(`Formula copy preserves amounts independently of display precision`, () => {
  const composition = { Li: { amount: 0.501 }, O: { amount: 1 } } as OxiComposition
  mount_formula({ formula: composition, amount_format: `.2f` })
  expect(doc_query(`.amt`).textContent).toBe(`0.50`)
  expect(simulate_copy().text).toBe(`Li0.501 O`)
})
