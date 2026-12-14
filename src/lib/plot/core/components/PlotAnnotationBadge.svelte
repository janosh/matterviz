<script lang="ts">
  import type { PlacedDecoration } from '#lib/plot/core/placed-decoration.svelte.ts'
  import type { PlotAnnotation } from '#lib/plot/core/types.ts'

  // Solver-placed wrapper around a plot's free annotation (text or snippet)
  let {
    decoration,
    annotation,
    height,
    width,
    fullscreen,
  }: {
    decoration: PlacedDecoration
    annotation: PlotAnnotation
    height: number
    width: number
    fullscreen: boolean
  } = $props()
</script>

<!-- HTML over the plot's SVG, so marked for figure exports to redraw it (like the legend) -->
<div
  bind:this={decoration.element}
  data-export-overlay
  class="plot-annotation"
  {...decoration.data_attrs}
  style={decoration.style}
  class:text={typeof annotation === `string`}
>
  {#if typeof annotation === `string`}
    {annotation}
  {:else}
    {@render annotation({ height, width, fullscreen })}
  {/if}
</div>

<style>
  .plot-annotation {
    pointer-events: none;
    position: absolute;
    width: max-content;
  }
  /* plain text gets a readable box over the data; snippets style their own */
  .plot-annotation.text {
    white-space: pre-line;
    padding: 3pt 6pt;
    border-radius: 4pt;
    background: var(--plot-annotation-bg, var(--chip-bg));
    font-size: var(--plot-annotation-font-size, 0.9em);
  }
</style>
