<script lang="ts">
  import NumberRangeInput from 'svelte-widgets/NumberRangeInput.svelte'
  import SettingsSection from 'svelte-widgets/SettingsSection.svelte'
  import { format_bytes, format_num } from 'svelte-widgets/format'
  import { materialize_frame_result } from '#lib/trajectory/frame.ts'

  import { track_settings } from '#lib/controls.ts'
  import type { PaneProps, PaneToggleProps } from '#lib/overlays/index.ts'
  import type { PanePin } from '#lib/overlays/viewer-panes.svelte.ts'
  import {
    export_trajectory_video,
    is_video_export_supported,
    type VideoFormat,
  } from '#lib/trajectory/video.ts'
  import { DEFAULT_PNG_DPI, observe_canvas_presence } from 'svelte-widgets/figure-export'
  import { FileExportState, type FileExportContext } from 'svelte-widgets/browser'
  import ExportPane from '#lib/io/ExportPane.svelte'
  import {
    export_sink,
    figure_sources,
    type ExportItem,
    type ExportProps,
    type ExportSection,
  } from 'svelte-widgets/export'
  import { display_idx, from_display_idx } from '#lib/labels.ts'
  import TaskStatus from 'svelte-widgets/TaskStatus.svelte'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import {
    poscar_export_unavailable_reason,
    XYZ_DISORDER_NOTE,
    xyz_export_unavailable_reason,
    xyz_writes_occu,
  } from '#lib/structure/export.ts'
  import type { AnyStructure } from '#lib/structure/index.ts'
  import type { TrajectoryRun } from '#lib/trajectory/index.ts'
  import type { TrajectoryFrameResolver } from '#lib/trajectory/file-export.ts'
  import {
    collect_frame_property_rows,
    create_poscar_frame_range_zip,
    frame_rows_to_csv,
    frame_rows_to_json,
    serialize_extxyz_frame_range,
    trajectory_export_basename,
  } from '#lib/trajectory/file-export.ts'
  import { tooltip } from 'svelte-widgets/attachments'
  import { abortable, clamp } from 'svelte-widgets/utils'
  import { getAbortSignal } from 'svelte'
  import CameraFlightPane from '#lib/scene/CameraFlightPane.svelte'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { Camera, Download } from 'svelte-widgets/icons'
  import { camera_flight_frame, type CameraFlight } from '#lib/scene/camera-flight.ts'

  let {
    export_pane_open = $bindable(false),
    flight_pane_open = $bindable(false),
    pin_of,
    run,
    wrapper,
    filename = `trajectory`,
    current_step_idx = 0,
    current_structure,
    on_step_change,
    resolve_frame,
    prepare_display_frame,
    on_flight_start,
    export_formats,
    export_filename,
    on_export,
    pane_props = {},
    toggle_props = {},
    ...rest
  }: ExportProps & {
    export_pane_open?: boolean
    flight_pane_open?: boolean
    pin_of?: (pane: `export` | `flight`) => PanePin
    run?: TrajectoryRun
    // The viewer's root: the figure of image exports, its structure view the source of
    // video ones
    wrapper?: HTMLDivElement
    // The trajectory's source file, whose cleaned-up base name files export under unless
    // `export_filename` names them (used as given)
    filename?: string
    current_step_idx?: number
    // The displayed frame's structure, checked with the preview for disordered sites
    current_structure?: AnyStructure
    // Function to change trajectory step during export
    on_step_change?: (step_idx: number) => Promise<void> | void
    // Loads one frame by index. Indexed trajectories keep only a few frames in `frames`, so
    // without this the data exports below would silently write a truncated file.
    resolve_frame?: TrajectoryFrameResolver
    // Numeric renderers own their display buffers; wait for them before camera/video capture.
    prepare_display_frame?: (idx: number, signal: AbortSignal) => Promise<void>
    // Pause playback for deterministic stepping; returns a callback to restore playback.
    on_flight_start?: () => () => void
    pane_props?: PaneProps
    toggle_props?: PaneToggleProps
  } = $props()

  type TableFormat = `csv` | `json`

  const default_basename = $derived(export_filename ?? trajectory_export_basename(filename))
  const export_state = new FileExportState(() => default_basename)

  // Which export is running (one at a time) and how far along it is
  let running = $state<{
    label: string
    progress: number
    controller: AbortController
  } | null>(null)
  let flight_running = $state(false)
  let png_dpi = $state(DEFAULT_PNG_DPI)
  let opaque = $state(false)
  let video_fps = $state(30)
  let video_width = $state(1920)
  let video_height = $state(1080)
  let bitrate_mbps = $state(20)
  let camera_flight = $state.raw<CameraFlight>()
  let run_signal: AbortSignal
  $effect(() => {
    if (!run) return
    run_signal = getAbortSignal()
    return () => running?.controller.abort()
  })

  let total_frames_available = $derived(run?.frame_count ?? 0)
  let last_frame = $derived(Math.max(1, total_frames_available))
  // 1-based frame numbers as the inputs, file names and hints show them; exporters get the
  // 0-based indices. Writable deriveds keyed on the run, so loading another trajectory (even
  // one with the same frame count) resets to all its frames.
  let start_frame = $derived.by(() => {
    void run
    return 1
  })
  let end_frame = $derived.by(() => {
    void run
    return last_frame
  })
  $effect(() => {
    start_frame = clamp(start_frame, 1, last_frame)
    end_frame = clamp(end_frame, start_frame, last_frame)
  })
  const [start_idx, end_idx] = $derived([start_frame, end_frame].map(from_display_idx))
  let export_frame_count = $derived(end_frame >= start_frame ? end_frame - start_frame + 1 : 0)
  const flight_duration = $derived(camera_flight?.keyframes.at(-1)?.time ?? 0)
  const video_frame_count = $derived(
    camera_flight ? Math.max(1, Math.round(flight_duration * video_fps)) : export_frame_count,
  )
  let range = $derived(`${start_frame}-${end_frame}`)
  let data_export_disabled = $derived(
    running !== null || flight_running || !run || export_frame_count === 0,
  )
  // Preview is frame zero; only gate ranges containing it. Writers validate every frame.
  const gated_preview = $derived(run && start_idx === 0 ? run.preview.structure : undefined)
  const poscar_reason = $derived(
    gated_preview && poscar_export_unavailable_reason(gated_preview),
  )
  const xyz_reason = $derived(gated_preview && xyz_export_unavailable_reason(gated_preview))
  // Other frames are not read for this: the preview and the displayed frame stand for the run
  const show_xyz_note = $derived(
    export_pane_open &&
      !xyz_reason &&
      [run?.preview.structure, current_structure].some(
        (structure) => structure && xyz_writes_occu(structure),
      ),
  )

  let canvas = $state.raw<HTMLCanvasElement | null>(null)
  // the structure view's canvas, not one a plot paints its markers on
  $effect(() =>
    observe_canvas_presence(wrapper, (found) => (canvas = found), `.viewport-stage canvas`),
  )
  const video_formats = $derived(
    ([`webm`, `mp4`] as const)
      .filter((format) => export_formats?.includes(format) ?? true)
      .map((format) => ({
        format,
        label: format === `webm` ? `WebM` : `MP4`,
        supported: is_video_export_supported(format),
      })),
  )
  let file_size_bytes = $derived(
    canvas ? (bitrate_mbps * 1e6 * video_frame_count) / video_fps / 8 : 0,
  )

  const frame_at: TrajectoryFrameResolver = (idx, signal) =>
    resolve_frame
      ? resolve_frame(idx, signal)
      : run
        ? materialize_frame_result(run.read_frame(idx, signal))
        : null

  async function prepare_frame(idx: number, signal: AbortSignal) {
    if (!prepare_display_frame) {
      const frame = await frame_at(idx, signal)
      signal.throwIfAborted()
      if (!frame) throw new Error(`Trajectory frame ${display_idx(idx)} is unavailable`)
    }
    await on_step_change?.(idx)
    await prepare_display_frame?.(idx, signal)
  }

  const on_progress = (done: number, total: number) => {
    if (running) running.progress = (done / total) * 100
  }

  // Run one export under the progress bar and its cancel button. The task acts through side
  // effects (a download) or returns the text to copy. Errors go to the pane, which shows
  // them; a cancelled task throws its signal's reason, which the pane takes as a cancel.
  async function run_export<Result>(
    label: string,
    task: (signal: AbortSignal) => Promise<Result>,
  ): Promise<Result> {
    const controller = new AbortController()
    running = { label, progress: 0, controller }
    try {
      return await task(controller.signal)
    } catch (error) {
      throw controller.signal.aborted ? controller.signal.reason : error
    } finally {
      running = null
    }
  }

  // Every frame in the range, resolved one at a time (or read off run properties when they cover
  // the range), so an indexed trajectory exports its full range and not the ~10 frames it
  // holds in memory.
  const serialize_table = async (format: TableFormat, signal: AbortSignal) => {
    if (!run) throw new Error(`No trajectory to export`)
    const table = await collect_frame_property_rows(
      start_idx,
      end_idx,
      frame_at,
      run,
      on_progress,
      signal,
    )
    return format === `csv` ? frame_rows_to_csv(table) : frame_rows_to_json(table)
  }

  const data_export_item = (
    item: ExportItem,
    suffix: string,
    mime: string,
    serialize: (signal: AbortSignal, filename: string) => Promise<string | Blob>,
  ): ExportItem => ({
    ...item,
    disabled: data_export_disabled,
    on_download: ({ filename: basename, open }) =>
      run_export(item.label, async (signal) => {
        const write = await open(`${basename}${suffix}`, mime, signal)
        await write(await serialize(signal, basename))
      }),
  })

  async function export_video(format: VideoFormat, context: FileExportContext) {
    // the video buttons are disabled until all three exist
    if (!run || !on_step_change || !canvas)
      throw new Error(`The trajectory viewer is not ready for video export`)
    const video_canvas = canvas
    const original_step = current_step_idx
    const export_run = run
    const lifetime_signal = run_signal
    const [first_idx, last_idx] = [start_idx, end_idx]
    const flight = camera_flight && structuredClone(camera_flight)
    const frame_count = video_frame_count
    await run_export(format.toUpperCase(), async (signal) => {
      const output_name = `${context.filename}.${format}`
      const write = await context.open(output_name, `video/${format}`, signal)
      // The viewer pauses playback here, before a lazy frame read can take over.
      await on_step_change(original_step)
      await export_trajectory_video(video_canvas, output_name, {
        format,
        fps: video_fps,
        total_frames: frame_count,
        width: video_width,
        height: video_height,
        bitrate: bitrate_mbps * 1e6,
        camera_flight: flight,
        signal,
        on_save: write,
        on_progress: (progress) => {
          if (running) running.progress = progress
        },
        on_step: (idx) =>
          prepare_frame(
            flight
              ? camera_flight_frame(
                  frame_count <= 1 ? 0 : idx / (frame_count - 1),
                  first_idx,
                  last_idx,
                )
              : first_idx + idx,
            signal,
          ),
        on_finish: async () => {
          if (run !== export_run || lifetime_signal.aborted) return
          // Cancel still restores the mounted viewer; teardown must also release a read
          // from a custom resolver that ignores its signal.
          try {
            const frame = await abortable(
              () => frame_at(original_step, lifetime_signal),
              lifetime_signal,
            )
            if (!frame)
              throw new Error(`Trajectory frame ${display_idx(original_step)} is unavailable`)
          } finally {
            if (run === export_run && !lifetime_signal.aborted)
              await on_step_change(original_step)
          }
        },
      })
    })
  }

  let sections = $derived<ExportSection[]>([
    {
      title: `Data`,
      items: [
        data_export_item(
          {
            format: `extxyz`,
            label: `extXYZ`,
            hint: `All frames ${range} as one extended XYZ file`,
            disabled_reason: xyz_reason,
          },
          `.extxyz`,
          `chemical/x-xyz`,
          (signal) =>
            serialize_extxyz_frame_range(start_idx, end_idx, frame_at, on_progress, signal),
        ),
        data_export_item(
          {
            format: `poscar`,
            label: `POSCAR ZIP`,
            hint: `One numbered POSCAR per frame, zipped`,
            disabled_reason: poscar_reason,
          },
          `_poscar_${range}.zip`,
          `application/zip`,
          (signal, basename) =>
            create_poscar_frame_range_zip(
              start_idx,
              end_idx,
              frame_at,
              basename,
              total_frames_available,
              on_progress,
              signal,
            ),
        ),
      ],
    },
    {
      title: `Properties`,
      items: ([`csv`, `json`] as const).map((format) =>
        data_export_item(
          {
            format,
            label: format.toUpperCase(),
            hint:
              format === `csv`
                ? `One row per frame over frames ${range}: frame number, MD step, then numeric properties with units and text labels`
                : `Same per-frame properties and labels as the CSV, with a separate units map`,
            copy_text: () =>
              run_export(format.toUpperCase(), (signal) => serialize_table(format, signal)),
          },
          `_frames_${range}.${format}`,
          format === `csv` ? `text/csv` : `application/json`,
          (signal) => serialize_table(format, signal),
        ),
      ),
    },
  ])

  const frame_range_settings = $derived(
    track_settings(() => ({ start_frame, end_frame }), {
      start_frame: 1,
      end_frame: last_frame,
    }),
  )
  const video_settings_settings = track_settings(
    () => ({ video_fps, video_width, video_height, bitrate_mbps }),
    { video_fps: 30, video_width: 1920, video_height: 1080, bitrate_mbps: 20 },
  )
</script>

{#snippet frame_range_inputs(first_label: string, last_label: string, slider_labels = false)}
  <NumberRangeInput
    min={1}
    max={last_frame}
    step={1}
    bind:value={start_frame}
    range_props={slider_labels ? { 'aria-label': `${first_label} slider` } : undefined}
    >{first_label}</NumberRangeInput
  >
  <NumberRangeInput
    min={start_frame}
    max={last_frame}
    step={1}
    bind:value={end_frame}
    range_props={slider_labels ? { 'aria-label': `${last_label} slider` } : undefined}
    >{last_label}</NumberRangeInput
  >
{/snippet}

<ExportPane
  state={export_state}
  busy={running !== null || flight_running}
  bind:export_pane_open
  pin={pin_of?.(`export`)}
  {pane_props}
  toggle_props={{
    title: export_pane_open ? `` : `Export Trajectory`,
    ...toggle_props,
    class: [`trajectory-export-toggle`, toggle_props?.class],
  }}
  sources={figure_sources(() => wrapper)}
  {sections}
  {export_formats}
  {on_export}
  bind:png_dpi
  bind:opaque
  {...rest}
>
  {#snippet header()}
    <!-- Shared by the data and video exports, so it sits outside the MediaRecorder gate -->
    <hr />
    <SettingsSection
      title="Frame Range"
      changed_keys={frame_range_settings.changed_keys}
      on_reset={() => ({ start_frame, end_frame } = frame_range_settings.snapshot())}
    >
      {@render frame_range_inputs(`Start Frame`, `End Frame`)}
    </SettingsSection>
    {#if show_xyz_note}
      <small style="font-size: 0.8em; opacity: 0.75">{@html XYZ_DISORDER_NOTE}</small>
    {/if}
  {/snippet}

  {#if running}
    <div class="export-info export-progress">
      <TaskStatus
        spinner
        label={`Exporting ${running.label}…`}
        value={running.progress}
        labels={{ cancel: `Cancel export` }}
        on_cancel={() => running?.controller.abort()}
      />
    </div>
  {/if}

  {#if video_formats.length}
    <h4>Export Video · AV1</h4>

    {#if run && on_step_change}
      <button
        type="button"
        disabled={running !== null}
        style="display: inline-flex; align-items: center; gap: 0.5em; justify-self: start"
        onclick={() => {
          flight_pane_open = true
          export_pane_open = false
        }}
      >
        <Icon icon={Camera} /> Plan camera flight
      </button>
    {/if}

    {#if !video_formats.some(({ supported }) => supported)}
      <StatusMessage
        message="This browser does not support AV1 video recording."
        type="warning"
        class="warning"
      />
    {:else}
      <SettingsSection
        title="Video Settings"
        changed_keys={video_settings_settings.changed_keys}
        on_reset={() =>
          ({ video_fps, video_width, video_height, bitrate_mbps } =
            video_settings_settings.snapshot())}
      >
        <NumberRangeInput min={10} max={60} step={1} bind:value={video_fps}
          >Frame Rate (FPS)</NumberRangeInput
        >

        <NumberRangeInput min={2} max={7680} step={2} bind:value={video_width}
          >Width (px)</NumberRangeInput
        >
        <NumberRangeInput min={2} max={4320} step={2} bind:value={video_height}
          >Height (px)</NumberRangeInput
        >
        <NumberRangeInput min={1} max={200} step={1} bind:value={bitrate_mbps}
          >Bitrate (Mbps)</NumberRangeInput
        >
        {#if camera_flight}<small
            >Includes camera flight · {video_frame_count} video frames</small
          >{/if}
      </SettingsSection>

      <div class="export-buttons">
        {#each video_formats as { label, format, supported } (format)}
          <div style="display: flex; align-items: center; gap: 4pt">
            {label}
            <button
              type="button"
              onclick={() =>
                export_state.run(
                  (context) => export_video(format, context),
                  export_sink(format, on_export, { png_dpi, opaque }),
                )}
              disabled={data_export_disabled ||
                export_state.disabled ||
                !on_step_change ||
                !canvas ||
                !supported}
              aria-label="Download {label}"
              {@attach tooltip({
                content: supported
                  ? `Export AV1 video as ${label}`
                  : `AV1 recording in ${label} is not supported in this browser`,
              })}
            >
              <Icon icon={Download} />
            </button>
          </div>
        {/each}
      </div>

      <div class="export-info">
        {format_num(video_frame_count / video_fps, `.1f`)}s ({export_frame_count} frames: {range})
        {#if file_size_bytes > 0}• ~{format_bytes(file_size_bytes)}{/if}
      </div>

      {#if run && !canvas}
        <StatusMessage
          message="Video needs the structure view, which is not showing"
          type="warning"
        />
      {/if}
    {/if}
  {/if}
</ExportPane>

{#if run && on_step_change}
  {#key run}
    <CameraFlightPane
      bind:open={flight_pane_open}
      pin={pin_of?.(`flight`)}
      {canvas}
      filename={default_basename}
      source_key={run}
      disabled={running !== null}
      bind:busy={flight_running}
      class_prefix="trajectory-flight"
      {pane_props}
      on_export={() => {
        export_pane_open = true
        flight_pane_open = false
      }}
      on_change={(flight) => (camera_flight = flight)}
      timeline={{
        start: start_idx,
        end: end_idx,
        current: current_step_idx,
        begin: on_flight_start,
        prepare: prepare_frame,
      }}
    >
      {#snippet timeline_controls()}
        {@render frame_range_inputs(`First MD frame`, `Last MD frame`, true)}
      {/snippet}
    </CameraFlightPane>
  {/key}
{/if}

<style>
  /* the frame range and video sections, set apart like the export panel's own sections */
  h4,
  hr {
    margin: var(--export-panel-section-gap, 8pt) 0 0;
    padding-top: var(--export-panel-section-gap, 8pt);
    border: none;
    border-top: var(
      --export-panel-rule,
      1px solid var(--border-color, color-mix(in srgb, currentColor 18%, transparent))
    );
  }
  hr {
    width: 100%;
    height: 0;
    padding-top: 0;
    margin-bottom: 4pt;
    background: none;
  }
  .export-buttons {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--export-panel-gap, 8pt 14pt);
    button {
      color: var(--export-panel-icon-color, var(--accent-color));
    }
  }
  .export-progress {
    text-align: center;
    --task-status-justify: center;
  }
  .export-info {
    margin-top: 1ex;
    padding: 1ex;
    background: var(--surface-bg, rgba(0, 0, 0, 0.05));
    border-radius: 4px;
    font-size: 0.9em;
    color: var(--text-color-muted);
  }
</style>
