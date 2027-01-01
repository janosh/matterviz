<script lang="ts">
  // Interactive synthesis planner: pick a target and firing conditions, browse ranked precursor
  // routes, inspect each route's competing phases, reaction slice and bench recipe. The plan
  // itself comes from `plan_synthesis`, the same pure function agents call.
  import { format_num } from 'svelte-widgets/format'
  import EmptyState from 'svelte-widgets/EmptyState.svelte'
  import { ConvexHull, DEFAULT_GAS_PRESSURES, GAS_SPECIES } from '#lib/convex-hull/index.ts'
  import type { GasSpecies, HullAnnotations, PhaseData } from '#lib/convex-hull/index.ts'
  import { plural } from '#lib/labels.ts'
  import { ToolbarMenu } from '#lib/overlays/index.ts'
  import { sanitize_formula } from '#lib/sanitize.ts'
  import { toggle_item } from '#lib/utils.ts'
  import { create_clipboard_feedback } from 'svelte-widgets/browser'
  import { to_error } from 'svelte-widgets/utils'
  import { format_plan_text } from './agent.ts'
  import { format_equation_html } from './format.ts'
  import { format_mev } from './format-mev.ts'
  import { prepare_phase_set, resolve_phase } from './phases.ts'
  import { DEFAULT_MAX_E_ABOVE_HULL } from './plan.ts'
  import { plan_synthesis_async } from './plan-synthesis-async.svelte.ts'
  import { rescale_route } from './recipe.ts'
  import RouteComparison from './RouteComparison.svelte'
  import OpportunityMap from './OpportunityMap.svelte'
  import ReactionSlicePlot from './ReactionSlicePlot.svelte'
  import RecipeCard from './RecipeCard.svelte'
  import RouteTable from './RouteTable.svelte'
  import { DEFAULT_SCORE_WEIGHTS } from './scoring.ts'
  import {
    describe_downhill_windows,
    reaction_slice_lines,
    reaction_slice_points,
    slice_point_on_hull,
  } from './thermo.ts'
  import type {
    PrecursorPoolOptions,
    RecipeAssumptions,
    RouteComparisonOptions,
    ScoreWeights,
    SynthesisConditions,
    SynthesisPlan,
    SynthesisPlanProgress,
    SynthesisPlanRequest,
    SynthesisRoute,
  } from './types.ts'
  import { onDestroy, untrack } from 'svelte'

  let {
    entries = [],
    target = $bindable(``),
    conditions = $bindable({ temperature: 0, open_species: [], partial_pressures: {} }),
    precursors = $bindable({}),
    max_precursors = $bindable(2),
    two_step = $bindable(false),
    target_mass_g = $bindable(1),
    weights = { ...DEFAULT_SCORE_WEIGHTS },
    max_routes = 50,
    selected_route_id = $bindable(null),
    shortlist_ids = $bindable([]),
    plan = $bindable(null),
    planning = $bindable(false),
    progress = $bindable(null),
    show_hull = true,
    show_opportunity_map = true,
    show_controls = true,
    comparison_options,
    ...rest
  }: {
    // Thermodynamic entries covering the target's chemical system; precursor-only elements like C or H are needed for carbonate or hydroxide precursors.
    entries?: PhaseData[]
    // Target formula or entry id; defaults to the most stable multi-element phase
    target?: string
    // Synthesis temperature (K), open gas species and their partial pressures. Bindable, also updated from the opportunity map.
    conditions?: SynthesisConditions
    // Precursor pool filters: allow and block lists, max e_above_hull, only_common and max_elements.
    precursors?: PrecursorPoolOptions
    // Largest precursor set to enumerate (1-4); 1 covers decomposition routes.
    max_precursors?: number
    // Also search two-step routes through an intermediate phase.
    two_step?: boolean
    // Target mass in grams the recipes are scaled to; must be a finite number above 0.
    target_mass_g?: number
    // Relative weights of the route scoring terms (selectivity, inverse_hull, driving_force, competition, practicality, simplicity); 0 ignores a term.
    weights?: ScoreWeights
    // Number of ranked routes returned in full detail.
    max_routes?: number
    // Id of the route highlighted in the tables and plots, null when none.
    selected_route_id?: string | null
    // Ids of routes pinned for side-by-side comparison; defaults to the two top-ranked routes of a new target.
    shortlist_ids?: string[]
    // Bindable output: the full plan for the current inputs
    plan?: SynthesisPlan | null
    // Bindable async state for host applications embedding the planner
    planning?: boolean
    // Stage and step counts of the running plan computation, null when idle.
    progress?: SynthesisPlanProgress | null
    // Offer the expandable chemical-system hull (shown for 2-4 element systems).
    show_hull?: boolean
    // Show the opportunity map of routes over temperature and gas conditions.
    show_opportunity_map?: boolean
    // Show the target, conditions and search controls panel.
    show_controls?: boolean
    // Options for the route comparison table (e.g. max_cell_lines).
    comparison_options?: RouteComparisonOptions
    [key: string]: unknown
  } = $props()

  // Target choices: every non-gas multi-element formula, stable phases first
  const phase_set = $derived(entries.length ? prepare_phase_set(entries) : null)
  const target_options = $derived(
    (phase_set?.phases ?? [])
      .filter((phase) => !phase.is_gas && Object.keys(phase.composition).length > 1)
      .toSorted(
        (phase_a, phase_b) =>
          phase_a.e_above_hull_0K - phase_b.e_above_hull_0K ||
          Object.keys(phase_b.composition).length - Object.keys(phase_a.composition).length ||
          phase_a.formula.localeCompare(phase_b.formula),
      ),
  )
  const explicit_target = $derived(
    phase_set && target && !target_options.some((phase) => phase.formula === target)
      ? resolve_phase(phase_set, target)
      : null,
  )
  $effect(() => {
    if (!target && target_options.length) target = target_options[0].formula
  })

  let worker_plan = $state.raw<SynthesisPlan | null>(plan)
  let planned_entries: PhaseData[] | undefined
  let planned_target = ``
  let hull_open = $state(false)
  let map_routes = $state.raw<SynthesisRoute[]>([])
  let map_entries: PhaseData[] | undefined
  let map_target = ``
  let shortlist_target = $state(``)
  let experiment_choices = $state<
    Record<string, Partial<Record<`final` | `intermediate`, RecipeAssumptions>>>
  >({})
  let planning_error = $state<string | null>(null)
  let active_controller: AbortController | undefined
  const target_mass_error = $derived(
    typeof target_mass_g !== `number` || !Number.isFinite(target_mass_g) || target_mass_g <= 0
      ? `plan_synthesis: target_mass_g must be a finite number > 0, got ${String(target_mass_g)}`
      : null,
  )
  const computed_plan = $derived.by(() => {
    if (!worker_plan || target_mass_error) return null
    return {
      ...worker_plan,
      routes: worker_plan.routes.map((route) => {
        const scaled = rescale_route(route, target_mass_g)
        const choices = experiment_choices[route.id]
        if (!choices) return scaled
        return {
          ...scaled,
          recipe: choices.final
            ? { ...scaled.recipe, assumptions: choices.final }
            : scaled.recipe,
          intermediate_step:
            scaled.intermediate_step && choices.intermediate
              ? {
                  ...scaled.intermediate_step,
                  recipe: {
                    ...scaled.intermediate_step.recipe,
                    assumptions: choices.intermediate,
                  },
                }
              : scaled.intermediate_step,
        }
      }),
    }
  })
  const error = $derived(target_mass_error ?? planning_error)
  $effect(() => {
    plan = computed_plan
  })
  // One plan in flight. A request arriving meanwhile (every step of a temperature drag)
  // waits, replacing any earlier waiting one, so the worker finishes plans instead of being
  // torn down and rebuilt per step; a new system or target aborts the stale plan outright.
  let queued_request: SynthesisPlanRequest | null = null
  const abort_plans = (): void => {
    active_controller?.abort()
    active_controller = undefined
    queued_request = null
  }
  const start_plan = (request: SynthesisPlanRequest): void => {
    const controller = new AbortController()
    active_controller = controller
    planning = true
    progress = { stage: `preparing`, current: 0, total: 1 }
    planning_error = null
    void plan_synthesis_async(request, {
      signal: controller.signal,
      on_progress: (update) => {
        if (!controller.signal.aborted) progress = update
      },
    })
      .then((result) => {
        if (!controller.signal.aborted) worker_plan = result
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) planning_error = to_error(err).message
      })
      .finally(() => {
        if (controller.signal.aborted) return
        active_controller = undefined
        const next_request = queued_request
        queued_request = null
        if (next_request) start_plan(next_request)
        else {
          planning = false
          progress = null
        }
      })
  }
  $effect(() => {
    const request = {
      entries,
      target,
      conditions,
      precursors,
      max_precursors,
      two_step,
      scoring: weights,
      max_routes,
      keep_route_ids: untrack(() => shortlist_ids),
    }
    if (!entries.length || !target) {
      abort_plans()
      worker_plan = null
      planning = false
      progress = null
      planning_error = null
      return
    }
    if (planned_entries !== entries || planned_target !== target) {
      abort_plans()
      worker_plan = null
    }
    planned_entries = entries
    planned_target = target
    if (active_controller) queued_request = request
    else start_plan(request)
  })
  onDestroy(() => active_controller?.abort())
  $effect(() => plan_synthesis_async.mount())
  const routes = $derived(computed_plan?.routes ?? [])
  $effect(() => {
    const current_routes = routes
    const ids = shortlist_ids
    if (map_entries !== entries || map_target !== target) map_routes = []
    map_entries = entries
    map_target = target
    // Preserve reaction definitions when changing conditions removes an uphill route from results.
    map_routes = untrack(() =>
      ids.flatMap(
        (identifier) =>
          current_routes.find((route) => route.id === identifier) ??
          map_routes.find((route) => route.id === identifier) ??
          [],
      ),
    )
  })
  $effect(() => {
    if (computed_plan && computed_plan.target.id !== shortlist_target) {
      if (shortlist_target || !shortlist_ids.length)
        shortlist_ids = routes.slice(0, 2).map(({ id: identifier }) => identifier)
      shortlist_target = computed_plan.target.id
    }
  })
  const hull_entries = $derived.by((): PhaseData[] => {
    if (!hull_open || !worker_plan) return []
    const originals = new Map(entries.map((entry) => [entry.entry_id, entry]))
    return worker_plan.phases.map((phase) => ({
      ...originals.get(phase.id),
      entry_id: phase.id,
      composition: phase.composition,
      reduced_formula: phase.formula,
      energy: phase.energy_per_atom * phase.n_atoms_per_fu,
      energy_per_atom: phase.energy_per_atom, // already holds the original's correction
      correction: undefined,
      e_form_per_atom: phase.energy_per_atom,
      exclude_from_hull: false,
      e_above_hull: undefined,
      is_stable: undefined,
      temperatures: undefined,
      free_energies: undefined,
    }))
  })
  const selected_route = $derived<SynthesisRoute | null>(
    routes.find((route) => route.id === selected_route_id) ?? routes[0] ?? null,
  )
  $effect(() => {
    if (!planning && selected_route && selected_route.id !== selected_route_id)
      selected_route_id = selected_route.id
  })

  const toggle_gas = (gas: GasSpecies): void => {
    conditions = {
      ...conditions,
      open_species: toggle_item(conditions.open_species ?? [], gas),
    }
  }
  const set_pressure = (gas: GasSpecies, value: number): void => {
    conditions = {
      ...conditions,
      partial_pressures: { ...conditions.partial_pressures, [gas]: value },
    }
  }

  // Hull highlights: the selected route's precursors, target and competitors
  const n_elements = $derived(computed_plan?.elements.length ?? 0)
  const highlighted_entries = $derived(
    selected_route
      ? [
          ...selected_route.reaction.reactants.map(({ phase }) => phase.id),
          selected_route.reaction.products[0].phase.id,
          ...selected_route.selectivity.competitors.slice(0, 5).map((comp) => comp.phase.id),
        ].filter(
          (identifier) => !identifier.startsWith(`gas:`) && !identifier.startsWith(`ref:`),
        )
      : [],
  )

  // Reaction slice on the full hull: precursor tie-lines plus the hovered point (per route)
  let slice_hover = $state.raw<{ route_id: string; phase_id: string } | null>(null)
  const hull_annotations = $derived.by((): HullAnnotations | undefined => {
    if (!selected_route) return undefined
    const lines = reaction_slice_lines(selected_route)
    const hovered = slice_hover?.route_id === selected_route.id ? slice_hover.phase_id : null
    const point = reaction_slice_points(selected_route).find(
      ({ phase }) => phase.id === hovered,
    )
    return point ? { lines, marks: [slice_point_on_hull(selected_route, point)] } : { lines }
  })

  let atmosphere_open = $state(false)
  let options_open = $state(false)
  const atmosphere_summary = $derived.by(() => {
    const gases = conditions.open_species ?? []
    if (gases.length === 0) return `closed`
    return gases
      .map((gas) => {
        const pressure = conditions.partial_pressures?.[gas] ?? DEFAULT_GAS_PRESSURES[gas]
        return `${sanitize_formula(gas)} = ${format_num(pressure, `.2~g`)} bar`
      })
      .join(`, `)
  })
  const progress_text = $derived.by(() => {
    if (!progress) return `Planning synthesis routes…`
    const stage = progress.stage.replaceAll(`_`, ` `)
    return progress.total > 1 ? `${stage}: ${progress.current}/${progress.total}` : `${stage}…`
  })

  const score_tooltip = $derived(
    Object.entries(selected_route?.score_breakdown ?? {})
      .map(([key, value]) => `${key}: ${format_num(value, `.2~f`)}`)
      .join(`\n`),
  )
  const metrics = $derived.by((): [string, string][] => {
    if (!selected_route) return []
    const { reaction, selectivity, thermodynamics, score } = selected_route
    return [
      [
        `ΔE`,
        `${format_mev(reaction.energy_per_atom)} (${format_num(reaction.energy_per_fu, `.2f`)} eV/fu)`,
      ],
      [`Driving force`, `${format_mev(reaction.driving_force)} of mixture`],
      [`Inverse hull`, format_mev(selectivity.inverse_hull_energy)],
      [`Selectivity margin`, format_mev(selectivity.selectivity_margin)],
      [`Net gas exchange`, thermodynamics.atmosphere],
      [`Downhill window`, describe_downhill_windows(thermodynamics.downhill_windows)],
      [`Score`, format_num(score, `.2f`)],
    ]
  })

  // A denied clipboard (permissions, insecure context) says so instead of rejecting unseen
  let copy_failed = $state<`text` | `json` | null>(null)
  const {
    copied,
    copy: copy_text,
    clear,
  } = create_clipboard_feedback(1500, (copy_error) => {
    console.error(`Failed to copy the synthesis plan`, copy_error)
  })
  async function copy(kind: `text` | `json`): Promise<void> {
    if (!computed_plan) return
    const content =
      kind === `text`
        ? format_plan_text(computed_plan, 10)
        : JSON.stringify(computed_plan, null, 2)
    copy_failed = (await copy_text(content, kind)) ? null : kind
    if (copy_failed) clear(kind) // drop a lingering `Copied` from the previous copy
  }
</script>

<div {...rest} class={[`synthesis-planner`, rest.class]}>
  {#if show_controls}
    <section class="controls">
      <label>
        Target
        <select bind:value={target}>
          {#if explicit_target}
            <option value={target}>{explicit_target.formula} ({explicit_target.id})</option>
          {/if}
          {#each target_options as phase (phase.id)}
            <option value={phase.formula}>{phase.formula}</option>
          {/each}
        </select>
      </label>
      <label title="Firing temperature; only gas chemical potentials change with T">
        T = {conditions.temperature ?? 0} K
        <input
          type="range"
          min="0"
          max="2000"
          step="25"
          bind:value={
            () => conditions.temperature ?? 0,
            (temperature) => (conditions = { ...conditions, temperature })
          } />
      </label>
      <ToolbarMenu
        bind:open={atmosphere_open}
        label="Gases the reaction may release or take up, with partial pressures in bar"
        button_class="menu-toggle"
        menu_class="planner-menu">
        {#snippet button()}
          <span>Atmosphere: {@html atmosphere_summary} ▾</span>
        {/snippet}
        {#each GAS_SPECIES as gas (gas)}
          {const open = $derived(conditions.open_species?.includes(gas) ?? false)}
          <label class="menu-row">
            <input type="checkbox" checked={open} onchange={() => toggle_gas(gas)} />
            <span class="formula">{@html sanitize_formula(gas)}</span>
            {#if open}
              <input
                type="number"
                min="1e-12"
                step="any"
                value={conditions.partial_pressures?.[gas] ?? DEFAULT_GAS_PRESSURES[gas]}
                onchange={(event) => set_pressure(gas, Number(event.currentTarget.value))}
                title="{gas} partial pressure (bar)" />
              bar
            {/if}
          </label>
        {/each}
      </ToolbarMenu>
      <ToolbarMenu
        bind:open={options_open}
        label="Precursor pool and search options"
        button_class="menu-toggle"
        menu_class="planner-menu">
        {#snippet button()}
          <span>Options ▾</span>
        {/snippet}
        <label class="menu-row" title="Largest precursor set per firing">
          Max precursors
          <input type="number" min="1" max="4" bind:value={max_precursors} />
        </label>
        <label class="menu-row" title="Also search routes via an intermediate phase">
          <input type="checkbox" bind:checked={two_step} /> Two-step routes
        </label>
        <label class="menu-row" title="Only commercial precursors from the built-in library">
          <input
            type="checkbox"
            checked={
              precursors.only_common ??
              computed_plan?.precursor_pool.every((phase) => phase.common_name) ??
              true
            }
            onchange={(event) =>
              (precursors = { ...precursors, only_common: event.currentTarget.checked })
            } />
          Common precursors only
        </label>
        <label
          class="menu-row"
          title="Max 0 K energy above hull (eV/atom) for a phase to count as a precursor">
          <span>Max E<sub>above hull</sub></span>
          <input
            type="number"
            min="0"
            max="0.5"
            step="0.01"
            value={precursors.max_e_above_hull ?? DEFAULT_MAX_E_ABOVE_HULL}
            onchange={(event) =>
              (precursors = {
                ...precursors,
                max_e_above_hull: Number(event.currentTarget.value),
              })
            } />
          eV/atom
        </label>
      </ToolbarMenu>
      <span class="copy">
        {#each
          [
            [`text`, `Copy summary`, `Copy the agent-style text summary`],
            [`json`, `Copy JSON`, `Copy the full plan as JSON`],
          ] as const as [kind, label, title] (kind)
        }
          <button type="button" onclick={() => copy(kind)} disabled={!computed_plan} {title}>
            {copied.has(kind) ? `Copied` : copy_failed === kind ? `Copy failed` : label}
          </button>
        {/each}
      </span>
    </section>
  {/if}

  {#if error}
    <p class="error">{error}</p>
  {/if}
  <!-- A replan of a shown plan (e.g. per temperature-drag step) keeps the results in place
    instead of inserting this line above them every step; .main fades only if it runs long -->
  {#if planning && !computed_plan}
    <p class="progress" role="status">{progress_text}</p>
  {/if}
  {#if computed_plan && !error}
    <p class="summary">
      <strong>{@html sanitize_formula(computed_plan.target.formula)}</strong>
      in {computed_plan.chemical_system} at {computed_plan.conditions.temperature} K
      {#if computed_plan.target_stability.is_stable}
        (on the hull)
      {:else}
        <span class="warn">
          ({format_mev(computed_plan.target_stability.e_above_hull)} above hull →
          {computed_plan.target_stability.decomposition
            .map(({ phase }) => phase.formula)
            .join(` + `)})
        </span>
      {/if}: {plural(routes.length, `route`)} from {computed_plan.n_candidates} precursor sets,
      pool of
      {computed_plan.precursor_pool.length}
      ({computed_plan.precursor_pool.map((phase) => phase.formula).join(`, `)}).
    </p>
    {#each computed_plan.warnings as warning (warning)}
      <p class="warn">{warning}</p>
    {/each}

    <div class={[`main`, { replanning: planning }]} aria-busy={planning}>
      <RouteComparison
        {routes}
        {comparison_options}
        bind:shortlist_ids
        bind:selected_route_id />
      {#if show_opportunity_map}
        <OpportunityMap
          {entries}
          target={computed_plan.target.id}
          routes={map_routes}
          conditions={{ ...computed_plan.conditions, gas_provider: conditions.gas_provider }}
          selected_route_id={selected_route_id ?? undefined}
          on_conditions_change={(next_conditions, route_id) => {
            planning = true
            conditions = next_conditions
            if (route_id) selected_route_id = route_id
          }} />
      {/if}
      <details>
        <summary>Browse all {routes.length} ranked routes</summary>
        <RouteTable {routes} bind:selected_route_id />
      </details>
      {#if selected_route}
        {const { reaction, selectivity } = $derived(selected_route)}
        {const route_id = $derived(selected_route.id)}
        <section class="detail">
          <h3 class="equation">
            {#if selected_route.intermediate_step}
              <small>
                step 1:
                {@html format_equation_html(
                  selected_route.intermediate_step.reaction.equation,
                )}
              </small><br />
            {/if}
            {@html format_equation_html(reaction.equation)}
          </h3>
          <div class="detail-left">
            <dl class="metrics">
              {#each metrics as [label, value] (label)}
                <dt>{label}</dt>
                <dd
                  class={{
                    bad: label === `Selectivity margin` && selectivity.selectivity_margin > 0,
                  }}
                  title={label === `Score` ? score_tooltip : undefined}>
                  {value}
                </dd>
              {/each}
            </dl>
            <ul class="rationale">
              {#each selected_route.rationale as reason (reason)}<li>{reason}</li>{/each}
            </ul>
            <ReactionSlicePlot
              route={selected_route}
              on_point_hover={(data) => {
                // fires per pointermove: only a new point re-annotates the system hull
                const phase_id = data?.entry.entry_id
                if (phase_id === slice_hover?.phase_id && route_id === slice_hover?.route_id)
                  return
                slice_hover = phase_id ? { route_id, phase_id } : null
              }} />
            {#if show_hull && n_elements >= 2 && n_elements <= 4}
              <details bind:open={hull_open} class="system-hull">
                <summary>Explore the chemical-system hull</summary>
                {#if hull_open}
                  <ConvexHull
                    entries={hull_entries}
                    {highlighted_entries}
                    annotations={hull_annotations}
                    show_unstable_labels={false}
                    style="flex: 1; min-height: 520px" />
                {/if}
              </details>
            {/if}
          </div>
          <div class="detail-right">
            {#if selectivity.interfaces.length > 1}
              <h4>Pairwise interfaces</h4>
              <ul class="interfaces">
                {#each
                  selectivity.interfaces as iface (iface.precursors
                    .map((phase) => phase.id)
                    .join(`|`))
                }
                  <li class={{ good: iface.forms_target, bad: !iface.forms_target }}>
                    {@html sanitize_formula(iface.precursors[0].formula)} |
                    {@html sanitize_formula(iface.precursors[1].formula)} →
                    {@html sanitize_formula(
                      iface.first_product?.phase.formula ?? `no reaction`,
                    )}
                    {#if iface.first_product}
                      ({format_mev(iface.first_product.driving_force)})
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}

            <RecipeCard
              route={selected_route}
              bind:target_mass_g
              on_assumptions_change={(step, assumptions) => {
                experiment_choices[route_id] = {
                  ...experiment_choices[route_id],
                  [step]: assumptions,
                }
              }} />
          </div>
        </section>
      {/if}
    </div>
  {:else if !planning && !error}
    <EmptyState message="Provide thermodynamic entries and a target to plan a synthesis." />
  {/if}
</div>

<style>
  .synthesis-planner {
    display: grid;
    gap: 0.8em;
    min-width: 0;
    max-width: 100%;
    container-type: inline-size;
  }
  .synthesis-planner > * {
    min-width: 0;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6em 1.2em;
    align-items: center;
  }
  .controls label {
    display: flex;
    align-items: center;
    gap: 0.4em;
  }
  /* the UA's fixed 13.33px made fields smaller than their labels */
  .controls input[type='number'] {
    box-sizing: border-box;
    width: 5em;
    height: 1.7em;
    padding: 0 0.4em;
    border-radius: var(--border-radius, 3pt);
    font: inherit;
  }
  .controls input[type='range'] {
    width: 10em;
  }
  .controls :global(.menu-toggle) {
    padding: 0.25em 0.6em;
    border: 1px solid var(--border-color, #ddd);
    border-radius: var(--border-radius, 4px);
    background: var(--btn-bg, transparent);
    color: inherit;
  }
  .controls :global(.planner-menu) {
    padding: 2px 4px;
    gap: 0;
    left: 0;
    right: auto;
  }
  .menu-row {
    display: flex;
    align-items: center;
    gap: 0.4em;
    padding: 1px 4px;
    line-height: 1.3;
    white-space: nowrap;
  }
  .menu-row .formula {
    min-width: 2.6em;
  }
  .menu-row input[type='number'] {
    width: 5.5em;
    margin-left: auto;
  }
  .copy {
    margin-left: auto;
    display: flex;
    gap: 0.4em;
  }
  .summary,
  .warn,
  .error,
  .progress {
    margin: 0;
  }
  .warn {
    color: var(--warning-color, #b8860b);
    font-size: 0.9em;
  }
  .error {
    color: var(--error-color, #d62728);
  }
  .main {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 2em;
    transition: opacity 0.2s;
    &.replanning {
      opacity: 0.6;
      transition-delay: 0.15s;
    }
  }
  summary {
    cursor: pointer;
    font-weight: 500;
    padding: 0.4em 0;
  }
  .system-hull[open] {
    display: flex;
    flex-direction: column;
    flex: 1;
  }
  .detail {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 0.7em 1.5em;
    padding: 0.8em;
    border-radius: var(--border-radius, 4px);
    /* the tint groups it, no frame needed */
    background: var(--surface-bg, light-dark(#0000000a, #ffffff0d));
  }
  .detail .equation {
    grid-column: 1 / -1;
  }
  .detail-left,
  .detail-right {
    display: grid;
    gap: 0.7em;
    align-content: start;
    min-width: 0;
  }
  .detail-left {
    display: flex;
    flex-direction: column;
  }
  @container (max-width: 900px) {
    .detail {
      grid-template-columns: 1fr;
    }
  }
  .detail h3,
  .detail h4 {
    margin: 0;
  }
  .detail h3 small {
    font-weight: normal;
    color: var(--text-color-muted, #888);
  }
  .metrics {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 0.15em 0.8em;
    margin: 0;
    font-size: 0.9em;
  }
  .metrics dt {
    color: var(--text-color-muted, #888);
  }
  .metrics dd {
    margin: 0;
  }
  .good {
    color: var(--success-color, #2e8b57);
  }
  .bad {
    color: var(--error-color, #d62728);
  }
  .rationale,
  .interfaces {
    margin: 0;
    padding-left: 1.2em;
    font-size: 0.9em;
  }
</style>
