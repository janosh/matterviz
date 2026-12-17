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
    onchange: (colors: Pick<SiteTensorSettings, 'color' | 'element_colors'>) => void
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
    <label>
      {element}
      <input
        type="color"
        aria-label="{element} tensor color"
        value={css_color_to_hex(tensor.element_colors?.[element], color)}
        oninput={({ currentTarget }) =>
          onchange({
            element_colors: { ...tensor.element_colors, [element]: currentTarget.value },
          })}
      />
    </label>
  {/each}
</div>

<style>
  .tensor-colors {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.3em 0.75em;
    label {
      display: inline-flex;
      align-items: center;
      gap: 0.3em;
      cursor: pointer;
    }
    input {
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
