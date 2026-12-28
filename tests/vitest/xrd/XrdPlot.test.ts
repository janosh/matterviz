import XrdPlot from '#lib/xrd/XrdPlot.svelte'
// static so loading the demo page (and the structures it ships) is not billed to the test timeout
import Page from '#root/src/routes/(demos)/structure/xrd/+page.svelte'
import { PLOT_COLORS } from '#lib/colors/index.ts'
import type { Matrix3x3 } from '#lib/math.ts'
import type { Hkl, XrdPattern, XrdPeak } from '#lib/xrd/index.ts'
import * as xrd from '#lib/xrd/index.ts'
import * as xrd_compute from '#lib/xrd/async-compute.svelte.ts'
import { type ComponentProps, createRawSnippet, flushSync, mount, tick, unmount } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import {
  type_into,
  bind_props,
  clip_rect,
  create_drop_event,
  drag,
  expect_plot_controls,
  plot_svg,
  query,
  reset_section,
  resize_element,
  set_select,
} from '../setup.ts'
import {
  BAD_ROW_CIF,
  gzip_bytes,
  init_moyo_for_tests,
  make_molecule,
  make_rocksalt,
} from '../test-fixtures.ts'
import XrdPlotHarness from './XrdPlotHarness.svelte'
import { trigger_intersection } from '../environment.ts'

const pattern: XrdPattern = {
  x: [10, 20, 30, 40, 50],
  y: [100, 200, 150, 300, 120],
  hkls: [
    [{ hkl: [1, 0, 0] }],
    [{ hkl: [1, 1, 0] }],
    [{ hkl: [1, 1, 1] }],
    [{ hkl: [2, 0, 0] }],
    [{ hkl: [2, 1, 0] }],
  ],
  d_hkls: [8.9, 6.3, 5.1, 4.5, 4.0],
}

function create_sized_container(): HTMLDivElement {
  const target = document.createElement(`div`)
  target.style.width = `800px`
  target.style.height = `600px`
  document.body.append(target)
  return target
}

// Mock clientWidth/clientHeight and wait for render (tolerates empty states without a plot)
async function wait_for_plot_render(target: HTMLElement): Promise<void> {
  const plot = target.querySelector<HTMLElement>(`.bar-plot, .scatter`)
  if (plot) await resize_element(plot, 800, 600)
  else await tick()
}

type XrdProps = ComponentProps<typeof XrdPlot>

const mount_xrd = async (props: XrdProps): Promise<HTMLDivElement> => {
  const target = create_sized_container()
  mount(XrdPlot, { target, props })
  await wait_for_plot_render(target)
  return target
}

// Broadened profiles are the only long paths; everything shorter is a control icon
const profile_paths = (target: HTMLElement): SVGPathElement[] =>
  [...target.querySelectorAll<SVGPathElement>(`svg path`)].filter(
    (path) => (path.getAttribute(`d`) ?? ``).length > 1000,
  )

const axis_text = (target: HTMLElement, axis: `x` | `y`): string =>
  target.querySelector(`.${axis}-axis .axis-label`)?.textContent ?? ``

const empty: XrdPattern = { x: [], y: [], hkls: [], d_hkls: [] }
const [angle_label, intensity_label] = [`2θ (°)`, `Intensity (arb. units)`]
const all_hkl_labels = [`100 @ 10°`, `110 @ 20°`, `111 @ 30°`, `200 @ 40°`, `210 @ 50°`]

test(`XRD demos defer calculation, reuse cached patterns and display calculation errors`, async () => {
  const compute = vi.spyOn(xrd, `compute_xrd_pattern_async`).mockResolvedValue(pattern)
  // oxfmt-ignore
  const symmetry_rotations: Matrix3x3[] = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]]]
  const analyze = vi.spyOn(xrd, `xrd_symmetry_rotations`).mockResolvedValue(symmetry_rotations)
  const saed = vi
    .spyOn(xrd_compute, `compute_saed_pattern_async`)
    .mockRejectedValue(new Error(`SAED unavailable`))
  const component = mount(Page, { target: document.body })
  try {
    flushSync()
    for (const region of document.querySelectorAll(`.lazy-mount`))
      trigger_intersection(region, false)
    await tick()
    expect(compute).not.toHaveBeenCalled()
    expect(saed).not.toHaveBeenCalled()
    const show = async (label: string) => {
      const region = document.querySelector(`.lazy-mount[aria-label="${label}"]`)
      if (!region) throw new Error(`Missing ${label} demo`)
      trigger_intersection(region, true)
      await tick()
      return region
    }
    expect(analyze).not.toHaveBeenCalled()
    // patterns wait for each structure's async symmetry analysis, then receive its rotations
    const main = await show(`xrd`)
    expect(analyze).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(compute).toHaveBeenCalledOnce())
    // the default source is the Cu Kα1/Kα2 doublet
    expect(compute.mock.calls[0][1]).toEqual({ wavelength: `CuKa`, symmetry_rotations })
    await show(`Overlay multiple structures`)
    await vi.waitFor(() => expect(compute).toHaveBeenCalledTimes(4))
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      `.structure-picker:first-child button`,
    )
    compute.mockRejectedValueOnce(new Error(`XRD unavailable`))
    buttons[4].click()
    await vi.waitFor(() =>
      expect(main.textContent).toContain(`Compute error: XRD unavailable`),
    )
    buttons[0].click()
    await tick()
    expect(main.textContent).not.toContain(`Compute error`)
    expect(compute).toHaveBeenCalledTimes(5)
    const analyses = analyze.mock.calls.length
    await show(`X-ray vs neutron vs electron`)
    await vi.waitFor(() => expect(compute).toHaveBeenCalledTimes(7))
    // a structure's point group is analyzed once: both probes reuse the selected one's
    expect(analyze).toHaveBeenCalledTimes(analyses)
    const shared = { wavelength: 1.54184, two_theta_range: [0, 90], symmetry_rotations }
    expect(compute.mock.calls.slice(5).map(([, options]) => options)).toEqual(
      [`xray`, `neutron`].map((radiation) => ({ radiation, ...shared })),
    )
    const saed_demo = await show(`Electron diffraction`)
    await vi.waitFor(() => expect(saed_demo.textContent).toContain(`SAED unavailable`))
    expect(saed).toHaveBeenCalledOnce()
    // every edit recomputes at once (no debounce): the worker keeps the page responsive
    const presets = [...document.querySelectorAll<HTMLButtonElement>(`.demo-controls button`)]
    presets.find(({ textContent }) => textContent === `[111]`)?.click()
    await tick()
    const requests = saed.mock.calls.map(
      ([, options, request]) => `${options?.zone_axis?.join(``)} ${request?.signal?.aborted}`,
    )
    expect(requests).toEqual([`001 true`, `111 false`]) // the superseded request is aborted
    // switching the X-ray source recomputes the shown patterns for that source
    const source_select = document.querySelector<HTMLSelectElement>(`.demo-controls select`)
    if (!source_select) throw new Error(`Missing X-ray source select`)
    // Svelte's select binding reads `:checked`, which happy-dom never matches on options, and
    // falls back to the first enabled option: leave only the chosen one enabled meanwhile
    const others = [...source_select.options].filter(({ value }) => value !== `CuKa1`)
    for (const option of others) option.disabled = true
    source_select.dispatchEvent(new Event(`change`, { bubbles: true }))
    for (const option of others) option.disabled = false
    await vi.waitFor(() =>
      expect(compute.mock.calls.some(([, options]) => options?.wavelength === `CuKa1`)).toBe(
        true,
      ),
    )
  } finally {
    await unmount(component)
    compute.mockRestore()
    analyze.mockRestore()
    saed.mockRestore()
  }
})

describe(`XrdPlot`, () => {
  test.each([
    [`basic`, { patterns: pattern }],
    [`empty`, { patterns: { x: [], y: [] } }],
    [`mixed empty and valid`, { patterns: { Empty: { pattern: empty }, Valid: { pattern } } }],
    [`all empty patterns`, { patterns: { A: { pattern: empty }, B: { pattern: empty } } }],
  ] as [string, XrdProps][])(`renders %s without Infinity/NaN in DOM`, async (desc, props) => {
    const target = await mount_xrd(props)
    const text = target.textContent ?? ``
    expect(text).not.toContain(`Infinity`)
    expect(text).not.toContain(`NaN`)
    // An all-empty [Infinity, 0] domain suppresses ticks instead of using [0, 90].
    if (desc === `all empty patterns`) {
      expect(target.querySelectorAll(`.x-axis .tick`).length).toBeGreaterThan(0)
    }
  })

  test.each([
    [`stick`, false],
    [`broadened`, true],
  ] as const)(`%s view forwards flat control props`, async (_view, broadening_enabled) => {
    expect.hasAssertions()
    const controls_state = { controls_open: true }
    const target = await mount_xrd(
      bind_props(
        {
          patterns: pattern,
          broadening_enabled,
          show_controls: true,
          controls_toggle_props: { 'data-testid': `direct-toggle` },
          controls_pane_props: { 'data-testid': `direct-pane`, style: `min-width: 20rem` },
        },
        controls_state,
      ),
    )
    expect(
      target.querySelector(`[data-testid="direct-pane"]`)?.getAttribute(`style`),
    ).toContain(`min-width: 20rem`)
    await expect_plot_controls(target, controls_state, `direct`)
  })

  // `swapped` marks the horizontal layout, where the 2θ and intensity axes trade places
  const custom_labels = {
    x_axis: { label: `Custom 2θ` },
    y_axis: { label: `Custom Intensity` },
  }
  // oxfmt-ignore
  test.each([
    [`compact`, { hkl_format: `compact`, annotate_peaks: 3 }, all_hkl_labels.slice(1, 4), false],
    [`full`, { hkl_format: `full`, annotate_peaks: 3 },
      [`(1, 1, 0) @ 20°`, `(1, 1, 1) @ 30°`, `(2, 0, 0) @ 40°`], false],
    // x_axis/y_axis name the 2θ/intensity axes, so custom labels follow them across the swap
    [`vertical custom`, { orientation: `vertical`, ...custom_labels }, all_hkl_labels, false],
    [`horizontal custom`, { orientation: `horizontal`, ...custom_labels }, all_hkl_labels, true],
  ] as [string, Omit<XrdProps, `patterns`>, string[], boolean][])(
    `format/orientation=%s`,
    async (_param, props, expected_labels, swapped) => {
      const target = await mount_xrd({ patterns: pattern, ...props })

      const bar_label_text = Array.from(target.querySelectorAll(`.bar-label`)).map(
        (element) => element.textContent?.trim() ?? ``,
      )
      expect(bar_label_text).toEqual(expected_labels)
      const angle_title = props.x_axis?.label ?? angle_label
      const intensity_title = props.y_axis?.label ?? intensity_label
      expect(axis_text(target, `x`)).toContain(swapped ? intensity_title : angle_title)
      expect(axis_text(target, `y`)).toContain(swapped ? angle_title : intensity_title)
      expect(target.querySelectorAll(`.bar-series`)).toHaveLength(1)
    },
  )

  // A fractional annotate_peaks is a fraction of each pattern's own maximum, as top-k counts
  // each pattern's own peaks: the weak pattern (max 30 of the shared 300) keeps its labels.
  // Labels compete across shown patterns though: a weak peak at a strong one's angle loses its
  // label, unless the legend hides the strong pattern.
  test.each([
    [
      `offset peaks`,
      5,
      [],
      [
        [`110`, `200`],
        [`110`, `200`],
      ],
    ],
    [`coinciding peaks`, 0, [], [[`110`, `200`], []]],
    [`coinciding peaks, strong hidden`, 0, [0], [[`110`, `200`]]], // hidden: not rendered
  ])(
    `fractional annotate_peaks per pattern, %s`,
    async (_desc, x_shift, hidden_series, expected) => {
      const weak = {
        ...pattern,
        x: pattern.x.map((val) => val + x_shift),
        y: pattern.y.map((val) => val / 10),
      }
      const target = await mount_xrd({
        patterns: { Strong: { pattern }, Weak: { pattern: weak } },
        annotate_peaks: 0.6,
        show_angles: false,
        hidden_series,
      })
      const labels = [...target.querySelectorAll(`.bar-series`)].map((series) =>
        [...series.querySelectorAll(`.bar-label`)].map((label) => label.textContent?.trim()),
      )
      // y >= 0.6 * max: 200 and 300 of [100, 200, 150, 300, 120], in either pattern
      expect(labels).toEqual(expected)
    },
  )

  // Regression: the overbar must go on every digit of a multi-digit negative index
  // (-10 → 1̄0̄), not just the last one (10̄), which is what a naive prefix would produce.
  test(`overbar notation on multi-digit negative indices`, async () => {
    const target = await mount_xrd({
      patterns: {
        x: [15, 25, 35],
        y: [100, 200, 150],
        hkls: [[{ hkl: [-1, 0, 0] }], [{ hkl: [-10, 2, -3] }], [{ hkl: [1, -12, 0] }]],
        d_hkls: [5.9, 3.6, 2.8],
      },
      hkl_format: `compact`,
      annotate_peaks: 3,
      show_angles: false,
    })

    const text_content = target.textContent || ``
    const bar = `\u0305`
    expect(text_content).toContain(`1${bar}00`) // [-1, 0, 0]
    expect(text_content).toContain(`1${bar}0${bar}2`) // [-10, 2, -3]
    expect(text_content).not.toContain(`10${bar}2`) // the naive last-digit-only form
    expect(text_content).toContain(`1${bar}2${bar}0`) // [1, -12, 0]
  })

  test(`patterns that come after none get their own range`, async () => {
    const target = create_sized_container()
    const harness = mount(XrdPlotHarness, {
      target,
      props: { patterns: { x: [10, 20], y: [100, 60] } },
    })
    await wait_for_plot_render(target)
    expect(query(target, `.x-axis`).textContent).toContain(`10`)
    harness.set_patterns(undefined)
    flushSync()
    harness.set_patterns({ x: [150, 160], y: [100, 60] })
    await wait_for_plot_render(target)
    expect(query(target, `.x-axis`).textContent).toContain(`150`)
  })

  test(`updates axis titles when orientation changes after mount`, async () => {
    const target = create_sized_container()
    mount(XrdPlotHarness, { target, props: { patterns: pattern } })
    await wait_for_plot_render(target)
    expect(axis_text(target, `x`)).toContain(angle_label)
    expect(axis_text(target, `y`)).toContain(intensity_label)

    target.querySelector<HTMLButtonElement>(`.change-xrd-orientation`)?.click()
    await wait_for_plot_render(target)
    expect(axis_text(target, `x`)).toContain(intensity_label)
    expect(axis_text(target, `y`)).toContain(angle_label)
  })

  // [desc, 2θ values, x-axis tick text that must appear, tick text that must not, x_axis]
  test.each([
    // starts at 0, ends at 40-49
    [`at 0 for data from below 10°`, [5, 20, 42.7], [`0`, /4[0-9]/], []],
    // starts at floor(44)=44, ends at ceil(48)=48, and shows no lower values
    [`at the data min above 10°`, [44, 45, 48], [`44`, `48`], [`0`, `10`, `20`, `30`]],
    // a range the caller sets wins over the one fitted to the data, an unset one doesn't
    [`at the caller's x_axis.range`, [44, 45, 48], [`20`, `60`], [`44`], { range: [20, 60] }],
    [
      `at 0 without an x_axis.range`,
      [5, 20, 42.7],
      [/^0/],
      [],
      { label: ``, range: undefined },
    ],
  ] as [string, number[], (string | RegExp)[], string[], XrdProps[`x_axis`]?][])(
    `angle axis starts %s`,
    async (_desc, angles, expects, not_expects, x_axis) => {
      const target = await mount_xrd({ patterns: { x: angles, y: [100, 200, 150] }, x_axis })
      const text = target.querySelector(`.x-axis`)?.textContent ?? ``
      for (const expected of expects) expect(text).toMatch(expected)
      for (const not_val of not_expects) expect(text).not.toContain(not_val)
    },
  )

  // The 5 tallest peaks all sit in the 45.8x cluster, so overlap filtering leaves only its
  // tallest label. A Kα2 echo (peak_lines 1) repeats its Kα1 hkl nearby and is never labelled,
  // even where it would outrank a weaker Kα1 peak (the 21.5° echo vs 110).
  // oxfmt-ignore
  test.each([
    [`overlapping labels keep only the tallest`, { x: [10, 45.8, 45.81, 45.82, 45.83, 45.84, 60], y: [10, 80, 85, 100, 90, 75, 20] }, 5, null, [`45.82°`]],
    [`doublet patterns label only main-line peaks`, { x: [20, 21.5, 50, 51.5], y: [100, 50, 40, 20], peak_lines: [0, 1, 0, 1],
      hkls: [[1, 0, 0], [1, 0, 0], [1, 1, 0], [1, 1, 0]].map((hkl) => [{ hkl: hkl as Hkl }]) }, 2, `compact`, [`100 @ 20°`, `110 @ 50°`]],
  ] as [string, XrdPattern, number, XrdProps[`hkl_format`], string[]][])(`%s`, async (_desc, patterns, annotate_peaks, hkl_format, expected) => {
    const target = await mount_xrd({ patterns, annotate_peaks, hkl_format, show_angles: true })
    const labels = [...target.querySelectorAll(`.bar-label`)].map((label) => label.textContent?.trim())
    expect(labels.filter(Boolean)).toEqual(expected)
  })

  // Labels are 40-60px wide: at phone width they need more room than the 3% of the range that
  // keeps them apart on a wide plot, and one beside a taller peak would print across it
  test.each([
    [800, undefined, [`20°`, `26°`, `51.5°`, `60°`]],
    [200, undefined, [`20°`, `51.5°`]],
    // a narrower window has room for more of its own
    [200, { x_axis: { range: [15, 30] } }, [`20°`, `26°`]],
    [200, { view: { x: [15, 30], y: [0, 100] } }, [`20°`, `26°`]],
  ] as [number, Partial<XrdProps> | undefined, string[]][])(
    `labels at %ipx with %j keep clear of each other and of taller peaks`,
    async (width, props, expected) => {
      const patterns = { x: [10, 20, 26, 50, 51.5, 60, 90], y: [1, 100, 60, 80, 90, 40, 1] }
      vi.spyOn(HTMLElement.prototype, `clientWidth`, `get`).mockReturnValue(width)
      const target = await mount_xrd({
        patterns,
        annotate_peaks: 5,
        show_angles: true,
        padding: { l: undefined }, // as good as none
        ...props,
      })
      const labels = [...target.querySelectorAll(`.bar-label`)].map((el) =>
        el.textContent?.trim(),
      )
      expect(labels.filter(Boolean)).toEqual(expected)
    },
  )

  // The labels follow a zoom and its reset, also under a one-way `view` that already is the
  // range a reset returns to, and a bound `view` hears of both
  test(`a zoom relabels the peaks and reports the view, and a reset undoes it`, async () => {
    vi.spyOn(HTMLElement.prototype, `clientWidth`, `get`).mockReturnValue(200)
    const patterns = { x: [10, 20, 26, 50, 51.5, 60, 90], y: [1, 100, 60, 80, 90, 40, 1] }
    const base = { patterns, annotate_peaks: 5, show_angles: true }
    const zoom_and_reset = async (target: HTMLElement, on_zoom?: () => void) => {
      const labels = () =>
        [...target.querySelectorAll(`.bar-label`)]
          .map((el) => el.textContent?.trim())
          .filter(Boolean)
      expect(labels()).toEqual([`20°`, `51.5°`])
      const { x, y, width, height } = clip_rect(target)
      await drag(plot_svg(target), {}, [x + width * 0.16, y], [x + width * 0.34, y + height])
      expect(labels()).toEqual([`20°`, `26°`])
      on_zoom?.()
      plot_svg(target).dispatchEvent(new MouseEvent(`dblclick`, { bubbles: true }))
      await tick()
      expect(labels()).toEqual([`20°`, `51.5°`])
    }
    const target = create_sized_container()
    const harness = mount(XrdPlotHarness, { target, props: base })
    await wait_for_plot_render(target)
    const x_view = () => harness.get_view()?.x?.map(Math.round)
    await zoom_and_reset(target, () => expect(x_view()).toEqual([15, 31]))
    expect(x_view()).toEqual([0, 90])
    await zoom_and_reset(await mount_xrd({ ...base, view: harness.get_view() }))
    // an edit of the reported view in place moves the plot too
    harness.edit_x_view([15, 30])
    await tick()
    const x_ticks = [...target.querySelectorAll(`.x-axis .tick text`)].map((el) =>
      Number(el.textContent),
    )
    expect(Math.min(...x_ticks)).toBeGreaterThanOrEqual(15)
    expect(Math.max(...x_ticks)).toBeLessThanOrEqual(30)
    expect(x_view()).toEqual([15, 30])
  })

  // Every reflection of a stick pattern is a peak, so sticks (even without hkls) are never
  // thinned; a profile is a sampled curve, drawn as one line capped at 1000 vertices
  test.each([
    [`sticks`, 1500, 1500, 0, undefined],
    [`profile`, 130_000, 0, 1000, `profile`],
  ] as const)(
    `%s (%i points) renders %i bars and at most %i line vertices`,
    async (_desc, n_points, expected_bars, max_vertices, kind) => {
      const coord_x = Array.from(
        { length: n_points },
        (_, idx) => 5 + (80 * idx) / (n_points - 1),
      )
      const coord_y = Array.from({ length: n_points }, (_, idx) => 1 + (idx % 7))
      const patterns = { x: coord_x, y: coord_y, kind }
      const target = await mount_xrd({ patterns, annotate_peaks: 0 })
      expect(target.querySelectorAll(`path[aria-label^="bar "]`)).toHaveLength(expected_bars)
      const line = target.querySelector(`.line-series polyline`)
      if (max_vertices === 0) expect(line).toBeNull()
      else {
        const n_vertices = (line?.getAttribute(`points`) ?? ``).trim().split(/\s+/).length
        expect(n_vertices).toBeGreaterThan(max_vertices / 2)
        expect(n_vertices).toBeLessThanOrEqual(max_vertices)
      }
    },
  )

  test(`peak_width sets the stick width in degrees`, async () => {
    const bar_width = async (peak_width: number) => {
      const target = await mount_xrd({ patterns: pattern, peak_width, annotate_peaks: 0 })
      const bar = query<SVGPathElement>(target, `path[aria-label^="bar "]`)
      // bar paths start `M<left>,<base>` and trace the top edge rightwards via `H<right>`
      const [left, right] = [/M(?<coord>-?[\d.]+)/, /H(?<coord>-?[\d.]+)/].map((regex) =>
        Number(bar.getAttribute(`d`)?.match(regex)?.groups?.coord),
      )
      return right - left
    }
    const [narrow, wide] = [await bar_width(0.2), await bar_width(0.4)]
    expect(narrow).toBeGreaterThan(0)
    expect(wide / narrow).toBeCloseTo(2, 1)
  })

  test(`hovered_peak and selected_peak report sticks, a pin is labelled and toggles off`, async () => {
    const [on_bar_hover, on_bar_click] = [vi.fn(), vi.fn()]
    // oxfmt-ignore
    const merged_hkls: Hkl[] = [[1, 1, 0], [-1, 1, 0]]
    // oxfmt-ignore
    const merged = { ...pattern, hkls: pattern.hkls?.with(1, merged_hkls.map((hkl) => ({ hkl }))) }
    const target = create_sized_container()
    const harness = mount(XrdPlotHarness, {
      target,
      props: {
        patterns: { First: { pattern }, Second: { pattern: merged } },
        annotate_peaks: 1,
        show_angles: false,
        hover_config: { shared: `y` },
        on_bar_hover,
        on_bar_click,
      },
    })
    await wait_for_plot_render(target)
    const labels = () =>
      [...target.querySelectorAll(`.bar-label`)].map((label) => label.textContent?.trim())
    // the patterns share their peaks' angles, so each angle is labelled once
    expect(labels()).toEqual([`200`])
    // re-queried: swapping the patterns below re-renders the bars
    const fire = (bar_idx: number, type: string) => {
      const bars = target.querySelectorAll(`.bar-series`)[1].querySelectorAll(`path`)
      bars[bar_idx].dispatchEvent(new MouseEvent(type, { bubbles: true }))
    }
    // intensity on the plot scale: 200 of the global maximum 300
    const second_peak: XrdPeak = {
      pattern_idx: 1,
      peak_idx: 1,
      label: `Second`,
      two_theta: 20,
      intensity: (200 / 300) * 100,
      hkls: merged_hkls,
      d_spacing: 6.3,
    }
    fire(1, `mousemove`)
    expect(harness.get_peaks().hovered_peak).toEqual(second_peak)
    // moving within the stick keeps the same object, so hovered_peak readers don't re-run
    const { hovered_peak } = harness.get_peaks()
    fire(1, `mousemove`)
    expect(harness.get_peaks().hovered_peak).toBe(hovered_peak)
    // host handlers still fire alongside the bindings, with both patterns' sticks at the
    // hovered angle under any shared hover
    expect(on_bar_hover).toHaveBeenLastCalledWith(expect.objectContaining({ bar_idx: 1 }))
    const { shared } = on_bar_hover.mock.lastCall?.[0] ?? {}
    expect(shared.points.map((hit: { series_idx: number }) => hit.series_idx)).toEqual([0, 1])
    fire(1, `mouseleave`)
    expect(harness.get_peaks().hovered_peak).toBeNull()

    fire(1, `click`)
    await tick()
    expect(harness.get_peaks().selected_peak).toEqual(second_peak)
    expect(on_bar_click).toHaveBeenCalledOnce()
    expect(labels()).toEqual([`200`, `110, 1̅10`])
    // another stick moves the pin, the pinned one releases it
    fire(0, `click`)
    expect(harness.get_peaks().selected_peak?.hkls).toEqual([[1, 0, 0]])
    fire(0, `click`)
    await tick()
    expect(harness.get_peaks().selected_peak).toBeNull()
    expect(labels()).toEqual([`200`])

    // A pin names a reflection, its indices only locate it: rebuilt patterns keep it (on the
    // rescaled intensity of a taller newcomer), moved or missing peaks drop it, hover alike
    fire(1, `click`)
    const tall = { ...pattern, y: pattern.y.map((val) => val * 2) }
    harness.set_patterns([
      { label: `First`, pattern: { ...pattern } },
      { label: `Second`, pattern: { ...merged } },
      { label: `Tall`, pattern: tall },
    ])
    await tick()
    expect(harness.get_peaks().selected_peak).toEqual({
      ...second_peak,
      intensity: (200 / 600) * 100,
    })
    expect(labels()).toContain(`110, 1̅10`)
    const shifted = { ...merged, x: merged.x.map((val) => val + 5) }
    const swaps: Record<string, { pattern: typeof pattern }>[] = [
      { First: { pattern }, Second: { pattern: shifted } },
      { First: { pattern }, Other: { pattern: merged } },
      { First: { pattern } },
    ]
    for (const swapped of swaps) {
      harness.set_patterns({ First: { pattern }, Second: { pattern: merged } })
      await tick()
      fire(1, `click`)
      fire(1, `mousemove`)
      harness.set_patterns(swapped)
      await tick()
      expect(harness.get_peaks()).toEqual({ hovered_peak: null, selected_peak: null })
    }
  })

  test(`diffraction_planes copies the first three hkls, coloured warm first`, () => {
    // oxfmt-ignore
    const hkls: Hkl[] = [[1, 1, 0], [-1, 1, 0], [0, 1, 1], [1, 0, 1]]
    const planes = xrd.diffraction_planes(hkls)
    const colors = [PLOT_COLORS[1], PLOT_COLORS[2], PLOT_COLORS[4]]
    expect(planes).toEqual(colors.map((color, idx) => ({ hkl: hkls[idx], color })))
    for (const [idx, plane] of planes.entries()) expect(plane.hkl).not.toBe(hkls[idx])
  })

  test(`rendering: multiple patterns with colors`, async () => {
    const target = await mount_xrd({
      patterns: { 'Pattern A': pattern, 'Pattern B': { pattern, color: `#ff0000` } },
    })
    const text_content = target.textContent || ``
    expect(text_content).toContain(`Pattern A`)
    expect(text_content).toContain(`Pattern B`)
    const series = target.querySelectorAll(`.bar-series`)
    expect(series).toHaveLength(2)
    // the per-pattern color override reaches the second series' bars
    expect(series[1].querySelector(`path`)?.getAttribute(`fill`)).toContain(`rgba(255, 0, 0`)
  })

  // Broadening is area-normalized, so an already normalized pattern profiles well under 1 and
  // the old max(1, ...) floor left a y max of 0.01 at 5.92 of the fixed [0, 110] axis
  test(`broadened profile fills the axis whatever the input intensity scale`, async () => {
    const peak_top = async (scale: number) => {
      const target = await mount_xrd({
        patterns: { x: pattern.x, y: pattern.y.map((y_val) => y_val * scale) },
        broadening_enabled: true,
      })
      // path coordinates alternate x, y, so the smallest odd one is the curve top (SVG y
      // grows downward)
      const curve = profile_paths(target)[0]?.getAttribute(`d`)
      if (!curve) throw new Error(`no broadened profile path for scale ${scale}`)
      const y_values = (curve.match(/-?[\d.]+/g) ?? []).filter((_value, idx) => idx % 2 === 1)
      return Math.min(...y_values.map(Number))
    }
    // 100x apart on input, identical once both are scaled to a maximum of 100
    expect(await peak_top(0.0001)).toBeCloseTo(await peak_top(0.01), 6)
  })

  // a lone pattern's profile series is unlabelled, which left an empty line atop its tooltip
  test(`broadened profile tooltip of a single pattern starts with its readout`, async () => {
    const target = await mount_xrd({
      patterns: pattern,
      broadening_enabled: true,
      // hovered/tooltip_point pass through to ScatterPlot but aren't XrdPlot's public props
      hovered: true,
      tooltip_point: { x: 30, y: 50, series_idx: 0, point_idx: 0 },
    } as XrdProps)
    const tooltip_el = query(target, `.plot-tooltip`)
    expect(tooltip_el.innerHTML).toMatch(/^(?:<!---->|\s)*2θ: /)
  })

  // the (1 1 1) peak's 2θ: both patterns are the same, so they read the same there. Shared
  // (undefined: the default) with several patterns; a lone one reads as when hovered alone
  // (its series has no label to list it by), marked by the guide only when asked for
  test.each([
    [`vertical`, undefined, { A: pattern, B: pattern }, true, `2θ: 30 ° A: 50.7 B: 50.7`],
    [`horizontal`, undefined, { A: pattern, B: pattern }, true, `2θ: 30 ° A: 50.7 B: 50.7`],
    [`vertical`, false, { A: pattern, B: pattern }, false, `A 2θ: 30 ° Intensity: 50.7`],
    [`vertical`, undefined, pattern, false, `2θ: 30 ° Intensity: 50.7`],
    [`vertical`, true, pattern, true, `2θ: 30 ° Intensity: 50.7`],
    // a tooltip snippet replacing the profile's keeps its single hover unless asked to share
    [`vertical`, undefined, { A: pattern, B: pattern }, false, `custom: alone`],
    [`vertical`, `y`, { A: pattern, B: pattern }, true, `custom: 2`],
  ] as const)(
    `broadened %s profile tooltip with shared hover %s`,
    async (orientation, shared, patterns, guided, text) => {
      const tooltip = createRawSnippet<[{ shared?: { points: unknown[] } }]>((info) => ({
        render: () => `<span>custom: ${info().shared?.points.length ?? `alone`}</span>`,
      }))
      const [x, y] = orientation === `horizontal` ? [50, 30] : [30, 50]
      const target = await mount_xrd({
        patterns,
        broadening_enabled: true,
        orientation,
        hover_config: { shared },
        ...(text.startsWith(`custom`) && { tooltip }),
        // hovered/tooltip_point pass through to ScatterPlot but aren't XrdPlot's public props
        hovered: true,
        tooltip_point: { x, y, series_idx: 0, point_idx: 1500 },
      } as XrdProps)
      expect(query(target, `.plot-tooltip`).textContent.replaceAll(/\s+/g, ` `).trim()).toBe(
        text,
      )
      const guide = target.querySelector(`.shared-hover line`)
      expect(guide !== null).toBe(guided)
      const along = orientation === `horizontal` ? `y` : `x`
      expect(guide?.getAttribute(`${along}1`)).toBe(guide?.getAttribute(`${along}2`))
    },
  )

  // A profile (measured scan) is never broadened again and gets its own 100 scale, apart
  // from the area-normalized sticks, in either orientation
  test.each([`vertical`, `horizontal`] as const)(
    `broadened %s view passes profiles through and scales sticks and profiles to 100 each`,
    async (orientation) => {
      const scan_x = Array.from({ length: 501 }, (_, idx) => 10 + idx * 0.08)
      const scan: XrdPattern = {
        x: scan_x,
        y: scan_x.map((angle) => 5 + 1e4 * Math.exp(-(((angle - 30) / 0.1) ** 2))),
        kind: `profile`,
      }
      const target = await mount_xrd({
        patterns: [
          { label: `sticks`, pattern },
          { label: `scan`, pattern: scan },
        ],
        broadening_enabled: true,
        orientation,
      })
      const paths = profile_paths(target)
      expect(paths).toHaveLength(2)
      // horizontal plots intensity on x (largest px = top), vertical on y (smallest px = top)
      const horizontal = orientation === `horizontal`
      const tops = paths.map((path) => {
        const coords = (path.getAttribute(`d`)?.match(/-?[\d.]+/g) ?? []).map(Number)
        const values = coords.filter((_value, idx) => idx % 2 === (horizontal ? 0 : 1))
        return horizontal ? Math.max(...values) : Math.min(...values)
      })
      expect(tops[0]).toBeCloseTo(tops[1], 3)
      // the scan keeps its own 501 samples instead of being resampled onto the 0.02° grid
      const n_segments = paths[1].getAttribute(`d`)?.match(/[LC]/g)?.length ?? 0
      expect(n_segments + 1).toBe(501)
      expect(axis_text(target, horizontal ? `y` : `x`)).toContain(angle_label)
      expect(axis_text(target, horizontal ? `x` : `y`)).toContain(intensity_label)
    },
  )

  test(`broadening controls bind one number input per Caglioti parameter, and an invalid FWHM banners instead of blanking`, async () => {
    const target = await mount_xrd({
      patterns: pattern,
      broadening_enabled: true,
      allow_file_drop: true,
      radiation: `neutron`,
      show_controls: true,
      controls_open: true,
    })
    const inputs = Array.from(target.querySelectorAll<HTMLInputElement>(`.param-input`))
    // U, V, W, then the pseudo-Voigt shape factor, each showing its DEFAULT_BROADENING value
    expect(inputs.map((input) => input.value)).toEqual([`0.04`, `-0.02`, `0.02`, `0.5`])
    // U and W are floored at 0 (a negative FWHM² radicand throws), V is legitimately
    // negative, and only eta is bounded above since outside [0, 1] it is not a pseudo-Voigt
    // oxfmt-ignore
    expect(inputs.map((input) => [input.min, input.max])).toEqual([[`0`, ``], [``, ``], [`0`, ``], [`0`, `1`]])

    // V^2 <= 4UW couples all three, so no static `min` keeps the FWHM^2 radicand positive:
    // W at its own allowed minimum throws at 2theta = 10 deg, and the uncaught throw used to
    // blank the whole component
    const set_w = async (value: string) => {
      await type_into(inputs[2], value)
      return [
        target.querySelector(`.status-message.error`)?.textContent ?? ``,
        profile_paths(target).length,
      ] as const
    }
    expect(await set_w(`0`)).toEqual([
      expect.stringMatching(/Caglioti FWHM.*U=0\.04, V=-0\.02, W=0/),
      0,
    ])
    expect(target.querySelector(`.scatter`)).toBeInstanceOf(HTMLElement)
    // and it CLEARS on the next valid W, profile and all - a thrown error could not come back
    expect(await set_w(`0.02`)).toEqual([``, 1])
    for (const section of [`computed patterns`, `broadening`])
      await reset_section(section, target)
    expect(query<HTMLSelectElement>(target, `.toggle select`).value).toBe(`xray`)
    expect(profile_paths(target)).toHaveLength(0)
  })

  test(`children snippet renders and the dragover class toggles`, async () => {
    const target = await mount_xrd({
      patterns: pattern,
      allow_file_drop: true,
      children: createRawSnippet(() => ({
        render: () => `<div class="custom-xrd-child">Custom XRD overlay</div>`,
      })),
    })
    expect(query(target, `.custom-xrd-child`).textContent).toBe(`Custom XRD overlay`)

    const bar_plot = query(target, `.bar-plot`)
    expect(bar_plot.classList.contains(`dragover`)).toBe(false)
    for (const type of [`dragenter`, `dragleave`]) {
      bar_plot.dispatchEvent(create_drop_event([], { type }))
      await tick()
      expect(bar_plot.classList.contains(`dragover`)).toBe(type === `dragenter`)
    }
  })

  test.each([
    [`pattern.xy.gz`, `pattern.xy`, false],
    [`Sample.BRML.gz`, `Sample.BRML`, true],
  ] as const)(
    `file drop %s preserves content and source identity`,
    async (source_filename, logical_filename, binary) => {
      const on_file_drop = vi.fn()
      const target = await mount_xrd({ patterns: [], on_file_drop })
      const content = `10 100\n20 50`
      const file = new File([await gzip_bytes(content)], source_filename)
      query(target, `.xrd-empty-state`).dispatchEvent(create_drop_event(file))
      await vi.waitFor(() =>
        expect(on_file_drop).toHaveBeenCalledWith(
          binary ? expect.any(ArrayBuffer) : content,
          logical_filename,
          { source_filename, file },
        ),
      )
    },
  )

  // Structure files open through open_material (worker parse) and show its warnings; measured
  // data files still parse here
  test(`dropped structure and data files plot, with the structure's parse warnings`, async () => {
    await init_moyo_for_tests() // symmetry-merged reflections of the dropped structure
    const target = await mount_xrd({ patterns: [] })
    query(target, `.xrd-empty-state`).dispatchEvent(
      create_drop_event([
        new File([BAD_ROW_CIF], `si.cif`),
        new File([`10 100\n20 50`], `scan.xy`),
      ]),
    )
    await vi.waitFor(() =>
      expect(document.querySelector(`.status-message.warning`)?.textContent).toMatch(
        /1 parse warning: si\.cif: CIF: skipped 1 atom-site row/,
      ),
    )
    expect(document.body.textContent).toContain(`si.cif`)
    expect(document.body.textContent).toContain(`scan.xy`)
  })

  // Patterns of `structures` land together after the given ones while the container reads
  // aria-busy (static exports wait on it), and a structure that can't diffract is reported
  test(`structures compute patterns, flag busy and report failures`, async () => {
    await init_moyo_for_tests()
    const molecule = make_molecule([[`O`, [0, 0, 0]]])
    const target = await mount_xrd({
      patterns: { given: pattern },
      structures: { NaCl: make_rocksalt(), molecule },
    })
    const container = query(target, `.xrd-plot-container`)
    expect(container.getAttribute(`aria-busy`)).toBe(`true`)
    await vi.waitFor(() => expect(container.getAttribute(`aria-busy`)).toBe(`false`))
    await tick()
    expect(target.textContent).toContain(`NaCl`)
    expect(target.textContent).toContain(`given`)
    expect(query(target, `.status-message.error`).textContent).toMatch(
      /molecule: Cannot compute XRD: structure must have a lattice/,
    )
  })

  // a probe change keeps the old probe's pattern up, flagged busy, until the new one lands:
  // the plot updates in place, never through the empty state (a remount, a blank frame)
  test(`a radiation change recomputes in place, the stale pattern shown meanwhile`, async () => {
    await init_moyo_for_tests()
    const target = await mount_xrd({
      structures: { NaCl: make_rocksalt() },
      wavelength: 1.5,
      show_controls: true,
      controls_open: true,
    })
    const busy = () => target.querySelector(`[aria-busy]`)?.getAttribute(`aria-busy`)
    await vi.waitFor(() => expect(busy()).toBe(`false`))
    await tick()
    const peak_count = () => target.querySelectorAll(`path[role="button"]`).length
    const xray_peaks = peak_count()
    expect(xray_peaks).toBeGreaterThan(0)
    const container = query(target, `.xrd-plot-container`)
    set_select(query<HTMLSelectElement>(target, `.toggle select`), `neutron`)
    expect(busy()).toBe(`true`)
    expect(peak_count()).toBe(xray_peaks)
    expect(target.querySelector(`.xrd-empty-state`)).toBeNull()
    await vi.waitFor(() => expect(busy()).toBe(`false`))
    await tick()
    expect(peak_count()).toBeGreaterThan(0)
    expect(target.querySelector(`.xrd-plot-container`)).toBe(container)
  })

  test(`an empty dropped file is reported, not forwarded`, async () => {
    const on_file_drop = vi.fn()
    const target = await mount_xrd({ patterns: [], on_file_drop })
    query(target, `.xrd-empty-state`).dispatchEvent(
      create_drop_event(new File([``], `empty.xy`)),
    )
    await vi.waitFor(() => expect(target.textContent).toContain(`empty.xy: file is empty`))
    expect(on_file_drop).not.toHaveBeenCalled()
  })

  test.each([
    [{}, `Drag and drop structure files`],
    [{ allow_file_drop: false }, `No XRD data to display`],
    [{ loading: true }, `Reading dropped file…`],
    [{ loading: true, loading_message: `Simulating XRD…` }, `Simulating XRD…`],
  ])(`empty state message %#`, async (props, message) => {
    const target = await mount_xrd({ patterns: [], ...props })
    expect(query(target, `.xrd-empty-state`).textContent).toContain(message)
  })
})
