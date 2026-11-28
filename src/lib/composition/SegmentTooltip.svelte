<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import { TooltipValue } from '#lib/tooltip/index.ts'
  import { type ChartSegment, segment_name } from './chart.ts'
  import { format_amount } from './format.ts'

  let { segment }: { segment: ChartSegment } = $props()

  // rounded like segment_title, so float noise stays out and the noun matches the shown number
  const shown_amount = $derived(format_amount(segment.amount))
</script>

<TooltipValue
  label={segment_name(segment)}
  value={shown_amount}
  unit={shown_amount === `1` ? `atom` : `atoms`}
/>
(<TooltipValue value={format_num(segment.fraction, `.1~%`)} />)
