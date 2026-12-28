<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import type { GasSpecies, PhaseData } from '#lib/convex-hull/types.ts'
  import { DEFAULT_GAS_PRESSURES } from '#lib/convex-hull/types.ts'
  import { getAbortSignal } from 'svelte'
  import { TooltipValue } from '#lib/tooltip/index.ts'
  import { hover_tooltip } from '#lib/tooltip/hover.svelte.ts'
  import { to_error } from 'svelte-widgets/utils'
  import { compute_opportunity_map_async } from './opportunity-map-async.svelte.ts'
  import type { OpportunityCell, OpportunityRequest } from './opportunity-map.ts'
  import { solid_reactants } from './thermo.ts'
  import type { SynthesisConditions, SynthesisRoute } from './types.ts'

  interface Props {
    entries: PhaseData[]
    target: string
    routes: SynthesisRoute[]
    conditions: SynthesisConditions
    selected_route_id?: string
    on_conditions_change: (conditions: SynthesisConditions, route_id?: string) => void
  }
  let { entries, target, routes, conditions, selected_route_id, on_conditions_change }: Props =
    $props()
  let gas = $state<GasSpecies>(`O2`)
  let metric = $state(`selectivity`)
  let min_temperature = $state(300)
  let max_temperature = $state(1900)
  let min_log_pressure = $state(-8)
  let max_log_pressure = $state(0)
  let cells = $state<OpportunityCell[]>([])
  let pending = $state(false)
  let error = $state(``)
  const palette = [`#4e79a7`, `#e69f00`, `#9c6ade`, `#009e73`]
  // cycles past the palette; an unknown route (-1) is neutral
  const route_color = (idx: number): string | undefined =>
    idx < 0 ? undefined : palette[idx % palette.length]
  const scan_gas = $derived(
    conditions.open_species?.includes(gas) ? gas : conditions.open_species?.[0],
  )
  const active_route_id = $derived(
    routes.some(({ id: identifier }) => identifier === selected_route_id)
      ? selected_route_id
      : routes[0]?.id,
  )
  const range = (min: number, max: number) =>
    Array.from({ length: 9 }, (_, idx) => min + ((max - min) * idx) / 8)
  const temperatures = $derived(range(min_temperature, max_temperature))
  const log_pressures = $derived(range(min_log_pressure, max_log_pressure))
  const custom_provider = $derived(conditions.gas_provider)
  const fixed_pressures = $derived(
    Object.fromEntries(
      Object.entries(conditions.partial_pressures ?? {}).filter(
        ([species]) => species !== scan_gas,
      ),
    ),
  )
  // The scanned temperature and gas pressure are intentionally excluded: picking a cell
  // updates the planner without invalidating the sweep that produced it.
  const request_json = $derived(
    JSON.stringify({
      target,
      routes: routes.map(({ id: identifier, reaction }) => ({
        id: identifier,
        precursor_ids: solid_reactants(reaction).map(({ phase }) => phase.id),
      })),
      conditions: {
        open_species: conditions.open_species,
        partial_pressures: fixed_pressures,
      },
      gas: scan_gas,
      temperatures,
      log_pressures,
    }),
  )
  $effect(() => {
    // Pass phase data unchanged: JSON would turn invalid NaN energies into usable nulls.
    const request: OpportunityRequest = { ...JSON.parse(request_json), entries }
    if (!request.gas || !request.routes.length || custom_provider) {
      cells = []
      pending = false
      return
    }
    const signal = getAbortSignal()
    cells = []
    error = ``
    pending = true
    if (min_temperature >= max_temperature || min_log_pressure >= max_log_pressure) {
      error = `Each minimum must be smaller than its maximum.`
      pending = false
      return
    }
    compute_opportunity_map_async(request, undefined, { signal })
      .then((result) => {
        if (!signal.aborted) cells = result
      })
      .catch((cause: unknown) => {
        if (!signal.aborted) error = to_error(cause).message
      })
      .finally(() => {
        if (!signal.aborted) pending = false
      })
    return compute_opportunity_map_async.mount()
  })
  const best_route = (cell: OpportunityCell) =>
    cell.routes
      .filter(({ driving_force }) => driving_force < 0)
      .reduce<OpportunityCell[`routes`][number] | undefined>(
        (best, route) =>
          !best || route.selectivity_margin < best.selectivity_margin ? route : best,
        undefined,
      )
  const shown_route = (cell: OpportunityCell) =>
    metric === `preferred`
      ? best_route(cell)
      : cell.routes.find(({ id: identifier }) => identifier === active_route_id)
  // Shortlist index; -1 for no route or one outside the shortlist (stale sweep)
  const route_idx = (route?: { id: string }): number =>
    routes.findIndex(({ id: identifier }) => identifier === route?.id)
  const cell_color = (cell: OpportunityCell): string | undefined => {
    if (metric === `stability`)
      return `hsl(215, 65%, ${92 - 55 * Math.min(1, cell.e_above_hull / 0.3)}%)`
    const route = shown_route(cell)
    if (!route) return `#aaa`
    if (metric === `preferred`) return route_color(route_idx(route))
    const margin = route.selectivity_margin
    return `hsl(${margin < 0 ? 150 : 8}, 55%, ${90 - 40 * Math.min(1, Math.abs(margin) / 0.3)}%)`
  }
  const cell_label = (cell: OpportunityCell): string => {
    const route = shown_route(cell)
    const idx = route_idx(route)
    const route_text = !route
      ? `no downhill shortlisted route`
      : idx < 0
        ? `best route outside the shortlist`
        : `route ${idx + 1}: driving force ${format_num(route.driving_force * 1000, `.1f`)}, selectivity ${format_num(route.selectivity_margin * 1000, `.1f`)} meV/atom`
    return `${format_num(cell.temperature, `.0f`)} K; ${scan_gas} = ${format_num(cell.pressure, `.2~g`)} bar; target ${format_num(cell.e_above_hull * 1000, `.1f`)} meV/atom above hull; ${route_text}`
  }
  function apply_cell(cell: OpportunityCell) {
    if (!scan_gas) return
    on_conditions_change(
      {
        ...conditions,
        temperature: cell.temperature,
        partial_pressures: { ...conditions.partial_pressures, [scan_gas]: cell.pressure },
      },
      metric === `preferred` ? best_route(cell)?.id : undefined,
    )
  }
</script>

{#snippet tooltip_row(label: string | undefined, value: number, unit: string, format = `.1f`)}
  <div><TooltipValue {label} value={format_num(value, format)} {unit} /></div>
{/snippet}

<section class="opportunity-map" aria-label="Temperature–atmosphere opportunity map">
  <h3>Temperature–atmosphere opportunity map</h3>
  <p>
    Explore a fixed shortlist, then select a cell to apply its conditions everywhere. Solids
    retain their 0 K energies; only gas chemical potentials vary with temperature and partial
    pressure. This is a thermodynamic screening map, not a kinetic synthesis window.
  </p>
  {#if !scan_gas}
    <p>Enable an open gas to explore temperature and atmosphere dependence.</p>
  {:else if conditions.gas_provider}
    <p>
      The interactive sweep requires the built-in gas model; custom providers can be evaluated
      with the analysis API.
    </p>
  {:else if !routes.length}
    <p>Shortlist at least one route to explore its operating conditions.</p>
  {:else}
    <div class="map-controls">
      <label>
        Gas
        <select
          value={scan_gas}
          onchange={(event) => (gas = event.currentTarget.value as GasSpecies)}>
          {#each conditions.open_species ?? [] as species}
            <option value={species}>
              {species}
            </option>
          {/each}
        </select>
      </label>
      <label>
        Color
        <select value={metric} onchange={(event) => (metric = event.currentTarget.value)}>
          <option value="selectivity">Shortlist route selectivity</option>
          <option value="preferred">Best shortlist selectivity</option>
          <option value="stability">Target above hull</option>
        </select>
      </label>
      <label>
        Temperature (K)
        <input
          aria-label="Minimum map temperature"
          type="number"
          min="0"
          max="2000"
          bind:value={min_temperature} />–<input
          aria-label="Maximum map temperature"
          type="number"
          min="0"
          max="2000"
          bind:value={max_temperature} />
      </label>
      <label>
        log₁₀ pressure (bar)
        <input
          aria-label="Minimum map log pressure"
          type="number"
          min="-12"
          max="2"
          bind:value={min_log_pressure} />–<input
          aria-label="Maximum map log pressure"
          type="number"
          min="-12"
          max="2"
          bind:value={max_log_pressure} />
      </label>
    </div>
    {#if routes.some(({ kind }) => kind === `two_step`)}
      <p>
        Two-step routes show the final firing; first-stage feasibility must be checked
        separately.
      </p>
    {/if}
    {#if pending}
      <p role="status">Computing 81 conditions…</p>
    {:else if error}
      <p role="alert">
        {error}
      </p>
    {:else if cells.length}
      <div class="map-grid" aria-label="Conditions grid">
        <span>K / log₁₀ bar</span>
        {#each log_pressures as pressure}<span>{format_num(pressure, `.1~f`)}</span>{/each}
        {#each temperatures as temperature, row_idx}
          <span>{format_num(temperature, `.0f`)}</span>
          {#each cells.slice(row_idx * 9, (row_idx + 1) * 9) as cell}
            {#snippet cell_tooltip()}
              {const route = $derived(shown_route(cell))}
              {const idx = $derived(route_idx(route))}
              {@render tooltip_row(`Temperature`, cell.temperature, `K`, `.0f`)}
              {@render tooltip_row(scan_gas, cell.pressure, `bar`, `.2~g`)}
              {@render tooltip_row(`Target above hull`, cell.e_above_hull * 1000, `meV/atom`)}
              {#if route && idx >= 0}
                <div>Route {idx + 1}</div>
                {@render tooltip_row(`Driving force`, route.driving_force * 1000, `meV/atom`)}
                {@render tooltip_row(
                  `Selectivity`,
                  route.selectivity_margin * 1000,
                  `meV/atom`,
                )}
              {:else if route}
                Best route outside the shortlist
              {:else}
                No downhill shortlisted route
              {/if}
            {/snippet}
            <button
              type="button"
              style:background={cell_color(cell)}
              {@attach hover_tooltip(cell_tooltip, () => cell_color(cell))}
              aria-label={cell_label(cell)}
              aria-pressed={
                cell.temperature === conditions.temperature &&
                Math.abs(
                  Math.log10(
                    conditions.partial_pressures?.[scan_gas] ??
                      DEFAULT_GAS_PRESSURES[scan_gas],
                  ) - Math.log10(cell.pressure),
                ) < 1e-9
              }
              onclick={() => apply_cell(cell)}>
              {metric === `preferred` ? route_idx(best_route(cell)) + 1 || `–` : ``}
            </button>
          {/each}
        {/each}
      </div>
      {#if metric === `selectivity`}
        <p>
          Selectivity shown for:
          {
            routes.find(({ id: identifier }) => identifier === active_route_id)?.reaction
              .equation
          }
        </p>
      {/if}
      <p>
        {metric === `stability`
          ? `Darker blue = further above the hull (0–300 meV/atom).`
          : metric === `preferred`
            ? `Numbers identify shortlisted routes with the lowest selectivity margin among downhill reactions; this is not the weighted overall ranking. Gray = none downhill.`
            : `Green = target favored over competing products; red = competitors favored or reaction uphill. Darker = larger margin (0–300 meV/atom).`}
      </p>
      {#if metric === `preferred`}
        <ol>
          {#each routes as route, idx}
            <li style:border-color={route_color(idx)}>
              {route.reaction.equation}
            </li>
          {/each}
        </ol>
      {/if}
      <p>
        Hover or focus a cell for energies. Selectivity compares energy per reacting-mixture
        atom; energy above hull is per target atom. Other gas pressures remain fixed.
      </p>
    {/if}
  {/if}
</section>

<style>
  h3 {
    margin: 0;
    font-size: var(--viewer-title-font-size);
  }
  p {
    font-size: 0.85em;
  }
  .map-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.7em;
    align-items: center;
    label {
      display: flex;
      align-items: center;
      gap: 0.3em;
      max-width: 100%;
    }
    input {
      width: 5.5em;
      min-width: 0;
    }
  }
  .map-grid {
    display: grid;
    grid-template-columns: 6em repeat(9, minmax(0, 1fr));
    gap: 3px;
    margin-top: 1em;
    span {
      font-size: 0.75em;
      align-self: center;
      text-align: center;
    }
    button {
      min-width: 0;
      min-height: 28px;
      border: 1px solid #8885;
      border-radius: 2px;
      color: #111;
      padding: 0;
      &:hover,
      &:focus-visible,
      &[aria-pressed='true'] {
        outline: 2px solid var(--text-color, #222);
        outline-offset: 1px;
        z-index: 1;
      }
    }
  }
  li {
    border-left: 1em solid;
    padding-left: 0.5em;
    font-size: 0.85em;
  }
</style>
