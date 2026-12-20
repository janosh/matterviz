<script lang="ts">
  import NumberRangeInput from 'svelte-widgets/NumberRangeInput.svelte'
  import SettingsSection from 'svelte-widgets/SettingsSection.svelte'
  import { enum_options } from '#lib/plot/core/components/PlotControls.svelte'
  import { track_settings, type ShowControlsProp } from '#lib/controls.ts'
  import type { SankeyNodeAlign, Orientation } from '#lib/plot/index.ts'
  import { ControlPane } from '#lib/overlays/index.ts'
  import { DEFAULTS, SETTINGS_CONFIG } from '#lib/settings.ts'
  import type { Snippet } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    controls_open = $bindable(false),
    orientation = $bindable(DEFAULTS.sankey.orientation),
    node_width = $bindable(DEFAULTS.sankey.node_width),
    node_padding = $bindable(DEFAULTS.sankey.node_padding),
    node_align = $bindable(DEFAULTS.sankey.node_align),
    min_fraction = $bindable(DEFAULTS.sankey.min_fraction),
    max_links = $bindable(DEFAULTS.sankey.max_links),
    link_opacity = $bindable(DEFAULTS.sankey.link_opacity),
    show_node_labels = $bindable(DEFAULTS.sankey.show_node_labels),
    children,
    ...rest
  }: {
    show_controls?: ShowControlsProp<`controls` | `fullscreen`>
    controls_open?: boolean
    orientation?: Orientation
    node_width?: number
    node_padding?: number
    node_align?: SankeyNodeAlign
    min_fraction?: number
    max_links?: number
    link_opacity?: number
    show_node_labels?: boolean
    toggle_props?: HTMLAttributes<HTMLButtonElement>
    pane_props?: HTMLAttributes<HTMLDivElement>
    children?: Snippet
  } = $props()

  const sankey_settings = track_settings(
    () => ({
      orientation,
      node_align,
      node_width,
      node_padding,
      link_opacity,
      show_node_labels,
      min_fraction,
      max_links,
    }),
    DEFAULTS.sankey,
  )
</script>

<ControlPane bind:controls_open controls_name="sankey" {...rest}>
  {@render children?.()}
  <SettingsSection
    title="Sankey"
    changed_keys={sankey_settings.changed_keys}
    on_reset={() =>
      ({
        orientation,
        node_align,
        node_width,
        node_padding,
        link_opacity,
        show_node_labels,
        min_fraction,
        max_links,
      } = DEFAULTS.sankey)}
    layout="grid"
  >
    <label>
      <span>Orientation</span>
      <select bind:value={orientation}>
        {@render enum_options(SETTINGS_CONFIG.sankey.orientation)}
      </select>
    </label>
    <label>
      <span>Node align</span>
      <select bind:value={node_align}>
        {@render enum_options(SETTINGS_CONFIG.sankey.node_align)}
      </select>
    </label>
    <NumberRangeInput min={4} max={60} step={1} bind:value={node_width}>
      Node width
    </NumberRangeInput>
    <NumberRangeInput min={0} max={40} step={1} bind:value={node_padding}>
      Node padding
    </NumberRangeInput>
    <!-- the grid's label track truncates, so long names stay short and explain in a tooltip -->
    <NumberRangeInput
      min={0}
      max={0.2}
      step={0.005}
      bind:value={min_fraction}
      title={SETTINGS_CONFIG.sankey.min_fraction.description}
    >
      Min fraction
    </NumberRangeInput>
    <NumberRangeInput
      min={0}
      max={20}
      step={1}
      bind:value={max_links}
      title={SETTINGS_CONFIG.sankey.max_links.description}
    >
      Max links
    </NumberRangeInput>
    <NumberRangeInput min={0.05} max={1} step={0.05} bind:value={link_opacity}>
      Link opacity
    </NumberRangeInput>
    <label>
      <span>Node labels</span>
      <input type="checkbox" bind:checked={show_node_labels} />
    </label>
  </SettingsSection>
</ControlPane>
