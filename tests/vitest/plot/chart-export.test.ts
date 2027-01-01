import {
  chart_export_filename,
  csv_source,
  error_columns,
  table_sources,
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
    expect(header).toStrictEqual([`series`, `x`, `y`])
    expect(rows).toStrictEqual([
      [`A`, 1, 10],
      [`A`, 2, 20],
      [`Series 2`, 3, 30],
      [`EF & co`, 4, 40],
    ])
  })

  test(`extra channels become columns, absent ones null`, () => {
    const { header, rows } = series_to_csv_rows([
      {
        label: `A`,
        x: [1, 3],
        y: [2, 0],
        extras: { color_value: [7], alpha: new Float32Array([0, 0.5]) },
      },
      { label: `B`, x: [3], y: [4] },
    ])
    expect(header).toStrictEqual([`series`, `x`, `y`, `alpha`, `color_value`])
    expect(rows).toStrictEqual([
      [`A`, 1, 2, 0, 7],
      [`A`, 3, 0, 0.5, null],
      [`B`, 3, 4, null, null],
    ])
  })

  test.each([`x`, `y`] as const)(`keeps asymmetric %s errors aligned across gaps`, (axis) => {
    const extras = error_columns(axis, 2, (idx) => (idx === 0 ? undefined : [0, 3]))
    const { header, rows } = series_to_csv_rows([{ x: [1, 2], y: [3, 4], extras }])
    expect(header.slice(3)).toStrictEqual([`${axis}_error_lower`, `${axis}_error_upper`])
    expect(rows.map((row) => row.slice(3))).toStrictEqual([
      [null, null],
      [0, 3],
    ])
    expect(error_columns(axis, 2, null)).toStrictEqual({})
  })

  // Ragged x/y would otherwise emit undefined cells for the overhang
  test(`ragged series stop at the shorter of x and y`, () => {
    const { rows } = series_to_csv_rows([{ label: `A`, x: [1, 2, 3], y: [10] }])
    expect(rows).toStrictEqual([[`A`, 1, 10]])
  })
})

test(`chart_export_filename slugs the title and axis labels; csv_source builds lazily`, () => {
  const frame = { title_config: { text: `My Chart` }, axes: { x: { label: `E (eV)` }, y: {} } }
  expect(chart_export_filename(frame)).toBe(`My-chart-E-eV`) // 2-letter words read as element symbols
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

test(`table_sources gives one table as CSV and as JSON records without empty cells`, () => {
  const { csv, json } = table_sources(() => ({
    header: [`series`, `x`, `err`, `__proto__`],
    rows: [
      [`a`, 0, 0.5, false],
      [`b`, 1, null, undefined],
      [`c`, 2, undefined, null],
    ],
  }))
  expect(csv({ png_dpi: 144 })).toBe(`series,x,err,__proto__\na,0,0.5,false\nb,1,,\nc,2,,`)
  const records = json({ png_dpi: 144 })
  if (typeof records !== `string`) throw new TypeError(`JSON is text`)
  // a real 0 stays, null and undefined cells are left out
  expect(JSON.parse(records)).toStrictEqual([
    { series: `a`, x: 0, err: 0.5, [`__proto__`]: false },
    { series: `b`, x: 1 },
    { series: `c`, x: 2 },
  ])
})
