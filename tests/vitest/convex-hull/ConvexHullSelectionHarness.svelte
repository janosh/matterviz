<script lang="ts">
  import { ConvexHull, MAGNETIC_ORDERING_CATEGORY } from '#lib/convex-hull/index.ts'
  import type { ConvexHullEntry, HullModel, PhaseData } from '#lib/convex-hull/index.ts'
  import type { D3InterpolateName } from '#lib/colors/index.ts'

  const elements_by_dim = {
    '2d': [`Li`, `O`],
    '3d': [`Li`, `O`, `Na`],
    '4d': [`Li`, `O`, `Na`, `Cl`],
  } as const

  let {
    dim,
    include_element_refs = true,
    allow_file_drop = true,
    start_missing = false,
  }: {
    dim: keyof typeof elements_by_dim
    include_element_refs?: boolean
    allow_file_drop?: boolean
    start_missing?: boolean
  } = $props()
  const entries_for = (prefix: string): PhaseData[] => {
    const elements = elements_by_dim[dim]
    const composition = Object.fromEntries(elements.map((element) => [element, 1]))
    return [
      ...(include_element_refs ? elements : []).map((element) => ({
        composition: { [element]: 1 },
        energy: 0,
        entry_id: `${prefix}-${element.toLowerCase()}`,
        e_above_hull: 0,
      })),
      {
        composition,
        energy: -1,
        e_form_per_atom: -0.5, // places the compound without element refs
        entry_id: `${prefix}-compound`,
        e_above_hull: 0.1,
      },
    ]
  }

  let entries = $derived<PhaseData[] | undefined>(
    start_missing ? undefined : entries_for(`old`),
  )
  let hull = $state<{ get_model: () => HullModel | undefined }>()
  const model = $derived(hull?.get_model())
  const stable_entries = $derived(model?.entries.filter((entry) => entry.is_stable) ?? [])
  const unstable_entries = $derived(model?.entries.filter((entry) => !entry.is_stable) ?? [])
  // Plain (deeply-proxied) $state, matching how the demo binds selected_entry: the
  // component writing a raw plot entry back through this binding re-proxies it, which
  // used to loop the selection effect forever (raw !== proxy → effect_update_depth_exceeded)
  let entry_category = $state<typeof MAGNETIC_ORDERING_CATEGORY | null>(
    MAGNETIC_ORDERING_CATEGORY,
  )
  let selected_entry = $state<ConvexHullEntry | null>(null)
  let loaded_file = $state(``) // on_file_load's source, as `filename < source_filename`
  // Read by the draw code but only reachable through `config`, so it exercises whether the
  // renderer's repaint list covers config as well as the individual toggles.
  let config = $state({ show_labels: true })
  // Stability mode, where the point colours ignore it: only the hull faces read color_scale
  let color_scale = $state<D3InterpolateName>(`interpolateViridis`)
</script>

<button
  type="button"
  data-testid="replace-convex-entries"
  onclick={() => (entries = entries_for(`new`))}
>
  Replace Entries
</button>
<button type="button" data-testid="clear-convex-entries" onclick={() => (entries = undefined)}>
  Clear Entries
</button>
<button
  type="button"
  data-testid="refresh-convex-entries"
  onclick={() => (entries = entries_for(`old`))}
>
  Refresh Entries
</button>
<span data-testid="selected-entry">{selected_entry?.entry_id ?? `none`}</span>
<span data-testid="loaded-file">{loaded_file}</span>
<span data-testid="stable-count">{stable_entries.length}</span>
<span data-testid="unstable-count">{unstable_entries.length}</span>
<button
  type="button"
  data-testid="select-entry"
  onclick={() =>
    // with element refs the compound sits above the hull, so prefer an unstable entry;
    // without them the only stable entries are the refs the pipeline synthesizes
    (selected_entry =
      (include_element_refs ? unstable_entries[0] : undefined) ?? stable_entries[0] ?? null)}
>
  Select Entry
</button>

<button
  type="button"
  data-testid="toggle-hull-labels"
  onclick={() => (config = { ...config, show_labels: !config.show_labels })}
>
  Toggle Labels
</button>

<button
  type="button"
  data-testid="toggle-hull-category"
  onclick={() => (entry_category = entry_category ? null : MAGNETIC_ORDERING_CATEGORY)}
>
  Toggle Category
</button>

<button
  type="button"
  data-testid="toggle-hull-color-scale"
  onclick={() =>
    (color_scale =
      color_scale === `interpolateViridis` ? `interpolatePlasma` : `interpolateViridis`)}
>
  Toggle Color Scale
</button>

<ConvexHull
  {entries}
  {config}
  {color_scale}
  color_mode="stability"
  {entry_category}
  {allow_file_drop}
  on_file_load={(loaded) => {
    entries = loaded.entries
    loaded_file = `${loaded.filename} < ${loaded.source_filename}`
  }}
  bind:selected_entry
  bind:this={hull}
/>
