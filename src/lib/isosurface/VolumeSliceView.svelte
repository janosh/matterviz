<script lang="ts">
  import { value_key } from 'svelte-widgets/utils'
  import { format_num } from 'svelte-widgets/format'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import { untrack } from 'svelte'
  import type { ExportProps } from 'svelte-widgets/export'
  import type { HTMLAttributes } from 'svelte/elements'
  import { resolve_slice_plane, sample_plane_slice, upsample_volume } from './slice.ts'
  import { create_volume_slice_settings, type VolumeSliceSettings } from './slice-settings.ts'
  import type { VolumetricData } from './types.ts'
  import VolumeSlice from './VolumeSlice.svelte'

  let {
    volume,
    settings = $bindable(create_volume_slice_settings()),
    export_formats,
    export_filename,
    on_export,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    volume?: VolumetricData
    settings?: Partial<VolumeSliceSettings>
  } & ExportProps = $props()

  let resolved_settings = $derived(create_volume_slice_settings(settings))
  let sampling_settings = $state<VolumeSliceSettings>()

  function update_position(position: number): void {
    const next_settings = create_volume_slice_settings({ ...resolved_settings, position })
    settings = next_settings
    sampling_settings = next_settings
  }

  // Render from the sampled snapshot so the canvas only repaints when the slice itself
  // changes. Reading resolved_settings here would repaint on every unrelated keystroke,
  // which costs milliseconds proportional to resolution.
  let render_settings = $derived(sampling_settings ?? resolved_settings)

  // Coalesce settings-pane edits to one resample per frame, so a pane slider drag tracks the
  // pointer; the canvas position slider samples directly.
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
  let fine_volume = $derived(volume && upsample_volume(volume))

  let computed_slice = $derived.by(() => {
    if (!fine_volume || !sampling_key) return null
    const sampled = untrack(() => sampling_settings)
    const plane = sampled && resolve_slice_plane(fine_volume, sampled)
    if (!sampled || !plane) return null
    const resolution =
      sampled.resolution > 0 ? sampled.resolution : Math.max(...fine_volume.dims)
    // hkl slices sample a square grid, Cartesian ones size the longer side by `resolution`
    return sample_plane_slice(fine_volume, plane, {
      resolution: sampled.plane_mode === `hkl` ? [resolution, resolution] : resolution,
    })
  })
</script>

<div
  {...rest}
  class={[`volume-slice-view`, rest.class]}
  role="region"
  aria-label="Volumetric cross-section"
  data-testid="volume-slice"
>
  {#if computed_slice}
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
    {#if resolved_settings.plane_mode === `hkl`}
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
  {:else}
    <StatusMessage
      message={volume
        ? `The selected plane does not intersect the volume.`
        : `No volumetric data available.`}
      type={volume ? `warning` : `info`}
    />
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
    /* one cell the slice fills, shared by every child: that makes it the containing block of
       the position slider, which then counts from the content box like the slice and stays
       on it when the caller's style pads the root. Unplaced, it would count from the padding
       box */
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
