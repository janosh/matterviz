import * as marginal_utils from '#lib/plot/core/marginals.ts'
import type { DataSeries, MarginalConfig, MarginalSideInput } from '#lib/plot/index.ts'
import BarPlot from '#lib/plot/bar/BarPlot.svelte'
import BoxPlot from '#lib/plot/box/BoxPlot.svelte'
import Histogram from '#lib/plot/histogram/Histogram.svelte'
import ScatterPlot from '#lib/plot/scatter/ScatterPlot.svelte'
import type { Vec2 } from '#lib/math.ts'
import { type ComponentProps, createRawSnippet, tick } from 'svelte'
import { SvelteMap } from 'svelte/reactivity'
import { describe, expect, test, vi } from 'vite-plus/test'
import {
  clip_rect,
  mount_sized,
  query,
  resize_element,
  svg_rect,
  trigger_resize_observer,
} from '../setup.ts'

const scatter_series: DataSeries = {
  x: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  y: [5, 3, 8, 2, 7, 4, 9, 1, 6, 5],
  point_style: { fill: `steelblue`, radius: 4 },
}

const mount_scatter = (
  props: Partial<ComponentProps<typeof ScatterPlot>>,
): Promise<HTMLElement> =>
  mount_sized(ScatterPlot, { series: [scatter_series], ...props }, { selector: `.scatter` })

const mount_histogram = (
  props: Partial<ComponentProps<typeof Histogram>>,
): Promise<HTMLElement> => mount_sized(Histogram, props, { selector: `.histogram` })

const mount_bar = (props: Partial<ComponentProps<typeof BarPlot>>): Promise<HTMLElement> =>
  mount_sized(BarPlot, props, { selector: `.bar-plot` })

const mount_box = (props: Partial<ComponentProps<typeof BoxPlot>>): Promise<HTMLElement> =>
  mount_sized(BoxPlot, props, { selector: `.box-plot` })

const marker_snippet = createRawSnippet(() => ({
  render: () => `<circle class="custom-marker" cx="20" cy="20" r="4" />`,
}))

describe(`PlotMarginals integration`, () => {
  test.each([`kde`, `cdf`] as const)(
    `resizing %s reuses paths and the hover index on every side`,
    async (type) => {
      const compute = vi.spyOn(marginal_utils, `compute_marginal_curve`)
      const index = vi.spyOn(marginal_utils, `create_marginal_hit_test`)
      // pinned: auto ranges leave the end markers their px reach, so they follow the size
      const root = await mount_scatter({
        marginals: { top: type, bottom: type, left: type, right: type },
        x_axis: { range: [0, 11] },
        y_axis: { range: [0, 10] },
      })
      const paths = () => Array.from(root.querySelectorAll(`.marginal path`))
      const before = paths().map((path) => [
        path.getAttribute(`d`),
        path.getAttribute(`transform`),
      ])
      const counts = [compute.mock.calls.length, index.mock.calls.length]
      expect(before).toHaveLength(8)
      expect(counts.every((count) => count > 0)).toBe(true)
      await resize_element(root, 900, 600)
      trigger_resize_observer(root)
      await tick()
      const resized_paths = paths()
      expect(resized_paths).toHaveLength(before.length)
      resized_paths.forEach((path, idx) => {
        expect(path.getAttribute(`d`)).toBe(before[idx][0])
        expect(path.getAttribute(`transform`)).not.toBe(before[idx][1])
        if (path.getAttribute(`fill`) === `none`)
          expect(path.getAttribute(`vector-effect`)).toBe(`non-scaling-stroke`)
      })
      expect(compute.mock.calls).toHaveLength(counts[0])
      expect(index.mock.calls).toHaveLength(counts[1])
    },
  )

  test.each([`linear`, `monotone`, `step`, `basis`, `natural`, `catmull-rom`] as const)(
    `%s fills reuse the line and close with two baseline segments on every side`,
    async (curve) => {
      const config = { type: `cdf` as const, curve }
      const root = await mount_scatter({
        marginals: { top: config, bottom: config, left: config, right: config },
      })
      for (const side of marginal_utils.MARGINAL_SIDES) {
        const line_path =
          query(root, `.marginal-${side} path[fill="none"]`).getAttribute(`d`) ?? ``
        const area_path =
          query(root, `.marginal-${side} path[stroke="none"]`).getAttribute(`d`) ?? ``
        expect(line_path.length).toBeGreaterThan(10)
        expect(area_path.startsWith(line_path)).toBe(true)
        const closure = area_path.slice(line_path.length)
        expect(closure.match(/L/g)).toHaveLength(2)
        expect(closure.endsWith(`Z`)).toBe(true)
        expect(closure).not.toMatch(/NaN|Infinity/)
      }
    },
  )

  // over 5000 samples the KDE evaluates quantiles; bars weight a CDF by their height
  test.each([
    [`kde`, `kde`, ScatterPlot, 7000],
    [`cdf`, `cdf`, ScatterPlot, 50],
    [`weighted cdf`, `cdf`, BarPlot, 50],
  ] as const)(
    `panning slices a %s out of values sorted once, skipping gaps`,
    async (_name, type, component, n_points) => {
      const marginal: MarginalConfig = { type }
      // `reduce` gets the values as passed in, so this curve bypasses the sorted copy
      const unsorted: MarginalConfig = {
        ...marginal,
        reduce: (values, weights, { config, positional_range, scale_type }) =>
          marginal_utils.compute_marginal_curve(
            values,
            weights,
            config,
            positional_range,
            scale_type,
          ),
      }
      const sorts = ([`sort`, `toSorted`] as const).flatMap((method) => [
        vi.spyOn(Float64Array.prototype, method),
        vi.spyOn(Array.prototype, method),
      ])
      // happy-dom sorts the elements it finds
      const n_sorts = () =>
        (sorts.flatMap((spy) => spy.mock.contexts) as ArrayLike<unknown>[]).filter(
          (list) => list.length > n_points / 2 && typeof list[0] === `number`,
        ).length
      const mount_plot = (
        x: (number | null)[],
        top: MarginalConfig,
        x_axis: () => { range?: Vec2 },
      ) => {
        const y = x.map((val) => 1 + ((val ?? 0) % 7))
        return mount_sized(
          component,
          {
            series: [{ x, y, markers: `line` }],
            y_axis: { range: [0, 10] as Vec2 },
            marginals: { top },
            get x_axis() {
              return x_axis()
            },
          } as object,
          { selector: component === BarPlot ? `.bar-plot` : `.scatter` },
        )
      }
      const path_of = (root: HTMLElement) =>
        query(root, `.marginal-top path`).getAttribute(`d`)
      const clean = Array.from({ length: n_points }, (_, idx) => idx + 1)
      const shuffled = clean.map((val) => ((val * 11) % n_points) + 1)
      const ranges = new SvelteMap<string, Vec2>([[`x`, [-1, n_points + 1]]])
      const gaps = component === BarPlot ? [] : [null, NaN]
      const panned = await mount_plot([...gaps, ...shuffled], marginal, () => ({
        range: ranges.get(`x`),
      }))
      const before = path_of(panned)
      const sorts_before = n_sorts()
      expect(sorts_before).toBeGreaterThan(0)
      // takes in 0, which a null must not turn into
      const range: Vec2 = [-1, n_points * 0.8]
      ranges.set(`x`, range)
      await tick()
      expect(path_of(panned)).not.toBe(before)
      expect(n_sorts()).toBe(sorts_before)
      const expected = await mount_plot(clean, unsorted, () => ({ range }))
      expect(path_of(panned)).toBe(path_of(expected))
    },
  )

  test(`Catmull–Rom recomputes pixel geometry when the aspect ratio changes`, async () => {
    const root = await mount_scatter({
      marginals: { top: { type: `cdf`, curve: `catmull-rom` } },
    })
    const path = query(root, `.marginal-top path`)
    const before = path.getAttribute(`d`)
    await resize_element(root, 900, 600)
    trigger_resize_observer(root)
    await tick()
    expect(path.getAttribute(`d`)).not.toBe(before)
    expect(path.hasAttribute(`transform`)).toBe(false)
  })

  test(`marginals=true renders top + right histogram strips with bars`, async () => {
    const root = await mount_scatter({ marginals: true })
    expect(root.querySelector(`.marginal-top`)).not.toBeNull()
    expect(root.querySelector(`.marginal-right`)).not.toBeNull()
    expect(root.querySelector(`.marginal-bottom`)).toBeNull()
    expect(root.querySelectorAll(`.marginal-top rect`).length).toBeGreaterThan(0)
    expect(root.querySelectorAll(`.marginal-right rect`).length).toBeGreaterThan(0)
  })

  test(`enabling a top marginal shrinks the plot area (pad growth)`, async () => {
    const with_margin = await mount_scatter({
      marginals: { top: { type: `histogram`, size: 90 } },
    })
    const without = await mount_scatter({})
    expect(without.querySelectorAll(`.marginal`)).toHaveLength(0) // none by default
    expect(clip_rect(with_margin).height).toBeLessThan(clip_rect(without).height)
  })

  // All rug ticks share a stroke, so they collapse into one <path> of disjoint segments
  // rather than one <line> per datum
  test(`rug renders one path holding a segment per distinct tick`, async () => {
    const rug = { top: { type: `rug` } } as const
    const root = await mount_scatter({
      series: [{ x: [1, 2, 3, 4], y: [1, 2, 3, 4] }],
      marginals: rug,
    })
    const paths = root.querySelectorAll(`.marginal-top path`)
    expect(paths).toHaveLength(1)
    expect(paths[0].getAttribute(`d`)?.match(/M/g)).toHaveLength(4)
    expect(root.querySelectorAll(`.marginal-top line`)).toHaveLength(0)
    expect(root.querySelector(`.marginal-right`)).toBeNull() // only the requested side
    // ticks within a quarter pixel share a segment, so the path stops growing with the samples
    const dense = Array.from({ length: 20_001 }, (_, idx) => 1 + idx / 1e4)
    const crowded = await mount_scatter({ series: [{ x: dense, y: dense }], marginals: rug })
    const dense_path = crowded.querySelector(`.marginal-top path`)?.getAttribute(`d`) ?? ``
    const starts = dense_path.match(/(?<=M)[\d.]+/g)?.map(Number) ?? []
    const strip_px = Math.max(...starts) - Math.min(...starts)
    expect(strip_px).toBeGreaterThan(100)
    expect(starts.length).toBeGreaterThan(2 * strip_px) // still dense: sub-pixel ticks
    expect(starts.length).toBeLessThanOrEqual(4 * strip_px + 2)
  })

  test(`per-side styling props reach the rendered bars`, async () => {
    const root = await mount_scatter({
      marginals: { top: { type: `histogram`, fill: `tomato`, fill_opacity: 0.5 } },
    })
    const bar = root.querySelector(`.marginal-top rect`)
    expect(bar?.getAttribute(`fill`)).toBe(`tomato`)
    expect(bar?.getAttribute(`fill-opacity`)).toBe(`0.5`)
  })

  // rug ticks have no fill, so `opacity` (not the bar/area `fill_opacity`) controls them
  test(`rug marks use config.opacity, not fill_opacity`, async () => {
    const root = await mount_scatter({
      marginals: { top: { type: `rug`, opacity: 0.3, fill_opacity: 0.9 } },
    })
    const path = query(root, `.marginal-top path`)
    expect(path.getAttribute(`opacity`)).toBe(`0.3`)
    expect(path.getAttribute(`fill`)).toBe(`none`)
    expect(path.hasAttribute(`vector-effect`)).toBe(false)
  })

  test(`per_series: false merges series into a single curve`, async () => {
    const two = [
      scatter_series,
      { x: [2, 4, 6, 8], y: [1, 2, 3, 4], point_style: { fill: `orangered` } },
    ]
    const per = await mount_scatter({ series: two, marginals: { top: { type: `kde` } } })
    const merged = await mount_scatter({
      series: two,
      marginals: { top: { type: `kde`, per_series: false } },
    })
    const count = (root: HTMLElement) => root.querySelectorAll(`.marginal-top path`).length
    expect(count(merged)).toBeLessThan(count(per))
  })

  test(`per_series: false merged histogram includes values from every series`, async () => {
    const root = await mount_scatter({
      series: [
        { x: [0.5, 1], y: [1, 1], point_style: { fill: `steelblue` } },
        { x: [9, 9.5], y: [1, 1], point_style: { fill: `orangered` } },
      ],
      x_axis: { range: [0, 10] },
      y_axis: { range: [0, 2] },
      marginals: { top: { type: `histogram`, bins: 10, per_series: false } },
    })
    const hit = query(root, `.marginal-hit-top`)
    const mid = Number(hit.getAttribute(`x`)) + Number(hit.getAttribute(`width`)) / 2
    const bar_xs = [...root.querySelectorAll(`.marginal-top rect`)].map((rect) =>
      Number(rect.getAttribute(`x`)),
    )
    expect(bar_xs.some((coord_x) => coord_x < mid)).toBe(true)
    expect(bar_xs.some((coord_x) => coord_x > mid)).toBe(true)
  })

  test(`value_range pins the marginal value axis`, async () => {
    const max_height = (root: HTMLElement) =>
      Math.max(
        0,
        ...Array.from(root.querySelectorAll(`.marginal-top rect`), (rect) =>
          Number(rect.getAttribute(`height`)),
        ),
      )
    const auto = await mount_scatter({ marginals: { top: { type: `histogram`, size: 80 } } })
    // a value_range far above the bin counts squashes the bars
    const pinned = await mount_scatter({
      marginals: { top: { type: `histogram`, size: 80, value_range: [0, 1000] } },
    })
    expect(max_height(pinned)).toBeLessThan(max_height(auto))
  })

  test(`reduce wins over data and its returned curve kind is rendered`, async () => {
    const root = await mount_scatter({
      marginals: {
        top: {
          type: `histogram`, // would render bars; reduce overrides with a rug curve
          data: [50, 60, 70],
          reduce: () => ({ kind: `rug`, positions: [2, 4, 6] }),
        },
      },
    })
    // one rug path carrying a segment per position, not the histogram's bars
    expect(
      root.querySelector(`.marginal-top path`)?.getAttribute(`d`)?.match(/M/g),
    ).toHaveLength(3)
    expect(root.querySelectorAll(`.marginal-top rect`)).toHaveLength(0)
    // value-axis is keyed on the actual curve kind, so a rug-returning reduce gets none
    expect(root.querySelector(`.marginal-axis-top`)).toBeNull()
  })

  // a point that's finite in data space but scales to a non-finite pixel (pos 0 on a log axis)
  // must be dropped so the rendered path has no NaN/Infinity coords
  test(`line marginal drops points that scale to non-finite pixels`, async () => {
    const root = await mount_scatter({
      x_axis: { scale_type: `log`, range: [1, 100] },
      marginals: {
        top: {
          type: `kde`,
          reduce: () => ({
            kind: `line`,
            points: [
              { pos: 0, value: 1 },
              { pos: 10, value: 1 },
              { pos: 50, value: 1 },
            ],
            max: 1,
          }),
        },
      },
    })
    const paths = [...root.querySelectorAll(`.marginal-top path`)]
    expect(paths.length).toBeGreaterThan(0)
    for (const path of paths) {
      expect(path.getAttribute(`d`) ?? ``).not.toMatch(/NaN|Infinity/)
    }
  })

  test(`a marginal only summarizes series on the axis it binds to`, async () => {
    const x2_only = [{ ...scatter_series, x_axis: `x2` as const }]
    // default top binds x1: no x1 series -> no bars
    const x1_top = await mount_scatter({ series: x2_only, marginals: { top: `histogram` } })
    expect(x1_top.querySelectorAll(`.marginal-top rect`)).toHaveLength(0)
    // binding the top marginal to x2 picks up the x2 series
    const x2_top = await mount_scatter({
      series: x2_only,
      marginals: { top: { type: `histogram`, axis: `x2` } },
    })
    expect(x2_top.querySelectorAll(`.marginal-top rect`).length).toBeGreaterThan(0)
  })

  // the marginal binds to the value axis, so its default side follows orientation: BarPlot's
  // Pareto sits top (vertical) / right (horizontal); BoxPlot transposes the other way
  test.each([
    {
      name: `BarPlot`,
      sides: [`top`, `right`] as const, // [vertical default, horizontal]
      mount: (orientation?: `horizontal`) =>
        mount_bar({
          series: [{ x: [`A`, `B`, `C`, `D`], y: [10, 5, 3, 2], color: `slateblue` }],
          orientation,
          marginals: true,
        }),
    },
    {
      name: `BoxPlot`,
      sides: [`right`, `top`] as const,
      mount: (orientation?: `horizontal`) =>
        mount_box({
          series: [
            { y: [1, 2, 2, 3, 3, 3, 4, 4, 5], label: `A` },
            { y: [2, 3, 3, 4, 4, 5, 5, 6], label: `B` },
          ],
          orientation,
          marginals: true,
        }),
    },
  ])(`$name marginal side follows orientation`, async ({ sides: [vside, hside], mount }) => {
    const vertical = await mount()
    expect(vertical.querySelector(`.marginal-${vside}`)).not.toBeNull()
    expect(vertical.querySelector(`.marginal-${hside}`)).toBeNull()
    const horizontal = await mount(`horizontal`)
    expect(horizontal.querySelector(`.marginal-${hside}`)).not.toBeNull()
    expect(horizontal.querySelector(`.marginal-${vside}`)).toBeNull()
  })

  // magnitude weights keep the CDF monotonic even when bars are negative (signed weights zigzag)
  test(`BarPlot CDF marginal stays monotonic with negative bars`, async () => {
    const root = await mount_bar({
      series: [{ x: [`A`, `B`, `C`, `D`], y: [10, -8, 6, -4], color: `slateblue` }],
      marginals: { top: { type: `cdf`, curve: `linear` } },
    })
    const line_path = query(root, `.marginal-top path[fill="none"]`)
    const nums = (line_path.getAttribute(`d`) ?? ``).match(/-?\d+\.?\d*/g)?.map(Number) ?? []
    const y_values = nums.filter((_, idx) => idx % 2 === 1)
    expect(y_values.length).toBeGreaterThan(2)
    const sorted = y_values.toSorted((val_a, val_b) => val_a - val_b)
    expect([sorted, sorted.toReversed()]).toContainEqual(y_values)
  })
})

describe(`marginal hover tooltips`, () => {
  // happy-dom has no layout: getBoundingClientRect() is all zeros, so clientX/clientY map straight
  // to wrapper px. Pick a coordinate just inside the plot-facing baseline where filled marginals
  // are rendered, not merely inside the transparent hit-rect.
  const hover_strip = async (root: HTMLElement, fraction = 0.5): Promise<Element | null> => {
    const hit = query(root, `.marginal-hit`)
    const { x: coord_x, y: coord_y, width, height } = svg_rect(hit)
    const side = /marginal-hit-(?<side>top|right|bottom|left)/.exec(
      hit.getAttribute(`class`) ?? ``,
    )?.groups?.side
    const bar = side ? root.querySelector(`.marginal-${side} rect`) : null
    const center_x = coord_x + width * fraction
    const center_y = coord_y + height * fraction
    let clientX =
      side === `left` ? coord_x + width - 1 : side === `right` ? coord_x + 1 : center_x
    let clientY =
      side === `top` ? coord_y + height - 1 : side === `bottom` ? coord_y + 1 : center_y
    if (bar) {
      clientX = Number(bar.getAttribute(`x`)) + Number(bar.getAttribute(`width`)) / 2
      clientY = Number(bar.getAttribute(`y`)) + Number(bar.getAttribute(`height`)) / 2
    }
    hit.dispatchEvent(new MouseEvent(`pointermove`, { clientX, clientY, bubbles: true }))
    await tick()
    return root.querySelector(`.plot-tooltip`)
  }

  test(`pointermove only shows a tooltip over a filled strip area`, async () => {
    const root = await mount_scatter({
      marginals: { top: { type: `histogram`, value_range: [0, 1000] } },
    })
    expect(root.querySelector(`.plot-tooltip`)).toBeNull() // none before hover
    // the strip's outer edge sits far above the value_range-squashed bars
    const hit = query(root, `.marginal-hit`)
    const { x: hit_x, y: hit_y, width: hit_width } = svg_rect(hit)
    const [clientX, clientY] = [hit_x + hit_width / 2, hit_y + 1]
    hit.dispatchEvent(new MouseEvent(`pointermove`, { clientX, clientY, bubbles: true }))
    await tick()
    expect(root.querySelector(`.plot-tooltip`)).toBeNull()

    const tooltip = await hover_strip(root)
    expect(tooltip).not.toBeNull()
    expect(tooltip?.textContent).toContain(`range`)
    // tooltip is portaled out of the <svg> (an svg can't host an HTML tooltip) into the wrapper
    expect(tooltip?.closest(`svg`)).toBeNull()
    expect(tooltip?.closest(`.scatter`)).not.toBeNull()

    root
      .querySelector(`.marginal-hit`)
      ?.dispatchEvent(new MouseEvent(`pointerleave`, { bubbles: true }))
    await tick()
    expect(root.querySelector(`.plot-tooltip`)).toBeNull()
  })

  // tooltip:false and custom snippets both opt out of the hit-rect while still drawing the
  // strip; a snippet also replaces the built-in bars
  // so does the host plot's tooltip={false}, which strips inherit
  test.each([
    [`tooltip: false`, { type: `histogram`, tooltip: false }, false, undefined],
    [`a custom snippet`, { type: `histogram`, snippet: marker_snippet }, true, undefined],
    [`the plot's tooltip: false`, { type: `histogram` }, false, false],
  ] as const)(`%s renders the strip but no hit-rect`, async (_desc, top, custom, tooltip) => {
    const build_index = vi.spyOn(marginal_utils, `create_marginal_hit_test`)
    const root = await mount_scatter({ marginals: { top }, tooltip })
    expect(root.querySelector(`.marginal-top .custom-marker`) !== null).toBe(custom)
    expect(root.querySelectorAll(`.marginal-top rect`).length > 0).toBe(!custom)
    expect(root.querySelector(`.marginal-hit`)).toBeNull()
    await resize_element(root, 900, 600)
    expect(build_index).not.toHaveBeenCalled()
  })

  test.each(marginal_utils.MARGINAL_SIDES)(
    `%s CDF hover retains the selected sample after resizing`,
    async (side) => {
      const root = await mount_scatter({ marginals: { [side]: `cdf` } })
      const before = (await hover_strip(root, 0.47))?.textContent
      expect(before).toContain(`CDF:`)
      await resize_element(root, 900, 600)
      trigger_resize_observer(root)
      await tick()
      expect((await hover_strip(root, 0.47))?.textContent).toBe(before)
    },
  )

  test(`BarPlot categorical marginal tooltip shows the category label, not the index`, async () => {
    const root = await mount_bar({
      series: [{ x: [`A`, `B`, `C`, `D`], y: [10, 5, 3, 2], color: `slateblue` }],
      marginals: true, // default top CDF over the categorical x-axis
    })
    const text = (await hover_strip(root))?.textContent ?? ``
    expect(text).toMatch(/pos: [ABCD]/) // a category letter, never "pos: 0"
    expect(text).not.toMatch(/pos: \d/)
  })

  // the position row is labelled with the host axis title of the axis the strip shares (top/bottom
  // share x, left/right share y), falling back to `range` (bars) / `pos` (else) without a title.
  // AXIS_DEFAULTS.format is `` (empty), so the value format must fall back with || (not ??) to the
  // compact `.3~g`, never a raw 16-digit float
  test.each([
    [`top kde without a title -> "pos"`, { marginals: { top: `kde` } }, `pos`],
    [
      `top kde -> x-axis title`,
      { marginals: { top: `kde` }, x_axis: { label: `Error` } },
      `Error`,
    ],
    [
      `right kde -> y-axis title`,
      { marginals: { right: `kde` }, y_axis: { label: `Energy` } },
      `Energy`,
    ],
    [
      `bars without a title -> "range"`,
      { marginals: { top: { type: `histogram` } } },
      `range`,
    ],
    [
      `empty title -> "pos" (|| not ??)`,
      { marginals: { top: `kde` }, x_axis: { label: `` } },
      `pos`,
    ],
  ] as [string, Partial<ComponentProps<typeof ScatterPlot>>, string][])(
    `position row label: %s`,
    async (_desc, props, expected) => {
      const text = (await hover_strip(await mount_scatter(props)))?.textContent ?? ``
      expect(text).toContain(`${expected}: `)
      expect(text).not.toMatch(/\d\.\d{6,}/)
    },
  )

  // axis titles routinely carry markup (e.g. E<sub>hull</sub>); it must render, not show raw tags
  test(`an axis title renders markup and puts its unit after the value`, async () => {
    const root = await mount_scatter({
      x_axis: { label: `E<sub>hull</sub> (eV)` },
      marginals: { top: `kde` },
    })
    await hover_strip(root)
    const tip = root.querySelector(`.plot-tooltip`)
    expect(tip?.querySelector(`sub`)?.textContent).toBe(`hull`) // rendered element
    expect(tip?.textContent).not.toContain(`<sub>`) // no raw tags
    expect(tip?.textContent).toMatch(/Ehull: [\d.]+ eV/)
    expect(tip?.querySelector(`small`)?.textContent).toBe(`eV`)
  })

  // counterpart to the above: the value/category portion (head_value) is NOT @html, so markup in a
  // category renders literally (both categories carry `<b` so whichever is hovered discriminates)
  test(`a category label with markup renders literally, not as HTML`, async () => {
    const root = await mount_bar({
      series: [{ x: [`a<b`, `z<b`], y: [3, 5], color: `slateblue` }],
      marginals: true,
    })
    const tip = await hover_strip(root)
    expect(tip?.querySelector(`b`)).toBeNull() // not parsed into a <b> element
    expect(tip?.textContent).toMatch(/[az]<b/) // the literal category text
  })

  test(`a per-side tooltip snippet overrides the default content`, async () => {
    const tooltip = createRawSnippet(() => ({
      render: () => `<span class="custom-tip">custom marginal tip</span>`,
    }))
    const root = await mount_scatter({ marginals: { top: { type: `kde`, tooltip } } })
    await hover_strip(root)
    expect(root.querySelector(`.plot-tooltip .custom-tip`)?.textContent).toBe(
      `custom marginal tip`,
    )
  })
})

describe(`marginal value-axis`, () => {
  const samples = [1, 2, 2, 3, 3, 3, 4, 4, 5]
  const hist_series = [{ values: samples, label: `vals` }]

  const tick_labels = (axis: Element | null): string[] =>
    [...(axis?.querySelectorAll(`text:not(.marginal-axis-title)`) ?? [])].map(
      (node) => node.textContent ?? ``,
    )

  // same setup, so content (title/ticks/line) and geometry (spine/label placement/title rotation)
  // of the default top CDF value-axis are asserted together
  test(`Histogram default top CDF value-axis: title, percent ticks, and x-strip geometry`, async () => {
    const root = await mount_histogram({ series: hist_series, marginals: true })
    expect(root.querySelectorAll(`.marginal-top path`).length).toBeGreaterThan(0) // cdf line
    const axis = query(root, `.marginal-axis-top`)
    expect(axis.querySelector(`.marginal-axis-title`)?.textContent).toBe(`CDF`)
    // CDF domain is [0,1] -> nice ticks [0,0.5,1] as percentages; the baseline 0% tick is dropped
    // (it would overlap the host plot's top y-tick), leaving 50% and 100%
    expect(tick_labels(axis)).toStrictEqual(expect.arrayContaining([`50%`, `100%`]))
    expect(tick_labels(axis)).not.toContain(`0%`)
    // geometry: vertical spine (x1 === x2), tick labels OUTSIDE it (to its left, like a y-axis),
    // and a title rotated -90 (reads bottom-to-top)
    const spine_x = Number(axis.querySelector(`line`)?.getAttribute(`x1`))
    expect(axis.querySelector(`line`)?.getAttribute(`x2`)).toBe(String(spine_x))
    const tick_el = axis.querySelector(`text:not(.marginal-axis-title)`)
    expect(Number(tick_el?.getAttribute(`x`))).toBeLessThan(spine_x)
    expect(axis.querySelector(`.marginal-axis-title`)?.getAttribute(`transform`)).toContain(
      `rotate(-90`,
    )
  })

  // an explicit label overrides the auto (normalize-driven) title
  test.each([
    [{ type: `histogram`, normalize: `probability` }, `probability`],
    [{ type: `cdf`, label: `Cumulative` }, `Cumulative`],
  ] as [MarginalSideInput, string][])(
    `%j sets title %s and percent ticks`,
    async (top, title) => {
      const root = await mount_histogram({ series: hist_series, marginals: { top } })
      const axis = root.querySelector(`.marginal-axis-top`)
      expect(axis?.querySelector(`.marginal-axis-title`)?.textContent).toBe(title)
      expect(tick_labels(axis).some((text) => text.endsWith(`%`))).toBe(true)
    },
  )

  test(`value_range pins the value-axis tick labels`, async () => {
    const root = await mount_histogram({
      series: hist_series,
      marginals: { top: { type: `histogram`, value_range: [0, 1000] } },
    })
    // count format is .3~s, so d3 ticks [0,500,1000] -> "0","500","1k"; the baseline 0 tick is
    // dropped (avoids overlapping the host plot's top y-tick), leaving "500" and "1k"
    expect(tick_labels(root.querySelector(`.marginal-axis-top`))).toStrictEqual(
      expect.arrayContaining([`500`, `1k`]),
    )
  })

  test(`kde strips mirror the host axes: tick marks, titles on the host titles`, async () => {
    // host y labels (1,000s) wider than the x density's (0-2 over a unit range), so the strip's
    // title has room to sit on the host's
    const root = await mount_scatter({
      series: [{ x: [0.1, 0.3, 0.5, 0.6, 0.9], y: [1000, 2500, 3000, 4000, 5000] }],
      x_axis: { label: `Actual` },
      y_axis: { label: `Predicted` },
      marginals: { top: { type: `kde` }, right: { type: `kde` } },
    })
    // a host title's center: its <text> anchor point
    const host_title = (side: string, attr: string) =>
      Number(query(root, `text.${side}-label`).getAttribute(attr))
    for (const [side, attr, host_side] of [
      [`top`, `x`, `y`],
      [`right`, `y`, `x`],
    ]) {
      const axis = query(root, `.marginal-axis-${side}`)
      const title = query(axis, `.marginal-axis-title`)
      expect(title.textContent).toBe(`density`)
      expect(Number(title.getAttribute(attr))).toBe(host_title(host_side, attr))
      // spine, then one 5px tick mark per label
      const [spine, ...marks] = axis.querySelectorAll(`line`)
      expect(marks).toHaveLength(tick_labels(axis).length)
      expect(marks.length).toBeGreaterThan(0)
      const horizontal = side === `right`
      expect(spine.getAttribute(horizontal ? `y2` : `x2`)).toBe(
        spine.getAttribute(horizontal ? `y1` : `x1`),
      )
      const [from, to] = horizontal ? [`y1`, `y2`] : [`x1`, `x2`]
      const length = (mark: Element) =>
        Math.abs(Number(mark.getAttribute(to)) - Number(mark.getAttribute(from)))
      expect([...marks].map(length)).toStrictEqual([...marks].map(() => 5))
    }
  })

  // rug has no value and value_axis:false opts out; empty data gives a degenerate [0,0] domain
  // unless a value_range pins the scale. The strip itself always renders
  test.each([
    [`value_axis: false`, samples, { type: `cdf`, value_axis: false }, false],
    [`rug type`, samples, { type: `rug` }, false],
    [`empty data`, [], { type: `histogram` }, false],
    [`value_range with empty data`, [], { type: `histogram`, value_range: [0, 100] }, true],
  ] as [string, number[], MarginalSideInput, boolean][])(
    `%s renders the strip, value-axis per config`,
    async (_desc, values, top, present) => {
      const root = await mount_histogram({
        series: [{ values, label: `vals` }],
        marginals: { top },
      })
      expect(root.querySelector(`.marginal-top`)).not.toBeNull()
      expect(root.querySelector(`.marginal-axis-top`) !== null).toBe(present)
    },
  )
})
