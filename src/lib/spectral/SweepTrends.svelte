<script lang="ts">
  // One descriptor of a sweep against its axis, a line per series: clicking a point selects
  // that frame (marked by the vertical line and a larger point, as is a compared frame),
  // unstable frames are hollow and grey, a descriptor's range draws as error bars and its
  // threshold as a dashed line, the descriptors it overlays as dashed lines on the same axes.
  // Frames whose value is unknown yet (data not loaded) are left out until it is; a value
  // outside its range, or not finite, throws. With load_state_of, points still loading are
  // hollow and failed ones red-edged crosses, a failed frame without a value a faint red
  // vertical line at its axis value.
  import { plot_color } from '#lib/colors/index.ts'
  import { array_extent } from '#lib/math.ts'
  import { chain_callbacks } from '#lib/plot/core/interactions.ts'
  import { ScatterPlot } from '#lib/plot/index.ts'
  import { label_to_text } from 'svelte-widgets/utils'
  import type { DataSeries, PointStyle, RefLine } from '#lib/plot/index.ts'
  import type { ComponentProps } from 'svelte'
  import { descriptor_lines, descriptor_point } from './sweep.ts'
  import type { Sweep, SweepFrame, SweepSeries } from './sweep.ts'
  import type { FrameLoadState } from './sweep-frames.svelte.ts'

  type PointMeta = { series_id: string; frame_idx: number }
  const FAILED_COLOR = `crimson`
  const FAILED_LINE = { color: FAILED_COLOR, dash: `2 3`, opacity: 0.4 }
  const hollow = (stroke: string) => ({ fill: `transparent`, stroke, stroke_width: 1.5 })

  let {
    sweep,
    frame_of,
    load_state_of,
    series_id,
    frame_idx,
    compare,
    descriptor = $bindable(),
    on_frame_select,
    ...rest
  }: Partial<ComponentProps<typeof ScatterPlot>> & {
    sweep: Sweep
    frame_of: (series: SweepSeries, idx: number) => SweepFrame // with loaded data merged
    load_state_of?: (series: SweepSeries, idx: number) => FrameLoadState // lazy sweeps' loads
    series_id: string // the selected frame's series and index
    frame_idx: number
    compare?: PointMeta // the frame shown beside the selected one, marked as large
    descriptor?: string // the key of the plotted descriptor (default: the first), else throws
    on_frame_select: (series_id: string, frame_idx: number) => void
  } = $props()

  const specs = $derived(sweep.descriptors ?? [])
  // the plotted descriptor, then those it overlays (same unit, dashed)
  const lines = $derived(descriptor_lines(sweep, descriptor))
  const spec = $derived(lines.at(0))
  const with_unit = (label: string, unit?: string) => (unit ? `${label} (${unit})` : label)

  // each line's points per series (sweeps are a few frames: recomputed on every change),
  // apart from the selection so selecting recomputes no values
  const points = $derived(
    lines.flatMap((line, line_idx) =>
      sweep.series.map((entry) => ({
        entry,
        line,
        line_idx,
        points: entry.frames.flatMap((_frame, idx) => {
          const frame = frame_of(entry, idx)
          const point = descriptor_point(frame, line)
          return point ? [{ frame, idx, ...point }] : []
        }),
      })),
    ),
  )
  const series = $derived<DataSeries[]>(
    points.map(({ entry, line, line_idx, points: line_points }, series_idx) => {
      const { id, label = id } = entry
      // the series' colour, for the hollow rings of points still loading
      const color = plot_color(series_idx)
      const marked = new Set(
        [{ series_id, frame_idx }, compare].flatMap((point) =>
          point?.series_id === id ? [point.frame_idx] : [],
        ),
      )
      const point_style = line_points.map(({ frame, idx }): PointStyle => {
        const load_state = load_state_of?.(entry, idx)
        return {
          radius: marked.has(idx) ? 7 : 4.5,
          cursor: `pointer`,
          ...(load_state === `loading` && hollow(color)),
          ...(frame.status?.unstable && hollow(`gray`)),
          ...(load_state === `failed` && {
            symbol_type: `Cross`,
            stroke: FAILED_COLOR,
            stroke_width: 1.5,
          }),
        }
      })
      const ranged = line_points.some(({ lower, upper }) => lower !== null || upper !== null)
      const overlaid = lines.length > 1
      return {
        // NUL keeps overlay ids apart from any series id
        id: line_idx === 0 ? id : `${id}\u0000${line.key}`,
        // overlays name their descriptor, several series also their series
        label: !overlaid
          ? label
          : sweep.series.length > 1
            ? `${label} · ${line.label}`
            : line.label,
        x: line_points.map(({ frame }) => frame.value),
        y: line_points.map(({ value }) => value),
        markers: `line+points`,
        point_style,
        ...(line_idx > 0 && { line_style: { dash: `6 4` } }),
        ...(ranged && {
          y_error: {
            lower: line_points.map(({ value, lower }) => (lower === null ? 0 : value - lower)),
            upper: line_points.map(({ value, upper }) => (upper === null ? 0 : upper - value)),
          },
        }),
      }
    }),
  )
  const has_values = $derived(points.some((line) => line.points.length > 0))
  // the axis spans every frame, loaded or not, so it holds still while values arrive
  const x_range = $derived.by((): [number, number] => {
    // Sweep frames are strictly ascending within each series.
    const [min, max] = array_extent(
      sweep.series.flatMap(({ frames }) => [frames[0].value, frames[frames.length - 1].value]),
    )
    const pad = (max - min) * 0.05 || 1
    return [min - pad, max + pad]
  })
  const selected_value = $derived(
    sweep.series.find(({ id }) => id === series_id)?.frames[frame_idx]?.value ?? null,
  )
  // the frames whose load failed without a value for the plotted descriptor
  const failed_lines = $derived<RefLine[]>(
    load_state_of
      ? points.flatMap(({ entry, line_idx, points: line_points }) => {
          if (line_idx > 0) return []
          const plotted = new Set(line_points.map(({ idx }) => idx))
          return entry.frames.flatMap(({ value }, idx): RefLine[] =>
            !plotted.has(idx) && load_state_of(entry, idx) === `failed`
              ? [{ type: `vertical`, x: value, style: FAILED_LINE }]
              : [],
          )
        })
      : [],
  )
  const ref_lines = $derived<RefLine[]>(
    spec?.threshold === undefined
      ? []
      : [
          {
            type: `horizontal`,
            y: spec.threshold,
            style: { dash: `5 4`, opacity: 0.7 },
            annotation: { text: `threshold`, position: `end`, side: `above` },
          },
        ],
  )
  // the same array while no frame failed, so loads re-render no reference line
  const plot_ref_lines = $derived(
    failed_lines.length > 0 ? [...ref_lines, ...failed_lines] : ref_lines,
  )
</script>

{#if spec}
  <ScatterPlot
    show_legend={series.length > 1}
    {...rest}
    {series}
    ref_lines={plot_ref_lines}
    x_axis={{
      label: with_unit(sweep.axis.label, sweep.axis.unit),
      range: x_range,
      ...rest.x_axis,
    }}
    y_axis={{ label: with_unit(spec.label, spec.unit), ...rest.y_axis }}
    current_x_value={selected_value}
    on_point_click={chain_callbacks((event) => {
      // the plotted series are `points` in order; a line skips frames without a value, so
      // its point index is not the frame index
      const line = points.at(event.point.series_idx)
      const frame = line?.points.at(event.point.point_idx)
      if (line && frame) on_frame_select(line.entry.id, frame.idx)
    }, rest.on_point_click)}>
    {#snippet header_controls(dims)}
      {@render rest.header_controls?.(dims)}
      {#if specs.length > 1}
        <select
          class="descriptor-select"
          aria-label="Plotted descriptor"
          value={spec.key}
          onchange={(event) => (descriptor = event.currentTarget.value)}>
          {#each specs as { key, label, unit } (key)}
            <option value={key}>{label_to_text(with_unit(label, unit))}</option>
          {/each}
        </select>
      {/if}
    {/snippet}
    {#snippet children(ctx)}
      {@render rest.children?.(ctx)}
      {#if !has_values}
        <p class="no-values" style:width="{ctx.width}px" style:height="{ctx.height}px">
          No {label_to_text(spec.label)} values yet
        </p>
      {/if}
    {/snippet}
  </ScatterPlot>
{/if}

<style>
  .descriptor-select {
    max-width: 14em;
    font-size: 0.85em;
    /* see app.css */
    @media (pointer: coarse) {
      font-size: max(16px, 1em);
    }
  }
  .no-values {
    position: absolute;
    inset: 0 auto auto 0;
    display: grid;
    place-items: center;
    margin: 0;
    pointer-events: none;
    color: var(--text-color-muted, currentColor);
    font-size: 0.9em;
  }
</style>
