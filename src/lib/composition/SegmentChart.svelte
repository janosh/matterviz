<!-- SVG shell of PieChart, BubbleChart and BarChart: pattern defs, one hoverable mark per segment
and the labels on top. Each chart draws its own mark with the attributes passed to `mark`. -->
<script lang="ts" generics="Segment extends ChartSegment">
  import PatternDefs from '#lib/plot/core/components/PatternDefs.svelte'
  import { hover_tooltip } from '#lib/tooltip/hover.svelte.ts'
  import type { Snippet } from 'svelte'
  import { createAttachmentKey } from 'svelte/attachments'
  import type { SVGAttributes } from 'svelte/elements'
  import { type ChartSegment, segment_title } from './chart.ts'
  import SegmentTooltip from './SegmentTooltip.svelte'

  let {
    segments,
    size,
    view_height = size,
    show_labels,
    svg_node = $bindable(null),
    mark,
    label,
    backdrop,
    ...rest
  }: SVGAttributes<SVGSVGElement> & {
    segments: Segment[]
    size: number // viewBox width and largest rendered width in px
    view_height?: number // viewBox height
    show_labels: boolean
    svg_node?: SVGSVGElement | null
    mark: Snippet<[Segment, SVGAttributes<SVGElement>]>
    label: Snippet<[Segment]>
    backdrop?: Snippet // drawn below the marks
  } = $props()

  const tooltip_key = createAttachmentKey()
</script>

<svg
  viewBox="0 0 {size} {view_height}"
  {...rest}
  style:max-width="{size}px"
  bind:this={svg_node}>
  <defs><PatternDefs patterns={segments.map(({ pattern }) => pattern)} /></defs>
  {@render backdrop?.()}
  {#each segments as segment (segment.species)}
    {#snippet segment_tooltip()}
      <SegmentTooltip {segment} />
    {/snippet}
    <!-- not $derived: a new attachment would remount the open tooltip when the segment changes -->
    {const tooltip = hover_tooltip(segment_tooltip, () => segment.color)}
    {@render mark(segment, {
      fill: segment.pattern?.url ?? segment.color,
      stroke: `white`,
      'stroke-width': 1,
      role: `img`,
      'aria-label': segment_title(segment),
      [tooltip_key]: tooltip,
    })}
  {/each}

  {#if show_labels}
    {#each segments as segment (segment.species)}
      {@render label(segment)}
    {/each}
  {/if}
</svg>

<style>
  /* Composition makes the chart focusable: no ring on click, keyboard focus keeps it */
  svg:not(:focus-visible) {
    outline: none;
  }
  svg:global(.pie-chart) {
    /* thin slices' labels stay inside the viewBox vertically but may pass its sides */
    overflow: visible;
  }
  svg:global(.bar-chart) {
    display: inline-block;
    --bar-bg: light-dark(#fff, #333);
  }
  svg :global([role='img']) {
    transition: all 0.2s ease;
  }
  svg :global([role='img']:is(:hover, [data-pinned])) {
    filter: brightness(1.1);
  }
</style>
