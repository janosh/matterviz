import BarPlot from '#lib/plot/bar/BarPlot.svelte'
import BoxPlot from '#lib/plot/box/BoxPlot.svelte'
import Histogram from '#lib/plot/histogram/Histogram.svelte'
import ScatterPlot from '#lib/plot/scatter/ScatterPlot.svelte'
import { DEFAULT_PLOT_PADDING } from '#lib/plot/core/layout.ts'
import BinnedScatterPlot from '#lib/plot/scatter/BinnedScatterPlot.svelte'
import { describe, expect, test } from 'vite-plus/test'
import { clip_rect, mock_text_measurement, mount_sized, query } from '../setup.ts'

const title = {
  text: `Measured plot title`,
  subtitle: `Measured subtitle`,
  align: `start`,
} as const
const xy_series = () => [{ x: [0, 1, 2], y: [1, 2, 3] }]
const xy_props = () => ({ series: xy_series() })
const y_series = () => [{ y: [1, 2, 3] }]
const histogram_series = () => [{ values: [1, 2, 3] }]
const shared_props = {
  title,
  padding: { t: 17 },
  x2_axis: { label: `Upper axis`, tick_values: [0, 1, 2], tick_positions: [0, 50, 100] },
}
const hidden_axis_props = {
  x2_axis: { label: `Unused top` },
  y2_axis: { label: `Unused right` },
}
const plot_cases = [
  [`BarPlot`, BarPlot, xy_props, `.bar-plot`],
  [`BoxPlot`, BoxPlot, () => ({ series: y_series() }), `.box-plot`],
  [`Histogram`, Histogram, () => ({ series: histogram_series() }), `.histogram`],
  [`ScatterPlot`, ScatterPlot, xy_props, `.scatter`],
  [`BinnedScatterPlot`, BinnedScatterPlot, xy_props, `.binned-scatter`],
] as const
const hidden_axis_cases = plot_cases.slice(0, -1)

describe(`Cartesian plot titles`, () => {
  test.each(plot_cases)(
    `%s renders a measured title block before its plot area`,
    async (_, component, get_props, selector) => {
      const root = await mount_sized(
        component,
        { ...shared_props, ...get_props() },
        { selector },
      )
      const title_text = query(root, `.plot-title-text`)
      const subtitle_text = query(root, `.plot-subtitle-text`)
      const clip = clip_rect(root)
      expect(title_text.getAttribute(`aria-label`)).toBe(title.text)
      expect(subtitle_text.getAttribute(`aria-label`)).toBe(title.subtitle)
      expect(Number(query(title_text, `tspan`).getAttribute(`x`))).toBe(clip.x)
      expect(Number(query(subtitle_text, `tspan:last-child`).getAttribute(`y`))).toBeLessThan(
        clip.y,
      )
      expect(clip.y).toBeGreaterThan(17)
    },
  )

  // Narrow plots left-align it, clear of the buttons in the corner
  test.each([
    [400, `start`],
    [800, `middle`],
  ])(`a title in a %ipx plot is %s-aligned, above a top marginal`, async (width, anchor) => {
    const props = { ...xy_props(), title: `Title`, marginals: { top: true } }
    const root = await mount_sized(ScatterPlot, props, { selector: `.scatter`, width })
    const text = query(root, `.plot-title-text`)
    expect(text.getAttribute(`text-anchor`)).toBe(anchor)
    // the marginal strip (64px) and its gap (6px) fit between the title and the plot area
    expect(Number(query(text, `tspan`).getAttribute(`y`))).toBeLessThan(clip_rect(root).y - 70)
  })

  test.each(hidden_axis_cases)(
    `%s does not reserve padding for hidden secondary axes`,
    async (_, component, get_props, selector) => {
      const root = await mount_sized(
        component,
        { ...hidden_axis_props, ...get_props() },
        { selector },
      )
      const clip = clip_rect(root)
      expect(root.querySelector(`.x2-axis, .y2-axis`)).toBeNull()
      // every Cartesian plot falls back to the shared DEFAULT_PLOT_PADDING on a side
      // whose axis is hidden, so assert the constants rather than their current values
      expect(clip.y).toBe(DEFAULT_PLOT_PADDING.t)
      expect(400 - clip.x - clip.width).toBe(DEFAULT_PLOT_PADDING.r)
    },
  )

  test(`wrapped horizontal and vertical axis titles preserve sub/sup markup`, async () => {
    mock_text_measurement(7)
    const root = await mount_sized(
      ScatterPlot,
      {
        series: xy_series(),
        x_axis: { label: `Long formation E<sub>hull</sub> relative energy scale` },
        y_axis: { label: `Long squared x<sup>2</sup> response property scale` },
        show_controls: false,
        legend: null,
        point_tween: { duration: 0 },
      },
      { selector: `.scatter`, width: 320, height: 260 },
    )
    const x_label = root.querySelector(`.axis-label.x-label`)
    const y_label = root.querySelector(`.axis-label.y-label`)

    const line_count = (label: Element | null) =>
      [...(label?.children ?? [])].filter((child) => child.tagName.toLowerCase() === `tspan`)
        .length
    expect(line_count(x_label)).toBeGreaterThan(1)
    expect(x_label?.querySelector(`tspan[baseline-shift="sub"]`)?.textContent?.trim()).toBe(
      `hull`,
    )
    expect(line_count(y_label)).toBeGreaterThan(1)
    expect(y_label?.querySelector(`tspan[baseline-shift="super"]`)?.textContent?.trim()).toBe(
      `2`,
    )
    // the chart's accessible name reads the labels' text, not their tags
    expect(root.querySelector(`svg[role="application"]`)?.getAttribute(`aria-label`)).toBe(
      `Long formation Ehull relative energy scale vs Long squared x2 response property scale`,
    )
  })
})
