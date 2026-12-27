<script lang="ts">
  import { extract_formula_elements } from '#lib/composition/parse.ts'
  import { type ChemicalElement, element_data } from '#lib/element/index.ts'
  import { PeriodicTable } from '#lib/periodic-table/index.ts'
  import {
    type EnergyUnit,
    LENGTH_UNITS,
    type LengthUnit,
    type PseudopotentialEntry,
    type PseudopotentialSource,
    type PseudopotentialView,
    PseudopotentialViewer,
    source_of,
  } from '#lib/pseudopotential/index.ts'
  import { ENERGY_UNITS, VIEW_LABELS } from '#lib/pseudopotential/curves.ts'
  import {
    dojo_file,
    dojo_files,
    DOJO_SETS,
    type DojoSetName,
    load_dojo_file,
  } from '#site/pseudopotentials/pseudo-dojo.ts'
  import { url_state } from 'svelte-widgets/browser'
  import { format_num } from 'svelte-widgets/format'
  import { to_error } from 'svelte-widgets/utils'
  import { onMount } from 'svelte'

  const COLORINGS = {
    cutoff: `Suggested cutoff`,
    delta: `Delta gauge`,
    delta_norm: `Normalized delta gauge`,
    lattice_error: `Lattice constant error`,
  }
  // Mirrored to the URL
  const params = $state({
    set: `PBE` as DojoSetName,
    element: `O`,
    pins: ``, // ids of pinned PseudoDojo files, separated by spaces
    compound: ``,
    view: `orbitals` as PseudopotentialView,
    channel: ``,
    shape: 0,
    isovalue: 20,
    core: true,
    length_unit: `Å` as LengthUnit,
    energy_unit: `eV` as EnergyUnit,
    color_by: `cutoff` as keyof typeof COLORINGS,
  })
  url_state(params, {
    set: DOJO_SETS,
    element: new Set(element_data.map(({ symbol }) => symbol)),
    view: VIEW_LABELS,
    shape: [0, 6, 1],
    isovalue: [1, 90, 1],
    length_unit: LENGTH_UNITS,
    energy_unit: ENERGY_UNITS,
    color_by: COLORINGS,
  })
  const files_of = (symbol: string) => dojo_files(params.set, symbol)
  const files = $derived(files_of(params.element))
  // Links can't hold the user's own files
  let pinned = $state.raw<PseudopotentialSource[]>([])
  const pin = (sources: PseudopotentialSource[]) => {
    pinned = sources
    params.pins = sources.flatMap(({ id }) => id ?? []).join(` `)
  }
  let dropped = $state.raw<PseudopotentialSource[]>([])
  let pseudopotentials = $state.raw<PseudopotentialEntry[]>([])
  let loading = $state(true)
  let error = $state<string>()

  // === Colors of the periodic table ===
  // `dropped` until another is picked. Not in `params`: a link can't hold files.
  let color_dropped = $state(false)
  type Coloring = typeof params.color_by | `dropped`
  const score_of = (
    key: Coloring,
    { tests, wfc_cutoff }: Pick<PseudopotentialSource, `tests` | `wfc_cutoff`>,
  ) => {
    if (key !== `cutoff` && key !== `dropped`) return tests?.[key]
    const cutoff = key === `cutoff` ? tests?.cutoffs?.normal : wfc_cutoff
    return cutoff && cutoff * ENERGY_UNITS[params.energy_unit]
  }
  const dropped_by_element = $derived(Object.groupBy(dropped, (source) => source.element))
  const scores_by = (key: Coloring, symbol: string) =>
    (key === `dropped` ? (dropped_by_element[symbol] ?? []) : files_of(symbol)).map(
      (file) => ({ label: file.label, score: score_of(key, file) }),
    )
  // Only the PBE set was tested against all-electron results
  const colorings = $derived(
    Object.entries({ ...COLORINGS, dropped: `Lowest cutoff of your files` }).filter(([key]) =>
      element_data.some(({ symbol }) =>
        scores_by(key as Coloring, symbol).some(({ score }) => score !== undefined),
      ),
    ),
  )
  const color_by = $derived.by((): Coloring => {
    if (color_dropped) return `dropped`
    return colorings.some(([key]) => key === params.color_by) ? params.color_by : `cutoff`
  })
  const TEST_UNITS: Partial<Record<Coloring, string>> = {
    delta: `meV`,
    delta_norm: `meV`,
    lattice_error: `%`,
  }
  const score_unit = $derived(TEST_UNITS[color_by] ?? params.energy_unit)
  const scores_of = (symbol: string) => scores_by(color_by, symbol)
  // Tiles split where the stringent file scores differently
  const heatmap_values = $derived(
    Object.fromEntries(
      element_data.map(({ symbol }) => {
        const found = scores_of(symbol).map(({ score }) => score ?? Infinity)
        const shown = color_by === `dropped` ? [Math.min(...found)] : found.slice(0, 2)
        const [first = null, second = first] = shown.map((score) =>
          score === Infinity ? null : score,
        )
        return [symbol, first === second ? first : [first, second]]
      }),
    ),
  )
  const can_pick = ({ symbol }: ChemicalElement) =>
    files_of(symbol).length > 0 || symbol in dropped_by_element
  const unavailable = $derived(
    Object.fromEntries(
      element_data
        .filter((chem_element) => !can_pick(chem_element))
        .map(({ symbol }) => [symbol, `rgba(128, 128, 128, 0.15)`]),
    ),
  )

  // === Cutoff of a compound ===
  // Highest first: a calculation needs that of its most demanding element
  const compound = $derived.by(() => {
    if (!params.compound.trim()) return undefined
    try {
      const symbols = extract_formula_elements(params.compound, { sorted: false })
      const kinds = [`standard`, `stringent`, ...(dropped.length > 0 ? [`your`] : [])]
      const needs = kinds.map((kind) => {
        const cutoffs = symbols.map((symbol) => {
          const scores = scores_by(kind === `your` ? `dropped` : `cutoff`, symbol)
            // Eu has a semicore file alone
            .filter(
              ({ label }) =>
                kind === `your` ||
                label.endsWith(kind) ||
                (files_of(symbol).length === 1 && label === `semicore`),
            )
            .map(({ score }) => score ?? Infinity)
          return { symbol, cutoff: Math.min(...scores) }
        })
        const known = cutoffs.filter(({ cutoff }) => cutoff < Infinity)
        return {
          kind,
          cutoffs: known.toSorted((first, second) => second.cutoff - first.cutoff),
          unknown: cutoffs.flatMap(({ symbol, cutoff }) =>
            cutoff < Infinity ? [] : [symbol],
          ),
        }
      })
      return { needs }
    } catch (exc) {
      return { error: to_error(exc).message }
    }
  })
  const in_table = (energy: number) => format_num(energy, `.3~r`)

  // === Loading ===
  // The last element stays up while the next one loads, which keeps each pane's view
  $effect(() => {
    let stale = false
    ;[loading, error] = [true, undefined]
    Promise.all(files.map(load_dojo_file))
      .then((entries) => {
        if (stale) return
        pseudopotentials = entries
        if (entries.length === 0 && !(params.element in dropped_by_element))
          error = `No ${params.element} file in the ${DOJO_SETS[params.set].label} set`
      })
      .catch((exc) => {
        if (stale) return
        pseudopotentials = []
        error = `Can't load ${params.element}: ${to_error(exc).message}`
      })
      .finally(() => stale || (loading = false))
    return () => (stale = true)
  })
  // Pins of a link, once: below url_state, which has read them by now
  onMount(async () => {
    const linked = params.pins.split(` `).flatMap((id) => dojo_file(id) ?? [])
    const results = await Promise.allSettled(linked.map(load_dojo_file))
    const sources = results.flatMap((result) => {
      if (result.status === `rejected`) {
        error = `Can't load a pinned file: ${to_error(result.reason).message}`
        return []
      }
      return [source_of(result.value)]
    })
    // keeps pins that failed to load in the link, unless others were made meanwhile
    if (pinned.length > 0) pin([...sources, ...pinned])
    else pinned = sources
  })
  // The files under a resting pointer, so that a click shows them at once
  let hovered = $state.raw<ChemicalElement | null>(null)
  $effect(() => {
    const next = hovered ? files_of(hovered.symbol) : []
    const timer = setTimeout(() => {
      for (const file of next) load_dojo_file(file).catch(() => {}) // the click reports it
    }, 80)
    return () => clearTimeout(timer)
  })
</script>

<h1 id="pseudopotentials">Pseudopotentials</h1>

<p class="demo-intro">
  A pseudopotential replaces an atom's core electrons and nucleus with a smoother potential, so
  plane-wave codes like Quantum ESPRESSO need far fewer plane waves. The isosurfaces show the
  resulting pseudo-orbitals. Outside the gray core sphere they match the all-electron orbitals,
  inside they are free to be smooth.
</p>
<p class="demo-intro">
  Pick an element to compare its <a href="https://www.pseudo-dojo.org">PseudoDojo</a> files,
  and pin a file to keep it while you look at others. Split tiles have the standard file in the
  top left and the stringent one, often with a smaller core and higher cutoff, in the bottom
  right. Click a colored box above a scene to see that orbital. A magnet marks unpaired
  electrons.
</p>
<p class="demo-intro">
  Drop your own UPF or VASP POTCAR files, or a whole folder like <code>potpaw_PBE.64</code>,
  onto the viewer. VASP's license does not allow this page to include its potentials. Yours are
  read in your browser and uploaded nowhere.
</p>
<p class="demo-intro">
  The files are the norm-conserving
  <a href="https://github.com/PseudoDojo">PBE and PBEsol sets</a> (ONCVPSP v0.4), each also
  with spin-orbit coupling, licensed
  <a href="https://creativecommons.org/licenses/by/4.0">CC BY 4.0</a>. Cite
  <a href="https://doi.org/10.1016/j.cpc.2018.01.012">van Setten et al. (2018)</a> and
  <a href="https://doi.org/10.1103/PhysRevB.88.085117">Hamann (2013)</a> when using them.
</p>

<div class="table-controls">
  <label>
    Set
    <select bind:value={params.set}>
      {#each Object.entries(DOJO_SETS) as [key, { label }] (key)}
        <option value={key}>{label}</option>
      {/each}
    </select>
  </label>
  <label>
    Color by
    <select
      bind:value={
        () => color_by,
        (key) => {
          color_dropped = key === `dropped`
          if (key !== `dropped`) params.color_by = key
        }
      }>
      {#each colorings as [key, label] (key)}<option value={key}>{label}</option>{/each}
    </select>
  </label>
  <label title="A calculation needs the highest cutoff among the elements in it">
    Cutoff of a compound
    <input bind:value={params.compound} placeholder="LiFePO4" size="12" />
  </label>
  {#if compound?.error}
    <output>{compound.error}</output>
  {:else if compound?.needs}
    <output>
      {#each compound.needs as { kind, cutoffs, unknown } (kind)}
        {const [highest] = $derived(cutoffs)}
        <span>
          {#if highest}
            <strong>{in_table(highest.cutoff)} {params.energy_unit}</strong> with {kind} files:
            {cutoffs.map(({ symbol, cutoff }) => `${symbol} ${in_table(cutoff)}`).join(`, `)}
            {#if unknown.length > 0}(none known for {unknown.join(`, `)}){/if}
          {:else}
            No cutoffs of {kind} files for {unknown.join(`, `)}
          {/if}
        </span>
      {/each}
    </output>
  {/if}
</div>

<PeriodicTable
  tile_props={{ show_name: false, show_number: false }}
  lanth_act_tiles={[]}
  bind:active_element={hovered}
  active_elements={element_data.filter(({ symbol }) => symbol === params.element)}
  color_overrides={unavailable}
  {heatmap_values}
  color_scale={
    color_by === `lattice_error`
      ? { scheme: `interpolateRdBu`, symmetric: true }
      : `interpolateViridis`
  }
  color_bar={{ title: `${new Map(colorings).get(color_by)} (${score_unit})` }}
  on_activate={(chem_element) => {
    if (can_pick(chem_element)) params.element = chem_element.symbol
  }}
  style="max-width: 560px; margin-block-end: 1.5em;">
  {#snippet tooltip({ element: chem_element })}
    {const listed = $derived(scores_of(chem_element.symbol))}
    {chem_element.name}
    {#if can_pick(chem_element)}
      {#each listed.slice(0, 8) as { label, score } (label)}
        <br /><small>
          {label}:
          {score === undefined
            ? color_by === `dropped`
              ? `no cutoff given`
              : `not tested`
            : `${format_num(score, `.3~r`)} ${score_unit}`}
        </small>
      {:else}
        <br /><small>none of your files</small>
      {/each}
      {#if listed.length > 8}<br /><small>and {listed.length - 8} more</small>{/if}
    {:else}
      <br /><small>no file</small>
    {/if}
  {/snippet}
</PeriodicTable>

{#if error}
  <p role="alert">{error}</p>
{/if}
<div aria-busy={loading} style:opacity={loading ? 0.5 : undefined}>
  <PseudopotentialViewer
    {pseudopotentials}
    bind:element={params.element}
    bind:dropped={
      () => dropped,
      (sources) => {
        dropped = sources
        color_dropped = sources.some(({ wfc_cutoff }) => wfc_cutoff)
      }
    }
    bind:pinned={() => pinned, pin}
    bind:view={params.view}
    bind:channel={params.channel}
    bind:shape_idx={params.shape}
    bind:isovalue_percent={params.isovalue}
    bind:show_core={params.core}
    bind:length_unit={params.length_unit}
    bind:energy_unit={params.energy_unit} />
</div>

<style>
  .table-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 6pt 14pt;
    align-items: center;
    margin-block-end: 1em;
    output {
      display: grid;
      flex-basis: 100%;
    }
  }
</style>
