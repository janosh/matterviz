<script lang="ts">
  // The control rows ChemPotDiagram2D and ChemPotDiagram3D both offer: formal/absolute
  // potentials, labels, axis padding and floor, region colouring. `children` renders extra
  // checkboxes next to the built-in ones (the 3D overlay toggles).
  import { ColorScaleSelect } from '#lib/plot/index.ts'
  import type { Snippet } from 'svelte'
  import type { ChemPotControlKey, ChemPotControlValues } from './controls-state.svelte.ts'
  import { CHEMPOT_COLOR_MODE_OPTIONS } from './controls-state.svelte.ts'
  import type { ChemPotColorMode, ChemPotDiagramConfig } from './types.ts'

  let {
    values,
    set,
    children,
  }: {
    values: ChemPotControlValues
    set: <Key extends ChemPotControlKey>(
      key: Key,
      value: NonNullable<ChemPotDiagramConfig[Key]>,
    ) => void
    children?: Snippet
  } = $props()

  // Commit on change, not per keystroke (typing -10 would compute at -1 first). A blank, a
  // lone `-` or a value past the input's min/max (negative padding, positive floor) is
  // rejected and its text restored (Svelte skips rewriting an unchanged value)
  const set_number = (key: `element_padding` | `default_min_limit`, event: Event) => {
    const input = event.currentTarget as HTMLInputElement
    const { rangeUnderflow, rangeOverflow } = input.validity
    const valid = Number.isFinite(input.valueAsNumber) && !rangeUnderflow && !rangeOverflow
    if (valid) set(key, input.valueAsNumber)
    else input.value = String(values[key])
  }
  // Reversal is a descending palette_range
  const [palette_start, palette_end] = $derived(values.color_scale.palette_range ?? [0, 1])
</script>

<div class="chempot-checks">
  <label>
    <input
      type="checkbox"
      checked={values.formal_chempots}
      onchange={() => set(`formal_chempots`, !values.formal_chempots)}
    /> Formal chempots
  </label>
  <label>
    <input
      type="checkbox"
      checked={values.label_stable}
      onchange={() => set(`label_stable`, !values.label_stable)}
    /> Label stable
  </label>
  {@render children?.()}
</div>
<div class="chempot-nums">
  <label>
    Padding (eV)
    <input
      type="number"
      min="0"
      step="0.1"
      value={values.element_padding}
      onchange={(event) => set_number(`element_padding`, event)}
    />
  </label>
  <label>
    Min limit (eV)
    <input
      type="number"
      max="0"
      step="1"
      value={values.default_min_limit}
      onchange={(event) => set_number(`default_min_limit`, event)}
    />
  </label>
</div>
<label class="pane-row">
  <span>Color mode:</span>
  <select
    value={values.color_mode}
    onchange={(event) => set(`color_mode`, event.currentTarget.value as ChemPotColorMode)}
  >
    {#each CHEMPOT_COLOR_MODE_OPTIONS as [value, label] (value)}
      <option {value}>{label}</option>
    {/each}
  </select>
</label>
{#if values.color_mode !== `none` && values.color_mode !== `arity`}
  <div class="pane-row">
    <label style="flex: 1; min-width: 0">
      <span>Color scale:</span>
      <ColorScaleSelect
        bind:value={() => values.color_scale, (color_scale) => set(`color_scale`, color_scale)}
        style="min-width: 0; flex: 1"
      />
    </label>
    <label>
      <span>Reverse:</span>
      <input
        type="checkbox"
        checked={palette_start > palette_end}
        onchange={() =>
          set(`color_scale`, {
            ...values.color_scale,
            palette_range: [palette_end, palette_start],
          })}
      />
    </label>
  </div>
{/if}

<style>
  .chempot-checks,
  .chempot-nums {
    display: flex;
    flex-wrap: wrap;
    gap: 1ex;
  }
  .chempot-nums {
    margin: 4pt 0;
    input {
      width: 5em;
    }
  }
  label,
  .pane-row {
    display: flex;
    align-items: center;
    gap: 4pt;
  }
  /* on labels only: on .pane-row too, the color scale labels nested in it shrank twice */
  label {
    font-size: 0.9em;
  }
  .pane-row select {
    flex: 1;
    min-width: 0;
    padding: 2px 4px;
  }
</style>
