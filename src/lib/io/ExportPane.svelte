<script lang="ts">
  import { type PaneProps, type PaneToggleProps, ViewerPane } from '#lib/overlays/index.ts'
  import type { PanePin } from '#lib/overlays/viewer-panes.svelte.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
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
  import TaskStatus from 'svelte-widgets/TaskStatus.svelte'
  import { onDestroy } from 'svelte'
  import type { ExportTask } from './export-task.svelte.ts'

  // export-variant's ink spans units 1-23 of 24, 10% taller than the gear and info glyphs beside
  // it, and its tray weighs it down: zoom out to their 20-unit height and lift it 0.7 units
  // (half its centroid's drop below the ink's middle) so the row reads level
  const export_icon = { ...ExportVariant, viewBox: `-1.2 -0.5 26.4 26.4` }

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
    task,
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
      // A long export the pane's own items run (a video, every frame of a trajectory): shown
      // with its progress and a cancel button, and cancelled with the pane
      task?: ExportTask
      toggle_props?: PaneToggleProps
      pane_props?: PaneProps
    } = $props()

  const all_sections = $derived(export_sections(sources, { export_formats, labels, sections }))
  onDestroy(() => task?.cancel())
</script>

<!-- export_formats=[] hides the pane, pane-specific sections and extras included -->
{#if export_formats?.length !== 0 && (all_sections.length || header || children)}<ViewerPane
    bind:open={export_pane_open}
    {pin}
    pane_name="export options"
    class_prefix="export"
    pane_props={{ ...rest, ...pane_props, class: [rest.class, pane_props.class] }}
    {toggle_props}
    closed_icon={export_icon}
  >
    {#if export_pane_open}
      <ExportPanel
        sections={all_sections}
        state={export_state}
        busy={busy || Boolean(task?.running)}
        bind:png_dpi
        bind:opaque
        {on_export}
        {labels}
        render_html={sanitize_label}
        {header}
      >
        {#if task?.running}
          <div class="export-progress">
            <TaskStatus
              spinner
              label={`Exporting ${task.running.label}…`}
              value={task.running.progress}
              labels={{ cancel: `Cancel export` }}
              on_cancel={task.cancel}
            />
          </div>
        {/if}
        {@render children?.()}
      </ExportPanel>
    {/if}
  </ViewerPane>{/if}

<style>
  .export-progress {
    margin-top: 1ex;
    text-align: center;
    --task-status-justify: center;
  }
</style>
