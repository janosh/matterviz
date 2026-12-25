<script lang="ts">
  import { clamp } from 'svelte-widgets/utils'
  import type { ChartSegment, CompositionChartProps } from './chart.ts'
  import { composition_segments, fit_font_scale, segment_suffix } from './chart.ts'
  import SegmentChart from './SegmentChart.svelte'
  import SegmentLabel from './SegmentLabel.svelte'

  const LABEL_HEIGHT = 20 // px rows above and below the bar for external labels
  const GAP = 2 // px between bar and label rows
  const MIN_LABEL_WIDTH = 15 // px: narrower segments get no label at all
  const THIN_FRACTION = 0.2 // segments below this fraction get an external label
  const MIN_EXTERNAL_WIDTH = 5 // px: even external labels need a segment this wide to point at

  type BarSegment = ChartSegment & {
    x: number
    width: number
    font_scale: number
    label_pos: `inside` | `above` | `below` | null
  }

  let {
    composition,
    size = 200,
    bar_height = 30,
    show_labels = true,
    show_percentages = false,
    show_amounts = true,
    color_scheme = `Vesta`,
    patterns = {},
    svg_node = $bindable(null),
    ...rest
  }: CompositionChartProps & { bar_height?: number } = $props()

  const uid = $props.id()
  const clip_path_id = `bar-clip-${uid}`
  const pattern_uid = `bar-${uid}`

  let label_opts = $derived({ show_amounts, show_percentages })
  const bar_y = LABEL_HEIGHT + GAP
  let label_y = $derived({
    inside: bar_y + bar_height / 2,
    above: LABEL_HEIGHT / 2,
    below: bar_y + bar_height + GAP + LABEL_HEIGHT / 2,
  })

  let segments = $derived.by((): BarSegment[] => {
    let [cursor, n_external] = [0, 0]
    const raw_segments = composition_segments(composition, color_scheme, patterns, pattern_uid)
    return raw_segments.map((segment) => {
      const width = segment.fraction * size
      const coord_x = cursor
      cursor += width
      const label = segment.species + segment_suffix(segment, label_opts)
      const base_scale = clamp(width / 40, 1, 2)
      // thin segments get external labels, alternating above/below to avoid overlap. Those
      // keep the base size: shrunk to their sliver's width they were unreadable specks.
      let label_pos: BarSegment[`label_pos`] = null
      let font_scale = 1
      if (segment.fraction < THIN_FRACTION) {
        if (width >= MIN_EXTERNAL_WIDTH) {
          label_pos = n_external++ % 2 === 0 ? `above` : `below`
        }
      } else if (width >= MIN_LABEL_WIDTH) {
        label_pos = `inside`
        font_scale = fit_font_scale(base_scale, label.length, width * 0.9, 0.6, 12)
      }
      const text_color =
        label_pos === `inside` ? segment.text_color : `var(--text-color, #333)`
      return { ...segment, x: coord_x, width, font_scale, label_pos, text_color }
    })
  })
</script>

<SegmentChart
  {segments}
  {size}
  view_height={bar_y + bar_height + GAP + LABEL_HEIGHT}
  {show_labels}
  {...rest}
  class={[`bar-chart`, rest.class]}
  bind:svg_node>
  {#snippet backdrop()}
    <clipPath id={clip_path_id}>
      <rect x="0" y={bar_y} width={size} height={bar_height} rx="2" ry="2" />
    </clipPath>
    <rect
      x="0"
      y={bar_y}
      width={size}
      height={bar_height}
      fill="var(--bar-bg)"
      stroke="var(--bar-border, none)" />
  {/snippet}
  {#snippet mark(segment, attrs)}
    <rect
      x={segment.x}
      y={bar_y}
      width={segment.width}
      height={bar_height}
      clip-path="url(#{clip_path_id})"
      {...attrs}
      class="bar-segment" />
  {/snippet}
  {#snippet label(segment)}
    {#if segment.label_pos}
      {const inside = $derived(segment.label_pos === `inside`)}
      <SegmentLabel
        x={segment.x + segment.width / 2}
        y={label_y[segment.label_pos]}
        {segment}
        {label_opts}
        font_sizes={[10, 6.5]}
        font_weights={[700, 500, 500]}
        dominant-baseline={
          !inside ? undefined : show_amounts || show_percentages ? `middle` : `central`
        }
        class={inside ? `bar-label` : `external-label`} />
    {/if}
  {/snippet}
</SegmentChart>
