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
</script>

<select
  aria-label="Color theme"
  bind:value={theme_mode}
  {...rest}
  class={[`theme-control`, rest.class]}
>
  {#each THEME_OPTIONS as { label, icon, value } (value)}
    <option {value}>{icon}&ensp;{label}</option>
  {/each}
</select>

<style>
  .theme-control {
    position: fixed;
    bottom: 1em;
    left: 1em;
    z-index: var(--theme-control-z-index, 2);
    background: var(--btn-bg);
    border: var(--pane-border);
    color: var(--text-color);
    border-radius: var(--theme-control-border-radius, var(--border-radius, 3pt));
    padding: var(--theme-control-padding, 1pt 2pt);
    backdrop-filter: blur(10px);
    transition: all 0.2s ease;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
  }
  .theme-control:hover {
    background: var(--btn-bg-hover);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
  }
  .theme-control:focus {
    outline: 0.5px solid var(--accent-color);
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
