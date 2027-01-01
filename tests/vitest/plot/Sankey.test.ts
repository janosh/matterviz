import type { ShowControlsProp } from '#lib/controls.ts'
import Sankey from '#lib/plot/sankey/Sankey.svelte'
import { plot_color } from '#lib/colors/index.ts'
import { format_num } from 'svelte-widgets/format'
import { color as d3_color } from 'd3-color'
import type {
  SankeyData,
  SankeyLinkHandlerProps,
  SankeyNode,
  SankeyNodeHandlerProps,
} from '#lib/plot/index.ts'
import type { ComponentProps } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import {
  bucket_sankey_data,
  compute_sankey_layout,
  type PositionedNode,
} from '#lib/plot/sankey/sankey.ts'
import {
  type_into,
  pin_cycle,
  export_via_pane,
  fire,
  keydown,
  mount_sized,
  mouse,
  plot_svg,
  query,
  svg_mark_driver,
  with_measured_text,
  shown_text,
} from '../setup.ts'

const data: SankeyData = {
  nodes: [
    { label: `A`, color: `#e15759` },
    { label: `B`, color: `#4e79a7` },
    { label: `C`, color: `#59a14f` },
    { label: `D` },
  ],
  links: [
    { source: 0, target: 2, value: 8 },
    { source: 1, target: 2, value: 4 },
    { source: 2, target: 3, value: 12 },
  ],
}

const drawn_labels = (plot: HTMLElement) =>
  [...plot.querySelectorAll(`.node-label`)].map(shown_text)

// Names of the nodes drawn at an opacity, which their labels (a layer above all nodes) share
const names_at_opacity = (plot: HTMLElement, opacity: string) => {
  const at_opacity = (selector: string) =>
    [...plot.querySelectorAll<SVGElement>(selector)].map((el) => el.style.opacity === opacity)
  expect(at_opacity(`.node-label`)).toStrictEqual(at_opacity(`.node`))
  return [...plot.querySelectorAll<SVGElement>(`.node-label`)]
    .filter((label) => label.style.opacity === opacity)
    .map(shown_text)
}

// not flow-conserving: B passes on three times what it receives
const mid_source: SankeyData = {
  nodes: [{ label: `A` }, { label: `B` }, { label: `C` }],
  links: [
    { source: 0, target: 1, value: 10 },
    { source: 1, target: 2, value: 30 },
  ],
}

// id-only nodes: one big flow plus a long tail of small terminal ones, the shape bucketing exists for
const tail: SankeyData = {
  nodes: [`src`, `big`, `a`, `b`, `c`].map((id) => ({ id })),
  links: Object.entries({ big: 90, a: 4, b: 3, c: 3 }).map(([target, value]) => ({
    source: `src`,
    target,
    value,
  })),
}

const mount_sized_sankey = (
  props: Partial<ComponentProps<typeof Sankey>>,
): Promise<HTMLElement> =>
  mount_sized(Sankey, props, { selector: `.sankey`, width: 500, height: 360 })

// Types a value into the controls pane's number input with this max (which tells them apart)
const set_number = async (plot: HTMLElement, max: string, value: number) => {
  const input = query(plot, `input[type="number"][max="${max}"]`, HTMLInputElement)
  await type_into(input, value)
}

describe(`Sankey`, () => {
  test.each([
    [`never`, false, false],
    [{ hidden: [`controls`] }, false, true],
    [{ mode: `always`, hidden: [`fullscreen`] }, true, false],
  ] satisfies [ShowControlsProp<`controls` | `fullscreen`>, boolean, boolean][])(
    `shared controls %j`,
    async (show_controls, controls, fullscreen) => {
      const plot = await mount_sized_sankey({ data, show_controls })
      expect(Boolean(plot.querySelector(`.control-pane-toggle`))).toBe(controls)
      expect(Boolean(plot.querySelector(`.fullscreen-btn`))).toBe(fullscreen)
    },
  )

  test(`chrome owns mode and style without applying either twice`, async () => {
    const plot = await mount_sized_sankey({
      data,
      show_controls: { mode: `hover`, style: `opacity: 0.5` },
    })
    const row = plot.querySelector<HTMLElement>(`.header-controls`)
    const toggle = plot.querySelector<HTMLElement>(`.control-pane-toggle`)
    expect(row?.classList.contains(`hover-visible`)).toBe(true)
    expect(row?.style.opacity).toBe(`0.5`)
    expect(toggle?.classList.contains(`always-visible`)).toBe(true)
    expect(toggle?.style.opacity).toBe(``)
  })

  test.each([
    [`horizontal`, true],
    [`vertical`, false],
  ] as const)(
    `%s: one colored rect per node, one path per link, show_node_labels=%s`,
    async (orientation, show_node_labels) => {
      const plot = await mount_sized_sankey({ data, orientation, show_node_labels })
      // explicit node colors win, the rest fall back to the palette by node position
      expect(
        [...plot.querySelectorAll(`.nodes rect`)].map((rect) => rect.getAttribute(`fill`)),
      ).toStrictEqual([`#e15759`, `#4e79a7`, `#59a14f`, plot_color(3)])
      expect(plot.querySelectorAll(`.links path`)).toHaveLength(data.links.length)
      // else custom links that only stroke a curve would be filled black
      expect(query(plot, `.links`).getAttribute(`fill`)).toBe(`none`)
      expect(plot.querySelectorAll(`.node-label`)).toHaveLength(
        show_node_labels ? data.nodes.length : 0,
      )
      // without click handlers, marks are not focusable buttons
      for (const mark of [query(plot, `.nodes rect`), query(plot, `.links path`)]) {
        for (const attr of [`role`, `tabindex`, `aria-label`])
          expect(mark.hasAttribute(attr)).toBe(false)
      }
    },
  )

  // percent is of the flow entering the diagram (A + B = 12), which C and D carry in full
  test.each([
    [{}, [`A`, `B`, `C`, `D`]],
    [{ label_text: `value` }, [`8`, `4`, `12`, `12`]],
    [{ label_text: `percent` }, [`66.7%`, `33.3%`, `100%`, `100%`]],
    [{ label_text: `label+value` }, [`A 8`, `B 4`, `C 12`, `D 12`]],
    [{ label_text: `label+percent` }, [`A 66.7%`, `B 33.3%`, `C 100%`, `D 100%`]],
    [
      { label_text: `label+value`, value_format: `.0%` },
      [`A 800%`, `B 400%`, `C 1200%`, `D 1200%`],
    ],
    // a node_label formatter replaces label_text
    [
      {
        label_text: `value`,
        node_label: (node: PositionedNode) =>
          `${node.id}: ${format_num(node.fraction, `.2f`)}`,
      },
      [`0: 0.67`, `1: 0.33`, `2: 1.00`, `3: 1.00`],
    ],
    // B emits 30 on 10 received, so 30 enters the diagram in all (A's 10 + B's surplus 20)
    [{ data: mid_source, label_text: `label+percent` }, [`A 33.3%`, `B 100%`, `C 100%`]],
  ] satisfies [Partial<ComponentProps<typeof Sankey>>, string[]][])(
    `node labels %#: %j`,
    async (props, expected) => {
      const plot = await mount_sized_sankey({ data, ...props })
      const labels = [...plot.querySelectorAll(`.node-label`)].map(
        (label) => label.textContent,
      )
      expect(labels).toStrictEqual(expected)
    },
  )

  // a's label is written towards b; an empty one takes no room from others
  test.each([
    [`short`, [`short`, `b`, `c`]],
    [`a label reaching over node b`, [`b`, `c`]],
    [``, [`b`, `c`]],
  ])(`first node labelled %j: drawn labels %j`, async (first, expected) => {
    const chain = {
      nodes: [first, `b`, `c`].map((label) => ({ label })),
      links: [
        { source: 0, target: 1, value: 1 },
        { source: 1, target: 2, value: 1 },
      ],
    }
    const plot = await with_measured_text(
      () => mount_sized_sankey({ data: chain, node_label: ({ label }) => label ?? `` }),
      8,
    )
    expect(drawn_labels(plot)).toStrictEqual(expected)
  })

  test(`a cyclic graph renders the error naming the cycle instead of a diagram`, async () => {
    const plot = await mount_sized_sankey({
      data: {
        nodes: [{ label: `A` }, { label: `B` }],
        links: [
          { source: 0, target: 1, value: 1 },
          { source: 1, target: 0, value: 1 },
        ],
      },
    })
    expect(plot.querySelector(`.viewer-error [role="alert"]`)?.textContent).toContain(
      `cycle A -> B -> A`,
    )
    expect(plot.querySelectorAll(`.nodes rect`)).toHaveLength(0)
  })

  test(`gradient mode emits one linearGradient per link`, async () => {
    const plot = await mount_sized_sankey({ data, link_color_mode: `gradient` })
    expect(plot.querySelectorAll(`linearGradient`)).toHaveLength(data.links.length)
    const first_path = plot.querySelector(`.links path`)
    expect(first_path?.getAttribute(`fill`)?.startsWith(`url(#`)).toBe(true)
  })

  // an explicit link color wins over the node color in both ribbon and tooltip; a static
  // var() ribbon resolves to its own grey, not the source node's color. Each end the chip
  // doesn't already wear is keyed to its node's color (first link: A -> C).
  const [key_a, key_c] = [
    [`A`, `#e15759`],
    [`C`, `#59a14f`],
  ]
  test.each<
    [`source` | `target` | `static`, string | undefined, string | undefined, string[][]]
  >([
    [`source`, undefined, undefined, [key_c]],
    [`target`, undefined, undefined, [key_a]],
    [`source`, `#123456`, undefined, [key_a, key_c]],
    [`static`, undefined, `#888888`, [key_a, key_c]],
  ])(
    `link tooltip wears the ribbon color in %s mode (link color %s)`,
    async (link_color_mode, color, expected, keys) => {
      const links = data.links.map((link) => ({ ...link, color: color ?? link.color }))
      const plot = await mount_sized_sankey({ data: { ...data, links }, link_color_mode })
      const link = query(plot, `.links path`)
      await fire(link, mouse(`mousemove`, { clientX: 200, clientY: 100 }))
      const tooltip = query(plot, `.plot-tooltip`)
      const hex = (css: string | null) => d3_color(css ?? ``)?.formatHex()
      expect(hex(tooltip.style.backgroundColor)).toBe(
        expected ?? hex(link.getAttribute(`fill`)),
      )
      const keyed = [...tooltip.querySelectorAll<HTMLElement>(`.color-key`)].map((key) => [
        key.textContent,
        key.style.getPropertyValue(`--key-color`),
      ])
      expect(keyed).toStrictEqual(keys)
    },
  )

  // Nodes take no focus without on_node_click (which would claim the click), so Escape reaches
  // the chart through its hover-scoped keys
  test(`a node click pins its tooltip; it again, empty space or Escape unpin`, async () => {
    const plot = await mount_sized_sankey({ data })
    const nodes = [...plot.querySelectorAll(`.nodes rect`)]
    const driver = svg_mark_driver(nodes, plot_svg(plot))
    // a hover look keeps the target's node opaque and dims the unlinked rest (B beside A)
    const opacity = (node: Element) => node.closest<SVGElement>(`.node`)?.style.opacity
    const lit = (idx: 0 | 1) =>
      opacity(nodes[idx]) === `1` && nodes.some((node) => opacity(node) !== `1`)
    expect(await pin_cycle(driver, { lit })).toBe(`A: 8`)
  })

  test(`hovering a node then a link swaps the tooltip and fires each callback once`, async () => {
    const [on_node_hover, on_link_hover] = [vi.fn(), vi.fn()]
    const plot = await mount_sized_sankey({ data, on_node_hover, on_link_hover })
    const rect = plot.querySelector<SVGRectElement>(`.nodes rect`)
    const hover = (element: Element | null | undefined, coord_x = 0, coord_y = 0) =>
      fire(element, mouse(`mousemove`, { clientX: coord_x, clientY: coord_y }))
    await hover(rect, 30, 40)
    const tooltip = () => plot.querySelector<HTMLElement>(`.plot-tooltip`)
    expect(tooltip()?.textContent).toMatch(/A.*8/)
    // Anchored at the cursor, constrained to the 500x360 chart. `avoid_cursor` widens the
    // 10px x offset to the pointer glyph's width; y keeps its 5px offset.
    expect([tooltip()?.style.left, tooltip()?.style.top]).toStrictEqual([`48px`, `45px`])
    expect(on_node_hover).toHaveBeenCalledOnce()
    expect(on_node_hover.mock.calls[0][0] as SankeyNodeHandlerProps).toMatchObject({
      type: `node`,
      label: `A`,
      value: 8,
      color: `#e15759`,
    })
    // moving within the same node only moves the chip, no second callback
    await hover(rect, 35, 40)
    expect(on_node_hover).toHaveBeenCalledOnce()
    // a cursor near the right edge flips the chip to the left of the anchor
    await hover(rect, 490, 40)
    expect(tooltip()?.style.left).toBe(`332px`) // 490 - 18 - 140 (flipped left)

    const opacities = () =>
      [...plot.querySelectorAll(`.links path`)].map((path) =>
        Number(path.getAttribute(`fill-opacity`)),
      )
    const on_node = opacities()
    expect(on_node[0]).toBeGreaterThan(on_node[1])
    await hover(plot.querySelectorAll(`.nodes rect`)[1], 30, 40)
    expect(opacities()).toStrictEqual([on_node[1], on_node[0], on_node[2]])
    await hover(rect, 30, 40)
    expect(opacities()).toStrictEqual(on_node)

    await hover(plot.querySelector(`.links path`), 200, 100)
    expect(on_node_hover).toHaveBeenLastCalledWith(null)
    expect(on_link_hover).toHaveBeenCalledOnce()
    expect(on_link_hover.mock.calls[0][0] as SankeyLinkHandlerProps).toMatchObject({
      type: `link`,
      source_label: `A`,
      target_label: `C`,
      value: 8,
    })
    expect(tooltip()?.textContent).toMatch(/A\s*→\s*C.*8/)
    // back onto the node: the link callback clears, the node callback re-fires
    await hover(rect, 30, 40)
    expect(on_link_hover).toHaveBeenLastCalledWith(null)
    expect(on_node_hover).toHaveBeenCalledTimes(5)
    expect(tooltip()?.textContent).toMatch(/A.*8/)
    // leaving the svg clears everything once
    await fire(plot_svg(plot), mouse(`mouseleave`))
    expect(tooltip()).toBeNull()
    expect(on_node_hover).toHaveBeenLastCalledWith(null)
    expect([on_node_hover.mock.calls.length, on_link_hover.mock.calls.length]).toStrictEqual([
      6, 2,
    ])
    expect(new Set(opacities()).size).toBe(1)
    await hover(plot.querySelectorAll(`.nodes rect`)[1], 30, 40)
    expect(opacities()).toStrictEqual([on_node[1], on_node[0], on_node[2]])
    expect(
      [...plot.querySelectorAll<SVGGElement>(`.node`)].map((node) => node.style.opacity),
    ).toStrictEqual([`0.3`, `1`, `1`, `0.3`])
  })

  // aria-labels are read aloud: a node summing 0.1 + 0.2 reads as 0.3, formatted like the tooltip
  test.each([
    [undefined, [`C: 0.3`, `flow A to C: 0.1`]],
    [`.0%`, [`C: 30%`, `flow A to C: 10%`]],
  ])(`aria-labels format flow values with value_format=%s`, async (value_format, expected) => {
    const plot = await mount_sized_sankey({
      data: {
        nodes: [{ label: `A` }, { label: `B` }, { label: `C` }],
        links: [
          { source: 0, target: 2, value: 0.1 },
          { source: 1, target: 2, value: 0.2 },
        ],
      },
      on_node_click: vi.fn(),
      on_link_click: vi.fn(),
      ...(value_format && { value_format }),
    })
    const node_c = plot.querySelector(`.nodes rect[aria-label^="C"]`)
    const link = plot.querySelector(`.links path`)
    expect([node_c, link].map((mark) => mark?.getAttribute(`aria-label`))).toStrictEqual(
      expected,
    )
  })

  test.each([`Enter`, ` `])(`click and %j activate marks`, async (key) => {
    const [on_node_click, on_link_click] = [vi.fn(), vi.fn()]
    const plot = await mount_sized_sankey({ data, on_node_click, on_link_click })
    const rect = plot.querySelector<SVGRectElement>(`.nodes rect`)
    const path = plot.querySelector<SVGPathElement>(`.links path`)
    for (const mark of [rect, path]) {
      expect(mark?.getAttribute(`role`)).toBe(`button`)
      expect(mark?.getAttribute(`tabindex`)).toBe(`0`)
    }
    expect(rect?.getAttribute(`aria-label`)).toBe(`A: 8`)
    expect(path?.getAttribute(`aria-label`)).toBe(`flow A to C: 8`)

    await fire(rect)
    expect(on_node_click).toHaveBeenCalledOnce()
    expect(on_node_click.mock.calls[0][0] as SankeyNodeHandlerProps).toMatchObject({
      type: `node`,
      node_idx: 0,
      label: `A`,
      value: 8,
      color: `#e15759`,
    })
    // Enter/Space on a focused mark activates it like a click; other keys are ignored
    const canceled_event = keydown(key, { cancelable: true })
    canceled_event.preventDefault()
    rect?.dispatchEvent(canceled_event)
    rect?.dispatchEvent(keydown(key, { isComposing: true }))
    expect(on_node_click).toHaveBeenCalledOnce()
    rect?.dispatchEvent(keydown(key))
    await fire(rect, keydown(`Tab`))
    expect(on_node_click).toHaveBeenCalledTimes(2)

    await fire(path)
    expect(on_link_click).toHaveBeenCalledOnce()
    expect(on_link_click.mock.calls[0][0] as SankeyLinkHandlerProps).toMatchObject({
      type: `link`,
      source_label: `A`,
      target_label: `C`,
      value: 8,
    })
  })

  // Nodes 3px apart leave no room for a 11px label each: the larger flows keep theirs
  test(`labels that would print over a larger flow's are left out`, async () => {
    const values = [40, 1, 1, 40]
    const plot = await mount_sized_sankey({
      data: {
        nodes: [`src`, `n0`, `n1`, `n2`, `n3`].map((id) => ({ id })),
        links: values.map((value, idx) => ({ source: `src`, target: `n${idx}`, value })),
      },
      node_label: ({ id }) => `${id}`,
      node_padding: 3,
    })
    expect(drawn_labels(plot)).toStrictEqual([`src`, `n0`, `n1`, `n3`])
    expect(plot.querySelectorAll(`.nodes rect`)).toHaveLength(5)
  })

  test(`legend toggle dims a node and its links, re-click restores`, async () => {
    // fixture nodes omit `id`; the layout backfills id = index, so muting keys consistently
    const [on_item_hover, on_toggle] = [vi.fn(), vi.fn()]
    const plot = await mount_sized_sankey({
      data,
      show_legend: true,
      legend: { on_item_hover, on_toggle },
    })
    // the caller's callbacks observe alongside the chart's own highlight and muting
    const faded = () => names_at_opacity(plot, `0.3`)
    await fire(query(plot, `.legend-item`), mouse(`mouseenter`))
    expect(on_item_hover).toHaveBeenCalledWith(expect.objectContaining({ series_idx: 0 }))
    // hovering A keeps it and its linked C lit, fading the unlinked B and D
    expect(faded()).toStrictEqual([`B`, `D`])
    await fire(query(plot, `.legend-item`), mouse(`mouseleave`))
    expect(faded()).toStrictEqual([])
    const dimmed = () => [
      names_at_opacity(plot, `0.12`),
      [...plot.querySelectorAll(`.links path`)].filter(
        (path) => Number(path.getAttribute(`fill-opacity`)) < 0.2,
      ).length,
    ]
    expect(dimmed()).toStrictEqual([[], 0])
    await fire(plot.querySelector(`.legend-item`)) // mute A and its single link A->C
    expect(dimmed()).toStrictEqual([[`A`], 1])
    expect(on_toggle).toHaveBeenCalledExactlyOnceWith(0)
    await fire(plot.querySelector(`.legend-item`))
    expect(dimmed()).toStrictEqual([[], 0])
  })

  // Id-only links must be named by id, not "undefined" or a layout index. Folding renumbers
  // nodes (here b and c fold, moving a from 3 to 1): a hovered or pinned node keeps its tooltip
  // and highlight while it survives a refold, and loses them once it folds away itself.
  test(`id-only nodes name links by id; refolds keep a surviving node's hover and pin`, async () => {
    const on_node_hover = vi.fn()
    const plot = await mount_sized_sankey({
      data: { ...tail, nodes: [`src`, `b`, `c`, `a`, `big`].map((id) => ({ id })) },
      controls_open: true,
      on_node_hover,
      on_link_click: vi.fn(),
    })
    const tooltip = () => plot.querySelector<HTMLElement>(`.plot-tooltip`)
    const link = query(plot, `.links path`)
    expect(link.getAttribute(`aria-label`)).toBe(`flow src to big: 90`)
    await fire(link, mouse(`mousemove`))
    expect(tooltip()?.textContent).toMatch(/src\s*→\s*big/)
    const node = (idx: number) => query(plot, `[data-sankey-node-idx="${idx}"]`)
    await fire(node(3), mouse(`mousemove`))
    expect(tooltip()?.textContent).toMatch(/a.*4/)
    // fully opaque nodes: the hovered one and its link partner src
    const lit = () => names_at_opacity(plot, `1`)
    const hover_calls = on_node_hover.mock.calls.length
    await set_number(plot, `20`, 2) // max_links folds b and c
    expect(plot.querySelectorAll(`.nodes rect`)).toHaveLength(4)
    expect(tooltip()?.textContent).toMatch(/a.*4/)
    expect(lit()).toStrictEqual([`src`, `a`])
    expect(on_node_hover).toHaveBeenCalledTimes(hover_calls) // same node, no re-fire
    await fire(node(1)) // pin a at its new index
    expect(tooltip()?.classList.contains(`pinned`)).toBe(true)
    // the pointer moves on to big; the pinned chip holds its anchor through the refold
    await fire(node(2), mouse(`mousemove`, { clientX: 200, clientY: 150 }))
    const anchor = () => [tooltip()?.style.left, tooltip()?.style.top]
    const pinned_at = anchor()
    await set_number(plot, `20`, 0) // unfold: a moves back to 3, still pinned
    expect(plot.querySelectorAll(`.nodes rect`)).toHaveLength(5)
    expect(anchor()).toStrictEqual(pinned_at)
    expect([tooltip()?.classList.contains(`pinned`), tooltip()?.textContent]).toStrictEqual([
      true,
      expect.stringMatching(/a.*4/),
    ])
    expect(lit()).toStrictEqual([`src`, `a`])
    await fire(node(3), mouse(`mousemove`)) // back onto a, which then folds hovered and pinned
    await set_number(plot, `0.2`, 0.05) // min_fraction folds a, b and c
    expect(plot.querySelectorAll(`.nodes rect`)).toHaveLength(3)
    expect(tooltip()).toBeNull()
    expect(lit()).toHaveLength(3) // nothing dimmed
    expect(on_node_hover).toHaveBeenLastCalledWith(null)
  })

  // Parallel links share their endpoints, so each is told apart by its rank among them: a
  // click on one re-pins rather than unpins the other, and a relayout keeps the right one
  test(`parallel links pin separately and keep their pin through a relayout`, async () => {
    const plot = await mount_sized_sankey({
      data: {
        nodes: [{ id: `X` }, { id: `Y` }],
        links: [
          { source: `X`, target: `Y`, value: 5 },
          { source: `X`, target: `Y`, value: 3 },
        ],
      },
      controls_open: true,
    })
    const tooltip = () => plot.querySelector(`.plot-tooltip`)
    const pinned = () => [tooltip()?.classList.contains(`pinned`), tooltip()?.textContent]
    const ribbon = (idx: number) => query(plot, `[data-sankey-link-idx="${idx}"]`)
    for (const [idx, value] of [
      [0, 5],
      [1, 3],
    ]) {
      await fire(ribbon(idx), mouse(`mousemove`))
      await fire(ribbon(idx))
      expect(pinned()).toStrictEqual([
        true,
        expect.stringMatching(new RegExp(`Y:\\s*${value}`)),
      ])
    }
    await set_number(plot, `40`, 20) // node_padding
    expect(pinned()).toStrictEqual([true, expect.stringMatching(/Y:\s*3/)])
  })

  test.each([
    { nodes: [], links: [] },
    { nodes: [{ label: `solo` }], links: [] },
    { nodes: [{ label: `orphan-a` }, { label: `orphan-b` }], links: [] },
  ])(`renders link-less data %# without error or an empty legend`, async (graph) => {
    const plot = await mount_sized_sankey({ data: graph, show_legend: true })
    expect(plot.querySelector(`.viewer-error`)).toBeNull()
    expect(plot.querySelectorAll(`.links path`)).toHaveLength(0)
    expect(plot.querySelector(`.legend`)).toBeNull()
  })
})

describe(`bucket_sankey_data`, () => {
  const hub = (links: (readonly [string, string, number])[]): SankeyData => ({
    nodes: [`src`, `big`, `a`, `b`, `c`, `d`, `e`, `mid`, `sink`, `t`].map((id) => ({ id })),
    links: links.map(([source, target, value]) => ({ source, target, value })),
  })
  const ranked = (...targets: string[]) =>
    targets.map((target, idx) => [`src`, target, 5 - idx] as const)

  test(`folds the small terminal tail into one Other link`, () => {
    const { nodes, links } = bucket_sankey_data(tail, { min_fraction: 0.05 })
    expect(links.map((link) => [link.source, link.target, link.value])).toStrictEqual([
      [`src`, `big`, 90],
      [`src`, `src/Other`, 10],
    ])
    expect(nodes.map((node) => node.id)).toStrictEqual([`src`, `big`, `src/Other`])
  })

  // Real nodes are colored by their pre-fold index, so a bucket colored by its folded index
  // could repeat one: with a, c folded, plot_color(3) went to both b and src/Other
  test(`an Other bucket takes its source's color, not a surviving node's`, async () => {
    const graph = hub([
      [`src`, `a`, 1],
      [`src`, `c`, 1],
      [`src`, `big`, 50],
      [`src`, `b`, 50],
    ])
    const colored = graph.nodes.map((node, idx) => ({ ...node, color: plot_color(idx) }))
    const bucket = bucket_sankey_data(
      { ...graph, nodes: colored },
      { min_fraction: 0.1 },
    ).nodes.find((node) => node.id === `src/Other`)
    expect(bucket?.color).toBe(plot_color(0))
    const plot = await mount_sized_sankey({ data: graph, min_fraction: 0.1 })
    const fills = [...plot.querySelectorAll(`.nodes rect`)].map((rect) =>
      rect.getAttribute(`fill`),
    )
    expect(new Set(fills).size).toBe(fills.length - 1) // only src and its bucket share
  })

  // `max_links` bounds the links kept under their own name, not the total drawn: the bucket
  // is additional (same contract as `max_children` on the hierarchy charts)
  // oxfmt-ignore
  test.each<[string, SankeyData, Parameters<typeof bucket_sankey_data>[1], number]>([
    [`threshold below every link`, tail, { min_fraction: 0.01 }, 4],
    [`max_links keeps the largest`, tail, { max_links: 2 }, 3],
    [`disabled by default`, tail, {}, 4],
    [`max_links: 3 kept + 1 bucket`, hub(ranked(`a`, `b`, `c`, `d`, `e`)), { max_links: 3 }, 4],
    // only `e` is a foldable overflow, and a bucket of one is not made
    [`max_links keeps non-terminal overflow`, hub([...ranked(`a`, `b`, `c`, `mid`, `e`), [`mid`, `sink`, 2]]), { max_links: 3 }, 6],
  ])(`%s -> %i links`, (_name, graph, opts, expected) => {
    expect(bucket_sankey_data(graph, opts).links).toHaveLength(expected)
  })

  // Each case leaves the graph untouched: a bucket of one is just that link renamed; folding a
  // target that carries flow onward would delete that flow from the diagram (`mid` survives, so
  // only `t` qualifies and the >= 2 rule applies); an unknown target is a broken reference, not
  // a terminal node, and folding it would hide the error compute_sankey_layout reports
  // oxfmt-ignore
  test.each([
    [`a single qualifying link`, 99, [[`src`, `a`, 1]]],
    [`a target with outgoing flow`, 90, [[`src`, `mid`, 5], [`mid`, `sink`, 5], [`src`, `t`, 5]]],
    [`unresolved targets`, 90, [[`src`, `ghost`, 1], [`src`, `phantom`, 1]]],
  ] as const)(`never buckets %s`, (_desc, big_value, rows) => {
    const graph = hub([[`src`, `big`, big_value], ...rows])
    expect(bucket_sankey_data(graph, { min_fraction: 0.5 })).toBe(graph)
  })

  // Labels are not identity: two nodes may share one, and keying on it would merge them
  test(`duplicate labels with index references resolve to distinct nodes`, () => {
    const dup = {
      nodes: [{ label: `src` }, { label: `dup` }, { label: `dup` }, { label: `dup` }],
      links: [
        { source: 0, target: 1, value: 90 },
        { source: 0, target: 2, value: 1 },
        { source: 0, target: 3, value: 1 },
      ],
    }
    const { nodes, links } = bucket_sankey_data(dup, { min_fraction: 0.1 })
    // Nodes 2 and 3 fold; node 1 survives under its own index-derived id
    expect(nodes.map((node) => node.id)).toStrictEqual([0, 1, `0/Other`])
    expect(links.map((link) => [link.source, link.target, link.value])).toStrictEqual([
      [0, 1, 90],
      [0, `0/Other`, 2],
    ])
  })

  // An earlier label must not shadow a later node's explicit id. Here the shadowing node
  // carries flow onward while the id node is terminal, so resolving to the wrong one
  // changes whether the link may be folded at all.
  test(`an explicit id outranks an earlier node's matching label`, () => {
    const shadowed = {
      nodes: [
        { id: `src` },
        { label: `X` }, // shadows node 3's id, and is NOT terminal
        { id: `big` },
        { id: `X` }, // terminal, so a link naming `X` is foldable
        { id: `t` },
        { id: `downstream` },
      ],
      links: [
        { source: `src`, target: `big`, value: 90 },
        { source: `src`, target: `X`, value: 1 },
        { source: `src`, target: `t`, value: 1 },
        { source: 1, target: `downstream`, value: 1 }, // makes the label node non-terminal
      ],
    }
    // only resolving `X` to the terminal node 3 lets both small links fold
    const { nodes } = bucket_sankey_data(shadowed, { min_fraction: 0.1 })
    expect(nodes.map((node) => node.id)).toContain(`src/Other`)
  })

  // Folding must not move flow between nodes: bucketed or not, a label resolves to one node
  test.each([
    [`a duplicated label`, [{ label: `A` }, { label: `A` }]],
    [`a label matching a later node's id`, [{ id: `A` }, { label: `A` }]],
  ])(`%s resolves to the same source with and without folding`, (_desc, sources) => {
    vi.spyOn(console, `warn`).mockImplementation(() => {})
    const targets = [`big`, `t1`, `t2`]
    const graph: SankeyData = {
      nodes: [
        ...sources.map((node, idx) => ({ ...node, color: `color-${idx}` })),
        ...targets.map((id) => ({ id })),
      ],
      links: targets.map((target, idx) => ({ source: `A`, target, value: idx ? 1 : 90 })),
    }
    const source_colors = (graph_in: SankeyData) =>
      new Set(
        compute_sankey_layout(graph_in, { width: 400, height: 300 }).links.map(
          (link) => link.source.color,
        ),
      )
    const bucketed = bucket_sankey_data(graph, { min_fraction: 0.1 })
    expect(bucketed.links).toHaveLength(2) // t1 + t2 folded
    expect(source_colors(bucketed)).toStrictEqual(source_colors(graph))
  })

  // An id-less node is keyed by its index, so another node's explicit id equal to it is
  // ambiguous: folding used to turn B -> A into the cycle A -> A. Like series keys, such data
  // fails early in both steps, and the chart shows the error; with A given an id it folds.
  test(`an id-less node whose index is another node's id is rejected`, async () => {
    const nodes: SankeyNode[] = [
      { id: 1, label: `B` },
      { label: `A` },
      { id: `t1` },
      { id: `t2` },
      { id: `t3` },
    ]
    const links = [
      { source: 1, target: `A`, value: 5 },
      { source: `A`, target: `t1`, value: 10 },
      { source: `A`, target: `t2`, value: 0.1 },
      { source: `A`, target: `t3`, value: 0.1 },
    ]
    const clash = /Sankey node 1 \("A"\) has no id, but another node's id is 1/
    const dims = { width: 400, height: 300 }
    expect(() => compute_sankey_layout({ nodes, links }, dims)).toThrow(clash)
    expect(() => bucket_sankey_data({ nodes, links }, { min_fraction: 0.05 })).toThrow(clash)
    const plot = await mount_sized_sankey({ data: { nodes, links }, min_fraction: 0.05 })
    expect(query(plot, `.viewer-error`).textContent).toMatch(clash)

    const valid = { nodes: nodes.with(1, { id: `A`, label: `A` }), links }
    const folded = compute_sankey_layout(
      bucket_sankey_data(valid, { min_fraction: 0.05 }),
      dims,
    )
    expect(
      folded.links.map(({ source, target, value }) => [source.id, target.id, value]),
    ).toStrictEqual([
      [1, `A`, 5],
      [`A`, `t1`, 10],
      [`A`, `A/Other`, 0.2],
    ])
  })

  // the real `src/Other` folds away here, but the synthetic id must still be unique
  test(`a bucket id that collides with a real node is made unique`, () => {
    const collide = hub([
      [`src`, `big`, 90],
      [`src`, `src/Other`, 1],
      [`src`, `t`, 1],
    ])
    collide.nodes.push({ id: `src/Other` })
    const ids = bucket_sankey_data(collide, { min_fraction: 0.1 }).nodes.map((node) => node.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

// CSV holds the laid-out links by node label, JSON the whole graph by node id
test.each([
  [`CSV`, `source,target,value\nA,C,8\nB,C,4\nC,D,12`],
  [
    `JSON`,
    JSON.stringify(
      {
        // node values are their throughput, the 4th node gets the palette color
        nodes: data.nodes.map(({ label, color }, id) => ({
          id,
          label,
          value: [8, 4, 12, 12][id],
          color: color ?? plot_color(id),
        })),
        links: data.links,
      },
      null,
      2,
    ),
  ],
])(`Sankey %s export`, async (format, expected) => {
  const on_export = vi.fn()
  // label_text only changes the drawn labels: exports name nodes by label, values apart
  const plot = await mount_sized_sankey({ data, on_export, label_text: `label+value` })
  const result = await export_via_pane(on_export, format, plot)
  expect(result.offered).toStrictEqual([`PNG`, `WebP`, `JPEG`, `SVG`, `CSV`, `JSON`])
  const ext = format.toLowerCase()
  expect([result.format, result.filename]).toStrictEqual([ext, `sankey.${ext}`])
  expect(result.data).toBe(expected)
})
