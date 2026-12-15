<script lang="ts">
  import { theme_state } from '#lib/state.svelte.ts'
  import type { HTMLAttributes } from 'svelte/elements'
  import type { ThemeMode } from './index.ts'
  import { apply_theme_to_dom, save_theme_preference, THEME_OPTIONS } from './index.ts'

  let {
    theme_mode = $bindable(theme_state.mode),
    ...rest
  }: HTMLAttributes<HTMLSelectElement> & { theme_mode?: ThemeMode } = $props()

  $effect(() => {
    // Sync and save to local storage when theme changes
    if (theme_state.mode === theme_mode) return
    theme_state.mode = theme_mode
    save_theme_preference(theme_mode)
    apply_theme_to_dom(theme_mode)
  })

  // text-style glyphs (VS15 keeps ☀ from turning into a color emoji) that take the text color,
  // unlike the color emoji in THEME_OPTIONS which clash with every palette
  const glyphs: Record<string, string> = {
    light: `☀\uFE0E`,
    dark: `☾`,
    white: `○`,
    black: `●`,
    auto: `◐`,
  }
</script>

<select
  aria-label="Color theme"
  bind:value={theme_mode}
  {...rest}
  class={[`theme-control`, rest.class]}
>
  {#each THEME_OPTIONS as { label, icon, value } (value)}
    <option {value}>{glyphs[value] ?? icon}&ensp;{label}</option>
  {/each}
</select>

<style>
  .theme-control {
    position: fixed;
    bottom: 1em;
    left: 1em;
    z-index: var(--theme-control-z-index, 2);
    appearance: none;
    font: inherit;
    font-size: 0.8em;
    line-height: 1.2;
    color: var(--text-color);
    background-color: color-mix(in srgb, var(--page-bg, Canvas) 90%, transparent);
    /* chevron drawn from the text color, so it follows every theme */
    background-image:
      linear-gradient(45deg, transparent 50%, currentColor 50%),
      linear-gradient(135deg, currentColor 50%, transparent 50%);
    background-position:
      right 11px center,
      right 7px center;
    background-size: 4px 4px;
    background-repeat: no-repeat;
    border: var(--pane-border);
    border-radius: var(--theme-control-border-radius, 99px);
    padding: var(--theme-control-padding, 3pt 22px 3pt 9pt);
    backdrop-filter: blur(10px);
    box-shadow: 0 1px 6px rgb(0 0 0 / 0.08);
    cursor: pointer;
    opacity: 0.8;
    transition:
      opacity 0.2s,
      border-color 0.2s;
  }
  .theme-control:hover,
  .theme-control:focus-visible {
    opacity: 1;
    border-color: var(--accent-color);
  }
  .theme-control:focus-visible {
    outline: 2px solid var(--accent-color);
    outline-offset: 2px;
  }
  /* the open list uses the page palette rather than the OS default white */
  .theme-control option {
    background: var(--page-bg, Canvas);
    color: var(--text-color);
  }
  /* a finger-sized target on touch screens, where the fixed corner otherwise lands on viewer
     toolbars */
  @media (pointer: coarse) {
    .theme-control {
      min-height: 2em;
    }
  }
  @media (max-width: 600px) {
    .theme-control {
      bottom: 0.5em;
      left: 0.5em;
    }
  }
</style>
