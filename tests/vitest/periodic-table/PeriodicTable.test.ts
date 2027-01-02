import type { ChemicalElement, ElementCategory } from '#lib'
import element_data from '#lib/element/data.ts'
import PeriodicTable from '#lib/periodic-table/PeriodicTable.svelte'
import { DEFAULT_CATEGORY_COLORS } from '#lib/colors/index.ts'
import { ELEM_HEATMAP_LABELS } from '#lib/labels.ts'
import * as math from '#lib/math.ts'
import { colors, selected } from '#lib/state.svelte.ts'
import PeriodicTableControls from '#site/PeriodicTableControls.svelte'
import PeriodicTableDemo from '#site/PeriodicTableDemo.svelte'
import { rgb } from 'd3-color'
import { type ComponentProps, createRawSnippet, flushSync, mount, tick, unmount } from 'svelte'
import { SvelteSet } from 'svelte/reactivity'
import { afterEach, describe, expect, test, vi } from 'vite-plus/test'
import {
  type_into,
  bind_props,
  click_export,
  doc_query,
  export_via_pane,
  pin_cycle,
  keydown,
  mouse,
  query,
  set_input,
  flush_layout,
  fire,
} from '../setup.ts'
import { CATEGORY_COUNTS } from '../test-fixtures.ts'

// The demo's page URL, as the address bar shows it once its delayed write is due (fake timers)
const written_url = async (): Promise<string> => {
  await tick()
  vi.advanceTimersByTime(300)
  return location.href.slice(location.origin.length)
}

const mouseenter = new MouseEvent(`mouseenter`)
const mouseleave = new MouseEvent(`mouseleave`)

type TableProps = ComponentProps<typeof PeriodicTable>
// flushed, so bind:this refs (the tooltip's positioning box) exist before the first event
const mount_table = (props: TableProps = {}) => {
  const component = mount(PeriodicTable, { target: document.body, props })
  flushSync()
  return component
}
const tile_of = (symbol: string) => doc_query(`[data-element-symbol="${symbol}"]`)
const all_tiles = () => [...document.querySelectorAll<HTMLElement>(`.element-tile`)]
// mounts PeriodicTable with active_element bound to a plain object the test reads back
const mount_bound = (props: TableProps = {}) => {
  const state: { active_element: ChemicalElement | null } = { active_element: null }
  mount_table(bind_props(props, state))
  return state
}
const number_input = (key: string) =>
  doc_query<HTMLInputElement>(`[data-key="${key}"] input[type="number"]`)
const tile_bg_reds = (count: number): number[] =>
  all_tiles()
    .slice(0, count)
    .map((tile) => Number(/\d+/.exec(tile.style.backgroundColor)?.[0]))
const tile_bgs = (count: number): string[] =>
  all_tiles()
    .slice(0, count)
    .map((tile) => tile.style.backgroundColor)
// scheme whose red channel reads back the normalized position on the ramp
const red_scale = (frac: number) => `rgb(${Math.round(frac * 255)}, 0, 0)`
// tooltip snippet that hands its props to on_render
const capture_tooltip = <T>(on_render: (props: T) => void) =>
  createRawSnippet<[T]>((props) => ({
    render: () => {
      on_render(props())
      return `<span>tt</span>`
    },
  }))

describe(`PeriodicTable`, () => {
  afterEach(() => {
    history.replaceState(null, ``, `/periodic-table`)
    selected.category = null
    Object.assign(colors.category, DEFAULT_CATEGORY_COLORS)
    vi.useRealTimers()
  })
  // hiding tile symbols also drops the default La-Lu/Ac-Lr inset tiles
  const hidden_content = { show_symbol: false, show_name: false, show_number: false }
  test.each([
    [`default`, {}, 120, true],
    [`no lanth_act_tiles`, { lanth_act_tiles: [] }, 118, true],
    [`hidden tile content`, { tile_props: hidden_content }, 118, false],
  ])(`%s renders %i tiles (has text: %s)`, (_desc, props, expected_tiles, has_text) => {
    mount_table(props)
    expect(document.querySelectorAll(`.element-tile`)).toHaveLength(expected_tiles)
    expect(Boolean(doc_query(`.periodic-table`).textContent?.trim())).toBe(has_text)
  })

  // a tile_props style must not overwrite each tile's grid placement
  test(`tile_props style and text color merge into main and inset tiles`, () => {
    mount_table({ tile_props: { text_color: `red`, style: `cursor: pointer` } })
    const tiles = all_tiles()
    expect([tiles[0].style.gridColumn, tiles[0].style.gridRow]).toStrictEqual([`1`, `1`])
    // H plus the lanthanide and actinide inset tiles
    for (const tile of [tiles[0], ...tiles.slice(-2)]) {
      expect([tile.style.color, tile.style.cursor]).toStrictEqual([`red`, `pointer`])
    }
  })

  test(`hovering a tile toggles its active class and element photo`, async () => {
    mount_table({ show_photo: true })
    const element_tile = doc_query(`.element-tile`)
    await fire(element_tile, mouseenter)
    expect(element_tile.classList.contains(`active`)).toBe(true)
    expect(doc_query(`img[alt="Hydrogen"]`).style.gridArea).toBe(`9/1/span 2/span 2`)

    await fire(element_tile, mouseleave)
    expect(element_tile.classList.contains(`active`)).toBe(false)
    expect(document.querySelector(`img`)).toBeNull()
  })

  test.each([
    [true, undefined, 0],
    [false, `H`, CATEGORY_COUNTS.lanthanide],
  ])(
    `disabled=%s -> hover binds active_element %s and La-Lu highlights %i tiles`,
    async (disabled, expected, n_active) => {
      const flags = new SvelteSet(disabled ? [`disabled`] : [])
      const state = mount_bound({
        get disabled() {
          return flags.has(`disabled`)
        },
      })
      const [hydrogen, la_lu] = [all_tiles()[0], all_tiles().at(-2)]
      await fire(hydrogen, mouseenter)
      expect(state.active_element?.symbol).toBe(expected)
      await fire(hydrogen, mouseleave)
      if (la_lu) await fire(la_lu, mouseenter)
      expect(document.querySelectorAll(`.element-tile.active`)).toHaveLength(n_active)
      // leaving a table disabled mid-hover clears the highlight
      flags.add(`disabled`)
      if (la_lu) await fire(la_lu, mouseleave)
      expect(document.querySelectorAll(`.element-tile.active`)).toHaveLength(0)
    },
  )

  // also: the root CSS tokens the controls write (e.g. --plot-tooltip-bg) must leave on unmount
  test(`row and section resets restore defaults; root CSS vars clear on unmount`, async () => {
    const category = `noble gas`
    colors.category[category] = `#123456`
    const root_style = document.documentElement.style
    const controls = mount(PeriodicTableControls, { target: document.body })
    flushSync()
    expect(root_style.getPropertyValue(`--plot-tooltip-bg`)).toBe(`#000000`)
    expect(document.querySelector(`[aria-label="Reset font sizes to defaults"]`)).toBeNull()
    const click_reset = async (selector: string): Promise<void> => {
      doc_query<HTMLButtonElement>(selector).click()
      await tick()
    }
    const category_input = doc_query<HTMLInputElement>(
      `[data-key="${category}"] input[type="color"]`,
    )
    const auto_font_input = doc_query<HTMLInputElement>(
      `[data-key="tile_font_color"] input[type="checkbox"]`,
    )
    const font_color_input = doc_query<HTMLInputElement>(`input[aria-label="Tile font color"]`)
    category_input.focus()
    expect(selected.category).toBe(category)
    category_input.blur()
    expect(selected.category).toBeNull()
    // the swatch stays live under automatic contrast: picking a color is what turns it off
    expect([auto_font_input.checked, font_color_input.disabled]).toStrictEqual([true, false])
    set_input(font_color_input, `#ff0000`)
    set_input(number_input(`tile_border_radius`), 5)
    set_input(number_input(`hover_border_width`), 3)
    await type_into(category_input, `#654321`)
    expect([auto_font_input.checked, font_color_input.value]).toStrictEqual([false, `#ff0000`])
    expect(root_style.getPropertyValue(`--elem-tile-border-radius`)).toBe(`5pt`)

    await click_reset(`[data-key="tile_border_radius"] .setting-reset-button`)
    expect(number_input(`tile_border_radius`).valueAsNumber).toBe(1)
    expect(number_input(`hover_border_width`).valueAsNumber).toBe(3)

    await click_reset(`button[aria-label="Reset element tiles to defaults"]`)
    expect(number_input(`hover_border_width`).valueAsNumber).toBe(1)
    expect([auto_font_input.checked, font_color_input.value]).toStrictEqual([true, `#ffffff`])

    await click_reset(`button[aria-label="Reset element category colors to defaults"]`)
    expect(category_input.value).toBe(DEFAULT_CATEGORY_COLORS[category])
    await unmount(controls)
    for (const prop of [`--plot-tooltip-bg`, `--elem-tile-border-radius`, `--ptable-gap`])
      expect(root_style.getPropertyValue(prop)).toBe(``)
  })

  test(`rejects an unknown runtime reset key`, async () => {
    mount(PeriodicTableControls, { target: document.body })
    const row = doc_query(`[data-key="tile_border_radius"]`)
    const input = number_input(`tile_border_radius`)
    await type_into(input, 5)
    const reset_button = query(row, `.setting-reset-button`)
    row.dataset.key = `unknown-control`
    reset_button.click()
    await tick()
    expect(row.querySelector(`.setting-reset-button`)).toBeNull()
    expect(input.valueAsNumber).toBe(5)
  })

  test(`on_activate tiles activate by click/Enter/Space and arrows move the tab stop`, async () => {
    const on_activate = vi.fn<(element: ChemicalElement) => void>()
    const state = mount_bound({ on_activate })
    const hydrogen = tile_of(`H`)
    const lithium = tile_of(`Li`)
    expect(hydrogen.getAttribute(`role`)).toBe(`button`)
    expect([hydrogen.tabIndex, lithium.tabIndex]).toStrictEqual([0, -1])
    hydrogen.click()
    hydrogen.dispatchEvent(keydown(` `))
    hydrogen.focus()
    await fire(hydrogen, keydown(`ArrowDown`))

    expect(state.active_element).toMatchObject({ symbol: `Li` })
    expect(document.activeElement).toBe(lithium)
    expect([hydrogen.tabIndex, lithium.tabIndex]).toStrictEqual([-1, 0])

    lithium.dispatchEvent(keydown(`Enter`))
    expect(on_activate.mock.calls.map(([element]) => element.symbol)).toStrictEqual([
      `H`,
      `H`,
      `Li`,
    ])

    const outside_input = document.createElement(`input`)
    document.body.append(outside_input)
    outside_input.focus()
    await tick()
    expect(state.active_element).toBeNull()
    expect([hydrogen.tabIndex, lithium.tabIndex]).toStrictEqual([0, -1])

    // arrow keys outside the table leave its active element alone
    outside_input.dispatchEvent(keydown(`ArrowDown`))
    expect(state.active_element).toBeNull()
    expect(document.activeElement).toBe(outside_input)
  })

  test.each([
    [`H`, `ArrowRight`, `He`],
    [`He`, `ArrowLeft`, `H`],
    [`Be`, `ArrowRight`, `B`],
    [`B`, `ArrowLeft`, `Be`],
    [`H`, `ArrowDown`, `Na`],
    [`Na`, `ArrowUp`, `H`],
    [`Y`, `ArrowDown`, `La`],
    [`La`, `ArrowUp`, `Y`],
    // vertical moves stay in their column instead of jumping between main table and f-block
    [`Hf`, `ArrowDown`, `Rf`],
    [`Ce`, `ArrowUp`, `Rf`],
  ])(`arrow navigation skips gaps and unlinked tiles: %s %s → %s`, async (from, key, to) => {
    mount_table({ links: { [from]: `#${from}`, [to]: `#${to}` } })
    const source = tile_of(from)
    const target = tile_of(to)
    source.focus()
    await fire(source, keydown(key))
    expect(document.activeElement).toBe(target)
    expect([source.tabIndex, target.tabIndex]).toStrictEqual([-1, 0])
  })

  test(`keyboard focus shows the tile's tooltip; Escape, hover and blur update it`, async () => {
    mount_table({ links: { H: `#H`, He: `#He`, Li: `#Li` } })
    const [hydrogen, helium, lithium] = [`H`, `He`, `Li`].map(tile_of)
    const tooltip_text = () => document.querySelector(`.plot-tooltip`)?.textContent ?? null
    hydrogen.focus()
    await fire(hydrogen, keydown(`ArrowRight`))
    expect(tooltip_text()).toContain(`He • 2`)
    await fire(helium, keydown(`Escape`, { cancelable: true }))
    expect(tooltip_text()).toBeNull() // dismissable without moving focus (WCAG 1.4.13)
    await fire(helium, keydown(`ArrowLeft`))
    expect(tooltip_text()).toContain(`H • 1`)
    // hovering another tile shows its tooltip; leaving it returns to the focused tile's
    await fire(lithium, mouseenter)
    expect(tooltip_text()).toContain(`Li • 3`)
    await fire(lithium, mouseleave)
    expect(tooltip_text()).toContain(`H • 1`)
    hydrogen.blur()
    await tick()
    expect(tooltip_text()).toBeNull()
  })

  // pointerdown + click without the compat mouseenter; returns whether the click was prevented
  const tap = (tile: HTMLElement, pointerType: string): boolean => {
    tile.dispatchEvent(Object.assign(mouse(`pointerdown`), { pointerType }))
    const click = mouse(`click`, { cancelable: true })
    tile.dispatchEvent(click)
    flushSync()
    return click.defaultPrevented
  }

  test(`a touch tap previews a tile first and only a second tap on it activates`, () => {
    const on_activate = vi.fn<(element: ChemicalElement) => void>()
    mount_table({ on_activate })
    const [hydrogen, helium] = all_tiles()
    tap(hydrogen, `touch`) // first tap: select only, pinning the tooltip (touch has no hover)
    expect(hydrogen.classList.contains(`active`)).toBe(true)
    expect(doc_query(`.plot-tooltip.pinned`).textContent).toContain(`Hydrogen`)
    expect(on_activate).not.toHaveBeenCalled()
    tap(hydrogen, `touch`) // same tile again: activate and unpin
    expect(on_activate.mock.calls.map(([element]) => element.symbol)).toStrictEqual([`H`])
    expect(document.querySelector(`.plot-tooltip.pinned`)).toBeNull()
    tap(helium, `touch`) // another tile: back to preview
    expect(helium.classList.contains(`active`)).toBe(true)
    expect(on_activate).toHaveBeenCalledTimes(1)
    tap(helium, `mouse`) // a mouse click never previews
    expect(on_activate.mock.calls.map(([element]) => element.symbol)).toStrictEqual([
      `H`,
      `He`,
    ])
  })

  // Tiles without a link or on_activate have a free click, which pins their tooltip
  test(`clicking a plain tile pins its tooltip; it again, the background or Escape unpin`, async () => {
    mount_table()
    const table = doc_query(`.periodic-table`)
    const tiles = all_tiles()
    const text = await pin_cycle(
      (step, mark_idx) => {
        const tile = mark_idx === null ? table : tiles[mark_idx]
        if (step === `escape`) table.dispatchEvent(keydown(`Escape`))
        else if (step === `leave`) tile.dispatchEvent(mouse(`mouseleave`))
        else if (tile !== table) tile.dispatchEvent(mouse(`mouseenter`))
        if (step === `click`)
          for (const type of [`pointerdown`, `click`]) tile.dispatchEvent(mouse(type))
      },
      { lit: (idx) => tiles[idx].classList.contains(`active`) },
    )
    expect(text).toContain(`Hydrogen`)
  })

  test(`a touch tap on a linked tile holds the link until the second tap`, () => {
    // a hash link keeps happy-dom from navigating away on the unprevented clicks
    mount_table({ links: { H: `#h` } })
    const tile = doc_query<HTMLAnchorElement>(`[data-element-symbol="H"]`)
    const taps = [tap(tile, `touch`), tap(tile, `touch`), tap(tile, `mouse`)]
    expect(taps).toStrictEqual([true, false, false])
  })

  test(`links keep native semantics when an activation callback is also supplied`, async () => {
    const on_activate = vi.fn<(element: ChemicalElement) => void>()
    const warning = vi.spyOn(console, `warn`).mockImplementation(() => {})
    mount_table({ links: `symbol`, on_activate })
    await tick()
    const tile = doc_query<HTMLAnchorElement>(`[data-element-symbol="H"]`)
    tile.addEventListener(`click`, (event) => event.preventDefault())
    tile.click()
    for (const key of [`Enter`, ` `]) tile.dispatchEvent(keydown(key))
    expect(tile.tagName).toBe(`A`)
    expect(tile.getAttribute(`role`)).toBe(`link`)
    expect(tile.getAttribute(`href`)).toBe(`/h`)
    expect(on_activate).not.toHaveBeenCalled()
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`native link activation`),
    )
  })

  test(`tile_props interactions remain intact without on_activate`, () => {
    const onclick = vi.fn()
    const onkeydown = vi.fn()
    mount_table({ tile_props: { onclick, onkeydown, role: `checkbox`, tabindex: 2 } })
    const tile = doc_query(`.element-tile`)
    tile.click()
    tile.dispatchEvent(keydown(`Enter`))
    // Enter activates the tile's own onclick too: a clickable tile is keyboard-operable
    expect(onclick).toHaveBeenCalledTimes(2)
    expect(onkeydown).toHaveBeenCalledOnce()
    expect(tile.getAttribute(`role`)).toBe(`checkbox`)
    expect(tile.getAttribute(`tabindex`)).toBe(`2`)
  })

  test(`demo rejects an unsupported heatmap key and uses automatic tile contrast`, async () => {
    vi.useFakeTimers({ toFake: [`setTimeout`, `clearTimeout`] })
    // URL rewrites must not drop the fragment
    history.replaceState(null, ``, `/periodic-table?heatmap=phase#test-anchor`)
    mount(PeriodicTableDemo, { target: document.body })
    expect(await written_url()).toBe(`/periodic-table#test-anchor`)
    expect(document.querySelector(`.periodic-table .value`)).toBeNull()

    doc_query(`ul.options > li`).click()
    await tick()
    const selected_text = doc_query(`div.multiselect > ul.selected`).textContent?.trim() ?? ``
    // the picked label maps to a real element property, whose key lands in the URL
    const heatmap_key = ELEM_HEATMAP_LABELS[selected_text]
    if (!heatmap_key) throw new Error(`no heatmap key for label "${selected_text}"`)
    await vi.waitFor(() =>
      expect(document.querySelector(`.periodic-table .value`)).toBeInstanceOf(HTMLElement),
    )
    // element tiles only: the f-block placeholders take the neutral fill and page text color
    const tiles = document.querySelectorAll<HTMLElement>(
      `.periodic-table .element-tile[data-element-symbol]`,
    )
    expect(new Set([...tiles].map((tile) => tile.style.color))).toStrictEqual(
      new Set([`white`, `black`]),
    )
    expect(await written_url()).toBe(`/periodic-table?heatmap=${heatmap_key}#test-anchor`)
  })

  test(`demo preserves missing element properties instead of coloring them as zero`, async () => {
    vi.useFakeTimers({ toFake: [`setTimeout`, `clearTimeout`] })
    history.replaceState(null, ``, `/periodic-table?heatmap=electronegativity`)
    mount(PeriodicTableDemo, { target: document.body })
    await tick()
    expect(doc_query(`form .multiselect ul.selected`).textContent?.trim()).toBe(
      `Electronegativity`,
    )
    const helium = tile_of(`He`)
    expect(helium.querySelector(`.value`)).toBeNull()
    expect(helium.style.backgroundColor).toBe(`#ccc`)
    await fire(helium, mouseenter)
    expect(doc_query(`.periodic-table .plot-tooltip`).textContent).toContain(`N/A`)
    doc_query(`form .multiselect ul.selected button.remove`).click()
    await tick()
    expect(doc_query(`form .multiselect ul.selected`).textContent?.trim()).toBe(``)
    expect(await written_url()).toBe(`/periodic-table`)
  })

  test(`gap prop overrides --ptable-gap and the f-block spacer sits in grid row 8`, () => {
    mount_table({ gap: `10px` })
    expect(doc_query(`.periodic-table`).style.getPropertyValue(`--ptable-gap`)).toBe(`10px`)
    expect(getComputedStyle(doc_query(`div.spacer`)).gridRow).toBe(`8`)
    document.body.innerHTML = ``
    // without the prop the inline style stays empty so the CSS variable can take effect
    mount_table()
    expect(doc_query(`.periodic-table`).style.getPropertyValue(`--ptable-gap`)).toBe(``)
  })

  test(`tile_plots draw in their tiles, color by scale with a color bar, keep labels`, () => {
    const paths = (symbol: string) =>
      [...tile_of(symbol).querySelectorAll<SVGPathElement>(`.tile-plot path`)].map((path) => [
        path.getAttribute(`class`)?.split(` `)[0],
        path.style.color,
      ])
    const scale = { color: `blue`, color_scale: `interpolateViridis` } as const
    mount_table({
      tile_plots: { Fe: { values: [1, 2, 2] }, Ni: null },
      tile_plot_config: scale,
    })
    expect(tile_of(`Fe`).querySelector<SVGElement>(`.tile-plot`)?.style.color).toBe(`blue`)
    // bars colored by bin position through the scale: 2 non-empty bins, 2 colors
    const fe_paths = paths(`Fe`)
    expect(fe_paths.map(([kind]) => kind)).toStrictEqual([`bars`, `bars`])
    expect(new Set(fe_paths.map(([, color]) => color)).size).toBe(2)
    // no heatmap: the auto color bar shows the tile color scale
    expect(document.querySelector(`.auto-colorbar-inset .colorbar`)).not.toBeNull()
    // one neutral fill for every tile (no category colors competing with the plots)
    const fills = new Set(all_tiles().map((tile_el) => tile_el.style.backgroundColor))
    expect([...fills]).toStrictEqual([expect.stringContaining(`--ptable-plot-tile-bg`)])
    document.body.innerHTML = ``

    mount_table({
      tile_plots: {
        Cu: [
          { x: [1, 2], y: [1, 4], color: `red` },
          { x: [1, 2], y: [2, 3], color_values: [0, 10] },
        ],
      },
      tile_plot_config: scale,
      labels: { Cu: `n=4` },
    })
    // a series color wins; color_values map each marker through the scale
    const cu_paths = paths(`Cu`)
    expect(cu_paths.map(([kind]) => kind)).toStrictEqual([`markers`, `markers`, `markers`])
    expect(cu_paths[0][1]).toBe(`red`)
    expect(cu_paths[1][1]).not.toBe(cu_paths[2][1])
    // the label survives on a plot tile; other tiles keep their names
    expect(tile_of(`Cu`).querySelector(`.name`)?.textContent?.trim()).toBe(`n=4`)
    expect(tile_of(`Co`).querySelector(`.tile-plot`)).toBeNull()
    expect(tile_of(`Co`).querySelector(`.name`)?.textContent?.trim()).toBe(`Cobalt`)
    expect(document.querySelectorAll(`.tile-plot`)).toHaveLength(1)
    document.body.innerHTML = ``
    // one table has one color bar: a heatmap beside a tile color scale fails fast
    expect(() =>
      mount_table({
        heatmap_values: { Fe: 1 },
        tile_plots: { Fe: { values: [1] } },
        tile_plot_config: { color_scale: `interpolateViridis` },
      }),
    ).toThrow(`heatmap_values or tile_plot_config.color_scale, not both`)
    document.body.innerHTML = ``
    // tile_props.show_name: false hides labels on plot tiles too
    mount_table({
      tile_plots: { Cu: { x: [1], y: [1] } },
      labels: { Cu: `n=4` },
      tile_props: { show_name: false },
    })
    expect(tile_of(`Cu`).querySelector(`.name`)).toBeNull()
  })

  test(`plot tiles take keyboard focus, enlarge their plot, and arrows skip plotless tiles`, async () => {
    vi.spyOn(HTMLElement.prototype, `clientWidth`, `get`).mockReturnValue(300)
    vi.spyOn(HTMLElement.prototype, `clientHeight`, `get`).mockReturnValue(300)
    mount_table({ tile_plots: { Fe: { x: [0, 1], y: [0, 1] }, Ni: { x: [0, 1], y: [1, 0] } } })
    const [iron, cobalt, nickel] = [`Fe`, `Co`, `Ni`].map(tile_of)
    expect([iron.getAttribute(`role`), iron.tabIndex, nickel.tabIndex]).toStrictEqual([
      `button`,
      0,
      -1,
    ])
    expect(cobalt.hasAttribute(`tabindex`)).toBe(false)
    const title = () => document.querySelector(`.tile-zoom .title`)?.textContent
    iron.focus()
    flush_layout() // the inset is measured once shown
    expect(title()).toBe(`26 Iron`)
    await fire(iron, keydown(`ArrowRight`))
    expect(document.activeElement).toBe(nickel)
    expect(title()).toBe(`28 Nickel`)
    // a mouse press doesn't focus it (the enlarged plot would stick after the pointer leaves)
    const press = Object.assign(mouse(`pointerdown`, { cancelable: true }), {
      pointerType: `mouse`,
    })
    nickel.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    // clicking pins the enlarged plot like the tooltip: it outlasts mouseleave and other
    // hovers until the tile is clicked again
    nickel.blur()
    iron.dispatchEvent(mouse(`mouseenter`))
    iron.dispatchEvent(mouse(`click`))
    iron.dispatchEvent(mouse(`mouseleave`))
    flushSync()
    expect(title()).toBe(`26 Iron`)
    nickel.dispatchEvent(mouse(`mouseenter`))
    flushSync()
    expect(title()).toBe(`26 Iron`)
    nickel.dispatchEvent(mouse(`mouseleave`))
    iron.dispatchEvent(mouse(`mouseenter`))
    iron.dispatchEvent(mouse(`click`))
    iron.dispatchEvent(mouse(`mouseleave`))
    flushSync()
    // unpinned, the inset keeps Iron until the next hover replaces it (no hint flash)
    expect(title()).toBe(`26 Iron`)
    nickel.dispatchEvent(mouse(`mouseenter`))
    flushSync()
    expect(title()).toBe(`28 Nickel`)
    nickel.dispatchEvent(mouse(`mouseleave`))
    // a pinned tile without a plot leaves hovered plot tiles their inset
    cobalt.dispatchEvent(mouse(`mouseenter`))
    cobalt.dispatchEvent(mouse(`click`))
    cobalt.dispatchEvent(mouse(`mouseleave`))
    nickel.dispatchEvent(mouse(`mouseenter`))
    flushSync()
    expect(title()).toBe(`28 Nickel`)
    // without a tooltip or click handler a click does nothing, so it is no button
    document.body.innerHTML = ``
    mount_table({ tile_plots: { Fe: { x: [0, 1], y: [0, 1] } }, tooltip: false })
    const fe_tile = tile_of(`Fe`)
    expect([fe_tile.getAttribute(`role`), fe_tile.tabIndex]).toStrictEqual([null, 0])
  })

  test(`labels over tile plots are outlined in the color behind them`, () => {
    const query_all = (selector: string) => [
      ...document.querySelectorAll<HTMLElement>(selector),
    ]
    const halos = (selector: string) =>
      query_all(selector).map((node) => node.style.getPropertyValue(`--label-halo`))
    const [iron, cobalt, nickel] = [`Fe`, `Co`, `Ni`].map(
      (symbol) => `[data-element-symbol="${symbol}"]`,
    )
    const plot = { values: [1, 2, 2] }
    const tile_plots = { Fe: plot, Co: plot, Ni: plot }
    mount_table({
      tile_plots,
      heatmap_values: { Fe: 1, Co: [1, 3] },
      color_overrides: { Ni: `rgba(0, 0, 0, 0.7)` },
    })
    const hex = (color: string) => rgb(color).formatHex()
    expect(halos(iron).map(hex)).toStrictEqual([hex(query_all(iron)[0].style.backgroundColor)])
    // a split tile's values lie on their own segments
    const segment_fills = query_all(`${cobalt} .segment`).map((segment) =>
      hex(segment.style.backgroundColor),
    )
    expect(new Set(segment_fills).size).toBe(2)
    expect(halos(`${cobalt} .multi-value`).map(hex)).toStrictEqual(segment_fills)
    // see-through fills blend with the page, unless --elem-label-halo says it's unknown
    expect(halos(nickel)).toStrictEqual([`var(--elem-label-halo, #4d4d4d)`])
    document.body.innerHTML = ``
    // its symbol lies across them all, so the outline contrasts with the text
    mount_table({
      tile_plots,
      heatmap_values: { Co: [1, 3] },
      tile_props: { text_color: `white` },
    })
    expect(halos(cobalt)).toStrictEqual([`black`])
  })

  test(`histogram bars are fainter than the labels over them unless colored`, () => {
    const opacities = (config: ComponentProps<typeof PeriodicTable>[`tile_plot_config`]) => {
      document.body.innerHTML = ``
      mount_table({
        tile_plots: { Fe: [{ values: [1, 2] }, { values: [3], color: `red` }] },
        tile_plot_config: config,
      })
      return [...document.querySelectorAll(`.tile-plot .bars`)].map((bars) =>
        bars.getAttribute(`fill-opacity`),
      )
    }
    expect(opacities({})).toStrictEqual([`0.4`, null])
    expect(opacities({ color: `blue` })).toStrictEqual([null, null])
  })

  // the enlarged plot lays out from its measured size: unmeasured (0x0) shows only the hint
  test.each([
    // 250x266px plot box: about one tick per 60px on x and 40px on y
    [
      `line`,
      300,
      { Fe: { x: [0, 10], y: [0, 5] } },
      { mode: `line` },
      [`0`, `2`, `4`, `6`, `8`, `10`],
      [`0`, `1`, `2`, `3`, `4`, `5`],
    ],
    // log_y: 0 and powers of ten up to the tallest count; at 100px, 1 sits 9px above 0 and drops
    [
      `log histogram`,
      100,
      { Fe: { values: [...Array(150).fill(1), 2] } },
      { log_y: true },
      null,
      [`0`, `10`, `100`],
    ],
    [`unmeasured`, 0, { Fe: { x: [0, 10], y: [0, 5] } }, { mode: `line` }, null, null],
  ] as const)(
    `hovering a plot tile enlarges it in the inset: %s`,
    (_name, size, tile_plots, config, x_labels, y_labels) => {
      vi.spyOn(HTMLElement.prototype, `clientWidth`, `get`).mockReturnValue(size)
      vi.spyOn(HTMLElement.prototype, `clientHeight`, `get`).mockReturnValue(size)
      mount_table({ tile_plots, tile_plot_config: config })
      const zoom = doc_query(`.auto-colorbar-inset .tile-zoom`)
      const hint = `Hover, tap or focus a tile to enlarge its plot`
      expect(zoom.querySelector(`figcaption`)?.textContent).toBe(hint)
      tile_of(`Fe`).dispatchEvent(mouseenter)
      flush_layout()
      if (!size) {
        expect(zoom.querySelector(`svg`)).toBeNull()
        expect(zoom.querySelector(`figcaption`)?.textContent).toBe(hint)
        return
      }
      expect(zoom.querySelector(`svg[role="img"] .title`)?.textContent).toBe(`26 Iron`)
      expect(zoom.querySelector(`.marks path`)?.getAttribute(`d`)).toBe(
        doc_query(`[data-element-symbol="Fe"] .tile-plot path`).getAttribute(`d`),
      )
      const tick_labels = (anchor: string) =>
        [...zoom.querySelectorAll(`g text[text-anchor="${anchor}"]`)].map(
          (text) => text.textContent,
        )
      if (x_labels) expect(tick_labels(`middle`)).toStrictEqual(x_labels)
      if (y_labels) expect(tick_labels(`end`)).toStrictEqual(y_labels)
      // leaving the tile (crossing a gap or the table edge) keeps the plot, no hint flash
      tile_of(`Fe`).dispatchEvent(new MouseEvent(`mouseleave`))
      flushSync()
      expect(zoom.querySelector(`.title`)?.textContent).toBe(`26 Iron`)
      // a tile without a plot shows the hint again
      tile_of(`Co`).dispatchEvent(mouseenter)
      flushSync()
      expect(zoom.querySelector(`.title`)).toBeNull()
      expect(zoom.querySelector(`figcaption`)?.textContent).toBe(hint)
    },
  )

  test.each([`lanthanide`, `transition metal`] satisfies ElementCategory[])(
    `active_category=%s highlights every tile of that category`,
    (active_category) => {
      mount_table({ active_category })
      expect(document.querySelectorAll(`.element-tile.active`)).toHaveLength(
        CATEGORY_COUNTS[active_category],
      )
    },
  )

  // tiles render in atomic-number order, so no sort is needed
  test.each<[string, TableProps, string[]]>([
    [
      `symbols and element objects`,
      { active_elements: [`H`, element_data[1], `Li`] },
      [`H`, `He`, `Li`],
    ],
    [`empty active_elements`, { active_elements: [] }, []],
    // Li is both in active_elements and an alkali metal; its tile is highlighted once
    [
      `active_elements with active_element and active_category`,
      {
        active_elements: [`H`, `Li`],
        active_element: element_data[5],
        active_category: `alkali metal`,
      },
      [`H`, `Li`, `C`, `Na`, `K`, `Rb`, `Cs`, `Fr`],
    ],
  ])(`%s highlight %j`, (_desc, props, expected_symbols) => {
    mount_table(props)
    const active_symbols = [...document.querySelectorAll(`.element-tile.active`)].map((tile) =>
      tile.getAttribute(`data-element-symbol`),
    )
    expect(active_symbols).toStrictEqual(expected_symbols)
  })

  test(`error handling for heatmap_values arrays longer than 118`, () => {
    const error = vi.spyOn(console, `error`).mockImplementation(() => {})
    mount_table({ heatmap_values: [...Array(119).keys()] })
    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`length should be 118 or less`),
    )
  })

  // missing-color resolution for H (absent from every heatmap below)
  test.each([
    [{ He: 5 }, { color: `element-category` }, `#ff8c00`], // category color
    [{ He: 5 }, { color: `#ff0000` }, `#ff0000`], // explicit color
    [{ He: 5 }, {}, `#ccc`], // default gray (heatmap shown, H absent)
    [[], {}, `#ff8c00`], // no heatmap -> element category color
  ] as const)(
    `missing resolution heatmap=%j missing=%j -> %s`,
    (heatmap, missing, expected) => {
      mount_table({ heatmap_values: heatmap as never, missing })
      expect(doc_query(`.element-tile`).style.backgroundColor).toBe(expected)
    },
  )

  test.each([`color_overrides`, `labels`, `links`] as const)(
    `warns on non-symbol %s keys`,
    (prop) => {
      const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
      mount_table({ [prop]: { Fe: `x`, fe: `y` } })
      flushSync()
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        `PeriodicTable ${prop}: keys must be element symbols, got fe`,
      )
    },
  )

  // 0 is real data; a non-symbol key is warned about without dropping the whole heatmap
  test(`zero maps through the color scale, absent elements use the missing fallback`, () => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    const heatmap_values = { H: 0, He: 10, nope: 5 }
    mount_table({ heatmap_values, missing: { color: `#666` } })
    flushSync()
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      `PeriodicTable heatmap_values: keys must be element symbols, got nope`,
    )
    const [hydrogen, helium, lithium] = all_tiles()
    for (const tile of [hydrogen, helium])
      expect([``, `#666`]).not.toContain(tile.style.backgroundColor)
    expect(lithium.style.backgroundColor).toBe(`#666`)
  })

  test.each([
    { values: [undefined, null, false, 10.5], color: `#123456`, log: false },
    { values: [0, -5, 1, 10], color: `#abcdef`, log: true }, // 0 and negatives missing in log mode
  ] as const)(`missing color edge cases (log=$log)`, ({ values, color, log }) => {
    mount_table({
      heatmap_values: values as never,
      missing: { color },
      color_scale: { type: log ? `log` : `linear` },
    })
    expect(tile_bgs(2)).toStrictEqual([color, color])
    // the remaining valid values map through the color scale
    for (const tile of all_tiles().slice(log ? 2 : 3, 4)) {
      expect(tile.style.backgroundColor).not.toBe(color)
    }
  })

  const { lanthanide: lanthanide_color, actinide: actinide_color } = DEFAULT_CATEGORY_COLORS
  // La-Lu/Ac-Lr placeholders: category tint in a plain table; in heatmap mode the missing
  // fill (and missing.style) while their rows hold no data, else
  // the neutral plot-tile fill
  const plot_bg = expect.stringMatching(/--ptable-plot-tile-bg/)
  test.each<[string, TableProps, unknown[], string]>([
    [`plain table`, {}, [lanthanide_color, actinide_color], ``],
    [`no f-block data`, { heatmap_values: { Fe: 1 } }, [`#ccc`, `#ccc`], ``],
    [
      `custom missing color and style`,
      {
        heatmap_values: { Fe: 1 },
        tile_props: { style: `cursor: help` },
        missing: { color: `#123456`, style: `opacity: 0.4` },
      },
      [`#123456`, `#123456`],
      `0.4`,
    ],
    [`lanthanide data`, { heatmap_values: { La: 1, Fe: 2 } }, [plot_bg, `#ccc`], ``],
    [
      `a color override counts as data`,
      { heatmap_values: { Fe: 1 }, color_overrides: { U: `red` } },
      [`#ccc`, plot_bg],
      ``,
    ],
    [
      `element-category missing color`,
      { heatmap_values: { Fe: 1 }, missing: { color: `element-category` } },
      [lanthanide_color, actinide_color],
      ``,
    ],
  ])(`f-block placeholder tiles: %s`, (_desc, props, expected_bgs, opacity) => {
    mount_table(props)
    const placeholders = all_tiles().slice(-2)
    expect(
      placeholders.map((tile) => tile.querySelector(`.symbol`)?.textContent?.trim()),
    ).toStrictEqual([`La-Lu`, `Ac-Lr`])
    expect(placeholders.map((tile) => tile.style.backgroundColor)).toStrictEqual(expected_bgs)
    expect(placeholders.map((tile) => tile.style.opacity)).toStrictEqual([opacity, opacity])
  })

  // missing label/style decorate only absent, non-finite or blank values
  test.each([
    [`absent object key`, { He: 5 }, [true, false]], // H absent -> missing, He present
    [`NaN is missing`, [NaN, 5], [true, false]], // NaN -> missing, value 5 present
    [`blank strings are missing`, [``, `  `], [true, true]],
    [`explicit colors are real data`, [`#ff0000`, `#00ff00`], [false, false]],
  ] as const)(
    `missing decorations apply only to missing tiles: %s`,
    (_desc, heatmap, [t0_missing, t1_missing]) => {
      const missing = { label: `N/A`, style: `opacity: 0.3; outline: 1px solid red;` }
      mount_table({
        heatmap_values: heatmap as never,
        tile_props: { style: `cursor: help` },
        missing,
      })
      const tiles = all_tiles()
      ;[t0_missing, t1_missing].forEach((is_missing, idx) => {
        expect(tiles[idx].textContent?.includes(`N/A`)).toBe(is_missing)
        expect(tiles[idx].style.opacity).toBe(is_missing ? `0.3` : ``)
        expect(tiles[idx].style.outline.includes(`red`)).toBe(is_missing)
      })
    },
  )

  // NaN/Infinity are missing AND must not poison the color-scale domain for valid tiles
  test(`non-finite values don't poison the color-scale domain`, () => {
    const color_scale = (frac: number) =>
      frac >= 0 && frac <= 1 ? `rgb(0, 0, 0)` : `rgb(255, 255, 255)`
    mount_table({
      heatmap_values: [NaN, 1, 2] as never,
      color_scale: { scheme: color_scale },
      missing: { color: `#666` },
    })
    const tiles = all_tiles()
    expect(tiles[0].style.backgroundColor).toBe(`#666`) // NaN -> missing
    // domain is [1, 2] (NaN excluded); valid tiles normalize into [0,1] -> in-range color
    expect(tiles[1].style.backgroundColor).toBe(`rgb(0, 0, 0)`)
    expect(tiles[2].style.backgroundColor).toBe(`rgb(0, 0, 0)`)
  })

  // a multi-value tile is missing only when ALL segments are missing (order-independent)
  test.each([
    [[5, null], false, ``, [`5`]],
    [[null, 5], false, ``, [`5`]], // every segment is checked
    [[NaN, 5], false, ``, [`5`]],
    [[Infinity, 5], false, ``, [`5`]],
    [[`pending`, 5], false, ``, [`5`]],
    [[0, 5], true, ``, [`5`]],
    [[-1, 5], true, ``, [`5`]],
    [[null, null], false, `0.3`, []],
  ] as const)(
    `multi-value tile %j (log=%s) hides missing labels`,
    (value, log, expected_opacity, expected_labels) => {
      mount_table({
        heatmap_values: [value] as never,
        color_scale: { type: log ? `log` : `linear` },
        missing: { style: `opacity: 0.3` },
      })
      const tile = doc_query(`.element-tile`)
      expect(tile.style.opacity).toBe(expected_opacity)
      expect(
        [...tile.querySelectorAll(`.value`)].map((label) => label.textContent),
      ).toStrictEqual(expected_labels)
    },
  )

  // an override paints a solid tile: multi-value segment colors are suppressed, labels kept
  // oxfmt-ignore
  test.each([
    [`numeric`, [1, 2, 3], [`1`]],
    [`color`, [`#ff0000`, `#00ff00`], []],
    [`multi-value`, [[1, 2], [3, 4]], [`1`, `2`]],
  ])(
    `color_overrides take precedence over %s heatmap values`,
    (_kind, heatmap_values, labels) => {
      mount_table({
        heatmap_values: heatmap_values as never,
        color_overrides: { H: `purple`, He: `orange` },
      })
      expect(tile_bgs(2)).toStrictEqual([`purple`, `orange`])
      const hydrogen = doc_query(`.element-tile`)
      expect(hydrogen.querySelectorAll(`.segment`)).toHaveLength(0)
      expect([...hydrogen.querySelectorAll(`.value`)].map((label) => label.textContent)).toStrictEqual(
        labels,
      )
    },
  )

  test(`exports images, plus the heatmap's values by element as JSON when it has any`, async () => {
    mount_table()
    expect(await click_export(null)).toStrictEqual([`PNG`, `WebP`, `JPEG`, `SVG`])
    document.body.innerHTML = ``
    const on_export = vi.fn()
    // a real 0 is a value, elements without one are left out
    mount_table({ heatmap_values: { H: 0, Fe: [1, 2], He: null }, on_export })
    const result = await export_via_pane(on_export, `JSON`)
    expect(result.offered).toStrictEqual([`PNG`, `WebP`, `JPEG`, `SVG`, `JSON`])
    expect(result.filename).toBe(`periodic-table.json`)
    expect(JSON.parse(String(result.data))).toStrictEqual({ H: 0, Fe: [1, 2] })
  })

  // log-mode tooltip scale_context.min must be the smallest positive bound, not cs_min
  test(`log-mode tooltip scale_context.min uses the smallest positive value`, async () => {
    let captured_min: number | undefined
    const tooltip = capture_tooltip<{ scale_context: { min: number } }>((props) => {
      captured_min = props.scale_context.min
    })
    mount_table({ heatmap_values: [0, 2, 8], color_scale: { type: `log` }, tooltip })
    const tiles = all_tiles()
    await fire(tiles[1], mouseenter) // He = 2 (a positive value)
    expect(captured_min).toBe(2) // smallest positive (cs_min_pos), not 0 (cs_min)
  })

  // tooltip `active` ignored active_elements; active_element is pinned to null to isolate them
  test.each([
    [[`H`], true],
    [[], false],
  ] as const)(
    `tooltip active with active_elements=%j is %s`,
    async (active_elements, expected) => {
      let captured_active: boolean | undefined
      const tooltip = capture_tooltip<{ active: boolean }>((props) => {
        captured_active = props.active
      })
      const props = Object.defineProperty(
        { tooltip, active_elements: [...active_elements] },
        `active_element`,
        { get: () => null, set: () => {}, enumerable: true },
      )
      mount_table(props)
      const hydrogen_tile = doc_query(`.element-tile`)
      await fire(hydrogen_tile, mouseenter)
      expect(hydrogen_tile.classList.contains(`active`)).toBe(expected)
      expect(captured_active).toBe(expected)
    },
  )

  test.each([
    [{ H: `/hydrogen`, He: `/helium` }, `A`, `/hydrogen`],
    [null, `DIV`, null],
  ] as const)(`links=%o -> %s tag, %s href`, (links, expected_tag, expected_href) => {
    mount_table({ links: links as never })
    const hydrogen_tile = doc_query(`.element-tile`)
    expect(hydrogen_tile.tagName).toBe(expected_tag)
    expect(hydrogen_tile.getAttribute(`href`)).toBe(expected_href)
  })

  // on by default like every other component's tooltip; false opts out
  test.each([undefined, false] as const)(`tooltip=%s`, async (tooltip) => {
    mount_table({ tooltip, style: `--plot-tooltip-bg: #4fc3f7` })
    const hydrogen_tile = doc_query(`.element-tile`)
    await fire(hydrogen_tile, mouseenter)
    const tooltip_el = document.querySelector<HTMLElement>(`.plot-tooltip`)
    expect(Boolean(tooltip_el)).toBe(tooltip === undefined)
    if (tooltip_el) {
      expect(tooltip_el.textContent).toContain(`Hydrogen`)
      expect(tooltip_el.style.color).toBe(`black`) // contrasts the themed chip
      expect(getComputedStyle(tooltip_el).pointerEvents).toBe(`none`)
      await fire(hydrogen_tile, mouseleave)
      expect(document.querySelector(`.plot-tooltip`)).toBeNull()
    }
  })

  // happy-dom has no layout: stub a 30px-tall tooltip, a 400x300 table and a tile near its
  // bottom. The tooltip hangs below the tile, unless the table clips its overflow (phones pan
  // it), where that would cut it off: then it flips above. Its position counts from the
  // corner of its layer in the table: inside the table's border, and moving with the content
  // of a panned table (here scrolled by 150px), so it stays at its tile in both. A clipping
  // table cuts it off at the inside of its border: the last row's tooltip would fit the
  // table's border box (down to 300px) but not its padding box (down to 295px), so it flips.
  test.each([
    [``, 0, [0, 0], 260, `20px`, `288px`],
    [`overflow: auto`, 0, [0, 0], 260, `20px`, `222px`],
    [`overflow: auto`, 0, [-150, 0], 260, `170px`, `222px`],
    [`border: 5px solid`, 5, [5, 5], 260, `15px`, `283px`],
    [`overflow: auto; border: 5px solid`, 5, [5, 5], 240, `15px`, `197px`],
  ])(
    `tooltip with table style %j (%ipx border), its layer at %j and its tile at y=%i sits at %s, %s`,
    async (style, border, layer_at, tile_top, left, top) => {
      vi.spyOn(HTMLElement.prototype, `offsetHeight`, `get`).mockReturnValue(30)
      mount_table({ style })
      const table = doc_query(`.periodic-table`)
      table.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300)
      const padding_box = [border, border, 400 - 2 * border, 300 - 2 * border]
      for (const [idx, key] of [`Left`, `Top`, `Width`, `Height`].entries()) {
        Object.defineProperty(table, `client${key}`, { value: padding_box[idx] })
      }
      doc_query(`.periodic-table > .overlay-layer`).getBoundingClientRect = () =>
        new DOMRect(layer_at[0], layer_at[1], 400, 300)
      const tile = doc_query(`.element-tile`)
      tile.getBoundingClientRect = () => new DOMRect(10, tile_top, 20, 20)
      await fire(tile, mouseenter)
      const tooltip = doc_query(`.periodic-table > .overlay-layer > .plot-tooltip`)
      expect([tooltip.style.left, tooltip.style.top]).toStrictEqual([left, top])
    },
  )

  describe(`multi-value heatmaps`, () => {
    const hex_colors = [`#ff0000`, `#00ff00`, `#0000ff`, `#ffff00`]
    // numeric arrays map through the color scale, color arrays paint their segments verbatim
    test.each(
      [2, 3, 4].flatMap((n_segments) => {
        const nums = Array.from({ length: n_segments }, (_unused, idx) => idx + 1)
        const hexes = hex_colors.slice(0, n_segments)
        return [
          { kind: `numeric`, n_segments, values: [nums, nums.map((num) => num * 10)] },
          { kind: `color`, n_segments, values: [hexes, hexes.toReversed()] },
        ]
      }),
    )(`$kind arrays render $n_segments segments`, ({ kind, n_segments, values }) => {
      mount_table({ heatmap_values: values })
      const tile = doc_query(`.element-tile`)
      expect(tile.style.backgroundColor).toBe(`transparent`)
      const segment_colors = [...tile.querySelectorAll<HTMLElement>(`.segment`)].map(
        (segment) => segment.style.backgroundColor,
      )
      expect(segment_colors).toHaveLength(n_segments)
      if (kind === `color`) expect(segment_colors).toStrictEqual(values[0])
      else for (const color of segment_colors) expect([``, `transparent`]).not.toContain(color)
    })

    test(`tile_props text_color colors segment labels but cannot replace segments`, () => {
      mount_table({
        heatmap_values: [[1, 2]],
        tile_props: { text_color: `red`, segments: [{ color: `red` }] } as never,
      })
      const tile = doc_query(`.element-tile`)
      expect(tile.querySelectorAll(`.segment`)).toHaveLength(2)
      expect(
        [...tile.querySelectorAll<HTMLElement>(`.multi-value`)].map(
          (label) => label.style.color,
        ),
      ).toStrictEqual([`red`, `red`])
    })

    test(`mixed single values, numeric and color arrays render side by side`, async () => {
      mount_table({
        heatmap_values: [
          `#ff0000`,
          [10, 0.1 + 0.2],
          [`#00ff00`, `#0000ff`],
          42,
          [4, 5, 6],
          [1, 2, 3, 4, 0.1 + 0.2],
          [0, null, NaN, ``, -Infinity],
        ] as never,
      })
      const tiles = all_tiles()
      expect(tile_bgs(3)).toStrictEqual([
        `#ff0000`, // single color
        `transparent`, // numeric array
        `transparent`, // color array
      ])
      expect([``, `transparent`]).not.toContain(tiles[3].style.backgroundColor) // single number
      expect(tiles[4].querySelectorAll(`.segment`)).toHaveLength(3)
      // the tooltip lists the values only when the tile hides some of their labels: colors,
      // more values than segments, or labels the tile is too small for (a container query
      // hides them; display: none stands in here). Numbers formatted like the tile labels.
      tiles[3].querySelector<HTMLElement>(`.value`)?.style.setProperty(`display`, `none`)
      for (const [idx, name, values] of [
        [0, `Hydrogen`, `Value: #ff0000`],
        [1, `Helium`, null],
        [2, `Lithium`, `Values: #00ff00, #0000ff`],
        [3, `Beryllium`, `Value: 42`],
        [4, `Boron`, null],
        [5, `Carbon`, `Values: 1, 2, 3, 4, 0.3`],
        [6, `Nitrogen`, `Values: 0, n/a, n/a, n/a, n/a`],
      ] as const) {
        await fire(tiles[idx], mouseenter)
        const tooltip_text = doc_query(`.plot-tooltip`).textContent?.trim()
        expect(tooltip_text).toContain(name)
        if (values) expect(tooltip_text?.endsWith(values)).toBe(true)
        else expect(tooltip_text).not.toContain(`Values`)
        await fire(tiles[idx], mouseleave)
        expect(document.querySelector(`.plot-tooltip`)).toBeNull()
      }
    })
  })

  // the legend's label rows run top to bottom by segment centroid (top, then left); each
  // segment's dot sits at its centroid x (dot_xs, in row order) and its row's y, so every
  // leader runs level to its label, clear of the other segments' dots
  const third = 100 / 3
  test.each<[string[], TableProps[`split_layout`], string, number[], number[]]>([
    [[`A`, `B`], undefined, `diagonal`, [0, 1], [third, 2 * third]],
    [[`A`, `B`, `C`], undefined, `horizontal`, [0, 1, 2], [50, 50, 50]],
    [[`A`, `B`, `C`], `vertical`, `vertical`, [0, 1, 2], [third / 2, 50, 250 / 3]],
    [[`A`, `B`, `C`, `D`], undefined, `quadrant`, [0, 1, 2, 3], [25, 75, 25, 75]],
    // top, left, right, bottom triangles
    [
      [`A`, `B`, `C`, `D`],
      `triangular`,
      `triangular`,
      [0, 3, 1, 2],
      [50, third / 2, 250 / 3, 50],
    ],
  ])(
    `split_labels %j (split_layout=%s) draw a %s legend`,
    (split_labels, split_layout, layout, row_segments, dot_xs) => {
      const values = split_labels.map((_label, idx) => idx)
      mount_table({ heatmap_values: [values, values], split_labels, split_layout })
      const legend = doc_query(`.auto-colorbar-inset .split-legend`)
      expect(legend.dataset.layout).toBe(layout)
      expect(legend.querySelectorAll(`polygon`)).toHaveLength(split_labels.length)
      const rows = [...legend.querySelectorAll<HTMLElement>(`figcaption span`)]
      expect(rows.map((row) => [Number(row.dataset.segment), row.textContent])).toStrictEqual(
        row_segments.map((idx) => [idx, split_labels[idx]]),
      )
      const circles = [...legend.querySelectorAll(`circle`)].map((circle) =>
        [`cx`, `cy`].map((attr) => circle.getAttribute(attr)),
      )
      // 1e-9 of the 100-unit box absorbs the thirds' float round-off
      circles.forEach(([cx, cy], row) => {
        const row_y = (100 * (row + 0.5)) / dot_xs.length
        expect(Math.abs(Number(cx) - dot_xs[row]) + Math.abs(Number(cy) - row_y)).toBeLessThan(
          1e-9,
        )
      })
      expect(
        [...legend.querySelectorAll(`.leader`)].map((leader) => leader.getAttribute(`points`)),
      ).toStrictEqual(circles.map(([cx, cy]) => `${cx},${cy} 118,${cy} 130,${cy}`))
      // the color bar stays beside the legend
      expect(legend.parentElement?.querySelector(`.colorbar`)).toBeInstanceOf(HTMLElement)
    },
  )

  // dumbbell lanes (any count, unlike 2-4 split segments) get one legend row each, filled in
  // the lane colors
  test(`split_labels name dumbbell lanes in a lanes legend`, () => {
    const split_labels = [`M0`, `M1`, `M2`, `M3`, `M4`]
    const lane_colors = split_labels.map((_label, idx) => `rgb(${idx}, 0, 0)`)
    const values = split_labels.map((_label, idx) => idx)
    mount_table({
      tile_plots: { Fe: { anchor: 1, values }, Cu: { anchor: 2, values } },
      tile_plot_config: { lane_colors },
      split_labels,
      split_layout: `quadrant`, // a tile split layout doesn't apply to lanes
    })
    const legend = doc_query(`.auto-colorbar-inset .split-legend`)
    expect(legend.dataset.layout).toBe(`lanes`)
    const fills = [...legend.querySelectorAll<SVGElement>(`polygon`)].map(
      (polygon) => polygon.style.fill,
    )
    expect(fills).toStrictEqual(lane_colors)
    expect(
      [...legend.querySelectorAll(`figcaption span`)].map((row) => row.textContent),
    ).toStrictEqual(split_labels)
    // no color bar: the legend and enlarged plot share the inset without an empty column
    expect(legend.parentElement?.querySelector(`.colorbar`)).toBeNull()
    // the tooltip lists the anchor and each lane's value named by its label
    tile_of(`Cu`).dispatchEvent(mouseenter)
    flushSync()
    const tooltip_text = doc_query(`.plot-tooltip`).textContent ?? ``
    expect(tooltip_text).toContain(`Reference: 2`)
    expect(tooltip_text).toContain(`M0: 0 (−2)M1: 1 (−1)M2: 2 (0)M3: 3 (+1)M4: 4 (+2)`)
    // each lane's name is keyed to its lane color (ColorKey); the Reference line stays neutral
    const names = [...document.querySelectorAll<HTMLElement>(`.plot-tooltip .color-key`)]
    expect(
      names.map((name) => [name.textContent, name.style.getPropertyValue(`--key-color`)]),
    ).toStrictEqual(split_labels.map((label, idx) => [label, lane_colors[idx]]))
    const reference = [...document.querySelectorAll(`.plot-tooltip small`)].find((line) =>
      line.textContent?.startsWith(`Reference`),
    )
    expect(reference?.querySelector(`.color-key`)).toBeNull()
  })

  // off-range dumbbell values get a label in the enlarged plot: flush with the edge their
  // chevron points at (4px clear of the y axis on the left), 3px above the chevron's top arm
  // (arm 40 of 1000 grid units). 300px inset: a 250x266px plot box at (40, 16), lanes of
  // 89px. At 60px the 9px lanes have no room between chevrons, so labels drop.
  test.each([
    [
      300,
      [
        [`+500`, `end`, `#f00`, 290, 16 + (266 * (167 - 40)) / 1000 - 3],
        [`−500`, `start`, `#00f`, 44, 16 + (266 * (500 - 40)) / 1000 - 3],
      ],
    ],
    [60, []],
  ] as const)(`enlarged %ipx dumbbell plot labels off-range values`, (size, expected) => {
    vi.spyOn(HTMLElement.prototype, `clientWidth`, `get`).mockReturnValue(size)
    vi.spyOn(HTMLElement.prototype, `clientHeight`, `get`).mockReturnValue(size)
    mount_table({
      tile_plots: { Fe: { anchor: 0, values: [500, -500, 5] } },
      tile_plot_config: {
        relative: true,
        x_range: [-10, 10],
        lane_colors: [`#f00`, `#00f`, `#0f0`],
      },
    })
    tile_of(`Fe`).dispatchEvent(mouseenter)
    flush_layout()
    const labels = [
      ...document.querySelectorAll<SVGTextElement>(`.tile-zoom svg > text:not(.title)`),
    ]
    expect(labels).toHaveLength(expected.length)
    labels.forEach((label, idx) => {
      const [text, anchor, color, x, y] = expected[idx]
      expect([
        label.textContent,
        label.getAttribute(`text-anchor`),
        label.style.fill,
      ]).toStrictEqual([text, anchor, color])
      expect(Number(label.getAttribute(`x`))).toBeCloseTo(x, 6)
      expect(Number(label.getAttribute(`y`))).toBeCloseTo(y, 6)
    })
  })

  // the auto color bar spans the heat range (no flat end colors past it, as d3's nice()
  // gives), so its ends are the colors of the extreme tiles and its ticks lie inside
  test.each<[string, TableProps[`color_scale`], number[]]>([
    [`sequential`, { scheme: red_scale }, [14, 3823]],
    [`symmetric`, { scheme: red_scale, symmetric: true }, [-549, 300]],
  ])(`%s auto color bar spans the heat range, ticks inside`, (name, color_scale, values) => {
    mount_table({ heatmap_values: values, color_scale })
    const [lo, hi] = name === `symmetric` ? [-549, 549] : [14, 3823]
    const gradient = doc_query(`.auto-colorbar-inset .colorbar .bar`).getAttribute(`style`)
    const stops = gradient?.match(/rgb\([^)]*\)/g) ?? []
    expect([stops[0], stops.at(-1)]).toStrictEqual([red_scale(0), red_scale(1)])
    // the lowest tile takes the bar's start color (the symmetric range's low end is the data)
    expect(tile_bgs(1)[0]).toBe(stops[0])
    const ticks = [
      ...document.querySelectorAll<HTMLElement>(`.auto-colorbar-inset .tick-label`),
    ]
    expect(ticks.length).toBeGreaterThanOrEqual(2)
    for (const span of ticks) {
      const value = Number(span.textContent?.replace(`−`, `-`).replace(`k`, `e3`))
      const percent = Number(span.style.left.replace(`%`, ``))
      expect(value).toBeGreaterThanOrEqual(lo)
      expect(value).toBeLessThanOrEqual(hi)
      expect(percent).toBeCloseTo((100 * (value - lo)) / (hi - lo), 8)
    }
  })

  test.each<[string, TableProps, string]>([
    [
      `array lengths differing from split_labels`,
      { heatmap_values: [[1, 2]], split_labels: [`A`, `B`, `C`] },
      `split_labels has 3 labels but H has 2 values`,
    ],
    [`a single label`, { heatmap_values: [[1]], split_labels: [`A`] }, `needs 2-4 labels`],
    [
      `only scalar heat values`,
      { heatmap_values: [1, 2], split_labels: [`A`, `B`] },
      `split_labels name split tile segments or dumbbell lanes, but there are neither`,
    ],
    [
      `a label count differing from the dumbbell lanes`,
      { tile_plots: { Fe: { anchor: 1, values: [1, 2, 3] } }, split_labels: [`A`, `B`] },
      `split_labels has 2 labels but dumbbell tile plots have 3 lanes`,
    ],
    [
      // the table's own check, ahead of SplitLegend's and the tile's
      `a layout not valid for the count`,
      { heatmap_values: [[1, 2]], split_labels: [`A`, `B`], split_layout: `quadrant` },
      `PeriodicTable split_layout "quadrant" doesn't fit every split tile: 2 segments (H) allow diagonal`,
    ],
  ])(`split_labels with %s throw`, (_desc, props, message) => {
    expect(() => mount_table(props)).toThrow(message)
  })

  // one split_layout reaches every tile, so the table checks it against each split tile's
  // segment count (past 4 clamps to 4) and names all misfits, not just the first tile's
  test.each<[string, TableProps[`heatmap_values`], string | null]>([
    [`horizontal`, { Fe: [1, 2, 3], O: [1, 2] }, `2 segments (O) allow diagonal`],
    [
      `diagonal`,
      { N: [1, 2], Fe: [1, 2, 3], Cu: [1, 2, 3, 4, 5], Zn: [4, 5, 6] },
      `3 segments (Fe, Zn) allow horizontal, vertical; 4 segments (Cu) allow quadrant, triangular`,
    ],
    // all-missing and single-value arrays draw one segment, which takes any layout
    [`horizontal`, { Fe: [1, 2, 3], O: [null, null] as never, N: [1] }, null],
  ])(`split_layout %s over heatmap_values %j`, (split_layout, heatmap_values, misfits) => {
    const run = () => mount_table({ heatmap_values, split_layout: split_layout as never })
    if (misfits === null) {
      run()
      expect(tile_of(`Fe`).querySelectorAll(`.segment`)).toHaveLength(3)
    } else
      expect(run).toThrow(
        `PeriodicTable split_layout "${split_layout}" doesn't fit every split tile: ${misfits}`,
      )
  })

  test(`a custom inset replaces the split legend; split_labels and tile_badges reach tooltips`, async () => {
    mount_table({
      heatmap_values: [
        [1, 2],
        [3, 4.5],
      ],
      split_labels: [`A`, `B`],
      inset: createRawSnippet(() => ({ render: () => `<div></div>` })),
      tile_badges: { He: { text: `TP`, title: `triple point, not 1 atm` }, Li: `†` },
    })
    expect(document.querySelector(`.split-legend`)).toBeNull()
    const badges = [...document.querySelectorAll<HTMLElement>(`.element-tile .badge`)]
    expect(
      badges.map(
        (badge) => badge.closest<HTMLElement>(`.element-tile`)?.dataset.elementSymbol,
      ),
    ).toStrictEqual([`He`, `Li`])
    expect(badges.map((badge) => badge.getAttribute(`aria-label`))).toStrictEqual([
      `triple point, not 1 atm`,
      `†`,
    ])
    // with its value labels hidden, the tooltip names each value by its split label
    const helium = tile_of(`He`)
    for (const label of helium.querySelectorAll<HTMLElement>(`.value`))
      label.style.setProperty(`display`, `none`)
    await fire(helium, mouseenter)
    const tooltip_text = doc_query(`.plot-tooltip`).textContent ?? ``
    expect(tooltip_text).toContain(`triple point, not 1 atm`)
    expect(tooltip_text.trim().endsWith(`A: 3, B: 4.5`)).toBe(true)
  })

  // hex arrays are covered by the mixed multi-value test
  test.each([
    [`object`, { H: `#ff0000`, He: `#00ff00` }, [`#ff0000`, `#00ff00`]],
    [`detected formats`, [`rgb(255, 0, 0)`, `var(--blue)`], [`rgb(255, 0, 0)`, `var(--blue)`]],
  ])(
    `single color heatmap values (%s) paint tiles verbatim`,
    (_desc, heatmap_values, expected) => {
      mount_table({ heatmap_values })
      expect(tile_bgs(2)).toStrictEqual(expected)
    },
  )

  describe(`automatic ColorBar integration`, () => {
    const tick_extent = (): number[] => {
      const ticks = [...document.querySelectorAll(`.colorbar .tick-label`)]
        .map((tick_label) => Number(tick_label.textContent?.trim() || ``))
        .filter((val) => !isNaN(val))
      return [Math.min(...ticks), Math.max(...ticks)]
    }

    test(`shows ColorBar with correct structure and defaults`, () => {
      // [0, 100] snaps to exactly 3 nice ticks: 0, 50, 100
      mount_table({ heatmap_values: [0, 50, 100] })
      const table_inset = doc_query(`.table-inset`)
      const colorbar = query(table_inset, `.colorbar`)
      expect(doc_query(`.periodic-table`).firstElementChild).toBe(table_inset)
      expect(query(colorbar, `.bar`).style.background).toContain(`linear-gradient`)
      expect(colorbar.querySelectorAll(`.tick-label.tick-primary`)).toHaveLength(3)
    })

    test.each([
      [{ color_bar: null }, `color_bar=null`],
      [{ heatmap_values: [] }, `empty heatmap`],
      [{ heatmap_values: [``, `  `] }, `blank values`],
      [{ heatmap_values: [`#f00`, `#0f0`] as never }, `color-only values`],
    ])(`does not show ColorBar for %s`, (props, _desc) => {
      mount_table({ heatmap_values: [1, 2, 3], ...props })
      expect(document.querySelector(`.colorbar`)).toBeNull()
    })

    test(`custom inset takes precedence over automatic ColorBar`, () => {
      let rendered = false
      mount_table({
        heatmap_values: [1, 2, 3],
        inset: createRawSnippet(() => {
          rendered = true
          return { render: () => `<div></div>` }
        }),
      })
      expect(document.querySelector(`.colorbar`)).toBeNull()
      expect(rendered).toBe(true)
    })

    test(`color_bar props customize title, wrapper style and ticks`, () => {
      mount_table({
        heatmap_values: [1, 2, 3],
        color_bar: {
          title: `Test Property`,
          wrapper_style: `width: 70%`,
          tick_labels: 3,
          tick_side: `secondary`,
          snap_ticks: false,
        },
      })
      const inset = doc_query(`.table-inset`)
      const colorbar = query(inset, `.colorbar`)
      expect(inset.classList.contains(`auto-colorbar-inset`)).toBe(true)
      expect(colorbar.style.width).toBe(`70%`)
      expect(colorbar.querySelector(`.label`)?.textContent).toBe(`Test Property`)
      expect(colorbar.querySelectorAll(`.tick-label.tick-secondary`)).toHaveLength(3)
    })

    test(`extending the color bar also scales the tiles to the rounded bounds`, () => {
      mount_table({
        heatmap_values: [1, 15000, 27946],
        color_scale: { scheme: red_scale },
        color_bar: { extend_range: true },
      })
      expect(tile_bg_reds(3)).toStrictEqual([0, 128, 238])
      expect(doc_query(`.colorbar .tick-label:last-child`).textContent?.trim()).toBe(`30k`)
    })

    test(`log tile colors use true log mapping matching the powers-of-10 ColorBar`, () => {
      mount_table({
        heatmap_values: [1, 10, 100, 1000],
        color_scale: { scheme: red_scale, type: `log` },
      })
      const tick_text = [...document.querySelectorAll(`.tick-label`)].map((label) =>
        label.textContent?.trim(),
      )
      expect(tick_text).toStrictEqual([`1`, `10`, `100`, `1k`])
      // decades sit at thirds of the ramp (a log1p mapping would put 10 at ~0.27)
      expect(tile_bg_reds(4)).toStrictEqual([0, 85, 170, 255])
    })

    // tiles and the auto ColorBar share one ramp clamped to an explicit value_range
    test(`value_range clamps tile colors without scanning the data extent`, () => {
      const extent_spy = vi.spyOn(math, `array_extent`)
      mount_table({
        heatmap_values: [-5, 0, 5, 10, 20],
        color_scale: { scheme: red_scale, value_range: [0, 10] },
      })
      expect(tile_bg_reds(5)).toStrictEqual([0, 0, 128, 255, 255])
      expect(extent_spy).not.toHaveBeenCalled()
      expect(tick_extent()).toStrictEqual([0, 10])
    })

    // a null end keeps the data bound; palette_range clips tiles and bar alike
    test(`a half-set value_range and a palette_range`, () => {
      mount_table({
        heatmap_values: [0, 5, 10, 20],
        color_scale: { scheme: red_scale, value_range: [null, 10], palette_range: [0.5, 1] },
      })
      expect(tile_bg_reds(4)).toStrictEqual([128, 191, 255, 255])
      expect(tick_extent()).toStrictEqual([0, 10])
    })

    // a non-positive min has no log image: start at the smallest positive value, not LOG_EPS
    test(`log mode lifts a non-positive value_range min to the smallest positive value`, () => {
      mount_table({
        heatmap_values: [1, 10, 100],
        color_scale: { scheme: red_scale, type: `log`, value_range: [0, 100] },
      })
      // the log midpoint lands 1 ulp below 0.5, on the 127.5 byte rounding boundary
      expect(tile_bg_reds(3)).toStrictEqual([0, expect.toBeOneOf([127, 128]), 255])
      expect(tick_extent()).toStrictEqual([1, 100])
    })

    // symmetric widens tiles and bar to ±max|value|; midpoint keeps the data range but maps 0
    // to the ramp center, in the bar's gradient too: of 50 stops over [-50, 200], stop 10
    // (value 1.02) is red 128 there but would be 52 on a plain linear ramp
    test.each([
      [`symmetric`, { symmetric: true }, [96, 128, 255], [-200, 200], 24, 125], // stop 24: -4.08
      [`midpoint`, { midpoint: 0 }, [0, 128, 255], [-50, 200], 10, 128],
    ] as const)(
      `diverging %s scale colors tiles and the ColorBar alike`,
      (_desc, config, reds, ticks, center_stop, center_red) => {
        mount_table({
          heatmap_values: [-50, 0, 200],
          color_scale: { scheme: red_scale, ...config },
          color_bar: { snap_ticks: false },
        })
        expect(tile_bg_reds(3)).toStrictEqual(reds)
        // tick labels write negatives with a unicode minus
        const tick_values = [...document.querySelectorAll(`.colorbar .tick-label`)].map(
          (label) => Number(label.textContent?.trim().replace(`\u2212`, `-`)),
        )
        expect([tick_values[0], tick_values.at(-1)]).toStrictEqual(ticks)
        const stops = doc_query(`.colorbar .bar`).style.background.match(/rgb\(\d+/g) ?? []
        expect(stops).toHaveLength(50)
        const stop_reds = [0, center_stop, 49].map((idx) => Number(stops[idx].slice(4)))
        expect(stop_reds).toStrictEqual([0, center_red, 255])
      },
    )

    // ticks span the numeric data extent; colors and array entries are unpacked
    test.each<[string, TableProps[`heatmap_values`]]>([
      [`numbers`, [10, 20, 30, 40, 50]],
      [`mixed numeric and color`, [10, 20, `#ff0000`, 40, 50] as never],
      [`array values`, [[10, 20], [30, 40], 50] as never],
    ])(`ColorBar ticks span the data range of %s`, (_desc, heatmap_values) => {
      mount_table({ heatmap_values })
      expect(tick_extent()).toStrictEqual([10, 50])
    })
  })
})
