<script lang="ts">
  import { css_color_to_hex } from '#lib/colors/index.ts'
  import type { AnyStructure } from './index.ts'
  import {
    tensor_elements,
    TENSOR_SHELL_COLOR,
    type SiteTensorSettings,
  } from './site-tensors.ts'

  let {
    structure,
    tensor,
    onchange,
  }: {
    structure?: AnyStructure
    tensor: SiteTensorSettings
    onchange: (patch: Partial<SiteTensorSettings>) => void
  } = $props()

  const key = $derived(tensor.key)
  const elements = $derived(tensor_elements(structure, key))
  const color = $derived(css_color_to_hex(tensor.color, TENSOR_SHELL_COLOR))
</script>

<div class="tensor-colors">
  <label title="Set all tensor colors and clear element overrides">
    All
    <input
      type="color"
      aria-label="Tensor color"
      value={color}
      oninput={({ currentTarget }) =>
        onchange({ color: currentTarget.value, element_colors: undefined })}
    />
  </label>
  {#each elements as element (element)}
    {const hidden = $derived(tensor.hidden_elements ?? [])}
    {const visible = $derived(!hidden.includes(element))}
    {const factor = $derived(tensor.element_scales?.[element] ?? 1)}
    <span>
      <label title="Show {element} tensors">
        <input
          type="checkbox"
          aria-label="Show {element} tensors"
          checked={visible}
          onchange={({ currentTarget }) =>
            onchange({
              hidden_elements: currentTarget.checked
                ? hidden.filter((symbol) => symbol !== element)
                : [...hidden, element],
            })}
        />
        {element}
      </label>
      <input
        type="color"
        aria-label="{element} tensor color"
        disabled={!visible}
        value={css_color_to_hex(tensor.element_colors?.[element], color)}
        oninput={({ currentTarget }) =>
          onchange({
            element_colors: { ...tensor.element_colors, [element]: currentTarget.value },
          })}
      />
      {#if !tensor.normalize_sites}
        <label title="Multiply the global scale for {element}">
          ×
          <input
            type="number"
            aria-label="{element} tensor scale multiplier"
            value={factor}
            step="any"
            min="0"
            disabled={!visible}
            onchange={({ currentTarget: input }) => {
              if (!(input.valueAsNumber > 0)) input.value = String(factor)
              else
                onchange({
                  element_scales: { ...tensor.element_scales, [element]: input.valueAsNumber },
                })
            }}
          />
        </label>
      {/if}
    </span>
  {/each}
</div>

<style>
  .tensor-colors {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.3em 0.75em;
    label,
    span {
      display: inline-flex;
      align-items: center;
      gap: 0.3em;
      cursor: pointer;
    }
    input[type='number'] {
      width: 4.4em;
    }
    input[type='color'] {
      box-sizing: border-box;
      width: 2em;
      height: 1.4em;
      padding: 0;
      border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
      border-radius: 3pt;
      cursor: pointer;
    }
  }
</style>
