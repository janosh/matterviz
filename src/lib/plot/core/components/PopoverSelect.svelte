<script lang="ts">
  // Compact controlled single-select (interactive axis labels, colorbar property pickers): an
  // inline trigger showing the selected option (sanitized HTML like E<sub>form</sub>) opening
  // a native popover list. Reports picks via `on_select`, shows the caller's `selected_key`.
  import { anchored_popover, close_before_removal } from 'svelte-widgets/attachments'
  import type { AxisOption as Option } from '#lib/plot/core/types.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { is_modifier_chord, step_focus } from 'svelte-widgets/shortcuts'
  import type { HTMLButtonAttributes } from 'svelte/elements'

  let {
    options,
    selected_key,
    on_select,
    disabled = false,
    placeholder = `Select…`,
    format_option = (opt: Option) => (opt.unit ? `${opt.label} (${opt.unit})` : opt.label),
    export_label = false,
    ...rest
  }: Omit<HTMLButtonAttributes, `onclick`> & {
    options: readonly Option[]
    // Controlled selection: the caller commits a new key, including after async loading.
    selected_key?: string
    on_select?: (key: string) => void
    disabled?: boolean
    placeholder?: string
    format_option?: (opt: Option) => string
    // Show the selected option as plain text in figure exports, which leave out buttons
    export_label?: boolean
  } = $props()

  let dropdown_open = $state(false)
  let trigger_el: HTMLButtonElement | undefined = $state()
  let dropdown_el: HTMLDivElement | undefined = $state()

  const selected_option = $derived(options.find((opt) => opt.key === selected_key))

  function select(key: string) {
    dropdown_open = false
    trigger_el?.focus()
    if (key !== selected_key) on_select?.(key)
  }

  // Handle both the trigger and the list before a host widget stops key propagation. The
  // popover closes on Escape and outside presses (anchored_popover).
  // Arrows, Home and End move focus (bare keys only: Cmd/Ctrl+Arrow scrolls the page)
  function handle_keydown(evt: KeyboardEvent) {
    if (!dropdown_el) return
    const buttons = [...dropdown_el.querySelectorAll(`button`)]
    if (step_focus(evt, buttons) || evt.key !== `Enter` || is_modifier_chord(evt)) return
    const { target } = evt // the focused button: the listener shares its tree
    if (target instanceof HTMLButtonElement && buttons.includes(target)) {
      evt.preventDefault()
      target.click()
    }
  }

  $effect(() => {
    if (disabled || !options.length) dropdown_open = false
  })
</script>

{#if options.length}
  <span class="popover-select">
    <button
      bind:this={trigger_el}
      type="button"
      onclick={() => (dropdown_open = !dropdown_open)}
      {disabled}
      aria-expanded={dropdown_open}
      aria-haspopup="listbox"
      {...rest}
      onkeydown={(evt) => {
        rest.onkeydown?.(evt)
        if (dropdown_open && !evt.defaultPrevented) handle_keydown(evt)
      }}
      class={[`popover-select-trigger`, rest.class]}>
      {@html sanitize_label(selected_option ? format_option(selected_option) : placeholder)}
      <span class="arrow"></span>
    </button>
    {#if export_label && selected_option}
      <span data-export-only aria-hidden="true" style={rest.style}>
        {@html sanitize_label(format_option(selected_option))}
      </span>
    {/if}
  </span>
{/if}

{#if dropdown_open}
  <div
    bind:this={dropdown_el}
    class="popover-select-dropdown"
    role="listbox"
    tabindex="-1"
    onkeydown={handle_keydown}
    out:close_before_removal
    {@attach anchored_popover({
      anchor: trigger_el,
      align: `center`,
      on_close: () => (dropdown_open = false),
    })}>
    <ul>
      {#each options as opt (opt.key)}
        {const is_selected = $derived(opt.key === selected_key)}
        <li role="presentation">
          <button
            type="button"
            role="option"
            aria-selected={is_selected}
            class={{ selected: is_selected }}
            onclick={() => select(opt.key)}
            {@attach (node) => {
              if (is_selected) node.focus()
            }}>
            {@html sanitize_label(format_option(opt))}
          </button>
        </li>
      {/each}
    </ul>
  </div>
{/if}

<style>
  .popover-select-trigger {
    display: inline-flex;
    align-items: baseline;
    gap: 0.3em;
    background: transparent;
    border: none;
    border-radius: 3px;
    padding: 2px 4px;
    font: inherit;
    /* hug the text: `font: inherit` pulls in the page's loose line-height, inflating the hover bg */
    line-height: 1.2;
    /* keeps the focus outline on this box: unclipped, it steps around glyphs taller than the line */
    overflow: clip;
    overflow-clip-margin: 0.4em;
    color: inherit;
    cursor: pointer;
  }
  .popover-select-trigger:hover {
    background-color: var(--popover-select-hover-bg, rgba(128, 128, 128, 0.15));
  }
  .popover-select-trigger:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
  /* the export stand-in lies under the trigger's text, without stretching a trigger of less padding */
  .popover-select {
    display: inline-grid;
    > :global(*) {
      grid-area: 1 / 1;
    }
    [data-export-only] {
      align-self: center;
      padding: 0 4px;
      line-height: 1.2;
      opacity: 0;
      pointer-events: none;
      white-space: nowrap;
    }
  }
  /* drawn, as a text glyph this large would stretch the trigger and bulge its focus outline */
  .arrow {
    align-self: center;
    flex: none;
    width: 0.6em;
    height: 0.4em;
    background: currentColor;
    clip-path: polygon(0 0, 100% 0, 50% 100%);
    opacity: 0.8;
  }
  .popover-select-dropdown {
    /* the list carries the chrome */
    padding: 0;
    border: 0;
    background: none;
    ul {
      margin: 0;
      padding: 0;
      list-style: none;
      background: var(--dropdown-bg, white);
      border: 1px solid var(--dropdown-border, #ccc);
      border-radius: 4px;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
      min-width: max-content;
      max-height: 300px;
      overflow-y: auto;
      font-size: 14px;
    }
    li {
      margin: 0;
    }
    button {
      display: block;
      width: 100%;
      padding: var(--dropdown-padding-v, 3px) var(--dropdown-padding-h, 10px);
      border: none;
      border-radius: 0;
      background: transparent;
      font: inherit;
      color: var(--dropdown-color, black);
      text-align: left;
      cursor: pointer;
      white-space: nowrap;
    }
    button:hover:not(.selected) {
      background: rgba(128, 128, 128, 0.15);
    }
    button.selected {
      font-weight: 500;
      background: rgba(0, 100, 200, 0.15);
      box-shadow: inset 3px 0 var(--accent-color, #1976d2);
    }
  }
  :is(.popover-select, .popover-select-dropdown) :global(:is(sub, sup)) {
    font-size: 0.75em;
    line-height: 0;
    margin: 0 0 0 -0.25em;
    padding: 0;
    position: relative;
  }
  :is(.popover-select, .popover-select-dropdown) :global(sub) {
    top: 0.25em;
  }
  :is(.popover-select, .popover-select-dropdown) :global(sup) {
    top: -0.4em;
  }
</style>
