// Reactive data pipeline for ConvexHull:
// temperature → gas corrections → formation energies → plot coordinates → lower hull →
// energy above hull → thresholds/visibility. Components only render.
import { get_convex_hull_defaults } from '#lib/settings.ts'
import { to_error } from 'svelte-widgets/utils'
import { analyze_gas_data, apply_gas_corrections } from './gas-thermodynamics.ts'
import * as helpers from './helpers.ts'
import * as thermo from './thermodynamics.ts'
import type { EnergySourceMode, OpenElements } from './model.ts'
import {
  apply_formation_energies,
  build_hull_model,
  compute_energy_mode_info,
  missing_open_reference,
  missing_reference,
  process_model_entries,
} from './model.ts'
import type {
  EntryCategoryConfig,
  GasSpecies,
  GasThermodynamicsConfig,
  PhaseData,
} from './types.ts'
import { DEFAULT_GAS_TEMP } from './types.ts'

interface HullDataPipelineInputs {
  // Reactive getters
  entries: () => PhaseData[]
  temperature: () => number | undefined
  interpolate_temperature: () => boolean
  max_interpolation_gap: () => number
  gas_config: () => GasThermodynamicsConfig | undefined
  gas_pressures: () => Partial<Record<GasSpecies, number>>
  energy_source_mode: () => EnergySourceMode
  // Pseudo-component keys (e.g. precursor formulas) in place of element symbols
  components: () => readonly string[] | undefined
  // Elements at fixed chemical potential (eV/atom): a grand-potential hull without their axes
  open_elements: () => OpenElements | undefined
  max_hull_dist_show_phases: () => number
  show_stable: () => boolean
  show_unstable: () => boolean
  // Categorical classification (marker shapes + filter toggles), null to disable
  entry_category: () => EntryCategoryConfig | null
  // Category values whose entries are hidden from the plot (view predicate)
  hidden_categories: () => readonly string[]
  label_threshold: () => number // datasets larger than this start with labels hidden
  // Setters for bindable props written by pipeline effects
  set_temperature: (temperature: number) => void
  set_max_hull_dist_show_phases: (value: number) => void
  hide_labels: () => void
}

// Merge gas_pressures into gas_config.pressures and apply chemical-potential corrections when
// the system contains gas-derived elements (merged_config, for the gas controls, is then set);
// otherwise entries pass through untouched.
function get_gas_corrected_entries(
  entries: PhaseData[],
  gas_config: GasThermodynamicsConfig | undefined,
  gas_pressures: Partial<Record<string, number>>,
  temperature: number,
): { entries: PhaseData[]; merged_config?: GasThermodynamicsConfig } {
  if (!gas_config?.enabled_gases?.length) return { entries }
  const merged_config = {
    ...gas_config,
    pressures: { ...gas_config.pressures, ...gas_pressures },
  }
  if (!analyze_gas_data(entries, merged_config).relevant_gases.length) return { entries }
  return { entries: apply_gas_corrections(entries, merged_config, temperature), merged_config }
}

export function create_hull_data_pipeline(inputs: HullDataPipelineInputs) {
  // Composition keys normalized once ("Fe3+" → Fe) for every later stage. Unrecognized keys
  // ("Fe2O3") throw, caught and surfaced through `error` rather than mid-render.
  const normalized_source = $derived.by(() => {
    try {
      return {
        ...process_model_entries(
          inputs.entries(),
          inputs.components(),
          inputs.open_elements(),
        ),
        error: null,
      }
    } catch (err) {
      return { entries: [], elements: [], is_open: false, error: to_error(err).message }
    }
  })
  const source_entries = $derived(normalized_source.entries)

  // Temperature-dependent free energy support
  const temp_analysis = $derived(helpers.analyze_temperature_data(source_entries))

  // Initialize or reset temperature when it's undefined or no longer valid
  $effect(() => {
    const temperature = inputs.temperature()
    const next = helpers.get_valid_temperature(
      temperature,
      temp_analysis.available_temperatures,
      inputs.interpolate_temperature(),
    )
    if (next !== undefined && next !== temperature) inputs.set_temperature(next)
  })

  const temp_filtered_entries = $derived.by(() => {
    const temperature = inputs.temperature()
    return temp_analysis.has_temp_data && temperature !== undefined
      ? helpers.filter_entries_at_temperature(source_entries, temperature, {
          interpolate: inputs.interpolate_temperature(),
          max_interpolation_gap: inputs.max_interpolation_gap(),
        })
      : source_entries
  })

  // Gas-dependent chemical potential corrections (T, P); room temperature without T data
  const gas_result = $derived(
    get_gas_corrected_entries(
      temp_filtered_entries,
      inputs.gas_config(),
      inputs.gas_pressures(),
      inputs.temperature() ?? DEFAULT_GAS_TEMP,
    ),
  )

  const energy_info = $derived(
    compute_energy_mode_info(
      gas_result.entries,
      inputs.energy_source_mode(),
      normalized_source.is_open ||
        temp_analysis.has_temp_data ||
        gas_result.entries !== temp_filtered_entries,
    ),
  )

  // Formation energies depend only on thermodynamic inputs, never marker styling.
  const effective_entries = $derived(apply_formation_energies(gas_result.entries, energy_info))

  // Pre-compute polymorph stats once for O(1) tooltip lookups
  const polymorph_stats_map = $derived(helpers.compute_all_polymorph_stats(effective_entries))

  // Elements of the entries PROP, before the temperature filter: a temperature that drops
  // every entry of an element keeps the arity and closes the hull with a synthetic corner
  // (below) instead of unmounting the temperature slider needed to recover.
  const elements = $derived(normalized_source.elements)
  const dim = $derived(elements.length === 3 || elements.length === 4 ? elements.length : 2)
  const default_threshold = $derived(get_convex_hull_defaults(dim).max_hull_dist_show_phases)

  // Why the entries can't be plotted (rejected key, arity mismatch or missing elemental
  // reference; empty is not an error), rendered in place of the plot
  const error = $derived.by((): string | null => {
    if (normalized_source.error) return normalized_source.error
    if (normalized_source.is_open && temp_filtered_entries !== source_entries) {
      const missing = missing_open_reference(
        temp_filtered_entries,
        elements,
        inputs.temperature(),
      )
      if (missing) return missing
    }
    if (elements.length > 0 && elements.length !== dim) {
      return `Convex hulls require 2, 3 or 4 elements, found ${elements.length}: ${elements.join(`, `)}`
    }
    return missing_reference(
      effective_entries,
      energy_info.unary_refs,
      temp_analysis.has_temp_data ? inputs.temperature() : undefined,
    )
  })

  const model = $derived(
    build_hull_model(effective_entries, elements, dim, energy_info.energy_mode),
  )
  const hull = $derived({
    entries: model.entries.filter((entry) => !entry.exclude_from_hull),
    facet_entries: model.facets.map((facet) =>
      facet.vertex_indices.map((idx) => model.entries[idx]),
    ),
  })

  // Auto threshold: show all for few entries, use default for many, interpolate between
  const max_hull_dist_in_data = $derived(helpers.compute_max_hull_dist_in_data(model.entries))
  const auto_default_threshold = $derived(
    helpers.compute_auto_hull_dist_threshold(
      model.entries.length,
      max_hull_dist_in_data,
      default_threshold,
    ),
  )

  const next_auto_threshold = $derived(helpers.auto_threshold_reset(default_threshold))
  $effect(() => {
    const current = inputs.max_hull_dist_show_phases()
    // Keyed on enriched entries so the auto threshold re-derives when temperature, gas or
    // energy mode change the hull (auto_threshold_reset preserves manual adjustments)
    inputs.set_max_hull_dist_show_phases(
      next_auto_threshold(model.entries, current, auto_default_threshold) ?? current,
    )
  })

  // Large datasets start with labels hidden. Applied once per dataset (keyed on the entries
  // prop) so later entry-count changes from temperature/gas filtering don't clobber toggles.
  let label_defaults_applied_for: PhaseData[] | null = null
  $effect(() => {
    if (label_defaults_applied_for === inputs.entries()) return
    label_defaults_applied_for = inputs.entries()
    if (effective_entries.length > inputs.label_threshold()) inputs.hide_labels()
  })

  // Category markers and colors once per model, so threshold steps keep entry identities
  // (selection and popups match entries without entry_id by identity)
  const marked_entries = $derived(
    helpers.apply_category_style(model.entries, inputs.entry_category()),
  )
  // Filter by threshold; visibility is a view predicate, not entry state.
  const plot_entries = $derived(
    marked_entries.filter((entry) =>
      helpers.entry_within_hull_dist(entry, inputs.max_hull_dist_show_phases()),
    ),
  )
  const visible_entries = $derived(
    helpers.visible_entries(
      plot_entries,
      inputs.show_stable(),
      inputs.show_unstable(),
      inputs.entry_category(),
      inputs.hidden_categories(),
    ),
  )

  // synthetic corners only close the hull, so the panes' counts skip them like phase_stats
  const data_entries = $derived(plot_entries.filter((entry) => !entry.is_synthetic))
  const stable_entries = $derived(data_entries.filter(helpers.entry_is_stable))
  const unstable_entries = $derived(
    data_entries.filter((entry) => !helpers.entry_is_stable(entry)),
  )
  const phase_stats = $derived(
    plot_entries.length === model.entries.length
      ? model.phase_stats
      : thermo.get_convex_hull_stats(plot_entries, elements, dim),
  )

  return {
    get dim() {
      return dim
    },
    get model() {
      return model
    },
    get stable_entries() {
      return stable_entries
    },
    get unstable_entries() {
      return unstable_entries
    },
    get phase_stats() {
      return phase_stats
    },
    get error() {
      return error
    },
    get has_temp_data() {
      return temp_analysis.has_temp_data
    },
    get available_temperatures() {
      return temp_analysis.available_temperatures
    },
    // Gas config for the pressure controls, set only when a relevant gas is present
    get gas_config() {
      return gas_result.merged_config
    },
    get energy_info() {
      return energy_info
    },
    get polymorph_stats_map() {
      return polymorph_stats_map
    },
    get elements() {
      return elements
    },
    get hull() {
      return hull
    },
    get max_hull_dist_in_data() {
      return max_hull_dist_in_data
    },
    get auto_default_threshold() {
      return auto_default_threshold
    },
    get plot_entries() {
      return plot_entries
    },
    get visible_entries() {
      return visible_entries
    },
  }
}
