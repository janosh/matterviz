import {
  chart_export_filename,
  csv_source,
  series_to_csv_rows,
} from '#lib/plot/core/utils/chart-export.ts'
import { describe, expect, test } from 'vite-plus/test'

describe(`series_to_csv_rows`, () => {
  // an HTML label (as legends render it) is named by its text
  test(`emits one row per point, series named in a column`, () => {
    const { header, rows } = series_to_csv_rows([
      { label: `A`, x: [1, 2], y: [10, 20] },
      { x: [3], y: [30] },
      { label: `E<sub>F</sub> &amp; co`, x: [4], y: [40] },
    ])
    expect(header).toEqual([`series`, `x`, `y`])
    expect(rows).toEqual([
      [`A`, 1, 10],
      [`A`, 2, 20],
      [`Series 2`, 3, 30],
      [`EF & co`, 4, 40],
    ])
  })

  test(`extra channels become columns, absent ones null`, () => {
    const { header, rows } = series_to_csv_rows([
      { label: `A`, x: [1], y: [2], extras: { color_value: [7] } },
      { label: `B`, x: [3], y: [4] },
    ])
    expect(header).toEqual([`series`, `x`, `y`, `color_value`])
    expect(rows).toEqual([
      [`A`, 1, 2, 7],
      [`B`, 3, 4, null],
    ])
  })

  // Ragged x/y would otherwise emit undefined cells for the overhang
  test(`ragged series stop at the shorter of x and y`, () => {
    const { rows } = series_to_csv_rows([{ label: `A`, x: [1, 2, 3], y: [10] }])
    expect(rows).toEqual([[`A`, 1, 10]])
  })
})

test(`chart_export_filename slugs the title and axis labels; csv_source builds lazily`, () => {
  const frame = { title_config: { text: `My Chart` }, axes: { x: { label: `E (eV)` }, y: {} } }
  expect(chart_export_filename(frame)).toBe(`My-Chart-E-eV`)
  // never an empty filename
  expect(chart_export_filename({ axes: { x: {}, y: {} } })).toBe(`chart`)
  let built = 0
  const source = csv_source(() => {
    built++
    return { header: [`a`], rows: [[1], [Number.NaN]] }
  })
  expect(built).toBe(0)
  expect(source({ png_dpi: 144 })).toBe(`a\n1\n`)
  expect(built).toBe(1)
})
