<!-- Element symbol with optional superscript charge and an amount/percentage subscript, centered on (x, y) inside a chart
SVG. Plain SVG text (no foreignObject) so the label survives SVG and PNG export. -->
<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements'
  import type { ChartLabelOptions, ChartSegment } from './chart.ts'
  import { CHARGE_RISE_EM, segment_suffix, subscript_dy } from './chart.ts'

  let {
    segment,
    label_opts,
    font_sizes = [14, 8],
    font_weights = [500, 500, 400],
    ...rest
  }: SVGAttributes<SVGTextElement> & {
    segment: ChartSegment & { font_scale: number }
    label_opts: ChartLabelOptions
    font_sizes?: [symbol: number, small: number] // px at font_scale 1
    font_weights?: [symbol: number, charge: number, suffix: number]
  } = $props()

  const suffix = $derived(segment_suffix(segment, label_opts))
  const small_font = $derived(`${font_sizes[1] * segment.font_scale}px`)
</script>

<text
  text-anchor="middle"
  dominant-baseline="central"
  {...rest}
  style:fill={segment.text_color}>
  <!-- tspans abut: whitespace between them renders as a space before the subscript. Offsets
  are em of the small font, so they scale with it. dy accumulates: the subscript drops back
  past the charge's rise. -->
  <tspan
    class="element-symbol"
    style:font-size="{font_sizes[0] * segment.font_scale}px"
    font-weight={font_weights[0]}>
    {segment.element}
  </tspan>{#if segment.charge}
    <tspan
      class="charge"
      style:font-size={small_font}
      font-weight={font_weights[1]}
      dy="-{CHARGE_RISE_EM}em">
      {segment.charge}
    </tspan>
  {/if}{#if suffix}
    <tspan
      class="amount"
      style:font-size={small_font}
      font-weight={font_weights[2]}
      dx="0.1em"
      dy="{subscript_dy(segment)}em">
      {suffix}
    </tspan>
  {/if}
</text>

<style>
  text {
    pointer-events: none;
  }
  /* WebKit doesn't inherit dominant-baseline from <text> to <tspan> */
  tspan {
    dominant-baseline: inherit;
  }
</style>
