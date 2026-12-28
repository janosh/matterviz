# Structure

```svelte example
<script lang="ts">
  import { browser } from '$app/env'
  import { Structure, type StructureHandlerData } from 'matterviz'
  import { molecule_files } from '#site/molecules.ts'
  import { MiddleEllipsis } from '#lib/layout/index.ts'
  import { decode_url_safe_base64 } from '#lib/utils.ts'
  import { loaded_fixture } from '#site/state.svelte.ts'
  import { url_state } from 'svelte-widgets/browser'
  import LazyMount from 'svelte-widgets/LazyMount.svelte'

  const default_filename = `Bi2Zr2O8-Fm3m.json`
  // The viewer's source and the fixture in ?file=: none for a dropped file or #structure= hash
  let source_filename = $state(default_filename)
  let fixture = $state<string | null>(default_filename)
  url_state({
    file: {
      get: () => fixture ?? default_filename,
      set: (file) => {
        if (file) [source_filename, fixture] = [file, file] // a bare ?file= keeps the default
      },
    },
  })
  let display_filename = $state(default_filename)
  // Inline structure data from URL hash (used by CLI-generated links)
  let hash_structure_string = $state<string>()

  const get_file_url = (filename: string): string =>
    molecule_files.find(({ name }) => name === filename)?.url ?? `/structures/${filename}`
  // structures.ts bundles and parses every fixture, which the viewer shouldn't wait for
  const load_file_picker = async () => {
    const [picker, { structure_files }] = await Promise.all([
      import('#lib/FilePicker.svelte'),
      import('#site/structures.ts'),
    ])
    return { ...picker, props: { files: [...structure_files, ...molecule_files] } }
  }

  $effect(() => {
    if (!browser) return
    // Support #structure=BASE64 for CLI-generated links.
    // Must use window.location.hash since SvelteKit's page.url.hash is always empty.
    const hash = window.location.hash
    if (hash.startsWith(`#structure=`)) {
      const raw = hash.slice(`#structure=`.length)
      const decoded = decode_url_safe_base64(raw)
      if (decoded !== undefined) {
        hash_structure_string = decoded
        display_filename = `CLI structure`
      } else {
        console.error(`Failed to decode base64 structure from URL hash`)
      }
    }
  })
</script>

<Structure
  source={
    hash_structure_string
      ? { data: hash_structure_string, filename: `string` }
      : get_file_url(source_filename)
  }
  on_file_load={(data: StructureHandlerData) => {
    display_filename = data.filename ?? source_filename
    fixture = hash_structure_string ? null : loaded_fixture(data)
    if (fixture) source_filename = fixture
  }}>
  <h3 class="demo-overlay-label" data-export-exclude>
    <MiddleEllipsis text={display_filename} />
  </h3>
</Structure>

<LazyMount
  label="Structure and molecule files"
  height="180px"
  load={load_file_picker}
  props={{ show_category_filters: true, style: `margin-block: 2em` }} />
```

Drop a multi-phase CIF here and use **CIF block** in the toolbar to switch structures. The viewer opens the first readable phase, skips metadata-only blocks and parses other phases on demand. To select a block in code, import `cif_blocks` and `parse_structure_file` from `matterviz/structure/parse` and pass the chosen block's `content` to `parse_structure_file`.

The viewer uses the CIF’s symmetry operations when present. If they’re missing, it expands the listed sites only when the crystal setting is unambiguous, the lattice agrees and the resulting counts match each element in the cell. Otherwise the listed sites stay loaded. Use **Preview expansion** to inspect a possible setting without changing the structure.

## Anatomy

`Structure` takes parsed data via `structure` or a URL or `{ data, filename }` via `source`, and delegates loading to `open_material()` and display to a headless `StructureSession`.

<details>
<summary>What the component owns</summary>

Acquisition, decompression, format detection, worker parsing, provenance, and disposal go through the same `open_material()` runtime used by other hosts.

The headless `StructureSession` (`session.svelte.ts`) owns the display pipeline (wrap → bonds → cell transform → supercell → element map → image atoms), selection, editing, undo/redo, and multi-pane camera bookkeeping; the component renders panes, toolbar, shortcuts, and the single or 2×2 viewport layout.

</details>

## Explicit Bond Orders

Explicit bond metadata on `structure.properties.bonds` sets the rendered order of matching proximity bonds and adds explicit-only bonds to the scene.

<details>
<summary>Editing bonds interactively</summary>

In **Edit Bonds** mode, **Add** is the safe default: click two atoms to add or restore a bond without risking accidental deletion. Switch to **Delete** to remove existing bonds by clicking them. Use the order selector for new bonds, or open a bond's context menu to update an existing bond order interactively.

</details>

```svelte example
<script lang="ts">
  import { Structure } from 'matterviz'
  import type { Molecule, StructureSettings } from 'matterviz'

  let scene_props = $state<StructureSettings>({
    camera_position: [0, 0, 12],
    show_site_labels: true,
    show_site_indices: true,
    bonding_options: { electroneg_ratio: { strength_threshold: 10 } },
  })

  const bond_order_playground: Molecule = {
    id: `explicit-bond-order-playground`,
    sites: [
      {
        species: [{ element: `C`, occu: 1 }],
        abc: [-2.4, 0, 0],
        xyz: [-2.4, 0, 0],
        label: `C1`,
        properties: {},
      },
      {
        species: [{ element: `C`, occu: 1 }],
        abc: [-1.2, 0, 0],
        xyz: [-1.2, 0, 0],
        label: `C2`,
        properties: {},
      },
      {
        species: [{ element: `O`, occu: 1 }],
        abc: [0, 0, 0],
        xyz: [0, 0, 0],
        label: `O1`,
        properties: {},
      },
      {
        species: [{ element: `N`, occu: 1 }],
        abc: [1.2, 0, 0],
        xyz: [1.2, 0, 0],
        label: `N1`,
        properties: {},
      },
      {
        species: [{ element: `C`, occu: 1 }],
        abc: [-1.2, 1.25, 0],
        xyz: [-1.2, 1.25, 0],
        label: `C3`,
        properties: {},
      },
    ],
    properties: {
      bonds: [
        { site_idx_1: 0, site_idx_2: 1, order: 1 },
        { site_idx_1: 1, site_idx_2: 2, order: 2 },
        { site_idx_1: 2, site_idx_2: 3, order: 3 },
        { site_idx_1: 1, site_idx_2: 4, order: `aromatic` },
      ],
    },
  }
</script>

<Structure
  structure={bond_order_playground}
  show_controls="always"
  bind:scene_props
  style="height: 520px" />
```

## Viewer features

For magnetic shielding and electric field gradients, see [site tensor ellipsoids](/structure/tensors). Supply a Cartesian matrix or convert principal values and axes with `tensor_from_pas`.

Features reachable from the controls pane and measurement menu that need no code.

<details>
<summary>Selective dynamics coloring</summary>

Pick **Selective Dynamics** under _Appearance → Atoms → Color by_ to color atoms by how constrained they are, from the per-axis `T`/`F` flags of a POSCAR `Selective dynamics` block. The flags are per-axis, so there are three real categories: `free` (`T T T`), `partially fixed` (e.g. `T T F`, an atom pinned out of plane but free to slide within it) and `fixed` (`F F F`). Sites that never declare the property read as `unknown`; anything declared that is not three booleans throws rather than being read as unconstrained. The mode is disabled for structures where no site declares the property.

Like the other property modes, this feeds the atom legend, so clicking a category hides those atoms. Handy for isolating the relaxing adlayer of a slab.

</details>

<details>
<summary>Color coding by site property</summary>

Pick **Site Property** under _Appearance → Atoms → Color by_ to map any per-atom scalar onto the color scale (OVITO's Color Coding). The **Property** dropdown lists the keys actually present on the current structure's sites: extXYZ writes every column its `Properties=` string declares (`charge`, `c_pe`, `velocities`, ...) and LAMMPS dumps write every column past the coordinates (`vx vy vz` as `velocity`, `fx fy fz` as `force`, `q` as `charge`, computes and variables under their dump names). Vec3 properties are colored by their magnitude, so `velocity` gives a speed map. Sites that don't declare the selected key stay gray and are left out of the min/max the color bar shows, and the mode is disabled entirely for structures with no numeric site properties.

`velocity`/`velocities` also count as site-vector keys, so a dump carrying `vx vy vz` gets a velocity arrow layer under _Appearance → Site vectors_ with no extra configuration, next to the usual force and magmom layers.

</details>

<details>
<summary>Dihedral (torsion) measurement</summary>

The measurement menu has a third mode next to Distance and Angle. Click exactly four atoms and the viewer draws the p1-p2-p3-p4 chain and labels the central bond with the **signed** torsion in (-180°, 180°]. The sign follows the IUPAC convention (viewed along p2→p3, positive means the front bond p2→p1 rotates clockwise to eclipse the rear bond p3→p4), so gauche+ and gauche- conformers, and a molecule versus its mirror image, are distinguishable.

Displacements are chained through the minimum image convention, so a torsion whose atoms straddle a cell boundary measures the real bonded geometry instead of the angle to a distant periodic image. Three collinear consecutive atoms leave the torsion undefined and report 0 rather than NaN.

</details>

<details>
<summary>Zone-axis camera</summary>

_Camera → View → Look down_ points the camera along a crystallographic direction while keeping the current viewing distance. Two index conventions are offered because they only coincide for cubic cells:

- **Zone axis [uvw]** is a direct-lattice direction, $u\mathbf{a} + v\mathbf{b} + w\mathbf{c}$.
- **Plane normal (hkl)** needs the reciprocal lattice, $h\mathbf{b}_1 + k\mathbf{b}_2 + l\mathbf{b}_3$.

For a triclinic cell the two can differ by tens of degrees for the same index triple. The control is disabled for molecules, which have no lattice. The flight reuses the same easing and pole handling as the orientation gizmo's axis handles.

</details>

## Comparing Two Structures

Pass a `reference_structure` alongside `structure` to overlay per-atom displacement arrows showing what a relaxation moved.

<details>
<summary>How displacements are computed</summary>

Displacements use the minimum image convention, so an atom that relaxed across a cell face draws a short arrow rather than one spanning the whole box. Sites pair up by index, so a mismatched atom count or a reordered species list fails loudly instead of reporting a confident RMSD for atoms that were never the same atom.

Arrow lengths are auto-scaled so the largest displacement spans a fixed fraction of the atom spacing. The controls pane reports the RMSD and largest displacement. Bind the component with `bind:this={viewer}` to read `viewer.analysis.displacement_rmsd`, alongside the displayed structure, symmetry dataset and mapped Wyckoff rows.

</details>

```svelte example
<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import type { AnyStructure } from 'matterviz'
  import type { Vec3 } from 'matterviz/math'
  import { Structure } from 'matterviz'
  import { structures } from '#site/structures.ts'

  const relaxed = structures.find(
    (struct) => `lattice` in struct && struct.sites.length > 3 && struct.sites.length < 30,
  ) as AnyStructure | undefined

  // Stand-in for an unrelaxed input geometry: a smooth per-atom offset, deliberately large
  // enough that some atoms end up on the far side of a cell face.
  const unrelaxed: AnyStructure | undefined = relaxed && {
    ...relaxed,
    sites: relaxed.sites.map((site, site_idx) => ({
      ...site,
      xyz: site.xyz.map(
        (coord, axis) => coord + 0.35 * Math.sin(1.7 * site_idx + 2.1 * axis),
      ) as Vec3,
    })),
  }

  let viewer = $state<ReturnType<typeof Structure>>()
  const displacement_rmsd = $derived(viewer?.analysis.displacement_rmsd)
</script>

{#if relaxed && unrelaxed}
  <p>
    RMSD vs reference:
    <strong>
      {displacement_rmsd === undefined ? `-` : format_num(displacement_rmsd, `.4~f`)} Å
    </strong>
  </p>
  <Structure
    structure={relaxed}
    reference_structure={unrelaxed}
    bind:this={viewer}
    show_controls="always"
    style="height: 500px" />
{/if}
```

## Different Crystal Systems

```svelte example
<script lang="ts">
  import { CRYSTAL_SYSTEMS, Structure } from 'matterviz'
  import { structures } from '#site/structures.ts'
</script>

<ul class="crystal-systems">
  {#each
    structures.filter((struct) =>
      CRYSTAL_SYSTEMS.some((system) => struct.id.includes(system)),
    ) as structure (structure.id)
  }
    {const mp_id = $derived(structure.id.split(`-`).slice(0, 2).join(`-`))}
    {const href = $derived(`https://materialsproject.org/materials/${mp_id}`)}
    {const crystal_system = $derived(structure.id.split(`-`).at(-1) || 'unknown')}
    <li>
      <h3><a {href}>{mp_id}</a> <small>{crystal_system}</small></h3>
      <Structure {structure} />
    </li>
  {/each}
</ul>

<style>
  ul.crystal-systems {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(500px, 100%), 1fr));
    gap: 1.5em;
    list-style: none;
    padding: 0;
    text-align: center;
    width: 95vw;
    margin: 2em calc(50cqw - 47.5vw);
  }
  ul.crystal-systems h3 {
    margin: 0.5em auto;
    font-size: 1.1em;
    display: flex;
    place-items: center;
    place-content: center;
  }
  ul.crystal-systems small {
    margin: 0 0 0 0.5em;
    font-weight: lighter;
    color: var(--text-color-muted);
  }
</style>
```

## Load Structure from String

Load structures from text with `Structure source={{ data: text, filename }}` (CIF, POSCAR, XYZ, JSON, …).

```svelte example
<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import { FilePicker, Structure } from 'matterviz'
  import { url_selection } from '#site/state.svelte.ts'
  import c2ho_scientific_notation_xyz from '#site/molecules/C2HO-scientific-notation.xyz?raw'
  import c5_extra_data_xyz from '#site/molecules/C5-extra-data.xyz?raw'
  import cyclohexane from '#site/molecules/cyclohexane.xyz?raw'
  import aviary_CuF3K_triolith from '#site/structures/aviary-CuF3K-triolith.poscar?raw'
  import ba_ti_o3_tetragonal from '#site/structures/BaTiO3-tetragonal.poscar?raw'
  import mof_issue_127 from '#site/structures/mof-issue-127.cif?raw'
  import na_cl_cubic from '#site/structures/NaCl-cubic.poscar?raw'
  import ru_p_complex_cif from '#site/structures/P24Ru4H252C296S24N16.cif?raw'
  import pf_sd_1601634_cif from '#site/structures/PF-sd-1601634.cif?raw'
  import extended_xyz_quartz from '#site/structures/quartz.extxyz?raw'
  import scientific_notation_poscar from '#site/structures/scientific-notation.poscar?raw'
  import selective_dynamics from '#site/structures/selective-dynamics.poscar?raw'
  import tio2_cif from '#site/structures/TiO2.cif?raw'
  import vasp4_format from '#site/structures/vasp4-format.poscar?raw'

  const structure_files = [
    { name: `MOF`, type: `cif`, content: mof_issue_127 },
    { name: `Ru Complex`, type: `cif`, content: ru_p_complex_cif },
    { name: `PF Structure`, type: `cif`, content: pf_sd_1601634_cif },
    { name: `Cyclohexane`, type: `xyz`, content: cyclohexane },
    { name: `C2HO`, type: `xyz`, content: c2ho_scientific_notation_xyz },
    { name: `C5`, type: `xyz`, content: c5_extra_data_xyz },
    { name: `CuF3K`, type: `poscar`, content: aviary_CuF3K_triolith },
    { name: `BaTiO3`, type: `poscar`, content: ba_ti_o3_tetragonal },
    { name: `NaCl`, type: `poscar`, content: na_cl_cubic },
    { name: `Quartz`, type: `extxyz`, content: extended_xyz_quartz },
    { name: `Scientific Notation`, type: `poscar`, content: scientific_notation_poscar },
    { name: `Selective Dynamics`, type: `poscar`, content: selective_dynamics },
    { name: `TiO2`, type: `cif`, content: tio2_cif },
    { name: `VASP4 Format`, type: `poscar`, content: vasp4_format },
  ]

  const names = structure_files.map(({ name }) => name)
  const selected = url_selection(`example`, names)
  const selected_file = $derived(structure_files.find(({ name }) => name === selected.value))
  let parsed_structure = $state(undefined)
</script>

<FilePicker
  files={structure_files.map(({ name, type }) => ({ name, label: name, type, url: `` }))}
  active_files={[selected_file.name]}
  on_click={({ name }) => (selected.value = name)}
  style="margin-block: 1em 0.5em" />
<p>
  Parsed <strong>{parsed_structure?.sites?.length || 0}</strong> atoms from
  {format_num(selected_file.content.length)}B of {selected_file.type.toUpperCase()}
</p>

<Structure
  source={{
    data: selected_file.content,
    filename: `${selected_file.name}.${selected_file.type}`,
  }}
  bind:structure={parsed_structure} />
```

## Host prediction tools

The [runnable host-tool example](/structure/host-tool) demonstrates transient scalar colors, dipole arrows, density, a host-owned trajectory, scoped asynchronous runs and prediction export through the public package API.
