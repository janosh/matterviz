<script lang="ts">
  import ColorBar from '#lib/plot/core/components/ColorBar.svelte'
  import { scheme_name, with_scheme } from '#lib/plot/core/scales.ts'
  import type { ColorScale } from '#lib/plot/core/types.ts'
  import * as d3_sc from 'd3-scale-chromatic'
  import type { ComponentProps } from 'svelte'
  import type { MultiSelectProps } from 'svelte-widgets'
  import Select from 'svelte-widgets/MultiSelect.svelte'
  import type { D3InterpolateName } from '#lib/colors/index.ts'

  const ScaleSelect = Select<D3InterpolateName>

  let {
    options = Object.keys(d3_sc).filter((key) =>
      key.startsWith(`interpolate`),
    ) as D3InterpolateName[],
    value = $bindable(options[0]),
    // Fewest schemes that must stay selected, so 1 prevents clearing the choice
    min_select = 1,
    // Text shown while no scheme is selected
    placeholder = `Select a color scale`,
    color_bar = {},
    // Whether the dropdown list is open
    open = $bindable(false),
    ...rest
  }: Omit<
    Extract<MultiSelectProps<D3InterpolateName>, { mode: `single` }>,
    `options` | `mode` | `value`
  > & {
    // d3-scale-chromatic interpolators to choose from (default: every `interpolate*` export)
    options?: D3InterpolateName[]
    // The color scale whose scheme is picked: a bare name stays a name, a config keeps its
    // other fields (type, ranges). A function scheme shows no selection.
    value?: ColorScale
    // Props for the ColorBar preview drawn next to each scheme in the list
    color_bar?: ComponentProps<typeof ColorBar>
  } = $props()

  // MultiSelect keeps its option list mounted while closed, so a ColorBar per scheme costs
  // ~40 components and their gradients (measured 6 ms, 555 nodes) on every mount of a
  // dropdown the user may never open. Latched once opened so reopening stays free.
  let previews_built = $state(false)
  $effect(() => {
    if (open) previews_built = true
  })
</script>

<ScaleSelect
  {options}
  mode="single"
  max_options={options.length}
  {min_select}
  bind:value={() => scheme_name(value), (scheme) => (value = with_scheme(value, scheme))}
  {placeholder}
  li_option_props={{ style: `padding: 3pt 6pt;` }}
  li_selected_props={{ style: `width: 100%; background-color: transparent;` }}
  ul_selected_props={{ style: `display: contents;` }}
  input_props={{
    style: `min-width: 0; width: 0; padding: 0; border: none; caret-color: transparent;`,
  }}
  bind:open
  {...rest}
  style={`min-width: 14em; ${rest.style ?? ``}`}
>
  {#snippet children({ option: scheme, type })}
    {const label = $derived(scheme.replace(/^interpolate/, ``))}
    <!-- `open` covers the first open, which renders before the latch effect runs -->
    {#if type === `selected` || open || previews_built}
      <ColorBar
        title={label}
        color_scale={scheme}
        tick_labels={0}
        title_side="left"
        wrapper_style="width: 100%; --cbar-gap: 6px; --cbar-label-text-align: left;"
        title_style="width: 6em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.9rem;"
        {...color_bar}
      />
    {:else}
      {label}
    {/if}
  {/snippet}
</ScaleSelect>
