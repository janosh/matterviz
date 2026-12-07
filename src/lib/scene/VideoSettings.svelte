<script lang="ts">
  import { track_settings } from '#lib/controls.ts'
  import { DEFAULT_VIDEO_SETTINGS, type VideoSettings } from '#lib/trajectory/video.ts'
  import type { Snippet } from 'svelte'
  import NumberRangeInput from 'svelte-widgets/NumberRangeInput.svelte'
  import SettingsSection from 'svelte-widgets/SettingsSection.svelte'

  let {
    settings = $bindable(),
    children,
  }: {
    settings: VideoSettings
    children?: Snippet // a note on what gets recorded, under the inputs
  } = $props()

  const tracked = track_settings(() => settings, DEFAULT_VIDEO_SETTINGS)
</script>

<SettingsSection
  title="Video Settings"
  changed_keys={tracked.changed_keys}
  on_reset={() => (settings = tracked.snapshot())}
>
  <NumberRangeInput min={10} max={60} step={1} bind:value={settings.fps}
    >Frame Rate (FPS)</NumberRangeInput
  >
  <NumberRangeInput min={2} max={7680} step={2} bind:value={settings.width}
    >Width (px)</NumberRangeInput
  >
  <NumberRangeInput min={2} max={4320} step={2} bind:value={settings.height}
    >Height (px)</NumberRangeInput
  >
  <NumberRangeInput min={1} max={200} step={1} bind:value={settings.bitrate_mbps}
    >Bitrate (Mbps)</NumberRangeInput
  >
  {@render children?.()}
</SettingsSection>
