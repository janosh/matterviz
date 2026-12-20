<script lang="ts">
  import { data_html, parse_axis_label } from '#lib/labels.ts'
  import { sanitize_html } from 'svelte-widgets/sanitize'

  let {
    label = ``,
    value,
    unit,
    html = false,
  }: {
    label?: string
    value: string | number
    unit?: string
    // Whether a string value is HTML (see data_html), e.g. a formula with subscripts
    html?: boolean
  } = $props()

  const parsed = $derived(parse_axis_label(label))
  // A separate unit leaves qualifiers such as "residual (rms)" in the label.
  const value_label = $derived(unit && parsed.unit !== unit ? label : parsed.name)
  const value_text = $derived(String(value))
  const percent = $derived(/\d%$/.test(value_text))
  const shown = $derived(percent ? value_text.slice(0, -1) : value_text)
  const value_unit = $derived(unit || parsed.unit || (percent ? `%` : ``))
</script>

{#if value_label}{@html sanitize_html(value_label)}{`: `}{/if}{#if html}{@html sanitize_html(
    data_html(shown),
  )}{:else}{shown}{/if}{#if value_unit}{` `}<small>
    {@html sanitize_html(value_unit)}
  </small>{/if}
