<script lang="ts">
  import { same_while_equal, to_error } from 'svelte-widgets/utils'
  import { format_num } from 'svelte-widgets/format'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import { getAbortSignal, untrack } from 'svelte'
  import type { Vec2 } from '#lib/math.ts'
  import type { ExportProps } from 'svelte-widgets/export'
  import type { HTMLAttributes } from 'svelte/elements'
  import {
    resolve_slice_plane,
    sample_plane_slice,
    upsample_volume,
    type CartesianPlane,
    type SliceResult,
  } from './slice.ts'
  import { field_key, request_plane_slice } from './provider.ts'
  import { create_volume_slice_settings, type VolumeSliceSettings } from './slice-settings.ts'
  import { is_local_volume, type VolumeProvider, type VolumeSource } from './types.ts'
  import VolumeSlice from './VolumeSlice.svelte'

  let {
    volume,
    volume_provider,
    loading = $bindable(false),
    settings = $bindable(create_volume_slice_settings()),
    overlay_root,
    export_formats,
    export_filename,
    on_export,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    volume?: VolumeSource
    // `slice` is called only for fields without grid values, never for color or contour edits.
    volume_provider?: VolumeProvider
    loading?: boolean
    settings?: Partial<VolumeSliceSettings>
    overlay_root?: HTMLElement // see VolumeSlice
  } & ExportProps = $props()

  const slice_provider = $derived(volume_provider?.slice)
  const resolved_settings = $derived(create_volume_slice_settings(settings))
  let root = $state<HTMLDivElement>()
  let sampling_settings = $state.raw<VolumeSliceSettings>()

  function update_position(position: number): void {
    settings = { ...resolved_settings, position }
    if (volume && is_local_volume(volume)) sampling_settings = resolved_settings
  }

  // Sample and render the same snapshot once per frame. A local slider updates immediately.
  $effect.pre(() => {
    const next_settings = resolved_settings
    if (!untrack(() => sampling_settings) || (volume && !is_local_volume(volume))) {
      sampling_settings = next_settings
      return
    }
    const frame = requestAnimationFrame(() => (sampling_settings = next_settings))
    return () => cancelAnimationFrame(frame)
  })

  // Style edits and inactive plane controls must not invalidate samples.
  const keep_plane = same_while_equal<{ plane: CartesianPlane; resolution: number | Vec2 }>()
  const sampling = $derived.by(() => {
    if (!volume || !sampling_settings) return null
    const plane = resolve_slice_plane(volume, sampling_settings)
    if (!plane) return null
    // Native size belongs to the input grid, independent of host or local smoothing. An
    // emptied resolution input is null and means native too.
    const { resolution, plane_mode } = sampling_settings
    const size = resolution > 0 ? resolution : Math.max(...volume.dims)
    if (!Number.isSafeInteger(Math.round(size)))
      return new RangeError(`Invalid slice resolution ${size}`)
    // HKL uses a square grid. Cartesian planes preserve the physical aspect ratio.
    return keep_plane({ plane, resolution: plane_mode === `hkl` ? [size, size] : size })
  })

  // Undefined until a field's first reply, null for a plane outside the cell. The last slice
  // stays up while the field's next plane loads, but never under another field's label.
  let remote_slice = $state.raw<SliceResult | Error | null>()
  let remote_field: string | undefined
  let last_request: { id: string; time: number } | undefined
  $effect.pre(() => {
    loading = false
    const source = volume
    if (!source || is_local_volume(source) || !sampling || sampling instanceof Error) return
    const { id } = source
    const field = field_key(source)
    if (field !== remote_field || untrack(() => remote_slice) instanceof Error)
      remote_slice = undefined
    remote_field = field
    const { plane, resolution } = sampling
    const provider = slice_provider
    loading = true
    const signal = getAbortSignal()
    // Send a new field immediately, then at most ten planes per second while dragging.
    const send = async () => {
      last_request = { id, time: performance.now() }
      const slice = await request_plane_slice(
        source,
        plane,
        resolution,
        provider,
        signal,
      ).catch(to_error)
      if (signal.aborted) return
      remote_slice = slice
      loading = false
    }
    const delay = last_request?.id === id ? last_request.time + 100 - performance.now() : 0
    // State read inside a host callback must not become a sampling dependency.
    if (delay <= 0) return untrack(() => void send())
    const timer = setTimeout(send, delay)
    return () => clearTimeout(timer)
  })
  // Smooth local isolines once per volume, never per slider frame.
  const local = $derived(volume && is_local_volume(volume) && upsample_volume(volume))
  const computed_slice = $derived.by(() => {
    if (!sampling || sampling instanceof Error) return sampling
    const { plane, resolution } = sampling
    return local ? sample_plane_slice(local, plane, { resolution }) : remote_slice
  })
</script>

<div
  {...rest}
  bind:this={root}
  class={[`volume-slice-view`, rest.class]}
  role="region"
  aria-label="Volumetric cross-section"
  data-testid="volume-slice"
  aria-busy={loading}>
  {#if computed_slice === undefined}
    <StatusMessage message="Loading cross-section…" type="info" />
  {:else if computed_slice instanceof Error}
    <StatusMessage message={`Cross-section failed: ${computed_slice.message}`} type="error" />
  {:else if computed_slice && sampling_settings}
    <VolumeSlice
      slice={computed_slice}
      mode={sampling_settings.render_mode}
      color_scale={sampling_settings.color_scale}
      symmetric={sampling_settings.symmetric}
      color_range={volume?.color_range}
      contour_levels={sampling_settings.contour_levels}
      color_bar={{ title: volume?.label ?? `Value` }}
      overlay_root={overlay_root ?? root}
      export_formats={loading ? [] : export_formats}
      {export_filename}
      {on_export} />
    {const { min, max, data } = $derived(computed_slice)}
    {#if loading || (min === 0 && max === 0 && data.includes(0))}
      <span
        role="status"
        data-export-exclude
        data-overlay-parts=""
        style:place-self={loading ? `start center` : `center`}
        style="z-index: 1; padding: 0.3em 0.6em">
        {loading ? `Updating cross-section…` : `Zero everywhere on this plane`}
      </span>
    {/if}
  {:else}
    <StatusMessage
      message={
        volume
          ? `The selected plane does not intersect the volume.`
          : `No volumetric data available.`
      }
      type={volume ? `warning` : `info`} />
  {/if}
  {#if volume && resolved_settings.plane_mode === `hkl`}
    <label class="slice-position-control" data-export-exclude data-overlay-parts="">
      <span>d = {format_num(resolved_settings.position, `.2f`)}</span>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        aria-label="Slice position on canvas"
        bind:value={() => resolved_settings.position, update_position} />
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
    border-radius: var(--scene-border-radius);
    --volume-slice-height: 100%;
    --volume-slice-canvas-height: 100%;
    /* one cell for every child: overlays count from the content box (see Structure.svelte) */
    container-type: inline-size;
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    > :global(*) {
      grid-area: 1 / 1 / 2 / 2;
    }
    /* the canvas spans the view, so its outline would only show in the rounded corners */
    :global(canvas) {
      outline: none;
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
    padding: 0.2em 0.6em;
    line-height: 1.3;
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
    /* tinted like the text, which contrasts with the slice */
    color: inherit;
    --range-track-bg-override: color-mix(in srgb, currentColor 25%, transparent);
    --range-track-border-override: transparent;
  }
</style>
