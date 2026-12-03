<script module lang="ts">
  import { SvelteMap } from 'svelte/reactivity'
  import { untrack } from 'svelte'
  import type { Attachment } from 'svelte/attachments'
  import type { RowData } from 'svelte-widgets/table'
  import { to_error } from 'svelte-widgets/utils'
  import { display_idx } from '#lib/labels.ts'
  import type { Column } from '#lib/table/index.ts'
  import { PROP_PREFIX, property_column } from '#lib/structure/site-table.ts'
  import { is_disordered_site } from '#lib/structure/partial-occupancy.ts'
  import type { NumericFrame } from './frame.ts'
  import type { TrajectoryMetadata, TrajectoryRun } from './index.ts'

  const LABEL_PREFIX = `label_`
  // Varying properties lead in this order (substring match on the lower-cased key), the first
  // few show and the column toggle reveals the rest (constant ones are left out)
  const PROPERTY_PRIORITY = [`energy`, `volume`, `density`, `pressure`, `temperature`]
  const MAX_SHOWN_PROPERTIES = 3
  // Above this many sites per frame (frame 0's count), visible rows are not decoded for their
  // site count and disorder: dozens of large frames per scroll would stall the table
  const MAX_DECODE_SITES = 5000
  // Decoding yields to rendering after this long
  const DECODE_BUDGET_MS = 8

  const property_rank = (key: string): number => {
    const rank = PROPERTY_PRIORITY.findIndex((token) => key.toLowerCase().includes(token))
    return rank === -1 ? PROPERTY_PRIORITY.length : rank
  }

  // Row objects are immutable and outlive mirror updates, so each is flattened once and the
  // table's search cache (keyed by row object) stays warm while rows stream in
  const flat_rows = new WeakMap<TrajectoryMetadata, RowData>()
  const flat_row = (entry: TrajectoryMetadata): RowData => {
    const cached = flat_rows.get(entry)
    if (cached) return cached
    const { frame_number, step, properties, labels } = entry
    const row: RowData = { frame_idx: frame_number, frame: display_idx(frame_number), step }
    for (const [key, value] of Object.entries(labels ?? {}))
      row[`${LABEL_PREFIX}${key}`] = value
    // `Step` duplicates the step column
    for (const [key, value] of Object.entries(properties))
      if (key !== `Step`) row[`${PROP_PREFIX}${key}`] = value
    flat_rows.set(entry, row)
    return row
  }

  // One pass over the rows: the table rows, the label keys present (union, first-seen order),
  // whether any step differs from its frame index, and the properties that vary
  const frames_table = (entries: readonly TrajectoryMetadata[]) => {
    const label_keys = new Set<string>()
    const first_values = new Map<string, number>()
    const varying = new Set<string>()
    let step_differs = false
    const rows = entries.map((entry) => {
      for (const key of Object.keys(entry.labels ?? {})) label_keys.add(key)
      for (const [key, value] of Object.entries(entry.properties)) {
        if (key === `Step` || varying.has(key)) continue
        const first = first_values.get(key)
        if (first === undefined) first_values.set(key, value)
        else if (!Object.is(first, value)) varying.add(key)
      }
      step_differs ||= entry.step !== entry.frame_number
      return flat_row(entry)
    })
    const property_keys = [...varying].toSorted(
      (key_a, key_b) => property_rank(key_a) - property_rank(key_b),
    )
    return { rows, label_keys: [...label_keys], step_differs, property_keys }
  }

  type FrameSummary = { n_sites: number; disordered: boolean } | { error: string }

  const summarize_frame = ({ sites }: Pick<NumericFrame, `sites`>): FrameSummary => ({
    n_sites: sites.length,
    // Atomic numbers only: every site one fully occupied element
    disordered: !(sites instanceof Uint8Array) && sites.some(is_disordered_site),
  })

  // Lazily decoded site counts and disorder of one run's frames: rows on screen request theirs
  // and withdraw the request when scrolled away before it ran, so a fast scroll through 80k
  // frames decodes only where it stops. One frame at a time, yielding to rendering.
  const create_frame_summaries = (run: TrajectoryRun) => {
    const summaries = new SvelteMap<number, FrameSummary>()
    const queued = new Set<number>()
    const controller = new AbortController()
    const { signal } = controller
    let draining = false
    const drain = async (): Promise<void> => {
      try {
        while (queued.size > 0 && !signal.aborted) {
          const deadline = performance.now() + DECODE_BUDGET_MS
          for (const frame_idx of queued) {
            queued.delete(frame_idx)
            let summary: FrameSummary
            try {
              summary = summarize_frame(
                await run.read_frame(frame_idx, signal, { vectors: [] }),
              )
            } catch (error) {
              if (signal.aborted) return
              summary = { error: to_error(error).message }
            }
            summaries.set(frame_idx, summary)
            if (performance.now() > deadline) break
          }
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
      } finally {
        draining = false
      }
    }
    // Returns the withdrawal; a summary already held needs none
    const request = (frame_idx: number): (() => void) | undefined => {
      if (signal.aborted || untrack(() => summaries.has(frame_idx))) return
      queued.add(frame_idx)
      if (!draining) {
        draining = true
        setTimeout(drain, 0)
      }
      return () => queued.delete(frame_idx)
    }
    const dispose = (): void => {
      queued.clear()
      controller.abort()
    }
    return { summaries, request, dispose }
  }
</script>

<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import type { CellSnippetArgs } from 'svelte-widgets/table'
  import { ListNumbered } from 'svelte-widgets/icons'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import { type ViewerPaneOptions, ViewerPane } from '#lib/overlays/index.ts'
  import { HeatmapTable } from '#lib/table/index.ts'
  import { DATA_TABLE_PROPS } from '#lib/structure/site-table.ts'
  import FormulaText from '#lib/composition/FormulaText.svelte'

  let {
    run,
    current_step_idx,
    property_rows,
    properties_complete,
    on_frame_select,
    pane_open = $bindable(false),
    toggle_props,
    ...pane_options
  }: ViewerPaneOptions & {
    run: TrajectoryRun
    current_step_idx: number
    // Session-mirrored: run.properties is rune-free (see run.ts). Fallback for standalone mounts.
    property_rows?: readonly TrajectoryMetadata[]
    properties_complete?: boolean
    // Jump to a frame (0-based), from a row click or Enter on a focused row
    on_frame_select: (frame_idx: number) => void
    pane_open?: boolean
  } = $props()

  let entries = $derived(property_rows ?? run.properties.rows)
  let complete = $derived(properties_complete ?? run.properties.complete)
  // Built only while open: a closed pane must not flatten 80k rows on every mirror update
  let table = $derived(pane_open ? frames_table(entries) : null)
  let search_query = $state(``)
  let visible_rows = $state<RowData[]>([])

  // One per run, disposed with it (or when the run's frames are too large to decode)
  const decoder = $derived(
    run.atom_count <= MAX_DECODE_SITES ? create_frame_summaries(run) : null,
  )
  $effect(() => {
    const current = decoder
    return () => current?.dispose()
  })
  // Reads the decoder: a new run withdraws the old request and files one with the new decoder
  const summarize_on_view =
    (frame_idx: number): Attachment =>
    () =>
      decoder?.request(frame_idx)

  let columns = $derived.by((): Column[] => {
    if (!table) return []
    const { label_keys, step_differs, property_keys } = table
    return [
      {
        id: `frame`,
        label: `Frame`,
        format: `d`,
        color_scale: null,
        pin: `left`,
        description: `Frame number (1-based, as on the slider)`,
      },
      ...(step_differs ? [{ id: `step`, label: `Step`, format: `d`, color_scale: null }] : []),
      ...label_keys.map((key) => ({
        id: `${LABEL_PREFIX}${key}`,
        label: key,
        color_scale: null,
        description: `Text value <code>${key}</code> recorded with the frame`,
        ...(key === `formula` && { cell: formula_cell }),
      })),
      ...(decoder
        ? [
            {
              id: `sites`,
              label: `Sites`,
              color_scale: null,
              sortable: false,
              filter: false as const,
              cell: sites_cell,
              description: `Site count of the frame, read when its row scrolls into view, and whether any site has partial or mixed occupancy`,
            },
          ]
        : []),
      ...property_keys.map((key, rank) => ({
        ...property_column(key),
        visible: rank < MAX_SHOWN_PROPERTIES,
      })),
    ]
  })
  let search_keys = $derived([
    `frame`,
    ...(table?.label_keys.map((key) => `${LABEL_PREFIX}${key}`) ?? []),
  ])
  let n_rows = $derived(table?.rows.length ?? 0)
  let count_label = $derived.by(() => {
    const total = `${format_num(n_rows, `,d`)} frame${n_rows === 1 ? `` : `s`}`
    return search_query.trim()
      ? `${format_num(visible_rows.length, `,d`)} of ${total} match`
      : total
  })
  // A progressive run lists the frames read so far, a sampled one (HDF5) only its sample:
  // never present either as the whole run
  let loading_notice = $derived.by(() => {
    if (complete && entries.length >= run.frame_count) return null
    const counts = `${format_num(n_rows, `,d`)} of ${format_num(run.frame_count, `,d`)}`
    return complete
      ? `Sampled frames: ${counts}, so search finds only these`
      : `Reading frames: ${counts} so far`
  })
</script>

{#snippet formula_cell({ val }: CellSnippetArgs)}
  {#if typeof val === `string`}<FormulaText text={val} />{/if}
{/snippet}

{#snippet sites_cell({ row }: CellSnippetArgs)}
  {@const frame_idx = Number(row.frame_idx)}
  {@const summary = decoder?.summaries.get(frame_idx)}
  <span {@attach summarize_on_view(frame_idx)}>
    {#if !summary}
      <span style="opacity: 0.5">…</span>
    {:else if `error` in summary}
      <span title={summary.error}>n/a</span>
    {:else}
      {format_num(summary.n_sites, `,d`)}
      {#if summary.disordered}
        <small class="disordered" title="Has sites with partial or mixed occupancy"
          >disordered</small
        >
      {/if}
    {/if}
  </span>
{/snippet}

<ViewerPane
  bind:open={pane_open}
  pane_name="trajectory frames"
  class_prefix="trajectory-frames"
  max_width="40em"
  toggle_props={{
    'aria-label': pane_open ? `Close frame list` : `Open frame list`,
    title: pane_open ? `` : `Find and jump to frames`,
    ...toggle_props,
  }}
  closed_icon={ListNumbered}
  {...pane_options}
>
  {#if pane_open && table}
    <h4 style="margin: 0 0 4pt">
      Frames <small style="font-weight: normal; opacity: 0.7" aria-live="polite"
        >{count_label}</small
      >
    </h4>
    {#if loading_notice}
      <StatusMessage message={loading_notice} style="font-size: 0.8em; margin-bottom: 4pt" />
    {/if}
    <HeatmapTable
      data={table.rows}
      {columns}
      row_key="frame_idx"
      highlighted_row_id={current_step_idx}
      search={{
        placeholder: table.label_keys.length
          ? `Search ${table.label_keys.slice(0, 2).join(`, `)} or frame`
          : `Search frame number`,
        expanded: true,
        keys: search_keys,
      }}
      bind:search_query
      bind:visible_rows
      on_row_click={(_event: MouseEvent | KeyboardEvent, row: RowData) => {
        if (typeof row.frame_idx === `number`) on_frame_select(row.frame_idx)
      }}
      export_formats={[`csv`, `json`]}
      export_filename="trajectory-frames"
      {...DATA_TABLE_PROPS}
      style="text-align: left; width: 100%; min-width: 0; --table-virtual-max-height: min(30em, calc(var(--pane-max-height, 80vh) - 8em))"
    />
  {/if}
</ViewerPane>

<style>
  .disordered {
    margin-left: 3pt;
    font-size: 0.8em;
    color: var(--warning-color, darkorange);
  }
</style>
