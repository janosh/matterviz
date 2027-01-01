import {
  build_legend_items,
  extract_series_color,
  series_text,
} from '#lib/plot/core/data-transform.ts'
import type { DataSeries } from '#lib/plot/core/types.ts'
import { DEFAULTS } from '#lib/settings.ts'
import { describe, expect, test } from 'vite-plus/test'

describe(`data-transform utility functions`, () => {
  test.each([
    [`A<sub>2</sub>B &amp; C`, 0, `A2B & C`],
    [undefined, 2, `Series 3`],
    [null, 0, `Series 1`],
    [``, 1, `Series 2`],
  ])(`series_text(%j, %i) is %j`, (label, series_idx, expected) => {
    expect(series_text(label, series_idx)).toBe(expected)
  })

  describe(`extract_series_color`, () => {
    const fallback = DEFAULTS.scatter.point.color
    // oxfmt-ignore
    test.each([
      [`extracts color from line_style.color`, { line_style: { color: `red` } }, `red`],
      [`extracts color from point_style.fill when no line_style`, { point_style: { fill: `blue` } }, `blue`],
      [`extracts color from first point_style when array`, { point_style: [{ fill: `green` }, { fill: `yellow` }] }, `green`],
      [`line_style.color takes precedence over point_style.fill`, { line_style: { color: `red` }, point_style: { fill: `blue` } }, `red`],
      [`returns default color when no styles defined`, {}, fallback],
      [`returns default color when styles exist but no color`, { line_style: { width: 2 }, point_style: { radius: 5 } }, fallback],
      [`handles empty point_style array`, { point_style: [] }, fallback],
    ])(`%s`, (_name, styles, expected) => {
      const series: DataSeries = { x: [1, 2, 3], y: [1, 2, 3], ...styles }
      expect(extract_series_color(series)).toBe(expected)
    })

    test(`stops at the first visible style, skipping sparse and hollow markers`, () => {
      const point_style = Array<{ fill: string }>(4)
      point_style[1] = { fill: `none` }
      point_style[2] = { fill: `blue` }
      Object.defineProperty(point_style, 3, {
        get: () => {
          throw new Error(`unneeded style`)
        },
      })
      expect(extract_series_color({ point_style })).toBe(`blue`)
      expect(extract_series_color({ point_style: point_style.slice(0, 2) })).toBe(`none`)
    })

    test.each([undefined, null, {}])(`a custom fallback colors %o`, (series) => {
      expect(extract_series_color(series, `orange`)).toBe(`orange`)
    })
  })

  describe(`build_legend_items`, () => {
    const legend_item = (
      series_idx: number,
      label: string,
      symbol_color: string,
      options: { visible?: boolean; legend_group?: string; symbol_type?: string } = {},
    ) => ({
      series_idx,
      label,
      visible: options.visible ?? true,
      legend_group: options.legend_group,
      display_style: {
        symbol_type: options.symbol_type ?? DEFAULTS.scatter.symbol_type,
        symbol_color,
      },
    })
    // Every chart gets the same envelope: generated label fallback, visible default,
    // legend_group passthrough.
    test.each([
      {
        name: `falls back to generated labels and visible=true`,
        series: [
          { x: [1, 2], y: [1, 2], point_style: { fill: `red` } },
          { x: [3, 4], y: [3, 4], line_style: { color: `blue` } },
          { x: [5, 6], y: [5, 6] },
        ],
        expected: [
          legend_item(0, `Series 1`, `red`),
          legend_item(1, `Series 2`, `blue`),
          legend_item(2, `Series 3`, DEFAULTS.scatter.point.color),
        ],
      },
      {
        name: `keeps explicit labels, visibility and groups`,
        series: [
          {
            x: [1, 2],
            y: [1, 2],
            label: `Custom`,
            visible: false,
            legend_group: `A`,
            point_style: { fill: `green` },
          },
          { x: [3, 4], y: [3, 4], label: `Another`, point_style: { fill: `purple` } },
        ],
        expected: [
          legend_item(0, `Custom`, `green`, { visible: false, legend_group: `A` }),
          legend_item(1, `Another`, `purple`),
        ],
      },
      { name: `handles empty series array`, series: [], expected: [] },
    ])(`$name`, ({ series, expected }) => {
      const swatch = (srs: DataSeries) => ({
        symbol_type: DEFAULTS.scatter.symbol_type,
        symbol_color: extract_series_color(srs),
      })
      expect(build_legend_items(series, swatch)).toStrictEqual(expected)
    })

    test(`honors a chart-specific generated label and swatch`, () => {
      expect(
        build_legend_items(
          [
            { x: [1], y: [1] },
            { x: [2], y: [2], label: `Named` },
          ],
          (_srs, idx) => ({ symbol_type: `Square` as const, symbol_color: `c${idx}` }),
          { default_label: (idx) => `Box ${idx + 1}` },
        ),
      ).toStrictEqual([
        legend_item(0, `Box 1`, `c0`, { symbol_type: `Square` }),
        legend_item(1, `Named`, `c1`, { symbol_type: `Square` }),
      ])
    })
  })
})
