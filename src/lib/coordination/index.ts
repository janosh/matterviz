export * from './compute-coordination.ts'
export { default as CoordinationBarPlot } from './CoordinationBarPlot.svelte'
export { default as CoordinationCutoffPlot } from './CoordinationCutoffPlot.svelte'

export const COORDINATION_SPLIT_MODES = {
  by_element: `By Element`,
  by_structure: `By Structure`,
  none: `Combined`,
} as const
export type CoordinationSplitMode = keyof typeof COORDINATION_SPLIT_MODES
