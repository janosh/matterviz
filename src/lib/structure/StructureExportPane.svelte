<script lang="ts">
  import { FileExportState, type FileExportContext } from 'svelte-widgets/browser'

  import type { PaneProps, PaneToggleProps } from '#lib/overlays/index.ts'
  import type { PanePin } from '#lib/overlays/viewer-panes.svelte.ts'
  import ExportPane from '#lib/io/ExportPane.svelte'
  import { figure_sources, type ExportProps, type ExportSection } from 'svelte-widgets/export'
  import { DEFAULT_PNG_DPI, observe_canvas_presence } from 'svelte-widgets/figure-export'
  import { model_export_items } from '#lib/scene/index.ts'
  import CameraFlightPane from '#lib/scene/CameraFlightPane.svelte'
  import type { AnyStructure } from '#lib/structure/index.ts'
  import type { SymmetryDataset } from '#lib/symmetry/analyze.ts'
  import * as exports from '#lib/structure/export.ts'
  import { prediction_to_json, type StructureToolPrediction } from './host-tool.svelte.ts'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { Camera as CameraIcon } from 'svelte-widgets/icons'
  import type { Scene } from 'three/webgpu'

  let {
    export_pane_open = $bindable(false),
    flight_pane_open = $bindable(false),
    pin_of,
    structure = undefined,
    series_key = structure,
    sym_data = null,
    prediction,
    on_clear_prediction,
    on_reset_prediction_surfaces,
    wrapper = undefined,
    scene = undefined,
    export_formats,
    export_filename,
    on_export,
    enable_3d_export = true,
    png_dpi = $bindable(DEFAULT_PNG_DPI),
    pane_props = {},
    toggle_props = {},
  }: ExportProps & {
    export_pane_open?: boolean
    flight_pane_open?: boolean
    pin_of?: (pane: `export` | `flight`) => PanePin
    structure?: AnyStructure
    // What a planned camera flight belongs to: one key across a trajectory's frames, since a
    // per-frame key rebuilt the flight session (and leaked its aborted predecessor) every frame
    series_key?: unknown
    // moyo analysis of `structure`, enabling the symmetrized CIF (asymmetric unit + operations)
    sym_data?: SymmetryDataset | null
    prediction?: StructureToolPrediction
    on_clear_prediction?: () => void
    on_reset_prediction_surfaces?: () => void
    wrapper?: HTMLDivElement
    scene?: Scene
    enable_3d_export?: boolean
    png_dpi?: number
    pane_props?: PaneProps
    toggle_props?: PaneToggleProps
  } = $props()
  const export_state = new FileExportState(
    () => export_filename ?? exports.create_structure_filename(structure),
  )

  let wrapper_canvas = $state.raw<HTMLCanvasElement | null>(null)
  let flight_running = $state(false)

  // the first 3D view's canvas, not one in the viewer's children (a plot's marker canvas)
  $effect(() =>
    observe_canvas_presence(
      wrapper,
      (found) => (wrapper_canvas = found),
      `.viewport-stage canvas`,
    ),
  )

  // a throw shows as the pane's error, for the download and the copy alike
  function prediction_text(): string | null {
    try {
      return prediction ? prediction_to_json(prediction) : null
    } catch (error) {
      throw new Error(
        `Export failed: ${String(error)}. Correct the prediction metadata and retry.`,
        { cause: error },
      )
    }
  }
  // that error is about the prediction it failed on: it goes when the prediction does (a
  // cleared one has no Prediction section left whose next export would reset it)
  $effect(() => {
    void prediction
    export_state.error = ``
  })

  // Only while open: reading a numeric frame's sites builds its Site records
  const show_xyz_note = $derived(
    export_pane_open &&
      structure !== undefined &&
      !exports.xyz_export_unavailable_reason(structure) &&
      exports.xyz_writes_occu(structure),
  )

  const sections = $derived<ExportSection[]>([
    ...(prediction
      ? [
          {
            title: `Prediction`,
            items: [
              {
                format: `prediction`,
                label: `Export prediction`,
                hint: `JSON with input structure, site properties, density grids, model/version, units and calculation settings`,
                on_download: async ({ filename, open }: FileExportContext) => {
                  const content = prediction_text()
                  if (content)
                    await (
                      await open(`${filename}-prediction.json`, `application/json`)
                    )(content)
                },
                copy_text: prediction_text,
              },
            ],
          },
        ]
      : []),
    {
      title: `Data`,
      items: Object.entries(exports.STRUCT_TEXT_FORMATS).map(
        ([format, { label, hint, to_str, ext, mime, unavailable_reason }]) => {
          const disabled_reason = unavailable_reason(structure, sym_data)
          return {
            format,
            label,
            hint,
            disabled_reason,
            on_download: async ({ filename, open }: FileExportContext) => {
              if (structure)
                await (
                  await open(`${filename}.${ext}`, mime)
                )(to_str(structure, sym_data))
            },
            copy_text: () => (structure ? to_str(structure, sym_data) : null),
          }
        },
      ),
    },
    ...(enable_3d_export
      ? [
          {
            title: `3D model`,
            items: model_export_items(() => scene, [`glb`, `obj`], Boolean(scene)),
          },
        ]
      : []),
  ])
</script>

<ExportPane
  state={export_state}
  busy={flight_running}
  bind:export_pane_open
  pin={pin_of?.(`export`)}
  bind:png_dpi
  sources={figure_sources(() => wrapper)}
  {export_formats}
  {on_export}
  sections={export_pane_open ? sections : []}
  {pane_props}
  toggle_props={{
    title: export_pane_open ? `` : enable_3d_export ? `Export Structure` : `Export Slice`,
    ...toggle_props,
    class: [`structure-export-toggle`, toggle_props?.class],
  }}
>
  {#snippet header()}
    {#if show_xyz_note}
      <small style="font-size: 0.8em; opacity: 0.75">{@html exports.XYZ_DISORDER_NOTE}</small>
    {/if}
  {/snippet}
  {#if prediction && (on_reset_prediction_surfaces || on_clear_prediction)}
    <div style="display: flex; gap: 0.5rem; flex-wrap: wrap">
      {#if on_reset_prediction_surfaces}
        <button onclick={on_reset_prediction_surfaces}>Reset prediction surfaces</button>
      {/if}
      {#if on_clear_prediction}
        <button onclick={on_clear_prediction}>Clear prediction</button>
      {/if}
    </div>
  {/if}
  {#if enable_3d_export}
    <button
      type="button"
      disabled={export_state.busy}
      style="display: inline-flex; align-items: center; gap: 0.5em; justify-self: start; margin-top: 6pt"
      onclick={() => {
        flight_pane_open = true
        export_pane_open = false
      }}
    >
      <Icon icon={CameraIcon} /> Plan camera flight
    </button>
  {/if}
</ExportPane>

{#if enable_3d_export}
  <CameraFlightPane
    bind:open={flight_pane_open}
    pin={pin_of?.(`flight`)}
    canvas={wrapper_canvas}
    source_key={series_key}
    filename={export_filename ?? `structure`}
    bind:busy={flight_running}
    disabled={export_state.busy}
    class_prefix="structure-flight"
    {pane_props}
    on_export={() => {
      flight_pane_open = false
      export_pane_open = true
    }}
  />
{/if}
