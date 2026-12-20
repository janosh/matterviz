<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import TooltipValue from './TooltipValue.svelte'

  // A hovered point's (or bar's) metadata, as the last rows of every plot's default tooltip:
  // its string, boolean and finite number fields in insertion order. Keys and strings are
  // HTML, so either can typeset a formula: `Li<sub>2</sub>O`. Nested values have no
  // one-line form, empty strings say nothing and aria_label names the point for screen readers.
  // Integers (ids, counts, steps) print whole: rounded, neighbors read the same
  let { metadata }: { metadata: unknown } = $props()

  const rows = $derived(
    Object.entries(metadata ?? {}).flatMap(([key, value]): [string, string, boolean?][] => {
      if (key === `aria_label` || value === ``) return []
      if (typeof value === `number`) {
        if (!Number.isFinite(value)) return []
        return [[key, Number.isInteger(value) ? `${value}` : format_num(value, `.4~g`)]]
      }
      if (typeof value === `string`) return [[key, value, true]]
      return typeof value === `boolean` ? [[key, `${value}`]] : []
    }),
  )
</script>

{#each rows as [key, value, html] (key)}
  <div><TooltipValue label={key} {value} {html} /></div>
{/each}
