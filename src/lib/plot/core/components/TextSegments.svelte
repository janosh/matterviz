<svelte:options namespace="svg" />

<script lang="ts">
  import type { TextSegment } from '#lib/plot/core/layout.ts'

  // One line of `layout_text_lines` inside an SVG text element, with its sub- and superscripts
  let { segments }: { segments: readonly TextSegment[] } = $props()
</script>

{#each segments as segment}
  <tspan baseline-shift={segment.shift} font-size={segment.shift ? `75%` : undefined}>
    {segment.text}
  </tspan>
{/each}

<style>
  /* WebKit doesn't inherit dominant-baseline from <text> to <tspan> */
  tspan {
    dominant-baseline: inherit;
  }
</style>
