import type { ElementSymbol } from '#lib/element/index.ts'

export { default as BarChart } from './BarChart.svelte'
export { default as BubbleChart } from './BubbleChart.svelte'
export * from './chart.ts'
export * from './chem-sys.ts'
export { default as Composition } from './Composition.svelte'
export * from './format.ts'
export * from './formula-markup.ts'
export { default as Formula } from './Formula.svelte'
export { default as FormulaFilter } from './FormulaFilter.svelte'
export { default as FormulaText } from './FormulaText.svelte'
export * from './parse.ts'
export * from './reduce.ts'
export { default as PieChart } from './PieChart.svelte'

export type CompositionType = Partial<Record<ElementSymbol, number>>
export type FormulaSearchMode = `elements` | `chemsys` | `exact`
