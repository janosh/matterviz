import { default_element_colors } from '#lib/colors/index.ts'
import { ELEM_SYMBOLS } from '#lib/element/types.ts'
import { colors } from '#lib/state.svelte.ts'
import AtomLegend from '#lib/structure/AtomLegend.svelte'
import type { AtomColorConfig, AtomPropertyColors } from '#lib/structure/atom-properties.ts'
import { DEFAULT_ATOM_COLOR_CONFIG } from '#lib/structure/atom-properties.ts'
import { element_radius } from '#lib/structure/index.ts'
import { type ComponentProps, mount, tick, unmount } from 'svelte'
import { SvelteMap } from 'svelte/reactivity'
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vite-plus/test'
import {
  type_into,
  bind_props,
  dismiss_popover,
  doc_query,
  keydown,
  query,
  set_input,
} from '../setup.ts'
import { simple_structure } from '../test-fixtures.ts'

let mounted_components: ReturnType<typeof mount>[] = []

type WithoutColorScale<Config> = Config extends AtomColorConfig
  ? Omit<Config, `color_scale`>
  : never
type AtomLegendTestProps = Omit<ComponentProps<typeof AtomLegend>, `atom_color_config`> & {
  atom_color_config?: WithoutColorScale<AtomColorConfig>
}

const mount_legend = (props: AtomLegendTestProps): ReturnType<typeof mount> => {
  const component_props = props as ComponentProps<typeof AtomLegend>
  if (props.atom_color_config) {
    component_props.atom_color_config = {
      color_scale: DEFAULT_ATOM_COLOR_CONFIG.color_scale,
      ...props.atom_color_config,
    }
  }
  const mounted = mount(AtomLegend, { target: document.body, props: component_props })
  mounted_components.push(mounted)
  return mounted
}

afterEach(async () => {
  await Promise.all(mounted_components.map((component) => unmount(component)))
  mounted_components = []
})

const PALETTE = [`#e41a1c`, `#377eb8`, `#4daf4a`, `#984ea3`, `#ff7f00`]
// Per-site property colors for `values`: duplicates share the color of their first
// occurrence and min/max are derived from the numeric values (as get_* producers do)
const prop_colors = (
  values: (number | string)[],
  site_colors?: string[],
): AtomPropertyColors => {
  const unique_values = [...new Set(values)]
  const nums = unique_values.filter((val): val is number => typeof val === `number`)
  return {
    colors:
      site_colors ?? values.map((val) => PALETTE[unique_values.indexOf(val) % PALETTE.length]),
    values,
    unique_values,
    ...(nums.length > 0 && { min_value: Math.min(...nums), max_value: Math.max(...nums) }),
  }
}
const coordination = (scale_type: `continuous` | `categorical`) =>
  ({ mode: `coordination`, scale_type }) as const

const open_mode_menu = async (): Promise<HTMLButtonElement[]> => {
  doc_query<HTMLButtonElement>(`button.mode-toggle`).click()
  await tick()
  return [...document.querySelectorAll<HTMLButtonElement>(`.mode-option`)]
}
const mode_option = async (text: string): Promise<HTMLButtonElement> => {
  const option = (await open_mode_menu()).find((opt) => opt.textContent?.includes(text))
  if (!option) throw new Error(`no mode option containing ${text}`)
  return option
}

const open_remap_menu = async (): Promise<HTMLInputElement> => {
  doc_query<HTMLLabelElement>(`label`).dispatchEvent(
    new MouseEvent(`contextmenu`, { bubbles: true }),
  )
  await tick()
  return doc_query<HTMLInputElement>(`.remap-search`)
}
const label_texts = (): (string | undefined)[] =>
  [...document.querySelectorAll(`label`)].map((label) => label.textContent?.trim())

describe(`AtomLegend Component`, () => {
  // oxfmt-ignore
  test.each([
    { desc: `basic rendering with default amounts and rest props`,
      props: { elements: { Fe: 2, O: 3, H: 1.5, C: 12.123456789 }, style: `margin: 20px;`,
        'data-testid': `test-legend` },
      expected_labels: [`H 1.5`, `C 12.123`, `O 3`, `Fe 2`], check_styling: true },
    { desc: `floating point precision`, props: { elements: { P: 1.4849999999999999, Ge: 0.515, S: 3 } },
      expected_labels: [`P 1.485`, `S 3`, `Ge 0.515`] },
  ])(`$desc`, ({ props, expected_labels, check_styling }) => {
    mount_legend(props)
    expect(label_texts()).toStrictEqual(expected_labels)

    if (check_styling) {
      const iron_label = doc_query(`.legend-item:nth-child(5) label`) // after the mode selector
      expect(iron_label.textContent?.trim()).toBe(`Fe 2`)
      expect(iron_label.style.backgroundColor).toBe(colors.element.Fe)
      expect(document.querySelectorAll(`input[type="color"]`)).toHaveLength(4)
      expect(query(iron_label, `input[type="color"]`, HTMLInputElement).value).toBe(
        colors.element.Fe,
      )
      const legend = doc_query(`.atom-legend`)
      expect(legend.getAttribute(`style`)).toBe(props.style)
      expect(legend.getAttribute(`data-testid`)).toBe(`test-legend`)
    }
  })

  // A remapped entry's picker, reset and hide button act on the displayed element
  test.each([
    [`Fe`, undefined],
    [`H`, `Na`],
  ] as const)(`color picker and hide act on %s (mapped to %s)`, async (elem, mapped) => {
    mount_legend({ elements: { [elem]: 2 }, element_mapping: mapped && { [elem]: mapped } })
    const shown = mapped ?? elem

    const color_input = doc_query<HTMLInputElement>(`input[type="color"]`)
    // reachable by keyboard: visibility: hidden took it out of the tab order
    expect(color_input.getAttribute(`aria-label`)).toBe(`${shown} color`)
    expect(getComputedStyle(color_input).visibility).not.toBe(`hidden`)

    set_input(color_input, `#ff0000`)
    expect(colors.element[shown]).toBe(`#ff0000`)

    doc_query(`label`).dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }))
    expect(colors.element[shown]).toBe(default_element_colors[shown])

    const hide_button = doc_query<HTMLButtonElement>(`button.toggle-visibility`)
    expect(hide_button.getAttribute(`aria-label`)).toBe(`Hide ${shown} atoms`)
    hide_button.click()
    await tick()
    expect(hide_button.getAttribute(`aria-label`)).toBe(`Show ${shown} atoms`)
  })

  test.each([
    [{}, 0, undefined], // Empty elements
    [{ Fe: 0 }, 1, `Fe 0`], // Zero amount
    [{ Fe: 0.0001 }, 1, `Fe 0`], // Very small decimal (trimmed by .3~f format)
    // oxlint-disable-next-line no-unnecessary-type-assertion -- svelte-check needs it
    [{ Xx: 1 } as never, 1, `Xx 1`], // Non-existent element
  ])(`handles edge cases correctly`, (elements, expected_count, expected_text) => {
    mount_legend({ elements })

    const labels = document.querySelectorAll(`label`)
    expect(labels).toHaveLength(expected_count)

    if (expected_text) {
      expect(labels[0].textContent?.trim()).toBe(expected_text)
      // Test accessibility - label contains input
      expect(labels[0].querySelector(`input[type="color"]`)).toBeInstanceOf(HTMLElement)
    }
  })

  test(`uses white text for oxygen red and reacts to light color updates`, async () => {
    const original_oxygen_color = colors.element.O
    onTestFinished(() => {
      colors.element.O = original_oxygen_color
    })
    colors.element.O = default_element_colors.O
    mount_legend({ elements: { O: 1 } })
    const label = doc_query(`label`)
    expect(label.style.color).toBe(`white`)

    colors.element.O = `#ffff00`
    await tick()

    expect(label.style.color).toBe(`black`)
  })

  // The same toggle-visibility buttons serve the element legend and the categorical property
  // legend; each flips its accessible name and hides its label. The hover hint is just the
  // action, as the swatch already names what it hides.
  // oxfmt-ignore
  test.each([
    [`element`, false, `label`, [`Hide O atoms`, `Hide Fe atoms`], [`Show O atoms`, `Hide Fe atoms`]],
    [`property value`, true, `.category-label`, [`Hide 4`, `Hide 6`], [`Show 4`, `Hide 6`]],
  ])(`%s visibility toggle flips the button's accessible name`, async (_desc, categorical, label_selector, before, after) => {
    const property_props = {
      atom_color_config: coordination(`categorical`),
      property_colors: prop_colors([4, 6]),
      hidden_prop_vals: new Set<string | number>(),
    }
    mount_legend({ elements: { Fe: 2, O: 3 }, ...(categorical && property_props) })

    const toggle_buttons = document.querySelectorAll<HTMLButtonElement>(
      `button.toggle-visibility`,
    )
    // the hover hint is the bare action; read it before the click, as the tooltip attachment
    // strips `title` while its tooltip shows
    expect([...toggle_buttons].map((btn) => btn.title)).toStrictEqual([`Hide`, `Hide`])
    const names = () => [...toggle_buttons].map((btn) => btn.getAttribute(`aria-label`))
    expect(names()).toStrictEqual(before)
    toggle_buttons[0].click()
    await tick()

    expect(names()).toStrictEqual(after)
    expect(doc_query(label_selector).classList.contains(`is-hidden`)).toBe(true)
  })

  describe(`Mode Selector`, () => {
    test(`dropdown opens with every mode, disables modes the structure cannot feed, and closes`, async () => {
      mount_legend({ elements: { Fe: 2 }, sym_data: null })

      const mode_toggle = doc_query<HTMLButtonElement>(`button.mode-toggle`)
      expect(document.querySelector(`.mode-dropdown`)).toBeNull()

      const options = await open_mode_menu()
      expect(mode_toggle.getAttribute(`aria-label`)).toBe(`Change atom coloring mode`)
      expect(mode_toggle.getAttribute(`aria-expanded`)).toBe(`true`)
      const option_for = (text: string) =>
        options.find((opt) => opt.textContent?.includes(text))
      for (const [text, reason] of [
        [`Wyckoff Position`, `symmetry`],
        [`Selective Dynamics`, `selective-dynamics`],
        [`Site Property`, `per-atom properties`],
      ]) {
        const option = option_for(text)
        expect(option?.disabled, text).toBe(true)
        expect(option?.textContent, text).toContain(reason)
        expect(option?.title, text).toContain(reason)
        const hint_id = option?.getAttribute(`aria-describedby`)
        expect(hint_id).toBeTypeOf(`string`)
        expect(document.querySelector(`[id="${hint_id}"]`)?.textContent).toContain(reason)
      }
      for (const text of [`Element`, `Coordination`]) {
        expect(option_for(text)?.disabled, text).toBe(false)
        expect(option_for(text)?.title ?? ``, text).toBe(``)
      }

      // a native auto popover: the browser's light dismiss and Escape close it
      const dropdown = doc_query(`.mode-dropdown`)
      expect(dropdown.getAttribute(`popover`)).toBe(`auto`)
      dismiss_popover(dropdown)
      await tick()
      expect(document.querySelector(`.mode-dropdown`)).toBeNull()

      await open_mode_menu()
      mode_toggle.click()
      await tick()
      expect(document.querySelector(`.mode-dropdown`)).toBeNull()
      expect(mode_toggle.getAttribute(`aria-expanded`)).toBe(`false`)
    })

    test(`clicking an option switches mode and clears hidden property values`, async () => {
      const hidden_prop_vals = new Set<string | number>([4, 6])
      mount_legend({
        elements: { Fe: 2, O: 3 },
        atom_color_config: coordination(`categorical`),
        property_colors: prop_colors([4, 6]),
        hidden_prop_vals,
      })
      expect(document.querySelector(`.property-legend`)).toBeInstanceOf(HTMLElement)

      ;(await mode_option(`Element`)).click()
      await tick()
      expect(document.querySelector(`.mode-dropdown`)).toBeNull()
      // the stale coordination-number filter must not survive into the new mode
      expect(hidden_prop_vals.size).toBe(0)
      expect(document.querySelector(`.element-legend`)).toBeInstanceOf(HTMLElement)
      expect(document.querySelector(`.property-legend`)).toBeNull()

      // Mode changes replace the config object rather than mutating it, so read the new
      // mode back off the UI instead of the caller's now-stale object.
      await open_mode_menu()
      expect(doc_query(`.mode-option.selected`).textContent?.trim()).toBe(`Element`)
    })
  })

  // Hosts derive a fresh config (and custom color_fn) on every update: a rebuild keeps the hidden
  // values, a new property clears them (hidden `1` charges must not hide |magmom| = 1 atoms)
  // oxfmt-ignore
  test.each([
    [`property`, (rev: number) => ({ mode: `property`, property_key: rev < 2 ? `charge` : `magmom` }), [[1], [1], []]],
    [`custom`, () => ({ mode: `custom`, color_fn: () => 1 }), [[1], [1]]],
  ] as const)(
    `%s config rebuilds keep hidden values, a property switch clears them`,
    async (_mode, make_config, expected) => {
      const hidden_prop_vals = new Set<string | number>([1])
      const revision = new SvelteMap([[`rev`, 0]])
      const { color_scale } = DEFAULT_ATOM_COLOR_CONFIG
      const props = {
        get atom_color_config() {
          const config = make_config(revision.get(`rev`) ?? 0)
          return { ...config, scale_type: `categorical`, color_scale } as AtomColorConfig
        },
        property_colors: prop_colors([1, 2]),
        hidden_prop_vals,
      }
      mounted_components.push(mount(AtomLegend, { target: document.body, props }))
      for (const [rev, hidden] of expected.entries()) {
        revision.set(`rev`, rev)
        await tick()
        expect([...hidden_prop_vals]).toStrictEqual(hidden)
      }
    },
  )

  describe(`Property Legend - Continuous`, () => {
    test(`integer values render a titled discrete bar of toggleable labeled segments`, async () => {
      mount_legend({
        atom_color_config: coordination(`continuous`),
        property_colors: prop_colors(
          [2, 4, 6, 8],
          [`#440154`, `#31688e`, `#35b779`, `#fde724`],
        ),
        hidden_prop_vals: new Set<string | number>(),
        'data-testid': `test-legend`,
        style: `z-index: 100;`,
      })

      // rest props land on the property legend's root too
      const legend = doc_query(`.property-legend`)
      expect(legend.getAttribute(`data-testid`)).toBe(`test-legend`)
      expect(legend.getAttribute(`style`)).toContain(`z-index: 100`)
      expect(doc_query(`.property-legend h4.legend-header`).textContent).toBe(`Coordination`)
      // Integer (coordination) data renders a discrete bar, not a continuous gradient
      expect(document.querySelector(`.colorbar .bar`)).toBeNull()

      const segments = document.querySelectorAll<HTMLElement>(
        `.discrete-colorbar .discrete-segment`,
      )
      expect([...segments].map((seg) => seg.textContent?.trim())).toStrictEqual([
        `2`,
        `4`,
        `6`,
        `8`,
      ])
      // Each segment carries the color for its value
      expect(segments[0].style.backgroundColor).toBe(`#440154`)
      expect(segments[3].style.backgroundColor).toBe(`#fde724`)

      const segment = segments[0]
      const pressed_state = () =>
        [`aria-pressed`, `aria-label`].map((attr) => segment.getAttribute(attr))
      expect(pressed_state()).toStrictEqual([`false`, `Hide 2`])
      segment.click()
      await tick()
      expect(pressed_state()).toStrictEqual([`true`, `Show 2`])
      segment.click()
      await tick()
      expect(pressed_state()).toStrictEqual([`false`, `Hide 2`])
    })

    // A custom coloring's label titles the legend and its value_labels name the segments (local
    // order's solid/liquid label read as bare 0 and 1 chips); unnamed values keep their number
    test(`custom label and value_labels name the legend and its segments`, async () => {
      mount_legend({
        atom_color_config: {
          mode: `custom`,
          scale_type: `continuous`,
          color_fn: () => 0,
          label: `Local order (solid / liquid)`,
          value_labels: { 0: `Liquid`, 1: `Solid` },
        },
        property_colors: prop_colors([0, 1, 2], [`#b2182b`, `#2166ac`, `#999999`]),
        hidden_prop_vals: new Set<string | number>(),
      })
      expect(doc_query(`.property-legend h4.legend-header`).textContent).toBe(
        `Local order (solid / liquid)`,
      )
      const segments = [...document.querySelectorAll<HTMLElement>(`.discrete-segment`)]
      expect(segments.map((seg) => seg.textContent?.trim())).toStrictEqual([
        `Liquid`,
        `Solid`,
        `2`,
      ])
      segments[1].click()
      await tick()
      expect(segments[1].getAttribute(`aria-label`)).toBe(`Show Solid`)
    })

    test.each([
      [{}, `charge`],
      [{ label: `Charge (e)` }, `Charge (e)`],
    ])(`a property coloring is titled by its label, else its key: %j`, (named, title) => {
      mount_legend({
        atom_color_config: {
          mode: `property`,
          property_key: `charge`,
          scale_type: `continuous`,
          ...named,
        },
        property_colors: prop_colors([0, 1], [`#b2182b`, `#2166ac`]),
        hidden_prop_vals: new Set<string | number>(),
      })
      expect(doc_query(`.property-legend h4.legend-header`).textContent).toBe(title)
    })

    // The ticks label the range the gradient spans: the data's min/max, unless the scale fixes
    // a value_range (local order's q̄6 ramp spans [0.1, 0.5] whatever a frame holds)
    test.each([
      [undefined, [`0.5`, `2.5`]],
      [{ scheme: `interpolateViridis`, value_range: [0.1, 0.5] }, [`0.1`, `0.5`]],
      [{ scheme: `interpolateViridis`, value_range: [2e-5, 8e-5] }, [`0.00002`, `0.00008`]],
      // displacement legend whose labels overflowed the old fixed 100px bar
      [
        { scheme: `interpolateViridis`, value_range: [4.32e-6, 0.00304] },
        [`0.00000432`, `0.00304`],
      ],
    ] as const)(
      `renders a continuous gradient for non-integer values, scale %o`,
      (color_scale, ticks) => {
        mount_legend({
          atom_color_config: {
            mode: `custom`,
            scale_type: `continuous`,
            color_fn: () => `#000000`,
            ...(color_scale && {
              color_scale: { ...color_scale, value_range: [...color_scale.value_range] },
            }),
          },
          property_colors: prop_colors([0.5, 2.5]),
        })

        expect(document.querySelector(`.discrete-colorbar`)).toBeNull()
        expect(doc_query(`.colorbar .bar`)).toBeInstanceOf(HTMLElement)
        const tick_labels = [...document.querySelectorAll(`.colorbar .tick-label`)].map(
          (label) => label.textContent,
        )
        expect(tick_labels).toStrictEqual(ticks)
        // flush-inward end ticks sit side by side: the bar fits twice the widest label
        const label_width = Number(
          doc_query(`.colorbar`)
            .style.getPropertyValue(`--cbar-tick-label-width`)
            .replace(`px`, ``),
        )
        expect(label_width).toBeGreaterThan(0)
        expect(doc_query(`.colorbar .bar`).style.getPropertyValue(`--cbar-width`)).toBe(
          `max(100px, 2 * var(--cbar-tick-label-width) + 4px)`,
        )
      },
    )

    // MAX_DISCRETE_SEGMENTS = 20: beyond it the segmented bar would be unreadable
    test.each([
      [1, true],
      [20, true],
      [25, false],
    ])(`%i integer values -> discrete bar: %s`, (n_values, discrete) => {
      const values = Array.from({ length: n_values }, (_, idx) => idx + 1)
      mount_legend({
        atom_color_config: coordination(`continuous`),
        property_colors: prop_colors(values),
      })

      expect(document.querySelector(`.colorbar .bar`) === null).toBe(discrete)
      expect(document.querySelectorAll(`.discrete-segment`)).toHaveLength(
        discrete ? n_values : 0,
      )
    })

    // translucent overrides composite against the page backdrop (white in jsdom) rather
    // than throwing; a faint wash and half black (mid grey, unlike opaque black) both take black
    // oxfmt-ignore
    test.each([
      [`empty unique_values`, [], [], []],
      [`single value`, [42], [`rgb(255, 128, 0)`], [`black`]],
      [`two values`, [1, 2], [`red`, `blue`], [`black`, `white`]],
      [`multiple values`, [1, 2, 3, 4], [`red`, `yellow`, `green`, `blue`], [`black`, `black`, `white`, `white`]],
      [`translucent override`, [1, 2], [`rgba(0, 0, 0, 0.1)`, `rgba(0, 0, 0, 0.5)`], [`black`, `black`]],
    ])(
      `handles %s without errors or NaN`,
      (_desc, unique_values, legend_colors, text_colors) => {
        // duplicated values: the legend must still render one segment per unique value
        const property_colors =
          unique_values.length > 0
            ? prop_colors([...unique_values, ...unique_values], legend_colors)
            : null
        mount_legend({ atom_color_config: coordination(`continuous`), property_colors })

        const legend = document.body.querySelector(`.property-legend`)
        if (unique_values.length === 0) {
          expect(legend).toBeNull() // no property colors -> no legend at all
        } else {
          expect(legend?.innerHTML).not.toContain(`NaN`)
          expect(legend?.innerHTML).not.toContain(`undefined`)
          const segments = [...document.querySelectorAll<HTMLElement>(`.discrete-segment`)]
          expect(segments.map((seg) => seg.style.color)).toStrictEqual(text_colors)
        }
      },
    )
  })

  describe(`Property Legend - Categorical`, () => {
    test(`renders one item per unique value with its first site color`, () => {
      mount_legend({
        atom_color_config: coordination(`categorical`),
        property_colors: prop_colors(
          [2, 4, 4, 6],
          [`rgb(255, 0, 0)`, `rgb(0, 255, 0)`, `rgb(0, 0, 255)`, `rgba(0, 0, 0, 0.5)`],
        ),
      })

      const labels = [...document.querySelectorAll<HTMLElement>(`.category-label`)]
      expect(document.querySelectorAll(`.categorical-legend .legend-item`)).toHaveLength(3)
      expect(labels.map((label) => label.textContent?.trim())).toStrictEqual([`2`, `4`, `6`])
      expect(labels.map((label) => label.style.backgroundColor)).toStrictEqual([
        `rgb(255, 0, 0)`,
        `rgb(0, 255, 0)`,
        `rgba(0, 0, 0, 0.5)`,
      ])
      // translucent swatch composites against the page backdrop (white in jsdom) instead of
      // throwing, so half-transparent black reads as mid grey and takes black text
      expect(labels.map((label) => label.style.color)).toStrictEqual([
        `black`,
        `black`,
        `black`,
      ])
    })

    test(`formats Wyckoff orbit IDs correctly`, () => {
      mount_legend({
        atom_color_config: { mode: `wyckoff`, scale_type: `categorical` },
        property_colors: prop_colors([`4e|Fe`, `4e|Fe`, `2a|O`]),
      })

      // Element:multiplicity+letter, using the orbit id's conventional-cell multiplicity
      const labels = [...document.querySelectorAll(`.category-label`)].map((label) =>
        label.textContent?.trim(),
      )
      expect(labels).toStrictEqual([`Fe:4e`, `O:2a`])
    })
  })

  const element_config = { mode: `element`, scale_type: `continuous` } as const
  const fe_o = { Fe: 2, O: 3 }
  test.each([
    [`element`, element_config, null, fe_o, [true, false]],
    [`coordination`, coordination(`continuous`), prop_colors([4]), fe_o, [false, true]],
    [`element with no elements`, element_config, null, {}, [false, false]],
  ] as const)(
    `%s mode shows element/property legends`,
    (_desc, atom_color_config, property_colors, elements, legends) => {
      mount_legend({ elements, atom_color_config, property_colors })
      const shown = (sel: string) => document.querySelector(sel) !== null
      expect([shown(`.element-legend`), shown(`.property-legend`)]).toStrictEqual(legends)
    },
  )

  describe(`Element Remapping`, () => {
    // oxfmt-ignore
    test.each([
      [`remapped`, { H: `Na`, He: `Cl` } as const, `Sodium (remapped from H)`, [`Na 1`, `Cl 2`, `Li 3`], [true, true, false]],
      [`not remapped`, undefined, `Hydrogen`, [`H 1`, `He 2`, `Li 3`], [false, false, false]],
    ])(
      `labels show the %s element's name, symbol, color and class`,
      (_desc, element_mapping, expected_title, expected_labels, remapped_flags) => {
        mount_legend({ elements: { H: 1, He: 2, Li: 3 }, element_mapping })
        const labels = [...document.querySelectorAll<HTMLLabelElement>(`label`)]
        expect(labels[0].title).toBe(expected_title)
        expect(labels[0].style.backgroundColor).toBe(colors.element[element_mapping?.H ?? `H`])
        expect(label_texts()).toStrictEqual(expected_labels)
        expect(labels.map((label) => label.classList.contains(`remapped`))).toStrictEqual(
          remapped_flags,
        )
      },
    )

    test(`right-click opens a searchable remap dropdown that Escape closes`, async () => {
      const state: { element_mapping?: Record<string, string> } = {
        element_mapping: undefined,
      }
      mount_legend(bind_props({ elements: { Fe: 1 } }, state))
      expect(document.querySelector(`.remap-dropdown`)).toBeNull()

      const search_input = await open_remap_menu()
      const enter = () => search_input.dispatchEvent(keydown(`Enter`, { cancelable: true }))
      // unfiltered: one option per element, no reset row while Fe is still displayed as Fe
      expect(document.querySelectorAll(`.remap-option`)).toHaveLength(ELEM_SYMBOLS.length)
      // Enter on an empty query must not pick the first listed element (H)
      expect(enter()).toBe(false) // prevent implicit submission of a host form
      await tick()
      expect(state.element_mapping).toBeUndefined()
      expect(document.querySelector(`.remap-dropdown`)).not.toBeNull()

      await type_into(search_input, `sodium`)
      const filtered_options = document.querySelectorAll(`.remap-option`)
      expect(filtered_options).toHaveLength(1)
      expect(filtered_options[0].textContent?.replaceAll(/\s+/g, ` `).trim()).toBe(
        `11 Na Sodium`,
      )
      // Enter on a non-empty query picks its first match and closes the menu
      expect(enter()).toBe(false)
      await tick()
      expect(state.element_mapping).toStrictEqual({ Fe: `Na` })
      expect(document.querySelector(`.remap-dropdown`)).toBeNull()

      const reopened_input = await open_remap_menu()
      reopened_input.dispatchEvent(keydown(`Escape`))
      await tick()
      expect(document.querySelector(`.remap-dropdown`)).toBeNull()
    })

    test(`radius inputs override element and selected-site radii within bounds`, async () => {
      const site_radius_overrides = new SvelteMap<number, number>()
      const overrides = { element_radius_overrides: {} }
      const props = {
        elements: { H: 2, O: 1 },
        structure: simple_structure,
        selected_sites: [0],
      }
      mount_legend(bind_props({ ...props, site_radius_overrides }, overrides))
      // 1-based like the info pane and the scene's site labels
      const site_0_element = simple_structure.sites[0].species[0].element
      expect(doc_query(`.site-radius-control .site-label`).textContent).toBe(
        `${site_0_element}1`,
      )
      const site_input = doc_query<HTMLInputElement>(`.site-radius-control input`)
      set_input(site_input, `9`) // above MAX_RADIUS: ignored
      expect(site_radius_overrides.size).toBe(0)
      set_input(site_input, `1.5`)
      expect(site_radius_overrides.get(0)).toBe(1.5)
      await tick()
      doc_query<HTMLButtonElement>(`.site-radius-control .reset-btn`).click()
      expect(site_radius_overrides.size).toBe(0)

      await open_remap_menu()
      const element_input = doc_query<HTMLInputElement>(`.radius-control input`)
      expect(element_input.value).toBe(`0.5`) // H's display radius, not its 0.25 Å atomic radius
      set_input(element_input, `0.7`)
      expect(overrides.element_radius_overrides).toStrictEqual({ H: 0.7 })
    })

    // The scene draws H mapped to Na with Na's radius, so the override must be keyed by Na
    test(`radius of a remapped element edits the displayed element`, async () => {
      const overrides = { element_radius_overrides: {} }
      mount_legend(
        bind_props({ elements: { H: 1 }, element_mapping: { H: `Na` as const } }, overrides),
      )
      await open_remap_menu()
      expect(doc_query(`.radius-control span`).textContent).toBe(`Radius (Na)`)
      const element_input = doc_query<HTMLInputElement>(`.radius-control input`)
      expect(element_input.value).toBe(String(element_radius(`Na`)))
      set_input(element_input, `0.7`)
      expect(overrides.element_radius_overrides).toStrictEqual({ Na: 0.7 })
    })

    // oxfmt-ignore
    test.each([
      [`picking Na maps H to Na`, undefined, `.remap-option:has(b)`, `Na`, { H: `Na` }],
      [`reset removes the mapping`, { H: `Na` }, `.remap-option.reset`, `Reset to H`, undefined],
    ] as const)(`%s`, async (_desc, initial, selector, option_text, expected) => {
      const state: { element_mapping?: Record<string, string> } = { element_mapping: initial }
      mount_legend(bind_props({ elements: { H: 1 } }, state))
      await open_remap_menu()

      const option = [...document.querySelectorAll<HTMLButtonElement>(selector)].find((opt) =>
        opt.textContent?.includes(option_text),
      )
      if (!option) throw new Error(`no remap option ${option_text}`)
      option.click()
      await tick()

      expect(state.element_mapping).toStrictEqual(expected) // empty mapping becomes undefined
      expect(document.querySelector(`.remap-dropdown`)).toBeNull() // Dropdown closes
    })
  })
})

// Without hover the first tap on a chip only reveals its ×, the next one opens the color picker.
// Buttons and the keyboard (click detail 0) act at once
test(`a touch screen's first tap on a chip reveals its × instead of the color picker`, async () => {
  const no_hover = { matches: true } as MediaQueryList
  vi.spyOn(globalThis, `matchMedia`).mockReturnValue(no_hover)
  mount_legend({ elements: { Fe: 1, O: 2 } })
  const [iron, oxygen] = document.querySelectorAll<HTMLElement>(`.legend-item`)
  const opens = (item: HTMLElement, selector: string, detail = 1) =>
    query(item, selector).dispatchEvent(
      new MouseEvent(`click`, { bubbles: true, cancelable: true, detail }),
    )
  const tapped = async () => {
    await tick()
    return [iron, oxygen].map((item) => item.classList.contains(`tapped`))
  }
  expect(opens(iron, `input`, 0)).toBe(true)
  opens(iron, `button`)
  expect(await tapped()).toStrictEqual([false, false])
  expect(opens(iron, `label`)).toBe(false)
  expect(await tapped()).toStrictEqual([true, false])
  expect(opens(iron, `label`)).toBe(true)
  expect(opens(oxygen, `label`)).toBe(false)
  expect(await tapped()).toStrictEqual([false, true])
  // a press anywhere else, also on another chip's ×, hides it again
  for (const elsewhere of [document.body, query(iron, `button`)]) {
    opens(oxygen, `label`)
    expect(await tapped()).toStrictEqual([false, true])
    elsewhere.dispatchEvent(new PointerEvent(`pointerdown`, { bubbles: true }))
    expect(await tapped()).toStrictEqual([false, false])
  }
})
