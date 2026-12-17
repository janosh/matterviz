<script lang="ts">
  import {
    default_tensor_convention,
    edit_tensor_overlay,
    remember_tensor_scale,
    type TensorScaleHistory,
    tensor_title,
    TENSOR_CONVENTIONS,
    TENSOR_QUANTITIES,
    TENSOR_SHELL_COLOR,
    type SiteTensorSettings,
    type TensorConvention,
    type TensorQuantity,
  } from './site-tensors.ts'

  let {
    tensor,
    keys,
    scale_history,
    onchange,
  }: {
    tensor: SiteTensorSettings
    keys: string[]
    scale_history?: TensorScaleHistory
    onchange: (value: SiteTensorSettings) => void
  } = $props()

  const update = (patch: Partial<SiteTensorSettings>) => onchange({ ...tensor, ...patch })
  const overlays = $derived(tensor.overlays ?? [])
  const toggles = [
    [`show_shell`, `Shell`],
    [`show_rings`, `Rings`],
  ] as const
  const available = $derived(
    keys.filter((key) => key !== tensor.key && !overlays.some((layer) => layer.key === key)),
  )

  function add_overlay(key: string) {
    const used = new Set(
      [tensor, ...overlays].map((layer) => layer.color ?? TENSOR_SHELL_COLOR),
    )
    const palette = [`#ce5384`, `#4676db`, `#e47b19`, `#8656cf`, TENSOR_SHELL_COLOR]
    const color =
      palette.find((candidate) => !used.has(candidate)) ??
      palette[overlays.length % palette.length]
    update({ overlays: [...overlays, { key, color, ...scale_history?.get(key) }] })
  }
</script>

<div class="tensor-options">
  <label>
    Axis order
    <select
      value={tensor.convention ?? default_tensor_convention(tensor.key)}
      onchange={({ currentTarget }) =>
        update({ convention: currentTarget.value as TensorConvention })}
    >
      {#each Object.entries(TENSOR_CONVENTIONS) as [key, name] (key)}
        <option value={key}>{name}</option>
      {/each}
    </select>
  </label>
  <label>
    Tensor label
    <select
      value={tensor.label ?? ``}
      onchange={({ currentTarget }) =>
        update({ label: (currentTarget.value as TensorQuantity) || undefined })}
    >
      <option value="">Off</option>
      {#each Object.entries(TENSOR_QUANTITIES) as [key, name] (key)}
        <option value={key}>{name}</option>
      {/each}
    </select>
  </label>
  {#each toggles as [key, name] (key)}
    <label>
      <input
        type="checkbox"
        checked={tensor[key] ?? true}
        onchange={({ currentTarget }) => update({ [key]: currentTarget.checked })}
      />
      {name}
    </label>
  {/each}
  {#if available.length}
    <select
      aria-label="Add tensor overlay"
      onchange={({ currentTarget }) => {
        add_overlay(currentTarget.value)
        currentTarget.value = ``
      }}
    >
      <option value="" disabled selected>+ Overlay</option>
      {#each available as key (key)}
        <option value={key}>{tensor_title(key)}</option>
      {/each}
    </select>
  {/if}
  {#each overlays as layer (layer.key)}
    {@const title = tensor_title(layer.key)}
    <span>
      <button
        type="button"
        aria-label="Edit {title} overlay"
        title="Edit this tensor"
        onclick={() => onchange(edit_tensor_overlay(tensor, layer))}
      >
        <i style:background={layer.color ?? TENSOR_SHELL_COLOR}></i>{title}
      </button>
      <button
        type="button"
        aria-label="Remove {title} overlay"
        onclick={() => {
          if (scale_history) remember_tensor_scale(scale_history, layer)
          update({ overlays: overlays.filter((other) => other.key !== layer.key) })
        }}>×</button
      >
    </span>
  {/each}
</div>

<style>
  .tensor-options {
    display: flex;
    flex-wrap: wrap;
    grid-column: 1 / -1;
    align-items: center;
    gap: 0.4em 0.75em;
    min-width: 0;
    label,
    span,
    button {
      display: inline-flex;
      align-items: center;
      gap: 0.25em;
      min-width: 0;
      flex-wrap: wrap;
    }
    select {
      min-width: 0;
      max-width: 100%;
      field-sizing: content;
    }
    i {
      width: 0.8em;
      height: 0.8em;
      border-radius: 50%;
    }
  }
</style>
