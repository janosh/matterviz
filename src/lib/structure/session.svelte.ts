// Headless viewer state over a borrowed structure: the display pipeline (normalize → bonds →
// cell transform → supercell → element map + image atoms), site selection validated against
// what is on screen, edit-atoms and edit-bonds state with undo/redo, and the multi-pane camera
// bookkeeping. No DOM, so it is unit-testable on its own; Structure.svelte renders what it
// exposes and StructureViewport binds the scene to it.
import { format_num } from 'svelte-widgets/format'
import type { ElementSymbol } from '#lib/element/index.ts'
import { coerce_elem_symbol } from '#lib/element/helpers.ts'
import { plural } from '#lib/labels.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import {
  add,
  create_cart_to_frac,
  create_frac_to_cart,
  IDENTITY_3X3,
  subtract,
} from '#lib/math.ts'
import type { CellType, SymmetryDataset, WyckoffPos } from '#lib/symmetry/index.ts'
import {
  map_wyckoff_to_all_atoms,
  wyckoff_positions_from_moyo,
} from '#lib/symmetry/wyckoff.ts'
import { transform_cell } from '#lib/symmetry/analyze.ts'
import { plain_copy, same_while_equal, to_error } from 'svelte-widgets/utils'
import { untrack } from 'svelte'
import { SvelteMap, SvelteSet } from 'svelte/reactivity'
import type { AtomColorConfig, AtomPropertyColors } from './atom-properties.ts'
import { get_property_colors } from './atom-properties.ts'
import type { BondingOptions, BondingStrategy } from './bonding.ts'
import {
  cache_prepared_bonds,
  get_bond_data,
  merge_bond_edits,
  remap_bonds_after_deletion,
  shift_bonds_for_moved_sites,
} from './bonding.ts'
import type {
  AnyStructure,
  BondEditMode,
  BondOrder,
  Crystal,
  MeasureMode,
  Site,
  StructureBond,
} from './index.ts'
import { order_disordered_structure } from './order-disorder.ts'
import { normalize_fractional_coords } from './parse.ts'
import { apply_tool_geometry } from './prediction.ts'
import type { StructureToolGeometry, StructureToolPrediction } from './prediction.ts'
import { capitalize_symbol } from './parsers/shared.ts'
import {
  carry_bonds_across_frame,
  get_pbc_image_sites,
  site_token,
  unwrap_molecules,
  wrap_to_unit_cell,
} from './pbc.ts'
import type { ImageAtomOptions } from './pbc.ts'
import {
  get_image_source_idx,
  get_orig_site_idx,
  is_image_site,
  merge_site_properties,
  numeric_sites,
  snapshot_topologies,
  site_count,
} from './site.ts'
import { make_supercell, parse_supercell_matrix } from './supercell.ts'
import { is_crystal } from './validation.ts'

// State the component owns as (bindable) props, read and written through these accessors so
// a caller-bound prop and the session never hold two copies
export interface StructureSessionInputs {
  structure: () => AnyStructure | undefined
  site_properties?: () => Record<string, unknown>[] | undefined
  // Host geometry (e.g. a relaxation step) for the input sites: moves the drawn atoms and cell
  // while edits, exports, selections and tool_input keep addressing the input
  geometry?: () => StructureToolGeometry | undefined
  set_structure: (value: AnyStructure | undefined) => void
  bonds: () => StructureBond[] | undefined
  set_bonds: (value: StructureBond[] | undefined) => void
  // Stable identity for coordinate-only updates (trajectory frames)
  series_key: () => unknown
  selected_sites: () => number[]
  set_selected_sites: (value: number[]) => void
  measured_sites: () => number[]
  set_measured_sites: (value: number[]) => void
  highlighted_sites: () => number[]
  set_highlighted_sites: (value: number[]) => void
  hovered_site_idx: () => number | null
  set_hovered_site_idx: (value: number | null) => void
  measure_mode: () => MeasureMode
  set_measure_mode: (value: MeasureMode) => void
  bond_edit_mode: () => BondEditMode
  set_bond_edit_mode: (value: BondEditMode) => void
  bond_edit_order: () => BondOrder
  set_bond_edit_order: (value: BondOrder) => void
  supercell_scaling: () => string
  apply_supercell_scaling: () => boolean
  show_image_atoms: () => boolean
  // Reassemble bonded fragments torn across cell faces (unwrap_molecules) before adding images
  keep_molecules_whole: () => boolean
  // The renderer's own polyhedra and bonding settings, so completion adds what it draws
  image_atom_options: () => ImageAtomOptions
  cell_type: () => CellType
  set_cell_type: (value: CellType) => void
  sym_data: () => SymmetryDataset | null
  // Atom coloring inputs; property colors are derived once here for the scene and the legend
  atom_color_config: () => AtomColorConfig
  bonding_strategy: () => BondingStrategy
  // the options for bonding_strategy (strategy_bonding_options of the viewer's settings)
  bonding_options: () => BondingOptions
  // Transient user-facing notices ("Deleted 2 sites", supercell failures)
  on_notice?: (message: string) => void
  // The host tool's result on the current input: an undo or redo that leaves the input keeps
  // it in the snapshot, and stepping back to that snapshot hands it to restore_tool_prediction
  tool_prediction?: () => StructureToolPrediction | null
  restore_tool_prediction?: (prediction: StructureToolPrediction) => void
}

// `prediction`: the host tool's result on this structure when an undo or redo left it. An
// edit's own snapshot keeps none, so undoing an edit (a replaced input included) clears the
// result while redoing it back restores it.
type EditSnapshot = {
  structure: AnyStructure
  bonds: StructureBond[] | undefined
  // whether `bonds` was the session's own set (a caller's set stays the caller's on undo)
  own: boolean
  prediction?: StructureToolPrediction
}
type BondEditSnapshot = {
  added_bonds: StructureBond[]
  removed_bonds: StructureBond[]
  bond_order_overrides: StructureBond[]
  bond_edit_mode: BondEditMode
  bond_edit_order: BondOrder
}
type SupercellJob = { base: Crystal; scaling: string }
type SupercellBuild = { structure: AnyStructure | undefined; applied: boolean; error?: string }

export const MAX_HISTORY = 20

// Normalize "fe" → "Fe"; null for unknown symbols
const normalize_element = (input: string): ElementSymbol | null =>
  coerce_elem_symbol(capitalize_symbol(input)) ?? null
// Pure, so it can run inside a derived
const build_supercell = (base: Crystal, scaling: string): SupercellBuild => {
  try {
    return { structure: make_supercell(base, scaling), applied: true }
  } catch (error) {
    console.error(`Failed to create supercell:`, error)
    return { structure: base, applied: false, error: to_error(error).message }
  }
}

// Undo/redo stacks, replaced rather than mutated. $state.raw: entries hold whole structures
// and deep-proxying them would route every restored site read through proxy traps.
class History<Entry> {
  undo_stack = $state.raw<Entry[]>([])
  redo_stack = $state.raw<Entry[]>([])
  // Record an edit: push onto undo (capped at MAX_HISTORY entries) and invalidate redo
  push(entry: Entry): void {
    const kept = this.undo_stack.slice(Math.max(0, this.undo_stack.length - MAX_HISTORY + 1))
    this.undo_stack = [...kept, entry]
    this.redo_stack = []
  }
  // Restore the top of `direction`'s stack, moving `current()` (read lazily, snapshots are
  // expensive) to the opposite one; undefined when there is nothing to step to
  step(direction: `undo` | `redo`, current: () => Entry): Entry | undefined {
    const undo = direction === `undo`
    const source = undo ? this.undo_stack : this.redo_stack
    const restored = source.at(-1)
    if (restored === undefined) return undefined
    const remaining = source.slice(0, -1)
    const opposite = [...(undo ? this.redo_stack : this.undo_stack), current()]
    ;[this.undo_stack, this.redo_stack] = undo ? [remaining, opposite] : [opposite, remaining]
    return restored
  }
  clear(): void {
    if (this.undo_stack.length > 0 || this.redo_stack.length > 0) {
      ;[this.undo_stack, this.redo_stack] = [[], []]
    }
  }
}

type SiteTopology = Pick<Site, `label` | `species`>

// Whether two site lists describe the same atoms in the same order. Plain loops, no
// closures: this runs over every site of every trajectory frame
function same_topology(
  sites: readonly SiteTopology[],
  last: readonly SiteTopology[],
): boolean {
  if (sites.length !== last.length) return false
  for (let idx = 0; idx < sites.length; idx++) {
    const { label, species } = sites[idx]
    const previous = last[idx]
    if (label !== previous.label) return false
    if (species.length !== previous.species.length) return false
    for (let entry_idx = 0; entry_idx < species.length; entry_idx++) {
      const entry = species[entry_idx]
      const previous_entry = previous.species[entry_idx]
      if (
        entry.element !== previous_entry.element ||
        entry.occu !== previous_entry.occu ||
        entry.oxidation_state !== previous_entry.oxidation_state
      )
        return false
    }
  }
  return true
}

// Whether a cell transform left the cell as it was: same site count and lattice to 1e-6 Å
// (moyo rebuilds the basis in floating point, so exact equality would miss it)
const same_cell = (transformed: AnyStructure, raw: AnyStructure): boolean => {
  if (transformed.sites.length !== raw.sites.length) return false
  if (!(`lattice` in transformed) || !(`lattice` in raw)) return false
  const raw_matrix = raw.lattice.matrix
  return transformed.lattice.matrix.every((row, row_idx) =>
    row.every((val, col_idx) => Math.abs(val - raw_matrix[row_idx][col_idx]) < 1e-6),
  )
}

// What an imaged structure draws: its sites as tokens and their polyhedron stamps
const image_set_key = (structure: AnyStructure): string =>
  structure.sites
    .map(
      (site, idx) =>
        `${site_token(structure, idx)}${site.provenance?.polyhedron_center ?? ``}`,
    )
    .join(` `)

// Per-key change detection for the invalidation effect: true when `value` differs from the
// value last seen under `key` (never on the first sight). A plain Map on purpose: it is read
// and written inside the effect it serves.
function create_change_tracker() {
  const previous = new Map<string, unknown>()
  return (key: string, value: unknown): boolean => {
    // Exact value identity is intentional, including proxy replacements and stable NaN keys.
    const changed = previous.has(key) && !Object.is(previous.get(key), value)
    previous.set(key, value)
    return changed
  }
}

// Whether a site's coordinates are read through a proxy: structuredClone refuses every Proxy,
// and probing one 3-number array costs nothing next to the clone it guards
const is_proxied = (structure: AnyStructure): boolean => {
  // a numeric frame is plain by construction, and reading its sites materializes every record
  if (numeric_sites.has(structure)) return false
  // sites can be missing from an invalid input, which the viewer reports rather than throws on
  const probe = structure.sites?.[0]?.abc
  if (!probe) return false
  try {
    structuredClone(probe)
    return false
  } catch {
    return true
  }
}

// The input as plain objects. Svelte deep-proxies a structure held in a caller's $state and
// one Structure assigns itself (a bindable prop written locally, e.g. a dropped file), and
// every site read through a proxy trap was ~70% of mounting 47k atoms (bonds, polyhedra hulls
// and image atoms each read every site). One copy per input change pays it once.
const plain_structure = (structure: AnyStructure | undefined): AnyStructure | undefined =>
  structure && is_proxied(structure) ? plain_copy(structure) : structure

export class StructureSession {
  // === display pipeline ===
  dragging_atoms = $state(false)
  // The session's last write as the binding reads it back (a caller's $state proxies it) and
  // the plain structure it was built as, so no edit, drag frame or release copies it back
  private last_write: { written: AnyStructure; plain: AnyStructure } | undefined
  // The input without proxies (also what symmetry analysis posts to its worker). Inputs are
  // immutable: a new object is a new input, in-place edits are not tracked (untrack), and
  // reading 100k sites through a proxy takes ~1 s, so that copy runs once per input.
  readonly plain_input = $derived.by((): AnyStructure | undefined => {
    const structure = this.inputs.structure()
    const own = this.last_write
    if (own && own.written === structure) return own.plain
    this.last_write = undefined
    return untrack(() => plain_structure(structure))
  })
  // Periodic fractional coordinates wrap into the cell; non-periodic axes keep out-of-cell
  // values (unwrapped trajectories). The bonds binding addresses these wrapped sites.
  normalized_structure = $derived.by(() => {
    const structure = this.plain_input
    return structure && normalize_fractional_coords(structure)
  })
  // The drawn geometry: the input, or a host's geometry for its sites (wrapped like the input)
  private readonly geometry_structure = $derived.by(() => {
    const geometry = this.inputs.geometry?.()
    const structure = this.plain_input
    return geometry && structure
      ? normalize_fractional_coords(apply_tool_geometry(structure, geometry))
      : this.normalized_structure
  })
  private readonly structure_with_bonds = $derived.by((): AnyStructure | undefined => {
    const bonds = this.inputs.bonds()
    const struct = this.geometry_structure
    if (!struct || bonds === undefined) return struct
    return { ...struct, properties: { ...struct.properties, bonds } }
  })
  // Conventional/primitive cell needs symmetry data; until it arrives the original cell shows
  private readonly cell_transform = $derived.by(
    (): { structure: AnyStructure | undefined; error?: string } => {
      const [cell_type, sym_data] = [this.inputs.cell_type(), this.inputs.sym_data()]
      const struct = this.structure_with_bonds
      if (!struct || !(`lattice` in struct) || cell_type === `original` || !sym_data) {
        return { structure: struct }
      }
      try {
        return { structure: transform_cell(struct, cell_type, sym_data) }
      } catch (error) {
        console.error(`Failed to transform cell to ${cell_type}:`, error)
        const message = `Failed to transform cell to ${cell_type}: ${to_error(error).message}`
        return { structure: struct, error: message }
      }
    },
  )
  base_structure = $derived(this.cell_transform.structure)
  // The typed supercell as its integer matrix; undefined while the input does not parse
  // (CellSelect flags it), which shows the input cell
  private readonly typed_supercell_matrix = $derived.by((): Matrix3x3 | undefined => {
    try {
      return parse_supercell_matrix(this.inputs.supercell_scaling())
    } catch {
      return undefined
    }
  })
  // template strings flatten the nested rows, comparing the matrices entry by entry
  private readonly has_scaled_cell = $derived(
    this.typed_supercell_matrix !== undefined &&
      `${this.typed_supercell_matrix}` !== `${IDENTITY_3X3}`,
  )
  has_supercell = $derived.by(
    () => this.inputs.apply_supercell_scaling() && this.has_scaled_cell,
  )
  private readonly supercell_job = $derived.by((): SupercellJob | undefined => {
    const base = this.base_structure
    if (!base || !(`lattice` in base) || !this.has_supercell) return undefined
    return { base, scaling: this.inputs.supercell_scaling() }
  })
  // Built in the derived: ~2 ms for 1000 sites x 8 tiles, ~70 ms for 135k sites (less than
  // drawing them). Deferring large builds a task to paint a spinner made every trajectory
  // frame flash it, dim the input and hold the cell tiling at 1 until the build landed.
  private readonly supercell = $derived.by((): SupercellBuild => {
    const job = this.supercell_job
    if (!job) return { structure: this.base_structure, applied: false }
    return build_supercell(job.base, job.scaling)
  })
  supercell_structure = $derived(this.supercell.structure)
  scaled_cell_displayed = $derived.by(
    () =>
      this.has_scaled_cell &&
      (!this.inputs.apply_supercell_scaling() || this.supercell.applied),
  )
  // The supercell matrix of the drawn cell (new lattice = M · base lattice); the identity
  // unless the supercell built. Its diagonal tiles the cell grid and isosurface geometry.
  supercell_matrix = $derived.by((): Matrix3x3 => {
    if (!this.has_supercell || !this.supercell.applied) return IDENTITY_3X3
    return this.typed_supercell_matrix ?? IDENTITY_3X3
  })
  bond_edits_enabled = $derived.by(
    () => this.inputs.cell_type() === `original` && !this.scaled_cell_displayed,
  )
  // Remap element symbols for display (LAMMPS type placeholders → real elements)
  element_mapping = $state<Partial<Record<ElementSymbol, ElementSymbol>> | undefined>()
  // Host computations see mapped elements in the plain input cell, without display tiling,
  // images or cell standardization. Mapping changes therefore change input identity.
  tool_input = $derived.by(() => this.map_elements(this.plain_input))
  // The analyzed cell and the wrapped input with mapped elements, for what describes or saves
  // the atoms the legend shows: the info pane's formula and density, the text exports
  mapped_base_structure = $derived.by(() => this.map_elements(this.base_structure))
  mapped_normalized_structure = $derived.by(() => this.map_elements(this.normalized_structure))
  private map_elements(struct: AnyStructure | undefined): AnyStructure | undefined {
    const mapping = this.element_mapping
    if (!struct || !mapping || Object.keys(mapping).length === 0) return struct
    return {
      ...struct,
      sites: struct.sites.map((site) => ({
        ...site,
        species: site.species.map((species) => ({
          ...species,
          element: mapping[species.element] ?? species.element,
        })),
        label: mapping[site.label as ElementSymbol] ?? site.label,
      })),
    }
  }
  // Completion settings, kept by identity while their value is unchanged: hosts rebuild them
  // on every read, and a new object must not rerun the bond search
  private readonly keep_image_options = same_while_equal<ImageAtomOptions>()
  private readonly image_options = $derived.by(() =>
    this.keep_image_options(this.inputs.image_atom_options()),
  )
  // Whole molecules move by lattice vectors only: site order, count and provenance stay, so
  // selections, measurements (minimum-image) and edits (deltas) address the same sites. A bond
  // search that throws on valid options (e.g. a cutoff past the image limit) keeps the wrapped
  // structure and says why; a new structure or option retries.
  // A drag keeps each site at the lattice image nearest where it was last shown: no bond search
  // per move, no molecule jumping a lattice vector as a dragged atom leaves its bonds, and no
  // jump when move_sites wraps a dragged atom back into the cell.
  private last_unwrap: { abc: Vec3; whole: boolean }[] | undefined
  private readonly whole_molecules = $derived.by(
    (): { structure?: AnyStructure; error?: string } => {
      const struct = this.map_elements(this.supercell_structure)
      if (!this.inputs.keep_molecules_whole() || !struct || !(`lattice` in struct))
        return { structure: struct }
      const kept = this.last_unwrap
      if (this.dragging_atoms && kept?.length === struct.sites.length) {
        const to_cart = create_frac_to_cart(struct.lattice.matrix)
        const sites = struct.sites.map((site, idx) => {
          const { abc: shown, whole } = kept[idx]
          const shift = subtract(shown, site.abc).map(Math.round) as Vec3
          const abc = add(site.abc, shift)
          kept[idx] = { abc, whole }
          if (!whole && shift.every((val) => val === 0)) return site
          const provenance = whole
            ? { ...site.provenance, whole_molecule: true }
            : site.provenance
          return { ...site, abc, xyz: add(site.xyz, to_cart(shift)), provenance }
        })
        return { structure: { ...struct, sites } }
      }
      const { pbc } = struct.lattice
      const strategy = this.inputs.bonding_strategy()
      const options = { ...this.inputs.bonding_options(), pbc }
      let unwrapped
      try {
        unwrapped = unwrap_molecules(struct, get_bond_data(struct, strategy, options))
      } catch (error) {
        this.last_unwrap = undefined
        return { structure: struct, error: to_error(error).message }
      }
      this.last_unwrap = unwrapped.structure.sites.map((site) => ({
        abc: site.abc,
        whole: Boolean(site.provenance?.whole_molecule),
      }))
      // the image atoms' bond search on the moved sites would find the same bonds again
      if (unwrapped.structure !== struct)
        cache_prepared_bonds(unwrapped.structure, strategy, options, unwrapped.bonds)
      return { structure: unwrapped.structure }
    },
  )
  private readonly mapped_supercell = $derived(this.whole_molecules.structure)
  // Kept while setting changes leave the drawn copies as they were, so the scene redoes nothing.
  // Only a settings change on the same structure can, so new frames build no image_set_key.
  private last_imaged: { struct: AnyStructure; key?: string; imaged: AnyStructure } | undefined
  // Element-mapped + PBC image atoms. Images are skipped during drags.
  displayed_structure = $derived.by((): AnyStructure | undefined => {
    const struct = this.mapped_supercell
    if (this.dragging_atoms || !this.inputs.show_image_atoms() || !struct) return struct
    if (!(`lattice` in struct)) return struct
    const imaged = get_pbc_image_sites(struct, this.image_options)
    const last = this.last_imaged
    let key: string | undefined
    if (last?.struct === struct) {
      last.key ??= image_set_key(last.imaged)
      key = image_set_key(imaged)
      if (key === last.key) return last.imaged
    }
    this.last_imaged = { struct, key, imaged }
    return imaged
  })
  private readonly displayed_site_count = $derived(site_count(this.displayed_structure))
  // True while the rendered cell is the analyzed (moyo input) cell, i.e. no conventional/
  // primitive transform applies. Overlays expressed in the input frame (symmetry elements) are
  // only placed correctly then; a supercell of the input cell still qualifies.
  shows_input_frame = $derived(this.base_structure === this.structure_with_bonds)
  // Transient host properties follow this session's own tiling/image provenance and never
  // enter editable snapshots or cell transforms. Scene, colors and legend share this view.
  render_structure = $derived.by(() => {
    const displayed = this.displayed_structure
    const properties = this.inputs.site_properties?.()
    if (!displayed || !properties || !this.shows_input_frame) return displayed
    return merge_site_properties(displayed, properties, this.to_base_site_idx)
  })
  // Wyckoff rows of the analyzed cell with site_indices re-expressed onto the displayed
  // structure (cell transform, supercell, image atoms), so the table and coloring address the
  // atoms on screen
  wyckoff_rows = $derived.by((): WyckoffPos[] => {
    const sym_data = this.inputs.sym_data()
    const rows = wyckoff_positions_from_moyo(sym_data)
    const displayed = this.displayed_structure
    // Orbits match displayed atoms by element, so both sides carry the element mapping
    const original = this.map_elements(this.normalized_structure)
    if (rows.length === 0 || !displayed || !original) return rows
    if (!(`lattice` in displayed) || !(`lattice` in original)) return rows
    return map_wyckoff_to_all_atoms(rows, displayed, original, sym_data)
  })
  // Per-displayed-site colors for the active coloring mode (null in element mode). Computed once
  // for every pane and the legend. Coordination colouring intentionally uses the file's own
  // species: `base` is upstream of element_mapping, so remapped elements do not change the CN.
  property_colors = $derived.by((): AtomPropertyColors | null => {
    const config = this.inputs.atom_color_config()
    if (config.mode === `element`) return null
    return get_property_colors(this.render_structure, config, {
      base: this.base_structure,
      to_base_idx: this.to_base_site_idx,
      bonding_strategy: this.inputs.bonding_strategy(),
      bonding_options: this.inputs.bonding_options(),
      wyckoff_rows: config.mode === `wyckoff` ? this.wyckoff_rows : [],
    })
  })
  // Site-indexed UI state is only valid while atom count, order and species are unchanged.
  // Keep an owned snapshot of what was shown. Equal trajectory frames reuse it, so invalidation
  // needs neither serialization nor per-frame allocations.
  private last_topology: readonly SiteTopology[] | undefined
  private readonly topology = $derived.by(() => {
    const structure = this.inputs.structure()
    const snapshot = structure && snapshot_topologies.get(structure)
    if (snapshot) return snapshot
    const sites = this.plain_input?.sites ?? []
    const last = this.last_topology
    if (last && same_topology(sites, last)) return last
    return (this.last_topology = sites.map(({ label, species }) => ({
      label,
      species: species.map((entry) => ({ ...entry })),
    })))
  })

  // === selection, validated against the displayed structure ===
  // The scene only ever receives indices below the displayed site count, computed in the same
  // pass as the structure itself, so no overlay can index a site that is no longer there
  selected_sites = $derived.by(() => this.in_range(this.inputs.selected_sites()))
  measured_sites = $derived.by(() => this.in_range(this.inputs.measured_sites()))
  highlighted_sites = $derived.by(() => this.in_range(this.inputs.highlighted_sites()))
  hovered_site_idx = $derived.by((): number | null => {
    const idx = this.inputs.hovered_site_idx()
    return idx !== null && idx >= 0 && idx < this.displayed_site_count ? idx : null
  })
  // Legend overrides; per-site ones are invalidated with the selection
  site_radius_overrides = $state.raw(new SvelteMap<number, number>())
  element_radius_overrides = $state<Partial<Record<ElementSymbol, number>>>({})
  hidden_prop_vals = $state.raw(new SvelteSet<number | string>())

  // === edit-atoms ===
  add_atom_mode = $state(false)
  add_element = $state<ElementSymbol>(`C`)
  change_element_mode = $state(false)
  history = new History<EditSnapshot>()
  // Set before every internal structure write so the invalidation effect keeps history and
  // selection for the session's own edits (external loads/frames clear both)
  private pending_edit: `structure` | `structure-and-bonds` | undefined
  // Whether the change the invalidation effect last saw was such a write (read by the viewer's
  // camera refit, whose pre-effect runs after this session's)
  own_write = false

  // === edit-bonds ===
  added_bonds = $state<StructureBond[]>([])
  removed_bonds = $state<StructureBond[]>([])
  bond_order_overrides = $state<StructureBond[]>([])
  bond_history = new History<BondEditSnapshot>()
  // Source bonds captured when the first edit begins; edits merge onto these. Wrapped so an
  // undefined source still counts as captured. own: not a caller's set.
  private bond_edit_base = $state.raw<{ bonds: StructureBond[] | undefined; own: boolean }>()
  // The wrapped input frame the edits' cell shifts are addressed in, so the next frame of a
  // series can re-address them (see carry_bond_edits)
  private bond_edit_frame: AnyStructure | undefined
  // What this session last wrote to the bonds binding, read back so a proxied binding
  // compares equal; anything else in the binding is a caller-supplied source
  private emitted_bonds: StructureBond[] | undefined
  // emitted_bonds unless they are a caller's set handed back by an undo
  private own_bonds: StructureBond[] | undefined
  // emitted_bonds as the session built them, so history copies none of its own sets back
  private emitted_plain: StructureBond[] | undefined
  has_bond_edits = $derived(
    this.added_bonds.length > 0 ||
      this.removed_bonds.length > 0 ||
      this.bond_order_overrides.length > 0,
  )
  private readonly edited_bonds = $derived.by(() => {
    const base = this.bond_edit_base
    if (!base || !this.has_bond_edits) return undefined
    return merge_bond_edits(
      base.bonds ?? [],
      this.added_bonds,
      this.removed_bonds,
      this.bond_order_overrides,
    )
  })

  // === camera bookkeeping across panes (pane 0 = primary) ===
  reset_token = $state(0)
  active_pane_idx = $state(0)
  fly_to_request = $state<Vec3 | undefined>(undefined)
  private readonly moved_panes = new SvelteSet<number>()
  any_camera_moved = $derived(this.moved_panes.size > 0)

  // A parameter property so TypeScript sees `inputs` assigned before the field initializers
  // above; the $derived fields only read it lazily anyway
  constructor(readonly inputs: StructureSessionInputs) {
    // Publish merged bonds through the binding; once the last edit is undone the captured
    // source bonds go back out and the edit layer forgets its base
    $effect(() => {
      const edited = this.edited_bonds
      untrack(() => (edited ? this.emit_bonds(edited) : this.restore_bond_edit_base()))
    })

    // One pre-effect resets site-indexed state before the scene renders. A post-render effect
    // would let the scene draw a stale selection against a shrunken site list first; a throw
    // there aborts the whole flush, dropping the pending clear with it.
    const changed = create_change_tracker()
    // An error the first time it shows. Not via `changed`: a build that already fails at
    // mount must notify too, and one that keeps failing must not on every run.
    const shown_errors: Record<string, string | undefined> = {}
    const new_error = (key: string, error: string | undefined): string | undefined => {
      const fresh = error === shown_errors[key] ? undefined : error
      shown_errors[key] = error
      return fresh
    }
    let displayed_before: AnyStructure | undefined
    $effect.pre(() => {
      // Read every dependency up front; the guards below must not make tracking conditional
      const structure_changed = changed(`structure`, inputs.structure())
      const topology_changed = changed(`topology`, this.topology)
      // highlights the caller sets along with a new structure address its sites: keep them
      const highlights_set = changed(`highlighted_sites`, inputs.highlighted_sites())
      // Image sites renumber whenever the drawn copies change: completion settings, an element
      // mapping, atoms moving across the face band (the displayed structure is kept otherwise).
      // Drags drop the images until release, which remaps from the image set before the drag.
      const displayed = this.displayed_structure
      const images_before = displayed_before
      if (!this.dragging_atoms) displayed_before = displayed
      // A changed site count (own adds, duplicates, undos) already dropped copies on the write
      const count_changed = changed(`site_count`, site_count(inputs.structure()))
      const images_renumbered =
        images_before !== undefined &&
        displayed !== images_before &&
        !count_changed &&
        !this.dragging_atoms
      const supercell_changed = changed(`supercell_scaling`, inputs.supercell_scaling())
      const images_toggled = changed(`show_image_atoms`, inputs.show_image_atoms())
      const transform_changed = [
        supercell_changed,
        images_toggled,
        changed(`series_key`, inputs.series_key()),
        changed(`cell_type`, inputs.cell_type()),
      ].includes(true)
      const measure_mode = inputs.measure_mode()
      const mode_changed = changed(`measure_mode`, measure_mode)
      const sym_data = inputs.sym_data()
      const sym_data_changed = changed(`sym_data`, sym_data)
      const bond_mode_changed = changed(`bond_edit_mode`, inputs.bond_edit_mode())
      const bonds_replaced = inputs.bonds() !== this.emitted_bonds
      const bonds_unavailable = measure_mode === `edit-bonds` && !this.bond_edits_enabled
      const supercell_failed = new_error(`supercell`, this.supercell.error)
      // A failed cell transform draws the original cell: say so and reset the selector to match
      const cell_failed = new_error(`cell`, this.cell_transform.error)
      const molecules_failed = new_error(`molecules`, this.whole_molecules.error)
      untrack(() => {
        if (supercell_failed) this.notice(`Failed to create supercell: ${supercell_failed}`)
        if (molecules_failed) this.notice(`Cannot keep molecules whole: ${molecules_failed}`)
        if (cell_failed) {
          this.notice(cell_failed)
          inputs.set_cell_type(`original`)
        }
        const internal = this.pending_edit
        this.own_write = Boolean(internal)
        this.pending_edit = undefined
        if (structure_changed) {
          // Refresh bonds left over from the previous structure. Ordering and undo can
          // explicitly write the new binding in the same edit.
          if (
            internal !== `structure-and-bonds` &&
            !bonds_replaced &&
            this.own_bonds !== undefined
          ) {
            this.emit_bonds(this.normalized_structure?.properties?.bonds)
          }
          this.bond_edit_base = undefined
          // the next frame of a series (same atoms, new coordinates) keeps the edits; ones
          // written without push_bond_undo name no frame to re-address them from
          const [edit_frame, next_frame] = [this.bond_edit_frame, this.normalized_structure]
          const same_series = !internal && !topology_changed && !transform_changed
          if (same_series && this.has_bond_edits && edit_frame && next_frame) {
            this.carry_bond_edits(edit_frame, next_frame)
          } else this.clear_bond_edits()
          if (!internal) {
            this.history.clear()
            this.singular_lattice_notified = false
            if (!highlights_set && inputs.highlighted_sites().length > 0)
              inputs.set_highlighted_sites([])
            if (measure_mode === `edit-atoms`) {
              this.clear_selection()
              this.site_radius_overrides.clear()
            }
          }
        } else if (
          bonds_replaced &&
          (this.has_bond_edits ||
            this.bond_history.undo_stack.length > 0 ||
            this.bond_history.redo_stack.length > 0)
        ) {
          // Caller swapped the source bonds under the edit layer: the edits — and the history
          // that could redo them onto the wrong source — no longer apply
          this.bond_edit_base = undefined
          this.clear_bond_edits()
        }
        // Coordinate-only frames keep the selection; a changed topology means the indices
        // point at different atoms. The session's own edits manage their selection.
        if (topology_changed && !internal) {
          this.clear_selection()
          if (!highlights_set && inputs.highlighted_sites().length > 0)
            inputs.set_highlighted_sites([])
          if (inputs.hovered_site_idx() !== null) inputs.set_hovered_site_idx(null)
          this.site_radius_overrides.clear()
          // A type mapping and hidden legend values describe the previous file's atoms
          this.element_mapping = undefined
          this.hidden_prop_vals.clear()
        }
        // Supercell/image/cell changes renumber scene sites. In edit-atoms mode they are the
        // user's own transforms and the selection stays so TransformControls remains attached:
        // to the input's own sites under a new tiling, which puts other atoms at the tiles'
        // indices, and to the tiles when only images toggle. Own edits (series_key defaults to
        // the structure) remap the image copies like any renumbering.
        const editing = measure_mode === `edit-atoms`
        if (transform_changed) {
          this.restore_bond_edit_base()
          this.clear_bond_edits()
          if (!editing) {
            this.clear_selection()
            this.site_radius_overrides.clear()
          } else if (supercell_changed)
            this.keep_base_selection(site_count(inputs.structure()))
          else if (images_toggled)
            this.keep_base_selection(site_count(this.supercell_structure))
          else if (images_renumbered) this.remap_image_sites(images_before, displayed, editing)
        } else if (images_renumbered) this.remap_image_sites(images_before, displayed, editing)
        if (mode_changed) {
          this.clear_selection()
          if (measure_mode === `edit-bonds`) inputs.set_bond_edit_mode(`add`)
          if (measure_mode === `edit-atoms`) this.clear_bond_edits()
        } else if (bond_mode_changed && measure_mode === `edit-bonds`) this.clear_selection()
        // Edits index the raw structure, so a conventional/primitive view is baked into it (one
        // undo away) on entering edit-atoms or switching cell type while editing. Without
        // symmetry data that view is not shown yet, so the bake waits for it to arrive.
        const base = this.base_structure
        const raw = inputs.structure()
        if (
          measure_mode === `edit-atoms` &&
          (mode_changed || transform_changed || sym_data_changed) &&
          inputs.cell_type() !== `original` &&
          sym_data &&
          base &&
          raw
        ) {
          // An input already in that cell (same lattice and site count) needs no bake: it
          // would push an identical undo entry and drop the selection for nothing
          if (!same_cell(base, raw)) {
            this.clear_selection() // picked on the previous cell
            this.push_undo()
            // The viewer's camera pre-effect runs before this one re-runs on the written
            // structure, so own_write is set here rather than on that re-run
            this.own_write = true
            // plain_copy: bonds from a caller-bound set may be proxied
            this.write_structure(plain_copy(base))
          }
          inputs.set_cell_type(`original`)
        }
        if (bonds_unavailable) {
          this.clear_selection()
          this.clear_bond_edits()
          inputs.set_measure_mode(`distance`)
          this.notice(`Bond editing is only available for the original 1x1x1 cell`)
        }
      })
    })
  }

  // Image sets renumber only the copies after the base sites (bond edits name base sites and
  // shifts, so they stay): site-indexed state follows each copy by its (base site, shift)
  // token, looked up among its base site's images, dropping undrawn copies. A changed base
  // cell drops it all, except in edit-atoms, where the input's sites lead any supercell.
  private remap_image_sites(
    before?: AnyStructure,
    after?: AnyStructure,
    editing = false,
  ): void {
    // images follow the base sites, so the first one's index is the base site count
    const base_count = ({ sites }: AnyStructure) => {
      const first_image = sites.findIndex((site) => site.provenance?.image_of !== undefined)
      return first_image === -1 ? sites.length : first_image
    }
    let base_counts: [number, number] | undefined
    const input_count = editing ? site_count(this.inputs.structure()) : 0
    this.remap_site_state((idx) => {
      if (!before || !after) return undefined
      const site = before.sites[idx]
      if (!site) return undefined
      base_counts ??= [base_count(before), base_count(after)]
      const [before_base, after_base] = base_counts
      if (before_base !== after_base) return idx < input_count ? idx : undefined
      const base_idx = site.provenance?.image_of
      if (base_idx === undefined) return idx
      const token = site_token(before, idx)
      for (let after_idx = after_base; after_idx < after.sites.length; after_idx++) {
        if (after.sites[after_idx].provenance?.image_of !== base_idx) continue
        if (site_token(after, after_idx) === token) return after_idx
      }
      return undefined
    })
  }
  // Supercell tiles and image copies come after the first `base_count` sites, which keep their
  // indices through appends and new tilings: state on a copy would land on another atom
  private keep_base_selection(base_count: number): void {
    this.remap_site_state((idx) => (idx < base_count ? idx : undefined))
  }
  // Re-point every site-indexed state through `remap` (undefined drops the site). A measurement
  // losing a member is cleared whole: an angle minus its image would read as another distance.
  private remap_site_state(remap: (idx: number) => number | undefined): void {
    const { inputs } = this
    for (const [get, set, whole] of [
      [inputs.selected_sites, inputs.set_selected_sites, false],
      [inputs.measured_sites, inputs.set_measured_sites, true],
      [inputs.highlighted_sites, inputs.set_highlighted_sites, false],
    ] as const) {
      const sites = get()
      const mapped = sites.map(remap)
      if (mapped.every((idx, pos) => idx === sites[pos])) continue
      const kept = mapped.filter((idx) => idx !== undefined)
      set(whole && kept.length < sites.length ? [] : kept)
    }
    const hovered = inputs.hovered_site_idx()
    const hovered_mapped = hovered === null ? null : (remap(hovered) ?? null)
    if (hovered_mapped !== hovered) inputs.set_hovered_site_idx(hovered_mapped)
    const overrides = [...this.site_radius_overrides].map(
      ([idx, radius]) => [remap(idx), idx, radius] as const,
    )
    if (overrides.every(([mapped, idx]) => mapped === idx)) return
    this.site_radius_overrides.clear()
    for (const [mapped, , radius] of overrides)
      if (mapped !== undefined) this.site_radius_overrides.set(mapped, radius)
  }
  private notice(message: string): void {
    this.inputs.on_notice?.(message)
  }
  private in_range(indices: number[]): number[] {
    const count = this.displayed_site_count
    return indices.every((idx) => idx >= 0 && idx < count)
      ? indices
      : indices.filter((idx) => idx >= 0 && idx < count)
  }
  clear_selection = (): void => {
    const { inputs } = this
    if (inputs.selected_sites().length > 0) inputs.set_selected_sites([])
    if (inputs.measured_sites().length > 0) inputs.set_measured_sites([])
    this.dragging_atoms = false
  }

  // === edit-bonds ===
  private emit_bonds(bonds: StructureBond[] | undefined, own = true): void {
    if (this.pending_edit) this.pending_edit = `structure-and-bonds`
    this.inputs.set_bonds(bonds)
    this.emitted_bonds = this.inputs.bonds()
    this.emitted_plain = bonds
    this.own_bonds = own ? this.emitted_bonds : undefined
  }
  // Hand the captured source back out (a caller's set stays the caller's) and forget it
  private restore_bond_edit_base(): void {
    const base = this.bond_edit_base
    if (!base) return
    this.emit_bonds(base.bonds, base.own)
    this.bond_edit_base = undefined
  }
  // $state.snapshot: the edit arrays are deep proxies; history keeps plain copies
  private snapshot_bond_edits(): BondEditSnapshot {
    const { added_bonds, removed_bonds, bond_order_overrides } = this
    return $state.snapshot({
      added_bonds,
      removed_bonds,
      bond_order_overrides,
      bond_edit_mode: this.inputs.bond_edit_mode(),
      bond_edit_order: this.inputs.bond_edit_order(),
    })
  }
  clear_bond_edits = (): void => {
    if (this.has_bond_edits) {
      ;[this.added_bonds, this.removed_bonds, this.bond_order_overrides] = [[], [], []]
    }
    this.bond_history.clear()
    this.bond_edit_frame = undefined
  }
  // Undoing the last edit hands the source back out and forgets it; the next edit (or a redo
  // of the undone one) captures whatever is bound — the source again — as its new base
  private capture_bond_edit_base(): void {
    const bound = this.inputs.bonds()
    this.bond_edit_base ??= {
      bonds: bound ?? this.normalized_structure?.properties?.bonds,
      own: bound === undefined || bound === this.own_bonds,
    }
  }
  // Re-address the edits for a new frame of the series: their cell shifts follow sites the
  // frame wrapped across a face, so each edit still names the same bond. The undo history,
  // addressed in the previous frame, is dropped.
  private carry_bond_edits(previous: AnyStructure, next: AnyStructure): void {
    const carry = (bonds: StructureBond[]) => carry_bonds_across_frame(bonds, previous, next)
    this.added_bonds = carry($state.snapshot(this.added_bonds))
    this.removed_bonds = carry($state.snapshot(this.removed_bonds))
    this.bond_order_overrides = carry($state.snapshot(this.bond_order_overrides))
    this.bond_edit_frame = next
    this.bond_history.clear()
    this.capture_bond_edit_base()
  }
  // Called by the scene before each bond edit
  push_bond_undo = (): void => {
    this.bond_edit_frame = this.normalized_structure
    this.capture_bond_edit_base()
    this.bond_history.push(this.snapshot_bond_edits())
  }
  private step_bond_history(direction: `undo` | `redo`): boolean {
    const restored = this.bond_history.step(direction, () => this.snapshot_bond_edits())
    if (!restored) return false
    this.capture_bond_edit_base()
    // Popped entries are no longer shared with a stack, so they need no further copy
    this.added_bonds = restored.added_bonds
    this.removed_bonds = restored.removed_bonds
    this.bond_order_overrides = restored.bond_order_overrides
    this.inputs.set_bond_edit_mode(restored.bond_edit_mode)
    this.inputs.set_bond_edit_order(restored.bond_edit_order)
    this.clear_selection()
    return true
  }
  undo_bond_edit = (): boolean => this.step_bond_history(`undo`)
  redo_bond_edit = (): boolean => this.step_bond_history(`redo`)

  // === edit-atoms history ===
  // History shares the immutable plain input and the session's own bond sets as built; a
  // caller's set is copied since it may be a deep proxy
  private snapshot_edit_state(structure: AnyStructure): EditSnapshot {
    const bonds = this.inputs.bonds()
    const own = bonds !== undefined && bonds === this.own_bonds
    return { structure, bonds: own ? this.emitted_plain : bonds && plain_copy(bonds), own }
  }
  push_undo = (): void => {
    const plain = this.plain_input
    if (plain) this.history.push(this.snapshot_edit_state(plain))
  }
  private step_history(direction: `undo` | `redo`): boolean {
    const plain = this.plain_input
    if (!plain) return false
    const restored = this.history.step(direction, () => ({
      ...this.snapshot_edit_state(plain),
      prediction: this.inputs.tool_prediction?.() ?? undefined,
    }))
    if (!restored) return false
    // Unlike an append, undoing a deletion inserts sites anywhere: no per-site state holds
    if (site_count(restored.structure) !== site_count(plain)) {
      this.site_radius_overrides.clear()
      if (this.inputs.highlighted_sites().length > 0) this.inputs.set_highlighted_sites([])
      if (this.inputs.hovered_site_idx() !== null) this.inputs.set_hovered_site_idx(null)
    }
    this.write_structure(restored.structure)
    // via emit_bonds: the next load must still recognize (and replace) the session's own set
    this.emit_bonds(restored.bonds, restored.own)
    this.clear_selection()
    if (restored.prediction) this.inputs.restore_tool_prediction?.(restored.prediction)
    return true
  }
  undo = (): boolean => this.step_history(`undo`)
  redo = (): boolean => this.step_history(`redo`)
  // Replace the structure as one undoable edit, e.g. with a host tool's relaxed geometry
  replace_structure = (next: AnyStructure): void => {
    this.push_undo()
    this.write_structure(next)
  }
  order_disorder = (scaling: string, seed: number) => {
    const bonds = this.inputs.bonds()
    // Bound bond shifts address the wrapped input, even when the file has unwrapped sites.
    const input = bonds ? this.normalized_structure : this.plain_input
    if (!is_crystal(input)) throw new Error(`Ordering needs a periodic crystal`)
    const result = order_disordered_structure(
      bonds ? { ...input, properties: { ...input.properties, bonds } } : input,
      scaling,
      seed,
    )
    this.replace_structure(result.structure)
    if (bonds)
      this.emit_bonds(this.normalized_structure?.properties?.bonds, bonds === this.own_bonds)
    return result
  }
  // A write that adds or removes sites shifts every tile and image copy behind the input's own
  // sites, so only that unchanged prefix keeps its state (an edit then selects what it made)
  private write_structure(next: AnyStructure): void {
    const count = site_count(this.inputs.structure())
    if (next.sites.length !== count)
      this.keep_base_selection(Math.min(count, next.sites.length))
    this.pending_edit = `structure`
    this.adopt_structure(next)
  }
  // Write a new input through the binding, keeping the plain object it is: the binding (a
  // bindable prop or a caller's $state) proxies what it stores, and copying a loaded 47k-atom
  // file back out of that proxy took over a second
  adopt_structure = (next: AnyStructure | undefined): void => {
    this.inputs.set_structure(next)
    const written = this.inputs.structure()
    this.last_write = written && next && { written, plain: next }
  }

  // Index into base_structure of a displayed site: an image atom's mirrored site, a supercell
  // site's tiled one. unit_cell_idx from an external supercell (phonon modes) indexes a cell
  // not displayed, so it is followed only while the session's own supercell is on screen.
  readonly to_base_site_idx = (site: Site, site_idx: number): number => {
    if (this.supercell_structure !== this.base_structure) {
      return get_orig_site_idx(site, site_idx)
    }
    return get_image_source_idx(site, site_idx)
  }

  // === edit-atoms operations ===
  // Map scene indices (into displayed_structure) back to raw structure indices through the
  // supercell and image-atom provenance properties
  scene_to_structure_indices(scene_indices: number[], skip_image_atoms = false): Set<number> {
    const result = new Set<number>()
    for (const scene_idx of scene_indices) {
      const site = this.displayed_structure?.sites[scene_idx]
      if (!site) continue
      if (skip_image_atoms && is_image_site(site)) continue
      result.add(this.to_base_site_idx(site, scene_idx))
    }
    return result
  }
  // Cartesian→fractional converter for the current lattice; undefined for molecules and for a
  // singular lattice (extXYZ `Lattice="... 0 0 0"`), whose pointer-handler callers then edit
  // `xyz` only. A drag calls this per move, so a singular lattice's notice shows once per
  // loaded structure (the flag resets in the invalidation effect).
  private singular_lattice_notified = false
  private cart_to_frac(): ((xyz: Vec3) => Vec3) | undefined {
    const structure = this.plain_input
    if (!structure || !(`lattice` in structure)) return undefined
    try {
      return create_cart_to_frac(structure.lattice.matrix)
    } catch {
      if (!this.singular_lattice_notified) {
        this.notice(`Cannot edit fractional coordinates: lattice is singular`)
      }
      this.singular_lattice_notified = true
      return undefined
    }
  }

  // The structure and the selection's base-site indices once an undo point is pushed; null
  // (and no undo point) when there is no structure or no base site to edit, e.g. a deletion
  // whose selection holds only image atoms
  private edit_selection(
    skip_image_atoms = false,
  ): { structure: AnyStructure; indices: Set<number> } | null {
    const structure = this.plain_input
    const selected = this.inputs.selected_sites()
    if (selected.length === 0 || !structure?.sites) return null
    const indices = this.scene_to_structure_indices(selected, skip_image_atoms)
    if (indices.size === 0) return null
    this.push_undo()
    return { structure, indices }
  }

  delete_selected = (): boolean => {
    const edit = this.edit_selection(true)
    if (!edit) return false
    const { structure, indices: to_delete } = edit
    const { inputs } = this
    this.clear_selection()
    // Highlight and hover follow their atoms to the shifted indices (copies past the base
    // sites renumber, so they drop)
    const base_count = structure.sites.length
    const sorted_deleted = [...to_delete].toSorted((left, right) => left - right)
    this.remap_site_state((idx) => {
      if (idx >= base_count || to_delete.has(idx)) return undefined
      let n_below = 0
      while (n_below < sorted_deleted.length && sorted_deleted[n_below] < idx) n_below++
      return idx - n_below
    })
    // Explicit bonds (the binding and the structure's own) follow the shifted indices. Via
    // emit_bonds, so the next load still recognizes (and replaces) the session's own set.
    const bound_bonds = inputs.bonds()
    if (bound_bonds !== undefined) {
      this.emit_bonds(
        remap_bonds_after_deletion(bound_bonds, to_delete),
        bound_bonds === this.own_bonds,
      )
    }
    const old_bonds = structure.properties?.bonds
    this.write_structure({
      ...structure,
      sites: structure.sites.filter((_, idx) => !to_delete.has(idx)),
      ...(old_bonds && {
        properties: {
          ...structure.properties,
          bonds: remap_bonds_after_deletion(old_bonds, to_delete),
        },
      }),
    })
    this.site_radius_overrides.clear()
    this.clear_bond_edits()
    this.notice(`Deleted ${plural(to_delete.size, `site`)}`)
    return true
  }

  // Copies of the selected atoms at a half-Angstrom offset; the copies become the selection
  duplicate_selected = (): boolean => {
    const edit = this.edit_selection()
    if (!edit) return false
    const { structure, indices: to_copy } = edit
    const { inputs } = this
    const to_frac = this.cart_to_frac()
    const has_lattice = `lattice` in structure
    const copies = structure.sites
      .filter((_, idx) => to_copy.has(idx))
      .map((site) => {
        const xyz: Vec3 = [site.xyz[0] + 0.5, site.xyz[1] + 0.5, site.xyz[2] + 0.5]
        // singular lattice: the copy keeps its source's abc (see cart_to_frac)
        const abc = to_frac?.(xyz) ?? (has_lattice ? site.abc : xyz)
        return { ...site, xyz, abc, properties: { ...site.properties } }
      })
    const first_new_idx = structure.sites.length
    this.write_structure({ ...structure, sites: [...structure.sites, ...copies] })
    const new_indices = copies.map((_, idx) => first_new_idx + idx)
    inputs.set_selected_sites(new_indices)
    inputs.set_measured_sites([...new_indices])
    this.notice(`Duplicated ${plural(copies.length, `site`)}`)
    return true
  }

  change_element = (symbol: string): boolean => {
    const element = normalize_element(symbol)
    const edit = element ? this.edit_selection() : null
    if (!element || !edit) return false
    const { structure, indices: targets } = edit
    this.write_structure({
      ...structure,
      sites: structure.sites.map((site, idx) =>
        targets.has(idx) ? { ...site, species: [{ element, occu: 1 }], label: element } : site,
      ),
    })
    this.change_element_mode = false
    this.notice(`Changed ${plural(targets.size, `site`)} to ${element}`)
    return true
  }

  // Click-to-place from the scene
  add_atom = (xyz: Vec3, symbol: ElementSymbol): void => {
    const structure = this.plain_input
    if (!structure) return
    const element = normalize_element(symbol)
    if (!element) return console.warn(`Invalid element symbol "${symbol}", ignoring add-atom`)
    this.push_undo()
    const site = {
      species: [{ element, occu: 1 }],
      xyz,
      // molecules mirror xyz; a singular lattice has no fractional frame to offer either
      abc: this.cart_to_frac()?.(xyz) ?? xyz,
      label: element,
      properties: {},
    }
    this.write_structure({ ...structure, sites: [...structure.sites, site] })
    this.notice(
      `Added ${element} at (${xyz.map((coord) => format_num(coord, `.2f`)).join(`, `)})`,
    )
  }

  // Drag moves from TransformControls: apply the Cartesian delta and wrap fractional
  // coordinates inline so normalize_fractional_coords hits its fast path; explicit bonds of a
  // site wrapped across a face gain a cell_shift
  move_sites = (scene_indices: number[], delta: Vec3): void => {
    const structure = this.plain_input
    const normalized_sites = this.normalized_structure?.sites
    if (!structure?.sites || !normalized_sites) return
    const targets = this.scene_to_structure_indices(scene_indices)
    const has_lattice = `lattice` in structure
    // non-periodic axes stay unwrapped: a dragged slab atom must not snap back into the box
    const pbc = has_lattice ? structure.lattice.pbc : undefined
    const to_frac = this.cart_to_frac()
    const to_cart =
      to_frac && has_lattice ? create_frac_to_cart(structure.lattice.matrix) : null
    // Wrap shifts relative to the raw sites (own bonds) and the normalized ones (bound bonds)
    const [own_shifts, bound_shifts] = [new Map<number, Vec3>(), new Map<number, Vec3>()]
    const sites = structure.sites.map((site, idx) => {
      if (!targets.has(idx)) return site
      const xyz: Vec3 = [
        site.xyz[0] + delta[0],
        site.xyz[1] + delta[1],
        site.xyz[2] + delta[2],
      ]
      // molecules mirror xyz into abc; a singular lattice moves xyz and leaves abc alone
      if (!to_frac || !to_cart) return { ...site, xyz, abc: has_lattice ? site.abc : xyz }
      const unwrapped = to_frac(xyz)
      const abc = wrap_to_unit_cell(unwrapped, pbc)
      const own_shift = abc.map((coord, axis) => Math.round(coord - unwrapped[axis])) as Vec3
      const normalized_abc = normalized_sites[idx].abc
      const bound_shift = own_shift.map(
        (shift, axis) => shift - Math.round(normalized_abc[axis] - site.abc[axis]),
      ) as Vec3
      if (own_shift.some(Boolean)) own_shifts.set(idx, own_shift)
      if (bound_shift.some(Boolean)) bound_shifts.set(idx, bound_shift)
      return { ...site, xyz: to_cart(abc), abc }
    })
    // Only a caller's set: the session's own is re-derived from the written structure's bonds
    const bound_bonds = this.inputs.bonds()
    if (bound_bonds && bound_bonds !== this.own_bonds && bound_shifts.size > 0) {
      this.inputs.set_bonds(
        shift_bonds_for_moved_sites(bound_bonds, (idx) => bound_shifts.get(idx)),
      )
    }
    let { properties } = structure
    if (properties?.bonds && own_shifts.size > 0) {
      const bonds = shift_bonds_for_moved_sites(properties.bonds, (idx) => own_shifts.get(idx))
      properties = { ...properties, bonds }
    }
    this.write_structure({ ...structure, sites, ...(properties && { properties }) })
  }

  // === cameras ===
  report_pane_moved = (pane_idx: number, moved: boolean): void => {
    if (moved) this.moved_panes.add(pane_idx)
    else this.moved_panes.delete(pane_idx)
  }
  reset_all_cameras = (): void => {
    this.reset_token += 1
    this.moved_panes.clear()
  }
  clear_moved_panes = (): void => this.moved_panes.clear()
  // Side-pane state is meaningless once the grid collapses to one pane
  collapse_to_primary_pane = (): void => {
    this.active_pane_idx = 0
    for (const pane_idx of this.moved_panes)
      if (pane_idx !== 0) this.moved_panes.delete(pane_idx)
  }
}
