// Blow-up tripwires (2x) for the subsystems reworked in #438. Each gets one seeded synthetic
// generator (nothing on disk) and a stored baseline: its median time as a multiple of a fixed
// reference workload timed alongside it. A run fails above 1.75x that ratio, so a 2x slowdown
// fails on a fast or a throttled machine alike, and a load spike slows both sides together.
// What the reference misses is divided out using all cases together (see slow_cases).
// Opt in locally with MATTERVIZ_PERF=1. The file is excluded from the default run in
// vite.config.ts, so it never pays its import cost there.
import type { RowData } from 'svelte-widgets/table'
import { generate_bz_vertices } from '#lib/brillouin/compute.ts'
import { composition_to_barycentric_nd } from '#lib/convex-hull/barycentric-coords.ts'
import {
  compute_e_above_hull,
  compute_lower_hull_nd,
} from '#lib/convex-hull/thermodynamics.ts'
import type { PhaseData } from '#lib/convex-hull/types.ts'
import type { ElementSymbol } from '#lib/element/index.ts'
import {
  extract_fermi_surface,
  preview_interpolation_factor,
} from '#lib/fermi-surface/compute.ts'
import { parse_fermi_file } from '#lib/fermi-surface/parse.ts'
import type { BandGridData } from '#lib/fermi-surface/types.ts'
import { parse_chgcar } from '#lib/isosurface/parse.ts'
import { parse_cohpcar } from '#lib/spectral/lobster.ts'
import { JsonTree } from 'svelte-widgets/json-tree'
import { marching_cubes } from '#lib/marching-cubes.ts'
import { compute_msd } from '#lib/msd/compute-msd.ts'
import { compute_all_pair_rdfs } from '#lib/rdf/compute-rdf.ts'
import { compute_vacf } from '#lib/vacf/compute-vacf.ts'
import { type Vec2, type Vec3, reciprocal_lattice } from '#lib/math.ts'
import ScatterPlot from '#lib/plot/scatter/ScatterPlot.svelte'
import { bin_points } from '#lib/plot/scatter/adaptive-density.ts'
import { compute_label_positions } from '#lib/plot/core/utils/label-placement.ts'
import { get_coordination_colors } from '#lib/structure/atom-properties.ts'
import { create_bond_query, electroneg_ratio } from '#lib/structure/bonding.ts'
import type { BondNeighborQuery } from '#lib/structure/bonding.ts'
import { neighbor_query } from '#lib/structure/neighbor-list.ts'
import { compute_polyhedra } from '#lib/structure/polyhedra.ts'
import { merge_polyhedra_buffers } from '#lib/structure/polyhedra-render.ts'
import { make_supercell } from '#lib/structure/supercell.ts'
import HeatmapTable from '#lib/table/HeatmapTable.svelte'
import type { TrajectoryController } from '#lib/trajectory/index.ts'
import Trajectory from '#lib/trajectory/Trajectory.svelte'
import { trajectory_from_frames } from '#lib/trajectory/runs/memory.ts'
import { atom_range, frame_atom_batch, type ReadAtoms } from '#lib/trajectory/atom-batches.ts'
import { compute_hotspots } from '#lib/trajectory/hotspots.ts'
import { materialize_frame_result, type NumericFrame } from '#lib/trajectory/frame.ts'
import { open_trajectory } from '#lib/trajectory/open.ts'
import { MAX_STRING_CHARS } from '#lib/io/decompress.ts'
import { compute_xrd_pattern } from '#lib/xrd/compute-xrd.ts'
import {
  compute_pourbaix_diagram,
  energy_above_envelope,
  POURBAIX_DEFAULTS,
  pourbaix_domains,
} from '#lib/pourbaix/compute.ts'
import { pourbaix_systems, water_energy } from '#site/pourbaix.ts'
import { compute_wulff_shape } from '#lib/wulff/compute.ts'
import { wulff_examples } from '#site/wulff.ts'
import { compute_structure_diff } from '#lib/structure-diff/compute.ts'
import { compute_local_order } from '#lib/structure-id/compute-local-order.ts'
import { compute_structure_id } from '#lib/structure-id/compute-structure-id.ts'
import { match_lattices } from '#lib/interface/lattice-match.ts'
import { symmetry_elements_from_ops } from '#lib/symmetry/symmetry-elements.ts'
import { analyze_structure_symmetry, transform_cell } from '#lib/symmetry/analyze.ts'
import { structure_to_cif_str } from '#lib/structure/export.ts'
import Histogram from '#lib/plot/histogram/Histogram.svelte'
import type { SymmetryDataset } from '#lib/symmetry/index.ts'
import type { MoyoOperation } from '@spglib/moyo-wasm'
import { sanitize_html } from 'svelte-widgets/sanitize'
import { scaleLinear } from 'd3-scale'
import process from 'node:process'
import { type Component, flushSync, mount, tick, unmount } from 'svelte'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vite-plus/test'
import { make_rng } from './numeric-helpers.ts'
import { mount_sized } from './setup.ts'
import {
  IDENTITY_MATRIX3,
  make_crystal,
  make_molecule,
  make_position_stream,
  init_moyo_for_tests,
  make_rocksalt,
  make_struct,
  read_maybe_gz,
} from './test-fixtures.ts'
import {
  make_fcc,
  make_rock_salt,
  with_random_displacements,
} from './structure-id/lattices.ts'
import { thousand_site_crystal } from './structure/geometry-fixtures.ts'
import { make_session } from './structure/session-harness.svelte.ts'

// Each baseline is a case's median time over the median of the reference workload, timed
// right before every rep (see measure). Timing both together cancels the machine's speed and
// load, but not its architecture: on x64 CI the cases run at 0.39-0.93x their arm64 ratio, so
// each case keeps [arm64, x64] baselines. arm64: medians of 6 suite runs on an M4 Pro, Node
// 24.22, Vitest 5.1, happy-dom 21 (2026-12-02; within 0.86-1.18x of median at load 5-12). x64:
// medians of 3 GitHub ubuntu-latest CI runs (2026-12-02, within 1.2x of median), or the slower
// run for cases that settle at one of two speeds per process (marching cubes, make_supercell,
// neighbor_query k=16). Cases that had since sped up, never exceeding 0.95x in 21 x64 runs, were
// lowered to the slowest of those runs (2027-01-01). Re-measure when you speed a path
// up; never raise a baseline to pass a slow run. Notes give a case's time before the fix it
// guards, in ms on the machine of the day.
const BASELINES = {
  'ScatterPlot 100k points canvas mount': [4.63, 3.03],
  'Trajectory 100x64 mount': [4.13, 1.84],
  'Trajectory 100 frame switches': [1.51, 1.4],
  'JsonTree 2k keys mount': [38.5, 25.7],
  'HeatmapTable 10k x 30 virtual mount': [17.4, 11.3],
  'e_above_hull 10k ternary entries': [0.904, 0.441],
  'CHGCAR 80x80x96 parse': [1.58, 0.864],
  // 187 vs 116 ms when rows were split into token strings and number arrays first. Processes
  // settle at ~80 or ~120 ms (V8 tiering), so the slow mode sits at 1.45x this median.
  'COHPCAR 300 pairs x 2 spins x 2000 energies parse': [5.35, 3.55],
  // V8 tiering: processes used to settle at ~5 or 11-16 ms per rep
  'marching cubes 64^3': [0.349, 0.373],
  'neighbor_query 1792 sites': [0.161, 0.099],
  // V8 takes 5 reps to settle (39 to 16 ms): a median of 5 fell on either side of that, 15 don't
  'XRD 444 sites': [1, 0.69],
  // Wall-clock guards moved here from the default suite (they failed under CPU contention)
  'polyhedra 8000-site detect': [0.927, 0.537],
  'polyhedra 8000-site buffer merge': [0.14, 0.089],
  'quickhull 4D 775 entries': [0.47, 0.252],
  'density binning 1M points': [0.957, 0.366],
  'neighbor_query 39304 sites + flyaway atom': [1.37, 0.733],
  'coordination colors 27000 atoms': [0.234, 0.117],
  'make_supercell 1000 sites x 3x3x3': [0.432, 0.284],
  'hotspots 1M atoms x 4 frames': [13.3, 7.67],
  // 171 vs 20 ms with per-atom element and velocity-source lookups
  'frame_atom_batch 50k atoms x 20 frames': [0.677, 0.467],
  // 538 MB: 21k frames of 1000 atoms, opened indexed
  'XYZ Blob past the string limit open': [21.5, 17.2],
  'Fermi Cu 25^3 d-band hover sweep': [1.56, 0.85],
  // BZ: 68 vs 12.5 ms before the flat beyond-plane rows; formulas: two DOMPurify passes each
  'BZ order 3 fcc vertices': [1.05, 0.425],
  'sanitize_html 20k distinct formulas': [2.61, 1.21],
  // 960 vs 265 ms before the anneal queried labels and markers through their own grids
  'label placement 300 labels': [16.1, 9.87],
  // ~50 s before kept matches were indexed by von Mises bucket for the duplicate check
  'lattice match 2000 A^2 unbounded': [48.1, 25.8],
  // 614 vs 182 ms with per-candidate allocations in the glide reduction
  'symmetry elements 41472 ops': [21.3, 12.3],
  // ~4 s copying the session's write back through the host's $state proxy on release
  'Structure 97k-atom drag frame + release': [1.16, 0.666],
  // a full neighbor search takes ~9x as long
  'drag bond neighbor query 97k atoms': [0.948, 0.37],
  // V8 tiering split processes at ~4.2 or ~7.5 ms before the envelope read packed coefficients
  'Pourbaix Fe 21 slider ticks + heatmap': [0.251, 0.13],
  // the index pass on 444 sites took 4.1 vs 0.18 ms recomputing the atom spacing per site
  'structure diff 1000 sites index + shuffled': [2.53, 1.71],
  // 3.5 vs 1.3 ms per tick (Chrome) rerunning the point-group checks on every energy edit
  'Wulff Ir 21 slider ticks': [2.64, 1.6],
  // formerly 3 s and 1.1 s
  'neighbor_query k=16 4913 sites + flyaway atom': [0.815, 0.524],
  // x64: median of 8 CI runs on unchanged code (0.52-0.89, highest on the fastest references)
  'transform_cell 4000 sites with site properties': [0.645, 0.6],
  'symmetrized CIF 216-site rock salt supercell': [2.66, 1.51],
  'Histogram 100k values x 5000 bins mount': [22.9, 15.3],
  // x64 from a single CI run (2026-12-16) from here on
  'XDATCAR 400k atom rows open': [4.64, 2.92],
  'LAMMPS dump 400k atom rows open': [20.5, 4.73],
  'MSD 2000 frames x 200 atoms': [2.4, 1.66],
  'VACF 2000 frames x 200 atoms': [1.99, 1.78],
  'pair RDFs 4096 sites': [2.8, 2.09],
  'local order 4096 sites': [1.1, 0.588],
  'structure ID 4096 sites': [0.865, 0.459],
  'bonds 13824 sites': [0.954, 0.527],
} as const
type Case = keyof typeof BASELINES
const ARCH_COLUMN = { arm64: 0, x64: 1 }[process.arch as string]
if (ARCH_COLUMN === undefined) throw new Error(`no perf baselines for ${process.arch}`)
const baseline = (name: Case): number => BASELINES[name][ARCH_COLUMN]
// Under 2x so an injected 2x slowdown fails even in a run that drew a fast reference
const BAND = 1.75
// The 538 MB Blob open is GC and memory-bandwidth bound, which the CPU-bound reference doesn't
// track: CI took 1.9-2.5x its old scaled baseline vs 0.9x locally. Lattice matching allocates
// ~19k matches and drifts the same way: x64 CI ran 1.0-1.9x its baseline on unchanged code, its
// worst runs drawing the fastest references; 2.5x still fails the ~30x quadratic duplicate check
// CHGCAR parsing too: 0.87-1.80x over 36 CI runs (median 1.37x on fast references, 1.13x on
// slow ones), so 2x still fails a 2x slowdown in a typical run
const CASE_BANDS: Partial<Record<Case, number>> = {
  'XYZ Blob past the string limit open': 4,
  'lattice match 2000 A^2 unbounded': 2.5,
  'CHGCAR 80x80x96 parse': 2,
}

const median = (values: number[]): number =>
  values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)]

type Timing = { name: Case; median_ms: number; reference_ms: number }
const over_baseline = ({ name, median_ms, reference_ms }: Timing): number =>
  median_ms / reference_ms / baseline(name)

// Some CI machines slow most cases but not the CPU-bound reference: the median case took
// 0.88-1.37x its baseline over 21 runs, the slowest failing two cases on unchanged code. So
// cases are judged relative to the median one, which has to stay within BAND itself to catch a
// change that slows most of them. A filtered run has too few cases to tell the two apart.
const slow_cases = (timings: Timing[]): string[] => {
  const complete = timings.length === Object.keys(BASELINES).length
  const run_factor = complete ? median(timings.map(over_baseline)) : 1
  const slow = timings.flatMap((timing) => {
    const { name, median_ms, reference_ms } = timing
    const factor = over_baseline(timing) / run_factor
    const band = CASE_BANDS[name] ?? BAND
    if (factor <= band) return []
    return `${name}: ${median_ms.toFixed(1)} ms (reference ${reference_ms.toFixed(1)} ms) is ${factor.toFixed(2)}x its baseline, over ${band}x`
  })
  if (run_factor > BAND)
    slow.unshift(`the median case is ${run_factor.toFixed(2)}x its baseline, over ${BAND}x`)
  return slow
}

const time_once = async (run: () => unknown): Promise<number> => {
  const start = performance.now()
  await run()
  return performance.now() - start
}

// === one seeded generator per subsystem ===

const make_series = (n_points: number) => {
  const rng = make_rng(1)
  return {
    x: Array.from({ length: n_points }, (_, idx) => idx + rng()),
    y: Array.from({ length: n_points }, () => rng() * 100),
  }
}

const make_frames = (n_frames: number, n_atoms: number) => {
  const rng = make_rng(2)
  const cell = 12
  const base = Array.from({ length: n_atoms }, () => [rng(), rng(), rng()] as Vec3)
  return Array.from({ length: n_frames }, (_, frame_idx) => ({
    step: frame_idx,
    metadata: { energy: -100 - rng(), force_max: rng(), volume: cell ** 3 },
    structure: make_crystal(
      cell,
      base.map((abc, atom_idx) => ({
        element: atom_idx % 3 === 0 ? `Fe` : `O`,
        abc: abc.map((coord) => (coord + 0.01 * frame_idx * rng()) % 1) as Vec3,
      })),
    ),
  }))
}

const make_json = (n_keys: number): Record<string, unknown> => {
  const rng = make_rng(3)
  const value: Record<string, unknown> = {}
  for (let idx = 0; idx < n_keys; idx++) {
    const kind = idx % 4
    value[`key_${idx}`] =
      kind === 0
        ? rng() * 1e3
        : kind === 1
          ? `text ${idx}`
          : kind === 2
            ? rng() > 0.5
            : { nested: rng(), list: [rng(), rng()] }
  }
  return value
}

const make_table = (n_rows: number, n_cols: number) => {
  const rng = make_rng(4)
  const columns = Array.from({ length: n_cols }, (_, idx) => ({
    id: `col_${idx}`,
    label: `col_${idx}`,
    color_scale: idx % 3 === 0 ? (`interpolateViridis` as const) : undefined,
    pin: idx === 0 ? (`left` as const) : undefined,
  }))
  const data: RowData[] = Array.from({ length: n_rows }, (_, row_idx) =>
    Object.fromEntries(
      columns.map((col, col_idx) => [
        col.label,
        col_idx === 1 ? `name_${row_idx}` : Math.round(rng() * 1e4) / 10,
      ]),
    ),
  )
  return { columns, data }
}

const make_entries = (
  n_entries: number,
  elements: ElementSymbol[] = [`Li`, `Fe`, `O`],
): PhaseData[] => {
  const rng = make_rng(5)
  const entries: PhaseData[] = elements.map((element) => ({
    composition: { [element]: 1 },
    energy: -2 - rng(),
    entry_id: element,
  }))
  while (entries.length < n_entries) {
    const counts = elements.map(() => Math.floor(rng() * 6))
    const n_atoms = counts.reduce((sum, count) => sum + count, 0)
    if (n_atoms === 0) continue
    entries.push({
      composition: Object.fromEntries(
        elements.flatMap((element, idx) => (counts[idx] ? [[element, counts[idx]]] : [])),
      ),
      energy: n_atoms * (-2.5 + 0.8 * rng()),
      entry_id: `entry-${entries.length}`,
    })
  }
  return entries
}

// A LOBSTER COHPCAR in its fixed-width layout: `n_pairs` pairs, both spins (22 MB at 300 x 2000)
const make_cohpcar = (n_pairs: number, n_energies: number): string => {
  const rng = make_rng(7)
  const n_values = 4 * (n_pairs + 1)
  const pair_lines = Array.from(
    { length: n_pairs },
    (_, idx) => `No.${idx + 1}:Bi1->Se7(2.88)`,
  )
  const rows = Array.from({ length: n_energies }, (_, row) => {
    const values = Array.from({ length: n_values }, () => (rng() - 0.5).toFixed(5).padStart(8))
    return `${(-10 + (15 * row) / n_energies).toFixed(5).padStart(9)} ${values.join(` `)}`
  })
  return [
    `COHPCAR.lobster`,
    `${n_pairs + 1} 2 ${n_energies} -10 5 1.2`,
    `Average`,
    ...pair_lines,
    ...rows,
  ].join(`\n`)
}

const make_chgcar = (dims: Vec3): string => {
  const rng = make_rng(6)
  const [n_x, n_y, n_z] = dims
  const lines = [
    `synthetic`,
    `1.0`,
    `  8.0 0.0 0.0`,
    `  0.0 8.0 0.0`,
    `  0.0 0.0 8.0`,
    `  Si`,
    `  8`,
    `Direct`,
    ...Array.from(
      { length: 8 },
      () => `  ${rng().toFixed(6)} ${rng().toFixed(6)} ${rng().toFixed(6)}`,
    ),
    ``,
    `  ${n_x} ${n_y} ${n_z}`,
  ]
  const n_values = n_x * n_y * n_z
  for (let start = 0; start < n_values; start += 5) {
    lines.push(
      Array.from({ length: Math.min(5, n_values - start) }, () =>
        (rng() * 10).toExponential(11).replace(`e`, `E`),
      ).join(` `),
    )
  }
  return `${lines.join(`\n`)}\n`
}

// Gyroid-like field: a single connected surface through the whole grid, so every cube
// row does real work instead of the empty-cell fast path.
const make_grid = (size: number) => {
  const values = new Float32Array(size ** 3)
  const two_pi = (2 * Math.PI) / size
  for (let x_idx = 0; x_idx < size; x_idx++) {
    for (let y_idx = 0; y_idx < size; y_idx++) {
      for (let z_idx = 0; z_idx < size; z_idx++) {
        values[(x_idx * size + y_idx) * size + z_idx] =
          Math.sin(two_pi * x_idx) * Math.cos(two_pi * y_idx) +
          Math.sin(two_pi * y_idx) * Math.cos(two_pi * z_idx) +
          Math.sin(two_pi * z_idx) * Math.cos(two_pi * x_idx)
      }
    }
  }
  return { values, dims: [size, size, size] as Vec3, order: `z_fastest` as const }
}

// Disordered three-element cell at a metallic density, so XRD sees many weak reflections
// rather than a handful of sharp ones
const make_disordered_cell = (n_sites: number) => {
  const rng = make_rng(9)
  const elements = [`Ti`, `Ni`, `Sn`]
  return make_crystal(
    (n_sites / 0.06) ** (1 / 3),
    Array.from({ length: n_sites }, (_, idx) => ({
      element: elements[idx % elements.length],
      abc: [rng(), rng(), rng()] as Vec3,
    })),
  )
}

// 4D hull input: barycentric composition (3 free coordinates) plus energy per atom. The
// energy is a bowl (deepest at equal mixing) plus noise, so the lower hull has many facets
// rather than the single simplex a random cloud above the elements would give.
const make_hull_points = (n_entries: number): number[][] => {
  const elements: ElementSymbol[] = [`Li`, `Co`, `Ni`, `O`]
  const rng = make_rng(7)
  return make_entries(n_entries, elements).map((entry) => {
    const fractions = composition_to_barycentric_nd(entry.composition, elements)
    const bowl = 1 - fractions.reduce((sum, frac) => sum + frac ** 2, 0)
    return [...fractions.slice(1), -2.5 - 1.5 * bowl + 0.2 * rng()]
  })
}

// 1M points spread over a 512x512 bin grid: every bin row sees traffic
const make_dense_series = (n_points: number) => {
  const coord_x = new Float32Array(n_points)
  const coord_y = new Float32Array(n_points)
  for (let idx = 0; idx < n_points; idx++) {
    coord_x[idx] = (idx % 10_000) / 10_000
    coord_y[idx] = ((idx * 48_271) % 1_000_000) / 1_000_000
  }
  return [{ x: coord_x, y: coord_y }]
}

// Cartesian positions of an `edge`^3 cubic grid with the given spacing
const cubic_grid = (edge: number, spacing: number): Vec3[] =>
  Array.from({ length: edge ** 3 }, (_, idx) => [
    (idx % edge) * spacing,
    (Math.floor(idx / edge) % edge) * spacing,
    Math.floor(idx / edge ** 2) * spacing,
  ])

// A cubic cluster of `edge`^3 atoms at 1.1 A plus one atom ejected `far` A away along x (an
// MD blow-up frame). The stretched bounding box must not degrade the neighbour grid: a
// cubic bin widened until the grid fits put the whole cluster in one bin and made the sweep
// O(n^2) (50k atoms: 0.1 -> 4 s).
const make_flyaway_cloud = (edge: number, far: number) =>
  make_molecule([...cubic_grid(edge, 1.1), [far, 0, 0] as Vec3].map((xyz) => [`C`, xyz]))

// === harness ===

const mounted: ReturnType<typeof mount>[] = []
const target = () => {
  const element = document.createElement(`div`)
  document.body.append(element)
  return element
}
const cleanup = async () => {
  for (const component of mounted.splice(0)) await unmount(component)
  document.body.innerHTML = ``
}

// Arithmetic and an in-place sort (~16 ms on an M4 Pro), timed before every rep of every case
// so the two medians see the same machine and the same load. It allocates nothing: an
// allocating reference collected the garbage of the case rep before it, so a case that doubled
// its garbage slowed the reference too and hid part of its own slowdown (a 2x JsonTree mount
// read as 1.3x). Forcing a GC between reps instead made every rep run 2-4x slower.
const reference_keys = new Float64Array(2e5)
const reference_workload = () => {
  let acc = 0
  for (let idx = 1; idx < 1e7; idx++) acc += Math.sqrt(idx) / (1 + (idx % 7))
  for (let idx = 0; idx < reference_keys.length; idx++)
    reference_keys[idx] = (idx * 7919) % 1009
  reference_keys.sort()
  return acc + reference_keys[0]
}

const results: Timing[] = []

const one_slow = [expect.stringMatching(/^quickhull .* 2\.00x/)]
test.each([
  [`a slow machine`, 1.5, 1, []],
  [`a fast machine`, 0.8, 1, []],
  [`one case at 2x`, 1, 2, one_slow],
  [`one case at 2x on a slow machine`, 1.5, 2, one_slow],
  [`one case at 2x on a fast machine`, 0.8, 2, one_slow],
  [`every case at 2x`, 2, 1, [expect.stringMatching(/^the median case is 2\.00x/)]],
])(`%s is judged by its own and the overall slowdown`, (_, all, one, expected) => {
  const timings = (Object.keys(BASELINES) as Case[]).map((name) => {
    const own = name.startsWith(`quickhull`) ? one : 1
    return { name, median_ms: baseline(name) * all * own, reference_ms: 1 }
  })
  expect(slow_cases(timings)).toStrictEqual(expected)
  const filtered = timings.filter(({ name }) => name.startsWith(`quickhull`))
  expect(slow_cases(filtered)).toHaveLength(all * one > BAND ? 1 : 0)
})

// 5 reps of a ~1 s mount plus cleanup can exceed the 10 s test timeout on a loaded runner
describe(`perf baselines`, { timeout: 120_000 }, () => {
  // JIT warm-up: the first call runs unoptimized and would skew the median
  beforeAll(() => void reference_workload())
  // happy-dom has no 2D context; canvas markers and tick-label measurement both need one
  beforeEach(() => {
    const stubs =
      `save restore setTransform clearRect scale beginPath rect clip moveTo lineTo arc fill stroke`.split(
        ` `,
      )
    vi.spyOn(HTMLCanvasElement.prototype, `getContext`).mockReturnValue({
      font: ``,
      measureText: (text: string) => ({ width: 6 * text.length }),
      ...Object.fromEntries(stubs.map((name) => [name, () => undefined])),
    } as unknown as CanvasRenderingContext2D)
  })
  afterEach(cleanup)
  afterAll(() => {
    const rows = results.map(
      ({ name, median_ms, reference_ms }) =>
        `${name.padEnd(48)} ${median_ms.toFixed(1).padStart(7)} ms / ${reference_ms.toFixed(1)} ms = ${(median_ms / reference_ms).toFixed(3).padStart(7)} (baseline ${baseline(name)})`,
    )
    console.info(`perf baselines (case / reference medians):\n${rows.join(`\n`)}`)
    const slow = slow_cases(results)
    if (slow.length > 0) throw new Error(`Slower than allowed:\n${slow.join(`\n`)}`)
  })

  const record = (name: Case, timings: number[], reference_timings: number[]) => {
    const timing = {
      name,
      median_ms: median(timings),
      reference_ms: median(reference_timings),
    }
    results.push(timing)
    // no allowed run is slow enough to excuse more, so a blow-up fails its own test
    expect(over_baseline(timing)).toBeLessThanOrEqual(BAND * (CASE_BANDS[name] ?? BAND))
  }

  // `reps` trades runtime for noise rejection: cases over 1.5x the reference get 5, others 15
  const measure = async (
    name: Case,
    run: () => unknown,
    reps = BASELINES[name][0] > 1.5 ? 5 : 15, // arm64 column: same rep counts on every machine
  ) => {
    const [timings, reference_timings]: number[][] = [[], []]
    for (let rep = 0; rep < reps; rep++) {
      reference_timings.push(await time_once(reference_workload))
      timings.push(await time_once(run))
      await cleanup()
    }
    // Per-rep timings for re-baselining: MATTERVIZ_PERF_DEBUG=1
    if (process.env.MATTERVIZ_PERF_DEBUG) {
      console.info(name, timings.map((timing) => timing.toFixed(1)).join(` `))
    }
    record(name, timings, reference_timings)
  }

  test(`ScatterPlot 100k points canvas mount`, async () => {
    const series = [make_series(100_000)]
    await measure(`ScatterPlot 100k points canvas mount`, async () => {
      const plot = await mount_sized(
        ScatterPlot,
        { series, marker_renderer: `canvas` },
        { selector: `.scatter`, on_mount: (component) => mounted.push(component) },
      )
      expect(plot.querySelector(`canvas.marker-canvas`)).not.toBeNull()
    })
  })

  test(`Trajectory mount and frame switches`, async () => {
    const frames = make_frames(100, 64)
    const run = trajectory_from_frames(frames, {
      provenance: { filename: `synthetic.extxyz`, format: `xyz`, source_bytes: 0 },
    })
    const held: { controller: TrajectoryController | null } = { controller: null }
    const mount_trajectory = () => {
      mounted.push(
        mount(Trajectory, {
          target: target(),
          props: {
            trajectory: run,
            show_controls: `always`,
            on_controller: (next: TrajectoryController | null) => (held.controller = next),
          },
        }),
      )
      flushSync()
      expect(held.controller?.state().total_frames).toBe(frames.length)
    }
    await measure(`Trajectory 100x64 mount`, mount_trajectory)

    const [switch_timings, reference_timings]: number[][] = [[], []]
    for (let rep = 0; rep < 5; rep++) {
      mount_trajectory()
      await tick()
      reference_timings.push(await time_once(reference_workload))
      switch_timings.push(
        await time_once(async () => {
          for (let step = 1; step <= 100; step++) {
            held.controller?.set_step(step % frames.length)
            flushSync()
            await tick()
          }
        }),
      )
      expect(held.controller?.state().current_step_idx).toBe(100 % frames.length)
      await cleanup()
    }
    record(`Trajectory 100 frame switches`, switch_timings, reference_timings)
  })

  // #438 timed 10k keys in a browser; happy-dom spends ~30 KB of heap per rendered element
  // (7 per key), so 10k keys would blow the 4 GB worker heap. 2k keys is the same code path.
  test(`JsonTree 2k keys mount`, async () => {
    // JsonNode pages children 100 at a time, so spread the 2k keys over 20 expanded groups
    const value = Object.fromEntries(
      Array.from({ length: 20 }, (_, idx) => [`group_${idx}`, make_json(100)]),
    )
    await measure(`JsonTree 2k keys mount`, () => {
      // default auto_fold_objects (20) would collapse the groups and render one node each
      mounted.push(
        mount(JsonTree, {
          target: target(),
          props: { value, default_fold_level: 2, auto_fold_objects: Infinity },
        }),
      )
      flushSync()
      expect(document.querySelectorAll(`.json-node`).length).toBeGreaterThanOrEqual(2000)
    })
  })

  test(`HeatmapTable 10k x 30 virtual mount`, async () => {
    const { columns, data } = make_table(10_000, 30)
    const props = { data, columns, virtual: true, show_row_numbers: true }
    await measure(`HeatmapTable 10k x 30 virtual mount`, async () => {
      mounted.push(mount(HeatmapTable as Component<typeof props>, { target: target(), props }))
      flushSync()
      await tick()
      // data rows, not the virtual spacers (which also render as <tr>)
      expect(document.querySelectorAll(`tbody tr[data-row-idx]`).length).toBeGreaterThan(0)
    })
  })

  // Large enough that the median is work, not GC noise: a ~3 ms unit sat at 1.3-1.4x its
  // scaled baseline on CI while every other case sat near 1x. Baseline measured in suite
  // order (after the mounts above, which leave the heap fuller than an isolated run: 26 vs 20 ms)
  test(`e_above_hull 10k ternary entries`, async () => {
    const entries = make_entries(10_000)
    await measure(`e_above_hull 10k ternary entries`, () => {
      const distances = compute_e_above_hull(entries, entries)
      expect(distances).toHaveLength(10_000)
      expect(distances.every((dist) => dist >= 0)).toBe(true)
    })
  })

  test(`CHGCAR 80x80x96 parse`, async () => {
    const text = make_chgcar([80, 80, 96])
    await measure(`CHGCAR 80x80x96 parse`, () => {
      const parsed = parse_chgcar(text)
      expect(parsed?.volumes[0].dims).toStrictEqual([80, 80, 96])
    })
  })

  test(`COHPCAR 300 pairs x 2 spins x 2000 energies parse`, async () => {
    const text = make_cohpcar(300, 2000)
    await measure(`COHPCAR 300 pairs x 2 spins x 2000 energies parse`, () => {
      expect(parse_cohpcar(text, `COHP`).bonds).toHaveLength(300)
    })
  })

  test(`marching cubes 64^3`, async () => {
    const grid = make_grid(64)
    await measure(`marching cubes 64^3`, () => {
      const { positions, indices } = marching_cubes(grid, 0, IDENTITY_MATRIX3)
      expect(positions.length).toBeGreaterThan(3 * 10_000)
      expect(indices.length % 3).toBe(0)
    })
  })

  test(`neighbor_query 1792 sites`, async () => {
    // jittered 8x8x7 fcc supercell (4 atoms per conventional cell, a = 4.05 A)
    const structure = with_random_displacements(make_fcc([8, 8, 7], 4.05), 0.04, 8)
    expect(structure.sites).toHaveLength(1792)
    await measure(`neighbor_query 1792 sites`, () => {
      const list = neighbor_query(structure, { cutoff: 3.2 })
      // fcc first shell: 12 neighbours per site inside 3.2 A for a = 4.05 A
      expect(list.offsets[1792]).toBe(12 * 1792)
    })
  })

  // The conventional/primitive cell view copies each site's properties from its nearest input
  // site: here the input cell itself, reversed, as moyo returns for a P1 cell
  test(`transform_cell 4000 sites with site properties`, async () => {
    const rng = make_rng(5)
    const sites = Array.from({ length: 4000 }, (_, tag) => ({
      element: `Si` as const,
      abc: [rng(), rng(), rng()] as Vec3,
      properties: { tag, force: [0.1, 0.2, 0.3] },
    }))
    const structure = make_crystal(Math.cbrt(4000 * 15), sites)
    const positions = sites.map((site) => site.abc).toReversed()
    const [eye, numbers] = [IDENTITY_MATRIX3.flat(), positions.map(() => 14)]
    const { matrix } = structure.lattice
    const sym_data = {
      std_cell: { lattice: { basis: matrix.flat() }, positions, numbers },
      input_cell: { lattice: matrix, positions, numbers },
      std_linear: eye,
      std_origin_shift: [0, 0, 0],
      std_rotation_matrix: eye,
    } as unknown as SymmetryDataset
    await measure(`transform_cell 4000 sites with site properties`, () => {
      const { sites: transformed } = transform_cell(structure, `conventional`, sym_data)
      expect(transformed[0].properties.tag).toBe(3999)
    })
  })

  // 5184 operations (192 x 27 translations) over two 108-site orbits: an operation is dropped
  // at the first orbit member nearer its image than the representative
  test(`symmetrized CIF 216-site rock salt supercell`, async () => {
    await init_moyo_for_tests()
    const structure = make_supercell(make_rocksalt(5.64), `3x3x3`)
    const sym_data = await analyze_structure_symmetry(structure)
    expect(sym_data.operations).toHaveLength(5184)
    await measure(`symmetrized CIF 216-site rock salt supercell`, () => {
      expect(structure_to_cif_str(structure, sym_data)).toContain(`_space_group_IT_number 225`)
    })
  })

  // Bar geometry is one pass per series: per-bar derived values tracking the shared scales
  // made mounting (and every pan frame) mark thousands of reactions
  test(`Histogram 100k values x 5000 bins mount`, async () => {
    const rng = make_rng(11)
    const values = Array.from({ length: 100_000 }, () => rng() + rng() + rng())
    await measure(`Histogram 100k values x 5000 bins mount`, async () => {
      const plot = await mount_sized(
        Histogram,
        { series: [{ values, label: `samples` }], bins: 5000 },
        { selector: `.histogram`, on_mount: (component) => mounted.push(component) },
      )
      expect(plot.querySelectorAll(`g.histogram-series path`).length).toBeGreaterThan(4000)
    })
  })

  test(`XRD 444 sites`, async () => {
    const structure = make_disordered_cell(444)
    await measure(`XRD 444 sites`, () => {
      const pattern = compute_xrd_pattern(structure, { wavelength: `CuKa` })
      expect(pattern.x.length).toBeGreaterThan(0)
    })
  })

  // Detection is linear in site count; an accidental O(N^2) over sites or bonds lands near
  // 8x the 1000-site cost per site, far outside the 2x band
  test(`polyhedra 10x10x10 rocksalt supercell (8000 sites)`, async () => {
    const supercell = make_supercell(make_rocksalt(), [10, 10, 10])
    const bonds = electroneg_ratio(supercell)
    const polyhedra = compute_polyhedra(supercell, bonds)
    expect(polyhedra.length).toBeGreaterThan(500) // most interior Na render
    await measure(`polyhedra 8000-site detect`, () => {
      expect(compute_polyhedra(supercell, bonds)).toHaveLength(polyhedra.length)
    })
    await measure(`polyhedra 8000-site buffer merge`, () => {
      expect(
        merge_polyhedra_buffers(polyhedra, { mode: `custom`, color: `#ff0000` })
          .triangle_count,
      ).toBeGreaterThan(0)
    })
  })

  test(`quickhull 4D 775 entries`, async () => {
    const points = make_hull_points(775)
    await measure(`quickhull 4D 775 entries`, () => {
      expect(compute_lower_hull_nd(points).length).toBeGreaterThan(20)
    })
  })

  // What one log a sweep recomputes per tick: planes, the visible domains and the 180x120
  // stability heatmap values
  test(`Pourbaix Fe 21 slider ticks + heatmap`, async () => {
    const { entries } = pourbaix_systems[`Fe–H2O`]
    const { ph_range, potential_range } = POURBAIX_DEFAULTS
    const window: [Vec2, Vec2] = [ph_range, potential_range]
    await measure(`Pourbaix Fe 21 slider ticks + heatmap`, () => {
      for (let step = 0; step <= 20; step++) {
        const config = { water_energy, log_conc: -10 + step / 2 }
        const data = compute_pourbaix_diagram(entries, config)
        expect(pourbaix_domains(data.planes, ...window).length).toBeGreaterThan(3)
        energy_above_envelope(data.planes, data.planes[4], window, [180, 120])
      }
    })
  })

  // A γ slider sweep on the demo's 13 Ir families (290 planes): the symmetry expansion is cached
  // across ticks, so each one is the dual hull, corners, facet polygons and statistics
  test(`Wulff Ir 21 slider ticks`, async () => {
    const [{ lattice, facets }] = wulff_examples
    await measure(`Wulff Ir 21 slider ticks`, () => {
      for (let tick_idx = 0; tick_idx <= 20; tick_idx++) {
        const energy = 2.2 + tick_idx * 0.01 // {111} sweeps through the other families' range
        const shape = compute_wulff_shape(lattice, facets.with(2, { ...facets[2], energy }))
        expect(shape.facets.length).toBeGreaterThan(30)
      }
    })
  })

  test(`BZ order 3 fcc vertices`, async () => {
    const k_lattice = reciprocal_lattice([
      [0, 2, 2],
      [2, 0, 2],
      [2, 2, 0],
    ])
    await measure(`BZ order 3 fcc vertices`, () => {
      expect(generate_bz_vertices(k_lattice, 3)).toHaveLength(86)
    })
  })

  // Formula markup is a DOMPurify fixed point, so a table of distinct formulas must not pay
  // two sanitizer passes per cell. A fresh batch per rep keeps the result cache cold.
  let formula_batch = 0
  test(`sanitize_html 20k distinct formulas`, async () => {
    await measure(`sanitize_html 20k distinct formulas`, () => {
      formula_batch += 1
      const formulas = Array.from(
        { length: 20_000 },
        (_, idx) => `Li<sub>${idx}</sub>Fe<sub>${formula_batch}</sub>O<sub>4</sub>`,
      )
      expect(formulas.map(sanitize_html)).toStrictEqual(formulas)
    })
  })

  // The anneal scores each move against nearby markers and labels only; growing every query by
  // the furthest any label strayed from its anchor scanned ~10x the candidates (2.4x slower here)
  test(`label placement 300 labels`, async () => {
    const rng = make_rng(9)
    const filtered_data = Array.from({ length: 300 }, (_, point_idx) => ({
      x: rng() * 100,
      y: rng() * 100,
      series_idx: 0,
      point_idx,
      point_label: {
        text: `label ${point_idx}`,
        auto_placement: true,
        size: { width: 20 + rng() * 40, height: 12 },
      },
      point_style: { radius: 2 + rng() * 4 },
    }))
    const scale = scaleLinear().domain([0, 100]).range([50, 750])
    const scales = { x: scale, y: scale, x2: scale, y2: scale }
    const bounds = { width: 800, height: 800, pad: { t: 40, b: 40, l: 40, r: 40 } }
    await measure(`label placement 300 labels`, () => {
      const positions = compute_label_positions([{ filtered_data }], {}, scales, bounds)
      expect(Object.keys(positions)).toHaveLength(300)
    })
  })

  test(`density binning 1M points`, async () => {
    const series = make_dense_series(1_000_000)
    await measure(`density binning 1M points`, () => {
      const result = bin_points(series, [0, 1], [0, 1], 512, 512)
      expect(result.visible_count).toBe(1_000_000)
    })
  })

  test(`hotspots 1M atoms x 4 frames`, async () => {
    const n_atoms = 1_000_000
    const positions = new Float64Array(n_atoms * 3)
    const velocities = new Float64Array(n_atoms * 3)
    for (let atom_idx = 0; atom_idx < n_atoms; atom_idx++) {
      const offset = atom_idx * 3
      positions[offset] = (atom_idx % 100) + 0.5
      positions[offset + 1] = (Math.floor(atom_idx / 100) % 100) + 0.5
      positions[offset + 2] = Math.floor(atom_idx / 10_000) + 0.5
      velocities[offset] = atom_idx % 2 ? 1 : -1
    }
    const read_atoms: ReadAtoms = (options) => {
      const { start, count } = atom_range(n_atoms, options)
      return {
        positions: positions.slice(start * 3, (start + count) * 3),
        velocities: velocities.slice(start * 3, (start + count) * 3),
        masses: new Float64Array(count).fill(28),
        atomic_numbers: new Uint8Array(count).fill(14),
        total_atoms: n_atoms,
        start,
        step: options.frame_idx,
        origin: [0, 0, 0],
        cell: [
          [100, 0, 0],
          [0, 100, 0],
          [0, 0, 100],
        ],
        pbc: [false, false, false],
      }
    }
    // Each bin has 125 atoms, mean velocity +/-0.2, and variance 1 - 0.2^2 = 0.96.
    const expected_mean = (0.5 * 28 * 1.66053906892e-27 * 100 ** 2 * 0.96) / 1.602176634e-19
    await measure(`hotspots 1M atoms x 4 frames`, async () => {
      const result = await compute_hotspots(4, read_atoms, {
        bins: 20,
        velocity_unit: `A/ps`,
        mass_unit: `amu`,
        motion: `local`,
      })
      expect(result.population).toStrictEqual(new Float64Array(20 ** 3).fill(375))
      const max_error = result.energy.reduce(
        (largest, energy) => Math.max(largest, Math.abs(energy / 375 - expected_mean)),
        0,
      )
      // Allow 16 f64 eps for the weighted variance and summation, not a physical tolerance.
      expect(max_error).toBeLessThanOrEqual(16 * Number.EPSILON * expected_mean)
    })
  })

  // Packed MD frames: atomic-number bytes, one velocity vector column, standard masses
  test(`frame_atom_batch 50k atoms x 20 frames`, async () => {
    const [n_atoms, rng] = [50_000, make_rng(9)]
    const sites = Uint8Array.from({ length: n_atoms }, () => 1 + Math.floor(rng() * 90))
    const coordinates = Float64Array.from({ length: n_atoms * 9 }, () => rng() * 10)
    const frame: NumericFrame = {
      header: { step: 0 },
      structure: {},
      sites,
      vector_keys: [`velocity`],
      coordinates,
    }
    const query = { frame_idx: 0, velocity_key: `velocity`, mass_source: `standard` } as const
    const read_frames = () => {
      for (let rep = 0; rep < 20; rep++)
        expect(frame_atom_batch(frame, query).velocities?.[3]).toBe(coordinates[15])
    }
    read_frames() // JIT warm-up: the first pass runs unoptimized
    await measure(`frame_atom_batch 50k atoms x 20 frames`, read_frames)
  })

  test(`neighbor_query 39304 sites + flyaway atom`, async () => {
    const edge = 34
    const cloud = make_flyaway_cloud(edge, 1e9)
    await measure(`neighbor_query 39304 sites + flyaway atom`, () => {
      const list = neighbor_query(cloud, { cutoff: 1.2 })
      // cubic grid at 1.1 A: 3 edge^2 (edge - 1) axis-adjacent pairs, each listed from both ends
      expect(list.neighbors).toHaveLength(6 * edge ** 2 * (edge - 1))
    })
  })

  // one center short of k grew every center's radius until it held k too (3 s)
  test(`neighbor_query k=16 4913 sites + flyaway atom`, async () => {
    const cloud = make_flyaway_cloud(17, 16 * 1.1 + 10)
    await measure(`neighbor_query k=16 4913 sites + flyaway atom`, () => {
      expect(neighbor_query(cloud, { k: 16 }).offsets[4914]).toBe(16 * 4914)
    })
  })

  // A drag frame and its release at 97k atoms read the session's own write back as built: copying
  // it back through the host's $state proxy took ~4 s per release
  test(`Structure 97k-atom drag frame + release`, async () => {
    const { session } = make_session({
      structure: make_molecule(cubic_grid(46, 1.5).map((xyz) => [`C`, xyz])),
      measure_mode: `edit-atoms`,
    })
    await measure(`Structure 97k-atom drag frame + release`, () => {
      session.dragging_atoms = true
      session.move_sites([0], [0.1, 0, 0])
      flushSync()
      session.dragging_atoms = false
      flushSync()
      expect(session.displayed_structure?.sites).toHaveLength(46 ** 3)
    })
  })

  // A drag step re-queries only pairs touching the moved site. Only the neighbor search is
  // timed: perception reruns in full, which halves the gap to a full search in the total.
  test(`drag bond neighbor query 97k atoms`, async () => {
    const base = make_molecule(cubic_grid(46, 1.5).map((xyz) => [`C`, xyz]))
    const query = create_bond_query()
    const [timings, reference_timings]: number[][] = [[], []]
    const timed: BondNeighborQuery = (...args) => {
      const start = performance.now()
      const list = query(...args)
      timings.push(performance.now() - start)
      return list
    }
    electroneg_ratio(base, {}, query) // the drag's first frame runs the full search
    for (let step = 0; step < 15; step++) {
      const sites = base.sites.slice()
      const [x, y, z] = sites[0].xyz
      // every step moves on: a step back onto the full search's positions re-queries nothing
      sites[0] = { ...sites[0], xyz: [x + 0.01 * (step + 1), y, z] }
      reference_timings.push(await time_once(reference_workload))
      expect(electroneg_ratio({ ...base, sites }, {}, timed).length).toBeGreaterThan(1e5)
    }
    record(`drag bond neighbor query 97k atoms`, timings, reference_timings)
  })

  // 1000 atoms took 60 s before the coordination rewrite and ~0.4 ms after, too little to
  // time above GC noise; a 30^3 grid keeps the same code path measurable. The first calls
  // run unoptimized (measured 217, 26, 9.5, 162, 41 ... 6 ms), so two warm-ups precede timing.
  test(`coordination colors 27000 atoms`, async () => {
    const edge = 30
    const structure = make_struct(
      cubic_grid(edge, 1.5).map((xyz, idx) => ({ xyz, element: idx % 2 ? `O` : `C` })),
      edge * 1.5,
    )
    for (let warm_up = 0; warm_up < 2; warm_up++) get_coordination_colors(structure)
    await measure(`coordination colors 27000 atoms`, () => {
      expect(get_coordination_colors(structure).colors).toHaveLength(edge ** 3)
    })
  })

  // 3x3x3 of 1000 sites: 4x4x4 (64k sites) spent most reps in major GC (18 ms to 2.9 s)
  // Index pairing (an O(n) pass) plus nearest matching of the same pair listed in reverse,
  // one 1000-site species group (10^6 minimum-image distances)
  test(`structure diff 1000 sites index + shuffled`, async () => {
    const reference = thousand_site_crystal()
    const moved = with_random_displacements(reference, 0.01, 3)
    const shuffled = { ...moved, sites: moved.sites.toReversed() }
    await measure(`structure diff 1000 sites index + shuffled`, () => {
      expect(compute_structure_diff(reference, moved).reordered).toBe(false)
      expect(compute_structure_diff(reference, shuffled).reordered).toBe(true)
    })
  })

  test(`make_supercell 1000 sites x 3x3x3`, async () => {
    const structure = thousand_site_crystal()
    await measure(`make_supercell 1000 sites x 3x3x3`, () => {
      expect(make_supercell(structure, `3x3x3`).sites).toHaveLength(27_000)
    })
  })

  // Band-plot hover on the Fermi + bands demo (fcc Cu, 25^3 x 4 bands): each pointer move
  // extracts at a new mu at the preview factor (auto, 48/25 = 1.92x), reusing the band grids
  // the first hover upsampled (cached by grid identity; that upsampling adds only ~20%), so
  // this times the marching-cubes work the extraction worker takes off the hover path.
  test(`Fermi Cu 25^3 d-band hover sweep`, async () => {
    const filename = `cu_fcc_bands.bxsf`
    const text = read_maybe_gz(`src/site/fermi-surfaces/${filename}.gz`)
    const band_data = parse_fermi_file(text, filename) as BandGridData
    expect(band_data.k_grid).toStrictEqual([25, 25, 25])
    const interpolation_factor = preview_interpolation_factor(band_data, 0)
    expect(interpolation_factor).toBe(1.92)
    // 8 hover energies through Cu's d bands, 1-4.5 eV below E_F
    const mus = Array.from({ length: 8 }, (_, idx) => -4.5 + 0.5 * idx)
    const sweep = () =>
      mus.reduce(
        (n_sheets, mu) =>
          n_sheets +
          extract_fermi_surface(band_data, { mu, interpolation_factor }).isosurfaces.length,
        0,
      )
    const n_sheets = sweep() // upsamples the crossed bands, as the first hover does; JIT warm-up
    expect(n_sheets).toBeGreaterThan(mus.length)
    await measure(`Fermi Cu 25^3 d-band hover sweep`, () => {
      expect(sweep()).toBe(n_sheets)
    })
  })

  // Every kept match used to be compared against every earlier one: 19k matches took ~50 s
  test(`lattice match 2000 A^2 unbounded`, async () => {
    const substrate: [Vec2, Vec2] = [
      [2.556, 0],
      [-1.278, 2.556 * Math.sin(Math.PI / 3)],
    ] // fcc(111)
    const film: [Vec2, Vec2] = [
      [3.988, 0],
      [0, 3.988],
    ] // rocksalt (100)
    await measure(
      `lattice match 2000 A^2 unbounded`,
      () => {
        const matches = match_lattices(substrate, film, { max_area: 2000, max_matches: 1e6 })
        expect(matches.length).toBeGreaterThan(10_000)
      },
      3,
    )
  })

  // Fm-3m conventional cell repeated 6x6x6, as moyo reports a supercell: 48 signed permutations
  // x 4 centerings x 216 translations. Each translation is an in-plane offset of every glide
  // reduction, which allocated per candidate (614 ms).
  test(`symmetry elements 41472 ops`, async () => {
    const n_rep = 6
    const perms = [`012`, `021`, `102`, `120`, `201`, `210`].map((perm) =>
      Array.from(perm, Number),
    )
    const rotations = perms.flatMap((perm) =>
      Array.from({ length: 8 }, (_, signs) => {
        const flat: MoyoOperation[`rotation`] = [0, 0, 0, 0, 0, 0, 0, 0, 0]
        for (const [row, col] of perm.entries())
          flat[col * 3 + row] = signs & (1 << row) ? -1 : 1
        return flat
      }),
    )
    const centerings: Vec3[] = [
      [0, 0, 0],
      [0, 0.5, 0.5],
      [0.5, 0, 0.5],
      [0.5, 0.5, 0],
    ]
    const shifts = Array.from({ length: n_rep ** 3 }, (_, idx): Vec3 => [
      Math.floor(idx / n_rep ** 2),
      Math.floor(idx / n_rep) % n_rep,
      idx % n_rep,
    ])
    const operations = rotations.flatMap((rotation) =>
      centerings.flatMap((centering) =>
        shifts.map((shift): MoyoOperation => ({
          rotation,
          translation: centering.map((frac, axis) => (frac + shift[axis]) / n_rep) as Vec3,
        })),
      ),
    )
    await measure(`symmetry elements 41472 ops`, () => {
      // the input is a 6x6x6 supercell of the standardized cell: x_std = 6·x
      const identity: MoyoOperation[`rotation`] = [1, 0, 0, 0, 1, 0, 0, 0, 1]
      const std_linear = identity.map((val) => val / n_rep) as MoyoOperation[`rotation`]
      const std_frame = {
        std_linear,
        std_origin_shift: [0, 0, 0] as Vec3,
        std_rotation_matrix: identity,
        std_cell: { lattice: { basis: identity } },
      }
      expect(symmetry_elements_from_ops({ operations, ...std_frame })).toHaveLength(30_456)
    })
  })

  // Text past V8's string limit cannot be decoded into one string (blob.text() throws), so it
  // opens from its Blob through TextLines chunks. The payload is assembled from byte parts, so
  // no JS string ever holds more than one frame.
  test(`XYZ Blob past the string limit open`, async () => {
    const [n_atoms, rng, encoder] = [1000, make_rng(9), new TextEncoder()]
    const coord = () => (rng() * 20).toFixed(4)
    const atom_lines = Array.from(
      { length: n_atoms },
      (_, idx) => `${idx % 2 ? `Cu` : `Au`} ${coord()} ${coord()} ${coord()}`,
    )
    const atoms = encoder.encode(`${atom_lines.join(`\n`)}\n`)
    const n_frames = Math.ceil(MAX_STRING_CHARS / atoms.length) + 1
    const header = (idx: number) =>
      encoder.encode(`${n_atoms}\nLattice="20 0 0 0 20 0 0 0 20" energy=${-idx} pbc="T T T"\n`)
    const parts = Array.from({ length: n_frames }, (_, idx) => [header(idx), atoms]).flat()
    const blob = new Blob(parts)
    expect(blob.size).toBeGreaterThan(MAX_STRING_CHARS)
    await measure(
      `XYZ Blob past the string limit open`,
      async () => {
        const run = await open_trajectory(blob, { filename: `big.extxyz` })
        expect([run.provenance.format, run.frame_count]).toStrictEqual([`xyz`, n_frames])
        const last = await materialize_frame_result(run.read_frame(n_frames - 1))
        expect([last.structure.sites.length, last.metadata?.energy]).toStrictEqual([
          n_atoms,
          1 - n_frames,
        ])
        run.dispose()
      },
      3,
    )
  })

  // A neighbor search, lag sweep or unwrap turned quadratic lands far outside the band
  describe(`analysis`, () => {
    const make_inputs = () => {
      const [n_frames, n_atoms, rng] = [2000, 200, make_rng(3)]
      const frames = Array.from({ length: n_frames }, () =>
        Array.from({ length: n_atoms }, () => [10 * rng(), 10 * rng(), 10 * rng()]),
      )
      const elements = Array.from({ length: n_atoms }, (_, idx) => (idx % 2 ? `Cl` : `Na`))
      // the same frames as files, in fractional coordinates
      const rows = frames.map((frame) =>
        frame.map((xyz) => xyz.map((val) => (val / 10).toFixed(6)).join(` `)),
      )
      const xdatcar = rows.flatMap((lines, idx) => [
        `Direct configuration= ${idx + 1}`,
        ...lines,
      ])
      const dump = rows.flatMap((lines, idx) => [
        `ITEM: TIMESTEP\n${idx}\nITEM: NUMBER OF ATOMS\n${n_atoms}`,
        `ITEM: BOX BOUNDS pp pp pp\n0 10\n0 10\n0 10\nITEM: ATOMS id type xs ys zs`,
        ...lines.map((line, atom_idx) => `${atom_idx + 1} 1 ${line}`),
      ])
      const rock_salt = (reps: number) =>
        with_random_displacements(make_rock_salt([reps, reps, reps]), 0.1, 3)
      return {
        stream: make_position_stream(frames, elements),
        xdatcar: `NaCl\n1\n10 0 0\n0 10 0\n0 0 10\nNa\n${n_atoms}\n${xdatcar.join(`\n`)}`,
        dump: dump.join(`\n`),
        crystal: rock_salt(8),
        large_crystal: rock_salt(12),
      }
    }
    let inputs: ReturnType<typeof make_inputs>
    beforeAll(() => {
      inputs = make_inputs()
    })
    // a new buffer per rep, since unwrapped positions are cached by buffer
    const stream = () => ({ ...inputs.stream, positions: inputs.stream.positions.slice() })
    const count_frames = async (text: string, filename: string) => {
      const atom_type_mapping = { 1: `Na` } as const
      // decode every frame, as the viewer does for files under 25 MB
      const options = { filename, atom_type_mapping, index_above_bytes: Infinity }
      const run = await open_trajectory(text, options)
      run.dispose()
      return run.frame_count
    }

    // each run returns a value that must equal the last column
    test.each<[Case, () => number | Promise<number>, number]>([
      [`XDATCAR 400k atom rows open`, () => count_frames(inputs.xdatcar, `XDATCAR`), 2000],
      [`LAMMPS dump 400k atom rows open`, () => count_frames(inputs.dump, `md.dump`), 2000],
      // Total, Na and Cl
      [`MSD 2000 frames x 200 atoms`, () => compute_msd(stream()).curves.length, 3],
      [`VACF 2000 frames x 200 atoms`, () => compute_vacf(stream()).curves.length, 3],
      // Na-Na, Na-Cl and Cl-Cl
      [`pair RDFs 4096 sites`, () => compute_all_pair_rdfs(inputs.crystal).length, 3],
      [`local order 4096 sites`, () => compute_local_order(inputs.crystal).solid_fraction, 1],
      // rock salt is none of the CNA phases
      [
        `structure ID 4096 sites`,
        () => compute_structure_id(inputs.crystal).populations.other,
        4096,
      ],
      // a 24^3 grid, without bonds across the cell boundary
      [
        `bonds 13824 sites`,
        () => electroneg_ratio(inputs.large_crystal).length,
        3 * 24 ** 2 * 23,
      ],
    ])(`%s`, (name, run, expected) =>
      measure(name, async () => expect(await run()).toBe(expected)),
    )
  })
})
