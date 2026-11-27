export * from './agent.ts'
export { format_equation_html } from './format.ts'
export { assign_e_above_hull, hull_at, prepare_phase_set, resolve_phase } from './phases.ts'
export type { PhaseSet, PlannerPhase } from './phases.ts'
export { COMPETITOR_E_ABOVE_HULL, DEFAULT_MAX_E_ABOVE_HULL, plan_synthesis } from './plan.ts'
export { plan_synthesis_async } from './plan-synthesis-async.svelte.ts'
export {
  lookup_precursor_info,
  PRECURSOR_LIBRARY,
  precursor_key,
} from './precursor-library.ts'
export type { PrecursorInfo } from './precursor-library.ts'
export { build_recipe, build_route_recipe, format_recipe_text } from './recipe.ts'
export { assess_practicality, DEFAULT_SCORE_WEIGHTS, score_route } from './scoring.ts'
export { default as ReactionSlicePlot } from './ReactionSlicePlot.svelte'
export { default as RecipeCard } from './RecipeCard.svelte'
export { default as RouteComparison } from './RouteComparison.svelte'
export { default as OpportunityMap } from './OpportunityMap.svelte'
export { compute_opportunity_map } from './opportunity-map.ts'
export type { OpportunityCell, OpportunityRequest } from './opportunity-map.ts'
export { default as RouteTable } from './RouteTable.svelte'
export { default as SynthesisPlanner } from './SynthesisPlanner.svelte'
export {
  analyze_selectivity,
  balance_reaction,
  describe_downhill_windows,
  downhill_windows,
  make_reaction,
  reaction_energy_at_temperature,
} from './thermo.ts'
export type { BalancedReaction, BalanceFailure } from './thermo.ts'
export type * from './types.ts'
export { validate_synthesis_plan_request } from './validation.ts'
