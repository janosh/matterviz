<script lang="ts">
  // Summary table plus provenance note under an analysis plot (MSD, VACF, RDF): one place
  // for the column headers, the compact styling, the faint note line
  // and downloads of the curves and their analysis metadata
  import ExportDestination from 'svelte-widgets/ExportDestination.svelte'
  import { FileExportState } from 'svelte-widgets/browser'
  import { columns_to_csv } from '#lib/trajectory/analysis.ts'
  import type { Snippet } from 'svelte'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { Download } from 'svelte-widgets/icons'
  import { sanitize_label } from 'svelte-widgets/sanitize'

  type Download = { label: string; filename: string } & (
    | { columns: () => Record<string, ArrayLike<number>> }
    | { json: () => unknown }
  )

  let {
    headers,
    downloads,
    show_downloads = true,
    children,
    note,
  }: {
    headers: string[]
    // Build and serialize data only on click. The first names the export.
    downloads: [Download, ...Download[]]
    show_downloads?: boolean
    // Table rows (<tr>…</tr>)
    children: Snippet
    // Provenance line rendered below the table
    note: Snippet
  } = $props()
  const default_name = $derived(downloads[0].filename.replace(/\.[^.]+$/, ``))
  const export_state = new FileExportState(() => default_name)
</script>

<table class="analysis-summary">
  <thead>
    <tr>
      {#each headers as header (header)}
        <th>{@html sanitize_label(header)}</th>
      {/each}
    </tr>
  </thead>
  <tbody>
    {@render children()}
  </tbody>
</table>
<p class="analysis-note">
  {@render note()}
</p>
{#if show_downloads}
  <details>
    <summary>Export files</summary>
    <ExportDestination state={export_state} />
    {#each downloads as item (item.label)}
      <button
        type="button"
        class="analysis-download"
        title="Download {item.label}"
        disabled={export_state.disabled}
        onclick={() =>
          export_state.run(async ({ filename, open }) => {
            const suffix = item.filename.startsWith(`${default_name}.`)
              ? item.filename.slice(default_name.length)
              : `-${item.filename}`
            const is_csv = `columns` in item
            const write = await open(
              `${filename}${suffix}`,
              is_csv ? `text/csv` : `application/json`,
            )
            await write(
              is_csv ? columns_to_csv(item.columns()) : JSON.stringify(item.json(), null, 2),
            )
          })
        }>
        <Icon icon={Download} />
        {item.label}
      </button>
    {/each}
  </details>
{/if}

<style>
  .analysis-summary {
    width: 100%;
    font-size: 0.85em;
    border-collapse: collapse;
    margin-top: 4pt;
    /* the pane's height-capped grid otherwise squeezes a table (one made a scroll container by
       a host's table { overflow: auto } in particular) to a sliver: keep its rows and let the
       pane scroll instead */
    height: max-content;
    flex: none; /* likewise in the MSD and VACF plots' columns */
    /* rows come from the caller's snippet, so their cells sit outside this component's scope */
    th,
    :global(td) {
      text-align: left;
      padding: 2pt 4pt;
      border-bottom: 1px solid var(--border-color, #8884);
    }
  }
  .analysis-note {
    font-size: 0.75em;
    opacity: 0.7;
    margin: 4pt 0 0;
  }
  .analysis-download {
    font-size: inherit;
    padding: 0 4pt;
    margin: 4pt 4pt 0 0;
    background: var(--surface-bg-hover, rgba(128, 128, 128, 0.2));
    border-radius: 3pt;
  }
</style>
