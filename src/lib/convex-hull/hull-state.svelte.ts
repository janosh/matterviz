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

export class HullDataPipeline {
  constructor(private readonly inputs: HullDataPipelineInputs) {
    // Initialize or reset temperature when it's undefined or no longer valid
    $effect(() => {
      const temperature = inputs.temperature()
      const next = helpers.get_valid_temperature(
        temperature,
        this.available_temperatures,
        inputs.interpolate_temperature(),
      )
      if (next !== undefined && next !== temperature) inputs.set_temperature(next)
    })

    $effect(() => {
      const current = inputs.max_hull_dist_show_phases()
      // Keyed on enriched entries so the auto threshold re-derives when temperature, gas or
      // energy mode change the hull (auto_threshold_reset preserves manual adjustments)
      inputs.set_max_hull_dist_show_phases(
        this.next_auto_threshold(this.model.entries, current, this.auto_default_threshold) ??
          current,
      )
    })

    // Large datasets start with labels hidden. Applied once per dataset (keyed on the entries
    // prop) so later entry-count changes from temperature/gas filtering don't clobber toggles.
    let label_defaults_applied_for: PhaseData[] | null = null
    $effect(() => {
      if (label_defaults_applied_for === inputs.entries()) return
      label_defaults_applied_for = inputs.entries()
      if (this.effective_entries.length > inputs.label_threshold()) inputs.hide_labels()
    })
  }

  // Composition keys normalized once ("Fe3+" → Fe) for every later stage. Unrecognized keys
  // ("Fe2O3") throw, caught and surfaced through `error` rather than mid-render.
  private readonly normalized_source = $derived.by(() => {
    try {
      return {
        ...process_model_entries(
          this.inputs.entries(),
          this.inputs.components(),
          this.inputs.open_elements(),
        ),
        error: null,
      }
    } catch (err) {
      return { entries: [], elements: [], is_open: false, error: to_error(err).message }
    }
  })
  private readonly source_entries = $derived(this.normalized_source.entries)

  // Temperature-dependent free energy support
  private readonly temp_analysis = $derived(
    helpers.analyze_temperature_data(this.source_entries),
  )

  has_temp_data = $derived(this.temp_analysis.has_temp_data)
  available_temperatures = $derived(this.temp_analysis.available_temperatures)

  private readonly temp_filtered_entries = $derived.by(() => {
    const temperature = this.inputs.temperature()
    return this.has_temp_data && temperature !== undefined
      ? helpers.filter_entries_at_temperature(this.source_entries, temperature, {
          interpolate: this.inputs.interpolate_temperature(),
          max_interpolation_gap: this.inputs.max_interpolation_gap(),
        })
      : this.source_entries
  })

  // Gas-dependent chemical potential corrections (T, P); room temperature without T data
  private readonly gas_result = $derived.by(() =>
    get_gas_corrected_entries(
      this.temp_filtered_entries,
      this.inputs.gas_config(),
      this.inputs.gas_pressures(),
      this.inputs.temperature() ?? DEFAULT_GAS_TEMP,
    ),
  )

  // Gas config for the pressure controls, set only when a relevant gas is present
  gas_config = $derived(this.gas_result.merged_config)

  energy_info = $derived.by(() =>
    compute_energy_mode_info(
      this.gas_result.entries,
      this.inputs.energy_source_mode(),
      this.normalized_source.is_open ||
        this.has_temp_data ||
        this.gas_result.entries !== this.temp_filtered_entries,
    ),
  )

  // Formation energies depend only on thermodynamic inputs, never marker styling.
  private readonly effective_entries = $derived(
    apply_formation_energies(this.gas_result.entries, this.energy_info),
  )

  // Pre-compute polymorph stats once for O(1) tooltip lookups
  polymorph_stats_map = $derived(helpers.compute_all_polymorph_stats(this.effective_entries))

  // Elements of the entries PROP, before the temperature filter: a temperature that drops
  // every entry of an element keeps the arity and closes the hull with a synthetic corner
  // (below) instead of unmounting the temperature slider needed to recover.
  elements = $derived(this.normalized_source.elements)
  dim = $derived<2 | 3 | 4>(
    this.elements.length === 3 || this.elements.length === 4 ? this.elements.length : 2,
  )
  private readonly default_threshold = $derived(
    get_convex_hull_defaults(this.dim).max_hull_dist_show_phases,
  )

  // Why the entries can't be plotted (rejected key, arity mismatch or missing elemental
  // reference; empty is not an error), rendered in place of the plot
  error = $derived.by((): string | null => {
    if (this.normalized_source.error) return this.normalized_source.error
    if (this.normalized_source.is_open && this.temp_filtered_entries !== this.source_entries) {
      const missing = missing_open_reference(
        this.temp_filtered_entries,
        this.elements,
        this.inputs.temperature(),
      )
      if (missing) return missing
    }
    if (this.elements.length > 0 && this.elements.length !== this.dim) {
      return `Convex hulls require 2, 3 or 4 elements, found ${this.elements.length}: ${this.elements.join(`, `)}`
    }
    return missing_reference(
      this.effective_entries,
      this.energy_info.unary_refs,
      this.has_temp_data ? this.inputs.temperature() : undefined,
    )
  })

  model = $derived(
    build_hull_model(
      this.effective_entries,
      this.elements,
      this.dim,
      this.energy_info.energy_mode,
    ),
  )
  hull = $derived({
    entries: this.model.entries.filter((entry) => !entry.exclude_from_hull),
    facet_entries: this.model.facets.map((facet) =>
      facet.vertex_indices.map((idx) => this.model.entries[idx]),
    ),
  })

  // Auto threshold: show all for few entries, use default for many, interpolate between
  max_hull_dist_in_data = $derived(helpers.compute_max_hull_dist_in_data(this.model.entries))
  auto_default_threshold = $derived(
    helpers.compute_auto_hull_dist_threshold(
      this.model.entries.length,
      this.max_hull_dist_in_data,
      this.default_threshold,
    ),
  )

  private readonly next_auto_threshold = $derived(
    helpers.auto_threshold_reset(this.default_threshold),
  )

  // Category markers and colors once per model, so threshold steps keep entry identities
  // (selection and popups match entries without entry_id by identity)
  private readonly marked_entries = $derived.by(() =>
    helpers.apply_category_style(this.model.entries, this.inputs.entry_category()),
  )
  // Filter by threshold; visibility is a view predicate, not entry state.
  plot_entries = $derived.by(() =>
    this.marked_entries.filter((entry) =>
      helpers.entry_within_hull_dist(entry, this.inputs.max_hull_dist_show_phases()),
    ),
  )
  visible_entries = $derived.by(() =>
    helpers.visible_entries(
      this.plot_entries,
      this.inputs.show_stable(),
      this.inputs.show_unstable(),
      this.inputs.entry_category(),
      this.inputs.hidden_categories(),
    ),
  )

  // synthetic corners only close the hull, so the panes' counts skip them like phase_stats
  private readonly data_entries = $derived(
    this.plot_entries.filter((entry) => !entry.is_synthetic),
  )
  stable_entries = $derived(this.data_entries.filter(helpers.entry_is_stable))
  unstable_entries = $derived(
    this.data_entries.filter((entry) => !helpers.entry_is_stable(entry)),
  )
  phase_stats = $derived(
    this.plot_entries.length === this.model.entries.length
      ? this.model.phase_stats
      : thermo.get_convex_hull_stats(this.plot_entries, this.elements, this.dim),
  )
}
