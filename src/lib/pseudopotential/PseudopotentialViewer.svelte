<script lang="ts">
  // Compares pseudopotentials: one orbital or projector of each in 3D, on the same scale, at
  // the same isovalue and with linked cameras, above a plot of their radial functions.
  import { plot_color } from '#lib/colors/index.ts'
  import { BOHR_TO_ANGSTROM } from '#lib/constants.ts'
  import { as_text, file_drop_zone } from '#lib/io/index.ts'
  import { plural } from '#lib/labels.ts'
  import {
    DEFAULT_ISOSURFACE_SETTINGS,
    type IsosurfaceLayer,
    type IsosurfaceSettings,
    type VolumetricData,
  } from '#lib/isosurface/types.ts'
  import ViewerError from '#lib/layout/ViewerError.svelte'
  import { add, same_values, type Vec3 } from '#lib/math.ts'
  import { nuclear_radius, Nucleus } from '#lib/nucleus/index.ts'
  import type { ScatterPlotOptions } from '#lib/plot/index.ts'
  import { ScatterPlot } from '#lib/plot/index.ts'
  import { link_orbits } from '#lib/scene/orbit-link.svelte.ts'
  import type { StructureOptions } from '#lib/structure/index.ts'
  import { Structure } from '#lib/structure/index.ts'
  import { make_lattice } from '#lib/structure/parsers/shared.ts'
  import ButtonGroup from 'svelte-widgets/ButtonGroup.svelte'
  import EmptyState from 'svelte-widgets/EmptyState.svelte'
  import Select from 'svelte-widgets/MultiSelect.svelte'
  import { format_num } from 'svelte-widgets/format'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { to_error } from 'svelte-widgets/utils'
  import type { HTMLAttributes } from 'svelte/elements'
  import { atom_of, channels_of, match_channels } from './compare.ts'
  import type { EnergyUnit } from './curves.ts'
  import { marked_lines, plot_axes, radial_series, VIEW_LABELS } from './curves.ts'
  import type { PseudopotentialEntry, PseudopotentialView } from './index.ts'
  import PseudopotentialCaption from './PseudopotentialCaption.svelte'
  import {
    amplitude_radius,
    core_sphere_volume,
    cube_matrix,
    LENGTH_UNITS,
    type LengthUnit,
    orbital_volume,
    REAL_HARMONICS,
  } from './radial.ts'
  import {
    by_title,
    find_pseudopotentials,
    group_of,
    matches_search,
    number_copies,
    type PseudopotentialSource,
    source_of,
    title_of,
  } from './sources.ts'

  let {
    pseudopotentials = [],
    element = $bindable(),
    dropped = $bindable([]),
    pinned = $bindable([]),
    view = $bindable(`orbitals`),
    channel = $bindable(``),
    shape_idx = $bindable(0),
    isovalue_percent = $bindable(20),
    show_core = $bindable(true),
    show_all_electron = $bindable(true),
    length_unit = $bindable(`Å`),
    energy_unit = $bindable(`eV`),
    allow_file_drop = true,
    error_msg = $bindable(),
    structure_props = {},
    plot_props = {},
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    // Pseudopotentials to compare, e.g. from `parse_upf`. Dropped files are added to these.
    pseudopotentials?: PseudopotentialEntry[]
    // Element whose dropped files are shown, by default those of `pseudopotentials`. Set to a dropped one when a folder has none of the current element.
    element?: string
    // Files dropped on the viewer so far, read on demand.
    dropped?: PseudopotentialSource[]
    // Files that stay on display whatever the element, the newest last.
    pinned?: PseudopotentialSource[]
    // Radial functions to plot: `orbitals`, `projectors`, the `local` potential, the `density`, or the kinetic energy each orbital misses at a plane-wave `cutoff`. The 3D panes show projectors in the `projectors` view and orbitals in all others.
    view?: PseudopotentialView
    // Label of the orbital or projector shown in 3D, e.g. `3P`. By default the one most files have.
    channel?: string
    // Which real spherical harmonic to draw it with, as an index into `REAL_HARMONICS[l]`.
    shape_idx?: number
    // Isovalue in % of the largest amplitude among the compared functions, shared by all panes.
    isovalue_percent?: number
    // Draw the core radius, inside which a pseudo-orbital differs from the all-electron one, as a translucent sphere.
    show_core?: boolean
    // Plot the all-electron orbitals behind the pseudo-orbitals, of files that have them (POTCARs of PAW potentials).
    show_all_electron?: boolean
    // Unit of all lengths and of the amplitudes and densities derived from them.
    length_unit?: LengthUnit
    // Unit of the local potential, the plane-wave cutoffs and the kinetic energy missed at them.
    energy_unit?: EnergyUnit
    // Accept UPF and POTCAR files, or folders of them, dropped on the viewer.
    allow_file_drop?: boolean
    // Error from the latest file drop, shown dismissibly with those of unreadable files on display. Set it to undefined to clear.
    error_msg?: string
    // Extra props for each 3D pane.
    structure_props?: StructureOptions
    // Extra props for the radial plot.
    plot_props?: ScatterPlotOptions
  } = $props()

  link_orbits(() => true, { same_scale: true })

  // === Files on display ===
  const MAX_AUTO = 4 // files of a drop to show without being asked, a folder can hold hundreds
  const MAX_SHOWN = 12 // each has its own 3D scene
  const own = $derived(number_copies(pseudopotentials.map(source_of)))
  const pins = $derived(by_title(pinned))
  const available = $derived(new Map([...pins, ...own, ...by_title(dropped)]))
  const elements = $derived(
    element ? [element] : Array.from(own.values(), (source) => source.element),
  )
  // The element's files: the given ones, then a few of the dropped, which may repeat a given one
  const automatic = $derived([
    ...own.keys(),
    ...dropped
      .filter((source) => elements.includes(source.element) && !own.has(title_of(source)))
      .slice(0, MAX_AUTO)
      .map(title_of),
  ])
  // Those on display: files can be removed until another element is picked
  let of_element = $derived(automatic.slice(0, MAX_SHOWN))
  // Then the newest pins, as many as fit
  const shown_titles = $derived.by(() => {
    const extra = [...pins.keys()].filter((title) => !of_element.includes(title))
    const surplus = Math.max(0, of_element.length + extra.length - MAX_SHOWN)
    return [...of_element, ...extra.slice(surplus)]
  })
  const toggle_pin = (title: string) => {
    const source = available.get(title)
    if (pins.has(title)) pinned = pinned.filter((other) => title_of(other) !== title)
    else if (source) pinned = [...pinned, source]
  }
  // Other elements' files are pinned when picked. Pins there is no room for are kept.
  const show_only = (titles: string[]) => {
    const no_room = [...pins.keys()].filter((title) => !shown_titles.includes(title))
    const kept = new Set([...titles, ...no_room])
    pinned = [...available].flatMap(([title, source]) =>
      kept.has(title) && (pins.has(title) || !automatic.includes(title)) ? [source] : [],
    )
    of_element = automatic.filter((title) => titles.includes(title))
  }
  // The list's groups are elements, the current one first
  const file_options = $derived(
    Array.from(available, ([label, source]) => ({ label, group: group_of(source.element) })),
  )
  const current_groups = $derived(new Set(elements.map(group_of)))
  const loaded = $derived.by(() => {
    const shown: (PseudopotentialEntry & { title: string })[] = []
    const broken = new Map<string, string>()
    for (const title of shown_titles) {
      const source = available.get(title)
      try {
        if (source) shown.push({ ...source, title, data: source.read() })
      } catch (exc) {
        broken.set(title, `${title}: ${to_error(exc).message}`)
      }
    }
    return { shown, broken }
  })
  const message = $derived(
    [error_msg, ...loaded.broken.values()].filter(Boolean).join(`; `) || undefined,
  )
  const dismiss = () => {
    error_msg = undefined
    show_only(shown_titles.filter((title) => !loaded.broken.has(title)))
  }
  // Labels name the element where it differs
  const entries = $derived.by(() => {
    const one_element = new Set(loaded.shown.map(({ data }) => data.element)).size === 1
    return loaded.shown.map((entry, idx) => ({
      ...entry,
      label: one_element ? entry.label : entry.title,
      // the source's label where possible: the same for each element, so its scene stays
      key:
        loaded.shown.findIndex(({ label }) => label === entry.label) === idx
          ? entry.label
          : entry.title,
      color: plot_color(idx),
    }))
  })

  let loaded_many = false // in the latest drop
  const drop_zone = file_drop_zone({
    allow: () => allow_file_drop,
    // folders also hold other files, which are skipped
    on_batch: (files) => {
      const errors: string[] = []
      const found = files.flatMap(({ content, filename }) => {
        try {
          return find_pseudopotentials(as_text(content), filename)
        } catch (exc) {
          errors.push(`${filename}: ${to_error(exc).message}`)
          return []
        }
      })
      const more = errors.length > 1 ? `, and ${plural(errors.length - 1, `more file`)}` : ``
      error_msg = errors.length > 0 ? `${errors[0]}${more}` : undefined
      if (found.length === 0) {
        throw new Error(
          error_msg ?? `no UPF or POTCAR pseudopotential in ${plural(files.length, `file`)}`,
        )
      }
      const found_by_title = number_copies(found, available)
      loaded_many = found_by_title.size > MAX_AUTO
      const kept = new Set([...of_element, ...found_by_title.keys()])
      dropped = [...new Map([...by_title(dropped), ...found_by_title]).values()]
      of_element = automatic.filter((title) => kept.has(title)).slice(0, MAX_SHOWN)
      // A few files stay on display, many follow the element
      if (!loaded_many) pinned = [...new Map([...pins, ...found_by_title]).values()]
      else if (!found.some((source) => elements.includes(source.element))) {
        ;[{ element }] = found
      }
    },
    set_loading: (loading) => {
      if (loading) loaded_many = false
    },
    // of a folder that loaded, unreadable extras like VASP's empty PSCTR files are no news
    on_error: (msg) => {
      if (!loaded_many) error_msg = msg
    },
  })

  const per_bohr = $derived(LENGTH_UNITS[length_unit])
  // === Selected function ===
  const { options, selected, panes } = $derived(match_channels(entries, view, channel))
  const shapes = $derived(REAL_HARMONICS[options.get(selected) ?? 0] ?? [])
  const shape = $derived(shape_idx < shapes.length ? shape_idx : 0)

  // === 3D panes ===
  // One cube for all panes, so sizes compare. It holds the core spheres and each surface down to
  // the slider's 1%: a smaller one would cut holes into surfaces that reach its faces.
  const half_width = $derived(
    Math.max(
      1,
      ...panes.flatMap(({ data, shown }) =>
        shown
          ? [
              1.05 * amplitude_radius(data.radii, shown.values, 0.008),
              1.1 * (shown.cutoff_radius ?? 0),
            ]
          : [],
      ),
    ),
  )
  // Empty cell the camera frames, around the inner part of the cube most surfaces fill and the
  // core spheres
  const frame_edge = $derived(
    Math.max(
      0.7 * half_width,
      ...panes.map(({ shown }) => 1.8 * (shown?.cutoff_radius ?? 0)),
    ) * BOHR_TO_ANGSTROM,
  )
  const frame = $derived({
    sites: [],
    lattice: make_lattice(cube_matrix(frame_edge), [false, false, false]),
  })
  const frame_center = $derived<Vec3>([frame_edge / 2, frame_edge / 2, frame_edge / 2])
  const at_frame_center = (volume: VolumetricData): VolumetricData => ({
    ...volume,
    origin: add(volume.origin, frame_center),
  })
  // Å per femtometer: all nuclei are enlarged alike, uranium's to under a fifth of the frame
  const nucleus_scale = $derived(0.024 * frame_edge)
  const FM_PER_ANGSTROM = 1e5
  // The last volume of each pane as long as what it is made of stays, so adding or removing a file
  // keeps the other panes' grids (~10 ms each) and the surfaces drawn from them
  const keep_last = () => {
    let last: { inputs: unknown[]; volume: VolumetricData }[] = []
    return (wanted: ({ inputs: unknown[]; make: () => VolumetricData } | undefined)[]) => {
      const kept = wanted.map(
        (want) =>
          want &&
          (last.find(({ inputs }) => same_values(inputs, want.inputs)) ?? {
            inputs: want.inputs,
            volume: want.make(),
          }),
      )
      last = kept.filter((entry) => entry !== undefined)
      return kept.map((entry) => entry?.volume)
    }
  }
  const [keep_sampled, keep_colored] = [keep_last(), keep_last()]
  // Always in Å: a grid in another unit would rebuild the surfaces, which blanks them briefly
  const sampled = $derived(
    keep_sampled(
      panes.map(({ data: { radii }, shown, key }) => {
        if (!shown || shapes.length === 0) return undefined
        const { values, l, label } = shown
        return {
          inputs: [key, radii, values, l, label, half_width, frame_edge, shape],
          make: () =>
            at_frame_center({
              ...orbital_volume(radii, shown, { half_width, shape_idx: shape, id: key }),
              label: `${label} (Å<sup>−3/2</sup>)`, // titles the cross-section's color bar
            }),
        }
      }),
    ),
  )
  const max_amplitude = $derived(
    Math.max(0, ...sampled.map((volume) => volume?.data_range.abs_max ?? 0)),
  )
  // One color range for all cross-sections. Centered on zero, it keeps zero neutral on every
  // plane, even where the orbital has only one sign.
  const volumes = $derived(
    keep_colored(
      sampled.map(
        (volume) =>
          volume && {
            inputs: [volume, max_amplitude],
            make: () => ({ ...volume, color_range: [-max_amplitude, max_amplitude] }),
          },
      ),
    ),
  )
  const isovalue = $derived((max_amplitude * isovalue_percent) / 100)
  const kind = $derived(view === `projectors` ? `projector` : `orbital`)
  // What the unit of the isovalue comes from
  const UNIT_REASONS = {
    orbital: `Beyond the core radius, φ² is the chance per volume of finding the electron at a point, so φ has the square root of that unit`,
    projector: `A projector times an orbital, summed over all space, is a plain number, so β has the unit of an orbital`,
  }
  const isovalue_hint = $derived(
    `The surfaces in 3D run through all points where the ${kind} ${kind === `orbital` ? `φ` : `β`} equals this value (blue) or its negative (red). ${UNIT_REASONS[kind]}: ${length_unit}⁻³ᐟ².`,
  )
  const core_volume = $derived(at_frame_center(core_sphere_volume(half_width)))

  const layer = (fields: Partial<IsosurfaceLayer>): IsosurfaceLayer => ({
    isovalue,
    color: `#3b82f6`,
    opacity: 0.75,
    visible: true,
    show_negative: true,
    negative_color: `#ef4444`,
    volume_id: ``,
    ...fields,
  })
  const scene_of = (volume: VolumetricData, core_radius?: number) => {
    const core = show_core && core_radius !== undefined
    return {
      volumetric_data: core ? [volume, core_volume] : [volume],
      isosurface_settings: {
        ...DEFAULT_ISOSURFACE_SETTINGS,
        interpolation: `cubic`, // keeps small surfaces smooth
        layers: [
          layer({ volume_id: volume.id }),
          ...(core
            ? [
                layer({
                  volume_id: core_volume.id,
                  isovalue: (half_width - core_radius) * BOHR_TO_ANGSTROM,
                  color: `#9ca3af`,
                  opacity: 0.18,
                  show_negative: false,
                }),
              ]
            : []),
        ],
      } satisfies IsosurfaceSettings,
    }
  }

  // === Radial plot ===
  const units = $derived({ length_unit, energy_unit })
  const plot_radius = $derived(Math.max(4, half_width))
  const axes = $derived(plot_axes(view, units, plot_radius))
  const series = $derived(
    radial_series(panes, view, { units, r_max: plot_radius, all_electron: show_all_electron }),
  )
  // The legend has an entry per file, these are the kinds of lines each file has
  const curves = $derived(
    new Map(
      series.flatMap(({ curve, line_style }) => (curve ? [[curve, line_style?.dash]] : [])),
    ),
  )
  let hidden_curves = $state.raw<string[]>([])
  const is_shown = (curve = ``) => curves.size < 2 || !hidden_curves.includes(curve)

  // Why a pane has no 3D scene
  const missing = (pane: (typeof panes)[number]) => {
    if (pane.shown) return `Can't draw ${selected}, only s, p, d and f`
    const labels = channels_of(pane.data, view).map(({ label }) => label)
    return labels.length > 0
      ? `No ${selected} ${kind}, only ${labels.join(`, `)}`
      : `This file has no ${kind}s`
  }
</script>

{#snippet line_sample(width: number, dash?: string)}
  <svg width="26" height="8" aria-hidden="true">
    <path d="M0 4h26" stroke="currentColor" stroke-width={width} stroke-dasharray={dash} />
  </svg>
{/snippet}

<div {...rest} class={[`pseudopotential-viewer`, rest.class]} {@attach drop_zone}>
  {#if dropped.length > 0 || available.size > shown_titles.length}
    <Select
      options={file_options}
      bind:value={
        () =>
          shown_titles.flatMap((title) => file_options.filter(({ label }) => label === title)),
        (picked) => show_only(picked.map(({ label }) => label))
      }
      keep_selected_in_dropdown="checkboxes"
      group_select_all
      sticky_group_headers
      group_sort_order={(first, second) =>
        Number(current_groups.has(second)) - Number(current_groups.has(first))
      }
      max_select={MAX_SHOWN}
      reset_filter_on_add={false}
      filter_func={matches_search}
      fuzzy={false}
      placeholder="Show one of {plural(available.size, `file`)}"
      aria-label="Files on display"
      style="max-width: none; --sms-group-header-text-transform: none" />
  {/if}
  {#if entries.length === 0}
    <EmptyState>
      <h3>
        {#if available.size > 0}
          No file on display
        {:else}
          {allow_file_drop
            ? `Drop UPF or POTCAR pseudopotential files`
            : `No pseudopotentials`}
        {/if}
      </h3>
      {#if allow_file_drop}
        <p>Several files or a whole folder are compared side by side</p>
      {/if}
    </EmptyState>
  {:else}
    <div class="controls scene-controls">
      <label>
        <span class="kind">{kind} in 3D</span>
        <select bind:value={() => selected, (value) => (channel = value)}>
          {#each options.keys() as option (option)}<option>{option}</option>{/each}
        </select>
      </label>
      {#if shapes.length > 1}
        <ButtonGroup
          label="Orbital shape"
          options={shapes.map(({ label }) => label)}
          bind:value={
            () => shapes[shape].label,
            (picked) => (shape_idx = shapes.findIndex(({ label }) => label === picked))
          }>
          {#snippet option({ option: { value } })}
            <span>{@html sanitize_label(value)}</span>
          {/snippet}
        </ButtonGroup>
      {/if}
      <label>
        <input type="checkbox" bind:checked={show_core} /><span>
          Core radius r<sub>core</sub>
        </span>
      </label>
      <!-- last, since the number's width changes while the slider moves -->
      <label>
        <span class="hint" title={isovalue_hint}>Isovalue</span>
        <input type="range" min="1" max="90" bind:value={isovalue_percent} />
        <output>
          {format_num(isovalue * (BOHR_TO_ANGSTROM / per_bohr) ** 1.5, `.2~g`)}
          {length_unit}<sup>−3/2</sup>
        </output>
      </label>
    </div>
    <div class="panes">
      {#each panes as pane, idx (pane.key)}
        {const volume = $derived(volumes[idx])}
        {const atom = $derived(atom_of(pane.data))}
        <figure>
          <figcaption>
            <PseudopotentialCaption
              {pane}
              {view}
              {units}
              {selected}
              pinned={pins.has(pane.title)}
              on_pin={allow_file_drop ? () => toggle_pin(pane.title) : undefined}
              on_remove={() => show_only(shown_titles.filter((title) => title !== pane.title))}
              on_select={(label) => (channel = label)} />
          </figcaption>
          {#if volume}
            <!-- not spread: every scene change would reset the view mode and slice picked here -->
            {const scene = $derived(scene_of(volume, pane.shown?.cutoff_radius))}
            <Structure
              allow_file_drop={false}
              show_controls="hover"
              structure={frame}
              {...structure_props}
              scene_props={{
                cell_edge_opacity: 0,
                cell_surface_opacity: 0,
                show_cell_vectors: false,
                ...structure_props.scene_props,
              }}
              volumetric_data={scene.volumetric_data}
              isosurface_settings={scene.isosurface_settings}>
              {#snippet scene_children({ touch_hover })}
                {#if atom}
                  <Nucleus
                    protons={atom.number}
                    neutrons={atom.neutrons}
                    position={frame_center}
                    scale={nucleus_scale}
                    see_through
                    {touch_hover}>
                    {#snippet tooltip({ kind })}
                      {const n_nucleons = $derived(atom.number + atom.neutrons)}
                      <strong>{kind}</strong> in <sup>{n_nucleons}</sup>{atom.symbol}
                      <br />radius {format_num(nuclear_radius(n_nucleons), `.2~f`)} fm, drawn
                      {format_num(nucleus_scale * FM_PER_ANGSTROM, `,.2~r`)}× larger
                    {/snippet}
                  </Nucleus>
                {/if}
              {/snippet}
            </Structure>
            {#if volume.data_range.abs_max < isovalue}
              <p>Below the isovalue everywhere</p>
            {/if}
          {:else}
            <EmptyState style="height: var(--struct-height)" message={missing(pane)} />
          {/if}
        </figure>
      {/each}
    </div>
    <div class="controls plot-controls">
      <label>
        Plot
        <select bind:value={view}>
          {#each Object.entries(VIEW_LABELS) as [key, label] (key)}
            <option value={key}>{label}</option>
          {/each}
        </select>
      </label>
      {#if curves.size > 1}
        {#each curves as [curve, dash] (curve)}
          <label>
            <input
              type="checkbox"
              bind:checked={
                () => is_shown(curve),
                (shown) =>
                  (hidden_curves = shown
                    ? hidden_curves.filter((other) => other !== curve)
                    : [...hidden_curves, curve])
              } />
            {@render line_sample(2, dash)}
            {curve}
          </label>
        {/each}
      {/if}
      {#if
        view === `orbitals` &&
        entries.some(({ data }) => data.orbitals.some(({ all_electron }) => all_electron))
      }
        <label
          title="The true orbitals, thin lines, which the pseudo-orbitals match beyond the core radius. Only PAW files list them.">
          <input type="checkbox" bind:checked={show_all_electron} />
          {@render line_sample(1)} All-electron orbitals
        </label>
      {/if}
      {#if view !== `cutoff`}
        <div>
          Distance unit
          <ButtonGroup
            label="Distance unit"
            options={[`Å`, `Bohr`]}
            bind:value={length_unit} />
        </div>
      {/if}
      {#if view === `cutoff` || view === `local`}
        <div>
          Energy unit
          <ButtonGroup label="Energy unit" options={[`eV`, `Ry`]} bind:value={energy_unit} />
        </div>
      {/if}
    </div>
    <ScatterPlot
      series={series.filter(({ curve }) => is_shown(curve))}
      ref_lines={marked_lines(panes, view, units)}
      x_axis={axes.x_axis}
      y_axis={axes.y_axis}
      padding={{ t: 34 }}
      {...plot_props} />
  {/if}
  <ViewerError bind:message={() => message, dismiss} dismissible />
</div>

<style>
  .pseudopotential-viewer {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 10pt;
    min-height: 200px;
    &:global(.dragover) {
      outline: var(--dragover-border);
      outline-offset: -1px;
      background-color: var(--dragover-bg);
    }
    > :global(.scatter) {
      height: var(--pseudopotential-plot-height, 380px);
    }
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6pt 14pt;
    label,
    > div {
      display: flex;
      align-items: center;
      gap: 4pt;
    }
    :global(.button-group) {
      /* the 3D scene's shade, which is too faint on dark pages */
      --btn-group-btn-bg: light-dark(var(--scene-bg), var(--btn-bg));
      --btn-group-btn-hover-bg: light-dark(var(--btn-bg), var(--btn-bg-hover));
      --btn-group-btn-border: none;
      --btn-group-btn-padding: 0 5px;
      --btn-group-btn-font-size: 0.83em;
      --btn-group-btn-active-bg: var(--accent-color, cornflowerblue);
      --btn-group-btn-active-color: var(--accent-text-color, white);
      :global(button) {
        min-height: 24px;
      }
      /* lifts letters so that they and their subscripts are centered together */
      :global(button:has(sub)) {
        min-height: 20px;
        padding-bottom: 3px;
      }
      :global(sub) {
        line-height: 0;
        vertical-align: -0.2em;
      }
    }
    .kind::first-letter {
      text-transform: uppercase;
    }
    output {
      font-variant-numeric: tabular-nums;
    }
  }
  .panes {
    align-items: end;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
    gap: 10pt;
  }
  .hint {
    cursor: pointer;
    text-decoration: underline dotted;
    text-underline-offset: 0.3em;
  }
  figure {
    position: relative;
    margin: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
    gap: 4pt;
    --struct-height: var(--pseudopotential-scene-height, 320px);
    --struct-min-width: 0;
    > p {
      position: absolute;
      inset: auto 0 6pt;
      margin: 0;
      text-align: center;
      pointer-events: none;
    }
    /* orbitals fade out inside their cube, so its cross-section can go on past the edge */
    :global(.volume-slice canvas) {
      background: var(--volume-slice-zero-color);
    }
  }
</style>
