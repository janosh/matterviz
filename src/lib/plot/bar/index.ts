import type { StructureInput } from '#lib/plot/core/structure-input.ts'
import type { BondingStrategy } from '#lib/structure/bonding.ts'
import type { ComponentProps } from 'svelte'
import type StructureBarPlot from './StructureBarPlot.svelte'

export { default as BarPlot } from './BarPlot.svelte'
export { default as BarPlotControls } from './BarPlotControls.svelte'
export { default as SpacegroupBarPlot } from './SpacegroupBarPlot.svelte'

type ShellProps = ComponentProps<typeof StructureBarPlot>
// Props a StructureBarPlot wrapper (BondAnglePlot, CoordinationBarPlot) takes: everything the
// shell accepts but the analysis the wrapper supplies.
export type StructurePlotProps = Omit<ShellProps, `plot` | `on_entries` | `structures`> & {
  structures: StructureInput
  strategy?: BondingStrategy
}
// What a wrapper's analysis hands the shell
export type StructurePlot = ReturnType<ShellProps[`plot`]>
