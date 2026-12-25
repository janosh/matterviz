<script lang="ts">
  // A name in tooltip text keyed to the colour of the mark it names (a phase region, a model's
  // lines, an element's atoms): an optional dot in the exact colour, then the name in bold, tinted toward
  // it with its lightness clamped for contrast on the chip (dark on light chips, light on dark,
  // via the chip's color-scheme, see PlotTooltip) and at least 0.4 OKLab lightness away from
  // a coloured chip's fill (--plot-tooltip-lightness). Without a colour, the plain name.
  import type { Snippet } from 'svelte'

  let {
    color,
    dot = true,
    children,
  }: { color?: string | null; dot?: boolean; children: Snippet } = $props()
</script>

{#if color}
  <span class={[`color-key`, { dot }]} style:--key-color={color}>
    {@render children()}
  </span>
{:else}
  {@render children()}
{/if}

<style>
  .color-key {
    font-weight: 600;
    color: light-dark(
      oklch(from var(--key-color) min(l, 0.45, var(--plot-tooltip-lightness, 1) - 0.4) c h),
      oklch(from var(--key-color) max(l, 0.85, var(--plot-tooltip-lightness, 0) + 0.4) c h)
    );
    &.dot::before {
      content: '';
      display: inline-block;
      width: 0.6em;
      height: 0.6em;
      margin-right: 0.3em;
      border-radius: 50%;
      background: var(--key-color);
      /* pastel dots stay visible on a light chip, dark ones on a dark chip */
      box-shadow: 0 0 0 1px color-mix(in srgb, currentColor 25%, transparent);
    }
  }
</style>
