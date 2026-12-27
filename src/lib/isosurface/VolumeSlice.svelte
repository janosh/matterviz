<script lang="ts">
  import { resolve_backdrop, resolve_computed_color } from '#lib/colors/index.ts'
  import { contrast_overlays } from '#lib/colors/overlay-contrast.ts'
  import type { Vec2 } from '#lib/math.ts'
  import ColorBar from '#lib/plot/core/components/ColorBar.svelte'
  import { to_color_scale_config } from '#lib/plot/core/scales.ts'
  import type { ColorScale } from '#lib/plot/core/types.ts'
  import type { ComponentProps } from 'svelte'
  import ChartHeaderControls, {
    EXPORT_ONLY,
  } from '#lib/plot/core/components/ChartHeaderControls.svelte'
  import { json_source, type ExportProps } from 'svelte-widgets/export'
  import type { HTMLAttributes } from 'svelte/elements'
  import type { SliceResult } from './slice.ts'
  import {
    contour_segments,
    DEFAULT_SLICE_SCHEME,
    mean_pixel_color,
    resolve_contour_thresholds,
    resolve_slice_value_range,
    slice_to_rgba,
  } from './slice-rendering.ts'
  import type { VolumeSliceMode } from './slice-rendering.ts'

  let {
    slice,
    mode = `both`,
    color_scale: color_scale_prop = DEFAULT_SLICE_SCHEME,
    symmetric = `auto`,
    color_range,
    contour_levels = 10,
    color_bar = {},
    overlay_root,
    export_formats,
    export_filename = `volume-slice`,
    on_export,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    slice?: SliceResult | null
    mode?: VolumeSliceMode
    color_scale?: ColorScale // unset value_range ends fit the slice (see `symmetric`)
    symmetric?: boolean | `auto`
    color_range?: Vec2 // to fit instead of the slice, see VolumetricData
    contour_levels?: number | number[]
    color_bar?: Partial<ComponentProps<typeof ColorBar>> | null // null hides it
    // Holds the viewer controls that may cover the slice, if not just its own (this element)
    overlay_root?: HTMLElement
  } & ExportProps = $props()

  let color_scale = $derived(to_color_scale_config(color_scale_prop, DEFAULT_SLICE_SCHEME))
  let value_range = $derived.by<Vec2>(() => {
    if (!slice) return [0, 1]
    const [min, max] = color_range ?? [slice.min, slice.max]
    return resolve_slice_value_range({ min, max }, color_scale, symmetric)
  })
  // For hosts whose field fades out inside its volume to paint around the plane, see
  // PseudopotentialViewer
  const zero_color = $derived.by(() => {
    if (mode === `contours`) return undefined
    const zero = { data: Float64Array.of(0), mask: Uint8Array.of(1), width: 1, height: 1 }
    const [red, green, blue, alpha] = slice_to_rgba(zero, color_scale, value_range)
    return `rgba(${red}, ${green}, ${blue}, ${alpha / 255})`
  })
  let contour_thresholds = $derived(resolve_contour_thresholds(value_range, contour_levels))
  let canvas = $state<HTMLCanvasElement>()
  // Contours are stroked in the canvas's CSS `color` (--volume-slice-contour-color).
  // getComputedStyle forces a style flush and the contour pass repaints on every slider
  // frame, so resolve the colour per theme/style change instead.
  const contour_color = resolve_computed_color(() => canvas, `color`, {
    fallback: `currentColor`,
    watch: [`--volume-slice-contour-color`],
  })

  let image_data: ImageData | undefined
  let contour_values = new Float64Array()
  let aspect_ratio = $derived.by(() => {
    if (!slice) return 1
    const u_span = slice.u_range[1] - slice.u_range[0]
    const v_span = slice.v_range[1] - slice.v_range[0]
    return v_span > 0 ? u_span / v_span : 1
  })

  // Clip to the cell/plane polygon in sampled pixel coordinates, y mirrored like the flipped
  // pixel rows
  function clip_to_slice_polygon(
    context: CanvasRenderingContext2D,
    { polygon, u_range, v_range, width, height }: SliceResult,
  ): void {
    const u_span = u_range[1] - u_range[0]
    const v_span = v_range[1] - v_range[0]
    context.beginPath()
    for (const [point_idx, [u_coord, v_coord]] of polygon.entries()) {
      const pixel_x = ((u_coord - u_range[0]) / u_span) * (width - 1) + 0.5
      const pixel_y = height - (((v_coord - v_range[0]) / v_span) * (height - 1) + 0.5)
      if (point_idx === 0) context.moveTo(pixel_x, pixel_y)
      else context.lineTo(pixel_x, pixel_y)
    }
    context.closePath()
    context.clip()
  }

  function draw_contours(context: CanvasRenderingContext2D, current_slice: SliceResult): void {
    if (contour_thresholds.length === 0) return
    const { data, mask, width, height } = current_slice
    if (contour_values.length !== data.length) contour_values = new Float64Array(data.length)
    // Masked pixels repeat their row's nearest in-mask value, and rows without one the nearest
    // filled row: a constant outside value made every level cross along the mask edge, inside
    // the clip polygon as often as outside it
    const valid = (idx: number): boolean => mask[idx] !== 0 && Number.isFinite(data[idx])
    let filled_row = -1
    for (let row = 0; row < height; row++) {
      const start = row * width
      let carry = Number.NaN
      for (let idx = start; idx < start + width && Number.isNaN(carry); idx++) {
        if (valid(idx)) carry = data[idx]
      }
      if (Number.isNaN(carry)) {
        if (filled_row >= 0) {
          contour_values.copyWithin(start, filled_row * width, (filled_row + 1) * width)
        }
        continue
      }
      for (let idx = start; idx < start + width; idx++) {
        if (valid(idx)) carry = data[idx]
        contour_values[idx] = carry
      }
      // leading rows without in-mask pixels repeat the first filled one
      if (filled_row < 0) {
        for (let empty_row = 0; empty_row < row; empty_row++) {
          contour_values.copyWithin(empty_row * width, start, start + width)
        }
      }
      filled_row = row
    }
    if (filled_row < 0) return
    context.save()
    clip_to_slice_polygon(context, current_slice)
    context.strokeStyle = contour_color.current
    context.lineWidth = 1
    // separate segments, so round caps stand in for the joins of a stroked ring
    context.lineCap = `round`
    context.beginPath()
    // y mirrored like the flipped pixel rows
    contour_segments(contour_values, width, height, contour_thresholds, (x0, y0, x1, y1) => {
      context.moveTo(x0, height - y0)
      context.lineTo(x1, height - y1)
    })
    context.stroke()
    context.restore()
  }

  function render_slice(): void {
    if (!canvas) return
    if (!slice) {
      canvas.getContext(`2d`)?.clearRect(0, 0, canvas.width, canvas.height)
      image_data = undefined
      return
    }
    // Assigning either dimension reallocates the backing store and resets all context state,
    // even when the value is unchanged — and slice size is constant while scrubbing.
    if (canvas.width !== slice.width) canvas.width = slice.width
    if (canvas.height !== slice.height) canvas.height = slice.height
    const context = canvas.getContext(`2d`)
    if (!context) return
    context.clearRect(0, 0, slice.width, slice.height)
    if (mode !== `contours`) {
      if (image_data?.width !== slice.width || image_data?.height !== slice.height) {
        image_data = context.createImageData(slice.width, slice.height)
      }
      slice_to_rgba(slice, color_scale, value_range, image_data.data)
      context.putImageData(image_data, 0, 0)
    }
    if (mode !== `filled`) draw_contours(context, slice)
  }

  $effect(render_slice)

  // === Overlay colors ===
  let root = $state<HTMLDivElement>()
  let [canvas_width, canvas_height] = $state([0, 0])
  // what transparent pixels show: the canvas's own background, else the page's
  const backdrop = resolve_backdrop(() => canvas, {
    css_var: [],
    watch: [`--volume-slice-zero-color`],
  })
  $effect(() => {
    const host = overlay_root ?? root
    if (!host || !canvas || !canvas_width || !canvas_height) return undefined
    void [color_scale, value_range] // repaint the pixels read below
    const pixels = slice && mode !== `contours` ? image_data : undefined
    const { width, height } = canvas
    const { left, top } = canvas.getBoundingClientRect()
    // slice pixels per CSS pixel, centered in the canvas by its object-fit
    const scale = Math.max(width / canvas_width, height / canvas_height)
    const to_pixel = (client_x: number, client_y: number): Vec2 => [
      (client_x - left - canvas_width / 2) * scale + width / 2,
      (client_y - top - canvas_height / 2) * scale + height / 2,
    ]
    return contrast_overlays(host, canvas, (box) => ({
      bg_color: pixels
        ? mean_pixel_color(
            pixels,
            to_pixel(box.left, box.top),
            to_pixel(box.right, box.bottom),
          )
        : `transparent`,
      backdrop: backdrop.current,
    }))
  })

  // The sampled grid with its plane: `values` holds `height` rows of `width` samples, the
  // first row at v_range[0], with null outside the cell/plane polygon
  const slice_json = ({ data, mask, ...plane }: SliceResult) => ({
    ...plane,
    values: Array.from({ length: plane.height }, (_row, row) =>
      Array.from(data.subarray(row * plane.width, (row + 1) * plane.width), (value, col) =>
        mask[row * plane.width + col] && Number.isFinite(value) ? value : null,
      ),
    ),
  })
  const export_sources = $derived(
    slice ? { json: json_source(() => slice_json(slice)) } : undefined,
  )
</script>

<div {...rest} bind:this={root} class={[`volume-slice`, rest.class]}>
  <canvas
    bind:this={canvas}
    bind:clientWidth={canvas_width}
    bind:clientHeight={canvas_height}
    aria-label="Volumetric scalar-field slice"
    style:aspect-ratio={aspect_ratio}
    style:--volume-slice-zero-color={zero_color}></canvas>
  {#if color_bar && slice}
    <ColorBar
      title="Value"
      color_scale={{ ...color_scale, value_range }}
      tick_labels={3}
      extend_range={false}
      {...color_bar}
      class={[`slice-colorbar`, color_bar.class]}
      --cbar-font-size="0.75em"
      --cbar-tick-label-font-weight="normal" />
  {/if}
  <ChartHeaderControls
    show_controls={EXPORT_ONLY}
    export_pane={{
      filename: export_filename,
      export_formats,
      on_export,
      sources: export_sources,
    }} />
</div>

<style>
  .volume-slice {
    position: relative;
    width: 100%;
    height: var(--volume-slice-height, auto);
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    /* one cell for every child: overlays count from the content box (see Structure.svelte) */
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    > :global(*) {
      grid-area: 1 / 1 / 2 / 2;
    }
  }
  canvas {
    display: block;
    width: 100%;
    height: var(--volume-slice-canvas-height, auto);
    object-fit: contain;
    color: var(--volume-slice-contour-color, currentColor);
    outline: 1px solid var(--border-color, #ccc);
    border-radius: 4px;
    image-rendering: auto;
  }
  .volume-slice :global(.slice-colorbar) {
    position: absolute;
    /* placed itself: the wrapper carrying its custom properties has no box */
    grid-area: 1 / 1 / 2 / 2;
    z-index: 1;
    pointer-events: none;
    top: var(--volume-slice-colorbar-top, 0.4rem);
    left: 1rem;
    /* beside the viewer's buttons, or below them where there is no room */
    width: min(180px, 100% - 9rem);
    @container (max-width: 250px) {
      top: 2.2rem;
      width: calc(100% - 2rem);
    }
  }
</style>
