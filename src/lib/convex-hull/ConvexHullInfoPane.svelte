<script lang="ts">
  import { InformationOutline } from 'svelte-widgets/icons'
  import { format_num } from 'svelte-widgets/format'
  import {
    type PaneProps,
    type PaneToggleProps,
    INFO_PANE_MAX_WIDTH,
    ViewerPane,
  } from '#lib/overlays/index.ts'
  import InfoPaneCards from '#lib/overlays/InfoPaneCards.svelte'
  import type { HTMLAttributes } from 'svelte/elements'
  import type { ShortcutScope } from '#lib/shortcuts.ts'
  import type { CompositionType } from '#lib/composition/index.ts'
  import type { ElementSymbol } from '#lib/element/index.ts'
  import { type OpenElements, type ProbeSubmission, probe_from_text } from './model.ts'
  import ConvexHullStats from './ConvexHullStats.svelte'
  import { get_entry_label, visible_entries as filter_visible } from './helpers.ts'
  import type { HullProbe } from './helpers.ts'
  import type { ConvexHullEntry, EntryCategoryConfig, PhaseStats } from './types.ts'
  import { MAGNETIC_ORDERING_CATEGORY } from './types.ts'

  let {
    phase_stats,
    stable_entries,
    unstable_entries,
    show_stable = true,
    show_unstable = true,
    entry_category = MAGNETIC_ORDERING_CATEGORY,
    hidden_categories = [],
    max_hull_dist_show_phases,
    max_hull_dist_show_labels,
    label_threshold,
    pane_open = $bindable(false),
    probe_composition = $bindable(null),
    probe_submission = $bindable(null),
    probe = null,
    elements = [],
    components,
    open_elements,
    toggle_props = {},
    pane_props = {},
    shortcut_scopes,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    phase_stats: PhaseStats | null
    stable_entries: ConvexHullEntry[]
    unstable_entries: ConvexHullEntry[]
    show_stable?: boolean
    show_unstable?: boolean
    entry_category?: EntryCategoryConfig | null
    hidden_categories?: string[]
    max_hull_dist_show_phases: number
    max_hull_dist_show_labels: number
    label_threshold: number
    pane_open?: boolean
    // Composition entered in the probe field, and its decomposition (null: none or outside)
    probe_composition?: CompositionType | null
    // The last submitted formula and the probe it set (the object read back from the binding,
    // so a host replacement is told apart by identity), kept by the hull across remounts
    probe_submission?: ProbeSubmission | null
    probe?: HullProbe | null
    elements?: ElementSymbol[]
    // the hull's composition keys, which typed formulas are converted to before probing
    components?: readonly string[]
    open_elements?: OpenElements
    toggle_props?: PaneToggleProps
    pane_props?: PaneProps
    shortcut_scopes?: readonly ShortcutScope[] // the hull's, listed at the pane's bottom
  } = $props()

  // "visible / total"; show flags true: filter_visible only applies the category filter here
  const visible_of = (entries: ConvexHullEntry[], shown: boolean): string => {
    const n_visible = shown
      ? filter_visible(entries, true, true, entry_category, hidden_categories).length
      : 0
    return `${n_visible} / ${entries.length}`
  }
  const energy = (value: number): string => `${format_num(value, `.3~f`)} eV/atom`

  let settings_rows = $derived(
    [
      [`Visible stable`, visible_of(stable_entries, show_stable), `visible-stable`],
      [`Visible unstable`, visible_of(unstable_entries, show_unstable), `visible-unstable`],
      [`Points threshold`, energy(max_hull_dist_show_phases), `show-threshold`],
      [`Label threshold`, energy(max_hull_dist_show_labels), `label-threshold`],
      [`Entry limit for labels`, `${label_threshold} entries`, `entry-limit-labels`],
    ].map(([label, value, key]) => ({ label, value, key: `hull-${key}` })),
  )

  // Pointer gestures only: the pane's shortcuts list covers the keys of the hull's dimension
  const usage_tips = $derived([
    { label: `Single click`, value: `Select point`, key: `tip-click` },
    { label: `Double click`, value: `Copy info`, key: `tip-double-click` },
    // the 2D scatter plot has no camera to rotate or pan
    ...(shortcut_scopes?.includes(`camera`)
      ? [
          { label: `Drag`, value: `Rotate view`, key: `tip-drag` },
          { label: `Shift drag`, value: `Pan view`, key: `tip-pan` },
        ]
      : []),
  ])
  // === Composition probe ===
  let probe_text = $state(``)
  const apply_probe = (text: string) => {
    const projected = probe_from_text(text, components, open_elements, elements)
    if (projected.probe !== undefined) probe_composition = projected.probe
    probe_submission = { text, probe: probe_composition, error: projected.error }
  }
  const submit_probe = (event: SubmitEvent) => {
    event.preventDefault()
    apply_probe(probe_text.trim())
  }
  // a composition set here or by the host that the hull can't decompose is outside its system
  // a submission's error shows while its probe does: a host probe set since replaces it
  const probe_error = $derived(
    (probe_submission?.probe === probe_composition ? probe_submission.error : null) ??
      (probe_composition && !probe
        ? `${get_entry_label({ composition: probe_composition }, elements)} is outside the ${elements.join(`-`)} system`
        : null),
  )
  let probe_card = $derived(
    probe && {
      title: `Decomposition`,
      rows: [
        { label: `Hull E<sub>form</sub>`, value: energy(probe.energy), key: `probe-energy` },
        ...probe.decomposition.map(({ phase, atom_fraction }, idx) => ({
          label: get_entry_label(phase, elements),
          value: format_num(atom_fraction, `.1~%`),
          key: `probe-product-${idx}`,
        })),
      ],
    },
  )

  let info_cards = $derived([
    { title: `Visualization Settings`, rows: settings_rows },
    { title: `Usage Tips`, rows: usage_tips },
  ])

  const info_card_style = [
    `--info-card-padding: 3pt`,
    `--info-card-bg: var(--pane-bg, white)`,
    `--info-card-heading-gap: 6px`,
    `--info-row-padding: 1pt`,
    `--info-row-label-color: var(--text-color-muted, #666)`,
  ].join(`; `)
</script>

<ViewerPane
  bind:open={pane_open}
  pane_name="convex hull info"
  class_prefix="convex-hull-info"
  max_width={INFO_PANE_MAX_WIDTH}
  {toggle_props}
  {pane_props}
  closed_icon={InformationOutline}
  {shortcut_scopes}
  {...rest}>
  <form class="composition-probe" onsubmit={submit_probe}>
    <label>
      Probe composition
      <input
        type="text"
        bind:value={probe_text}
        placeholder="e.g. {elements.join(``)}"
        aria-invalid={probe_error !== null} />
    </label>
    <button type="submit">Decompose</button>
  </form>
  {#if probe_error}
    <p class="probe-error" role="alert">{probe_error}</p>
  {:else if probe_card}
    <InfoPaneCards
      cards={[probe_card]}
      show_filter={false}
      empty_label="decomposition"
      heading_level={5}
      style={info_card_style} />
  {/if}

  <!-- A closed pane stays mounted (hidden), and these stats rebuild their entry table on every
    threshold step, so they only exist while someone can see them. overflow: clip, not hidden:
    a scroll container's min height is 0, so the pane's capped grid squeezed it to a sliver -->
  {#if pane_open}
    <ConvexHullStats
      model={{ entries: [...stable_entries, ...unstable_entries], phase_stats }}
      {show_stable}
      {show_unstable}
      {entry_category}
      {hidden_categories}
      style="padding: 3pt; background: var(--pane-bg); --hull-stats-table-height: 30rem; min-width: 0; overflow: clip" />
  {/if}

  <InfoPaneCards
    cards={info_cards}
    filter_placeholder="Filter hull info"
    empty_label="hull info"
    heading_level={5}
    style={info_card_style} />
</ViewerPane>

<style>
  .composition-probe {
    display: flex;
    gap: 4pt;
    align-items: end;
    padding: 3pt;
    /* on the form, so the field and button share one size and line up */
    font-size: 0.9em;
    label {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      flex: 1;
    }
    /* as tall as the field beside it (app.css sizes the field) */
    button {
      box-sizing: border-box;
      height: var(--pane-input-height, 1.8em);
      padding: 0 0.8em;
      border-radius: var(--border-radius, 3pt);
      font-size: var(--pane-input-font-size, 0.85em);
    }
    input {
      /* svelte-widgets gives label > input flex: 1 and a left margin for row labels; in this
         column label they'd collapse the field to its text height and indent it */
      flex: none;
      width: 100%;
      min-width: 0;
      margin: 0;
    }
    /* flat on touch: the label extends the field's tap area, ::after the button's to 24px */
    @media (pointer: coarse) {
      --pane-input-height: 20px;
      button {
        position: relative;
        min-height: 0;
        &::after {
          content: '';
          position: absolute;
          inset: -2px 0;
        }
      }
    }
  }
  .probe-error {
    margin: 0 3pt;
    color: var(--error-color, #c00);
    font-size: 0.85em;
  }
</style>
