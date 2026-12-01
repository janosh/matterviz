import type { ColorScale } from '#lib/plot/core/types.ts'

export { default as PeriodicTable } from './PeriodicTable.svelte'
export { default as PropertySelect } from './PropertySelect.svelte'
export { default as SplitLegend } from './SplitLegend.svelte'
export { default as TableInset } from './TableInset.svelte'
export type { TilePlotConfig, TilePlotData, TilePlotSeries } from './tile-plots.ts'

export type ScaleContext = {
  min: number
  max: number
  color_scale: ColorScale
}
