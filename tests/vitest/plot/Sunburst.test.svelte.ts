import SpacegroupSunburst from '#lib/plot/sunburst/SpacegroupSunburst.svelte'
import Sunburst from '#lib/plot/sunburst/Sunburst.svelte'
import { HierarchyChartState } from '#lib/plot/core/utils/hierarchy-state.svelte.ts'
import type { PositionedArc, SunburstNode } from '#lib/plot/index.ts'
import { PLOT_COLORS } from '#lib/colors/index.ts'
import { type ComponentProps, tick } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import { expect_a1_hover, tree } from './hierarchy-fixtures.ts'
import { init_moyo_for_tests, make_rocksalt } from '../test-fixtures.ts'
import {
  bind_props,
  count_attribute_updates,
  export_via_pane,
  fire,
  flush_render,
  keydown,
  mount_sized,
  mouse,
  query,
  translate_of,
  with_measured_text,
} from '../setup.ts'

// 8 siblings spanning 1..8, for the 'Other' bucketing options
const long_tail: SunburstNode[] = Array.from({ length: 8 }, (_item, idx) => ({
  label: `job-${idx}`,
  value: idx + 1,
}))

// 4-level chain for zoom-depth tests: L1 -> L2 -> L3 -> {L4a, L4b}
const deep: SunburstNode[] = [
  {
    label: `L1`,
    children: [
      {
        label: `L2`,
        children: [
          {
            label: `L3`,
            children: [
              { label: `L4a`, value: 1 },
              { label: `L4b`, value: 2 },
            ],
          },
        ],
      },
    ],
  },
]

// duration 0 makes zoom transitions synchronous for assertions
const size = { selector: `.sunburst`, width: 500, height: 360 }
const mount_sized_sunburst = (
  props: Partial<ComponentProps<typeof Sunburst>>,
  dims: { width?: number; height?: number } = {},
): Promise<HTMLElement> =>
  mount_sized(Sunburst, { tween: { duration: 0 }, ...props }, { ...size, ...dims })

// Pre-order node indices for the `tree` fixture (root=0)
const IDX = { A: 1, A1: 2, A2: 3, B: 4 } as const

const node_at = (plot: HTMLElement, node_idx: number): SVGPathElement =>
  query<SVGPathElement>(plot, `[data-sunburst-node-idx="${node_idx}"]`)

const arc_path = (plot: HTMLElement, label: keyof typeof IDX): SVGPathElement =>
  node_at(plot, IDX[label])

const n_arcs = (plot: HTMLElement) => plot.querySelectorAll(`.arcs path`).length

// controls-pane number inputs are identified by their schema-derived max
const set_number_input = async (plot: HTMLElement, max: string, value: string) => {
  const input = [...plot.querySelectorAll<HTMLInputElement>(`input[type="number"]`)].find(
    (element) => element.min === `0` && element.max === max,
  )
  if (!input) throw new Error(`no number input with max ${max}`)
  input.value = value
  await fire(input, new Event(`input`, { bubbles: true }))
}

describe(`Sunburst`, () => {
  test(`renders arcs, center total and resolved colors`, async () => {
    const plot = await mount_sized_sunburst({ data: tree })
    expect(n_arcs(plot)).toBe(4) // A, A1, A2, B
    expect(plot.querySelector(`.center-label`)?.textContent).toContain(`20`) // root total
    const fill = (label: keyof typeof IDX) => arc_path(plot, label).getAttribute(`fill`)
    expect(fill(`A`)).toBe(`#e15759`) // explicit
    expect(fill(`A1`)).toBe(`#e15759`) // inherited
    expect(fill(`B`)).toBe(PLOT_COLORS[0]) // palette
  })

  test(`title moves the chart down`, async () => {
    const center_y = async (title?: string) => {
      const plot = await mount_sized_sunburst({ data: tree, title })
      expect(plot.querySelector(`.plot-title-text`)?.textContent.trim()).toBe(title)
      return translate_of(query(plot, `g:has(> .arcs)`)).y
    }
    expect(await center_y(`All nodes`)).toBeGreaterThan(await center_y())
  })

  test(`forwards group gaps into arc projection`, async () => {
    const plain_plot = await mount_sized_sunburst({ data: tree, pad_angle: 0 })
    const select_group = vi.fn((arc: PositionedArc) => arc.depth === 1)
    const grouped_plot = await mount_sized_sunburst({
      data: tree,
      pad_angle: 0,
      group_gap: { select: select_group, gap_px: 20 },
    })

    expect(select_group).toHaveBeenCalled()
    expect(arc_path(grouped_plot, `A`).getAttribute(`d`)).not.toBe(
      arc_path(plain_plot, `A`).getAttribute(`d`),
    )
  })

  test.each([
    [`empty data renders no arcs`, { data: [] as SunburstNode[] }, 0],
    [`a single node renders one arc`, { data: [{ label: `solo`, value: 1 }] }, 1],
    [`zoom_root_id re-roots the view`, { data: tree, zoom_root_id: `A` }, 2],
    [`max_depth limits the number of rings`, { data: tree, max_depth: 1 }, 2],
  ])(`%s`, async (_name, props, expected_arcs) => {
    expect(n_arcs(await mount_sized_sunburst(props))).toBe(expected_arcs)
  })

  // Hover dimming is one evenodd veil path with holes over the hovered subtree and its
  // ancestors, so a hover never rewrites per-arc fill-opacity (thousands of arcs otherwise)
  test(`hover shows tooltip, veil and breadcrumb payload; leaving clears them once`, async () => {
    const on_node_hover = vi.fn()
    const plot = await mount_sized_sunburst({ data: tree, on_node_hover })
    const veil = () => plot.querySelector<SVGPathElement>(`.hover-veil`)
    expect(veil()).toBeNull()
    await fire(arc_path(plot, `A1`), mouse(`mousemove`))
    expect(plot.querySelector(`.plot-tooltip`)?.textContent).toMatch(
      /A › A1[\s\S]*20 % of total[\s\S]*40 % of parent/,
    )
    expect(
      [...plot.querySelectorAll(`.plot-tooltip small`)].map((unit) => unit.textContent),
    ).toEqual([`%`, `%`])
    expect_a1_hover(on_node_hover)
    const opacity = (lbl: keyof typeof IDX) => arc_path(plot, lbl).getAttribute(`fill-opacity`)
    expect([opacity(`A1`), opacity(`A`), opacity(`B`)]).toEqual([`1`, `1`, `1`])
    // disk + hovered wedge (A1, out to the rim) + ancestor A; the root is collapsed
    expect(veil()?.getAttribute(`d`)?.match(/M/g)).toHaveLength(3)

    // regression for cf6e3e62: leaving the chart must reset the bindable hover state.
    // It fires mouseleave on both the chart <g> and the <svg>; a hover clear must only
    // report null once (and not at all when nothing was hovered)
    const svg = plot.querySelector(`svg[role="application"]`)
    await fire(svg, mouse(`mouseleave`))
    await fire(svg, mouse(`mouseleave`))
    expect(plot.querySelector(`.plot-tooltip`)).toBeNull()
    expect(veil()).toBeNull()
    expect(on_node_hover.mock.calls.map((args) => args[0] && `info`)).toEqual([`info`, null])
  })

  test(`clicking a branch zooms, fires callbacks, and dismisses its tooltip`, async () => {
    const on_node_click = vi.fn()
    const on_zoom = vi.fn()
    const plot = await mount_sized_sunburst({ data: tree, on_node_click, on_zoom })
    await fire(arc_path(plot, `A`), mouse(`mousemove`))
    expect(plot.querySelector(`.plot-tooltip`)).not.toBeNull()
    await fire(arc_path(plot, `A`))
    expect(on_node_click).toHaveBeenCalledOnce()
    expect(on_zoom).toHaveBeenCalledOnce()
    expect(on_zoom.mock.calls[0][0].root.id).toBe(`A`)
    // zoomed view: only A's children remain visible (A collapses into the hole, B is
    // outside the angular window); center shows the zoom root + its value
    expect(n_arcs(plot)).toBe(2)
    expect(plot.querySelector(`.center-label`)?.textContent).toMatch(/A[\s\S]*10/)
    // the clicked arc collapsed into the hole - its tooltip must not linger
    expect(plot.querySelector(`.plot-tooltip`)).toBeNull()
  })

  test.each([
    [`clicking a leaf`, {}, `B`],
    [`zoom_on_click=false`, { zoom_on_click: false }, `A`],
  ] as const)(`%s fires on_node_click but does not zoom`, async (_name, props, label) => {
    const [on_zoom, on_node_click] = [vi.fn(), vi.fn()]
    const plot = await mount_sized_sunburst({ data: tree, on_node_click, on_zoom, ...props })
    await fire(arc_path(plot, label))
    expect(on_node_click).toHaveBeenCalledOnce()
    expect(on_zoom).not.toHaveBeenCalled()
    expect(n_arcs(plot)).toBe(4)
  })

  // props that remove a feature's DOM when switched off
  test.each([
    [`show_labels`, `.arc-label`, {}, { show_labels: false }],
    [`export_formats`, `button.export-toggle`, {}, { export_formats: [] }],
    [`show_breadcrumbs`, `.breadcrumbs`, { zoom_root_id: `A` }, { show_breadcrumbs: false }],
  ] as const)(`turning off %s removes %s`, async (_prop, selector, extra, off) => {
    // each mount lives in its own container, so both variants can coexist
    const shown = await mount_sized_sunburst({ data: tree, ...extra })
    const hidden = await mount_sized_sunburst({ data: tree, ...extra, ...off })
    expect(shown.querySelectorAll(selector).length).toBeGreaterThan(0)
    expect(hidden.querySelectorAll(selector)).toHaveLength(0)
  })

  test(`CSV export lists every node by its label path`, async () => {
    const on_export = vi.fn()
    const plot = await mount_sized_sunburst({ data: tree, on_export })
    const { offered, format, data, filename } = await export_via_pane(on_export, `CSV`, plot)
    expect([offered, format, filename]).toEqual([
      [`PNG`, `WebP`, `JPEG`, `SVG`, `CSV`, `JSON`],
      `csv`,
      `sunburst.csv`,
    ])
    expect(String(data).split(`\n`)).toEqual([
      `path,depth,value,fraction`,
      `A,1,10,0.5`,
      `A / A1,2,4,0.2`,
      `A / A2,2,6,0.3`,
      `B,1,10,0.5`,
    ])
  })

  // labels auto-contrast with the arc fill (white labels would vanish on light arcs, black
  // ones read poorly on the mid-tone steelblue that the WCAG ratio alone would give black)
  test.each([
    [`#ffe0b3`, `black`],
    [`#1f3a5f`, `white`],
    [`#4e79a7`, `white`],
    [`#e15759`, `black`], // PLOT_COLORS red: white only 3.7:1
  ])(`arc label on %s renders %s text for contrast`, async (color, expected_fill) => {
    const plot = await mount_sized_sunburst({ data: [{ label: `N`, color, value: 10 }] })
    expect(plot.querySelector(`.arc-label`)?.getAttribute(`fill`)).toBe(expected_fill)
    // a flat fill needs no halo behind the label
    expect(plot.querySelector(`.arc-label.halo`)).toBeNull()
  })

  test(`patterned arcs draw a blurred halo in the tile backdrop color behind the label`, async () => {
    const plot = await mount_sized_sunburst({
      data: [
        { label: `dotted`, color: `#4e79a7`, value: 10, pattern: `dots` },
        { label: `replaced`, value: 10, pattern: { shape: `/`, mode: `replace` } },
        { label: `plain`, value: 10 },
      ],
    })
    const halos = [...plot.querySelectorAll<SVGTextElement>(`.arc-label.halo`)]
    expect(halos.map((element) => element.textContent?.trim())).toEqual([`dotted`, `replaced`])
    // stroke + fill via style (the replace-mode halo is a CSS var, unreliable as attribute);
    // the halo is decorative and must not steal hover/click from the arc underneath
    expect(halos.map((element) => element.style.fill)).toEqual([
      `#4e79a7`,
      `var(--page-bg, white)`,
    ])
    expect(halos.map((element) => element.style.stroke)).toEqual([
      `#4e79a7`,
      `var(--page-bg, white)`,
    ])
    for (const halo of halos) {
      expect(halo.getAttribute(`aria-hidden`)).toBe(`true`)
      expect(halo.hasAttribute(`data-sunburst-node-idx`)).toBe(false)
    }
    // the halo mirrors its label's placement and sits directly under it in paint order
    const dotted_label = plot.querySelector(
      `.arc-label:not(.halo)[data-sunburst-node-idx="1"]`,
    )
    expect(halos[0].nextElementSibling).toBe(dotted_label)
    expect(halos[0].getAttribute(`transform`)).toBe(dotted_label?.getAttribute(`transform`))
  })

  test.each([
    [`sunburst`, 0],
    [`sunburst`, 0.2],
    [`icicle`, 0],
  ] as const)(
    `dense %s paints batch with pad_angle=%s and retain node interactions`,
    async (shape, pad_angle) => {
      const on_node_click = vi.fn()
      const plot = await mount_sized_sunburst({
        shape,
        pad_angle,
        max_children: 2,
        on_node_click,
        data: [
          {
            id: `jobs`,
            label: `Jobs`,
            children: Array.from({ length: 120 }, (_node, idx) => ({
              id: `job-${idx}`,
              label: `Job ${idx}`,
              value: 1,
              color: idx < 60 ? `#4e79a7` : `#e15759`,
              pattern: `x`,
              metadata: { job: idx },
            })),
          },
        ],
      })
      // Expanding a bucket crosses the batching threshold while retaining every job.
      await fire(query(plot, `.arcs path[aria-label^="Other:"]`))
      expect(n_arcs(plot)).toBe(120)
      const paints = [...plot.querySelectorAll(`.arc-paints path`)]
      expect(paints).toHaveLength(2)
      expect(paints.map((paint) => paint.getAttribute(`fill-opacity`))).toEqual([`1`, `1`])
      expect(paints.every((paint) => paint.getAttribute(`fill`)?.startsWith(`url(#`))).toBe(
        true,
      )
      // Zero padding coalesces each consecutive half-ring into one fill. Padding must
      // retain each separate sector; borders always retain every original path.
      expect(paints.map((paint) => paint.getAttribute(`d`)?.match(/M/g)?.length)).toEqual(
        pad_angle === 0 ? [1, 1] : [60, 60],
      )
      const jobs = [...plot.querySelectorAll(`.arcs path`)]
      expect(plot.querySelector(`.arc-borders`)?.getAttribute(`d`)).toBe(
        jobs.map((job) => job.getAttribute(`d`)).join(``),
      )
      expect(jobs.every((job) => job.getAttribute(`fill`) === `transparent`)).toBe(true)
      const job = query<SVGPathElement>(plot, `.arcs path[aria-label="Job 17: 1"]`)
      const paint_paths = paints.map((paint) => paint.getAttribute(`d`))
      await fire(job, mouse(`mousemove`))
      expect(plot.querySelector(`.plot-tooltip`)?.textContent).toContain(`Job 17`)
      expect(plot.querySelectorAll(`.hover-veil`)).toHaveLength(1)
      expect(paints.map((paint) => paint.getAttribute(`d`))).toEqual(paint_paths)
      await fire(job)
      expect(on_node_click).toHaveBeenLastCalledWith(
        expect.objectContaining({
          id: `job-17`,
          is_leaf: true,
          metadata: { job: 17 },
        }),
      )
      job.focus()
      await fire(job, keydown(`ArrowRight`))
      expect(document.activeElement?.getAttribute(`aria-label`)).toBe(`Job 18: 1`)
      await fire(query(plot, `.breadcrumb`))
      expect(plot.querySelector(`.arc-paints`)).toBeNull()
      expect(n_arcs(plot)).toBe(4)
    },
  )

  test(`a name too long for its arc is ellipsized at the smallest font instead of hidden`, async () => {
    const name = `pretrain-llama-70b-stage2-resume-from-checkpoint`
    const plot = await mount_sized_sunburst({
      data: [
        { label: `wide`, value: 90 },
        { label: name, value: 10 },
      ],
    })
    const labels = [...plot.querySelectorAll<SVGTextElement>(`.arc-label`)]
    const label = labels.find((element) => element.textContent?.trim().startsWith(`pretrain`))
    const text = label?.textContent?.trim() ?? ``
    expect(text.endsWith(`…`)).toBe(true)
    expect(text.length).toBeLessThan(name.length)
    expect(label?.getAttribute(`style`)).toContain(`font-size: 0.7em`)
    // the roomy sibling keeps its full name at full size
    const wide = labels.find((element) => element.textContent?.trim() === `wide`)
    expect(wide?.getAttribute(`style`) ?? ``).not.toContain(`font-size`)
    // a value-only label is never cropped: on a chart small enough that this 10%
    // slice cannot hold "90,000,000,000.1" even at 0.7em, the value stays hidden
    // rather than posing as "90,000,000,0…"
    const values_only = await mount_sized_sunburst(
      {
        data: [
          { label: `wide`, value: 8.1e11 },
          { label: name, value: 9e10 + 0.1 },
        ],
        label_text: `value`,
      },
      { width: 260, height: 200 },
    )
    const texts = [...values_only.querySelectorAll(`.arc-label`)].map((element) =>
      element.textContent?.trim(),
    )
    expect(texts).toEqual([`810,000,000,000`])
  })

  test(`legend renders categories and toggles subtree and label opacity`, async () => {
    // a caller's on_toggle observes the muting instead of replacing it
    const on_toggle = vi.fn()
    const plot = await mount_sized_sunburst({
      data: tree,
      show_legend: true,
      show_labels: true,
      legend: { on_toggle },
    })
    const items = [...plot.querySelectorAll(`.legend-item`)]
    expect(items.map((item) => item.querySelector(`.legend-label`)?.textContent)).toEqual([
      `A`,
      `B`,
    ])
    const opacities = () =>
      ([`A`, `A1`, `A2`, `B`] as const).map((lbl) =>
        arc_path(plot, lbl).getAttribute(`fill-opacity`),
      )
    const label_opacity = (text: string) =>
      [...plot.querySelectorAll(`.arc-label`)]
        .find((element) => element.textContent?.trim().startsWith(text))
        ?.getAttribute(`fill-opacity`)
    // legend hover dims without hover_info; set_hover's same-node early return must not
    // then suppress the arc's own tooltip
    await fire(plot.querySelector(`.legend-item`), mouse(`mouseenter`))
    await fire(arc_path(plot, `A`), mouse(`mousemove`))
    expect(plot.querySelector(`.plot-tooltip`)).not.toBeNull()
    await fire(plot.querySelector(`.legend-item`)) // mute A
    expect(opacities()).toEqual([`0.12`, `0.12`, `0.12`, `1`])
    expect(on_toggle).toHaveBeenCalledExactlyOnceWith(0)
    // muted arcs must not keep fully opaque labels floating over invisible arcs
    expect(label_opacity(`A`)).toBe(`0.12`)
    expect(label_opacity(`B`)).toBeNull()
    await fire(plot.querySelector(`.legend-item`)) // unmute A
    expect(opacities()).toEqual([`1`, `1`, `1`, `1`])
    expect(label_opacity(`A`)).toBeNull()
  })

  // The value line always renders, so the name above it must be lifted for any total (a
  // zero one included), else the pair sits below the center
  test.each<[SunburstNode, `leaf-sum` | `total`, string]>([
    [{ label: `kid`, value: 10 }, `leaf-sum`, `10`],
    [{ label: `kid`, value: 0 }, `leaf-sum`, `0`],
    // value_mode total trusts a parent's own value over its children's sum
    [{ label: `P`, value: 10, children: [{ label: `c1`, value: 3 }] }, `total`, `10`],
  ])(`center label and value straddle the center: %j %s`, async (kid, value_mode, total) => {
    const plot = await mount_sized_sunburst({
      data: { label: `root`, children: [kid] },
      value_mode,
    })
    const lines = [...plot.querySelectorAll(`.center-label tspan`)]
    expect(lines.map((line) => [line.textContent?.trim(), line.getAttribute(`dy`)])).toEqual([
      [`root`, `-0.3em`],
      [total, `1.2em`],
    ])
  })

  // Regression guard for the effect_update_depth_exceeded class: a multi-root
  // value_mode='total' hierarchy rendered as two instances with the default
  // (non-zero) tween - the exact shape that surfaced the bug. A reactive read/write
  // cycle in an effect (e.g. the view tween feeding back into its own target) trips
  // Svelte's infinite-loop guard, which logs via console.error and throws; happy-dom
  // flushes effects eagerly at mount, so it fires here. Mounts directly (not via the
  // duration:0 helper) so the real Tween.of render-effect path is exercised.
  test(`multi-root value_mode=total renders two instances without a reactive loop`, async () => {
    const errors: unknown[][] = []
    const error_spy = vi
      .spyOn(console, `error`)
      .mockImplementation((...args) => void errors.push(args))
    // 7 roots x 34 numeric-labeled children, parent value == children sum (no warning)
    const multi_root: SunburstNode[] = Array.from({ length: 7 }, (_root, sys) => ({
      id: `sys${sys}`,
      label: `sys${sys}`,
      value: 34,
      children: Array.from({ length: 34 }, (_child, num) => ({
        id: `sys${sys}/${num}`,
        label: `${num}`,
        value: 1,
      })),
    }))
    try {
      for (let idx = 0; idx < 2; idx++) {
        const plot = await mount_sized(
          Sunburst,
          { data: multi_root, value_mode: `total` },
          size,
        )
        expect(n_arcs(plot)).toBe(7 * 35) // 7 roots x (34 children + 1 root arc)
      }
    } finally {
      error_spy.mockRestore()
    }
    // a clean render logs nothing; the loop guard logs (and throws) on a feedback cycle
    expect(errors, errors.map(String).join(`\n`)).toHaveLength(0)
  })

  test.each([`Enter`, ` `])(
    `%j on a branch arc clicks, zooms and focuses the center`,
    async (key) => {
      const on_node_click = vi.fn()
      const plot = await mount_sized_sunburst({ data: tree, on_node_click })
      await fire(arc_path(plot, `A`), keydown(key))
      expect(on_node_click).toHaveBeenCalledOnce()
      await tick() // focus is deferred one extra tick (center tabindex appears after zoom)
      expect(document.activeElement?.classList.contains(`center-circle`)).toBe(true)
    },
  )

  // hover/focus state is index-based, and new data renumbers nodes: a data update (e.g. a
  // notebook slider) must carry it to the hovered node's new index while that node survives,
  // and clear it once the node is gone, else the old tooltip lingers and whatever node now
  // occupies the index renders as hovered
  test(`data updates keep a surviving node's hover and focus, clear a vanished one's`, async () => {
    // mounted with the $state object itself so reassigning data reaches the component
    const on_node_hover = vi.fn()
    const props = $state({ data: tree, tween: { duration: 0 }, on_node_hover })
    const plot = await mount_sized(Sunburst, props, size)
    const tooltip = () => plot.querySelector(`.plot-tooltip`)
    const veil = () => plot.querySelector<SVGPathElement>(`.hover-veil`)
    await fire(arc_path(plot, `B`), new FocusEvent(`focusin`, { bubbles: true }))
    await fire(arc_path(plot, `B`), mouse(`mousemove`))
    expect(tooltip()?.textContent).toMatch(/B[\s\S]*50 % of total/)
    // C comes first, moving B from index 4 to 5 and taking the first-visible tab stop
    props.data = [{ label: `C`, value: 50 }, ...tree]
    await flush_render()
    expect(tooltip()?.textContent).toMatch(/B: 10 \(14.3 % of total/)
    expect(veil()?.getAttribute(`d`)?.match(/M/g)).toHaveLength(2) // disk + B's wedge
    const tab_stops = [...plot.querySelectorAll(`.arcs path[tabindex="0"]`)]
    expect(tab_stops.map((path) => path.getAttribute(`aria-label`))).toEqual([
      expect.stringMatching(/^B\b/),
    ])
    expect(on_node_hover).toHaveBeenCalledOnce() // same node: no re-fire
    props.data = Array.from({ length: 5 }, (_node, idx) => ({
      label: `N${idx}`,
      value: idx + 1,
    }))
    await flush_render()
    expect(tooltip()).toBeNull()
    expect(on_node_hover).toHaveBeenLastCalledWith(null)
    // no arc of the new data may inherit the stale hover highlight/dimming
    expect(veil()).toBeNull()
    const opacities = [...plot.querySelectorAll(`.arcs path`)].map((path) =>
      path.getAttribute(`fill-opacity`),
    )
    expect(opacities).toEqual([`1`, `1`, `1`, `1`, `1`])
  })

  // a fast double-click on the center zoom-out button fires click+click+dblclick;
  // the dblclick background-reset must not compound onto the two zoom-out steps
  test(`double-clicking the center circle steps out without resetting to root`, async () => {
    const on_zoom = vi.fn()
    const plot = await mount_sized_sunburst({ data: deep, on_zoom })
    await fire(plot.querySelector(`[data-sunburst-node-idx="3"]`)) // zoom to L3 (depth 3)
    const center = plot.querySelector(`.center-circle`)
    await fire(center) // zoom out -> L2
    await fire(center) // zoom out -> L1
    await fire(center, mouse(`dblclick`)) // must NOT additionally reset to root
    const last_root = on_zoom.mock.lastCall?.[0]?.root
    expect(last_root?.label).toBe(`L1`)
  })

  // keyboard-zooming an icicle must move focus to the new root's first child: the
  // clicked row itself collapses once the zoom tween settles, so focusing it (the
  // roving index) would drop keyboard users out of the chart onto <body>
  test(`icicle keyboard zoom focuses the new root's first child`, async () => {
    const plot = await mount_sized_sunburst({
      data: deep,
      shape: `icicle`,
      tween: { duration: 50 }, // real tween: the collapsing row is still mounted at t=0
    })
    const level_1 = plot.querySelector<SVGPathElement>(`[data-sunburst-node-idx="1"]`)
    level_1?.focus()
    await fire(level_1, keydown(`Enter`)) // zoom to L1
    await tick() // focus handoff runs in tick().then()
    await tick()
    expect(document.activeElement?.getAttribute(`data-sunburst-node-idx`)).toBe(`2`)
  })
})

describe(`Sunburst label selection`, () => {
  test(`labels carry the arc's data index and forward hover + click to their arc`, async () => {
    const on_zoom = vi.fn()
    const plot = await mount_sized_sunburst({ data: tree, on_zoom })
    const label = plot.querySelector(`.arc-label[data-sunburst-node-idx="${IDX.A}"]`)
    expect(label).not.toBeNull()
    await fire(label, mouse(`mousemove`)) // hover forwards to the arc -> tooltip shows
    expect(plot.querySelector(`.plot-tooltip`)?.textContent).toContain(`A`)
    await fire(label) // click forwards to the arc -> zoom in
    expect(on_zoom).toHaveBeenCalledOnce()
    expect(on_zoom.mock.calls[0][0].root.id).toBe(`A`)
  })

  test(`an active text selection inside the chart suppresses click-zoom`, async () => {
    const [on_zoom, on_node_click] = [vi.fn(), vi.fn()]
    const plot = await mount_sized_sunburst({ data: tree, on_zoom, on_node_click })
    const label = plot.querySelector(`.arc-label[data-sunburst-node-idx="${IDX.A}"]`)
    const get_selection = vi
      .spyOn(globalThis, `getSelection`)
      .mockReturnValue({ isCollapsed: false, anchorNode: label } as unknown as Selection)
    try {
      await fire(arc_path(plot, `A`))
      // the mouseup ending a selection drag must not zoom or fire click handlers
      expect(on_zoom).not.toHaveBeenCalled()
      expect(on_node_click).not.toHaveBeenCalled()
    } finally {
      get_selection.mockRestore() // always restore so the spy can't leak into other tests
    }
  })
})

describe(`Sunburst zoom navigation`, () => {
  // the center circle's aria-label names the parent it zooms out to, not the current root
  test(`breadcrumbs render when zoomed, clicking a crumb re-roots and relabels the center`, async () => {
    const plot = await mount_sized_sunburst({ data: deep, zoom_root_id: `L1/L2` })
    const center_aria = () => plot.querySelector(`.center-circle`)?.getAttribute(`aria-label`)
    expect(center_aria()).toBe(`zoom out to L1`)
    const crumbs = [...plot.querySelectorAll<HTMLButtonElement>(`.breadcrumbs button`)]
    expect(crumbs.map((btn) => btn.textContent?.trim())).toEqual([`all`, `L1`, `L2`])
    expect(crumbs[2].disabled).toBe(true) // current root
    await fire(crumbs[1]) // jump to L1
    expect(plot.querySelector(`.center-label`)?.textContent).toContain(`L1`)
    expect(center_aria()).toBe(`zoom out to full chart`)
    await fire(crumbs[0]) // jump back to the root -> breadcrumbs disappear
    expect(plot.querySelector(`.breadcrumbs`)).toBeNull()
  })

  // every zoom-out trigger returns a depth-1 zoomed view to the full chart
  // oxfmt-ignore
  test.each<[string, (plot: HTMLElement) => Promise<void>]>([
    [`center circle click`, (plot) => fire(plot.querySelector(`.center-circle`))],
    [`center label click`, (plot) => fire(plot.querySelector(`.center-label`))],
    [
      `Escape key`,
      async (plot) => {
        plot.querySelector<SVGCircleElement>(`.center-circle`)?.focus()
        await fire(globalThis, keydown(`Escape`))
      },
    ],
    [`background double-click`, (plot) => fire(plot.querySelector(`.arcs`), mouse(`dblclick`))],
  ])(`%s zooms a depth-1 view back to the root`, async (trigger, zoom_out) => {
    const on_zoom = vi.fn()
    const plot = await mount_sized_sunburst({ data: tree, zoom_root_id: `A`, on_zoom })
    expect(n_arcs(plot)).toBe(2)
    await zoom_out(plot)
    expect(n_arcs(plot)).toBe(4)
    if (trigger === `center circle click`) {
      expect(on_zoom).toHaveBeenLastCalledWith({ root: null })
      // back at the root, the center is no longer an interactive zoom-out target
      expect(plot.querySelector(`.center-circle`)?.getAttribute(`role`)).toBeNull()
    }
  })

  test(`arrow keys move focus between siblings and across levels`, async () => {
    const plot = await mount_sized_sunburst({ data: tree })
    arc_path(plot, `A`).focus()
    for (const [arrow, from, target] of [
      [`ArrowRight`, `A`, `B`], // next sibling
      [`ArrowRight`, `B`, `A`], // wraps around
      [`ArrowLeft`, `B`, `A`], // previous sibling
      [`ArrowDown`, `A`, `A1`], // first child
      [`ArrowUp`, `A1`, `A`], // back to parent
    ] as const) {
      await fire(arc_path(plot, from), keydown(arrow))
      expect(document.activeElement, `${arrow} ${from}->${target}`).toBe(
        arc_path(plot, target),
      )
    }
  })

  // Leaves are focusable and labelled even though they never zoom, so keyboard users
  // can reach their tooltips and arrow keys don't dead-end (as Treemap already does)
  test(`roving tabindex keeps exactly one arc in the tab order and follows focus`, async () => {
    const plot = await mount_sized_sunburst({ data: tree })
    const tab_stops = () =>
      [...plot.querySelectorAll(`.arcs path`)].filter(
        (element) => element.getAttribute(`tabindex`) === `0`,
      )
    expect(tab_stops()).toEqual([arc_path(plot, `A`)]) // first visible arc
    // B is a leaf: not clickable, still focusable and labelled
    const leaf = arc_path(plot, `B`)
    expect(leaf.getAttribute(`role`)).toBeNull()
    expect(leaf.getAttribute(`aria-label`)).toBe(`B: 10`)
    const arcs = [...plot.querySelectorAll(`.arcs path`)]
    const updates = count_attribute_updates(arcs)
    leaf.focus()
    expect(document.activeElement).toBe(leaf)
    await fire(leaf, new FocusEvent(`focusin`, { bubbles: true }))
    expect(tab_stops()).toEqual([leaf]) // tab stop follows focus
    // only the old and new tab stop re-apply their attributes, not every arc
    const moved = new Set<Element>([arc_path(plot, `A`), leaf])
    expect(updates.map(Boolean)).toEqual(arcs.map((arc) => moved.has(arc)))

    // A focused node anchors its tooltip at the node center, where there is no
    // pointer glyph — dodging one would push the chip off the arc it describes.
    const tip = () => plot.querySelector<HTMLElement>(`.plot-tooltip`)
    const focus_left = tip()?.style.left
    await fire(leaf, mouse(`mousemove`)) // same node, now via the cursor
    expect(tip()?.style.left).not.toBe(focus_left)
  })
})

describe(`Sunburst display options`, () => {
  // tree fixture: A=10 (50%), A1=4 (20%), A2=6 (30%), B=10 (50%)
  test.each([
    // other modes' strings are pinned by hierarchy-chart's node_label_str table
    [`percent`, `50%`],
    // % of PARENT: A1 is 4 of A's 10
    [`label+parent-percent`, `A1 (40%)`],
  ] as const)(`label_text=%s renders %j`, async (label_text, expected) => {
    const plot = await mount_sized_sunburst({ data: tree, label_text })
    const labels = [...plot.querySelectorAll(`.arc-label`)].map((element) =>
      element.textContent?.trim(),
    )
    expect(labels).toContain(expected)
  })

  test(`color_values colors arcs from the colormap and renders a colorbar`, async () => {
    const plot = await mount_sized_sunburst({
      data: tree,
      color_values: (arc: PositionedArc) => arc.value,
      color_bar: { orientation: `vertical` },
    })
    // A and B have equal values -> identical metric color despite different categories
    expect(arc_path(plot, `A`).getAttribute(`fill`)).toBe(
      arc_path(plot, `B`).getAttribute(`fill`),
    )
    expect(arc_path(plot, `A`).getAttribute(`fill`)).not.toBe(`#e15759`)
    expect(plot.querySelector(`.colorbar`)).not.toBeNull()
  })

  test(`folded arcs use statement counts independently of area and color bar visibility`, async () => {
    const plot = await mount_sized_sunburst({
      data: [
        { label: `big`, value: 10, metadata: { rate: [1, 10] } },
        { label: `small`, value: 2, metadata: { rate: [1, 1] } },
        { label: `tiny`, value: 1, metadata: { rate: [0, 9] } },
      ],
      value_unit: `LOC`,
      color_values: {
        key: `rate`,
        format: `.2%`,
        ratio: { unit: `statements`, items: `files` },
      },
      color_scale: { scheme: `interpolateViridis`, value_range: [0, 1] },
      color_bar: null,
      max_children: 1,
    })
    const other = node_at(plot, 2)
    expect(other.getAttribute(`aria-label`)).toContain(
      `3 LOC (2 grouped), rate: 10%, 1/10 statements, 2 of 2 files measured`,
    )
    expect(other.getAttribute(`fill`)).toBe(node_at(plot, 1).getAttribute(`fill`))
    await fire(other, mouse(`mousemove`))
    expect(query(plot, `.plot-tooltip`).textContent).toContain(`rate: 10 % · 1/10 statements`)
  })

  // color_scale type and value_range reach both the arcs and the color bar
  test(`log color_scale with a fixed value_range spans arcs and bar`, async () => {
    const plot = await mount_sized_sunburst({
      data: tree,
      color_values: (arc: PositionedArc) => arc.value,
      color_scale: {
        scheme: (frac: number) => `rgb(${Math.round(frac * 255)}, 0, 0)`,
        type: `log`,
        value_range: [1, 100],
      },
      color_bar: { tick_format: `d` },
    })
    const ticks = [...plot.querySelectorAll(`.colorbar .tick-label`)].map((label) =>
      Number(label.textContent),
    )
    expect([Math.min(...ticks), Math.max(...ticks)]).toEqual([1, 100])
    const reds = ([`A`, `B`] as const).map((label) =>
      Number(
        /rgb\((?<red>\d+)/.exec(arc_path(plot, label).getAttribute(`fill`) ?? ``)?.groups?.red,
      ),
    )
    // A and B sum to 10: half way up a log ramp over [1, 100] (127.5 rounds either way)
    expect(reds).toEqual(Array(2).fill(expect.toBeOneOf([127, 128])))
  })

  test.each([
    [`right`, 210, 130],
    [`left`, 290, 370],
  ] as const)(
    `vertical colorbar on %s reserves capped width`,
    async (color_bar_side, expected_center, expected_capped_center) => {
      const color_values = (arc: PositionedArc): number => arc.value
      const base_props = { data: tree, color_values, inner_radius: 0.5 }
      const mount_vertical_colorbar = () =>
        mount_sized_sunburst({
          ...base_props,
          color_bar: { orientation: `vertical` },
          color_bar_side,
        })
      let measured_colorbar_width = 64
      const client_width = vi
        .spyOn(HTMLElement.prototype, `clientWidth`, `get`)
        .mockImplementation(function (this: HTMLElement): number {
          return this.classList.contains(`colorbar`) ? measured_colorbar_width : 800
        })
      try {
        const without_colorbar = await mount_sized_sunburst({
          ...base_props,
          color_bar: null,
        })
        const expected_path = arc_path(without_colorbar, `A`).getAttribute(`d`)
        const with_vertical_colorbar = await mount_vertical_colorbar()
        const chart_group = with_vertical_colorbar.querySelector(`svg > g[transform]`)
        expect(chart_group?.getAttribute(`transform`)).toBe(
          `translate(${expected_center}, 180)`,
        )
        expect(arc_path(with_vertical_colorbar, `A`).getAttribute(`d`)).toBe(expected_path)
        expect(with_vertical_colorbar.querySelector(`.center-circle`)?.getAttribute(`r`)).toBe(
          `85`,
        )
        expect(
          with_vertical_colorbar
            .querySelector(`.colorbar .tick-label`)
            ?.classList.contains(
              `tick-${color_bar_side === `left` ? `secondary` : `primary`}`,
            ),
        ).toBe(true)

        measured_colorbar_width = 1000
        const width_limited = await mount_vertical_colorbar()
        // The reserve is capped at half of the 480px padded width, leaving a
        // 240px diameter and radius 120 (half-radius center circle = 60).
        expect(
          width_limited.querySelector(`svg > g[transform]`)?.getAttribute(`transform`),
        ).toBe(`translate(${expected_capped_center}, 180)`)
        expect(width_limited.querySelector(`.center-circle`)?.getAttribute(`r`)).toBe(`60`)
      } finally {
        client_width.mockRestore()
      }
    },
  )

  // 'Other' by itself cannot say how much it swallowed; the tooltip can, and a screen reader
  // has no tooltip to fall back on, so the count goes in the aria-label too
  const three: SunburstNode[] = [90, 5, 5].map((value, idx) => ({ label: `t${idx}`, value }))
  // oxfmt-ignore
  test.each([
    // big + Other
    [`min_fraction buckets small arcs`, { data: three, min_fraction: 0.07 }, 2, /Other[\s\S]*10 % of total, 2 grouped/, `Other: 10 (2 grouped)`],
    // job-6 + job-7 + Other
    [`max_children keeps the largest N arcs per parent`, { data: long_tail, max_children: 2 }, 3, /Other[\s\S]*6 grouped/, `Other: 21 (6 grouped)`],
  ])(`%s into Other`, async (_name, props, other_idx, tooltip, aria_label) => {
    const plot = await mount_sized_sunburst(props)
    expect(n_arcs(plot)).toBe(other_idx) // pre-order: the trailing Other's index is the arc count
    await fire(node_at(plot, other_idx), mouse(`mousemove`))
    expect(plot.querySelector(`.plot-tooltip`)?.textContent).toMatch(tooltip)
    expect(plot.querySelector(`.plot-tooltip small`)?.textContent).toBe(`%`)
    expect(node_at(plot, other_idx).getAttribute(`aria-label`)).toBe(aria_label)
  })

  // The layout reads the view root only while bucketing measures against it: otherwise every
  // zoom would rebuild it (re-measuring every label) for an identical result
  test.each([
    [`without bucketing, zooming keeps the layout`, 0, true],
    [`with bucketing, zooming re-buckets against the view root`, 0.07, false],
  ])(`%s`, (_name, min_fraction, keeps_layout) => {
    const view = $state<{ zoom_root_id: string | null }>({ zoom_root_id: null })
    const noop = () => {}
    const cleanup = $effect.root(() => {
      const chart_state = new HierarchyChartState({
        chart: `sunburst`,
        uid: `test`,
        data: () => tree,
        color_values: () => undefined,
        layout_options: () => ({ min_fraction, max_children: 0 }),
        zoom_root_id: () => view.zoom_root_id,
        set_hovered: noop,
        on_node_hover: noop,
        node_center: () => null,
      } as never)
      const before = chart_state.layout
      view.zoom_root_id = `A`
      expect(chart_state.layout === before).toBe(keeps_layout)
    })
    cleanup()
  })
})

describe(`controls pane`, () => {
  // A threshold alone cannot promise a populated ring, so the rank-based cap that can has
  // to be reachable from the pane too
  test(`max_depth, max_children and min_fraction inputs drive chart props`, async () => {
    const nested = await mount_sized_sunburst({ data: tree, controls_open: true })
    expect(n_arcs(nested)).toBe(4)
    await set_number_input(nested, `10`, `1`) // max_depth
    expect(n_arcs(nested)).toBe(2) // only depth-1 ring left
    const plot = await mount_sized_sunburst({ data: long_tail, controls_open: true })
    expect(n_arcs(plot)).toBe(8)
    await set_number_input(plot, `20`, `2`) // max_children
    expect(n_arcs(plot)).toBe(3) // two largest + Other
    await set_number_input(plot, `0.2`, `0.2`) // min_fraction composes: a child must clear both
    expect(n_arcs(plot)).toBe(2) // only job-7 (8/36) clears 0.2, plus Other
    // per-depth caps show as their largest; editing replaces them with one cap for all levels
    const per_depth = await mount_sized_sunburst({
      data: [{ label: `jobs`, children: long_tail }],
      max_children: [0, 3],
      controls_open: true,
    })
    expect(n_arcs(per_depth)).toBe(5) // jobs + three largest + Other
    const cap_input = per_depth.querySelector<HTMLInputElement>(
      `input[type="number"][max="20"]`,
    )
    expect(cap_input?.value).toBe(`3`)
    await set_number_input(per_depth, `20`, `2`)
    expect(n_arcs(per_depth)).toBe(4)
  })
})

describe(`icicle shape`, () => {
  test(`renders rect paths, no center circle, zooms via breadcrumbs`, async () => {
    const plot = await mount_sized_sunburst({ data: tree, shape: `icicle` })
    expect(plot.classList.contains(`icicle`)).toBe(true)
    expect(plot.querySelector(`.center-circle`)).toBeNull()
    const d_attr = plot.querySelector(`.arcs path`)?.getAttribute(`d`) ?? ``
    expect(d_attr).toMatch(/^M[\d.]+,[\d.]+H[\d.]+V[\d.]+H[\d.]+Z$/) // rect, not arc
    // click branch A to zoom -> breadcrumbs appear
    await fire(arc_path(plot, `A`))
    expect(n_arcs(plot)).toBe(2)
    expect(plot.querySelector(`.breadcrumbs`)).not.toBeNull()
  })

  test(`rotates labels 90° in thin-but-tall cells, keeps wide cells horizontal`, async () => {
    // happy-dom's canvas measureText returns 0, so force widths wide enough that a narrow
    // cell can't fit a horizontal label but a tall one fits it rotated
    await with_measured_text(async () => {
      // one wide leaf (~320px) + 10 narrow ones (~16px) sharing one full-height row
      const data: SunburstNode[] = [
        { label: `wide`, value: 20 },
        ...Array.from({ length: 10 }, (_unused, idx) => ({ label: `n${idx}`, value: 1 })),
      ]
      const plot = await mount_sized_sunburst({ data, shape: `icicle` })
      const transforms = [...plot.querySelectorAll(`.arc-label`)].map(
        (element) => element.getAttribute(`transform`) ?? ``,
      )
      // narrow cells use vertical labels, the wide one stays horizontal
      expect(
        transforms.filter((transform) => transform.includes(`rotate(-90)`)).length,
      ).toBeGreaterThan(0)
      expect(
        transforms.filter((transform) => !transform.includes(`rotate`)).length,
      ).toBeGreaterThan(0)
    }, 20)
  })
})

// Crystal systems ring the space groups of `data` and of `structures` (moyo in the browser);
// they are exempt from max_children, which picks space groups within each system
describe(`SpacegroupSunburst`, () => {
  test(`combines counts, folds only space groups and reports the active system`, async () => {
    await init_moyo_for_tests()
    const state = { controls_open: false, zoom_root_id: null }
    const plot = await mount_sized(
      SpacegroupSunburst,
      bind_props(
        {
          data: { 221: 2, 229: 1, 1: 1, 'P 1': 1, nope: 3 },
          structures: { NaCl: make_rocksalt(), KCl: make_rocksalt(6.3, `K`) },
          max_children: 1,
          tween: { duration: 0 },
        },
        state,
      ),
      size,
    )
    const root = plot.parentElement
    await vi.waitFor(() => expect(root?.getAttribute(`aria-busy`)).toBe(`false`))
    await tick()
    const labels = [...plot.querySelectorAll(`.arcs path`)].map((arc) =>
      arc.getAttribute(`aria-label`),
    )
    // cubic keeps one of its tied 221 (2) and 225 (2 rocksalts), 229 joins the other in Other
    expect(labels).toEqual([
      `triclinic: 2`,
      `P1: 2`,
      `cubic: 5`,
      `Pm-3m: 2`,
      `Other: 3 (2 grouped)`,
    ])
    expect(query(document.body, `.status-message.error`).textContent?.trim()).toBe(
      `Unrecognized space groups: "nope"`,
    )
    await fire(query(plot, `.arcs path[aria-label="cubic: 5"]`))
    expect(state.zoom_root_id).toBe(`cubic`)
    await fire(query(plot, `.control-pane-toggle`))
    expect(state.controls_open).toBe(true)
  })
})
