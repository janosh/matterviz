<script lang="ts">
  import { to_error, value_key } from 'svelte-widgets/utils'
  import { format_num } from 'svelte-widgets/format'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import { getAbortSignal, untrack } from 'svelte'
  import type { Vec2 } from '#lib/math.ts'
  import type { ExportProps } from 'svelte-widgets/export'
  import type { HTMLAttributes } from 'svelte/elements'
  import {
    request_plane_slice,
    resolve_slice_plane,
    sample_plane_slice,
    upsample_volume,
    type SliceProvider,
    type SliceResult,
  } from './slice.ts'
  import { create_volume_slice_settings, type VolumeSliceSettings } from './slice-settings.ts'
  import { is_local_volume, type VolumeSource } from './types.ts'
  import VolumeSlice from './VolumeSlice.svelte'

  let {
    volume,
    slice_provider,
    settings = $bindable(create_volume_slice_settings()),
    export_formats,
    export_filename,
    on_export,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    volume?: VolumeSource
    // Called only for fields without grid values. Changes to colors or contours stay local.
    slice_provider?: SliceProvider
    settings?: Partial<VolumeSliceSettings>
  } & ExportProps = $props()

  let resolved_settings = $derived(create_volume_slice_settings(settings))
  let sampling_settings = $state<VolumeSliceSettings>()

  function update_position(position: number): void {
    const next_settings = create_volume_slice_settings({ ...resolved_settings, position })
    settings = next_settings
    if (volume && is_local_volume(volume)) sampling_settings = next_settings
  }

  // Render from the sampled snapshot so the canvas only repaints when the slice itself
  // changes. Reading resolved_settings here would repaint on every unrelated keystroke,
  // which costs milliseconds proportional to resolution.
  let render_settings = $derived(sampling_settings ?? resolved_settings)

  // Coalesce settings-pane edits to one resample per frame, so a pane slider drag tracks the
  // pointer. Only a local canvas slider bypasses this limit.
  $effect.pre(() => {
    const next_settings = resolved_settings
    if (!untrack(() => sampling_settings)) {
      sampling_settings = next_settings
      return
    }
    const frame = requestAnimationFrame(() => (sampling_settings = next_settings))
    return () => cancelAnimationFrame(frame)
  })

  // Only the plane and resolution decide the sampled values: a string key compares by value,
  // so rendering-only edits (colour scale, contours, 3D plane toggle) repaint without
  // re-sampling
  let sampling_key = $derived.by(() => {
    if (!sampling_settings) return null
    const { render_mode, color_scale, contour_levels, symmetric, show_plane, ...plane } =
      sampling_settings
    return value_key(plane)
  })

  // smooth isolines on coarse grids; refined once per volume, not per slider frame
  const field = $derived(volume && is_local_volume(volume) ? upsample_volume(volume) : volume)

  const sampling = $derived.by(() => {
    if (!field || !sampling_key) return null
    const sampled = untrack(() => sampling_settings)
    const plane = sampled && resolve_slice_plane(field, sampled)
    if (!sampled || !plane) return null
    const size = sampled.resolution > 0 ? sampled.resolution : Math.max(...field.dims)
    // HKL uses a square grid. Cartesian planes preserve the physical aspect ratio.
    const resolution: number | Vec2 = sampled.plane_mode === `hkl` ? [size, size] : size
    return { field, plane, resolution }
  })

  // Undefined while waiting, null for a plane outside the cell. Never render a late reply
  // under the next field's label, even when the host ignores cancellation.
  let remote_slice = $state.raw<SliceResult | Error | null>()
  $effect.pre(() => {
    remote_slice = undefined
    if (!sampling || is_local_volume(sampling.field)) return
    const { field: source, plane, resolution } = sampling
    const provider = slice_provider
    if (!provider) {
      remote_slice = new Error(`Missing slice provider for ${source.id}`)
      return
    }
    const signal = getAbortSignal()
    // State read inside a host callback must not become a sampling dependency.
    const request: SliceProvider = (payload) => untrack(() => provider(payload))
    void request_plane_slice(source, plane, resolution, request, signal).then(
      (slice) => {
        if (!signal.aborted) remote_slice = slice
      },
      (error) => {
        if (!signal.aborted) remote_slice = to_error(error)
      },
    )
  })
  const computed_slice = $derived.by(() => {
    if (!sampling) return null
    const { field: source, plane, resolution } = sampling
    return is_local_volume(source)
      ? sample_plane_slice(source, plane, { resolution })
      : remote_slice
  })
</script>

<div
  {...rest}
  class={[`volume-slice-view`, rest.class]}
  role="region"
  aria-label="Volumetric cross-section"
  data-testid="volume-slice"
  aria-busy={computed_slice === undefined}
>
  {#if computed_slice === undefined}
    <StatusMessage message="Loading cross-section…" type="info" />
  {:else if computed_slice instanceof Error}
    <StatusMessage message={`Cross-section failed: ${computed_slice.message}`} type="error" />
  {:else if computed_slice}
    <VolumeSlice
      slice={computed_slice}
      mode={render_settings.render_mode}
      color_scale={render_settings.color_scale}
      symmetric={render_settings.symmetric}
      contour_levels={render_settings.contour_levels}
      color_bar={{ title: volume?.label ?? `Value` }}
      {export_formats}
      {export_filename}
      {on_export}
    />
  {:else}
    <StatusMessage
      message={volume
        ? `The selected plane does not intersect the volume.`
        : `No volumetric data available.`}
      type={volume ? `warning` : `info`}
    />
  {/if}
  {#if volume && resolved_settings.plane_mode === `hkl`}
    <label class="slice-position-control" data-export-exclude>
      <span>d = {format_num(resolved_settings.position, `.2f`)}</span>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        aria-label="Slice position on canvas"
        bind:value={() => resolved_settings.position, update_position}
      />
    </label>
  {/if}
</div>

<style>
  .volume-slice-view {
    position: relative;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    --volume-slice-height: 100%;
    --volume-slice-canvas-height: 100%;
    --volume-slice-object-fit: fill;
    /* one cell for every child: overlays count from the content box (see Structure.svelte) */
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    > :global(*) {
      grid-area: 1 / 1 / 2 / 2;
    }
  }
  .slice-position-control {
    position: absolute;
    z-index: 2;
    bottom: 0.75rem;
    left: 50%;
    display: flex;
    align-items: center;
    gap: 0.5em;
    width: min(18rem, calc(100% - 2rem));
    box-sizing: border-box;
    padding: 0.35em 0.6em;
    border-radius: var(--border-radius, 3pt);
    background: var(--chip-bg);
    box-shadow: 0 1px 4px color-mix(in srgb, currentColor 15%, transparent);
    font-size: 0.8em;
    opacity: 0;
    pointer-events: none;
    transform: translateX(-50%);
    transition: opacity 0.2s ease;
  }
  .volume-slice-view:is(:hover, :focus-within) .slice-position-control {
    opacity: 1;
    pointer-events: auto;
  }
  .slice-position-control span {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .slice-position-control input {
    flex: 1;
    min-width: 0;
  }
</style>
