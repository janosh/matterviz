<script lang="ts">
  import { FileExportState, type FileExportContext } from 'svelte-widgets/browser'

  import type { PaneProps, PaneToggleProps } from '#lib/overlays/index'
  import type { ExportSection } from '#lib/io/index'
  import ExportPane from '#lib/io/ExportPane.svelte'
  import { export_canvas_as_png } from '#lib/io/export'
  import { DEFAULT_PNG_DPI, observe_canvas_presence } from 'svelte-widgets/figure-export'
  import { export_scene_as, OBJ_SAVE_AS_REASON } from '#lib/scene/index'
  import CameraFlightPane from '#lib/scene/CameraFlightPane.svelte'
  import type { AnyStructure } from '#lib/structure/index'
  import type { SymmetryDataset } from '#lib/symmetry/analyze'
  import * as exports from '#lib/structure/export'
  import { prediction_to_json, type StructureToolPrediction } from './host-tool.svelte'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { Camera as CameraIcon } from 'svelte-widgets/icons'
  import type { Scene } from 'three/webgpu'

  let {
    export_pane_open = $bindable(false),
    flight_pane_open = $bindable(false),
    export_pane_persistent = $bindable(false),
    flight_pane_persistent = $bindable(false),
    structure = undefined,
    series_key = structure,
    sym_data = null,
    prediction,
    on_clear_prediction,
    on_reset_prediction_surfaces,
    wrapper = undefined,
    scene = undefined,
    image_canvas = undefined,
    image_filename = undefined,
    enable_3d_export = true,
    png_dpi = $bindable(DEFAULT_PNG_DPI),
    pane_props = {},
    toggle_props = {},
  }: {
    export_pane_open?: boolean
    flight_pane_open?: boolean
    export_pane_persistent?: boolean
    flight_pane_persistent?: boolean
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
    image_canvas?: HTMLCanvasElement
    image_filename?: string
    enable_3d_export?: boolean
    png_dpi?: number
    pane_props?: PaneProps
    toggle_props?: PaneToggleProps
  } = $props()
  const export_state = new FileExportState(
    () => image_filename ?? exports.create_structure_filename(structure),
  )

  const model_3d_formats = [
    {
      label: `GLB`,
      format: `glb`,
      hint: `Export as GLB (binary GLTF) - preserves element colors and materials, ideal for visualization in Blender, Unity, web viewers`,
    },
    {
      label: `OBJ`,
      format: `obj`,
      hint: `Export as OBJ (Wavefront Object) - widely supported 3D format with material references, works in most 3D applications`,
    },
  ] as const

  let wrapper_canvas = $state.raw<HTMLCanvasElement | null>(null)
  let flight_running = $state(false)

  $effect(() => observe_canvas_presence(wrapper, (found) => (wrapper_canvas = found)))
  let has_canvas = $derived(Boolean(image_canvas || wrapper_canvas))

  // Set by a failed export; cleared with the prediction it is about (a cleared or replaced one
  // has no Prediction section left whose next export would reset it)
  let prediction_error = $derived.by(() => {
    void prediction
    return ``
  })
  function prediction_text(): string | null {
    prediction_error = ``
    try {
      return prediction ? prediction_to_json(prediction) : null
    } catch (error) {
      prediction_error = `Export failed: ${String(error)}. Correct the prediction metadata and retry.`
      return null
    }
  }

  const sections = $derived<ExportSection[]>([
    ...(prediction
      ? [
          {
            title: `Prediction`,
            items: [
              {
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
      title: `Export as text`,
      items: Object.values(exports.STRUCT_TEXT_FORMATS).map(
        ({ label, hint, to_str, ext, mime, unavailable_reason }) => {
          const disabled_reason = unavailable_reason(structure, sym_data)
          return {
            label,
            hint,
            disabled: Boolean(disabled_reason),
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
    {
      title: `Export as image`,
      items: [
        {
          label: `PNG`,
          disabled: !has_canvas,
          disabled_reason: has_canvas ? undefined : `Waiting for the 3D view to render`,
          show_dpi: true,
          on_download: (context: FileExportContext) => {
            const canvas = image_canvas ?? wrapper?.querySelector(`canvas`)
            if (!canvas) throw new Error(`Canvas element not found for PNG export`)
            return export_canvas_as_png(canvas, context.filename, png_dpi, context)
          },
        },
      ],
    },
    ...(enable_3d_export
      ? [
          {
            title: `Export as 3D model`,
            items: model_3d_formats.map(({ label, format, hint }) => ({
              label,
              hint,
              save_as_reason: format === `obj` ? OBJ_SAVE_AS_REASON : undefined,
              disabled: !scene,
              disabled_reason: scene ? undefined : `Waiting for the 3D view to render`,
              on_download: (context: FileExportContext) =>
                scene && export_scene_as(scene, format, context.filename, context),
            })),
          },
        ]
      : []),
  ])
</script>

{#if prediction_error}<p role="alert">{prediction_error}</p>{/if}

<ExportPane
  state={export_state}
  busy={flight_running}
  bind:export_pane_open
  bind:persistent={export_pane_persistent}
  bind:png_dpi
  sections={export_pane_open ? sections : []}
  {pane_props}
  toggle_props={{
    title: export_pane_open ? `` : enable_3d_export ? `Export Structure` : `Export Slice`,
    ...toggle_props,
    class: [`structure-export-toggle`, toggle_props?.class],
  }}
>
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
      style="display: inline-flex; align-items: center; gap: 0.5em; justify-self: start"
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
    bind:persistent={flight_pane_persistent}
    canvas={wrapper_canvas}
    source_key={series_key}
    filename={image_filename ?? `structure`}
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
