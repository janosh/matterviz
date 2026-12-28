<script lang="ts">
  // Band structure and DOS on one shared frequency/energy axis. Given a `structure`, a
  // Brillouin zone joins them, drawing the first band structure's k-path linked to the bands:
  // hovering either marks the other.
  import { hide_controls, type ShowControlsProp } from '#lib/controls.ts'
  import PanelsFullscreenButton from '#lib/layout/PanelsFullscreenButton.svelte'
  import ExportPane from '#lib/io/ExportPane.svelte'
  import { figure_sources, json_source, type ExportProps } from 'svelte-widgets/export'
  import type { BandsOptions, DosOptions } from './index.ts'
  import { type BrillouinZoneOptions, BrillouinZone } from '#lib/brillouin/index.ts'
  import { reciprocal_lattice, type Vec2 } from '#lib/math.ts'
  import type { InternalPoint } from '#lib/plot/index.ts'
  import { DEFAULT_PLOT_PADDING } from '#lib/plot/core/layout.ts'
  import type { Crystal } from '#lib/structure/index.ts'
  import type { Snippet } from 'svelte'
  import type { HTMLAttributes } from 'svelte/elements'
  import Bands from './Bands.svelte'
  import Dos from './Dos.svelte'
  import { BandPathLink } from './band-path-link.svelte.ts'
  import { spectral_type } from './helpers.ts'
  import {
    create_bands_dos_sync,
    MIN_SIDE_BY_SIDE_WIDTH,
    SIDE_DOS_WIDTH,
  } from './synced-axes.svelte.ts'
  import type {
    BaseBandStructure,
    DosData,
    FrequencyUnit,
    HoveredData,
    PhononDos,
  } from './types.ts'

  let {
    band_structs,
    doses,
    a2f,
    frequency_range,
    density_range,
    density_extent = $bindable(),
    a2f_range,
    a2f_extent = $bindable(),
    structure,
    units = $bindable(`THz`),
    fermi_level,
    bands_props = {},
    dos_props = {},
    bz_props = {},
    shared_y_axis = true,
    sync_y_zoom = true,
    fullscreen = $bindable(false),
    show_controls,
    export_formats,
    export_filename = `bands-and-dos`,
    on_export,
    children,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `children`> & {
    // Band structures keyed by legend label; the first one's k-path is drawn in the Brillouin zone when `structure` is set.
    band_structs: Record<string, BaseBandStructure>
    // Densities of states keyed by legend label, drawn beside or below the bands.
    doses: Record<string, DosData>
    a2f?: Record<string, PhononDos> // Eliashberg functions, on the DOS's own α²F axis
    frequency_range?: Vec2 // the extent (data units) to span instead of the data's
    density_range?: Vec2 // the DOS's density extent to span instead of its data's
    density_extent?: Vec2 // read only: the DOS data's density extent
    a2f_range?: Vec2 // the α²F axis's extent to span instead of its data's
    a2f_extent?: Vec2 // read only: the drawn α²F's extent
    structure?: Crystal // adds its Brillouin zone with the bands' k-path
    // Phonon units of both plots (electronic always eV); a change resets frequency zoom to the
    // shared range: the data's extent converted, or a *_props axis range as given (display
    // units). Without shared_y_axis there's no shared range to reset to.
    units?: FrequencyUnit
    // Shared electronic reference, zero allowed; omitted uses dataset metadata (input untouched)
    fermi_level?: number
    // Presentation only: data, units and view sync stay with this parent
    bands_props?: BandsOptions
    // Extra props for the DOS panel (axis, padding, controls); data, units and view sync stay with this component.
    dos_props?: DosOptions
    // Extra props for the Brillouin zone panel, shown when `structure` is set.
    bz_props?: BrillouinZoneOptions
    // Share one frequency or energy range between bands and DOS. False keeps the two axes independent.
    shared_y_axis?: boolean
    // Zoom or pan of the frequency axis in one panel is mirrored in the other (side by side only).
    sync_y_zoom?: boolean
    fullscreen?: boolean // all panels fullscreen together (one button, top-right plot's header)
    // The one fullscreen button's visibility, whichever panel's header holds it
    show_controls?: ShowControlsProp<`fullscreen`>
    // Content rendered inside the wrapper, receiving the hovered frequency, band point and q-point index.
    children?: Snippet<[HoveredData]>
  } & ExportProps = $props()

  let hovered_band_point = $state<InternalPoint | null>(null)
  let bands_x_positions = $state<Record<string, Vec2>>({})
  // The k-path is the first structure's, in the structure's reciprocal lattice (as the BZ);
  // points of further structures map onto it by x
  const link = new BandPathLink({
    band_struct: () => Object.values(band_structs)[0],
    k_lattice: () =>
      structure && reciprocal_lattice(structure.lattice.matrix, { two_pi: true }),
    x_positions: () => bands_x_positions,
  })

  // Layout by container width (not the viewport: embedded at arbitrary sizes in notebooks and
  // IDEs). Without a zone the SIDE_DOS_WIDTH column stacks below the bands in narrow rows; with
  // one, the three panels sit side by side from 1200px, else the bands span the BZ and DOS
  // (tablet) or all stack (phone). Only side by side do the DOS and bands share the vertical axis.
  let client_width = $state(1200)
  let client_height = $state(0)
  const layout = $derived.by(() => {
    if (!structure) return client_width >= MIN_SIDE_BY_SIDE_WIDTH ? `side` : `stacked`
    return client_width >= 1200 ? `desktop` : client_width >= 600 ? `tablet` : `phone`
  })
  const side_by_side = $derived(layout === `side` || layout === `desktop`)
  let wrapper = $state<HTMLDivElement>()

  // Bands' measured-point view: their extent joins the shared range, and their differences
  // from the models (not frequencies) get an axis of their own
  let experimental_mode = $derived(bands_props.experimental_mode ?? `absolute`)
  let experimental_extent = $state<Vec2>()
  const sync = create_bands_dos_sync({
    band_structs: () => band_structs,
    doses: () => doses,
    units: () => units,
    fermi_level: () => fermi_level,
    bands_props: () => bands_props,
    dos_props: () => dos_props,
    side_by_side: () => side_by_side,
    size: () => [client_width, client_height],
    data_range: () => frequency_range,
    measured: () => experimental_extent ?? [],
    shared_axis: () => shared_y_axis && experimental_mode !== `difference`,
    sync_zoom: () => sync_y_zoom,
    // the plot defaults, less room on top below the Brillouin zone
    base_padding: {
      get t() {
        return structure ? 5 : DEFAULT_PLOT_PADDING.t
      },
      b: DEFAULT_PLOT_PADDING.b,
    },
  })

  // The data of all panels as given, not as displayed: phonon frequencies stay in THz
  // whatever `units` shows (electronic DOS name their own energy_unit)
  const data_json = json_source(() => ({
    ...(spectral_type(band_structs, doses) === `phonon` && { frequency_unit: `THz` }),
    band_structs,
    doses,
    a2f,
    fermi_level,
  }))
</script>

<!-- the top-right plot's: the DOS side by side, else the bands. Each panel exports itself;
this pane exports them all as one figure, and their data as given. -->
{#snippet panels_chrome(host: boolean)}
  {#if host}
    <ExportPane
      sources={{ ...figure_sources(() => wrapper), json: data_json }}
      filename={export_filename}
      {export_formats}
      {on_export}
      toggle_props={{ title: `Export all panels` }} />
    <PanelsFullscreenButton bind:fullscreen controls={show_controls} {wrapper} />
  {/if}
{/snippet}

<div
  {...rest}
  class={[`bands-and-dos mv-panels`, layout, rest.class]}
  style:--side-dos-width="{SIDE_DOS_WIDTH}px"
  style:--linked-tick-font-size={sync.tick_font_size}
  bind:contentRect={
    null,
    // hidden (display: none), it keeps its last size, and with it the zone and its settings
    (box: DOMRectReadOnly) => {
      if (box.width) ({ width: client_width, height: client_height } = box)
    }
  }
  bind:this={wrapper}>
  {@render children?.({
    hovered_frequency: sync.hovered_frequency,
    hovered_band_point,
    hovered_qpoint_index: link.active_qpoint,
  })}
  <Bands
    {...bands_props}
    style="grid-area: bands; {bands_props.style ?? ``}"
    {band_structs}
    bind:units
    {structure}
    fermi_level={sync.fermi_level}
    padding={{ r: side_by_side ? 15 : 5, ...bands_props.padding, ...sync.shared_padding }}
    y_axis={sync.y_axes[0]}
    bind:view={sync.views[0]}
    bind:resolved_padding={() => undefined, sync.raise_padding}
    bind:x_positions={bands_x_positions}
    bind:experimental_mode
    bind:experimental_extent
    bind:hovered_frequency={sync.hovered.bands}
    reference_frequency={sync.hovered_frequency}
    highlighted_qpoint_index={structure && link.active_qpoint}
    highlighted_qpoint_range={structure && link.highlighted_qpoint_range}
    on_point_hover={(event) => {
      hovered_band_point = event?.point ?? null
      link.hover_band(event)
      bands_props.on_point_hover?.(event)
    }}
    show_controls={hide_controls(bands_props.show_controls, `fullscreen`)}>
    {#snippet header_controls(dims)}
      {@render bands_props.header_controls?.(dims)}
      {@render panels_chrome(!side_by_side)}
    {/snippet}
  </Bands>

  <!-- once measured: the zone fits its first size, and the panel narrows from the default width -->
  {#if structure && client_height}
    <BrillouinZone
      {...bz_props}
      style="grid-area: bz; {layout === `phone`
        ? `height: 320px; min-height: 100%`
        : `height: 100%`}; overflow: hidden; {bz_props.style ?? ``}"
      {structure}
      k_path={link.k_path}
      hovered_k_point={link.hovered_k_point}
      hovered_qpoint_index={link.active_qpoint}
      highlighted_qpoint_range={link.highlighted_qpoint_range}
      on_kpath_hover={link.hover_path}
      show_controls={hide_controls(bz_props.show_controls, `fullscreen`)} />
  {/if}

  <Dos
    {...dos_props}
    style="grid-area: dos; {dos_props.style ?? ``}"
    {doses}
    {a2f}
    {density_range}
    bind:density_extent
    {a2f_range}
    bind:a2f_extent
    bind:units
    fermi_level={sync.fermi_level}
    orientation={side_by_side ? `horizontal` : `vertical`}
    x_axis={sync.dos_x_axis}
    y_axis={sync.y_axes[1]}
    bind:view={sync.views[1]}
    bind:resolved_padding={() => undefined, sync.raise_padding}
    bind:hovered_frequency={sync.hovered.dos}
    reference_frequency={sync.hovered_frequency}
    padding={{
      l: side_by_side ? 15 : undefined,
      r: layout === `phone` ? 0 : undefined,
      ...dos_props.padding,
      ...sync.shared_padding,
    }}
    show_controls={hide_controls(dos_props.show_controls, `fullscreen`)}>
    {#snippet header_controls(dims)}
      {@render dos_props.header_controls?.(dims)}
      {@render panels_chrome(side_by_side)}
    {/snippet}
  </Dos>
</div>

<style>
  /* Tracks are fr-based (not percentages) so the gaps come out of the tracks instead of
     pushing the last panel past the container edge, and minmax(0, …) lets the SVG plots shrink
     below their intrinsic width */
  .bands-and-dos {
    display: grid;
    /* panes of the narrow side DOS overhang it leftwards over the bands instead of squeezing
       to a few words per line (absolute panes aren't kept in the viewport, so only hosts with
       room to their left opt in) */
    --viewer-pane-min-width: min(320px, 100vw - 32px);
    /* a group of plots: the BZ is the k-path's key, so it stays flat like them instead of
       tinting a scene well only when a structure is passed */
    --scene-bg: transparent;
    width: var(--bands-dos-width, 100%);
    height: var(--bands-dos-height, auto);
    contain: size;
    contain-intrinsic-height: 500px;
    min-height: 0;
    gap: var(--bands-dos-gap, 1em);
    > :global(*) {
      min-width: 0;
      min-height: 0;
    }
    &.side {
      grid-template-columns: minmax(0, 1fr) var(--side-dos-width);
      grid-template-areas: 'bands dos';
    }
    &.stacked {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 3fr) minmax(0, 2fr);
      grid-template-areas: 'bands' 'dos';
    }
    &.desktop {
      grid-template-columns: minmax(0, 6fr) minmax(0, 11fr) minmax(0, 3fr);
      grid-template-areas: 'bz bands dos';
    }
    &.tablet {
      grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
      grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
      grid-template-areas: 'bands bands' 'bz dos';
    }
    /* The shared height budget would squeeze three stacked panels into ~200px each, so the
       stack grows past it and each panel keeps a readable height */
    &.phone {
      height: auto;
      contain: none;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: var(
        --bands-dos-phone-rows,
        minmax(340px, auto) minmax(260px, auto) auto
      );
      grid-template-areas: 'bands' 'dos' 'bz';
    }
  }
</style>
