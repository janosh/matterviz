<script lang="ts">
  import LazyMount from 'svelte-widgets/LazyMount.svelte'
  import FilePicker from '#lib/FilePicker.svelte'
  import { url_selection } from '#site/state.svelte.ts'
  import { trajectory_files } from '#site/trajectories.ts'
  import {
    LOCAL_ORDER_COLORINGS,
    type LocalOrderColoring,
    Trajectory,
    trajectory_from_frames,
    type TrajHandlerData,
  } from 'matterviz/trajectory'
  import { synthetic_coexistence_frames } from '#site/coexistence.ts'

  let active_file = $state(``) // last trajectory a viewer loaded (example or dropped file)
  let visible_props_cantor_qha = $state<string[] | undefined>(undefined)
  const handle_file_load = ({ source_filename }: TrajHandlerData): void => {
    if (source_filename) active_file = source_filename
  }

  const viewer_style = `max-height: 700px; --traj-border-radius: 6pt; --traj-overflow: clip; --sequence-controls-border-radius: 0`
  // The sample LAMMPS dumps in the picker name atoms by bare integer type, which the parser
  // would otherwise read as atomic numbers (H, He) with a warning. Only the LAMMPS parser
  // reads this mapping, so it goes to the empty drop target meant for those dumps, not to
  // the HDF5 / XDATCAR / extXYZ viewers
  const lammps_loading_options = { atom_type_mapping: { 1: `Cu`, 2: `Zr` } } as const
  const diff_reference = url_selection(`diff`, [`first`, `previous`, `off`] as const)
  // Built on first mount: 1728 atoms x 60 frames of clearly synthetic data (see coexistence.ts)
  let coexistence_run: ReturnType<typeof trajectory_from_frames> | undefined
  const get_coexistence_run = () =>
    (coexistence_run ??= trajectory_from_frames(
      synthetic_coexistence_frames({ reps: [6, 6, 12], n_frames: 60 }),
      { time_step: { value: 0.002, unit: `ps` } },
    ))
  let local_order = $state<LocalOrderColoring>(`solid`)
  const traj_pair = [
    [`Gold cluster trajectory`, `flame-gold-cluster-55-atoms.h5`],
    [`VASP trajectory`, `vasp-XDATCAR-traj.gz`],
  ] as const
</script>

<h1 id="trajectory">Trajectory</h1>

<p>
  <code>Trajectory</code> accepts a URL, <code>File</code> or
  <code>{'{ data, filename }'}</code> through <code>source</code>, handles drops and HDF5 group
  selection, and disposes runs it opens. Pass a <code>TrajectoryRun</code> through
  <code>trajectory</code> to manage loading and disposal yourself.
</p>

<details>
  <summary>What the analysis panes compute</summary>
  <p>
    <strong>MSD / diffusion</strong> (the orbit icon) averages |r(t₀+Δt) − r(t₀)|² over all
    atoms and time origins after unwrapping across periodic boundaries (LAMMPS
    <code>xu/yu/zu</code>
    coordinates are taken as already unwrapped), decomposes by element and fits
    <code>D = slope / 2d</code> over an adjustable lag window; the lag axis is in frames unless
    the file records a timestep or you enter one. Analyses use the selected frame window
    (zero-based start, exclusive end), including indexed trajectories. Time-window controls
    appear when every frame has a known, increasing physical time.
    <strong>VACF / vibrational DOS</strong> shares those controls. <strong>RDF</strong> averages
    every element pair's g(r) over a capped sample of frames, each normalised by its own cell volume
    (so NPT runs work), and reads the first-shell position and coordination numbers off each curve.
    Analysis tables export curves as CSV; RDF also exports JSON with shell summaries, coordination
    numbers, source metadata, sampled frames, units, cutoff and binning. The info pane reports mean
    ± σ, range and least-squares drift for up to eight prioritised properties so equilibration can
    be judged at a glance.
  </p>
</details>

<div class="full-bleed traj-pair">
  {#each traj_pair as [label, filename] (filename)}
    <LazyMount {label} height="600px">
      <Trajectory
        source="/trajectories/{filename}"
        style={viewer_style}
        on_file_load={handle_file_load}
      />
    </LazyMount>
  {/each}
</div>

<h2 id="displacements">Displacements against a reference frame</h2>
<p>
  <code>bind:diff_reference</code> (or <em>Compare with</em> in the structure settings) diffs
  each frame of this gold-cluster relaxation against the first or the previous frame: faint
  ghosts and arrows mark where atoms came from, atoms are colored by |Δr| and
  <em>RMSD vs frame 1</em>
  joins the plot. Rigid drift is removed by default: the mean shift, plus the best-fit rotation for
  a non-periodic cluster like this one.
</p>
<LazyMount label="Gold cluster displacements" height="600px" class="full-bleed">
  <Trajectory
    source="/trajectories/flame-gold-cluster-55-atoms.h5"
    bind:diff_reference={
      () => diff_reference.value, (value) => (diff_reference.value = value ?? `off`)
    }
    visible_properties={[`rmsd`]}
    style={viewer_style}
    on_file_load={handle_file_load}
  />
</LazyMount>

<h2 id="solid-liquid-coexistence">Solid-liquid coexistence (synthetic data)</h2>
<p>
  <code>local_order</code> (or <em>Local order</em> in the structure settings) colors every
  atom by its Lechner-Dellago averaged Steinhardt <code>q̄l</code> or by the ten Wolde-Frenkel
  solid/liquid label (solid when most of its neighbors' normalized <code>ql</code> vectors
  overlap its own by more than 0.7), computed per frame in a worker with one neighbor radius,
  bond count and degree for the whole run (frame 1's first g(r) minimum, a majority of its
  median shell, and l = 3 for tetrahedral shells such as diamond, l = 4 for open shells of at
  most 6 neighbors such as simple cubic and rock salt, else l = 6, unless set). A sampled sweep
  adds the <em>solid fraction</em>
  to the plot beside the temperature, and the settings report the temperature plateau (mean and standard
  deviation σ over the final 25% of frames), which in an NPH coexistence run estimates the model's
  melting point as long as both phases survive (a warning says when one did not). Click the plot
  to seek.
  <strong>This trajectory is synthetic, not MD:</strong> an fcc Cu slab whose upper part is randomly
  displaced by ±0.45 d, with an interface that recedes as T relaxes onto 1358 K.
</p>
<label>
  Color atoms by
  <select bind:value={local_order}>
    {#each Object.entries(LOCAL_ORDER_COLORINGS) as [value, label] (value)}
      <option {value}>{label}</option>
    {/each}
  </select>
</label>
<LazyMount label="Synthetic solid-liquid coexistence" height="600px" class="full-bleed">
  <Trajectory
    trajectory={get_coexistence_run()}
    bind:local_order
    visible_properties={[`temperature`, `solid_fraction`]}
    style={viewer_style}
  />
</LazyMount>

<h2 id="bindable-visible_properties">Bindable <code>visible_properties</code></h2>
<p>Legend toggles update the bound list of displayed trajectory properties.</p>
<strong class="bound-props">
  bind:visible_properties = {JSON.stringify(visible_props_cantor_qha)}
</strong>
<LazyMount
  label="Bindable visible_properties"
  height="600px"
  class="full-bleed"
  style="margin-top: 1em"
>
  <Trajectory
    source="/trajectories/Cr0.25Fe0.25Co0.25Ni0.25-mace-omat-qha.xyz.gz"
    bind:visible_properties={visible_props_cantor_qha}
    style={viewer_style}
    on_file_load={handle_file_load}
  />
</LazyMount>
<LazyMount
  label="Growing silver cluster trajectory"
  height="600px"
  class="full-bleed"
  style="margin-top: 5em"
>
  <Trajectory
    source="/trajectories/ase-images-Ag-0-to-97.xyz.gz"
    style={viewer_style}
    on_file_load={handle_file_load}
  />
</LazyMount>
<LazyMount label="Load a trajectory" height="600px" class="full-bleed" style="margin-top: 5em">
  <Trajectory
    style={viewer_style}
    on_file_load={handle_file_load}
    loading_options={lammps_loading_options}
  />
</LazyMount>

<p class="demo-note">Drag any of these trajectory files onto a viewer above to load them:</p>

<FilePicker
  files={trajectory_files}
  active_files={[active_file]}
  show_category_filters={false}
/>

<style>
  .bound-props {
    display: block;
    margin: 1em auto;
    padding: 1em;
    background: var(--surface-bg-hover);
    border-radius: var(--border-radius);
    font-family: var(--font-mono);
    font-size: 0.9em;
  }
  .traj-pair {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 560px), 1fr));
    gap: 1em;
    margin-top: 5em;
  }
</style>
