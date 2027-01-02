<script lang="ts">
  import type { PlotTitleBlockLayout, PlotTitleConfig } from '#lib/plot/core/plot-title.ts'
  import { resolve_plot_title } from '#lib/plot/core/plot-title.ts'
  import { on_fonts_ready } from '#lib/plot/core/text-metrics.ts'
  import TextSegments from './TextSegments.svelte'
  import { onMount } from 'svelte'

  let {
    config,
    width,
    x: coord_x,
    y: coord_y,
  }: { config?: PlotTitleConfig | null; width: number; x: number; y: number } = $props()

  let font_metrics_revision = $state(0)
  onMount(() => on_fonts_ready((revision) => (font_metrics_revision = revision)))

  // Re-measured when geometry changes or a metrics revision (fonts ready) invalidates the cache
  const layout = $derived.by(() => {
    void font_metrics_revision
    return resolve_plot_title(config, { width, x: coord_x, y: coord_y })
  })
</script>

{#snippet title_block(block: PlotTitleBlockLayout)}
  {const is_title = $derived(block.kind === `title`)}
  <text
    class="plot-{block.kind}-text"
    x={block.x}
    text-anchor={layout.align}
    font-family={(is_title ? config?.font : config?.subtitle_font)?.font_family}
    font-size={block.font.font_size}
    font-style={block.font.font_style}
    font-variant={block.font.font_variant}
    font-weight={block.font.font_weight}
    font-stretch={block.font.font_stretch}
    fill="currentColor"
    pointer-events="none"
    role={is_title ? `heading` : `note`}
    aria-level={is_title ? 2 : undefined}
    aria-label={block.label}>
    {#each block.lines as line}
      <tspan x={line.x} y={line.y} aria-hidden="true">
        <TextSegments segments={line.segments} />
      </tspan>
    {/each}
  </text>
{/snippet}

{#if layout.title || layout.subtitle}
  <g class="plot-title">
    {#if layout.title}
      {@render title_block(layout.title)}
    {/if}
    {#if layout.subtitle}
      {@render title_block(layout.subtitle)}
    {/if}
  </g>
{/if}
