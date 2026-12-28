<script lang="ts">
  import { goto } from '$app/navigation'
  import { page } from '$app/state'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { Database, Globe, Link } from 'svelte-widgets/icons'
  import {
    detect_provider_from_id,
    encode_structure_id,
    fetch_optimade_providers,
    fetch_optimade_structure,
    fetch_suggested_structures,
  } from '#lib/api/optimade.ts'
  import type { OptimadeProvider, OptimadeStructure } from '#lib/api/optimade.ts'
  import { Composition, get_electro_neg_formula } from '#lib/composition/index.ts'
  import { Structure, type AnyStructure } from '#lib/structure/index.ts'
  import { optimade_to_structure } from '#lib/structure/parse.ts'
  import { latest_load } from '#site/state.svelte.ts'
  import { onMount, untrack } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'
  import { tooltip } from 'svelte-widgets/attachments'

  // Without props the viewer is driven by the /optimade-[slug] route and keeps the URL in sync
  let {
    structure_id: init_structure_id,
    selected_provider: init_provider,
    ...rest
  }: {
    structure_id?: string
    selected_provider?: string
  } & HTMLAttributes<HTMLDivElement> = $props()
  const routed = untrack(() => !init_structure_id && !init_provider)

  let structure = $state<AnyStructure | null>(null)
  let loading_struct = $state(false)
  let loading_suggestions = $state(false)
  let suggestions_error = $state<string | null>(null)
  let struct_error = $state<string | null>(null)
  let available_providers = $state<OptimadeProvider[]>([])
  let providers_error = $state<string | null>(null)
  // Initialized from props but mutated by user interactions, hence $state + untrack
  let selected_db = $state(untrack(() => init_provider ?? `mp`))
  let input_value = $state(untrack(() => init_structure_id ?? ``))
  let suggested_structures = $state<OptimadeStructure[]>([])
  let structure_id = $derived(input_value.trim())
  let provider_config = $derived(
    available_providers.find((provider) => provider.id === selected_db),
  )

  onMount(load_providers)

  // Route slug (e.g. /optimade-mp-149 or /optimade-cod-1000000) picks provider + id
  $effect(() => {
    if (!routed || available_providers.length === 0) return
    // SvelteKit has already decoded params, including literal percent signs in an ID.
    const route_id = page.params.slug ?? ``
    const provider = detect_provider_from_id(route_id, available_providers)
    if (provider) selected_db = provider
    input_value = route_id
  })

  // Suggestions follow the provider only (not every structure navigation within it)
  $effect(() => {
    if (available_providers.length > 0) void load_suggested_structures()
  })
  $effect(() => {
    if (!structure_id) {
      structure_loads.cancel()
      structure = null
      struct_error = null
      loading_struct = false
    } else if (available_providers.length > 0) void load_structure_data()
  })

  async function load_providers() {
    providers_error = null
    available_providers = await fetch_optimade_providers().catch((err) => {
      console.error(`Failed to load providers:`, err)
      providers_error = `Failed to load providers. Click Retry to try again.`
      return []
    })
  }

  // Every keystroke/provider switch starts a fetch; only the latest may write back, else a
  // slow older response lands on top of a newer one. A failed load clears the old structure.
  const structure_loads = latest_load()
  async function load_structure_data() {
    const is_current = structure_loads.start()
    loading_struct = true
    struct_error = null
    try {
      const data = await fetch_optimade_structure(
        structure_id,
        selected_db,
        available_providers,
      )
      if (is_current()) structure = optimade_to_structure(data)
    } catch (error) {
      if (!is_current()) return
      structure = null
      struct_error = `Failed to load structure: ${error}`
    } finally {
      if (is_current()) loading_struct = false
    }
  }

  const suggestion_loads = latest_load()
  async function load_suggested_structures() {
    const is_current = suggestion_loads.start()
    loading_suggestions = true
    suggestions_error = null
    suggested_structures = []
    try {
      const structures = await fetch_suggested_structures(selected_db, available_providers, 12)
      if (is_current()) suggested_structures = structures
    } catch (error) {
      if (is_current()) suggestions_error = `Failed to load suggestions: ${error}`
    } finally {
      if (is_current()) loading_suggestions = false
    }
  }

  function navigate_to_structure(identifier: string) {
    input_value = identifier
    if (routed) void goto(`/optimade-${encode_structure_id(identifier)}`, { reset: false })
  }
</script>

<div class="input-section">
  <input
    class="structure-input"
    placeholder="Enter structure ID"
    aria-label="Structure ID"
    bind:value={input_value}
    onkeydown={(event) => {
      // like the disabled Fetch button: an empty ID would navigate to the /optimade- 404
      if (event.key === `Enter` && structure_id && !loading_struct) {
        navigate_to_structure(structure_id)
      }
    }} />
  <button
    class="fetch-button"
    onclick={() => navigate_to_structure(structure_id)}
    disabled={loading_struct || !structure_id}>
    {loading_struct ? `Loading...` : `Fetch`}
  </button>
</div>

<div class="main-layout full-bleed" {...rest}>
  <div class="db-column">
    <h3 id="providers">
      Providers
      <span style="font-weight: lighter">({available_providers.length})</span>
    </h3>

    {#if providers_error}
      <div class="error-message">
        <p>{providers_error}</p>
        <button class="retry-button" onclick={load_providers}>Retry</button>
      </div>
    {:else if available_providers.length === 0}
      <p>Loading providers...</p>
    {:else}
      <div class="db-grid">
        {#each available_providers as { id: identifier, attributes } (identifier)}
          <div class={{ selected: identifier === selected_db }}>
            <button
              class="db-select"
              {@attach tooltip({ content: attributes.name })}
              onclick={() => {
                selected_db = identifier
                input_value = ``
              }}>
              <Icon icon={Database} />
              {identifier}
            </button>
            <a
              href={attributes.base_url}
              title="API"
              target="_blank"
              rel="noopener noreferrer">
              <Icon icon={Link} />
            </a>
            {#if attributes.homepage}
              <a
                href={attributes.homepage}
                title="Home"
                target="_blank"
                rel="noopener noreferrer">
                <Icon icon={Globe} />
              </a>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>

  <div class="suggestions-column">
    {#if suggestions_error}
      <p class="error-message" role="alert">{suggestions_error}</p>
    {/if}
    {#if loading_suggestions || suggested_structures.length > 0}
      <h3 id="suggested-structures">
        Suggested Structures
        <span style="font-weight: lighter">({suggested_structures.length})</span>
      </h3>
      {#if loading_suggestions}
        <p>Loading...</p>
      {:else}
        <div class="structure-suggestions">
          {#each suggested_structures as struct (struct.id)}
            {const formula = $derived(
              get_electro_neg_formula(struct.attributes.chemical_formula_descriptive ?? ``),
            )}
            <button onclick={() => navigate_to_structure(struct.id)}>
              <span style="font-family: var(--font-mono)">{struct.id}</span>
              {#if formula}
                <span style="font-weight: lighter">{@html sanitize_label(formula)}</span>
              {/if}
              {#if struct.attributes.chemical_formula_descriptive}
                <Composition
                  composition={struct.attributes.chemical_formula_descriptive}
                  mode="pie"
                  style="min-height: 80px; height: 80px; grid-row: 1/span 2; grid-column: 2" />
              {/if}
            </button>
          {/each}
        </div>
      {/if}
    {/if}
  </div>

  <div class="structure-column">
    {#if struct_error}
      <div class="error-message">
        <p>{struct_error}</p>
      </div>
    {/if}

    {#if loading_struct}
      <p>Loading structure from {provider_config?.attributes.name}...</p>
    {/if}

    {#if structure}
      <h2 style="margin: 0 2pt 10pt">
        {@html sanitize_label(get_electro_neg_formula(structure))}
        {#if structure_id}
          <span>({structure_id})</span>
        {/if}
      </h2>
      <Structure {structure} style="height: 100%" />
    {/if}
  </div>
</div>

<style>
  .input-section {
    display: flex;
    gap: 0.5em;
    margin-bottom: 1.5em;
    justify-content: center;
  }
  .structure-input {
    flex: 1;
    max-width: 400px;
    padding: 0.4em 0.6em;
    font-size: max(16px, 0.95em); /* iOS Safari zooms to smaller focused fields */
    border-radius: 4pt;
    border: 1px solid var(--border-color);
    background: var(--surface-bg);
  }
  .fetch-button,
  .retry-button {
    padding: 0.4em 0.8em;
    font-size: 0.95em;
    border-radius: 4pt;
    border: 1px solid var(--border-color);
    background: var(--btn-bg);
  }
  .fetch-button:hover {
    background: var(--btn-bg-hover);
  }
  .main-layout {
    display: grid;
    grid-template-columns: minmax(250px, 280px) minmax(280px, 320px) 1fr;
    gap: clamp(1em, 2vw, 1.5em);
    max-height: 80vh;
  }
  .db-column,
  .suggestions-column,
  .structure-column {
    max-height: inherit;
  }
  .db-column h3,
  .suggestions-column h3 {
    margin: 0 0 0.75em;
    padding: 0.5em 0 0 0;
  }
  .db-grid {
    display: grid;
    gap: 6pt;
    overflow-y: auto;
    height: 100%;
  }
  .db-grid div {
    display: flex;
    align-items: center;
    gap: 6pt;
    padding: 0.3em 0.5em;
    border: 1px solid var(--border-color);
    border-radius: 4pt;
  }
  .db-grid div:hover {
    background: var(--btn-bg-hover);
  }
  .db-grid div.selected {
    border: 1px solid var(--accent-color);
  }
  .db-select {
    display: flex;
    align-items: center;
    gap: 6pt;
    background: none;
    font: inherit;
    flex: 1;
  }
  .db-grid a {
    padding: 2pt;
    border-radius: 3pt;
    font-size: 0.9em;
  }
  .db-grid a:hover {
    background: var(--btn-bg-hover);
  }
  .structure-suggestions {
    display: grid;
    gap: 0.5em;
    overflow-y: auto;
    height: 100%;
  }
  .structure-suggestions button {
    display: grid;
    justify-content: space-between;
    gap: 0.75em;
    align-items: center;
    padding: 0.5em 0.75em;
    border: 1px solid var(--border-color);
    border-radius: 4pt;
    background: none;
    font: inherit;
    text-align: left;
  }
  .structure-suggestions button:hover {
    background: var(--btn-bg-hover);
  }
  .structure-column h2 span {
    font-weight: lighter;
    color: var(--text-color-muted);
  }
  .error-message {
    text-align: center;
    color: var(--error-color);
    margin: 1em 0;
  }
  @media (max-width: 1250px) {
    .main-layout {
      grid-template-columns: 1fr 1fr;
      grid-template-rows: auto 1fr;
    }
    .structure-column {
      grid-column: 1 / -1;
      order: -1;
    }
  }
  @media (max-width: 600px) {
    .main-layout {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
