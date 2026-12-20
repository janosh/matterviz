<script lang="ts">
  import LazyMount from 'svelte-widgets/LazyMount.svelte'
  import type { CoordinationSplitMode } from '#lib/coordination/index.ts'
  import { COORDINATION_SPLIT_MODES } from '#lib/coordination/index.ts'
  import FilePicker from '#lib/FilePicker.svelte'
  import type { StructureSiteHighlight } from '#lib/plot/core/structure-input.ts'
  import { SETTINGS_CONFIG } from '#lib/settings.ts'
  import {
    type AnyStructure,
    Structure,
    type StructureSettings,
  } from '#lib/structure/index.ts'
  import {
    TopologyOverlay,
    TopologyPlot,
    coordination_shells,
    net_name,
    ring_color,
    ring_overlay,
    shell_overlay,
    shell_sizes,
    site_rings,
    structure_bond_graph,
  } from '#lib/topology/index.ts'
  import { url_state } from 'svelte-widgets/browser'
  import type { CellType } from '#lib/symmetry/index.ts'
  import { parse_structure_fixture, structure_files, structure_map } from '#site/structures.ts'
  import { untrack } from 'svelte'
  import EnumSelect from '../../EnumSelect.svelte'
  import StructurePicker, { labeled_structures } from '../../StructurePicker.svelte'
  import StructureTiles from '../../StructureTiles.svelte'

  const { value: default_strategy, enum: strategy_options = {} } =
    SETTINGS_CONFIG.structure.bonding_strategy
  const views = { shells: `Shells`, rings: `Rings` } as const
  type View = keyof typeof views
  const fixtures = {
    'quartz-alpha.cif': `α-quartz`,
    'Si-diamond.mmcif': `Si (diamond)`,
    'TiO2.cif': `TiO2`,
    'NaCl-cubic.poscar': `NaCl`,
    'Po-simple-cubic.json': `Po (simple cubic)`,
    'Cu-FCC.json': `Cu (fcc)`,
    'mof-issue-127.cif': `MOF`,
  } as const
  const count_modes = { per_atom: `Per Atom`, counts: `Per Cell` } as const
  const DEPTH = 10

  // === One atom ===
  // The controls a link carries as they are: the first four of one atom, the rest of whole
  // structures
  let ui = $state({
    file: `quartz-alpha.cif` as keyof typeof fixtures,
    view: `shells` as View,
    contract: false,
    max_ring: 12,
    whole_view: `shells` as View,
    whole_contract: true,
    split: `by_structure` as CoordinationSplitMode,
    depth: DEPTH,
    whole_max_ring: 8,
    count: `per_atom` as keyof typeof count_modes,
  })
  // Bound to the viewer, so its controls pane and the Strategy select set one strategy
  let scene_props = $state<StructureSettings>({ bonding_strategy: default_strategy })
  let shell = $state(3)
  let playing = $state(false)
  let viewer = $state<Structure>()
  let cell_type = $state<CellType>(`original`)
  let selected_sites = $state<number[]>([])
  // The center while no atom is selected: the last one clicked, or the one a link names
  let first_center = $state(0)
  // A click picks the center: one selected atom, kept as the center once the viewer drops
  // its selection (as a new strategy does)
  const select = (scene_idxs: number[]): void => {
    selected_sites = scene_idxs.slice(-1)
    first_center = viewer?.analysis.base_site_idx(selected_sites[0]) ?? first_center
  }

  const input = $derived(parse_structure_fixture(ui.file))
  // The cell the viewer shows, which its controls can switch to the primitive or conventional
  const structure = $derived(viewer?.analysis.base_structure ?? input)
  // The bonds the viewer draws: its strategy and that strategy's options, such as the pair
  // cutoffs listed in its controls pane
  const bonding = $derived({
    ...(viewer?.analysis.bonding ?? { strategy: default_strategy }),
    contract_bridges: ui.contract,
  })
  const graph = $derived(structure_bond_graph(structure, bonding))
  const no_bonds = $derived(graph.neighbors.length === 0)
  const net = $derived(net_name(graph))
  // The selected atom as its site in `structure` and where the viewer draws it: a click may
  // land on a periodic image or supercell copy. `first_center` while none is selected.
  const center = $derived.by(() => {
    const scene_idx = selected_sites.at(-1) ?? -1
    const site_idx = viewer?.analysis.base_site_idx(scene_idx)
    const anchor = viewer?.analysis.displayed_structure?.sites[scene_idx]?.xyz
    return site_idx !== undefined && structure.sites[site_idx]
      ? { site_idx, anchor }
      : { site_idx: structure.sites[first_center] ? first_center : 0, anchor: undefined }
  })
  const center_label = $derived(
    `${structure.sites[center.site_idx].species[0].element}${center.site_idx + 1}`,
  )
  const shells = $derived(coordination_shells(graph, center.site_idx, DEPTH))
  const sequence = $derived(shell_sizes(shells))
  const rings = $derived(site_rings(graph, center.site_idx, ui.max_ring))
  const ring_sizes = $derived.by(() => {
    const counts = new Map<number, number>()
    for (const ring of rings)
      counts.set(ring.sites.length, (counts.get(ring.sites.length) ?? 0) + 1)
    return [...counts]
  })
  const overlay = $derived(
    ui.view === `shells`
      ? shell_overlay(structure, graph, shells, center.anchor)
      : ring_overlay(structure, center.site_idx, rings, center.anchor),
  )
  const n_atoms = $derived(ui.view === `shells` ? shells.offsets[shell + 1] : undefined)

  // Grow the shells one at a time, from the center out
  $effect(() => {
    if (!playing) return
    const timer = setInterval(() => (shell = shell >= DEPTH ? 0 : shell + 1), 600)
    return () => clearInterval(timer)
  })

  // === Whole structures ===
  // Quartz beside a close-packed, a body-centered and a simple cubic metal: four nets
  let selected_ids = $state([`mp-7000-optimade`, `Cu-FCC`, `Fe-BCC`, `Po-simple-cubic`])
  const selected_structures = $derived(labeled_structures(selected_ids))
  const whole_options = $derived({ contract_bridges: ui.whole_contract })
  let highlights = $state.raw<StructureSiteHighlight[]>([])
  const highlight_of = (struct: AnyStructure): number[] =>
    highlights.find((highlight) => highlight.structure === struct)?.site_indices ?? []

  // === URL ===
  // Every control and the clicked atom as query params, so a link reopens this view
  url_state(ui, {
    file: fixtures,
    view: views,
    max_ring: [3, 20, 1],
    whole_view: views,
    split: COORDINATION_SPLIT_MODES,
    depth: [1, 20, 1],
    whole_max_ring: [3, 12, 1],
    count: count_modes,
  })
  url_state(
    {
      strategy: {
        get: () => bonding.strategy,
        set: (value) => (scene_props.bonding_strategy = value),
      },
      // left as it is while the shells play
      shell: {
        get: () => (playing ? untrack(() => shell) : shell),
        set: (value) => (shell = value),
      },
      // the cell shown and the center atom by its number in the summary line, in that cell
      cell: { get: () => cell_type, set: (value) => (cell_type = value) },
      atom: { get: () => center.site_idx + 1, set: (value) => (first_center = value - 1) },
      structures: {
        get: () => selected_ids.join(`,`) || `none`,
        set: (value) => {
          const listed = [...new Set(value.split(`,`))].filter((id) => structure_map.has(id))
          if (listed.length > 0 || value === `none`) selected_ids = listed
        },
      },
    },
    {
      strategy: strategy_options,
      cell: new Set<CellType>([`original`, `conventional`, `primitive`]),
      shell: [0, DEPTH, 1],
      atom: [1, Infinity, 1],
    },
  )
</script>

<h1 id="coordination-shells-and-rings">Coordination Shells and Rings</h1>

<p class="demo-intro">
  Topology of the bond network. Coordination shells are the atoms at each bond distance from
  one atom, walked through the cell boundaries; their sizes are its coordination sequence,
  which names the net when every atom shares a common one. Rings are the closed bond paths with
  no shortcut. Contracting bridges replaces each two-bonded atom, such as the O of Si-O-Si, by
  a bond between its neighbors: that turns quartz into the Si net it is tabulated as.
</p>

<div class="bleed-1400">
  <h2 id="shells-and-rings-of-one-atom">Shells and Rings of One Atom</h2>
  <p>
    Click an atom to walk its shells outward bond by bond, or to see the rings through it. A
    pulsing halo marks that atom.
  </p>

  <div class="demo-controls">
    <div>
      <EnumSelect
        label="Structure"
        options={fixtures}
        bind:value={
          () => ui.file,
          (value) => {
            ui.file = value
            first_center = 0
          }
        }
      />
      <EnumSelect
        label="Strategy"
        options={strategy_options}
        bind:value={() => bonding.strategy, (value) => (scene_props.bonding_strategy = value)}
      />
      <EnumSelect label="Show" options={views} bind:value={ui.view} />
    </div>
    <div>
      <label>
        <input type="checkbox" bind:checked={ui.contract} /> Contract bridges
      </label>
      {#if ui.view === `shells`}
        <label>
          Shell:
          <input type="range" min="0" max={DEPTH} bind:value={shell} />
          <span class="demo-value" style="min-width: 2ch">{shell}</span>
        </label>
        <button onclick={() => (playing = !playing)}>{playing ? `Pause` : `Play`}</button>
      {:else}
        <label>
          Max ring size:
          <input type="range" min="3" max="20" bind:value={ui.max_ring} />
          <span class="demo-value" style="min-width: 2ch">{ui.max_ring}</span>
        </label>
      {/if}
    </div>
  </div>

  <p class="summary">
    {#if no_bonds && bonding.strategy === `pair_cutoffs`}
      No bonds: no neighbors lie within the pair cutoffs listed under Bonds in the viewer's
      controls (gear icon)
    {:else if no_bonds && bonding.strategy === `explicit_only`}
      No bonds: this file lists none
    {:else if sequence[0] === 0}
      {center_label} has no bonds in this net: click another atom
    {:else if ui.view === `shells`}
      Coordination sequence of {center_label}: {sequence.join(`, `)} (TD10
      {sequence.reduce((sum, size) => sum + size, 1)})
    {:else if rings.length}
      Rings through {center_label}:
      {#each ring_sizes as [size, count] (size)}
        <span style:color={ring_color(size)}>{count} × {size}-ring</span>
      {/each}
    {:else}
      No rings of up to {ui.max_ring} atoms through {center_label}
    {/if}
    · Net: <strong>{net ?? `not listed`}</strong>
  </p>

  <section class="demo-2col">
    <Structure
      bind:this={viewer}
      structure={input}
      bind:selected_sites={() => selected_sites, select}
      bind:measured_sites={() => [], () => {}}
      bind:scene_props
      bind:cell_type
      enable_measure_mode={false}
      allow_file_drop={false}
      style="height: 500px"
    >
      {#snippet scene_children({ site_radius })}
        <TopologyOverlay data={overlay} {structure} {site_radius} {n_atoms} />
      {/snippet}
    </Structure>
    <TopologyPlot
      kind={ui.view}
      structures={structure}
      {...bonding}
      depth={DEPTH}
      site_indices={[center.site_idx]}
      max_size={ui.max_ring}
      style="height: 500px"
      on_bar_change={(bar) => bar && ui.view === `shells` && (shell = bar.x)}
    />
  </section>

  <h2 id="whole-structures">Whole Structures</h2>
  <p>
    Sequences averaged over the atoms of each element or structure, and the rings of every
    size. Hover a bar to highlight the atoms it counts. Rings per atom compare cells of
    different size.
  </p>

  <div class="demo-controls">
    <div>
      <EnumSelect label="Show" options={views} bind:value={ui.whole_view} />
      <label>
        <input type="checkbox" bind:checked={ui.whole_contract} /> Contract bridges
      </label>
    </div>
    <div>
      {#if ui.whole_view === `shells`}
        <EnumSelect
          label="Split Mode"
          options={COORDINATION_SPLIT_MODES}
          bind:value={ui.split}
        />
        <label>
          Shells:
          <input type="range" min="1" max="20" bind:value={ui.depth} />
          <span class="demo-value" style="min-width: 2ch">{ui.depth}</span>
        </label>
      {:else}
        <EnumSelect label="Count" options={count_modes} bind:value={ui.count} />
        <label>
          Max ring size:
          <input type="range" min="3" max="12" bind:value={ui.whole_max_ring} />
          <span class="demo-value" style="min-width: 2ch">{ui.whole_max_ring}</span>
        </label>
      {/if}
    </div>
  </div>

  <StructurePicker bind:selected={selected_ids} />

  <LazyMount label="Whole Structures" class="demo-2col">
    <TopologyPlot
      kind={ui.whole_view}
      structures={selected_structures}
      {...whole_options}
      split_mode={ui.split}
      depth={ui.depth}
      max_size={ui.whole_max_ring}
      normalize={ui.count}
      style="height: 500px"
      on_sites_hover={(found) => (highlights = found ?? [])}
    />
    <StructureTiles struct_ids={selected_ids}>
      {#snippet tile(struct_obj)}
        <Structure
          structure={struct_obj}
          highlighted_sites={highlight_of(struct_obj)}
          scene_props={{ gizmo: false }}
          style="height: 245px"
          show_controls={{ hidden: [`info-pane`] }}
          enable_measure_mode={false}
        />
        <small>
          Net: {net_name(structure_bond_graph(struct_obj, whole_options)) ?? `not listed`}
        </small>
      {/snippet}
    </StructureTiles>
  </LazyMount>

  <h2 id="try-your-own-structure">Try Your Own Structure</h2>
  <FilePicker files={structure_files} show_category_filters style="margin-bottom: 1em" />
  <LazyMount label="Try Your Own Structure" class="demo-2col">
    <TopologyPlot structures={{}} style="height: 500px" />
    <TopologyPlot kind="rings" structures={{}} style="height: 500px" />
  </LazyMount>
</div>

<style>
  p {
    text-align: center;
  }
  /* Controls in two groups: a row too narrow for both breaks between them, leaving no
     control on a line of its own */
  .demo-controls > div {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    place-content: center;
    gap: 1ex 1em;
  }
  /* Plots as panels like the viewers beside them, so equal heights read as equal */
  .bleed-1400 {
    --barplot-bg: var(--scene-bg);
    --barplot-border-radius: var(--scene-border-radius);
  }
  .summary span + span::before {
    content: ', ';
    color: var(--text-color);
  }
  small {
    position: absolute;
    bottom: 3pt;
    left: 6pt;
  }
</style>
