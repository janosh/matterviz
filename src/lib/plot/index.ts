import type { ComponentProps } from 'svelte'
import type { HTMLAttributes } from 'svelte/elements'
import type ScatterPlot from './scatter/ScatterPlot.svelte'
import type BarPlot from './bar/BarPlot.svelte'
import type Histogram from './histogram/Histogram.svelte'
import type { BasePlotProps, CartesianPlotProps } from './core/types.ts'

// Public plot API. Chart families are exported wholesale; each folder has its own index.ts
// barrel re-exported here.
export * from './bar/index.ts'
export * from './box/index.ts'
export * from './histogram/index.ts'
export * from './sankey/index.ts'
export * from './scatter/index.ts'
export * from './scatter-3d/index.ts'
export * from './sunburst/index.ts'
export * from './ternary/index.ts'
export * from './treemap/index.ts'

// core/ is deliberately NOT re-exported in bulk. It holds tick math, layout solvers,
// pan/zoom internals and decoration plumbing that must stay free to change, so only the
// prop-facing types, standalone components and a few standalone helpers below are
// published. In-repo code that needs an internal symbol imports its `#lib/plot/core/...`
// module path directly.
export {
  ColorBar,
  ColorScaleSelect,
  FacetGrid,
  PlotControls,
  PlotLegend,
  PlotTooltip,
  PopoverSelect,
  SharedHoverTooltip,
} from './core/components/index.ts'
// Types every chart takes as props: series, axes, ticks, scales, styles, handlers,
// reference lines, fills and 3D variants.
export * from './core/types.ts'
export { symbol_map } from './core/symbols.ts'
export {
  clean_multi_series,
  clean_series,
  clean_xyz,
  type CleaningConfig,
  type CleaningQuality,
  type CleaningResult,
  type InstabilityResult,
  type InvalidValueMode,
  type LocalOutlierConfig,
  type OscillationWeights,
  type PhysicalBounds,
  type SmoothingConfig,
  type TruncationMode,
} from './core/data-cleaning.ts'
export type { DecorationSide, FreeAnnotationDecorationItem } from './core/decorations/index.ts'
export type {
  FacetAxis,
  FacetAxisMode,
  FacetAxisModes,
  FacetAxisRanges,
  FacetAxisVisibility,
  FacetAxisVisibilityMode,
  FacetAxisVisibilityModes,
  FacetKey,
  FacetPanel,
  FacetPanelContext,
  FacetSharedBandContext,
  FacetSharedBandSizes,
} from './core/facets.ts'
export type { Sides } from './core/layout.ts'
export type {
  MarginalAxes,
  MarginalAxis,
  MarginalAxisBinding,
  MarginalConfig,
  MarginalCurve,
  MarginalNormalize,
  MarginalPlacement,
  MarginalSeriesInput,
  MarginalSide,
  MarginalSideInput,
  MarginalsProp,
  MarginalType,
} from './core/marginals.ts'
// Hatch/texture fills: the `pattern` accepted by bars, hierarchy nodes, fill regions, …
export { PATTERN_SHAPES } from './core/patterns.ts'
export type {
  FillPattern,
  PatternDash,
  PatternOptions,
  PatternShape,
  PatternShorthand,
  ResolvedPattern,
} from './core/patterns.ts'
export * from './core/plot-title.ts'
export type { TicksOption } from './core/scales.ts'
// to_structure_entries shapes the headline prop of CoordinationBarPlot/BondAnglePlot
export {
  to_structure_entries,
  type StructureEntry,
  type StructureInput,
} from './core/structure-input.ts'

type PlotElementOptions = Pick<
  HTMLAttributes<HTMLDivElement>,
  | 'id'
  | 'class'
  | 'style'
  | 'role'
  | 'tabindex'
  | 'aria-label'
  | 'aria-describedby'
  | 'onmouseleave'
> & { 'data-testid'?: string }

// Composite charts deliberately expose presentation and interaction options, never child data.
type PlotOptionKey =
  | Exclude<keyof BasePlotProps, 'hovered'>
  | Exclude<keyof CartesianPlotProps, 'selection' | 'facet_layout'>
  | 'tooltip'
  | 'controls_extra'

export type ScatterPlotOptions = PlotElementOptions &
  Pick<
    ComponentProps<typeof ScatterPlot>,
    | PlotOptionKey
    | 'styles'
    | 'color_scale'
    | 'size_scale'
    | 'color_bar'
    | 'density_contours'
    | 'point_density'
    | 'parity'
    | 'size_legend'
    | 'label_placement_config'
    | 'hover_config'
    | 'point_tween'
    | 'line_tween'
    | 'point_events'
    | 'on_point_click'
    | 'on_point_hover'
    | 'on_plot_click'
    | 'resolved_padding'
    | 'marker_renderer'
    | 'error_bar_cap'
    | 'point_hit_padding'
    | 'shared_xy_range'
    | 'highlighted_ids'
  >

export type BarPlotOptions = PlotElementOptions &
  Pick<
    ComponentProps<typeof BarPlot>,
    | PlotOptionKey
    | 'orientation'
    | 'mode'
    | 'bar'
    | 'line'
    | 'color_scale'
    | 'size_scale'
    | 'on_bar_click'
    | 'on_bar_hover'
    | 'on_point_click'
    | 'on_point_hover'
  >

export type HistogramOptions = PlotElementOptions &
  Pick<
    ComponentProps<typeof Histogram>,
    PlotOptionKey | 'bins' | 'normalize' | 'bar' | 'mode' | 'on_bar_click' | 'on_bar_hover'
  >

export { create_axis_loader } from './core/axis-utils.ts'
export {
  pareto_indices,
  pareto_staircase,
  running_best_indices,
  running_best_line,
} from './core/frontier.ts'
export {
  create_collapsible_legend,
  type CollapsibleLegend,
} from './core/collapsible-legend.ts'
