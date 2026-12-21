<script lang="ts">
  import Icon from 'svelte-widgets/Icon.svelte'
  import { Check } from 'svelte-widgets/icons'
  import { motion_duration } from 'svelte-widgets/effects'
  import { is_valid_supercell_input } from '#lib/structure/supercell.ts'
  import type { CellType, SymmetryDataset } from '#lib/symmetry/index.ts'
  import { click_outside, tooltip } from 'svelte-widgets/attachments'
  import { fade } from 'svelte/transition'

  let {
    supercell_scaling = $bindable(`1x1x1`),
    cell_type = $bindable(`original`),
    sym_data = null,
    analyzing = false,
    on_symmetry_needed,
  }: {
    supercell_scaling: string
    cell_type?: CellType
    sym_data?: SymmetryDataset | null
    analyzing?: boolean // symmetry analysis under way, so Prim/Conv enable once it lands
    on_symmetry_needed?: () => void // the menu opened: Prim/Conv need sym_data to enable
  } = $props()

  let menu_open = $state(false)
  // Writable derived: follows the applied scaling until the user starts typing
  let input_value = $derived(supercell_scaling)
  let input_valid = $derived(is_valid_supercell_input(input_value))

  // Opens and closes on click (Enter/Space on the focused button included), and closes on a
  // click or focus outside or Escape. Hover plays no part: opening on it popped the menu
  // whenever the pointer crossed the viewer chrome, closing on it lost the menu to an overshoot
  const close_menu = () => {
    menu_open = false
    input_value = supercell_scaling // drop an unapplied (possibly invalid) draft
  }

  const supercell_presets = [`1x1x1`, `2x2x2`, `3x3x3`, `2x2x1`, `3x3x1`, `2x1x1`]

  // Always show all 3 cell types - Prim/Conv disabled without sym_data
  const cell_types: { type: CellType; label: string; tooltip: string }[] = [
    { type: `original`, label: `Orig`, tooltip: `Original unit cell (as provided)` },
    { type: `primitive`, label: `Prim`, tooltip: `Primitive cell (smallest repeating unit)` },
    {
      type: `conventional`,
      label: `Conv`,
      tooltip: `Conventional cell (standardized representation)`,
    },
  ]
  const type_label = $derived(cell_types.find(({ type }) => type === cell_type)?.label)

  const hair_space = `\u200A`

  const format_supercell_label = (supercell_value: string): string =>
    supercell_value.replaceAll(`x`, `${hair_space}x${hair_space}`)

  function apply_preset(preset: string) {
    supercell_scaling = preset
    close_menu()
  }

  function handle_input_submit() {
    if (input_valid && input_value !== supercell_scaling) {
      supercell_scaling = input_value
      close_menu()
    }
  }

  // Close once focus moves to an element outside the group. Focus going nowhere is no such
  // move: Safari and macOS Firefox never focus a clicked button, so pressing a preset or the
  // submit button blurred the input to null, closed the menu and swallowed the click
  // (click_outside closes on presses elsewhere). Focus leaving the page (Tab into the browser
  // chrome, another window) blurs the window instead, which closes it below.
  function handle_focus_out({ currentTarget, relatedTarget }: FocusEvent) {
    const leaves_group =
      currentTarget instanceof Node &&
      relatedTarget instanceof Node &&
      !currentTarget.contains(relatedTarget)
    if (leaves_group) close_menu()
  }

  function handle_key_down(event: KeyboardEvent, submit_on_enter = false) {
    if (event.key === `Escape`) close_menu()
    if (submit_on_enter && event.key === `Enter`) {
      event.preventDefault() // a host form must not submit, even for an invalid draft
      handle_input_submit()
    }
  }
</script>

<svelte:window onblur={() => menu_open && close_menu()} />

<div
  class="cell-select"
  role="group"
  {@attach click_outside({ callback: close_menu })}
  onfocusout={handle_focus_out}
>
  <button
    type="button"
    onclick={() => {
      menu_open = !menu_open
      if (menu_open) on_symmetry_needed?.()
    }}
    onkeydown={handle_key_down}
    class={['toggle-btn', { active: menu_open }]}
    aria-expanded={menu_open}
    {@attach tooltip({ content: `Cell type & supercell` })}
  >
    {cell_type === `original` ? `` : `${type_label} `}{format_supercell_label(
      supercell_scaling,
    )}
  </button>

  {#if menu_open}
    <div class="dropdown" transition:fade={{ duration: motion_duration(100) }}>
      <div class="cell-type-row">
        {#each cell_types as { type, label, tooltip: cell_tooltip } (type)}
          {const disabled = $derived(type !== `original` && !sym_data)}
          {const tooltip_text = $derived(
            disabled
              ? `${cell_tooltip} - ${analyzing ? `analyzing symmetry…` : `requires symmetry data`}`
              : cell_tooltip,
          )}
          <button
            type="button"
            class={['cell-type-btn', { selected: cell_type === type, disabled }]}
            {disabled}
            onclick={() => (cell_type = type)}
            title={tooltip_text}
            aria-label={tooltip_text}
            {@attach tooltip({ content: tooltip_text })}
          >
            {label}
          </button>
        {/each}
      </div>

      <div class="supercell-grid">
        {#each supercell_presets as preset (preset)}
          <button
            type="button"
            class={['preset-btn', { selected: supercell_scaling === preset }]}
            onclick={() => apply_preset(preset)}
          >
            {format_supercell_label(preset)}
          </button>
        {/each}
      </div>

      <div class="custom-input-row">
        <input
          type="text"
          bind:value={input_value}
          placeholder="2x2x2 or 1 1 0, -1 1 0, 0 0 1"
          title="Repeats along a, b, c (2x2x2) or a supercell matrix as 9 integers, row by row"
          class={{ invalid: !input_valid }}
          onkeydown={(event) => handle_key_down(event, true)}
        />
        <button
          type="button"
          class="apply-btn"
          disabled={!input_valid || input_value === supercell_scaling}
          onclick={handle_input_submit}
          title="Apply"
        >
          <Icon icon={Check} />
        </button>
      </div>
    </div>
  {/if}
</div>

<style>
  .cell-select {
    position: relative;
    font-size: inherit;
    align-self: center;
    --cell-select-accent: var(--accent-color, light-dark(#2563eb, #60a5fa));
    --cell-select-surface: var(
      --struct-cell-select-bg,
      var(--menu-bg, light-dark(#fff, #2f3137))
    );
    --cell-select-color: var(
      --struct-cell-select-color,
      var(--menu-color, light-dark(#1a1a1a, #eee))
    );
    /* Mix ink into the opaque resting surface so hover never becomes a translucent
       wash over the 3D canvas (e.g. host --btn-bg-hover / --menu-option-hover-bg). */
    --cell-select-hover-surface: var(
      --struct-cell-select-hover-bg,
      color-mix(in srgb, var(--cell-select-color) 12%, var(--cell-select-surface))
    );
    --cell-select-border: var(
      --border-color,
      light-dark(rgba(0, 0, 0, 0.2), rgba(255, 255, 255, 0.25))
    );
  }
  .toggle-btn {
    font: inherit;
    padding: var(--struct-legend-padding, 0 4pt);
    line-height: var(--struct-legend-line-height, 1.3);
    vertical-align: middle;
    color: var(--cell-select-color);
    /* background-color (not shorthand) so a host `button:hover { background: … }`
       can't wipe the opaque fill via the shorthand reset. */
    background-color: var(--cell-select-surface);
    border: 1px solid var(--cell-select-border);
    border-radius: var(--border-radius, 3pt);
    transition: background-color 0.15s ease;
  }
  @media (hover: hover) {
    .toggle-btn:hover,
    .toggle-btn:focus-visible {
      background-color: var(--cell-select-hover-surface);
    }
  }
  /* opens upward: the control sits at the bottom of the viewer */
  .dropdown {
    position: absolute;
    bottom: 100%;
    right: 0;
    margin-bottom: 2px;
    /* Pair ink with the light-dark surface so a dark host's --text-color can't bleach the menu. */
    background: var(--surface-bg, light-dark(rgba(255, 255, 255, 0.96), #222));
    color: var(--cell-select-color);
    padding: 4px;
    border-radius: var(--struct-cell-select-border-radius, 4px);
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
    display: flex;
    flex-direction: column;
    gap: 5px;
    z-index: var(--z-index-viewer-dropdown, 100);
    /* own compositing layer, or WKWebView paints the canvas over this (see app.css) */
    will-change: transform;
    font-size: var(--struct-cell-select-dropdown-font, max(10px, 1em));
    min-width: 118px;
  }
  .dropdown button,
  .custom-input-row input {
    color: inherit;
    font-family: inherit;
    font-size: inherit;
  }
  .cell-type-row {
    display: flex;
    gap: 3px;
    padding-bottom: 5px;
    border-bottom: 1px solid var(--border-color, rgba(128, 128, 128, 0.3));
  }
  .cell-type-btn,
  .preset-btn {
    background: var(--btn-bg, light-dark(rgba(0, 0, 0, 0.08), rgba(255, 255, 255, 0.1)));
    border: 1px solid var(--cell-select-border);
    border-radius: var(--border-radius, 3pt);
  }
  @media (hover: hover) {
    .cell-type-btn:hover:not(.disabled),
    .preset-btn:hover {
      background: var(
        --btn-bg-hover,
        light-dark(rgba(0, 0, 0, 0.12), rgba(255, 255, 255, 0.15))
      );
    }
  }
  .cell-type-btn.selected,
  .preset-btn.selected {
    color: var(--cell-select-accent);
    background: color-mix(in srgb, var(--cell-select-accent) 18%, var(--cell-select-surface));
    border-color: color-mix(in srgb, var(--cell-select-accent) 45%, var(--cell-select-border));
  }
  .cell-type-btn {
    flex: 1;
    padding: 1px 3px;
    transition: background 0.15s ease;
    white-space: nowrap;
  }
  .cell-type-btn.disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .supercell-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 3px;
  }
  .preset-btn {
    padding: 1px;
  }
  .custom-input-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .custom-input-row input {
    max-width: 60px;
    min-height: 0;
    padding: 1px 4px;
  }
  .custom-input-row input.invalid {
    border-color: rgba(255, 100, 100, 0.6);
  }
  .apply-btn {
    display: grid;
    place-items: center;
    padding: 2px 4px;
  }
  .apply-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
</style>
