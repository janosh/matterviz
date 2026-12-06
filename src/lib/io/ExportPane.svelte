<script lang="ts">
  import { type PaneProps, type PaneToggleProps, ViewerPane } from '#lib/overlays/index.ts'
  import type { PanePin } from '#lib/overlays/viewer-panes.svelte.ts'
  import { sanitize_html } from 'svelte-widgets/sanitize'
  import type { ComponentProps } from 'svelte'
  import { FileExportState } from 'svelte-widgets/browser'
  import type { HTMLAttributes } from 'svelte/elements'
  import {
    export_sections,
    type ExportProps,
    type ExportSection,
    type ExportSources,
  } from 'svelte-widgets/export'
  import ExportPanel from 'svelte-widgets/ExportPanel.svelte'
  import { DEFAULT_PNG_DPI } from 'svelte-widgets/figure-export'
  import { ExportVariant } from 'svelte-widgets/icons'

  // A viewer's export pane: svelte-widgets' ExportPanel in a pane the viewer can pin
  let {
    export_pane_open = $bindable(false),
    pin,
    sections = [],
    sources = {},
    export_formats,
    on_export,
    filename = `export`,
    // created here, not in the panel, which unmounts on close: the typed name, the picked
    // folder and the image options stay as the user left them
    state: export_state = new FileExportState(() => filename),
    busy,
    png_dpi = $bindable(DEFAULT_PNG_DPI),
    opaque = $bindable(false),
    labels,
    toggle_props = {},
    pane_props = {},
    header,
    children,
    ...rest
  }: HTMLAttributes<HTMLDivElement> &
    Pick<
      ComponentProps<typeof ExportPanel>,
      `filename` | `state` | `busy` | `png_dpi` | `opaque` | `labels` | `header` | `children`
    > & {
      export_pane_open?: boolean
      pin?: PanePin
      // Pane-specific sections, listed after the standard ones built from `sources`. An item
      // with a `format` id is one `export_formats` can leave out and `on_export` can take.
      sections?: ExportSection[]
      // Serializers for the standard formats: the figure's images (see figure_sources) and
      // the component's data (CSV, JSON, ...), see export_sections
      sources?: ExportSources
      export_formats?: ExportProps[`export_formats`]
      on_export?: ExportProps[`on_export`]
      toggle_props?: PaneToggleProps
      pane_props?: PaneProps
    } = $props()

  const all_sections = $derived(export_sections(sources, { export_formats, labels, sections }))
</script>

<!-- export_formats=[] hides the pane, pane-specific sections and extras included -->
{#if export_formats?.length !== 0 && (all_sections.length || header || children)}<ViewerPane
    bind:open={export_pane_open}
    {pin}
    pane_name="export options"
    class_prefix="export"
    pane_props={{ ...rest, ...pane_props, class: [rest.class, pane_props.class] }}
    {toggle_props}
    closed_icon={ExportVariant}
  >
    {#if export_pane_open}
      <ExportPanel
        sections={all_sections}
        state={export_state}
        {busy}
        bind:png_dpi
        bind:opaque
        {on_export}
        {labels}
        render_html={sanitize_html}
        {header}
        {children}
      />
    {/if}
  </ViewerPane>{/if}
