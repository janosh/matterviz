// The numbers behind a chart: CSV tables and export filenames (figures go through svelte-widgets/export).

import { type ExportSource, filename_slug, json_source } from 'svelte-widgets/export'
import type { PointError } from '#lib/plot/core/error-bars.ts'
import { series_text } from '#lib/plot/core/data-transform.ts'
import type { ArrayColumn, NumericColumn } from '#lib/plot/core/types.ts'
import { type CsvCell, csv_line } from 'svelte-widgets/format'

// === CSV ===

// Long format (one row per point, series named in a column) rather than wide: series
// can differ in length, sit on different axes and carry different extra channels, none
// of which a shared-x column layout can represent without inventing blanks.
export interface CsvSeries {
  label?: string
  x: ArrayColumn<number | string> // category names for categorical bar charts
  y: NumericColumn
  // Extra per-point channels, emitted as their own columns when any series has them
  extras?: Record<string, ArrayLike<number | null | undefined> | undefined>
}

// Export both error magnitudes in the plotted point order.
export function error_columns(
  axis: `x` | `y`,
  count: number,
  get_error: ((idx: number) => PointError | undefined) | null,
) {
  if (!get_error) return {}
  const lower = Array<number | null>(count)
  const upper = Array<number | null>(count)
  for (let idx = 0; idx < count; idx++) {
    const error = get_error(idx)
    lower[idx] = error?.[0] ?? null
    upper[idx] = error?.[1] ?? null
  }
  return { [`${axis}_error_lower`]: lower, [`${axis}_error_upper`]: upper }
}

export function series_to_csv_rows(series: readonly CsvSeries[]): {
  header: string[]
  rows: CsvCell[][]
} {
  const extra_keys = [
    ...new Set(series.flatMap((srs) => Object.keys(srs.extras ?? {}))),
  ].toSorted()
  const header = [`series`, `x`, `y`, ...extra_keys]
  const rows: CsvCell[][] = []
  series.forEach((srs, series_idx) => {
    const name = series_text(srs.label, series_idx)
    const count = Math.min(srs.x.length, srs.y.length)
    const extras = extra_keys.map((key) => srs.extras?.[key])
    for (let idx = 0; idx < count; idx++) {
      const row = Array<CsvCell>(header.length)
      row[0] = name
      row[1] = srs.x[idx]
      row[2] = srs.y[idx]
      for (let col = 0; col < extras.length; col++) row[col + 3] = extras[col]?.[idx] ?? null
      rows.push(row)
    }
  })
  return { header, rows }
}

type ChartExportSource = {
  title_config?: { text?: string } | null
  axes: { x: { label?: string }; y: { label?: string } }
}

export const chart_export_filename = (frame: ChartExportSource): string =>
  filename_slug(frame.title_config?.text, frame.axes.x.label, frame.axes.y.label) || `chart`

type Table = { header: readonly string[]; rows: CsvCell[][] }

// CSV export source from a lazily built table
export const csv_source =
  (table: () => Table): ExportSource =>
  () => {
    const { header, rows } = table()
    return [header, ...rows].map(csv_line).join(`\n`)
  }

// The same table as CSV and as JSON: one record per row keyed by column, empty cells left out
export const table_sources = (table: () => Table) => ({
  csv: csv_source(table),
  json: json_source(() => {
    const { header, rows } = table()
    return rows.map((row) => {
      // Arbitrary channel names, including __proto__, are ordinary JSON keys.
      const record: Record<string, CsvCell> = Object.create(null)
      for (let idx = 0; idx < header.length; idx++) {
        const value = row[idx]
        if (value != null) record[header[idx]] = value
      }
      return record
    })
  }),
})
