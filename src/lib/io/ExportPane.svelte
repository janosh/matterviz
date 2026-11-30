<script lang="ts">
  import { clamp } from 'svelte-widgets/utils'
  import { DEFAULT_PNG_DPI } from 'svelte-widgets/figure-export'
  import ExportDestination from 'svelte-widgets/ExportDestination.svelte'
  import type { PaneProps, PaneToggleProps } from '#lib/overlays/index'
  import { ViewerPane } from '#lib/overlays/index'
  import type { PanePin } from '#lib/overlays/viewer-panes.svelte'
  import type { ExportItem, ExportSection } from './types'
  import { export_sections, type ExportProps, type ExportSources } from './export'
  import { sanitize_html } from '#lib/sanitize'
  import type { Snippet } from 'svelte'
  import Popover from 'svelte-widgets/Popover.svelte'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { Check, Copy, Download } from 'svelte-widgets/icons'
  import { create_clipboard_feedback, FileExportState } from 'svelte-widgets/browser'
  import type { HTMLAttributes } from 'svelte/elements'

  // mdi:export-variant is not included in svelte-widgets' generated icon set.
  const export_variant = {
    viewBox: `0 0 24 24`,
    d: `M12,1L8,5H11V14H13V5H16M18,23H6C4.89,23 4,22.1 4,21V9A2,2 0 0,1 6,7H9V9H6V21H18V9H15V7H18A2,2 0 0,1 20,9V21A2,2 0 0,1 18,23Z`,
  }

  let {
    export_pane_open = $bindable(false),
    pin,
    sections = [],
    sources = {},
    export_formats,
    on_export,
    filename = `export`,
    state = new FileExportState(() => filename),
    busy = false,
    png_dpi = $bindable(DEFAULT_PNG_DPI),
    toggle_props = {},
    pane_props = {},
    header,
    children,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    export_pane_open?: boolean
    pin?: PanePin
    // Pane-specific sections, listed after the standard ones built from `sources`
    sections?: ExportSection[]
    // Serializers for the standard formats (PNG, SVG, CSV, JSON, ...), see export_sections
    sources?: ExportSources
    export_formats?: ExportProps[`export_formats`]
    on_export?: ExportProps[`on_export`]
    filename?: string
    state?: FileExportState
    busy?: boolean
    png_dpi?: number
    toggle_props?: PaneToggleProps
    pane_props?: PaneProps
    // Pane-specific controls rendered above the sections (e.g. a frame range shared by them)
    header?: Snippet
    // Pane-specific extras rendered below the sections (e.g. video export controls)
    children?: Snippet
  } = $props()

  const pane_id = $props.id()
  const all_sections = $derived([
    ...export_sections(sources, { export_formats, on_export }),
    ...sections,
  ])
  const [min_dpi, max_dpi] = [50, 600]

  // Clamp DPI into [min_dpi, max_dpi] on input change (fires on blur, before any download click)
  function clamp_dpi(): void {
    if (!Number.isFinite(png_dpi)) png_dpi = DEFAULT_PNG_DPI
    else png_dpi = Math.round(clamp(png_dpi, min_dpi, max_dpi))
  }

  const { copied, copy } = create_clipboard_feedback()
  const handle_copy = async (item: ExportItem, key: string) => {
    if (busy || item.disabled) return
    try {
      const text = await item.copy_text?.()
      if (text) await copy(text, key)
    } catch (error) {
      console.error(`Failed to copy ${item.label} to clipboard`, error)
    }
  }
</script>

{#snippet export_label(label: string, hint: string | undefined, aria_label: string)}
  {#if hint}
    <Popover trigger_mode="hover" trap_focus={false} aria-label={aria_label}>
      {#snippet trigger(trigger_props)}<span {...trigger_props}>{label}</span>{/snippet}
      {@html sanitize_html(hint)}
    </Popover>
  {:else}
    {label}
  {/if}
{/snippet}

{#if all_sections.length || header || children}<ViewerPane
    bind:open={export_pane_open}
    {pin}
    pane_name="export options"
    class_prefix="export"
    pane_props={{ ...rest, ...pane_props, class: [rest.class, pane_props.class] }}
    {toggle_props}
    closed_icon={export_variant}
  >
    {#if export_pane_open}
      <ExportDestination {state} disabled={busy} />
      {@render header?.()}
      {#each all_sections as section, sec_idx (section.title ?? sec_idx)}
        {#if section.title}
          <h4>
            {@render export_label(section.title, section.tooltip, `Export section details`)}
          </h4>
        {/if}
        <div class="export-grid">
          {#each section.items as item, item_idx (item.label)}
            {@const copy_key = `${sec_idx}-${item_idx}`}
            <!-- not a <label>: it would forward label-text clicks to the first (download) button -->
            {@const save_as_blocked =
              Boolean(item.save_as_reason) && state.destination === `save-as`}
            {@const why = item.disabled
              ? item.disabled_reason
              : save_as_blocked
                ? item.save_as_reason
                : undefined}
            {@const hint_id = why ? `${pane_id}-${copy_key}-hint` : undefined}
            {@const why_suffix = why ? ` — ${why}` : ``}
            <span class="export-item" class:disabled={item.disabled}>
              {@render export_label(item.label, item.hint, `Export format details`)}
              {#if item.on_download}
                <button
                  type="button"
                  onclick={() =>
                    state.run((context) => item.on_download?.({ ...context, png_dpi }))}
                  disabled={busy || state.disabled || item.disabled || save_as_blocked}
                  aria-label={`Download ${item.label}`}
                  aria-describedby={hint_id}
                  title={`Download ${item.label}${
                    item.show_dpi ? ` (${png_dpi} DPI)` : ``
                  }${why_suffix}`}
                >
                  <Icon icon={Download} />
                </button>
              {/if}
              {#if item.copy_text}
                <button
                  type="button"
                  onclick={() => handle_copy(item, copy_key)}
                  disabled={busy || item.disabled}
                  aria-label="Copy {item.label} to clipboard"
                  aria-describedby={hint_id}
                  title={`Copy ${item.label} to clipboard${why_suffix}`}
                >
                  <Icon icon={copied.has(copy_key) ? Check : Copy} />
                </button>
              {/if}
              {#if why}<small id={hint_id} class="disabled-reason">{why}</small>{/if}
              {#if item.show_dpi}
                <span class="dpi-input"
                  >(DPI: <input
                    type="number"
                    min={min_dpi}
                    max={max_dpi}
                    bind:value={png_dpi}
                    onchange={clamp_dpi}
                    title="Export resolution in dots per inch"
                  />)</span
                >
              {/if}
            </span>
          {/each}
        </div>
      {/each}
      {@render children?.()}
    {/if}
  </ViewerPane>{/if}

<style>
  h4 {
    display: flex;
    align-items: center;
    margin: 0;
  }
  .export-grid {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4pt 10pt;
    font-size: 0.95em;
  }
  .export-item {
    display: flex;
    align-items: center;
    gap: 4pt;
    white-space: nowrap;
    &.disabled {
      opacity: 0.6;
    }
  }
  .disabled-reason {
    font-size: 0.85em;
    opacity: 0.8;
    white-space: normal;
  }
  .export-grid input[type='number'] {
    width: 3.5em;
  }
  .dpi-input {
    display: inline-flex;
    align-items: center;
    gap: 2pt;
    white-space: nowrap;
  }
</style>
