<svelte:options namespace="svg" />

<script lang="ts">
  import { SHIFTED_TEXT_SCALE, type TextSegment } from '#lib/plot/core/layout.ts'

  // One line of `layout_text_lines` inside an SVG text element, with its sub- and superscripts
  let { segments }: { segments: readonly TextSegment[] } = $props()
</script>

{#each segments as segment}
  <tspan
    baseline-shift={segment.shift}
    font-size={segment.shift ? `${SHIFTED_TEXT_SCALE * 100}%` : undefined}>
    {segment.text}
  </tspan>
{/each}

<style>
  /* WebKit doesn't inherit dominant-baseline from <text> to <tspan> */
  tspan {
    dominant-baseline: inherit;
  }
</style>
