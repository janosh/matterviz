<script lang="ts" generics="Value">
  // A labelled dropdown row of a settings pane
  import { tooltip } from 'svelte-widgets/attachments'
  import type { HTMLSelectAttributes } from 'svelte/elements'

  let {
    label,
    value = $bindable(),
    options,
    title,
    ...rest
  }: {
    label: string
    value: Value
    // option text by value, as pairs where a value isn't a string
    options:
      | Readonly<Partial<Record<Value & string, string>>>
      | readonly (readonly [Value, string])[]
    title?: string // tooltip of the label
  } & Omit<HTMLSelectAttributes, `value` | `children`> = $props()
</script>

<label>
  <span {@attach tooltip()} {title}>{label}</span>
  <select bind:value {...rest}>
    {#each
      Array.isArray(options) ? options : Object.entries(options) as [option, text] (option)
    }
      <option value={option}>{text}</option>
    {/each}
  </select>
</label>
