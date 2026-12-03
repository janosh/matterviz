<script lang="ts">
  import Icon from 'svelte-widgets/Icon.svelte'
  import { fuzzy_match } from 'svelte-widgets/match'
  import { highlight_matches } from 'svelte-widgets/attachments'
  import { Search } from 'svelte-widgets/icons'
  import { copy_text } from 'svelte-widgets/browser'
  import type { IconData } from 'svelte-widgets'
  import Usage from './usage.md'

  // Every glyph, loaded by +page.ts without pinning them all into the shared icons module
  let {
    data,
  }: { data: { icons: Record<string, IconData>; aliases: Record<string, string[]> } } =
    $props()

  let filter_text = $state(``)
  // dev SSR keeps export order but browsers sort namespace keys: sort so both render alike
  const icon_entries = $derived(
    Object.entries(data.icons).toSorted(([name_a], [name_b]) => (name_a < name_b ? -1 : 1)),
  )
  const icon_svg = (entry: IconData): string => entry.d ?? entry.markup

  let filtered_icons = $derived(
    icon_entries.filter(
      ([name]) =>
        !filter_text ||
        fuzzy_match(filter_text, name) ||
        data.aliases[name]?.some((alias) =>
          alias.toLowerCase().includes(filter_text.toLowerCase()),
        ),
    ),
  )
</script>

<h1 id="icon-gallery">Icon Gallery</h1>

<p>
  The <a href="https://github.com/janosh/svelte-widgets/blob/main/src/lib/Icon.svelte"
    ><code>Icon</code></a
  >
  component renders SVG icons from a built-in library of
  <strong>{icon_entries.length}</strong> icons. Import each glyph from
  <code>svelte-widgets/icons</code> and pass the value to the
  <code>icon</code> prop, or provide custom <code>path</code> and
  <code>viewBox</code> props for custom SVGs.
</p>

<div class="controls">
  <label>
    <Icon icon={Search} style="font-size: 1.2em" />
    <input
      type="text"
      placeholder="Filter icons by name or use, e.g. Brillouin zone..."
      bind:value={filter_text}
    />
  </label>
  <span class="count">
    {filtered_icons.length} / {icon_entries.length} icons
  </span>
</div>

<div
  class="icon-grid"
  {@attach highlight_matches({
    query: filter_text,
    fuzzy: true,
    css_class: `text-filter-highlight`,
  })}
>
  {#each filtered_icons as [icon_name, glyph] (icon_name)}
    <div class="icon-card">
      <button
        class="svg-btn"
        onclick={(event) => copy_text(icon_svg(glyph), { anchor: event.currentTarget })}
        title="Click to copy SVG path"
      >
        <Icon icon={glyph} style="font-size: 2em" />
      </button>
      <button
        class="name-btn"
        onclick={(event) => copy_text(icon_name, { anchor: event.currentTarget })}
        title="Click to copy icon name"
      >
        <code>{icon_name}</code>
      </button>
      <small class="aka">{data.aliases[icon_name]?.join(`, `)}</small>
    </div>
  {/each}
</div>

{#if filtered_icons.length === 0}
  <div class="no-results">
    <Icon icon={Search} style="font-size: 3em; opacity: 0.3" />
    <p>No icons match "{filter_text}"</p>
  </div>
{/if}

<h2 id="usage">Usage</h2>

<Usage />

<style>
  ::highlight(text-filter-highlight) {
    background: color-mix(in srgb, var(--accent-color, cornflowerblue) 35%, transparent);
    color: inherit;
  }
  .controls {
    display: flex;
    gap: 1em;
    align-items: center;
    flex-wrap: wrap;
    margin-block: 1em;
  }
  .controls label {
    display: flex;
    align-items: center;
    gap: 3pt;
    flex: 1;
    min-width: 200px;
  }
  .controls input {
    flex: 1;
    padding: 0.3em 0.5em;
    border: 1px solid var(--border-color, #ccc);
    border-radius: 4px;
    font-size: 1em;
    background: var(--input-bg, var(--surface-bg, inherit));
    color: inherit;
  }
  .count {
    color: var(--text-color, inherit);
    font-size: 0.9em;
    white-space: nowrap;
  }
  .icon-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(100px, 1fr));
    grid-template-rows: repeat(auto-fill, auto auto auto);
    gap: 8pt;
    margin-block: 1em;
  }
  .icon-card {
    display: grid;
    grid-template-rows: subgrid;
    grid-row: span 3;
    justify-items: center;
    padding: 6pt;
    border-radius: 6pt;
    background: var(--surface-bg, #f9f9f9);
    transition: box-shadow 0.2s;
  }
  .icon-card:hover {
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.1);
  }
  .icon-card button {
    background: none;
    border: none;
    cursor: pointer;
    color: inherit;
    font: inherit;
  }
  .icon-card .svg-btn {
    align-self: center;
    padding: 4pt;
    border-radius: 4pt;
    transition: background 0.2s;
  }
  .icon-card .name-btn {
    align-self: start;
    /* block padding lifts the 15px text row to a tappable height */
    padding: 4pt 0;
    max-width: 100%;
    overflow: hidden;
  }
  .icon-card .name-btn code {
    display: block;
    /* 0.75em lands under 10px on phones, below the legibility floor */
    font-size: max(0.8em, 11px);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text-color, inherit);
    padding: 0 4pt;
    border-radius: 3pt;
    transition: background 0.2s;
  }
  .icon-card :is(.svg-btn:hover, .name-btn:hover code) {
    background: color-mix(in srgb, currentColor 10%, transparent);
  }
  .aka {
    font-size: max(0.7em, 11px);
    line-height: 1.2;
    text-align: center;
    opacity: 0.6;
  }
  .no-results {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1em;
    padding: 3em;
    text-align: center;
    color: var(--text-color, inherit);
  }
</style>
