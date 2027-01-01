<script lang="ts">
  import SelectInput from '#lib/layout/SelectInput.svelte'
  import SettingsSection from 'svelte-widgets/SettingsSection.svelte'
  import PlotControls from '#lib/plot/core/components/PlotControls.svelte'
  import { track_settings } from '#lib/controls.ts'
  import type {
    BoxPointMode,
    Orientation,
    PlotConfig,
    ViolinKind,
    ViolinSide,
    WhiskerMode,
  } from '#lib/plot/index.ts'
  import type { PlotControlsProps } from '#lib/plot/core/types.ts'
  import { enum_labels, DEFAULTS, SETTINGS_CONFIG } from '#lib/settings.ts'
  import type { Snippet } from 'svelte'

  let {
    orientation = $bindable(`vertical`),
    whisker_mode = $bindable(DEFAULTS.box.whisker_mode),
    show_outliers = $bindable(DEFAULTS.box.show_outliers),
    show_mean = $bindable(DEFAULTS.box.show_mean),
    points = $bindable(DEFAULTS.box.points),
    outliers_drawn = true,
    kind = $bindable(DEFAULTS.box.kind),
    side = $bindable(DEFAULTS.box.side),
    x_axis = $bindable({}),
    x2_axis = $bindable({}),
    y_axis = $bindable({}),
    y2_axis = $bindable({}),
    display = $bindable({}),
    controls_open = $bindable(false),
    children,
    ...rest
  }: Omit<PlotControlsProps, `children` | `post_children`> & {
    orientation?: Orientation
    whisker_mode?: WhiskerMode
    show_outliers?: boolean
    show_mean?: boolean
    points?: BoxPointMode
    // Whether any box draws outliers on their own (drawn samples already include them)
    outliers_drawn?: boolean
    kind?: ViolinKind
    side?: ViolinSide
    children?: Snippet<[{ orientation: Orientation } & Required<PlotConfig>]>
  } = $props()

  const box_violin_settings = track_settings(
    () => ({ orientation, kind, side, whisker_mode, show_outliers, show_mean, points }),
    { orientation: `vertical`, ...DEFAULTS.box },
  )
</script>

<PlotControls
  bind:controls_open
  bind:x_axis
  bind:x2_axis
  bind:y_axis
  bind:y2_axis
  bind:display
  {...rest}>
  {@render children?.({ orientation, x_axis, x2_axis, y_axis, y2_axis, display })}
  <SettingsSection
    title="Box / violin"
    changed_keys={box_violin_settings.changed_keys}
    on_reset={() =>
      ({ orientation, kind, side, whisker_mode, show_outliers, show_mean, points } =
        box_violin_settings.snapshot())
    }
    layout="flow">
    <div class="ctrl-line">
      <SelectInput
        label="Orientation"
        bind:value={orientation}
        options={{ vertical: `Vertical`, horizontal: `Horizontal` }} />
      <SelectInput
        label="Glyph"
        bind:value={kind}
        options={enum_labels(SETTINGS_CONFIG.box.kind)} />
      {#if kind !== `box`}
        <SelectInput
          label="Side"
          bind:value={side}
          options={enum_labels(SETTINGS_CONFIG.box.side)} />
      {/if}
      <SelectInput
        label="Whiskers"
        bind:value={whisker_mode}
        options={enum_labels(SETTINGS_CONFIG.box.whisker_mode)} />
      <SelectInput
        label="Points"
        bind:value={points}
        options={enum_labels(SETTINGS_CONFIG.box.points)} />
    </div>
    <div class="ctrl-line">
      <label>
        <input type="checkbox" bind:checked={show_outliers} disabled={!outliers_drawn} />
        Show outliers
      </label>
      <label>
        <input type="checkbox" bind:checked={show_mean} />
        Show mean
      </label>
    </div>
  </SettingsSection>
</PlotControls>
