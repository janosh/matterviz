<script lang="ts">
  import SettingsGroup from 'svelte-widgets/SettingsGroup.svelte'
  import SettingsSection from 'svelte-widgets/SettingsSection.svelte'
  import { format_num } from 'svelte-widgets/format'
  import { track_settings } from '#lib/controls.ts'
  import { ISO_COLORMAP_SELECT_PROPS } from '#lib/isosurface/coloring.ts'
  import { ColorScaleSelect } from '#lib/plot/index.ts'
  import { ControlPane } from '#lib/overlays/index.ts'
  import CameraSection from '#lib/scene/CameraSection.svelte'
  import { DEFAULTS, SETTINGS_CONFIG } from '#lib/settings.ts'
  import { enum_options } from '#lib/plot/core/components/PlotControls.svelte'
  import {
    range_input_end,
    resolve_value_range,
    set_range_end,
    to_color_scale_config,
  } from '#lib/plot/core/scales.ts'
  import { label_to_text, make_change_detector } from 'svelte-widgets/utils'
  import { parse_num_token } from '#lib/utils.ts'
  import type { ColorScaleConfig } from '#lib/plot/core/types.ts'
  import type { ShortcutScope } from '#lib/shortcuts.ts'
  import { untrack, type Snippet } from 'svelte'
  import { sorted_numbers, type Vec2 } from '#lib/math.ts'
  import { property_label, resolve_color_property } from './constants.ts'
  import { energy_unit_text } from '#lib/spectral/frequency-units.ts'
  import { mu_slider_range } from './compute.ts'
  import { available_property_names } from './geometry.ts'
  import type { BandGridData, FermiSurfaceData, FermiSurfaceSettings } from './types.ts'

  const defaults = DEFAULTS.fermi

  let {
    controls_open = $bindable(false),
    fermi_data,
    band_data,
    mu: chemical_potential = $bindable(defaults.mu),
    color_property = $bindable(), // a choice; unset follows the data (see resolve_color_property)
    color_scale = $bindable(defaults.color_scale),
    property_name = $bindable(),
    fitted_value_range,
    custom_property_label,
    representation = $bindable(defaults.representation),
    surface_opacity = $bindable(defaults.surface_opacity),
    selected_bands = $bindable(),
    isolated_band = $bindable(null),
    show_bz = $bindable(defaults.show_bz),
    bz_opacity = $bindable(defaults.bz_opacity),
    show_vectors = $bindable(defaults.show_vectors),
    tile_bz = $bindable(defaults.tile_bz),
    // Clipping plane
    clip_enabled = $bindable(defaults.clip_enabled),
    clip_axis = $bindable(defaults.clip_axis),
    clip_position = $bindable(defaults.clip_position),
    clip_flip = $bindable(defaults.clip_flip),
    // Interpolation
    interpolation_factor = $bindable(defaults.interpolation_factor),
    // Camera
    camera_projection = $bindable(defaults.camera_projection),
    shortcut_scopes,
    children,
  }: Partial<FermiSurfaceSettings> & {
    controls_open?: boolean
    fermi_data?: FermiSurfaceData
    band_data?: BandGridData
    property_name?: string // coloured by in `property` mode (default: the first present)
    fitted_value_range?: Vec2 // auto range of unset color_scale.value_range ends (placeholders)
    custom_property_label?: string // label of the unnamed property, e.g. "Fermi velocity"
    selected_bands?: number[]
    isolated_band?: number | null // a host's band shown alone until a band edit here ends it
    shortcut_scopes?: readonly ShortcutScope[] // listed at the bottom of the pane
    children?: Snippet<[{ fermi_data?: FermiSurfaceData; band_data?: BandGridData }]>
  } = $props()

  // color_scale's scheme and value_range, edited in place by the select and range inputs
  const color_scale_config = $derived(to_color_scale_config(color_scale))
  const set_value_range = (value_range: ColorScaleConfig[`value_range`]): void => {
    if (value_range || color_scale_config.value_range) {
      color_scale = { ...color_scale_config, value_range }
    }
  }

  // per-vertex scalars (Fermi velocity, λ_nk, Δ_nk, …) the data carries
  let available_properties = $derived(available_property_names(fermi_data, band_data))
  let has_property = $derived(available_properties.length > 0)
  // a property's <option> text: plain, though the colour bar and tooltip render its label's HTML
  const option_label = (name: string): string =>
    label_to_text(property_label(name, custom_property_label))
  // the colouring shown, and the one a reset returns to (which then follows the data again)
  const shown_color_property = $derived(
    resolve_color_property(color_property, available_properties),
  )
  const default_color_property = $derived(
    resolve_color_property(undefined, available_properties),
  )

  let available_bands = $derived(
    fermi_data
      ? [...new Set(fermi_data.isosurfaces.map((iso) => iso.band_index))].toSorted(
          (left, right) => left - right,
        )
      : [],
  )
  const available_bands_changed = make_change_detector()

  // Bands switched off stay off when a mu change alters which bands cross E_F, even after one
  // stops crossing and crosses again; newly crossing bands start visible
  let previous_bands: number[] = []
  const hidden_bands = new Set<number>()
  const sync_bindable_defaults = (bands_changed = false): void => {
    // A property the new data lacks falls back to the first one, and its fixed range with it
    if (!available_properties.includes(property_name ?? ``)) {
      if (property_name !== undefined) set_value_range(undefined)
      property_name = available_properties[0]
    }
    if (available_bands.length > 0 && (selected_bands === undefined || bands_changed)) {
      // a band crossing before but not shown now was hidden; one shown now is not
      if (selected_bands) {
        for (const band of previous_bands) hidden_bands.add(band)
        for (const band of selected_bands) hidden_bands.delete(band)
      }
      selected_bands = available_bands.filter((band) => !hidden_bands.has(band))
    }
    previous_bands = available_bands
  }

  untrack(sync_bindable_defaults)
  $effect(() => sync_bindable_defaults(available_bands_changed(available_bands.join(`,`))))

  // A typed bound pins that end and an emptied one returns it to auto (set_range_end)
  const set_color_bound = (bound_idx: 0 | 1, input: HTMLInputElement): void => {
    const end = range_input_end(input)
    if (end !== undefined) {
      set_value_range(set_range_end(color_scale_config.value_range, bound_idx, end))
    }
  }
  // an unset end's placeholder: the end the surface is colored with
  const resolved_value_range = $derived(
    fitted_value_range && resolve_value_range(color_scale, fitted_value_range),
  )

  // the bands shown: an isolated one alone, which an edit starts from and ends
  const shown_bands = $derived(isolated_band === null ? selected_bands : [isolated_band])
  const set_bands = (bands: number[]): void => {
    isolated_band = null
    selected_bands = bands
  }
  // also forgets bands hidden while they did not cross
  function show_all_bands(): void {
    hidden_bands.clear()
    set_bands([...available_bands])
  }

  function toggle_band(band_idx: number): void {
    const bands = shown_bands ?? []
    set_bands(
      bands.includes(band_idx)
        ? bands.filter((band) => band !== band_idx)
        : sorted_numbers([...bands, band_idx]),
    )
  }

  function handle_mu_change(event: Event & { currentTarget: HTMLInputElement }) {
    const parsed = parse_num_token(event.currentTarget.value)
    // Only update mu when input is valid; keep last valid value during transient
    // invalid states (e.g. empty string while user is typing a new value)
    if (Number.isFinite(parsed)) chemical_potential = parsed
  }

  const mu_settings = track_settings(() => ({ mu: chemical_potential }), defaults)
  // energies are in the data's own unit, unknown for formats naming none (BXSF, FRMSF)
  const unit_text = $derived(energy_unit_text((band_data ?? fermi_data)?.energy_unit ?? null))
  const mu_range = $derived(band_data && mu_slider_range(band_data))
  const bands_settings = $derived(
    track_settings(() => ({ selected_bands: shown_bands }), {
      selected_bands: available_bands,
    }),
  )
  const appearance_settings = $derived(
    track_settings(
      () => ({
        color_property: shown_color_property,
        color_scale,
        representation,
        surface_opacity,
      }),
      { ...defaults, color_property: default_color_property },
    ),
  )
  const bz_settings = track_settings(
    () => ({ show_bz, bz_opacity, show_vectors, tile_bz }),
    defaults,
  )
  const clip_settings = track_settings(
    () => ({ clip_enabled, clip_axis, clip_position, clip_flip }),
    defaults,
  )
  const interpolation_settings = track_settings(() => ({ interpolation_factor }), defaults)
</script>

<ControlPane
  bind:controls_open
  pane_class="fermi-controls"
  toggle_class="controls-toggle"
  pane_style="--ctrl-label-w: 8.5em; --ctrl-value-w: 4em;"
  toggle_style=""
  toggle_props={{ title: `Fermi surface controls` }}
  {shortcut_scopes}
>
  <SettingsGroup title="Surface" open>
    {#if fermi_data}
      <small>E<sub>F</sub> = {format_num(fermi_data.fermi_energy, `.4~g`)} {unit_text}</small>
    {/if}
    {#if mu_range}
      <SettingsSection
        title="Chemical potential"
        changed_keys={mu_settings.changed_keys}
        on_reset={() => (chemical_potential = defaults.mu)}
        layout="grid"
      >
        <label>
          <span>μ offset ({unit_text})</span>
          <input
            type="number"
            step={mu_range.step}
            value={chemical_potential}
            oninput={handle_mu_change}
            style="width: 4em"
          />
          <input
            type="range"
            min={mu_range.min}
            max={mu_range.max}
            step={mu_range.step}
            value={chemical_potential}
            oninput={handle_mu_change}
          />
        </label>
      </SettingsSection>
    {/if}

    {#if available_bands.length > 0}
      <div class="bands">
        <SettingsSection
          title="Bands"
          changed_keys={bands_settings.changed_keys}
          on_reset={show_all_bands}
          layout="grid"
        >
          <div class="band-checkboxes">
            {#each available_bands as band_idx (band_idx)}
              <label class="band-checkbox">
                <input
                  type="checkbox"
                  checked={shown_bands?.includes(band_idx)}
                  onchange={() => toggle_band(band_idx)}
                />
                <span>Band {band_idx + 1}</span>
              </label>
            {/each}
          </div>
        </SettingsSection>
        <div class="band-actions">
          <button type="button" onclick={show_all_bands}>All</button>
          <button type="button" onclick={() => set_bands([])}>None</button>
        </div>
      </div>
    {/if}

    <SettingsSection
      title="Appearance"
      changed_keys={appearance_settings.changed_keys}
      on_reset={() => {
        ;({ color_scale, representation, surface_opacity } = defaults)
        color_property = undefined
      }}
      layout="grid"
    >
      <label>
        <span>Color by</span>
        <select bind:value={() => shown_color_property, (value) => (color_property = value)}>
          <option value="band">Band</option>
          <option value="spin">Spin</option>
          {#if has_property}
            <option value="property">
              {available_properties.length === 1
                ? option_label(available_properties[0])
                : `Property`}
            </option>
          {/if}
        </select>
      </label>
      {#if shown_color_property === `property`}
        {#if available_properties.length > 1}
          <label>
            <span>Property</span>
            <select
              bind:value={property_name}
              onchange={() => set_value_range(undefined)}
              aria-label="Fermi surface colouring property"
            >
              {#each available_properties as name (name)}
                <option value={name}>{option_label(name)}</option>
              {/each}
            </select>
          </label>
        {/if}
        <label>
          <span>Color scale</span>
          <ColorScaleSelect
            {...ISO_COLORMAP_SELECT_PROPS}
            bind:value={color_scale}
            aria-label="Fermi surface color scale"
          />
        </label>
        <label title="Fixed colour-scale bounds; leave empty to fit the visible surfaces">
          <span>Range</span>
          <span style="display: flex; gap: 0.3em">
            {#each [0, 1] as const as bound_idx (bound_idx)}
              <input
                type="number"
                step="any"
                style="width: 4.5em"
                value={color_scale_config.value_range?.[bound_idx] ?? ``}
                placeholder={resolved_value_range
                  ? format_num(resolved_value_range[bound_idx], `.3~g`)
                  : ``}
                oninput={(event) => set_color_bound(bound_idx, event.currentTarget)}
                aria-label={`Colour range ${bound_idx ? `max` : `min`}`}
              />
            {/each}
          </span>
        </label>
      {/if}
      <label>
        <span>Style</span>
        <select bind:value={representation}>
          {@render enum_options(SETTINGS_CONFIG.fermi.representation)}
        </select>
      </label>
      <label>
        <span>Opacity</span>
        <span class="value">{format_num(surface_opacity, `.2f`)}</span>
        <input type="range" min="0.1" max="1" step="0.05" bind:value={surface_opacity} />
      </label>
    </SettingsSection>

    <SettingsSection
      title="Brillouin zone"
      changed_keys={bz_settings.changed_keys}
      on_reset={() => ({ show_bz, bz_opacity, show_vectors, tile_bz } = defaults)}
      layout="grid"
    >
      <label>
        <span>Show BZ</span>
        <input type="checkbox" bind:checked={show_bz} />
      </label>
      {#if show_bz}
        <label>
          <span>BZ opacity</span>
          <span class="value">{format_num(bz_opacity, `.2f`)}</span>
          <input type="range" min="0" max="0.5" step="0.01" bind:value={bz_opacity} />
        </label>
      {/if}
      <label>
        <span>Show vectors</span>
        <input type="checkbox" bind:checked={show_vectors} />
      </label>
      <label
        title="Tile Fermi surface from irreducible part to fill full Brillouin zone using symmetry"
      >
        <span>Tile to full BZ</span>
        <input type="checkbox" bind:checked={tile_bz} />
      </label>
    </SettingsSection>

    <SettingsSection
      title="Clipping plane"
      changed_keys={clip_settings.changed_keys}
      on_reset={() => ({ clip_enabled, clip_axis, clip_position, clip_flip } = defaults)}
      layout="grid"
    >
      <label>
        <span>Enable</span>
        <input type="checkbox" bind:checked={clip_enabled} />
      </label>
      {#if clip_enabled}
        <label>
          <span>Axis</span>
          <select bind:value={clip_axis}>
            {@render enum_options(SETTINGS_CONFIG.fermi.clip_axis)}
          </select>
        </label>
        <label>
          <span>Position</span>
          <span class="value">{format_num(clip_position, `.2f`)}</span>
          <input type="range" min="-1" max="1" step="0.01" bind:value={clip_position} />
        </label>
        <label>
          <span>Flip</span>
          <input type="checkbox" bind:checked={clip_flip} />
        </label>
      {/if}
    </SettingsSection>

    {#if band_data}
      <SettingsSection
        title="Interpolation"
        changed_keys={interpolation_settings.changed_keys}
        on_reset={() => (interpolation_factor = defaults.interpolation_factor)}
        layout="grid"
      >
        <label>
          <span>Grid density</span>
          <select bind:value={interpolation_factor}>
            <option value={0}>Auto</option>
            <option value={1}>1× (original)</option>
            <option value={1.5}>1.5×</option>
            <option value={2}>2×</option>
            <option value={3}>3×</option>
            <option value={4}>4×</option>
          </select>
        </label>
        <small>
          Auto refines coarse k-meshes to ~48 points per axis. Higher = smoother, slower
        </small>
      </SettingsSection>
    {/if}
    <!-- inside the group so its fields line up with the sections above -->
    <CameraSection bind:camera_projection default_projection={defaults.camera_projection} />
  </SettingsGroup>

  {@render children?.({ fermi_data, band_data })}
</ControlPane>

<style>
  :is(.band-checkboxes, .band-actions, small) {
    grid-column: 1 / -1;
  }
  .band-checkboxes {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5em;
  }
  /* same size and left edge as the section's other checkbox rows (Show BZ, ...) */
  .band-checkbox {
    display: flex;
    align-items: center;
    gap: 0.3em;
    input {
      margin: 0;
    }
  }
  /* All/None on the Bands heading row, between its title and Reset: the heading's children
     join this grid, the section body spans the row below */
  .bands {
    display: grid;
    grid-template-columns: auto 1fr auto;
    align-items: center;
    column-gap: 0.5em;
    > :global(.settings-section-heading) {
      display: contents;
    }
    > :global(.settings-section) {
      grid-area: 2 / 1 / 3 / -1;
    }
    :global(.settings-section-heading > .reset-button) {
      grid-area: 1 / 3;
    }
  }
  .band-actions {
    grid-area: 1 / 2;
    display: flex;
    gap: 0.5em;
  }
  .band-actions button {
    padding: 0.2em 0.6em;
    font-size: 0.85em;
  }
  small {
    color: var(--text-color-muted, #888);
    font-size: 0.85em;
  }
  .value {
    min-width: 3em;
    font-family: var(--font-mono);
    font-size: 0.9em;
  }
</style>
