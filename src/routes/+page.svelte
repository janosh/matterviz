<script lang="ts">
  import LazyMount from 'svelte-widgets/LazyMount.svelte'
  import MultiValueHeatmapDemo from '#site/MultiValueHeatmapDemo.svelte'
  import type { StructureHandlerData } from '#lib/structure/index.ts'
  import type { TrajHandlerData } from '#lib/trajectory/index.ts'
  import { trajectory_files } from '#site/trajectories.ts'
  import CopyButton from 'svelte-widgets/CopyButton.svelte'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { NPM, OpenVSX, Python, VSCode } from 'svelte-widgets/icons'
  import { tooltip } from 'svelte-widgets/attachments'

  const default_trajectory_file = `Cr0.25Fe0.25Co0.25Ni0.25-mace-omat-qha.xyz.gz`
  // Track the currently loaded trajectory separately from the fixed initial data URL.
  let active_trajectory_file = $state(default_trajectory_file)
  const structure_pair = [`Li4Fe3Mn1(PO4)4.cif`, `mp-756175.json`]
  // the shown names follow files dropped onto the viewers
  let structure_filenames = $state([...structure_pair])
  const vscode_ext_url = `https://marketplace.visualstudio.com/items?itemName=Janosh.matterviz`
  const open_vsx_ext_url = `https://open-vsx.org/extension/janosh/matterviz`

  const load_structure_picker = async () => {
    const [{ default: FilePicker }, { structure_files }, { molecule_files }] =
      await Promise.all([
        import('#lib/FilePicker.svelte'),
        import('#site/structures.ts'),
        import('#site/molecules.ts'),
      ])
    return {
      default: FilePicker,
      props: {
        files: [...structure_files, ...molecule_files],
        show_category_filters: true,
        style: `margin: 2em auto`,
      },
    }
  }
</script>

<h1 id="matterviz" style="font-size: clamp(20pt, 5.5vw, 42pt)">MatterViz</h1>

<p>
  <code>matterviz</code> is a toolkit for building interactive web UIs for materials science:
  3d crystal structures (and molecules), periodic tables, MD/relaxation trajectories, phase
  diagrams, heatmaps, scatter plots, etc. Check out the examples in the navigation bar above.
</p>

<h2 id="installation" style="margin-block: 1em">Installation</h2>
<p class="install">
  <span>
    {#each
      [
        [`VSCode`, vscode_ext_url, VSCode],
        [`Open VSX`, open_vsx_ext_url, OpenVSX],
      ] as const as [ext_name, ext_url, icon] (ext_name)
    }
      {#if ext_name !== `VSCode`}/{/if}
      <a
        href={ext_url}
        title="Install the MatterViz extension to view structure and trajectory files in your editor."
        {@attach tooltip()}
        target="_blank"
        rel="noopener noreferrer">
        <Icon {icon} />
        {ext_name}
      </a>
    {/each}
    extension,
  </span>

  <span>
    <code
      {@attach tooltip()}
      title="Notebook widgets for Jupyter, marimo and VS Code."
      style="display: inline-flex; gap: 4pt; line-height: 1.3">
      <a href="/guides/notebooks">
        <Icon icon={Python} />
      </a>
      pip install matterviz
      <CopyButton content="pip install matterviz" style="background: transparent" />
    </code>
  </span>

  or

  <span>
    <code
      {@attach tooltip()}
      title="For use in JavaScript/TypeScript/NodeJS."
      style="display: inline-flex; gap: 4pt; line-height: 1.3">
      <a href="https://www.npmjs.com/package/matterviz">
        <Icon icon={NPM} />
      </a>
      npm install matterviz
      <CopyButton content="npm install matterviz" style="background: transparent" />
    </code>
  </span>
</p>

<h2 id="structure-viewer"><a href="/structure">Structure Viewer</a></h2>

<div class="full-bleed structure-pair">
  {#each structure_pair as file_name, idx (file_name)}
    <div>
      <h3>
        {structure_filenames[idx]}
      </h3>
      <LazyMount
        label="Structure viewer: {structure_filenames[idx]}"
        load={() => import('#lib/structure/Structure.svelte')}
        props={{
          source: `/structures/${file_name}`,
          on_file_load: (data: StructureHandlerData) => {
            if (data.filename) structure_filenames[idx] = data.filename
          },
        }} />
    </div>
  {/each}
</div>

<h3 id="try-dragging-files-onto-the-structure-viewers">
  Try dragging files onto the structure viewers
</h3>

<p>
  Pick one of the example files below, or drag a local structure file onto a viewer:
  <code>.xyz</code>/<code>EXTXYZ</code>, <code>POSCAR</code>, <code>.cif</code>,
  <code>.yaml</code>, <code>OPTIMADE&nbsp;JSON</code>, or <code>pymatgen&nbsp;JSON</code>.
  Compressed variants (e.g.&nbsp;<code>.gz</code>, <code>.bz2</code>) are supported as well.
</p>

<LazyMount
  label="Structure example files"
  height="180px"
  load={load_structure_picker}
  props={{}} />

<p>
  The 3d structure viewer is built on the declarative
  <a href="https://threejs.org">three.js</a> wrapper
  <a href="https://threlte.xyz"><code>threlte</code></a>. It gets Svelte-compiled for better
  performance, is split up into <code>Bond</code>, <code>Lattice</code>,
  <code>Scene</code>
  and atom components for easy extensibility. You can pass various click, drag and touch event
  handlers for rich interactivity as well as inject custom HTML into tooltips using child
  components. These show <a href="https://materialsproject.org">Materials Project</a> structure
  for <a href="https://materialsproject.org/materials/mp-756175">mp-756175</a> and a lithium
  iron manganese phosphate structure from a CIF file.
</p>

<h2 id="notebooks"><a href="/guides/notebooks">Jupyter and marimo</a></h2>

<p>
  MatterViz's viewers and plots are also notebook widgets via <code>matterviz</code>. Pass them
  pymatgen, ASE or phonopy objects and pandas DataFrames, then rotate, scrub and hover right in
  Jupyter, marimo or VS Code notebooks (<a href="/guides/notebooks">guide</a>).
</p>

<!-- one portrait screenshot of two stacked cells, shown as its top and bottom half -->
<div class="notebooks bleed-1400">
  <img
    src="/screenshots/marimo-widgets.webp"
    alt="marimo notebook rendering a pymatgen Structure as a MatterViz widget"
    loading="lazy" />
  <img
    src="/screenshots/marimo-widgets.webp"
    alt="marimo notebook rendering an ASE trajectory as a MatterViz widget"
    loading="lazy" />
</div>

<h2 id="trajectory-viewer"><a href="/trajectory">Trajectory Viewer</a></h2>

<LazyMount
  label="Trajectory viewer"
  load={() => import('#lib/trajectory/Trajectory.svelte')}
  class="full-bleed"
  props={{
    source: `/trajectories/${default_trajectory_file}`,
    style: `max-height: 700px`,
    on_file_load: ({ source_filename }: TrajHandlerData) => {
      if (source_filename) active_trajectory_file = source_filename
    },
  }} />

<p class="note">Drag any of these trajectory files onto a viewer above to load them:</p>

<LazyMount
  label="Trajectory example files"
  height="120px"
  load={() => import('#lib/FilePicker.svelte')}
  props={{ files: trajectory_files, active_files: [active_trajectory_file] }} />

<h2 id="periodic-table"><a href="/periodic-table">Periodic Table</a></h2>

<LazyMount
  label="Periodic table"
  load={() => import('#site/PeriodicTableDemo.svelte')}
  props={{}} />

<h2 id="phonon-spectra-brillouin-zone-bands-dos">
  <a href="/spectral/brillouin-bands-dos">Phonon Spectra: Brillouin Zone · Bands · DOS</a>
</h2>

<p>
  Compare phonon dispersions from DFT (PBE) against the M3GNet, CHGNet and MACE
  machine-learning interatomic potentials, with a synced 3d Brillouin zone, band structure and
  density of states. Pick a material below to switch systems.
</p>

<LazyMount
  label="Phonon spectra"
  height="560px"
  load={() => import('#site/PhononSpectraDemo.svelte')}
  props={{ class: `full-bleed`, style: `min-height: 480px; margin-block: 1em` }} />

<h2 id="fermi-surface"><a href="/spectral/fermi-surface">Fermi Surface</a></h2>

<p>
  Render Fermi surfaces from XCrySDen (<code>.bxsf</code>), FermiSurfer (<code>.frmsf</code>)
  and IFermi JSON via marching cubes, colored by band, Fermi velocity or orbital character.
  Pick an example below or drag your own file onto the viewer.
</p>

<LazyMount
  label="Fermi surface"
  height="600px"
  load={() => import('#site/FermiSurfaceDemo.svelte')}
  props={{ class: `bleed-1400` }} />

<h2 id="convex-hull"><a href="/convex-hull">Convex Hull</a></h2>

<p>
  Interactive 3d convex hulls of real Materials Project systems, showing a ternary subset
  (triangle) alongside the full quaternary (tetrahedron): orbit the phase simplex, hover
  entries for formation energy and energy above hull, and toggle stable/unstable phases. Pick a
  chemical system below to switch.
</p>

<LazyMount
  label="Convex hull"
  height="600px"
  load={() => import('#site/ConvexHullDemo.svelte')}
  props={{ class: `full-bleed` }} />

<MultiValueHeatmapDemo />

<style>
  /* the intro's one short code word leaves no wide gaps (see app.css) */
  @media (max-width: 600px) {
    :global(main) > p:first-of-type {
      text-align: justify;
    }
  }
  h2 {
    margin-top: 3em;
  }
  p.install {
    display: flex;
    gap: 1em;
    place-content: center;
    margin: 1em;
    font-size: clamp(1em, 2vw, 1.2em);
    place-items: center;
    flex-wrap: wrap;
  }
  p.install :is(span, span a) {
    display: inline-flex;
    gap: 6pt;
    place-items: center;
  }
  /* side by side until a viewer would drop below its 300px minimum width */
  .structure-pair {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
    gap: 2em;
    h3 {
      margin: 0 0 1ex;
      text-align: center;
    }
  }
  .notebooks {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
    gap: 2em;
    margin-block: 2em;
    img {
      width: 100%;
      aspect-ratio: 1200 / 888;
      object-fit: cover;
      object-position: top;
      border-radius: 6pt;
      box-shadow: 0 2px 12px rgb(0 0 0 / 0.25);
      &:last-child {
        object-position: bottom;
      }
    }
  }
  p.note {
    margin: 2em auto;
    text-align: center;
  }
</style>
