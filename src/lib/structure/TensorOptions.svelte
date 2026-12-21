<script lang="ts">
  import type { ElementSymbol } from '#lib/element/types.ts'
  import type { AnyStructure } from './index.ts'
  import {
    EFG_UNITS,
    QUADRUPOLE_MB,
    resolve_isotopes,
    tensor_units,
    type EfgUnit,
  } from './tensor-units.ts'
  import {
    default_tensor_convention,
    tensor_elements,
    edit_tensor_overlay,
    remember_tensor_settings,
    type TensorSettingsHistory,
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
    structure,
    keys,
    settings_history,
    onchange,
  }: {
    tensor: SiteTensorSettings
    structure?: AnyStructure
    keys: string[]
    settings_history?: TensorSettingsHistory
    onchange: (value: SiteTensorSettings) => void
  } = $props()

  const update = (patch: Partial<SiteTensorSettings>) => onchange({ ...tensor, ...patch })
  const convention = $derived(tensor.convention ?? default_tensor_convention(tensor.key))
  const order_hints = {
    increasing: `X ≤ Y ≤ Z (IUPAC σ)`,
    decreasing: `X ≥ Y ≥ Z (IUPAC δ)`,
    haeberlen: `|ΔY| ≤ |ΔX| ≤ |ΔZ|`,
    nqr: `|ΔX| ≤ |ΔY| ≤ |ΔZ|`,
  }
  const file_unit = $derived(structure?.properties?.tensor_units?.[tensor.key])
  const units = $derived(tensor_units(tensor, structure))
  const efg_key = $derived(units.efg_unit && tensor.key)
  const elements = $derived(efg_key ? tensor_elements(structure, efg_key) : [])
  const nuclei = $derived(
    elements.filter(
      (element) =>
        QUADRUPOLE_MB[element] ||
        tensor.quadrupole_moments?.[element] ||
        tensor.isotopes?.[element] !== undefined,
    ),
  )
  const quantities = $derived(
    units.efg
      ? { ...TENSOR_QUANTITIES, reduced_anisotropy: `Vzz`, asymmetry: `ηQ` }
      : TENSOR_QUANTITIES,
  )
  function has_coupling(isotopes: SiteTensorSettings['isotopes']) {
    const { selected } = resolve_isotopes({
      isotopes,
      quadrupole_moments: tensor.quadrupole_moments,
    })
    return nuclei.some(
      (element) => selected[element] && !tensor.hidden_elements?.includes(element),
    )
  }

  function select_isotope(element: ElementSymbol, mass: string) {
    const { [element]: _previous, ...others } = tensor.isotopes ?? {}
    const isotopes = mass ? { ...others, [element]: Number(mass) } : others
    update({
      isotopes: Object.keys(isotopes).length ? isotopes : undefined,
      label: tensor.label === `coupling` && !has_coupling(isotopes) ? undefined : tensor.label,
    })
  }
  const overlays = $derived(tensor.overlays ?? [])
  const toggles = [
    [`show_shell`, `Shell`, true],
    [`show_rings`, `Rings`, true],
    [`normalize_sites`, `Normalize per site`, false],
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
    update({ overlays: [...overlays, { key, color, ...settings_history?.get(key) }] })
  }
</script>

<div class="tensor-options">
  <label>
    Axis order
    <select
      title="{order_hints[convention]} · Δ is the deviation from the mean"
      value={convention}
      onchange={({ currentTarget }) =>
        update({ convention: currentTarget.value as TensorConvention })}
    >
      {#each Object.entries(TENSOR_CONVENTIONS) as [key, name] (key)}
        <option value={key}>{name} · {order_hints[key as TensorConvention]}</option>
      {/each}
    </select>
  </label>
  {#if tensor.show_axes}
    <label>
      Axis colors
      <select
        value={tensor.axis_color ?? `rgb`}
        onchange={({ currentTarget }) =>
          update({ axis_color: currentTarget.value as SiteTensorSettings['axis_color'] })}
      >
        <option value="rgb">Axis (RGB)</option>
        <option value="sign">Sign (+ blue, − gold)</option>
      </select>
    </label>
  {/if}
  {#if units.efg}
    <label>
      EFG input
      <select
        aria-label="EFG input"
        value={tensor.unit === undefined ? `` : units.source}
        onchange={({ currentTarget }) => update({ unit: currentTarget.value || undefined })}
      >
        <option value="">{file_unit ? `File (${file_unit})` : `Unspecified`}</option>
        {#if tensor.unit && !units.efg_unit}<option disabled>{units.source}</option>{/if}
        {#each EFG_UNITS as unit (unit)}<option>{unit}</option>{/each}
      </select>
    </label>
    {#if !units.efg_unit}<small>Set the input unit to enable C<sub>Q</sub>.</small>{/if}
  {/if}
  {#if units.efg_unit}
    <label>
      EFG display
      <select
        value={units.efg_unit}
        title="Convert readouts only. Scale uses the input unit ({units.source})."
        onchange={({ currentTarget }) => update({ efg_unit: currentTarget.value as EfgUnit })}
      >
        {#each EFG_UNITS as unit (unit)}<option>{unit}</option>{/each}
      </select>
    </label>
    {#if nuclei.length}
      <span title="Choose isotopes to show quadrupolar couplings in MHz">
        <b>C<sub>Q</sub></b>
        {#each nuclei as element (element)}
          {const mass = $derived(tensor.isotopes?.[element])}
          {const choices = $derived({
            ...QUADRUPOLE_MB[element],
            ...tensor.quadrupole_moments?.[element],
          })}
          <select
            aria-label="{element} isotope"
            disabled={tensor.hidden_elements?.includes(element)}
            value={mass?.toString() ?? ``}
            onchange={({ currentTarget }) => select_isotope(element, currentTarget.value)}
          >
            <option value="">{element} off</option>
            {#if mass !== undefined && !Object.hasOwn(choices, mass)}
              <option value={String(mass)} disabled>{mass}{element} unavailable</option>
            {/if}
            {#each Object.entries(choices) as [mass_number, moment_mb] (mass_number)}
              <option value={mass_number} title="Q = {moment_mb} mb">
                {mass_number}{element}
              </option>
            {/each}
          </select>
        {/each}
      </span>
    {/if}
  {/if}
  <label>
    Tensor label
    <select
      value={tensor.label ?? ``}
      onchange={({ currentTarget }) =>
        update({ label: (currentTarget.value as TensorQuantity) || undefined })}
    >
      <option value="">Off</option>
      {#each Object.entries(quantities) as [key, name] (key)}
        {#if key !== `coupling` || units.efg}
          <option value={key} disabled={key === `coupling` && !has_coupling(tensor.isotopes)}>
            {name}
          </option>
        {/if}
      {/each}
    </select>
  </label>
  {#each toggles as [key, name, initial] (key)}
    <label
      title={key === `normalize_sites`
        ? `Equal longest axes for comparing shapes. Ignores scale and element multipliers.`
        : undefined}
    >
      <input
        type="checkbox"
        checked={tensor[key] ?? initial}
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
    {const title = $derived(tensor_title(layer.key))}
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
          if (settings_history) remember_tensor_settings(settings_history, layer)
          update({ overlays: overlays.filter((other) => other.key !== layer.key) })
        }}
      >
        ×
      </button>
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
