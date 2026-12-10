<script lang="ts">
  import type { ScatterPlotOptions, DataSeries, RefLine } from '#lib/plot/index.ts'
  import { plot_color } from '#lib/colors/index.ts'
  import { get_electro_neg_formula } from '#lib/composition/index.ts'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import ViewerNotices from '#lib/layout/ViewerNotices.svelte'
  import type { FileLoadCallback } from '#lib/io/index.ts'
  import { plural } from '#lib/labels.ts'
  import { array_max } from '#lib/math.ts'
  import { ScatterPlot } from '#lib/plot/index.ts'
  import type { StructureSiteHighlight } from '#lib/plot/core/structure-input.ts'
  import { structure_drop_zone } from '#lib/plot/core/structure-input.ts'
  import { create_structure_batch } from '#lib/plot/core/structure-batch.svelte.ts'
  import type { AnyStructure, Crystal, Pbc } from '#lib/structure/index.ts'
  import { is_crystal } from '#lib/structure/validation.ts'
  import { element_site_indices } from '#lib/trajectory/linked-sites.ts'
  import { value_key } from 'svelte-widgets/utils'
  import type { Snippet } from 'svelte'
  import { on_change, series_hover_props } from '#lib/plot/core/interactions.ts'
  import { compute_rdfs_async, mount_rdf_workers } from './async-compute.svelte.ts'
  import { label_structures, rdf_baseline, rdf_bin_site_index } from './index.ts'
  import type { RdfEntry, RdfPattern } from './index.ts'
  import type { RdfsOptions } from './compute-rdf.ts'
  import { bind_error_report } from './error-report.svelte.ts'

  let {
    patterns,
    structures,
    mode = `element_pairs`,
    show_reference_line = true,
    x_axis = {},
    y_axis = {},
    cutoff,
    n_bins = 75,
    pbc,
    allow_file_drop = true,
    on_file_drop,
    loading = $bindable(false),
    loading_message = `Reading dropped file…`,
    error_msg = $bindable(),
    children,
    drag_dropped = $bindable([]),
    show_controls,
    controls_open = $bindable(false),
    on_bin_hover,
    on_sites_hover,
    ...rest
  }: {
    // Precomputed RDFs, plotted before the curves computed from `structures`.
    patterns?: RdfEntry | RdfEntry[]
    // Crystal(s) to compute RDFs for, as one, a list or a `{ label: crystal }` record. Dropped files are added to these.
    structures?: Crystal | Crystal[] | Record<string, Crystal>
    // `element_pairs` plots one curve per element pair (only the first three start visible); `full` plots one all-atom RDF per structure.
    mode?: `element_pairs` | `full`
    // Draw the g(r) = 1 line, the uncorrelated (ideal gas) baseline.
    show_reference_line?: boolean
    // Maximum distance in Å; the range [0, cutoff) is split into `n_bins` bins. Defaults to
    // twice the longest lattice vector of the plotted crystals, at most 15 Å.
    cutoff?: number
    // Number of equal-width r bins between 0 and `cutoff`.
    n_bins?: number
    // Periodic axes to image along when searching neighbors. Defaults to the lattice's own pbc flags.
    pbc?: Pbc
    // Accept dropped structure files, which are added to the structures being plotted.
    allow_file_drop?: boolean
    // Replaces the built-in "parse as a crystal and plot it" handling of dropped files
    on_file_drop?: FileLoadCallback
    // True while a dropped file is being read; shows `loading_message` in the empty state.
    loading?: boolean
    // Empty-state text while `loading`
    loading_message?: string
    // Error text shown in a dismissible notice (failed file drop or structure the neighbor search rejected).
    error_msg?: string
    // Extra content rendered inside the plot, receiving the structures dropped so far.
    children?: Snippet<[{ drag_dropped: Crystal[] }]>
    // Crystals loaded by dropping files; plotted next to `structures`. Set to [] to clear them.
    drag_dropped?: Crystal[]
    // Hovered curve and r-grid bin (null for its legend entry); null once the pointer leaves
    on_bin_hover?: (hover: { entry: RdfEntry; bin_idx: number | null } | null) => void
    // Atoms behind the hovered curve of a structure computed here (not `patterns`): for an r
    // bin, the centres (site_indices) and partners (neighbor_indices) of its pairs, found on
    // hover so RDFs never store pair lists; for a legend entry, every atom of its element pair
    on_sites_hover?: (highlights: StructureSiteHighlight[] | null) => void
  } & Omit<ScatterPlotOptions, `children`> = $props()

  let drop_error = $state<string>()
  // The latest drop's recoverable parse warnings, one dismissible notice
  let parse_warning_msg = $state<string>()
  const drop_zone = structure_drop_zone({
    allow: () => allow_file_drop,
    on_file_drop: () => on_file_drop,
    on_structure: (structure) => {
      // an RDF needs a cell to normalise against, so a lattice-less molecule is rejected
      if (!is_crystal(structure)) throw new Error(`no lattice or sites; cannot compute an RDF`)
      drag_dropped = [...drag_dropped, structure]
    },
    on_error: (msg) => (drop_error = msg),
    on_warning: (msg) => (parse_warning_msg = msg),
    set_loading: (val) => (loading = val),
  })

  // Computed entries keep the structure and options they came from, for the atoms behind a
  // hover. A structure the neighbour search rejects is reported, and the others still plot.
  type ComputedEntry = RdfEntry & {
    source?: { structure: AnyStructure; options: RdfsOptions }
  }
  // Normalize structures prop (single, array, or dict) plus dropped files to labeled list
  const struct_list = $derived(
    [
      ...label_structures(structures),
      ...drag_dropped.map((struct, idx) => ({ struct, label: `Dropped ${idx + 1}` })),
    ].map(({ struct, label }) => {
      const formula = get_electro_neg_formula(struct)
      const full_label = formula && label ? `${formula}: ${label}` : formula || label
      return { structure: struct, label: full_label }
    }),
  )
  $effect(() => mount_rdf_workers())
  // default cutoff: twice the longest lattice vector, at most 15 Å (also with no crystals)
  const vec_lengths = $derived(
    struct_list.flatMap(({ structure }) =>
      structure.lattice.matrix.map((vec) => Math.hypot(...vec)),
    ),
  )
  const r_max = $derived(cutoff ?? (Math.min(15, 2 * Math.max(0, ...vec_lengths)) || 15))
  const options = $derived({ cutoff: r_max, n_bins, pbc: $state.snapshot(pbc), mode })
  const key = $derived(value_key(options))
  // Each structure's curves under the options key they were computed with, so one more dropped
  // file searches that file alone (in the RDF worker pool, one structure per worker)
  const computed_rdfs = new WeakMap<AnyStructure, Record<string, RdfPattern[]>>()
  // The last landed curves stay up (flagged by batch.computing) while newer structures or
  // options compute, so the plot updates in place rather than blanking and remounting
  const batch = create_structure_batch(
    () => struct_list,
    async (structure, signal) => {
      const [request_key, request_options] = [key, options] // read together, cached together
      const rdfs =
        computed_rdfs.get(structure)?.[request_key] ??
        (await compute_rdfs_async(structure, request_options, { signal }))
      computed_rdfs.set(structure, { [request_key]: rdfs })
      return { rdfs, options: request_options }
    },
    () => key,
  )
  // Explicitly supplied patterns come first, in the order they were given. Joined apart from
  // the batch so new patterns don't re-run the structures' neighbour searches.
  const entries = $derived<ComputedEntry[]>([
    ...(patterns ? [patterns].flat() : []),
    ...batch.results.flatMap(({ structure, label, data: { rdfs, options: computed_with } }) =>
      rdfs.map((pattern) => ({
        label: pattern.element_pair?.join(`-`) ?? label,
        ...(computed_with.mode === `full` ? {} : { legend_group: label }), // Group by structure name
        pattern,
        source: { structure, options: computed_with },
      })),
    ),
  ])
  // a failure report clears once its structure is gone, a drop error on the next drop
  const error_report = bind_error_report(
    { get: () => error_msg, set: (msg) => (error_msg = msg) },
    () => [drop_error, ...batch.failures],
  )

  // Each curve's bin → sites index from one neighbour search on its first bin hover, so a
  // pointer sweep reads bins back (2048 sites, 15 Å, 75 bins: 3-56 ms per bin -> one 55 ms
  // build, then 0.01 ms). Keyed by the entry, which new structure/cutoff/n_bins/pbc replace.
  const bin_site_indices = new WeakMap<ComputedEntry, ReturnType<typeof rdf_bin_site_index>>()
  // Sites behind a hovered curve point (an r bin) or legend entry (bin_idx null)
  const hovered_sites = (entry_idx: number, bin_idx: number | null) => {
    const entry = entries[entry_idx]
    const { source, legend_group, label, pattern } = entry
    if (!source) return null
    const { structure, options: computed_with } = source
    const highlight = { label: legend_group ?? label, structure }
    const element_pair = pattern.element_pair
    if (bin_idx !== null) {
      // the options the curve was computed with, not the props', which differ while it is stale
      const index =
        bin_site_indices.get(entry) ??
        rdf_bin_site_index(structure, { ...computed_with, element_pair })
      bin_site_indices.set(entry, index)
      const { site_indices, neighbor_indices } = index(bin_idx)
      return [{ ...highlight, site_indices, neighbor_indices }]
    }
    // the full RDF's legend entry stands for every atom, which highlights nothing useful
    return element_pair
      ? [{ ...highlight, site_indices: element_site_indices(structure, element_pair) }]
      : null
  }
  // new curves under a resting pointer are a new hover, though their indices match the last
  let entries_version = 0
  $effect.pre(() => {
    void entries
    entries_version++
  })
  const report_hover = on_change(
    ([entry_idx, bin_idx]: [number | null, number | null]) =>
      entry_idx === null ? null : `${entries_version}:${entry_idx}:${bin_idx}`,
    ([entry_idx, bin_idx]) => {
      on_bin_hover?.(entry_idx === null ? null : { entry: entries[entry_idx], bin_idx })
      on_sites_hover?.(entry_idx === null ? null : hovered_sites(entry_idx, bin_idx))
    },
  )
  const hover_props = $derived<Pick<ScatterPlotOptions, `on_point_hover` | `legend`>>(
    on_bin_hover || on_sites_hover
      ? {
          ...series_hover_props((series_idx) => report_hover([series_idx, null]), rest),
          on_point_hover: (event) => {
            report_hover([event?.series_idx ?? null, event?.point.point_idx ?? null])
            rest.on_point_hover?.(event)
          },
        }
      : {},
  )

  // array_max per curve, not Math.max(...all): a fine RDF grid over many pairs blows the
  // argument limit, and flattening every curve into one array to reduce it is wasted copies
  const max_r = $derived(
    entries.reduce((max, { pattern }) => Math.max(max, array_max(pattern.r)), 0),
  )
  const max_g = $derived(
    entries.reduce((max, { pattern }) => Math.max(max, array_max(pattern.g_r)), 1.2),
  )
  const series = $derived<DataSeries[]>(
    entries.map((entry, idx) => ({
      x: entry.pattern.r,
      y: entry.pattern.g_r,
      label: entry.label,
      legend_group: entry.legend_group,
      visible: mode === `element_pairs` ? idx < 3 : true,
      markers: `line` as const,
      line_style: { color: entry.color ?? plot_color(idx), width: 2 },
    })),
  )
  const ref_lines = $derived<RefLine[]>([
    ...(show_reference_line ? [rdf_baseline(`g_r`)] : []),
    ...(rest.ref_lines ?? []),
  ])
</script>

<!-- one positioned root: the error floats over the plot instead of taking a grid cell
     or pushing it down -->
<div style="position: relative; height: 100%" aria-busy={batch.computing}>
  {#if allow_file_drop && drag_dropped.length > 0}
    <div class="dropped-info">
      {plural(drag_dropped.length, `structure`)} loaded
      <button onclick={() => (drag_dropped = [])}>Clear</button>
    </div>
  {/if}

  {#if series.length === 0}
    <div class="empty-drop" {@attach drop_zone}>
      <StatusMessage
        message={loading
          ? loading_message
          : batch.computing
            ? `Computing RDF…`
            : allow_file_drop
              ? `Drag and drop structure files here to visualize RDFs`
              : `No RDF data to display`}
        style="border: none"
      />
    </div>
  {:else}
    <ScatterPlot
      {...rest}
      {show_controls}
      bind:controls_open
      {series}
      {ref_lines}
      x_axis={{ label: `r (Å)`, range: [0, max_r], ...x_axis }}
      y_axis={{ label: `g(r)`, range: [0, max_g * 1.05], ...y_axis }}
      styles={{ show_lines: true, show_points: false, ...rest.styles }}
      style={rest.style ?? `height: 400px;`}
      {...hover_props}
      {@attach drop_zone}
    >
      {@render children?.({ drag_dropped })}
    </ScatterPlot>
  {/if}
  <ViewerNotices>
    <StatusMessage bind:message={error_report.message} type="error" dismissible />
    <StatusMessage bind:message={parse_warning_msg} type="warning" dismissible />
  </ViewerNotices>
</div>

<style>
  :global(.dragover) {
    outline: var(--dragover-border);
    outline-offset: -1px;
    background-color: var(--dragover-bg);
  }
  .empty-drop {
    outline: 2px dashed var(--border-color, #ccc);
    border-radius: var(--border-radius, 3pt);
    text-align: center;
  }
  .dropped-info {
    padding: 0.5em;
    margin-bottom: 0.5em;
    background: var(--surface-bg, rgba(128, 128, 128, 0.1));
    border-radius: 4px;
    button {
      margin-left: 1em;
      padding: 0.25em 0.75em;
      background: var(--btn-bg, rgba(128, 128, 128, 0.2));
      border: 1px solid var(--border-color, #ccc);
      border-radius: 3px;
      cursor: pointer;
      &:hover {
        background: var(--btn-bg-hover, rgba(128, 128, 128, 0.3));
      }
    }
  }
</style>
