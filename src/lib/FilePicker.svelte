<script lang="ts">
  import { contrast_text_color, resolve_backdrop } from '#lib/colors/index.ts'
  import { css_var_names, watch_theme_changes } from 'svelte-widgets/theme-core'
  import FormulaText from '#lib/composition/FormulaText.svelte'
  import type { FileInfo, FileTypePaint } from '#lib/io/index.ts'
  import {
    DEFAULT_FILE_TYPE_PAINTS,
    ext_of,
    FALLBACK_FILE_TYPE_PAINT,
    strip_compression_extensions,
  } from '#lib/io/index.ts'
  import { tooltip } from 'svelte-widgets/attachments'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    files = [],
    active_files = [],
    show_category_filters = false,
    on_drag_start,
    on_click,
    file_type_paints = DEFAULT_FILE_TYPE_PAINTS,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    files?: FileInfo[]
    active_files?: string[]
    show_category_filters?: boolean
    on_drag_start?: (file: FileInfo, event: DragEvent) => void
    on_click?: (file: FileInfo, event: MouseEvent | KeyboardEvent) => void
    // Per-file-type fills. `badge` paints the uppercase type chip, `item` the file row.
    // Build them with `file_type_paint(badge)` to derive the row wash from the badge.
    file_type_paints?: Record<string, FileTypePaint>
  } = $props()

  const paint_for = (type: string): FileTypePaint =>
    file_type_paints[type] ?? FALLBACK_FILE_TYPE_PAINT

  let root: HTMLDivElement | undefined = $state()
  const backdrop = resolve_backdrop(() => root)
  // One theme/ancestor observer for the whole picker rather than one per badge: it bumps a
  // counter every badge attachment reads, so all badges re-read their computed color at once
  let style_epoch = $state(0)
  // badge fills may read inline custom properties (`var(--file-badge)` set on the picker)
  const badge_vars = $derived(
    Object.values(file_type_paints).flatMap(({ badge }) => css_var_names(badge)),
  )
  $effect(() => {
    if (!root) return
    return watch_theme_changes(root, () => style_epoch++, badge_vars)
  })
  const badge_contrast = (bg_color: string) => (node: HTMLElement) => {
    void style_epoch
    node.style.color = contrast_text_color({
      bg_color: getComputedStyle(node).backgroundColor || bg_color,
      backdrop: backdrop.current,
    })
  }
  // At most one filter is active at a time: category and type filters are mutually exclusive
  let active_filter = $state<{ kind: `category` | `type`; value: string } | null>(null)
  const is_filter_active = (kind: `category` | `type`, value: string) =>
    effective_filter?.kind === kind && effective_filter.value === value
  const toggle_filter = (kind: `category` | `type`, value: string) => {
    active_filter = is_filter_active(kind, value) ? null : { kind, value }
  }

  // File type from the explicit `type`, else the extension (ignoring compression suffixes);
  // ext_of returns an extensionless name (POSCAR, INCAR, ...) whole, so it is its own type
  const get_base_file_type = (file: FileInfo): string =>
    file.type?.toLowerCase() || ext_of(strip_compression_extensions(file.name)) || `file`
  const get_category_id = (file: FileInfo): string => file.category ?? `(uncategorized)`

  let filtered_files = $derived.by(() => {
    if (!effective_filter) return files
    const { kind, value } = effective_filter
    const value_of = kind === `category` ? get_category_id : get_base_file_type
    return files.filter((file) => value_of(file) === value)
  })
  // A filter with a single option can't narrow anything, so it isn't offered
  const filter_options = (values: string[]): string[] => {
    const uniq = [...new Set(values)].toSorted()
    return uniq.length > 1 ? uniq : []
  }
  let format_filters = $derived(filter_options(files.map(get_base_file_type)))
  let category_filters = $derived(
    show_category_filters ? filter_options(files.map(get_category_id)) : [],
  )
  // A new `files` set can retire the active filter's value, leaving an empty picker whose chip
  // is gone from the legend. Derived, not an effect, so no render sees the stale filter.
  const effective_filter = $derived.by(() => {
    if (!active_filter) return null
    const offered = active_filter.kind === `category` ? category_filters : format_filters
    return offered.includes(active_filter.value) ? active_filter : null
  })

  // A chip drags its file from anywhere on it. Holding Alt (Option) while pressing on a name
  // selects its text instead: a draggable element can't be text-selected, so every chip pauses
  // dragging until the pointer lifts (a selection may run across chips).
  const allow_text_select = ({ target, altKey }: PointerEvent) => {
    if (!altKey || !(target instanceof Element && target.closest(`.file-name`))) return
    const picker = target.closest(`.file-picker`)
    const chips = [
      ...(picker?.querySelectorAll<HTMLElement>(`.file-item[draggable=true]`) ?? []),
    ]
    for (const chip of chips) chip.draggable = false
    // a touch scroll cancels the press instead of lifting it
    const restore = () => chips.forEach((chip) => (chip.draggable = true))
    for (const type of [`pointerup`, `pointercancel`])
      addEventListener(type, restore, { once: true })
  }
  // a click that ends a text selection inside the chip doesn't load the file
  const selecting_text_in = (node: Node): boolean => {
    const selection = getSelection()
    return Boolean(selection && !selection.isCollapsed && node.contains(selection.anchorNode))
  }

  // An entry without a url is in-memory data a drop zone can't fetch, so it only drags when the
  // host's on_drag_start supplies the payload; otherwise its name would be dropped as a bogus URL
  const can_drag = (file: FileInfo): boolean => Boolean(file.url || on_drag_start)

  const handle_drag_start = (file: FileInfo) => (event: DragEvent) => {
    const url = file.url || file.name
    const payload = {
      name: file.name,
      url,
      type: get_base_file_type(file),
      category: file.category,
    }
    event.dataTransfer?.setData(`application/json`, JSON.stringify(payload))
    event.dataTransfer?.setData(`text/plain`, url)
    // what drop zones (svelte-widgets' file_drop on_urls) read as a link drop. Absolute: Chrome
    // silently drops a relative text/uri-list from a real drag, so no zone would accept it.
    event.dataTransfer?.setData(`text/uri-list`, new URL(url, location.href).href)
    // lets the page highlight its drop zones ([data-file-drop-zone]) until the drag ends
    const html = document.documentElement
    html.toggleAttribute(`data-file-dragging`, true)
    const end = () => html.removeAttribute(`data-file-dragging`)
    for (const type of [`dragend`, `drop`]) addEventListener(type, end, { once: true })
    on_drag_start?.(file, event)
  }
</script>

{#snippet filter_button(kind: `category` | `type`, value: string, label = value)}
  {@const is_active = is_filter_active(kind, value)}
  <button
    type="button"
    class={[`legend-item`, { active: is_active, 'format-item': kind === `type` }]}
    onclick={() => toggle_filter(kind, value)}
    aria-pressed={is_active}
    {@attach tooltip({
      content: `Filter to show only ${label}${kind === `type` ? ` files` : ``}`,
      placement: `top`,
    })}
  >
    {#if kind === `type`}
      <span class="format-circle" style:background-color={paint_for(value).badge}></span>
    {/if}
    {label}
  </button>
{/snippet}

<div bind:this={root} {...rest} class={[`file-picker`, rest.class]}>
  {#if category_filters.length > 0 || format_filters.length > 0 || effective_filter}
    <div class="legend" role="group" aria-label="Filter files">
      {#each category_filters as category (category)}
        {@render filter_button(`category`, category)}
      {/each}
      {#if category_filters.length > 0 && format_filters.length > 0}
        <span class="divider"></span>
      {/if}
      {#each format_filters as format (format)}
        {@render filter_button(`type`, format, format.toUpperCase())}
      {/each}
      {#if effective_filter}
        <button
          type="button"
          class="clear-filter"
          aria-label="Clear file filter"
          onclick={() => (active_filter = null)}
          {@attach tooltip({ content: `Clear all filters`, placement: `top` })}
        >
          ✕
        </button>
      {/if}
    </div>
  {/if}

  <!-- neither half is unique alone: runs in different directories share names like
       vasprun.xml, and entries that are not fetchable all carry url `` -->
  {#each filtered_files as file (`${file.url}\n${file.name}`)}
    {@const base_type = get_base_file_type(file)}
    {@const paint = paint_for(base_type)}
    {@const is_active = active_files.includes(file.name)}
    {@const draggable = can_drag(file)}
    <div
      class={[`file-item`, { active: is_active, draggable }]}
      style:background-color={paint.item}
      style:--file-type-color={paint.badge}
      draggable={draggable ? `true` : `false`}
      ondragstart={draggable ? handle_drag_start(file) : undefined}
      onpointerdown={allow_text_select}
      onclick={(event) => {
        if (!selecting_text_in(event.currentTarget)) on_click?.(file, event)
      }}
      onkeydown={(event) => {
        if (event.key !== `Enter` && event.key !== ` `) return
        event.preventDefault()
        on_click?.(file, event)
      }}
      role="button"
      tabindex="0"
      aria-current={is_active || undefined}
      title={!draggable
        ? `Click to load ${file.label ?? file.name}`
        : on_click
          ? `Click to load or drag this ${base_type.toUpperCase()} file`
          : `Drag this ${base_type.toUpperCase()} file`}
    >
      <!-- the same type badge on every chip is noise, so it shows only beside other types -->
      {#if file.label && format_filters.length > 0}
        <span
          class="file-type-badge"
          style:background-color={paint.badge}
          {@attach badge_contrast(paint.badge)}>{base_type.toUpperCase()}</span
        >
      {/if}
      <div class="file-name">
        <FormulaText text={file.label ?? file.name} />
      </div>
    </div>
  {/each}
</div>

<style>
  .file-picker {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5em;
    /* sized by its chips, not stretched across a row of controls; wraps only past the row */
    flex: none;
    max-width: 100%;
    align-content: start;
    -webkit-user-select: text;
    user-select: text;
  }
  .legend {
    width: 100%;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2pt 5pt;
    font-size: 0.7em;
    opacity: 0.8;
    margin: 0 0 0.5em;
  }
  .divider {
    width: 1px;
    align-self: stretch;
    background: light-dark(rgba(0, 0, 0, 0.2), rgba(255, 255, 255, 0.2));
    margin-inline: 0.3em;
  }
  .legend-item {
    font: inherit;
    color: inherit;
    /* a light shade marks the filters as buttons before hover */
    background: light-dark(rgba(0, 0, 0, 0.05), rgba(255, 255, 255, 0.07));
    cursor: pointer;
    padding: 0.1em 0.5em;
    line-height: 1.2;
    border-radius: 3px;
    transition: all 0.2s ease;
    border: 1px solid transparent;
    &:hover {
      background: light-dark(rgba(0, 0, 0, 0.06), rgba(255, 255, 255, 0.1));
      border-color: light-dark(rgba(0, 0, 0, 0.15), rgba(255, 255, 255, 0.3));
    }
    &.active {
      background: light-dark(rgba(0, 0, 0, 0.1), rgba(255, 255, 255, 0.2));
      border-color: light-dark(rgba(0, 0, 0, 0.25), rgba(255, 255, 255, 0.5));
      font-weight: bold;
    }
  }
  .clear-filter {
    background-color: var(--btn-bg);
    border-radius: 50%;
    display: flex;
    place-content: center;
    &:hover {
      background-color: var(--btn-bg-hover);
    }
  }
  .format-item {
    display: flex;
    align-items: center;
    gap: 0.3em;
  }
  .format-circle {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    display: inline-block;
  }
  .file-item {
    display: flex;
    align-items: center;
    /* a long fixture name wraps inside its chip instead of widening a phone page */
    max-width: 100%;
    min-width: 0;
    padding: 2pt 8pt;
    /* the type color: a faint wash alone can't tell 8 types apart (OKLab distance < 5) */
    border: 1px solid var(--file-type-color);
    border-radius: 9px;
    cursor: pointer;
    &.draggable {
      cursor: grab;
    }
    transition: all 0.2s ease;
    gap: 4pt;
    &:has(.file-type-badge) {
      padding-left: 3pt;
    }
    /* a slight shade over the item's own (inline, per file type) background */
    &.active {
      background-image: linear-gradient(color-mix(in srgb, currentColor 14%, transparent) 0 0);
    }
    &.draggable:active {
      cursor: grabbing;
    }
    /* no `background` shorthand: it would reset the active item's shade (background-image) */
    &:hover {
      border-color: var(--accent-color, #007acc);
      filter: brightness(1.1);
    }
  }
  .file-type-badge {
    font-size: 0.6em;
    font-weight: 700;
    letter-spacing: 0.03em;
    padding: 1px 5px;
    border-radius: 10px;
    white-space: nowrap;
    line-height: 1.4;
  }
  .file-name {
    /* browsers make draggable elements' text unselectable (Alt-press re-enables it) */
    -webkit-user-select: text;
    user-select: text;
    font-size: 0.85em;
    line-height: 1.1;
    white-space: pre-line;
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
