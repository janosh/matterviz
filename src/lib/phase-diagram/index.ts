export {
  common_tangents,
  compute_isopleth,
  gibbs_curves,
  lower_hull,
  phase_disagreement,
} from './analysis.ts'
export type {
  GibbsCurve,
  HullVertex,
  Isopleth,
  IsoplethStep,
  IsoplethTransition,
} from './analysis.ts'
export {
  boundary_description,
  BOUNDARY_STYLES,
  diagram_errors,
  diagram_hit,
  diagram_name,
  diagram_points,
  parse_diagram,
  format_hover_info_text,
  match_point,
  model_phase_keys,
  observation_markers,
  phase_colors,
  phase_labeler,
  point_ref,
  provenance_caption,
  region_label,
  status_color,
  status_label,
  temperature_extent,
  VERDICT_STYLES,
} from './diagram.ts'
export { default as GibbsEnergyPlot } from './GibbsEnergyPlot.svelte'
export { default as IsobaricBinaryPhaseDiagram } from './IsobaricBinaryPhaseDiagram.svelte'
export { default as PhaseDiagramControls } from './PhaseDiagramControls.svelte'
export { default as PhaseDiagramEditorPane } from './PhaseDiagramEditorPane.svelte'
export { default as PhaseDiagramExportPane } from './PhaseDiagramExportPane.svelte'
export { default as PhaseDiagramTooltip } from './PhaseDiagramTooltip.svelte'
export { default as PhaseLadder } from './PhaseLadder.svelte'
export {
  ladder_errors,
  missing_transitions,
  pt_ladder_row,
  transition_delta,
} from './phase-ladder.ts'
export type {
  LadderBand,
  LadderDelta,
  LadderHover,
  LadderRow,
  LadderTransition,
} from './phase-ladder.ts'
export * from './pressure-temperature/index.ts'
export { parse_phase_diagram_svg } from './svg-to-diagram.ts'
export * from './ternary/index.ts'
export { BINARY_DIAGRAM_FORMAT } from './types.ts'
export type * from './types.ts'
// Rendering internals (SVG path/label helpers, config merging, formula markup) stay
// module-private; these are the pieces a custom tooltip or hover handler needs.
export {
  compute_lever_rule,
  convert_temp,
  find_region_at,
  format_composition,
  format_temperature,
  PHASE_DIAGRAM_DEFAULTS,
} from './utils.ts'
