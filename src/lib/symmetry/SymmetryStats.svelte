<script lang="ts">
  import type { Snippet } from 'svelte'
  import { tooltip as attach_tooltip } from 'svelte-widgets/attachments'
  import type { HTMLAttributes } from 'svelte/elements'
  import EmptyState from 'svelte-widgets/EmptyState.svelte'
  import { SETTINGS_CONFIG } from '#lib/settings.ts'
  import type { SymmetryDataset, SymmetrySettings } from './analyze.ts'
  import {
    count_symmetry_op_kinds,
    default_sym_settings,
    spacegroup_settings,
    spacegroup_wyckoff_positions,
  } from './analyze.ts'
  import { spacegroup_to_crystal_sys, spacegroup_to_lattice_system } from './spacegroups.ts'
  import {
    count_structure_free_params,
    enrich_wyckoff_rows,
    wyckoff_positions_from_moyo,
    wyckoff_sequence,
  } from './wyckoff.ts'

  type SymmetrySnippet = Snippet<
    [{ sym_data?: SymmetryDataset | null; settings: SymmetrySettings }]
  >

  let {
    sym_data,
    settings = $bindable(default_sym_settings),
    tooltip,
    children,
    label = `Symmetry`,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `children`> & {
    // Symmetry analysis result to summarize (space group, Wyckoff positions, ...). Nothing is listed when empty.
    sym_data?: SymmetryDataset | null
    // Analysis settings (symprec, algorithm) shown as editable controls above the stats.
    settings?: SymmetrySettings
    tooltip?: false // false drops the explanatory hover titles
    // Extra content rendered between the controls and the stat tiles.
    children?: SymmetrySnippet
    // Heading at the start of the controls row, as plain text or a snippet.
    label?: SymmetrySnippet | string
  } = $props()

  // Space-group Wyckoff database + all settings (empty when WASM is not initialized,
  // e.g. SSR or unit tests — the stats below degrade gracefully)
  const wyckoff_db = $derived(
    sym_data ? spacegroup_wyckoff_positions(sym_data.hall_number) : [],
  )
  const settings_entries = $derived(sym_data ? spacegroup_settings(sym_data.number) : [])
  const current_setting = $derived(
    settings_entries.find((entry) => entry.hall_number === sym_data?.hall_number),
  )
  const occupied_rows = $derived(
    sym_data ? enrich_wyckoff_rows(wyckoff_positions_from_moyo(sym_data), wyckoff_db) : [],
  )
  const wyckoff_seq = $derived(wyckoff_sequence(occupied_rows))
  // Internal degrees of freedom (null when ITA coordinates are unavailable)
  const free_params = $derived(count_structure_free_params(occupied_rows))
  const display_hm_symbol = $derived(sym_data?.hm_symbol?.replaceAll(/\s+/g, ``) ?? `?`)
  // Crystal system, plus the lattice system in parens when it differs (e.g. trigonal
  // space groups split into rhombohedral R-centered and hexagonal P lattices)
  const crystal_system_label = $derived.by(() => {
    const crystal_sys = sym_data ? spacegroup_to_crystal_sys(sym_data.number) : null
    if (!sym_data || !crystal_sys) return `?`
    const lattice_sys = spacegroup_to_lattice_system(sym_data.number)
    return lattice_sys === crystal_sys
      ? crystal_sys
      : `${crystal_sys} (${lattice_sys} lattice)`
  })
  const sym_ops_counts = $derived(count_symmetry_op_kinds(sym_data?.operations ?? []))

  const titles = {
    symprec: `Symmetry precision control in spglib/moyo. Lower values (e.g. 1e-4, the default) are more strict, higher values (e.g. 1e-1) are more tolerant of numerical errors in atomic positions.`,
    algo: `Symmetry detection algorithm: Moyo uses moyo's newer recommended settings, Spglib is useful if you need compatible results to an existing set of spglib-detected symmetries.`,
    space_group: `International Tables Space group number (1-230) - unique identifier for each space group. Higher numbers indicate more symmetries in the crystal.`,
    crystal_system: `Crystal system classification based on the unit cell symmetry. Seven systems: triclinic, monoclinic, orthorhombic, tetragonal, trigonal, hexagonal, and cubic. For trigonal space groups, the lattice system (rhombohedral for R-centered groups, hexagonal otherwise) is shown in parentheses when it differs from the crystal system.`,
    hermann_mauguin: `Hermann-Mauguin symbol describes symmetry operations. Format: Lattice type + Point group symmetry. Example: P4/mmm = Primitive + 4-fold rotation + mirror planes`,
    hall_number: `Hall number: alternative numbering system for space groups. Useful for crystallographic software compatibility.`,
    pearson_symbol: `Pearson symbol. Format: Crystal system + Number of atoms per unit cell. Example: tP2 = tetragonal primitive with 2 atoms`,
    distinct_orbits: `Number of unique Wyckoff positions (symmetry-equivalent atomic sites) in the crystal structure.`,
    wyckoff_sequence: `Wyckoff sequence: letters of all occupied Wyckoff positions in descending alphabetical order, with superscript counts for letters occupied by multiple orbits. A standard structure-type fingerprint (complements the Pearson symbol).`,
    free_params: `Internal degrees of freedom: number of free fractional-coordinate parameters (x, y, z in the ITA representative coordinates) summed over occupied Wyckoff orbits. 0 means all atomic positions are fully fixed by symmetry.`,
    settings: `All settings of this space group in the International Tables (origin choices, unique axes, cell choices, hexagonal vs rhombohedral axes). The setting detected for this structure is highlighted.`,
  }
  const tooltips: Record<string, string> = $derived(tooltip === false ? {} : titles)

  // Step the precision input by its own order of magnitude (1e-4 steps in 1e-4 increments)
  const symprec_step = $derived(
    Number.isFinite(settings.symprec) && settings.symprec > 0
      ? 10 ** Math.floor(Math.log10(settings.symprec))
      : 1e-5,
  )
</script>

<div {...rest} class={[`symmetry-stats`, rest.class]}>
  <!-- Always show controls so users can adjust settings even after errors -->
  <div class="controls">
    {#if typeof label === `string`}
      <strong>{label}</strong>
    {:else if label}
      {@render label({ sym_data, settings })}
    {/if}

    <label>
      <span {@attach attach_tooltip()} title={tooltips.symprec}>Precision</span>
      <input
        type="number"
        step={symprec_step}
        value={settings.symprec}
        oninput={(evt) => {
          const parsed = Number(evt.currentTarget.value)
          if (evt.currentTarget.value !== `` && Number.isFinite(parsed)) {
            settings = { ...settings, symprec: parsed }
          }
        }}
        onkeydown={(evt) => evt.key === `Escape` && evt.currentTarget.blur()} />
    </label>
    <label>
      <span {@attach attach_tooltip()} title={tooltips.algo}>Algorithm</span>

      <select
        value={settings.algo}
        onchange={(evt) =>
          (settings = { ...settings, algo: evt.currentTarget.value as `Moyo` | `Spglib` })
        }>
        {#each Object.keys(SETTINGS_CONFIG.symmetry.algo.enum ?? {}) as value (value)}
          <option {value}>{value}</option>
        {/each}
      </select>
    </label>
  </div>

  {@render children?.({ sym_data, settings })}
  {#if sym_data}
    {const stat_tiles = $derived(
      [
        {
          label: `Space Group`,
          title:
            tooltip !== false
              ? `${titles.space_group} at ${settings.symprec} (using ${settings.algo} algo). ${titles.hermann_mauguin}`
              : undefined,
          value: `${sym_data.number} (${display_hm_symbol})`,
        },
        {
          label: `Crystal System`,
          title: tooltips.crystal_system,
          value: crystal_system_label,
        },
        {
          label: `Hall Number`,
          title: tooltips.hall_number,
          value: `${sym_data.hall_number}${
            current_setting ? ` (${current_setting.hall_symbol})` : ``
          }`,
        },
        { label: `Pearson`, title: tooltips.pearson_symbol, value: sym_data.pearson_symbol },
        {
          label: `Wyckoff Positions`,
          title: tooltips.distinct_orbits,
          value: occupied_rows.length,
        },
        wyckoff_seq && {
          label: `Wyckoff Sequence`,
          title: tooltips.wyckoff_sequence,
          value: wyckoff_seq,
        },
        free_params !== null && {
          label: `Free Parameters`,
          title: tooltips.free_params,
          value: free_params,
        },
      ].filter((tile) => typeof tile === `object`),
    )}
    <div class="stats-grid">
      {#each stat_tiles as tile (tile.label)}
        <div title={tile.title} {@attach attach_tooltip()}>
          {tile.label} <strong>{tile.value}</strong>
        </div>
      {/each}
      <div
        class="sym-ops-summary"
        title="{sym_ops_counts.translations} translations + {sym_ops_counts.rotations} rotations + {sym_ops_counts.roto_translations} roto-translations"
        {@attach attach_tooltip()}>
        Total sym ops: <strong>{sym_data.operations.length}</strong> ({
          sym_ops_counts.translations
        }T + {sym_ops_counts.rotations}R + {sym_ops_counts.roto_translations}RT)
      </div>
    </div>
    {#if settings_entries.length > 1}
      <details class="settings-explorer">
        <summary title={tooltips.settings} {@attach attach_tooltip()}>
          {settings_entries.length} settings of space group {sym_data.number}
        </summary>
        <table>
          <thead>
            <tr>
              <th>Hall #</th>
              <th>H-M full</th>
              <th>Hall symbol</th>
              <th>Setting</th>
              <th>Centering</th>
            </tr>
          </thead>
          <tbody>
            {#each settings_entries as entry (entry.hall_number)}
              {const is_current = $derived(entry.hall_number === sym_data.hall_number)}
              <tr
                class={{ current: is_current }}
                title={is_current ? `Setting detected for this structure` : null}>
                <td>{entry.hall_number}</td>
                <td>{entry.hm_full}</td>
                <td>{entry.hall_symbol}</td>
                <td>{entry.setting || `—`}</td>
                <td>{entry.centering}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </details>
    {/if}
  {:else}
    <EmptyState message="No symmetry data available" />
  {/if}
</div>

<style>
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sym-stats-controls-gap, 1em);
    background: var(--sym-stats-controls-bg, var(--surface-bg));
    padding: var(--sym-stats-controls-padding, 4pt 6pt);
    border-radius: var(--sym-stats-controls-border-radius, 4pt);
    margin-inline: var(--sym-stats-controls-margin-inline, -6pt);
  }
  .controls label {
    display: flex;
    gap: var(--sym-stats-label-gap, 6pt);
    place-items: center;
  }
  .controls label input {
    padding: var(--sym-stats-input-padding, 2pt 5pt);
    width: var(--sym-stats-input-width, 5.5em);
    box-sizing: border-box;
  }
  .stats-grid {
    display: var(--sym-stats-display, grid);
    grid-template-columns: var(
      --sym-stats-grid-columns,
      repeat(auto-fit, minmax(min(275px, 100%), 1fr))
    );
    gap: var(--sym-stats-grid-gap, 1ex 1em);
    margin-block: var(--sym-stats-grid-margin-block, 1ex);
    align-items: var(--sym-stats-grid-align, start);
  }
  .stats-grid strong {
    margin: var(--sym-stats-strong-margin, 0 0 0 3pt);
  }
  .settings-explorer {
    margin-block: var(--sym-stats-grid-margin-block, 1ex);
    overflow-x: auto;
  }
  .settings-explorer summary {
    cursor: pointer;
    color: var(--text-color-muted, #666);
  }
  .settings-explorer table {
    margin-top: 1ex;
    border-collapse: collapse;
  }
  .settings-explorer :is(th, td) {
    padding: 1px 8px;
    text-align: left;
  }
  .settings-explorer tr.current {
    background: color-mix(in srgb, var(--accent-color, #0066cc) 18%, transparent);
    box-shadow: inset 3px 0 var(--accent-color, #0066cc);
    font-weight: bold;
  }
</style>
