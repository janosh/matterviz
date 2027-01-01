import assert from 'node:assert/strict'
import { materialize_frame_result, raise_vector_maxima } from '#lib/trajectory/frame.ts'
import { trajectory_frame_to_extxyz_str } from '#lib/trajectory/file-export.ts'
// Format parser behaviour through the public entry point: content sniffing, XDATCAR, LAMMPS,
// XYZ/EXTXYZ, ASE, JSON, unsupported-format messages and HDF5 (TorchSim + Reference MD).
// One fixture table pins every checked-in sample file; the rest are synthetic edge cases.
// open.test.ts covers the loading policy (materialise vs index) and run lifecycle.
import type { ElementSymbol } from '#lib'
import { create_frac_to_cart, is_finite_matrix3x3 } from '#lib/math.ts'
import { structure_to_json_str, structure_to_xyz_str } from '#lib/structure/export.ts'
import { get_element_counts } from '#lib/structure/density.ts'
import type { Pbc } from '#lib/structure/pbc.ts'
import { parse_xyz, structure_from_json } from '#lib/structure/parse.ts'
import type { TrajectoryFrame, TrajectoryRun } from '#lib/trajectory/index.ts'
import { is_loaded_signal, is_signal_descriptor } from '#lib/trajectory/run.ts'
import { trajectory_from_frames } from '#lib/trajectory/runs/memory.ts'
import { open_trajectory, trajectory_from_json } from '#lib/trajectory/open.ts'
import { Hdf5GroupSelectionRequiredError } from '#lib/trajectory/parse/hdf5-errors.ts'
import {
  HDF5_MAX_LOGICAL_SLICE_BYTES,
  HDF5_MAX_WHOLE_DATASET_BYTES,
  hdf5_frames_per_slice,
  type DatasetReader,
  read_dataset,
  read_numeric_1d,
  read_numeric_buffer,
  read_numeric_hyperslab,
  read_numeric_samples,
  to_number_array,
  to_scalar_number,
} from '#lib/trajectory/parse/h5-utils.ts'
import {
  FORMAT_PATTERNS,
  is_indexable_trajectory_filename,
  is_single_frame_trajectory,
  is_trajectory_file,
} from '#lib/trajectory/format-detect.ts'
import { get_unsupported_format_message } from '#lib/trajectory/parse/index.ts'
import { open_lammps_frames, parse_lammps_trajectory } from '#lib/trajectory/parse/lammps.ts'
import { parse_vasp_xdatcar } from '#lib/trajectory/parse/vasp.ts'
import { parse_xyz_comment_metadata, parse_xyz_trajectory } from '#lib/trajectory/parse/xyz.ts'
import { snapshot_topologies } from '#lib/structure/site.ts'
import {
  ase_calculator_data,
  buffer_source,
  type ByteSource,
  open_ase_frames,
  read_ase_header,
} from '#lib/trajectory/parse/ase.ts'
import {
  AMU_KG,
  BOHR_TO_ANGSTROM,
  ELEMENTARY_CHARGE_C,
  EV_PER_A3_TO_GPA,
  FS_IN_ASE_TIME,
  HARTREE_TO_EV,
} from '#lib/constants.ts'
import { ATOM_BATCH_SIZE } from '#lib/trajectory/atom-batches.ts'
import { hotspot_mean } from '#lib/trajectory/hotspots.ts'
import { analysis_frame_times, analysis_step_interval } from '#lib/trajectory/analysis.ts'
import { available_x_quantities } from '#lib/trajectory/plotting.ts'
import { reference_checkpoint_interval } from '#lib/trajectory/parse/reference-md-h5.ts'
import { decode_text_chunks } from '#lib/io/decompress.ts'
import { has_multiple_xyz_frames, TextLines } from '#lib/trajectory/helpers.ts'
import * as helpers_module from '#lib/trajectory/helpers.ts'
import * as frame_module from '#lib/trajectory/frame.ts'
import { create_warning_collector } from '#lib/trajectory/parse/shared.ts'
import { indexed_text_run } from '#lib/trajectory/runs/indexed-text.ts'
import { join } from 'node:path'
import process from 'node:process'
import { Dataset as H5Dataset, type File as H5File, type Group as H5Group } from 'h5wasm'
import { describe, expect, it, onTestFinished, vi } from 'vite-plus/test'
import { rejection_of } from '../setup.ts'
import {
  make_crystal,
  read_binary_test_file,
  read_maybe_gz,
  vector_maxima_settled,
} from '../test-fixtures.ts'
import type { H5Spec } from './fixtures.ts'
import {
  create_dataset,
  flat_frames,
  h5_bytes,
  make_grouped_h5_buffer,
  make_h5_buffer,
  make_reference_md_h5_buffer,
  make_torch_sim_signal_buffer,
  make_ase_buffer,
  make_ase_md_buffer,
  synthetic_extxyz,
} from './fixtures.ts'

const read_fixture = (filename: string): string | ArrayBuffer =>
  /\.(?:h5|hdf5|traj)$/.test(filename)
    ? read_binary_test_file(filename)
    : read_maybe_gz(join(process.cwd(), `src/site/trajectories`, filename))

type OpenOptions = Parameters<typeof open_trajectory>[1]
// LAMMPS dumps name atoms by integer type; unmapped types parse with a warning, so name the
// types 1..3 the fixtures here use once to keep `warnings` empty unless a test supplies its own
// mapping (other formats ignore the mapping)
const TEST_ATOM_TYPES: Record<number, ElementSymbol> = { 1: `H`, 2: `He`, 3: `Li` }
const open = async (
  content: string | ArrayBuffer | Blob,
  filename?: string,
  options: OpenOptions = {},
): Promise<TrajectoryRun> => {
  const run = await open_trajectory(content, {
    filename,
    atom_type_mapping: TEST_ATOM_TYPES,
    ...options,
  })
  onTestFinished(() => run.dispose())
  return run
}
const frames_of = async (run: TrajectoryRun): Promise<TrajectoryFrame[]> => {
  const frames: TrajectoryFrame[] = []
  for (let idx = 0; idx < run.frame_count; idx++)
    frames.push(await materialize_frame_result(run.read_frame(idx)))
  return frames
}
const steps_of = async (run: TrajectoryRun): Promise<number[]> =>
  (await frames_of(run)).map(({ step }) => step)
const collect = (
  run: TrajectoryRun,
  options: Parameters<NonNullable<TrajectoryRun[`collect_positions`]>>[0] = {},
) => {
  if (!run.collect_positions) throw new Error(`run has no collect_positions`)
  return run.collect_positions(options)
}
const lattice_of = (frame: TrajectoryFrame) => {
  if (!(`lattice` in frame.structure)) throw new Error(`frame has no lattice`)
  return frame.structure.lattice
}
const elements_of = (frame: TrajectoryFrame): ElementSymbol[] =>
  frame.structure.sites.map((site) => site.species[0].element)
const expect_close = (actual: readonly number[], expected: readonly number[], digits = 6) => {
  expect(actual).toHaveLength(expected.length)
  for (const [idx, value] of expected.entries()) expect(actual[idx]).toBeCloseTo(value, digits)
}

// === Checked-in fixtures: every sample file, counts through to pinned parser output ===

// steps/abc/volume are [first frame, last frame]; species counts the preview's elements;
// site0_xyz is the first atom of frame 0. Every frame with a lattice carries its volume in
// metadata, whatever the format.
// oxfmt-ignore
const FIXTURES = [
  { file: `vasp-XDATCAR.MD.gz`, format: `xdatcar`, frame_count: 5, n_atoms: 80, steps: [1, 5], species: { O: 48, Fe: 32 },
    abc: [[9.39, 9.39, 9.39], [9.39, 9.39, 9.39]], volume: [827.936019, 827.936019],
    site0_xyz: [8.0500211775, 4.1886668799, 3.6800131152] },
  { file: `vasp-XDATCAR-traj.gz`, format: `xdatcar`, frame_count: 100, n_atoms: 76, steps: [1, 100], species: { Li: 38, Si: 38 },
    abc: [[10.805799, 10.805799, 10.805799], [10.805799, 10.805799, 10.805799]],
    volume: [1261.7422758352, 1261.7422758352], site0_xyz: [5.320580923218, 4.589363310687, 0.900901074228] },
  // semi-grand-canonical MC swaps H<->He on fixed atom IDs, so species change per frame
  { file: `lammps-sample.lammpstrj.gz`, format: `lammps`, frame_count: 5, n_atoms: 864, steps: [0, 40000], species: { H: 778, He: 86 },
    abc: [[21.12, 21.12, 21.12], [21.33040849885696, 21.33040849885696, 21.33040849885696]],
    volume: [9420.668928, 9705.044210504973], site0_xyz: [0, 0, 0],
    frame0_metadata: { coords_unwrapped: false, box_origin: [0, 0, 0] } },
  { file: `mdanalysis-chain-dump.lammpstrj`, format: `lammps`, frame_count: 6, n_atoms: 22, steps: [0, 5], species: { H: 2, He: 20 },
    abc: [[10, 10, 10], [10, 10, 10]], volume: [1000, 1000],
    site0_xyz: [5.19899, 5.00015, 5.48947], frame0_metadata: { coords_unwrapped: true },
    site0_properties: { id: 1, mol: 0, type: 1, charge: 0 } },
  { file: `mdanalysis-additional-columns.lammpstrj`, format: `lammps`, frame_count: 1, n_atoms: 10, steps: [0, 0],
    species: { H: 1, He: 1, Li: 1, Be: 1, B: 1, C: 1, N: 1, O: 1, F: 1, Ne: 1 },
    pbc: [true, true, false], abc: [[42.6, 44.2712, 50.2], [42.6, 44.2712, 50.2]],
    volume: [94674.846624, 94674.846624], site0_xyz: [2.84, 8.17, 0.1], frame0_metadata: { box_origin: [0, 0, -25.1] },
    site0_properties: { id: 1, charge: 0.00258855, p: 1.1 } },
  { file: `ase-images-Ag-0-to-97.xyz.gz`, format: `xyz`, frame_count: 51, n_atoms: 119, steps: [0, 50], species: { Ag: 1, Al: 46, O: 72 },
    abc: [[9.610054442, 9.610054442, 13.11625325], [9.610054442, 9.610054442, 13.11625325]],
    volume: [1049.040176040141, 1049.040176040141], site0_xyz: [2.51924988, 1.32574328, 10.75235515],
    frame0_metadata: { energy: -873.3574740297651, force_max: 0.03784708430501483, force_norm: 0.015001699666858478 },
    last_metadata: { energy: -873.3572959118774 }, site0_properties: { force: [0.02835451, -0.0034239, 0.01183863], node_energy: 2.73641238 } },
  { file: `Cr0.25Fe0.25Co0.25Ni0.25-mace-omat-qha.xyz.gz`, format: `xyz`, frame_count: 9, n_atoms: 108, steps: [0, 8], species: { Fe: 27, Ni: 27, Cr: 27, Co: 27 },
    abc: [[10.02726924, 10.02726924, 10.02726924], [11.40284021, 11.40284021, 11.40284021]],
    volume: [1008.2031003331548, 1482.6516181369918], site0_xyz: [0.01378909, 0.00042791, 0.01532024],
    frame0_metadata: { energy: -789.391026308538, force_max: 0.0005370598466879987 }, last_metadata: { energy: -789.3899303445564 } },
  { file: `V8Ta12W71Re8-mace-omat.xyz`, format: `xyz`, frame_count: 7, n_atoms: 99, steps: [0, 6], species: { Re: 8, W: 71, Ta: 12, V: 8 },
    abc: [[6.997006001, 6.997006001, 25.65568867], [9.466537531, 9.466537531, 34.71063761]],
    volume: [966.9105054969717, 2394.545108972451], site0_xyz: [0.00482629, 0.0119194, -0.03807456], frame0_metadata: { energy: -701.3836929723975 } },
  // Steps come from the file's own ionic_step= tags (frames from several MP tasks)
  { file: `mp-1184225.extxyz`, format: `xyz`, frame_count: 6, n_atoms: 4, steps: [2, 0], species: { Fe: 3, W: 1 },
    abc: [[3.61568789, 3.61568789, 3.61568789], [3.615688, 3.615688, 3.615688]],
    volume: [47.268607010985555, 47.26861132514134], site0_xyz: [0, 1.80784033, 1.80784033],
    frame0_metadata: { energy: -38.06448831, bandgap: 0, force_max: 0, force_norm: 0 },
    last_metadata: { energy: -38.10605112, force_max: 6.724155634724704e-5 }, site0_properties: { force: [0, 0, 0], magmoms: 0.756 } },
  { file: `pymatgen-LiMnO2-chgnet-relax.json.gz`, format: `pymatgen-json`, frame_count: 2, n_atoms: 8, steps: [0, 1], species: { Li: 2, Mn: 2, O: 4 },
    abc: [[2.868779, 4.634475, 5.832507], [2.868779, 4.634475, 5.832507]],
    volume: [77.54484024, 77.54484024], site0_xyz: [1.4343895, 2.3172375, 2.2148974495035],
    frame0_metadata: { energy: -58.97273254394531, force_max: 0.025402992964072665, force_norm: 0.021125332177999983 },
    last_metadata: { energy: -58.59364700317383, force_max: 1.2433049712799658 },
    site0_properties: { momenta: [0, 0, 0], final_magmom: 0.005215555429458618,
      force: [4.470348358154297e-8, -2.7939677238464355e-8, 0.02407112345099449] } },
  // Same relaxation written by ASE: frame 1 has the relaxed (larger) cell
  { file: `ase-LiMnO2-chgnet-relax.traj`, format: `ase`, frame_count: 2, n_atoms: 8, steps: [0, 1], species: { Li: 2, Mn: 2, O: 4 },
    abc: [[2.868779, 4.634475, 5.832507], [2.876379428410527, 4.646357458548224, 5.846033084452466]],
    volume: [77.5448402400077, 78.13040242854699], site0_xyz: [1.4343895, 2.3172375, 2.2148974495035],
    // calculator forces give the same force_max as the pymatgen dump of this run
    frame0_metadata: { step: 0, energy: -58.97273254394531, force_max: 0.025402992964072665 }, last_metadata: { energy: -58.59364700317383 } },
  { file: `gold-nanoparticle-md.h5`, format: `hdf5`, frame_count: 100, n_atoms: 55, steps: [1, 991], species: { Au: 55 },
    pbc: [false, false, false], abc: [[25.816495895385742, 25.816495895385742, 25.816495895385742], [25.816495895385742, 25.816495895385742, 25.816495895385742]],
    // the canonical `force` every reader writes (a TorchSim `forces` stayed plural, and export dropped it)
    site0_properties: { force: [-1.2743433713912964, 0.6032001972198486, -0.13765788078308105],
      velocity: [0.003630077699199319, 0.010611849837005138, -0.0009142969502136111] },
    volume: [17206.47404956977, 17206.47404956977], site0_xyz: [12.910871505737305, 12.91317081451416, 12.907877922058105] },
  { file: `flame-gold-cluster-55-atoms.h5`, format: `hdf5`, frame_count: 20, n_atoms: 55, steps: [25, 500], species: { Au: 55 },
    pbc: [false, false, false], abc: [[25.816495895385742, 25.816495895385742, 25.816495895385742], [25.816495895385742, 25.816495895385742, 25.816495895385742]],
    volume: [17206.47404956977, 17206.47404956977], site0_xyz: [12.878666877746582, 12.954689025878906, 12.833800315856934] },
]

const count_species = (frame: TrajectoryFrame): Record<string, number> => {
  const counts: Record<string, number> = {}
  for (const element of elements_of(frame)) counts[element] = (counts[element] ?? 0) + 1
  return counts
}

describe(`site fixtures`, () => {
  it.each(FIXTURES)(`$file opens as $frame_count x $n_atoms ($format)`, async (fixture) => {
    const { file, abc, volume, frame_count, n_atoms, steps } = fixture
    const run = await open(read_fixture(file), file)
    expect(run.frame_count).toBe(frame_count)
    expect(run.provenance).toMatchObject({ filename: file, format: fixture.format })
    expect(run.provenance.source_bytes).toBeGreaterThan(0)
    expect(run.warnings).toStrictEqual([])
    expect(run.collect_positions).toBeDefined()
    const first = await materialize_frame_result(run.read_frame(0))
    const last = await materialize_frame_result(run.read_frame(frame_count - 1))
    expect([first.step, last.step]).toStrictEqual(steps)
    expect(count_species(first)).toStrictEqual(fixture.species)
    expect(last.structure.sites).toHaveLength(n_atoms)
    expect(lattice_of(first).pbc).toStrictEqual(fixture.pbc ?? [true, true, true])
    for (const [idx, frame] of [first, last].entries()) {
      const lattice = lattice_of(frame)
      expect_close([lattice.a, lattice.b, lattice.c], abc[idx], 8)
      expect(lattice.volume).toBeCloseTo(volume[idx], 6)
      expect(frame.metadata?.volume).toBeCloseTo(volume[idx], 6)
    }
    expect_close(first.structure.sites[0].xyz, fixture.site0_xyz, 9)
    if (fixture.frame0_metadata) expect(first.metadata).toMatchObject(fixture.frame0_metadata)
    if (fixture.last_metadata) expect(last.metadata).toMatchObject(fixture.last_metadata)
    if (fixture.site0_properties) {
      expect(first.structure.sites[0].properties).toStrictEqual(fixture.site0_properties)
    }
    await run.properties.done
    expect(run.properties.rows.length).toBeGreaterThan(0)
    expect(run.properties.rows[0]).toMatchObject({ frame_number: 0, step: steps[0] })
    // Magic bytes / content sniffing must route the same file without a filename hint
    const sniffed = await open(read_fixture(file))
    expect(sniffed.provenance.format).toBe(run.provenance.format)
    expect(sniffed.frame_count).toBe(frame_count)
  })
})

// === Content sniffing without a filename hint (blob: URLs) ===

const VALID_XYZ_FRAME = `3\nvalid frame\nH 0.0 0.0 0.0\nH 1.0 0.0 0.0\nH 0.0 1.0 0.0`
// ASCII text as UTF-16LE bytes with a BOM (little-endian hosts)
const utf16le = (text: string): ArrayBuffer =>
  new Uint16Array([0xfeff, ...Array.from(text, (char) => char.charCodeAt(0))]).buffer
// One LAMMPS dump frame in an orthogonal 10x10x10 box
const lammps_frame = (
  columns: string,
  atom_lines: string[],
  opts: { timestep?: number; pbc?: string; time?: number; n_atoms?: number } = {},
): string => {
  const { timestep = 0, pbc = `pp pp pp`, time, n_atoms = atom_lines.length } = opts
  const time_item = time === undefined ? `` : `ITEM: TIME\n${time}\n`
  return `${time_item}ITEM: TIMESTEP\n${timestep}\nITEM: NUMBER OF ATOMS\n${n_atoms}\nITEM: BOX BOUNDS ${pbc}\n0.0 10.0\n0.0 10.0\n0.0 10.0\nITEM: ATOMS ${columns}\n${atom_lines.join(`\n`)}`
}

describe(`content sniffing`, () => {
  const blob_uuid = `8a3bf2c4-d1e2-4f5a-9b8c-7d6e5f4a3b2c`
  const lammps_content = lammps_frame(`id type x y z`, [`1 1 0.0 0.0 0.0`, `2 1 5.0 0.0 0.0`])

  it.each([
    [`multi-frame XYZ`, `${VALID_XYZ_FRAME}\n${VALID_XYZ_FRAME}`, `xyz`, 2],
    [`single-frame XYZ`, VALID_XYZ_FRAME, `xyz`, 1],
    // TextLines keeps a BOM, which hid a lone frame and the first of several
    [`BOM + single-frame XYZ`, `\uFEFF${VALID_XYZ_FRAME}`, `xyz`, 1],
    [`BOM + multi-frame XYZ`, `\uFEFF${VALID_XYZ_FRAME}\n${VALID_XYZ_FRAME}`, `xyz`, 2],
    // UTF-16LE bytes (Windows PowerShell 5.1 redirection) were sniffed as binary
    [`UTF-16LE XYZ`, utf16le(`${VALID_XYZ_FRAME}\n${VALID_XYZ_FRAME}`), `xyz`, 2],
    [`LAMMPS`, lammps_content, `lammps`, 1],
  ])(`detects %s by content`, async (_label, content, format, frame_count) => {
    for (const filename of [undefined, blob_uuid]) {
      const run = await open(content, filename)
      expect(run.provenance.format).toBe(format)
      expect(run.frame_count).toBe(frame_count)
    }
  })

  // oxfmt-ignore
  it.each([
    [`data.json`, `${VALID_XYZ_FRAME}\n${VALID_XYZ_FRAME}`, `Unsupported text format`],
    [undefined, `not a trajectory`, `Unsupported text format`],
    [`test.lammpstrj`, `This is not a LAMMPS file`, `Unsupported text format`],
    [`test.json`, `{ "frames": [{ "structure": { "sites": [ invalid`, `Unsupported text format`],
    [`empty.txt`, ``, `Unsupported text format`],
    [`whitespace.txt`, `   `, `Unsupported text format`],
    // .traj without the ULM signature, and HDF5 magic bytes under a .traj name
    [`test.traj`, Uint8Array.from([0x12, 0x34, 0x56, 0x78, ...Array(20).fill(0)]).buffer, `Unsupported binary format`],
    [`test.traj`, Uint8Array.from([0x89, 0x48, 0x44, 0x46, ...Array(12).fill(0)]).buffer, `Unsupported binary format`],
  ])(`rejects unparsable or extension-conflicting content (%s)`, async (filename, content, msg) => {
    await expect(open(content, filename)).rejects.toThrow(msg)
  })
})

// === VASP XDATCAR ===

const xdatcar = (species_block: string, frames: string[], scale = `1.0`): string =>
  [`title`, scale, `5 0 0`, `0 5 0`, `0 0 5`, species_block, ...frames].join(`\n`)
const config = (step: number, ...coords: string[]) =>
  [`Direct configuration= ${step}`, ...coords].join(`\n`)
// a full header per frame (variable cell) with the species symbols wrapped onto two lines
const variable_cell = (lat_a: number, idx: number) =>
  `frame\n1.0\n${lat_a} 0 0\n0 ${lat_a} 0\n0 0 ${lat_a}\nH\nHe\n1\n2\nDirect configuration= ${idx}\n0.5 0.5 0.5\n0.25 0.25 -0\n1.0D-1 0.2 0.3`

describe(`XDATCAR`, () => {
  const two_frames = [config(1, `0.5 0.5 0.5`), config(2, `0.5 0.5 0.5`)]

  // oxfmt-ignore
  it.each([
    [`too short`, `too short`, `XDATCAR file too short`],
    [`missing configuration lines`, `title\n1.0\n1 0 0\n0 1 0\n0 0 1\nH\n1\n`, `XDATCAR file too short`],
    // Number(``) is 0, not NaN - a blank scale line must be a parse error
    [`blank scale`, xdatcar(`H\n1`, two_frames, ``), `Invalid scale factor`],
    [`two-value scale`, xdatcar(`H\n1`, two_frames, `1 2`), `Invalid scale factor`],
    // XDATCAR refuses to invent element symbols: they go into the trajectory metadata,
    // where an indexed fallback would be a silent lie
    [`VASP 4 header with no symbol line`, xdatcar(`2 1`, two_frames), `element symbols are missing`],
    [`blank symbol line`, xdatcar(`\n1`, two_frames), `element symbols are missing`],
    [`non-element symbol`, xdatcar(`Xx\n1`, two_frames), `Invalid element symbol in XDATCAR: Xx`],
    [`fewer counts than symbols`, xdatcar(`H O Na\n1 1`, two_frames), `3 element symbol(s) but 2 atom count(s)`],
    [`zero count`, xdatcar(`H\n0`, two_frames), `invalid atom counts`],
    // 113 bytes that allocated 1551 MB over 3410 ms, then died with a bare RangeError
    [`an ion count larger than the file`, xdatcar(`Si O\n200000000 1`, two_frames), `ion counts declare 200000001 ions (Si = 200000000, O = 1) but only 11 XDATCAR lines remain`],
    // Corruption inside the file names the frame and line instead of dropping the frame
    [`non-numeric coordinate`, xdatcar(`H\n2`, [config(1, `0.5 0.5 0.5`, `0.1 xx 0.1`), config(2, `0.5 0.5 0.5`, `0.1 0.1 0.1`)]),
      `XDATCAR frame 1 line 10 is not a fractional coordinate triple: "0.1 xx 0.1"`],
    [`short coordinate line`, xdatcar(`H\n2`, [config(1, `0.5 0.5 0.5`, `0.1 0.1`), config(2, `0.5 0.5 0.5`, `0.1 0.1 0.1`)]),
      `XDATCAR frame 1 line 10 is not a fractional coordinate triple: "0.1 0.1"`],
    // a corrupt repeated header kept the previous cell for every later frame
    [`a corrupt repeated header`, `${variable_cell(10, 1)}\n${variable_cell(20, 2).replace(`\n1.0\n`, `\nx\n`)}`,
      `XDATCAR lines 14-22 before frame marker "Direct configuration= 2" are not a cell header: Invalid scale factor`],
    // both readers skip non-finite frames (see below), but not every frame
    ...[1, 3].map((n_frames) => [`${n_frames} non-finite frame(s)`, xdatcar(`H\n2`, Array.from({ length: n_frames }, (_, idx) => config(idx + 1, `nan 0 0`, `0 0 0`))),
      `Non-finite XDATCAR coordinates in frame 1 line 9 "nan 0 0"`]),
  ])(`rejects an XDATCAR with %s`, async (_label, content, error) => {
    for (const options of [{}, { index_above_bytes: 0 }])
      await expect(open(content, `XDATCAR`, options)).rejects.toThrow(error)
  })

  // the smallest complete XDATCAR (1 ion, 1 frame) is 9 lines, with or without a final
  // newline; a blank title line is still a line (trimming it shifted the header up by one)
  // oxfmt-ignore
  it.each([[``, `title`], [`\n`, `title`], [``, ``], [`\n`, `  `]])(`opens a minimal XDATCAR ending in %j with title %j`, async (tail, title) => {
    const content = `${title}${xdatcar(`Si\n1`, [config(1, `0.1 0.2 0.3`)]).slice(5)}${tail}`
    expect(FORMAT_PATTERNS.vasp(content)).toBe(true)
    const { frame_count, preview } = await open(content)
    expect([frame_count, elements_of(preview)]).toStrictEqual([1, [`Si`]])
  })

  // oxfmt-ignore
  it.each([[`2.0 ! scale`, [10, 10, 10]], [`2 1 3`, [10, 5, 15]]])(`applies the shared VASP scale grammar "%s"`, async (scale, expected_abc) => {
    const run = await open(xdatcar(`H\n1`, two_frames, scale), `XDATCAR`)
    const { a: lattice_a, b: lattice_b, c: lattice_c } = lattice_of(run.preview)
    expect([lattice_a, lattice_b, lattice_c]).toStrictEqual(expected_abc)
  })

  // VASP 6 writes POTCAR-style species (`Si_GW/abc123`); POSCAR already strips the suffix
  it(`reads POTCAR-suffixed species like POSCAR does`, async () => {
    const frames = [1, 2].map((step) => config(step, `0 0 0`, `0.5 0.5 0.5`))
    const run = await open(xdatcar(`Si_GW/abc123 O_h\n1 1`, frames), `XDATCAR`)
    expect(elements_of(run.preview)).toStrictEqual([`Si`, `O`])
  })

  // A writer still appending leaves a frame with missing lines or a half-written last
  // line: only that final frame is dropped, with a warning that says what was lost
  // oxfmt-ignore
  it.each([
    [`missing coordinate lines`, config(2, `0.5 0.5 0.5`), `Dropping truncated final XDATCAR frame 2 (line 11): 1 of 2 coordinate lines`],
    [`a half-written last line`, config(2, `0.5 0.5 0.5`, `0.1 0.1`), `Dropping truncated final XDATCAR frame 2: partial coordinate line 13 "0.1 0.1"`],
    // VASP prints 8 decimals: 0.98765432 cut to `0.` moved the last atom by a cell length
    [`a last number cut short`, config(2, `0.5 0.5 0.5`, `0.12345678 0.25000000 0.`), `Dropping truncated final XDATCAR frame 2: partial coordinate line 13 "0.12345678 0.25000000 0."`],
  ])(`drops a torn final frame with %s`, async (_label, torn_frame, warning) => {
    const content = xdatcar(`H\n2`, [config(1, `0.5 0.5 0.5`, `0.1 0.1 0.1`), torn_frame])
    const run = await open(content, `XDATCAR`)
    expect(await steps_of(run)).toStrictEqual([1])
    expect(run.warnings).toStrictEqual([warning])
    // a line break after the last number means it was written out
    if (!torn_frame.endsWith(` 0.`)) return
    const complete = await open(`${content}\n`, `XDATCAR`)
    expect(await steps_of(complete)).toStrictEqual([1, 2])
  })

  // blank lines between frames and a blank title line both still re-read the header; a
  // header without a title was skipped, keeping the previous cell for the frame
  it.each([
    [`directly`, `\n`, `frame\n`],
    [`after blank lines`, `\n\n  \n`, `frame\n`],
    [`with a blank title`, `\n\n`, `\n`],
  ])(
    `re-reads variable-cell headers with wrapped species blocks %s`,
    async (_label, gap, title) => {
      const second = variable_cell(20, 2).replace(`frame\n`, title)
      const run = await open(`${variable_cell(10, 1)}${gap}${second}`, `XDATCAR`)
      const frames = await frames_of(run)
      expect(frames.map(({ step }) => step)).toStrictEqual([1, 2])
      expect(frames.map((traj_frame) => lattice_of(traj_frame).a)).toStrictEqual([10, 20])
      expect(frames[1].structure.sites[2].xyz).toStrictEqual([2, 4, 6])
      expect(frames[1].metadata?.volume).toBe(8000)
      expect(elements_of(frames[1])).toStrictEqual([`H`, `He`, `He`])
    },
  )

  // An MD blow-up writes non-finite coordinates from its onset to the end of the run: both
  // readers drop those trailing frames at open (a complete `nan` final line is no torn one)
  const ok = (step: number) => config(step, `0.5 0.5 0.5`, `0.1 0.1 0.1`)

  // Older VASP builds mark frames with `Konfig= N` or only a blank line, which failed with "no
  // complete frame". Every dialect reads the same frames, a variable cell's repeated headers
  // included, and a `Konfig=` file is recognised by content like a `Direct configuration=` one.
  it(`reads Konfig= and blank-line separated XDATCAR frames like Direct configuration= ones`, async () => {
    // oxfmt-ignore
    const coords = [[`0.5 0.5 0.5`, `0.1 0.2 0.3`], [`0.5 0.5 0.6`, `0.1 0.2 0.4`], [`0.4 0.5 0.6`, `0 0 0`]]
    const modern = xdatcar(
      `H O\n1 1`,
      coords.map((rows, idx) => config(idx + 1, ...rows)),
    )
    const variable = `${variable_cell(10, 1)}\n${variable_cell(20, 2)}`
    const expected = await open(modern, `XDATCAR`)
    const expected_variable = await open(variable, `XDATCAR`)
    const konfig = (text: string) =>
      text.replaceAll(/Direct configuration= (?<step>\d+)/g, `  Konfig=    $<step>`)
    const blank = (text: string) => text.replaceAll(/Direct configuration= \d+/g, ``)
    for (const [content, filename, reference] of [
      [konfig(modern), `XDATCAR`, expected],
      [konfig(modern), undefined, expected],
      [blank(modern), `XDATCAR`, expected],
      [blank(modern).replace(`1 1\n\n`, `1 1\n`), `XDATCAR.old`, expected],
      [konfig(variable), `XDATCAR`, expected_variable],
      [blank(variable), `XDATCAR`, expected_variable],
    ] as const) {
      for (const index_above_bytes of [Infinity, 0]) {
        const run = await open(content, filename, { index_above_bytes })
        expect(run.provenance.format).toBe(`xdatcar`)
        expect(run.warnings).toStrictEqual([])
        expect(run.frame_count).toBe(reference.frame_count)
        for (let frame_idx = 0; frame_idx < run.frame_count; frame_idx++)
          expect(run.read_frame(frame_idx)).toStrictEqual(reference.read_frame(frame_idx))
      }
    }
  })
  const blowup = `Skipping 1 trailing XDATCAR frame(s) after an MD blow-up: Non-finite XDATCAR coordinates in frame`
  // oxfmt-ignore
  it.each([
    [`a nan final line`, [ok(1), ok(2), config(3, `0.5 0.5 0.5`, `nan nan nan`)], [1, 2], [`${blowup} 3 line 16 "nan nan nan"`]],
    [`an onset frame before nan frames`, [ok(1), config(2, `-Infinity 0 0`, `0.1 0.1 0.1`), config(3, `nan nan nan`, `NaN NaN NaN`)], [1],
      [`Skipping 2 trailing XDATCAR frame(s) after an MD blow-up: Non-finite XDATCAR coordinates in frame 2 line 12 "-Infinity 0 0"`]],
    [`a torn frame after the blow-up`, [ok(1), ok(2), config(3, `inf 0 0`, `0 0 0`), config(4, `0.5 0.5 0.5`, `0.1 0.1`)], [1, 2],
      [`Dropping truncated final XDATCAR frame 4: partial coordinate line 19 "0.1 0.1"`, `${blowup} 3 line 15 "inf 0 0"`]],
  ])(`drops trailing non-finite frames: %s`, async (_label, frames, steps, warnings) => {
    for (const options of [{}, { index_above_bytes: 0 }]) {
      const run = await open(xdatcar(`H\n2`, frames), `XDATCAR`, options)
      expect(await steps_of(run)).toStrictEqual(steps)
      expect(run.warnings).toStrictEqual(warnings)
    }
  })

  // Indexed open reads no coordinate line outside the last frames, so a corrupt or non-finite
  // one fails only that frame's read and plot row, with the error the eager open throws or
  // skips the frame for; a corrupt complete last frame too (no torn tail; a non-finite one is
  // dropped, see above)
  // oxfmt-ignore
  it.each([
    [2, `0.1 xx 0.1`, `XDATCAR frame 2 line 12 is not a fractional coordinate triple: "0.1 xx 0.1"`],
    [2, `0.1 nan 0.1`, `Non-finite XDATCAR coordinates in frame 2 line 12 "0.1 nan 0.1"`, true],
    [3, `0.1 xx 0.1`, `XDATCAR frame 3 line 15 is not a fractional coordinate triple: "0.1 xx 0.1"`],
  ])(`fails only indexed frame %i holding coordinate line %j`, async (bad_step, bad_line, error, eager_skips = false) => {
    const frames = [1, 2, 3].map((step) =>
      config(step, step === bad_step ? bad_line : `0.5 0.5 0.5`, `0.1 0.1 0.1`),
    )
    const good_steps = [1, 2, 3].filter((step) => step !== bad_step)
    const eager = open(xdatcar(`H\n2`, frames), `XDATCAR`)
    if (!eager_skips) await expect(eager).rejects.toThrow(error)
    else expect([await steps_of(await eager), (await eager).warnings]).toStrictEqual([good_steps, [`Skipping 1 XDATCAR frame(s): ${error}`]])
    const indexed = await open(xdatcar(`H\n2`, frames), `XDATCAR`, { index_above_bytes: 0 })
    expect(indexed.frame_count).toBe(3)
    expect(() => indexed.read_frame(bad_step - 1)).toThrow(error)
    expect((await materialize_frame_result(indexed.read_frame(0))).step).toBe(1)
    await indexed.properties.done
    expect(indexed.properties.rows.map(({ step }) => step)).toStrictEqual(good_steps)
    expect(indexed.warnings).toStrictEqual([`Skipping plot data of frame ${bad_step}: ${error}`])
  })

  // frames of one cell don't share arrays: an edit to one frame stays in it
  it(`indexed frames own their lattice, pbc and species arrays`, async () => {
    const frames = [1, 2].map((step) => config(step, `0.5 0.5 0.5`, `0.1 0.1 0.1`))
    const indexed = await open(xdatcar(`H\n2`, frames), `XDATCAR`, { index_above_bytes: 0 })
    const [first, second] = await Promise.all([indexed.read_frame(0), indexed.read_frame(1)])
    const { lattice } = first.structure
    if (!lattice || !(first.sites instanceof Uint8Array)) throw new Error(`expected a cell`)
    lattice.matrix[0][0] = 99
    first.sites[0] = 99
    expect(second.structure.lattice?.matrix[0][0]).toBe(5)
    expect(second.structure.lattice?.pbc).not.toBe(lattice.pbc)
    expect(second.sites[0]).toBe(1)
  })

  // The eager open reads numeric frames directly: frames, preview, plot rows and warnings must
  // equal those of parse_vasp_xdatcar's Site records as trajectory_from_frames encodes them
  const xdatcar_md_path = join(process.cwd(), `src/site/trajectories/vasp-XDATCAR.MD.gz`)
  // oxfmt-ignore
  it.each([
    [`vasp-XDATCAR.MD`, read_maybe_gz(xdatcar_md_path)],
    [`a variable cell`, `${variable_cell(10, 1)}\n${variable_cell(20, 2)}`],
    [`a mid-run non-finite frame`, xdatcar(`H\n2`, [ok(1), config(2, `nan 0 0`, `0 0 0`), ok(3)])],
    [`a singular cell`, xdatcar(`H\n2`, [ok(1), ok(2)]).replace(`5 0 0\n0 5 0\n0 0 5`, `0 0 0\n0 0 0\n0 0 0`)],
  ])(`eager open equals the encoded parse_vasp_xdatcar frames: %s`, async (_label, text) => {
    const collector = create_warning_collector(() => {})
    const { frames } = parse_vasp_xdatcar(text, collector.warn)
    const expected = trajectory_from_frames(frames, { warnings: collector.warnings })
    const run = await open(text, `XDATCAR`)
    expect(run.frame_count).toBe(expected.frame_count)
    for (let frame_idx = 0; frame_idx < run.frame_count; frame_idx++)
      expect(run.read_frame(frame_idx)).toStrictEqual(expected.read_frame(frame_idx))
    const facts = (traj: TrajectoryRun) => [traj.preview, traj.properties.rows, traj.warnings]
    expect(facts(run)).toStrictEqual(facts(expected))
  })
})

// === VASP vasprun.xml ===

describe(`vasprun.xml`, () => {
  const varray = (name: string, rows: number[][]): string =>
    `<varray name="${name}" >\n${rows.map((row) => `<v> ${row.join(`  `)} </v>\n`).join(``)}</varray>`
  const energies = (energy: number) =>
    `<i name="e_fr_energy"> ${energy} </i>\n<i name="e_wo_entrp"> ${energy + 0.001} </i>\n<i name="e_0_energy"> ${energy + 0.002} </i>`
  // One <calculation> ionic step: `n_scf` SCF steps (the last at the converged energies),
  // then the step's structure, forces, stress and summary energies in VASP's order. VASP adds
  // `post_scf` (PV with PSTRESS set, van der Waals corrections) to the summary energies only.
  const calculation = (
    lat_a: number,
    frac: number[][],
    forces: number[][],
    energy: number,
    { n_scf = 2, md: molecular_dynamics = false, close = true, post_scf = 0 } = {},
  ): string =>
    [
      `<calculation>`,
      ...Array.from(
        { length: n_scf },
        (_, scf_idx) =>
          `<scstep>\n<energy>\n${energies(scf_idx === n_scf - 1 ? energy : energy - 1)}\n</energy>\n</scstep>`,
      ),
      // oxfmt-ignore
      `<structure>\n<crystal>\n${varray(`basis`, [[lat_a, 0, 0], [0, lat_a, 0], [0, 0, lat_a]])}\n</crystal>\n` +
        `${varray(`positions`, frac)}\n</structure>`,
      varray(`forces`, forces),
      // oxfmt-ignore
      varray(`stress`, [[-3, 0, 0], [0, -6, 0], [0, 0, -9]]),
      `<energy>\n${energies(energy + post_scf)}${molecular_dynamics ? `\n<i name="kinetic"> 0.5 </i>\n<i name="total"> ${energy + 0.5} </i>` : ``}\n</energy>`,
      ...(close ? [`</calculation>`] : []),
    ].join(`\n`)
  const atominfo = (rows: [string, number][], types: [number, string, number][]) =>
    `<atominfo>\n<atoms> ${rows.length} </atoms>\n<array name="atoms" >\n<set>\n${rows.map(([symbol, type_idx]) => `<rc><c>${symbol}</c><c> ${type_idx}</c></rc>`).join(`\n`)}\n</set>\n</array>\n<array name="atomtypes" >\n<set>\n${types.map(([count, symbol, mass]) => `<rc><c> ${count}</c><c>${symbol}</c><c> ${mass}</c><c> 4.0</c><c> PAW_PBE ${symbol}</c></rc>`).join(`\n`)}\n</set>\n</array>\n</atominfo>`
  // oxfmt-ignore
  const si_o_atoms = atominfo([[`Si`, 1], [`O`, 2]], [[1, `Si`, 28.085], [1, `O`, 15.999]])
  const vasprun = (
    calculations: string[],
    { ibrion = 2, potim = 0.5, pstress = 0, atoms = si_o_atoms } = {},
  ): string =>
    [
      `<?xml version="1.0" encoding="ISO-8859-1"?>`,
      `<modeling>`,
      `<generator>\n<i name="version" type="string">6.4.2 </i>\n</generator>`,
      `<parameters>\n<i type="int" name="IBRION"> ${ibrion}</i>\n<i name="POTIM"> ${potim}</i>\n<i name="PSTRESS"> ${pstress}</i>\n</parameters>`,
      atoms,
      ...calculations,
      `</modeling>`,
    ].join(`\n`)
  // oxfmt-ignore
  const frac_si_o = [[0, 0, 0], [0.5, 0.5, 0.5]]
  // oxfmt-ignore
  const zero_forces = [[0, 0, 0], [0, 0, 0]]
  // oxfmt-ignore
  const two_steps = [
    calculation(5, frac_si_o, [[0.1, 0, 0], [-0.1, 0, 0]], -10),
    calculation(5.2, [[0, 0, 0], [0.5, 0.5, 0.52]], [[0.01, 0, 0], [-0.01, 0, 0]], -10.5, { n_scf: 3 }),
  ]

  // The closing <energy> block holds the enthalpy F + PV with PSTRESS set, and alone holds van
  // der Waals corrections: reading one block or the other misreported `energy`. SCF and closing
  // energies are VASP's own (ASE's vasprun_pstress.xml, pymatgen's IVDW=12 vasprun.etest4.xml
  // whose OUTCAR prints -14.20653192); the last row combines the two.
  const pv = 0.0070996 // 1 kB * 11.37482325 A^3 in eV
  it.each([
    [`plain`, 0, -20.24695937, 0, -20.24695937, undefined],
    [`PSTRESS`, 1, -20.24695937, pv, -20.24695937, -20.23985977],
    [`van der Waals`, 0, -13.62101218, -0.58551974, -14.20653192, undefined],
    [`both`, 1, -13.62101218, pv - 0.58551974, -14.20653192, -14.19943232],
  ])(
    `reports the %s free energy as energy`,
    async (_label, pstress, scf, post_scf, energy, enthalpy) => {
      const step = calculation(Math.cbrt(11.37482325), frac_si_o, zero_forces, scf, {
        post_scf,
      })
      const [frame] = await frames_of(await open(vasprun([step], { pstress }), `vasprun.xml`))
      const { metadata } = frame
      // VASP prints 8 decimals
      expect(metadata?.energy).toBeCloseTo(energy, 7)
      expect(metadata?.energy_wo_entropy).toBeCloseTo(energy + 0.001, 7)
      expect(metadata?.energy_sigma_0).toBeCloseTo(energy + 0.002, 7)
      expect(metadata?.enthalpy).toStrictEqual(enthalpy && expect.closeTo(enthalpy, 7))
    },
  )

  it(`reads one frame per <calculation> with structure, forces, stress and energies`, async () => {
    const run = await open(vasprun(two_steps), `vasprun.xml`)
    expect(run.provenance.format).toBe(`vasprun`)
    expect(run.warnings).toStrictEqual([])
    const frames = await frames_of(run)
    expect(frames.map(({ step }) => step)).toStrictEqual([1, 2])
    expect(elements_of(frames[0])).toStrictEqual([`Si`, `O`])
    expect(frames[0].structure.sites[1].xyz).toStrictEqual([2.5, 2.5, 2.5])
    expect(lattice_of(frames[1]).a).toBeCloseTo(5.2, 12)
    expect(frames[1].structure.sites[1].xyz[2]).toBeCloseTo(0.52 * 5.2, 12)
    expect(frames[0].metadata).toMatchObject({
      energy: -10,
      energy_wo_entropy: -9.999,
      energy_sigma_0: -9.998,
      n_scf_steps: 2,
      force_max: 0.1,
      force_norm: 0.1,
      volume: 125,
    })
    expect(frames[0].metadata).not.toHaveProperty(`forces`)
    // VASP prints kB, the labels declare GPa
    expect(frames[0].metadata?.pressure).toBeCloseTo(-0.6, 12)
    // oxfmt-ignore
    expect(frames[0].metadata?.stress).toStrictEqual([[-0.3, 0, 0], [0, -0.6, 0], [0, 0, -0.9]].map((row) => row.map((val) => expect.closeTo(val, 12))))
    expect(frames[1].metadata?.n_scf_steps).toBe(3)
    expect(frames[0].structure.sites[0].properties?.force).toStrictEqual([0.1, 0, 0])
    expect(run.atom_masses).toStrictEqual([28.085, 15.999])
    // POTIM is only a time step for MD (IBRION = 0)
    expect(run.time_step).toBeUndefined()
    expect(run.metadata).toMatchObject({ ibrion: 2, vasp_version: `6.4.2`, mass_unit: `amu` })
    // recognised by content when the filename gives no hint
    expect((await open(vasprun(two_steps))).provenance.format).toBe(`vasprun`)
  })

  // LEPSILON and IBRION=8 runs append <scstep>s of the linear response to the ionic step
  it(`ignores linear-response SCF steps after the closing energy`, async () => {
    const response = `<scstep>\n<energy>\n${energies(-927)}\n</energy>\n</scstep>`
    const step = calculation(5, frac_si_o, zero_forces, -40).replace(
      `</calculation>`,
      `${response}\n${response}\n</calculation>`,
    )
    const [frame] = await frames_of(await open(vasprun([step]), `vasprun.xml`))
    expect(frame.metadata).toMatchObject({
      energy: -40,
      energy_sigma_0: -39.998,
      n_scf_steps: 2,
    })
  })

  it(`treats POTIM as the MD time step and keeps thermostat energies for IBRION = 0`, async () => {
    const md_step = calculation(5, frac_si_o, zero_forces, -10, { md: true })
    const run = await open(vasprun([md_step], { ibrion: 0, potim: 2 }), `vasprun.xml`)
    expect(run.time_step).toStrictEqual({ value: 2, unit: `fs` })
    expect((await materialize_frame_result(run.read_frame(0))).metadata).toMatchObject({
      kinetic_energy: 0.5,
      total_energy: -9.5,
    })
  })

  // A machine-learned force field writes its steps without a <calculation>, or as a lone
  // <energy>: dropping them uncounted put the following steps at the wrong time
  it(`reads machine-learned steps and counts those without a geometry`, async () => {
    const ml_step = calculation(5.1, frac_si_o, zero_forces, -11, { n_scf: 0, md: true })
      .replaceAll(/<\/?calculation>\n?/g, ``)
      .trim()
    const lone_energy = `<energy>\n${energies(-12)}\n</energy>`
    const content = vasprun([two_steps[0], ml_step, lone_energy, two_steps[1]], { ibrion: 0 })
    const run = await open(content, `vasprun.xml`)
    expect(run.warnings).toStrictEqual([])
    const frames = await frames_of(run)
    expect(frames.map(({ step, metadata }) => [step, metadata?.energy])).toStrictEqual([
      [1, -10],
      [2, -11],
      [4, -10.5],
    ])
    expect(lattice_of(frames[1]).a).toBeCloseTo(5.1, 12)
    expect(frames[1].metadata).toMatchObject({ kinetic_energy: 0.5, force_max: 0 })
    expect(frames[1].metadata?.pressure).toBeCloseTo(-0.6, 12)
    expect(frames[1].metadata).not.toHaveProperty(`n_scf_steps`)
  })

  // As the OUTCAR reader: later steps keep their number, an overflowed stress drops alone
  it(`skips blown-up steps and drops an overflowed stress`, async () => {
    const [step_1, step_2] = two_steps
    const overflow = step_1.replace(
      `<v> 0.1  0  0 </v>`,
      `<v>****************       0.00000000</v>`,
    )
    const no_stress = step_2.replace(`<v> 0  0  -9 </v>`, `<v> 0  0  NaN </v>`)
    const run = await open(vasprun([step_1, overflow, no_stress]), `vasprun.xml`)
    expect(await steps_of(run)).toStrictEqual([1, 3])
    const reason = `Non-finite or overflowed vasprun.xml values in ionic step`
    expect(run.warnings).toStrictEqual([`Skipping 1 vasprun.xml frame(s): ${reason} 2`])
    expect((await frames_of(run))[1].metadata).not.toHaveProperty(`stress`)
    await expect(open(vasprun([overflow]), `vasprun.xml`)).rejects.toThrow(`${reason} 1`)
  })

  it(`drops mismatched force rows and an unclosed final <calculation> with warnings`, async () => {
    const short_forces = calculation(5, frac_si_o, [[0.1, 0, 0]], -9.5)
    const torn = calculation(5, frac_si_o, zero_forces, -9, { close: false })
    const run = await open(vasprun([...two_steps, short_forces, torn]), `vasprun.xml`)
    expect(await steps_of(run)).toStrictEqual([1, 2, 3])
    expect(run.warnings).toStrictEqual([
      `vasprun.xml ionic step 3: 1 force rows for 2 atoms, forces dropped`,
      `Dropping incomplete final vasprun.xml <calculation> block (ionic step 4)`,
    ])
    // the frame survives without forces, on neither the metadata nor the sites
    const frame = await materialize_frame_result(run.read_frame(2))
    expect(frame.metadata).not.toHaveProperty(`forces`)
    expect(frame.structure.sites[0].properties?.force).toBeUndefined()
  })

  // oxfmt-ignore
  it.each([
    [`no <modeling> root`, `<?xml version="1.0"?><phonopy></phonopy>`, `missing <modeling> root element`],
    [`no <atominfo>`, `<modeling>${two_steps[0]}</modeling>`, `no complete <atominfo>`],
    [`an unknown element`, vasprun(two_steps, { atoms: atominfo([[`Xx`, 1], [`O`, 2]], []) }), `Unknown element symbol in vasprun.xml <atominfo>: "Xx"`],
    [`only torn calculations`, vasprun([calculation(5, frac_si_o, [], -9, { close: false })]), `contains no complete <calculation>`],
    [`a position count that does not match the atoms`, vasprun([calculation(5, [[0, 0, 0]], [], -9)]), `ionic step 1: 1 positions for 2 atoms`],
    [`a malformed position row`, vasprun([calculation(5, [[0, 0], [0.5, 0.5, 0.5]], [], -9)]), `<varray name="positions"> row is not a triple`],
  ])(`rejects a vasprun.xml with %s`, async (_label, content, error) => {
    await expect(open(content, `vasprun.xml`)).rejects.toThrow(error)
  })
})

// === VASP OUTCAR ===

describe(`OUTCAR`, () => {
  const lattice_block = (lat_a: number): string =>
    [
      `  direct lattice vectors                 reciprocal lattice vectors`,
      `    ${lat_a} 0.000000000  0.000000000     ${1 / lat_a}  0.000000000  0.000000000`,
      `     0.000000000 ${lat_a}  0.000000000     0.000000000  ${1 / lat_a}  0.000000000`,
      `     0.000000000  0.000000000 ${lat_a}     0.000000000  0.000000000  ${1 / lat_a}`,
    ].join(`\n`)
  // One ionic step in OUTCAR order: SCF iterations, stress, cell, position/force table,
  // energies, then (MD) the thermostat block
  const ionic_step = (
    step: number,
    lat_a: number,
    rows: (number | string)[][],
    energy: number,
    {
      n_scf = 4,
      md: molecular_dynamics = false,
      ml: machine_learning = false,
      truncate_rows = 0,
      pv = 0,
    } = {},
  ): string =>
    [
      // every SCF iteration prints its own (unconverged) TOTEN, which must not leak into
      // the previous ionic step's frame
      ...Array.from(
        { length: n_scf },
        (_val, scf_idx) =>
          `----- Iteration ${step}(${scf_idx + 1}) -----\n  free energy    TOTEN  =  ${energy + 1} eV`,
      ),
      `  ${machine_learning ? `ML ` : ``}FORCE on cell =-STRESS in cart. coord. units (eV/cell)`,
      `  in kB      -1.00000    -2.00000    -3.00000     0.10000     0.20000     0.30000`,
      `  external pressure =       -2.00 kB  Pullay stress =        0.00 kB`,
      lattice_block(lat_a),
      ``,
      `  POSITION                                       TOTAL-FORCE (eV/Angst)${machine_learning ? ` (ML)` : ``}`,
      ` -----------------------------------------------------------------------------------`,
      ...rows
        .slice(0, rows.length - truncate_rows)
        .map((row) => `      ${row.join(`      `)}`),
      ...(truncate_rows > 0
        ? []
        : [
            ` -----------------------------------------------------------------------------------`,
            `    total drift:                                0.000000      0.000000      0.000000`,
            ``,
            `  free  energy   ${machine_learning ? `ML ` : ``}TOTEN  =       ${energy} eV`,
            ``,
            `  ${machine_learning ? `ML ` : ``}energy  without entropy=      ${energy + 0.001}  ${machine_learning ? `ML ` : ``}energy(sigma->0) =      ${energy + 0.002}`,
            ...(pv
              ? [`  enthalpy is  TOTEN    =       ${energy + pv} eV   P V=        ${pv}`]
              : []),
            ...(molecular_dynamics
              ? [
                  `  kinetic energy EKIN   =         0.250000`,
                  `  kin. lattice  EKIN_LAT=         0.000000  (temperature  300.50 K)`,
                  `  total energy   ETOTAL =        ${energy + 0.25} eV`,
                ]
              : []),
          ]),
    ].join(`\n`)
  const header = ({
    ibrion = 2,
    potim = 0.5,
    species = `VRHFIN`,
    // oxfmt-ignore
    types = [[`Si`, 28.085, 1], [`O`, 15.999, 2]] as [string, number, number][],
  } = {}): string =>
    [
      ` vasp.6.4.2 18Apr23 (build Jan 01 2024) complex`,
      ` executed on LinuxGNU date 2024.01.01`,
      ` INCAR:`,
      `   IBRION = ${ibrion}`,
      ...types.map(([symbol]) => ` POTCAR:    PAW_PBE ${symbol}_pv 06Sep2000`),
      ...types.flatMap(([symbol, mass]) =>
        species === `VRHFIN`
          ? [
              ` POTCAR:    PAW_PBE ${symbol}_pv 06Sep2000`,
              `   VRHFIN =${symbol}: s2p2`,
              `   POMASS =   ${mass}; ZVAL   =    4.000    mass and valenz`,
            ]
          : [` POTCAR:    PAW_PBE ${symbol}_pv 06Sep2000`],
      ),
      lattice_block(5),
      `   ions per type =               ${types.map(([_symbol, _mass, count]) => count).join(`   `)}`,
      `   POTIM  = ${potim}    time-step for ionic-motion`,
    ].join(`\n`)
  // oxfmt-ignore
  const rows_1 = [[0, 0, 0, 0.1, 0, 0], [2.5, 2.5, 2.5, -0.05, 0, 0], [2.5, 2.5, 0, -0.05, 0, 0]]
  // oxfmt-ignore
  const rows_2 = [[0, 0, 0, 0.01, 0, 0], [2.6, 2.6, 2.6, -0.005, 0, 0], [2.6, 2.6, 0, -0.005, 0, 0]]
  const relaxation = [
    header(),
    ionic_step(1, 5, rows_1, -20),
    ionic_step(2, 5.2, rows_2, -20.5, { n_scf: 6, pv: 1.25 }),
  ].join(`\n`)

  it(`reads one frame per POSITION / TOTAL-FORCE table with the cell, stress and energies around it`, async () => {
    const run = await open(relaxation, `OUTCAR`)
    expect(run.provenance.format).toBe(`outcar`)
    expect(run.warnings).toStrictEqual([])
    const frames = await frames_of(run)
    expect(frames.map(({ step }) => step)).toStrictEqual([1, 2])
    expect(elements_of(frames[0])).toStrictEqual([`Si`, `O`, `O`])
    expect(frames[0].structure.sites[1].xyz).toStrictEqual([2.5, 2.5, 2.5])
    expect(lattice_of(frames[1]).a).toBeCloseTo(5.2, 12)
    expect(frames[0].metadata).toMatchObject({
      energy: -20,
      energy_wo_entropy: -19.999,
      energy_sigma_0: -19.998,
      n_scf_steps: 4,
      force_max: 0.1,
      volume: 125,
    })
    // VASP prints kB, the labels declare GPa
    expect(frames[0].metadata?.pressure).toBeCloseTo(-0.2, 12)
    // Without these an OUTCAR run showed pressure alone, and stress_frobenius had no producer
    expect(frames[0].metadata?.stress_max).toBeCloseTo(0.3, 12)
    expect(frames[0].metadata?.stress_frobenius).toBeCloseTo(Math.sqrt(0.1428), 12)
    // oxfmt-ignore
    expect(frames[0].metadata?.stress).toStrictEqual([[-0.1, 0.01, 0.03], [0.01, -0.2, 0.02], [0.03, 0.02, -0.3]].map((row) => row.map((val) => expect.closeTo(val, 12))))
    expect(frames[0].metadata?.force_norm).toBeCloseTo(Math.sqrt(0.015 / 3), 12)
    expect(frames[1].metadata).toMatchObject({
      energy: -20.5,
      enthalpy: -19.25,
      n_scf_steps: 6,
    })
    expect(frames[0].metadata).not.toHaveProperty(`enthalpy`)
    expect(frames[0].structure.sites[0].properties?.force).toStrictEqual([0.1, 0, 0])
    expect(run.atom_masses).toStrictEqual([28.085, 15.999, 15.999])
    expect(run.time_step).toBeUndefined()
    expect(run.metadata).toMatchObject({ ibrion: 2, vasp_version: `vasp.6.4.2` })
    // recognised by content when the filename gives no hint
    expect((await open(relaxation)).provenance.format).toBe(`outcar`)
  })

  // VASP prints the stress as 6F12.5, so from -10000 or 100000 kB on adjacent values touch;
  // splitting on whitespace dropped the whole tensor of such a frame, and splitting on any
  // decimal run mis-split a positive 6-digit value. Asterisks (past 1e6 kB) drop the stress.
  // oxfmt-ignore
  it.each([
    [`negative 5-digit`, `-12345.67890-23456.78901    -3.00000     0.10000     0.20000     0.30000`, [-12345.6789, -23456.78901, -3, 0.1, 0.2, 0.3]],
    [`positive 6-digit`, `    -3.00000123456.78901   100.50000     0.10000     0.20000234567.10000`, [-3, 123456.78901, 100.5, 0.1, 0.2, 234567.1]],
    [`mixed-sign`, `    -3.00000123456.78901   100.50000-12345.67890     0.10000234567.10000`, [-3, 123456.78901, 100.5, -12345.6789, 0.1, 234567.1]],
    [`overflowed`, `************-23456.78901    -3.00000     0.10000     0.20000     0.30000`, null],
  ])(`reads a %s stress line whose fixed-width fields run together`, async (_label, kbar, kb) => {
    const merged = relaxation.replace(/in kB.*/, `in kB  ${kbar}`)
    const [frame] = await frames_of(await open(merged, `OUTCAR`))
    if (!kb) return expect(frame.metadata).not.toHaveProperty(`stress`)
    const [xx, yy, zz, xy, yz, zx] = kb.map((value) => value / 10)
    expect(frame.metadata?.stress).toStrictEqual(
      [[xx, xy, zx], [xy, yy, yz], [zx, yz, zz]].map((row) => row.map((val) => expect.closeTo(val, 9))),
    )
  })

  it(`reads MD thermostat lines, ML-labelled tables and POTIM as the time step`, async () => {
    const content = [
      header({ ibrion: 0, potim: 1.5 }),
      ionic_step(1, 5, rows_1, -20, { md: true, ml: true, n_scf: 0 }),
    ].join(`\n`)
    const run = await open(content, `md/OUTCAR`)
    expect(run.time_step).toStrictEqual({ value: 1.5, unit: `fs` })
    const { metadata } = await materialize_frame_result(run.read_frame(0))
    expect(metadata).toMatchObject({
      energy: -20,
      energy_wo_entropy: -19.999,
      kinetic_energy: 0.25,
      temperature: 300.5,
      total_energy: -19.75,
    })
    expect(metadata).not.toHaveProperty(`n_scf_steps`)
  })

  // On-the-fly training prints the force field's prediction of a step, then its first-principles
  // result: two frames per step doubled the time axis and mixed both energies (0 eV untrained)
  it.each([
    [`finite`, rows_2],
    [`blown-up`, [[`NaN`, 0, 0, 0, 0, 0], ...rows_2.slice(1)]],
  ])(
    `replaces a %s machine-learned prediction by the recomputed step`,
    async (_label, rows) => {
      const ml = { md: true, ml: true, n_scf: 0 }
      const content = [
        header({ ibrion: 0 }),
        ionic_step(1, 5, rows, 0, ml),
        ionic_step(1, 5, rows_1, -20, { md: true }),
        ionic_step(2, 5, rows_1, -21, ml),
        ionic_step(3, 5, rows, -99, ml),
        ionic_step(3, 5, rows_1, -22, { md: true }),
      ].join(`\n`)
      const run = await open(content, `OUTCAR`)
      expect(run.warnings).toStrictEqual([])
      const frames = await frames_of(run)
      expect(
        frames.map(({ step, metadata }) => [step, metadata?.energy, metadata?.n_scf_steps]),
      ).toStrictEqual([
        [1, -20, 4],
        [2, -21, undefined],
        [3, -22, 4],
      ])
      expect(frames[2].structure.sites[0].properties?.force).toStrictEqual([0.1, 0, 0])
    },
  )

  it.each([0, 1])(
    `keeps the prediction while its recomputation has %i rows`,
    async (n_rows) => {
      const truncate_rows = rows_1.length - n_rows
      const content = [
        header({ ibrion: 0 }),
        ionic_step(1, 5, rows_1, -20, { md: true, ml: true, n_scf: 0 }),
        ionic_step(1, 5, rows_2, -21, { md: true, truncate_rows }),
      ].join(`\n`)
      const run = await open(content, `OUTCAR`)
      expect(run.warnings).toStrictEqual([
        expect.stringContaining(`Dropping truncated final OUTCAR frame 1`),
      ])
      const frames = await frames_of(run)
      expect(frames.map(({ step, metadata }) => [step, metadata?.energy])).toStrictEqual([
        [1, -20],
      ])
    },
  )

  // NMR runs (LCHIMAG) append SCF cycles with no ionic step number; the last one's TOTEN
  // replaced a real run's -18.06 eV by -0.08 eV
  it(`ignores linear-response energies after the ionic step`, async () => {
    const cycles = [`VDIR  3 Iteration (   1)`, `Iteration (   1)`]
      .map(
        (label) => `------ ${label} ------\n  free energy    TOTEN  =        -0.08416702 eV`,
      )
      .join(`\n`)
    const [frame] = await frames_of(
      await open([header(), ionic_step(1, 5, rows_1, -20), cycles].join(`\n`), `OUTCAR`),
    )
    expect(frame.metadata).toMatchObject({ energy: -20, energy_sigma_0: -19.998 })
  })

  // VASP prints the cell as 3F13.9, so a component of -10 A or below touches the one before
  // it: the a vector of a hexagonal cell from 11.6 A on, which failed the whole OUTCAR
  it(`reads POTCAR-echo species and lattice rows whose fixed-width components run together`, async () => {
    const hex_block = [
      `  direct lattice vectors                 reciprocal lattice vectors`,
      `    10.000000000-17.320508076  0.000000000     0.050000000 -0.028867513  0.000000000`,
      `    10.000000000 17.320508076  0.000000000     0.050000000  0.028867513  0.000000000`,
      `     0.000000000  0.000000000-12.500000000     0.000000000  0.000000000 -0.080000000`,
    ].join(`\n`)
    const content = [header({ species: `POTCAR` }), ionic_step(1, 5, rows_1, -20)].join(`\n`)
    const run = await open(content.replaceAll(lattice_block(5), hex_block), `OUTCAR`)
    const [frame] = await frames_of(run)
    // oxfmt-ignore
    expect(lattice_of(frame).matrix).toStrictEqual([[10, -17.320508076, 0], [10, 17.320508076, 0], [0, 0, -12.5]])
    expect(elements_of(frame)).toStrictEqual([`Si`, `O`, `O`])
    expect(run.atom_masses).toBeUndefined()
    expect(run.warnings).toStrictEqual([])
  })

  // A running job's OUTCAR ends anywhere: mid-table, mid-row or mid-lattice block
  const step_3 = ionic_step(3, 5.2, rows_2, -20.6)
  const row_2_start = step_3.indexOf(`2.6      2.6      2.6`)
  const lattice_start = step_3.indexOf(lattice_block(5.2))
  it.each([
    [`position table`, ionic_step(3, 5.2, rows_2, -20.6, { truncate_rows: 2 })],
    [`position row`, `${step_3.slice(0, row_2_start)}2.6      2.`],
    [`lattice block`, step_3.slice(0, lattice_start + 120)],
  ])(`drops a final frame torn inside its %s with a warning`, async (_label, torn) => {
    const run = await open(`${relaxation}\n${torn}`, `OUTCAR`)
    expect(await steps_of(run)).toStrictEqual([1, 2])
    const warning = expect.stringContaining(`Dropping truncated final OUTCAR frame 3`)
    expect(run.warnings).toStrictEqual([warning])
  })

  // A diverged run prints NaN and an overflowing field (F13.5 positions, F14.6 forces) as
  // asterisks: such a frame is skipped, mid-run or last (a complete NaN last row is no torn
  // one), and later frames keep their ionic step
  const nan_rows = [Array(6).fill(`NaN`), ...rows_2.slice(1)]
  // oxfmt-ignore
  it.each([
    [`a NaN row mid-run`, nan_rows, 2, [1, 3], `line 48 "      NaN      NaN      NaN      NaN      NaN      NaN"`],
    [`an overflowed force mid-run`, [rows_2[0], [2.6, 2.6, 2.6, `-0.005**************`, 0], rows_2[2]], 2, [1, 3], `line 49 "      2.6      2.6      2.6      -0.005**************      0"`],
    [`an overflowed position mid-run`, [rows_2[0], [`*************`, 2.6, 2.6, -0.005, 0, 0], rows_2[2]], 2, [1, 3], `line 49 "      *************      2.6      2.6      -0.005      0      0"`],
    [`a NaN last row`, [...rows_2.slice(0, 2), [`nan`, 0, 0, 0, 0, `-inf`]], 3, [1, 2], `line 69 "      nan      0      0      0      0      -inf"`],
    [`a NaN row after SCF steps`, nan_rows, 2, [1, 3], `line 54 "      NaN      NaN      NaN      NaN      NaN      NaN"`, 3],
  ])(`skips a blown-up frame with %s`, async (_label, bad_rows, bad_step, steps, where, bad_n_scf = 0) => {
    const steps_content = [1, 2, 3].map((step) =>
      ionic_step(step, 5, step === bad_step ? bad_rows : rows_1, -20 - step, {
        n_scf: step === bad_step ? bad_n_scf : 0,
      }),
    )
    const run = await open([header(), ...steps_content].join(`\n`), `OUTCAR`)
    expect(await steps_of(run)).toStrictEqual(steps)
    expect(run.warnings).toStrictEqual([
      `Skipping 1 OUTCAR frame(s): Non-finite or overflowed OUTCAR values in frame ${bad_step} ${where}`,
    ])
    // the skipped frame's energies don't land on the frame before it (no SCF line between),
    // nor its SCF count on the frame after it (an MLFF step prints no SCF iterations)
    const frames = await frames_of(run)
    const energy_scf = frames.map(({ metadata }) => [metadata?.energy, metadata?.n_scf_steps])
    expect(energy_scf).toStrictEqual(steps.map((step) => [-20 - step, undefined]))
  })

  // oxfmt-ignore
  it.each([
    [`no vasp banner`, `some log\nPOSITION TOTAL-FORCE`, `Not an OUTCAR file`],
    [`no ions per type line`, ` vasp.6.4.2\n VRHFIN =Si:\n${ionic_step(1, 5, rows_1, -20)}`, `no "ions per type" line`],
    [`more species than counts`, header({ types: [[`Si`, 28, 1], [`O`, 16, 1], [`H`, 1, 1]] }).replace(/ions per type =.*/, `ions per type = 1 2`), `lists 3 species (Si, O, H) but 2 ion counts`],
    [`an unknown element`, [header({ types: [[`Xx`, 28, 1], [`O`, 16, 2]] }), ionic_step(1, 5, rows_1, -20)].join(`\n`), `Unknown element symbol in OUTCAR: "Xx"`],
    // Same header-declared allocation as the XDATCAR row above, from a 107-byte file
    [`an ion count larger than the file`, header({ types: [[`Si`, 28, 200000000]] }), `ion counts declare 200000000 ions (Si = 200000000) but only 14 OUTCAR lines remain`],
    [`no position table`, header(), `contains no POSITION / TOTAL-FORCE table`],
    [`a corrupt position row`, [header(), ionic_step(1, 5, [[0, 0, 0, 0, 0, 0], [1, 1, `x`, 0, 0, 0], [2, 2, 2, 0, 0, 0]], -20), ionic_step(2, 5, rows_2, -20)].join(`\n`), `is not a position + force sextet`],
    [`only blown-up frames`, [header(), ionic_step(1, 5, nan_rows, -20)].join(`\n`), `Non-finite or overflowed OUTCAR values in frame 1 line 37 "      NaN      NaN`],
    [`a truncated lattice block`, [header(), ionic_step(1, 5, rows_1, -20), ionic_step(2, 5.2, rows_2, -20.5).replace(lattice_block(5.2), lattice_block(5.2).split(`\n`).slice(0, 3).join(`\n`))].join(`\n`), `"direct lattice vectors" is not followed by three rows of finite numbers`],
  ])(`rejects an OUTCAR with %s`, async (_label, content, error) => {
    await expect(open(content, `OUTCAR`)).rejects.toThrow(error)
  })
})

// === VASP run output detection ===

describe(`VASP run output detection`, () => {
  // indexing agrees with FORMAT_PATTERNS.vasp: a known extension overrules an XDATCAR* name
  // oxfmt-ignore
  it.each([
    [`OUTCAR`, true, false], [`relax/outcar.gz`, true, false], [`OUTCAR_step2`, true, false],
    [`vasprun.xml`, true, false], [`run1.vasprun.xml.gz`, true, false], [`vasprun_relax.xml`, true, false],
    [`vasprun.h5`, false, false], [`phonopy.xml`, false, false], [`INCAR`, false, false],
    [`XDATCAR_nvt.gz`, true, true], [`XDATCAR_md.json`, true, false], [`md.xyz`, true, true],
  ])(`is_trajectory_file(%s) -> %s, is_indexable_trajectory_filename -> %s`, (filename, is_traj, indexable) => {
    expect([is_trajectory_file(filename), is_indexable_trajectory_filename(filename)]).toStrictEqual([is_traj, indexable])
  })

  // A file viewer opens one frame as a structure (is_trajectory_file); the trajectory viewer
  // also reads one frame of a trajectory format as a run (is_single_frame_trajectory), but never
  // a structure format: a 1-atom POSCAR ends in what reads as an XYZ frame, a stray marker in a
  // CIF comment or notes is no XDATCAR or dump
  const xyz_frame = `1\nProperties=species:S:1:pos:R:3 energy=-1\nFe 0 0 0\n`
  const dump_frame = `ITEM: TIMESTEP\n0\nITEM: NUMBER OF ATOMS\n1\nITEM: BOX BOUNDS pp pp pp\n0 1\n0 1\n0 1\nITEM: ATOMS id type x y z\n1 1 0 0 0\n`
  const cell = `1.0\n5.43 0 0\n0 5.43 0\n0 0 5.43\n`
  // oxfmt-ignore
  it.each([
    [`one.extxyz`, false, true, xyz_frame],
    [`two.xyz`, true, true, xyz_frame + xyz_frame],
    [`8a3bf2c4`, false, true, xyz_frame], // a blob: URL basename gives no hint
    [`md`, false, true, dump_frame],
    [`Si_run`, false, true, `Si\n${cell}Si\n1\nDirect configuration=     1\n0 0 0\n`],
    [`POSCAR`, false, false, `Cu\n${cell}Cu\n1\nDirect\n0 0 0\n`],
    [`Si.cif`, false, false, `data_Si\n# from Direct configuration= 3\n_cell_length_a 5.43\n`],
    [`notes`, false, false, `see ITEM: TIMESTEP in the LAMMPS docs\n`],
  ])(`%s: is_trajectory_file %s, is_single_frame_trajectory %s`, (filename, multi, single, content) => {
    expect([is_trajectory_file(filename, content), is_single_frame_trajectory(filename, content)]).toStrictEqual([multi, single])
  })

  const modeling = `<?xml version="1.0"?>\n<modeling>\n<generator/>`
  const banner = ` vasp.6.4.2 18Apr23\n POSITION TOTAL-FORCE`
  // oxfmt-ignore
  it.each([
    [`vasprun`, modeling, undefined, true],
    [`vasprun`, modeling, `blob:uuid`, true],
    [`vasprun`, `<?xml version="1.0"?><phonopy/>`, `phonopy.xml`, false],
    [`vasprun`, modeling, `run_final.xml`, true], // a renamed vasprun still sniffs by content
    [`vasprun`, modeling, `md.lammpstrj`, false],
    [`vasprun`, `nothing`, `vasprun.xml`, true],
    [`outcar`, banner, undefined, true],
    [`outcar`, banner, `run.log`, true],
    [`outcar`, banner, `md.xyz`, false],
    [`outcar`, `POSITION TOTAL-FORCE without banner`, undefined, false],
    [`outcar`, ` vasp.6.4.2 killed before any ionic step`, undefined, false],
    [`outcar`, `nothing`, `OUTCAR`, true],
    [`outcar`, banner, `OUTCAR_relax.json`, false],
    [`vasp`, `{"frames": []}`, `XDATCAR_md.json`, false],
  ] as const)(`FORMAT_PATTERNS.%s(%j, %s) -> %s`, (format, data, filename, expected) => {
    expect(FORMAT_PATTERNS[format](data, filename)).toBe(expected)
  })
})

// === LAMMPS dumps ===

describe(`LAMMPS`, () => {
  // Orthogonal 10x10x10 box frame(s) with one atom per entry of `types`, timesteps 0, 100, ...
  const lammps_frames = (
    types: number[],
    opts: { n_frames?: number; pbc?: string; times?: (number | undefined)[] } = {},
  ): string => {
    const { n_frames = 1, pbc, times } = opts
    const atom_lines = types.map(
      (atom_type, atom_idx) => `${atom_idx + 1} ${atom_type} ${atom_idx}.0 0.0 0.0`,
    )
    return Array.from({ length: n_frames }, (_unused, frame_idx) =>
      lammps_frame(`id type x y z`, atom_lines, {
        timestep: frame_idx * 100,
        pbc,
        time: times?.[frame_idx],
      }),
    ).join(`\n`)
  }
  const frame_0 = lammps_frame(`id type x y z`, [`1 1 1 0 0`, `2 1 8 0 0`])
  // three type-1 atoms, the middle one (which an indexed open skips past frame 0) as `middle`
  const three_atoms = (middle = `2 1 2 0 0`) => [`1 1 1 0 0`, middle, `3 1 3 0 0`]

  // The last three tokens of the BOX BOUNDS line are boundary flags only when they read as
  // flags. A triclinic header with none appended puts `xy xz yz` there, none of which starts
  // with `p`, so the frame used to come out fully aperiodic and render with no periodic images.
  // (Headers with flags: `parses inline frames` and `converts restricted-triclinic bounds`.)
  it(`reads a restricted triclinic header with no flags as fully periodic`, async () => {
    const dump = `ITEM: TIMESTEP\n0\nITEM: NUMBER OF ATOMS\n1\nITEM: BOX BOUNDS xy xz yz\n0 10 0\n0 10 0\n0 10 0\nITEM: ATOMS id type x y z\n1 1 0 0 0`
    const run = await open(dump, `t.lammpstrj`)
    expect(lattice_of(run.preview).pbc).toStrictEqual([true, true, true])
  })

  // ITEM: TIME is absolute and unitless: it lands in frame metadata but never becomes a
  // time_step, which needs a unit to mean anything
  it(`parses inline frames, PBC flags, box-origin translation and ITEM: TIME`, async () => {
    const run = await open(
      lammps_frames([1, 1, 2], { n_frames: 2, pbc: `ff pp pp`, times: [0, 0.1] }),
      `t.lammpstrj`,
    )
    expect(run.provenance.format).toBe(`lammps`)
    expect(run.frame_count).toBe(2)
    expect(run.preview.structure.sites).toHaveLength(3)
    expect(lattice_of(run.preview).pbc).toStrictEqual([false, true, true])
    const frames = await frames_of(run)
    expect(frames.map(({ step }) => step)).toStrictEqual([0, 100])
    expect(frames[1].structure.sites.map(({ xyz }) => xyz[0])).toStrictEqual([0, 1, 2])
    expect(frames.map((frame) => frame.metadata?.time)).toStrictEqual([0, 0.1])
    expect(frames[0].metadata).not.toHaveProperty(`timestep`) // it is the frame's step
    expect(run.time_step).toBeUndefined()
  })

  // `dump_modify units yes` names the unit style once, before the first frame. Every row is the
  // same triclinic cell of 5 x 6 x 7 A with tilt xy = 1 A and origin (1, 2, 3) A.
  it.each([
    [`metal`, 1],
    [`lj`, 1],
    [`electron`, 0.529177210544],
    [`nano`, 10],
    [`micro`, 1e4],
    [`cgs`, 1e8],
    [`si`, 1e10],
  ])(`reads ITEM: UNITS %s lengths in angstrom`, async (style, angstrom) => {
    const line = (...values: number[]) => values.map((value) => value / angstrom).join(` `)
    for (const [columns, atom, unwrapped] of [
      [`x y z`, line(2, 4, 6), [1, 2, 3]],
      [`xs ys zs ix iy iz`, `0 0.5 0.25 0 1 0`, [1.5, 9, 1.75]],
    ] as const) {
      const dump_frame = (step: number) =>
        `ITEM: TIMESTEP\n${step}\nITEM: NUMBER OF ATOMS\n1\nITEM: BOX BOUNDS xy xz yz pp pp pp\n${line(1, 7, 1)}\n${line(2, 8, 0)}\n${line(3, 10, 0)}\nITEM: ATOMS type ${columns}\n1 ${atom}`
      const content = `ITEM: UNITS\n${style}\n${dump_frame(0)}\n${dump_frame(1)}`
      for (const index_above_bytes of [Infinity, 0]) {
        const run = await open(content, `units.lammpstrj`, { index_above_bytes })
        expect(run.frame_count).toBe(2)
        for (const frame of await frames_of(run)) {
          expect_close(lattice_of(frame).matrix.flat(), [5, 0, 0, 1, 6, 0, 0, 0, 7], 12)
          expect_close(frame.structure.sites[0].xyz, unwrapped, 12)
          expect_close(frame.metadata?.box_origin as number[], [1, 2, 3], 12)
        }
      }
    }
  })

  // Corruption inside a frame is an error naming its line and timestep; it used to skip the
  // atom or frame silently and surface only as "No valid frames found"
  // oxfmt-ignore
  it.each([
    [`no type, element or mass column`, lammps_frame(`id x y z`, [`1 0 0 0`]),
      `LAMMPS frame at timestep 0 has no type, element or mass column in "ITEM: ATOMS id x y z"`],
    [`untyped coarse-grained mass`, lammps_frame(`id mass x y z`, [`1 72.0 0 0 0`]),
      `LAMMPS atom line 10 (timestep 0) names no element (mass "72.0") and has no type column to fall back on`],
    [`no position columns`, lammps_frame(`id type vx vy vz`, [`1 1 0 0 0`]),
      `LAMMPS frame at timestep 0 has no position columns (x y z, xs ys zs, xu yu zu or xsu ysu zsu) in "ITEM: ATOMS id type vx vy vz"`],
    // a repeat used to make the last index win, reading [9, 2, 3] here instead of [1, 2, 3]
    [`a column declared twice`, lammps_frame(`id type x y z x`, [`1 1 1 2 3 9`]),
      `LAMMPS frame at timestep 0 declares column "x" more than once in "ITEM: ATOMS id type x y z x"`],
    // non-positive types are rejected before the atomic-number lookup could index below H
    [`atom type 0`, lammps_frame(`id type x y z`, [`1 0 0 0 0`]), `LAMMPS atom line 10 (timestep 0) has invalid type "0"`],
    [`atom type -1`, lammps_frame(`id type x y z`, [`1 -1 0 0 0`]), `LAMMPS atom line 10 (timestep 0) has invalid type "-1"`],
    [`atom type bad`, lammps_frame(`id type x y z`, [`1 bad 0 0 0`]), `LAMMPS atom line 10 (timestep 0) has invalid type "bad"`],
    [`unknown element symbol`, lammps_frame(`id element x y z`, [`1 Xx 0 0 0`]),
      `LAMMPS atom line 10 (timestep 0) names no element (element "Xx") and has no type column to fall back on`],
    [`short atom line`, lammps_frame(`id type x y z`, [`1 1 0 0`]), `LAMMPS atom line 10 (timestep 0) has 4 columns, expected 5`],
    [`non-numeric coordinate`, lammps_frame(`id type x y z`, [`1 1 0 xx 0`]),
      `LAMMPS atom line 10 (timestep 0) has non-numeric coordinates: "1 1 0 xx 0"`],
    [`non-integer timestep`, lammps_frame(`id type x y z`, [`1 1 1 0 0`], { timestep: Number.NaN }),
      `Invalid LAMMPS timestep "NaN" at line 2`],
    [`zero atom count`, lammps_frame(`id type x y z`, [], { n_atoms: 0 }), `Invalid LAMMPS atom count "0" at timestep 0 (line 4)`],
    [`malformed box bounds`, lammps_frame(`id type x y z`, [`1 1 1 0 0`]).replace(`0.0 10.0\n0.0 10.0\n0.0 10.0`, `0.0 10.0\n0.0 xx\n0.0 10.0`),
      `Invalid LAMMPS orthogonal BOX BOUNDS at timestep 0 (lines 6-8): 0.0 10.0 | 0.0 xx | 0.0 10.0`],
    [`infinite box bounds`, lammps_frame(`id type x y z`, [`1 1 1 0 0`]).replace(`0.0 10.0`, `0.0 1e999`),
      `Invalid LAMMPS orthogonal BOX BOUNDS at timestep 0 (lines 6-8): 0.0 1e999 | 0.0 10.0 | 0.0 10.0`],
    [`duplicate atom IDs`, `${frame_0}\n${lammps_frame(`id type x y z`, [`1 1 1.5 0 0`, `1 1 7.5 0 0`], { timestep: 1 })}`,
      `LAMMPS frame at timestep 1 has duplicate atom IDs`],
    ...[`0`, `bad`, `NaN`, `Infinity`].map((identifier) => [
      `invalid atom ID ${identifier}`, lammps_frame(`id element x y z`, [`${identifier} H 1 0 0`]),
      `LAMMPS atom line 10 (timestep 0) has invalid ID "${identifier}"`,
    ]),
    [`a frame that loses the ID column`, `${frame_0}\n${lammps_frame(`type x y z`, [`1 1 0 0`, `1 8 0 0`], { timestep: 1 })}`,
      `LAMMPS frame at timestep 1 lost the atom ID column`],
    // An interior frame shorter than its atom count runs into the next header
    // frame 0 is read in full, alone or followed by frames sampled past their middle atom
    ...[``, `\n${lammps_frame(`id type x y z`, three_atoms(), { timestep: 1 })}`].map((rest) => [
      `a middle atom line of frame 0${rest && ` before another frame`}`, `${lammps_frame(`id type x y z`, three_atoms(`2 0 2 0 0`))}${rest}`,
      `LAMMPS atom line 11 (timestep 0) has invalid type "0"`,
    ]),
    [`an interior frame missing atoms`, `${lammps_frame(`id type x y z`, [`1 1 1 0 0`], { n_atoms: 2 })}\n${lammps_frame(`id type x y z`, [`1 1 1 0 0`, `2 1 8 0 0`], { timestep: 1 })}`,
      `LAMMPS atom line 11 (timestep 0) has 2 columns, expected 5`],
    // an indexed open skipping its body by count would land on the next frame's first atom line
    [`an interior frame whose count runs into the next frame`, [frame_0, lammps_frame(`id type x y z`, three_atoms(), { timestep: 1, n_atoms: 13 }), lammps_frame(`id type x y z`, three_atoms(), { timestep: 2 })].join(`\n`),
      `LAMMPS atom line 24 (timestep 1) has 2 columns, expected 5`],
    [`an interior frame whose count ends on the next frame's atom count`, [frame_0, lammps_frame(`id type x y z`, three_atoms(), { timestep: 1, n_atoms: 5 }), lammps_frame(`id type x y z`, three_atoms(), { timestep: 2 })].join(`\n`),
      `LAMMPS atom line 24 (timestep 1) has 2 columns, expected 5`],
    [`an interior frame missing BOX BOUNDS`, `${frame_0}\nITEM: TIMESTEP\n1\nITEM: NUMBER OF ATOMS\n1\n${lammps_frame(`id type x y z`, [`1 1 2 0 0`], { timestep: 2 })}`,
      `LAMMPS frame at timestep 1 is missing "ITEM: BOX BOUNDS" before line`],
  ])(`rejects %s with line/frame context`, async (_label, content, error) => {
    // the indexed open makes every header and framing check the eager parse does, and reads
    // every atom line of these frames
    for (const index_above_bytes of [Infinity, 0])
      await expect(open(content, `bad.lammpstrj`, { index_above_bytes })).rejects.toThrow(error)
  })

  // `dump_modify element` names from a type label map (`O1`, `Fe_hs`) read as their leading
  // element with the label on the site, sorted by id with the atoms
  it(`reads labelled LAMMPS element columns as their leading element`, async () => {
    const atom_lines = [`2 Fe_hs 1 0 0`, `1 O1 0 0 0`, `3 Si 2 0 0`]
    const make_frame = (timestep: number) =>
      lammps_frame(`id element x y z`, atom_lines, { timestep })
    const content = `${make_frame(0)}\n${make_frame(1)}`
    for (const index_above_bytes of [Infinity, 0]) {
      const run = await open(content, `labels.lammpstrj`, { index_above_bytes })
      const frames = await frames_of(run)
      for (const frame of frames) {
        expect(elements_of(frame)).toStrictEqual([`O`, `Fe`, `Si`])
        expect(frame.structure.sites.map(({ label }) => label)).toStrictEqual([
          `O1`,
          `Fe_hs`,
          `Si3`,
        ])
      }
      expect(run.warnings).toStrictEqual([
        `LAMMPS element column holds labels (first "Fe_hs" at line 10); read each as its leading element ("Fe_hs" -> Fe) and kept it as the site label`,
      ])
    }
  })

  // Minimise, `reset_timestep 0`, run: the dump's steps go back once. Such a dump failed to
  // open; now every frame keeps its raw step, one warning names the reset, the plot falls back
  // to frame numbers and an analysis window spanning the reset is refused while one inside a
  // segment gets that segment's step interval
  it(`opens a dump whose timestep goes back at a reset`, async () => {
    const steps = [0, 5, 10, 0, 10, 20, 30]
    const content = steps
      .map((timestep, frame_idx) =>
        lammps_frame(`id type x y z`, [`1 1 ${frame_idx} 0 0`, `2 1 5 5 5`], { timestep }),
      )
      .join(`\n`)
    for (const index_above_bytes of [Infinity, 0]) {
      const run = await open(content, `min_then_md.lammpstrj`, {
        index_above_bytes,
        atom_type_mapping: { 1: `Ar` },
      })
      expect(await steps_of(run)).toStrictEqual(steps)
      const x_coords = (await frames_of(run)).map(({ structure }) => structure.sites[0].xyz[0])
      expect(x_coords).toStrictEqual([0, 1, 2, 3, 4, 5, 6])
      expect(run.warnings).toStrictEqual([
        `LAMMPS timestep goes back 1 time(s) (10 -> 0 at frame 4), as after reset_timestep or a restart appending to the dump: frames keep their raw steps, so the plot uses frame numbers and analyses need a window inside one segment`,
      ])
      await run.properties.done
      const frame_numbers = run.properties.rows.map(({ frame_number }) => frame_number)
      expect(available_x_quantities({ frame_numbers, steps })).toStrictEqual([`frame`])
      const interval = (start: number, end: number) =>
        analysis_step_interval((idx) => steps[start + idx], end - start)
      expect([interval(0, 7), interval(0, 3), interval(3, 7)]).toStrictEqual([null, 5, 10])
      expect(analysis_frame_times(run)).toBeNull()
    }
  })

  // The indexed open reads atom lines only of the first frame and the first and last of the
  // others: a defect between them fails that frame's read and plot row (as XDATCAR's indexed
  // run does) and leaves the other frames readable, where the eager parse rejects the dump or
  // skips the frame with a warning. A corrupt complete last frame is no torn tail: its read
  // fails the same way (as in XYZ, ASE and XDATCAR).
  // oxfmt-ignore
  it.each([
    [`invalid type`, 10, `2 0 2 0 0`, `LAMMPS atom line 23 (timestep 10) has invalid type "0"`],
    [`non-numeric coordinate`, 10, `2 1 2 xx 0`, `LAMMPS atom line 23 (timestep 10) has non-numeric coordinates: "2 1 2 xx 0"`],
    [`short atom line`, 10, `2 1 2 0`, `LAMMPS atom line 23 (timestep 10) has 4 columns, expected 5`],
    [`duplicate atom ID`, 10, `1 1 2 0 0`, `LAMMPS frame at timestep 10 has duplicate atom IDs`],
    [`non-finite coordinate`, 10, `2 1 nan 0 0`, `Non-finite LAMMPS coordinates at timestep 10: line 23 "2 1 nan 0 0"`,
      `Skipping 1 LAMMPS frame(s) with non-finite coordinates, the first at timestep 10: line 23 "2 1 nan 0 0"`],
    [`last-frame non-numeric coordinate`, 20, `2 1 2 xx 0`, `LAMMPS atom line 35 (timestep 20) has non-numeric coordinates: "2 1 2 xx 0"`],
    [`last-frame duplicate atom ID`, 20, `1 1 2 0 0`, `LAMMPS frame at timestep 20 has duplicate atom IDs`],
  ])(`reports a %s between an indexed frame's samples when it is read`, async (_label, bad_ts, bad_line, error, eager_warning?: string) => {
    // `dump_modify units yes` heads each frame with ITEM: UNITS, which must delimit frame 10 too
    for (const units of [``, `ITEM: UNITS\nmetal\n`]) {
      const content = [0, 10, 20]
        .map((timestep) => `${timestep === 20 && bad_ts === 10 ? units : ``}${lammps_frame(`id type x y z`, three_atoms(timestep === bad_ts ? bad_line : undefined), { timestep })}`)
        .join(`\n`)
      const eager = open(content, `body.lammpstrj`, { index_above_bytes: Infinity })
      if (eager_warning) expect((await eager).warnings).toStrictEqual([eager_warning])
      else await expect(eager).rejects.toThrow(error)
      const indexed = await open(content, `body.lammpstrj`, { index_above_bytes: 0 })
      expect(indexed.frame_count).toBe(3)
      expect(() => indexed.read_frame(bad_ts / 10)).toThrow(error)
      const good_steps = [0, 10, 20].filter((step) => step !== bad_ts)
      for (const step of good_steps)
        expect((await materialize_frame_result(indexed.read_frame(step / 10))).step).toBe(step)
      await indexed.properties.done
      expect(indexed.properties.rows.map(({ step }) => step)).toStrictEqual(good_steps)
      expect(indexed.warnings).toStrictEqual([`Skipping plot data of frame ${bad_ts / 10 + 1}: ${error}`])
    }
  })

  // A GCMC-like dump inserting type 3 only in a middle atom line of a middle frame, which the
  // indexed open (sampling first and last atom lines) misses: types live on the sites only,
  // and an unmapped type first met past the open's samples warns when its frame is read.
  it.each([Infinity, 0])(
    `keeps a type met past the open's samples (index_above_bytes=%s)`,
    async (index_above_bytes) => {
      // frame 0 is read in full, so its middle atom's type 2 is known at open
      const content = `${lammps_frame(`id type x y z`, three_atoms(`2 2 2 0 0`))}\n${lammps_frame(`id type x y z`, three_atoms(`2 3 2 0 0`), { timestep: 10 })}\n${lammps_frame(`id type x y z`, three_atoms(), { timestep: 20 })}`
      const run = await open(content, `gcmc.lammpstrj`, {
        index_above_bytes,
        atom_type_mapping: undefined,
      })
      const guess = (types: string) =>
        `LAMMPS dump names no element for some atom types; read them as atomic numbers (${types}). Pass atom_type_mapping (e.g. { 1: 'Si', 2: 'O' }) to name them.`
      const open_warnings =
        index_above_bytes === 0 ? [guess(`1→H, 2→He`)] : [guess(`1→H, 2→He, 3→Li`)]
      expect([run.metadata, run.warnings]).toStrictEqual([{}, open_warnings])
      const frame = await materialize_frame_result(run.read_frame(1))
      expect(elements_of(frame)).toStrictEqual([`H`, `Li`, `H`])
      const types = frame.structure.sites.map(({ properties }) => properties?.type)
      expect(types).toStrictEqual([1, 3, 1])

      expect(run.warnings).toStrictEqual(
        index_above_bytes === 0 ? [...open_warnings, guess(`3→Li`)] : open_warnings,
      )
    },
  )

  // Only the final frame of a dump may be incomplete: the writer is still appending
  // oxfmt-ignore
  it.each([
    [`ends after 1 of 2 atoms`, lammps_frame(`id type x y z`, [`1 1 1 0 0`], { timestep: 100, n_atoms: 2 }),
      `LAMMPS frame at timestep 100 ends after 1 of 2 atoms`],
    [`ends inside BOX BOUNDS`, `ITEM: TIMESTEP\n100\nITEM: NUMBER OF ATOMS\n2\nITEM: BOX BOUNDS pp pp pp\n0 10\n0 10`,
      `LAMMPS frame at timestep 100 ends inside BOX BOUNDS`],
    [`ends before ITEM: ATOMS`, `ITEM: TIMESTEP\n100\nITEM: NUMBER OF ATOMS\n2\nITEM: BOX BOUNDS pp pp pp\n0 10\n0 10\n0 10`,
      `LAMMPS frame at timestep 100 ends before "ITEM: ATOMS"`],
    [`ends before ITEM: NUMBER OF ATOMS`, `ITEM: TIMESTEP\n100`, `LAMMPS frame at timestep 100 ends before "ITEM: NUMBER OF ATOMS"`],
    [`ends after the ITEM: NUMBER OF ATOMS header`, `ITEM: TIMESTEP\n100\nITEM: NUMBER OF ATOMS`,
      `LAMMPS frame at timestep 100 ends after "ITEM: NUMBER OF ATOMS"`],
    // a header cut before its position columns failed the whole dump as a column-less frame
    [`ends inside the ITEM: ATOMS header`, `ITEM: TIMESTEP\n100\nITEM: NUMBER OF ATOMS\n2\nITEM: BOX BOUNDS pp pp pp\n0 10\n0 10\n0 10\nITEM: ATOMS id type x`,
      `LAMMPS frame at timestep 100 ends after its "ITEM: ATOMS" header`],
    // The writer was cut mid-way through the last atom line
    [`ends in a short final atom line`, lammps_frame(`id type x y z`, [`1 1 1 0 0`, `2 1 8 0`], { timestep: 100 }),
      `LAMMPS atom line 22 (timestep 100) has 4 columns, expected 5`],
    [`ends in a half-written coordinate`, lammps_frame(`id type x y z`, [`1 1 1 0 0`, `2 1 8 0 -`], { timestep: 100 }),
      `LAMMPS atom line 22 (timestep 100) has non-numeric coordinates: "2 1 8 0 -"`],
  ])(`drops a truncated final frame that %s`, async (_label, torn_frame, detail) => {
    const run = await open(`${frame_0}\n${torn_frame}`, `torn.lammpstrj`)
    expect(await steps_of(run)).toStrictEqual([0])
    expect(run.warnings).toStrictEqual([`Dropping truncated final LAMMPS frame: ${detail}`])
  })

  // An MD run that blew up prints `nan`/`inf` coordinates: those frames are skipped with one
  // warning (as XYZ does) instead of failing the whole dump. A restarted run appending to its
  // dump repeats the restart step, which is skipped too, not rejected as non-ascending.
  it(`skips non-finite frames and a repeated restart timestep, keeping the rest`, async () => {
    // type 3 sits only in skipped frames, before their non-finite line: it must not be guessed
    // (type 1 is mapped), also from onset frames an indexed open only drops after sampling past
    // their non-finite middle atom
    const frame = (timestep: number, coord: string, middle = `5`) => {
      const type = coord === `nan` || middle !== `5` ? 3 : 1
      const atom_lines = [`1 ${type} 1 0 0`, `2 1 ${middle} 0 0`, `3 1 ${coord} 0 0`]
      return lammps_frame(`id type x y z`, atom_lines, { timestep })
    }
    // step 6 is repeated by a restart: eager keeps the second copy
    // oxfmt-ignore
    const content = [frame(0, `8`), frame(1, `nan`), frame(2, `3`), frame(2, `4`), frame(3, `-inf`),
      frame(4, `Infinity`), frame(5, `5`), frame(6, `6`, `nan`), frame(6, `7`), frame(7, `7`, `nan`),
      frame(8, `8`, `inf`), frame(9, `nan`)].join(`\n`)
    for (const index_above_bytes of [Infinity, 0]) {
      const run = await open(content, `nan.lammpstrj`, {
        index_above_bytes,
        atom_type_mapping: { 1: `H` },
      })
      const frames = await frames_of(run)
      expect(frames.map(({ step }) => step)).toStrictEqual([0, 2, 5, 6])
      expect(frames[1].structure.sites[2].xyz).toStrictEqual([3, 0, 0]) // the first copy of step 2
      expect(frames[3].structure.sites[2].xyz).toStrictEqual([7, 0, 0]) // the finite copy of step 6
      await run.properties.done
      expect(run.properties.rows.map(({ step }) => step)).toStrictEqual([0, 2, 5, 6])
      expect(run.warnings).toStrictEqual([
        `Skipping LAMMPS frame at line 37 repeating timestep 2`,
        `Skipping 7 LAMMPS frame(s) with non-finite coordinates, the first at timestep 1: line 24 "3 1 nan 0 0"`,
      ])
    }
    // the warning names the onset frame an indexed open finds last, not the all-NaN one after it
    const onset = [frame(0, `8`), frame(7, `7`, `nan`), frame(9, `nan`)].join(`\n`)
    for (const index_above_bytes of [Infinity, 0]) {
      const run = await open(onset, `nan.lammpstrj`, { index_above_bytes })
      expect(run.warnings.at(-1)).toMatch(
        /^Skipping 2 .* at timestep 7: line 23 "2 1 nan 0 0"$/,
      )
    }
  })

  // Issue #449: a GCMC/deposition dump whose atom set changes is still a browsable
  // trajectory; only displacement analysis needs a constant atom set and says so itself
  it(`sorts every frame by atom ID and keeps frames whose atom set changed (GCMC)`, async () => {
    const content = [
      frame_0,
      lammps_frame(`id type x y z`, [`2 1 7.5 0 0`, `1 1 1.5 0 0`], { timestep: 1 }),
      // same count, different atom set: only the IDs reveal the swap
      lammps_frame(`id type x y z`, [`1 1 2 0 0`, `3 1 8 0 0`], { timestep: 2 }),
      lammps_frame(`id type x y z`, [`1 1 1 0 0`, `2 1 8 0 0`, `3 1 4 0 0`], { timestep: 3 }),
    ].join(`\n`)
    const run = await open(content, `unsorted.lammpstrj`)
    const ids_and_x = (await frames_of(run)).map(({ step, structure }) => [
      step,
      ...structure.sites.map(({ properties, xyz }) => [properties.id, xyz[0]]),
    ])
    // oxfmt-ignore
    expect(ids_and_x).toStrictEqual([[0, [1, 1], [2, 8]], [1, [1, 1.5], [2, 7.5]], [2, [1, 2], [3, 8]], [3, [1, 1], [2, 8], [3, 4]]])
    expect(run.warnings).toStrictEqual([])
    await expect(run.collect_positions?.()).rejects.toThrow(
      `Atom identity changed at frame 3: site 2 had atom ID 2 in the first frame but 3 here`,
    )
    await expect(run.collect_positions?.({ frame_stride: 3 })).rejects.toThrow(
      `Atom count changed at frame 4: expected 2 atoms, got 3`,
    )
    // plot rows of frames repeating the previous species share one array (counted once)
    const source = open_lammps_frames(
      new TextLines(content),
      expect.unreachable,
      TEST_ATOM_TYPES,
    )
    const [first, second, third, fourth] = [0, 1, 2, 3].map((frame_idx) =>
      snapshot_topologies.get(source.plot_row_frame(frame_idx).structure),
    )
    expect([second, third].every((numbers) => numbers === first)).toBe(true)
    expect(fourth).not.toBe(first)
  })

  it(`warns instead of rejecting a multi-frame dump without an ID column`, async () => {
    const content = `${lammps_frame(`type x y z`, [`1 1 0 0`])}\n${lammps_frame(`type x y z`, [`1 1.5 0 0`], { timestep: 1 })}`
    const run = await open(content, `no-ids.lammpstrj`)
    expect(run.frame_count).toBe(2)
    expect(run.warnings).toStrictEqual([
      `LAMMPS dump has no atom ID column; frames display as written but atom identity cannot be verified across frames, so displacement analyses may be meaningless`,
    ])
  })

  // Coordinate values are 0.25, 0.5, 0.75, ... in column order, so the expected Cartesian
  // position also pins which triple was picked and whether the 10 A cell was applied.
  // oxfmt-ignore
  it.each([
    { cols: `id type xu yu zu`, unwrapped: true, xyz: [0.25, 0.5, 0.75] },
    { cols: `id type xs ys zs`, unwrapped: false, xyz: [2.5, 5, 7.5] },
    { cols: `id type x y z`, unwrapped: false, xyz: [0.25, 0.5, 0.75] },
    { cols: `id type xsu ysu zsu`, unwrapped: true, xyz: [2.5, 5, 7.5] },
    // Unwrapped columns win over wrapped ones when a dump carries both
    { cols: `id type x y z xu yu zu`, unwrapped: true, xyz: [1, 1.25, 1.5] },
    { cols: `id type xs ys zs xsu ysu zsu`, unwrapped: true, xyz: [10, 12.5, 15] },
  ])(`flags coords_unwrapped=$unwrapped for columns "$cols"`, async ({ cols, unwrapped, xyz }) => {
    const n_coords = cols.split(/\s+/).length - 2
    const coords = Array.from({ length: n_coords }, (_unused, idx) => 0.25 * (idx + 1))
    const run = await open(lammps_frame(cols, [`1 1 ${coords.join(` `)}`]), `test.lammpstrj`)
    expect(run.preview.metadata?.coords_unwrapped).toBe(unwrapped)
    expect(run.preview.structure.sites[0].xyz).toStrictEqual(xyz)
  })

  // Columns beyond identity + coordinates become site properties: vx/vy/vz and fx/fy/fz
  // grouped into the vec3 keys the viewer's arrow layers look for, q renamed to `charge`,
  // computes/variables passed through under their dump names, incomplete vectors kept scalar
  // oxfmt-ignore
  it.each([
    [`vx vy vz fx fy fz q c_pe v_myvar`, `1.0 2.0 3.0 0.1 0.2 0.3 -0.5 -3.25 7`,
      { velocity: [1, 2, 3], force: [0.1, 0.2, 0.3], charge: -0.5, c_pe: -3.25, v_myvar: 7 }],
    [`vx vy vz fx fy fz q c_pe v_myvar`, `-1.0 -2.0 -3.0 0.4 0.5 0.6 0.5 N/A 8`,
      { velocity: [-1, -2, -3], force: [0.4, 0.5, 0.6], charge: 0.5, v_myvar: 8 }], // N/A dropped, not NaN
    [`vx vy vz fx fz`, `1 2 3 0.1 0.3`, { velocity: [1, 2, 3], fx: 0.1, fz: 0.3 }],
    [`vx vz fx fy fz`, `1 3 0.1 0.2 0.3`, { vx: 1, vz: 3, force: [0.1, 0.2, 0.3] }],
  ])(`maps dump columns "%s" onto site properties`, async (extra_cols, extra_values, expected) => {
    const content = lammps_frame(`id type x y z ${extra_cols}`, [`1 1 0.0 0.0 0.0 ${extra_values}`])
    const run = await open(content, `test.lammpstrj`)
    expect(run.preview.structure.sites[0].properties).toStrictEqual({ ...expected, id: 1, type: 1 })
  })

  // A dump written by `dump_modify element` names its species, so those names beat guessing
  // an element from the type number; an explicit mapping still beats the file, and an element
  // column holding type labels falls back to the guess instead of rejecting the file.
  // `dump custom ... mass` names elements like a data file's Masses section; it used to be
  // ignored, so a SiO2 dump read types 1/2 as H/He
  // oxfmt-ignore
  it.each([
    [`element column`, `id type element x y z`, undefined, [`1 1 Si 0 0 0`, `2 2 O 1 1 1`], [`Si`, `O`], 0],
    [`mapping over column`, `id type element x y z`, { 1: `Ge`, 2: `O` }, [`1 1 Si 0 0 0`, `2 2 O 1 1 1`], [`Ge`, `O`], 0],
    [`type labels in column`, `id type element x y z`, undefined, [`1 1 Type1 0 0 0`, `2 2 Type2 1 1 1`], [`H`, `He`], 1],
    [`type + mass`, `id type mass x y z`, undefined, [`1 1 28.0855 0 0 0`, `2 2 15.999 1 1 1`], [`Si`, `O`], 0],
    [`mass only`, `id mass x y z`, undefined, [`1 28.0855 0 0 0`, `2 15.999 1 1 1`], [`Si`, `O`], 0],
    [`element column over mass`, `id element mass x y z`, undefined, [`1 Ge 28.0855 0 0 0`, `2 O 15.999 1 1 1`], [`Ge`, `O`], 0],
    [`coarse-grained mass falls back to type`, `id type mass x y z`, undefined, [`1 1 72.0 0 0 0`, `2 2 15.999 1 1 1`], [`H`, `O`], 1],
    [`case-mangled element column`, `id element x y z`, undefined, [`1 FE 0 0 0`, `2 si 1 0 0`], [`Fe`, `Si`], 0],
    // type 2 read as He
    [`deuterium element column`, `id type element x y z`, undefined, [`1 1 O 0 0 0`, `2 2 D 1 0 0`], [`O`, `H`], 0],
    [`deuterium mass`, `id type mass x y z`, undefined, [`1 1 15.999 0 0 0`, `2 2 2.014 1 0 0`], [`O`, `H`], 0],
  ] as const)(`resolves elements from a type, mass or element column: %s`, async (_name, cols, atom_type_mapping, atom_lines, expected, n_warnings) => {
    const run = await open(lammps_frame(cols, [...atom_lines]), `m.lammpstrj`, { atom_type_mapping })
    expect(elements_of(run.preview)).toStrictEqual(expected)
    expect(run.warnings).toHaveLength(n_warnings)
  })

  describe(`triclinic boxes`, () => {
    // Bounds rows are [lo_bound hi_bound tilt] with tilts xy, xz, yz; a = (lx, 0, 0),
    // b = (xy, ly, 0), c = (xz, yz, lz) after the bounding-box conversion
    const triclinic_frame = (bounds: string[], pbc = `pp pp pp`, timestep = 0): string =>
      `ITEM: TIMESTEP\n${timestep}\nITEM: NUMBER OF ATOMS\n1
ITEM: BOX BOUNDS xy xz yz ${pbc}\n${bounds.join(`\n`)}
ITEM: ATOMS id type x y z\n1 1 5.0 5.0 5.0`

    // oxfmt-ignore
    it.each([
      [`positive tilts`, [`0.0 10.0 2.0`, `0.0 10.0 1.0`, `0.0 10.0 0.5`], [[7, 0, 0], [2, 9.5, 0], [1, 0.5, 10]], 665],
      [`large tilts shift both bounds`, [`-3.0 13.0 3.0`, `-1.0 11.0 2.0`, `0.0 10.0 1.0`], [[11, 0, 0], [3, 11, 0], [2, 1, 10]], 1210],
      [`negative tilts`, [`-2.5 12.5 -2.5`, `-1.5 11.5 -1.5`, `0.0 10.0 -0.5`], [[11, 0, 0], [-2.5, 12.5, 0], [-1.5, -0.5, 10]], 1375],
      [`zero tilts (orthogonal)`, [`0.0 10.0 0.0`, `0.0 8.0 0.0`, `0.0 6.0 0.0`], [[10, 0, 0], [0, 8, 0], [0, 0, 6]], 480],
    ])(`converts restricted-triclinic bounds with %s`, async (_name, bounds, matrix, volume) => {
      const run = await open(triclinic_frame(bounds, `pp pp ff`), `test.lammpstrj`)
      const lattice = lattice_of(run.preview)
      for (const [row_idx, row] of matrix.entries()) expect_close(lattice.matrix[row_idx], row, 10)
      expect(lattice.pbc).toStrictEqual([true, true, false])
      expect(run.preview.metadata?.volume).toBeCloseTo(volume, 8)
    })

    it(`keeps per-frame cell shapes`, async () => {
      const content = [
        triclinic_frame([`0.0 10.0 1.0`, `0.0 10.0 0.5`, `0.0 10.0 0.25`]),
        triclinic_frame([`0.0 11.0 2.0`, `0.0 11.0 1.0`, `0.0 11.0 0.5`], `pp pp pp`, 100),
      ].join(`\n`)
      const tilts = (await frames_of(await open(content, `test.lammpstrj`))).map((frame) => {
        const { matrix } = lattice_of(frame)
        return [matrix[1][0], matrix[2][0], matrix[2][1]]
      })
      // oxfmt-ignore
      expect(tilts).toStrictEqual([[1, 0.5, 0.25], [2, 1, 0.5]])
    })

    // oxfmt-ignore
    it.each([[`x y z`, `0.75 -0.375 -1.0`, false], [`xu yu zu`, `0.75 -0.375 -1.0`, true],
      [`xs ys zs`, `0.5 0.5 0.5`, false], [`xsu ysu zsu`, `0.5 0.5 0.5`, true]])(`parses general triclinic %s coordinates`, async (columns, coordinates, unwrapped) => {
      const content = `ITEM: TIMESTEP\n0\nITEM: NUMBER OF ATOMS\n1
ITEM: BOX BOUNDS abc origin pp ff pp\n4 0 0 -2\n1 5 0 -3\n0.5 0.25 6 -4
ITEM: ATOMS id type ${columns}\n1 1 ${coordinates}`
      const { structure, metadata } = (await open(content, `general.lammpstrj`)).preview
      const lattice = lattice_of({ structure, step: 0 })
      // oxfmt-ignore
      expect(lattice.matrix).toStrictEqual([[4, 0, 0], [1, 5, 0], [0.5, 0.25, 6]])
      expect(lattice.pbc).toStrictEqual([true, false, true])
      expect(structure.sites[0].xyz).toStrictEqual([2.75, 2.625, 3])
      expect(structure.sites[0].abc).toStrictEqual([0.5, 0.5, 0.5])
      expect(metadata).toMatchObject({ box_origin: [-2, -3, -4], coords_unwrapped: unwrapped })
    })

    // Image flags unwrap wrapped/scaled coordinates through the tilted cell vectors, as LAMMPS
    // writes xu: wrapped [2.75, 2.625, 3] + a − b + 2c = [6.75, -1.875, 15]
    it.each([
      [`x y z ix iy iz`, `0.75 -0.375 -1.0 1 -1 2`],
      [`xs ys zs ix iy iz`, `0.5 0.5 0.5 1 -1 2`],
    ])(`unwraps general triclinic %s with image flags`, async (columns, values) => {
      const box = `ITEM: BOX BOUNDS abc origin pp ff pp\n4 0 0 -2\n1 5 0 -3\n0.5 0.25 6 -4`
      const head = `ITEM: TIMESTEP\n0\nITEM: NUMBER OF ATOMS\n1\n${box}\nITEM: ATOMS id type ${columns}`
      const { structure, metadata } = (await open(`${head}\n1 1 ${values}`, `img.lammpstrj`))
        .preview
      expect(structure.sites[0].xyz).toStrictEqual([6.75, -1.875, 15])
      expect(metadata?.coords_unwrapped).toBe(true)
      const bad_line = `1 1 ${values.replace(/ 2$/, ` 1.5`)}`
      await expect(open(`${head}\n${bad_line}`, `img.lammpstrj`)).rejects.toThrow(
        `non-integer image flags`,
      )
      // an indexed open makes the same check on a later frame it does not decode yet
      const two_frames = `${head}\n1 1 ${values}\n${head.replace(`TIMESTEP\n0`, `TIMESTEP\n1`)}\n${bad_line}`
      const indexed = open(two_frames, `img.lammpstrj`, { index_above_bytes: 0 })
      await expect(indexed).rejects.toThrow(`non-integer image flags`)
    })
  })

  // Most dumps carry no element column, so unmapped types read as atomic numbers (ASE's
  // default) — but with one warning per file naming the guesses, unlike the silent old path
  // oxfmt-ignore
  it.each<[string, Record<number, ElementSymbol> | undefined, number[], ElementSymbol[], string?]>([
    [`custom mapping`, { 1: `Na`, 2: `Cl` }, [1, 2, 1], [`Na`, `Cl`, `Na`]],
    [`high atomic numbers`, { 79: `Au`, 118: `Og` }, [79, 118], [`Au`, `Og`]],
    [`no mapping`, undefined, [1, 2, 3], [`H`, `He`, `Li`], `1→H, 2→He, 3→Li`],
    [`partial mapping`, { 1: `Na` }, [1, 2, 3], [`Na`, `He`, `Li`], `2→He, 3→Li`],
  ])(`atom_type_mapping: %s`, async (_name, atom_type_mapping, types, expected_elements, guesses) => {
    const run = await open(lammps_frames(types, { n_frames: 2 }), `test.lammpstrj`, {
      atom_type_mapping,
    })
    for (const frame of await frames_of(run))
      expect(elements_of(frame)).toStrictEqual(expected_elements)
    expect(run.warnings).toStrictEqual(guesses
      ? [`LAMMPS dump names no element for some atom types; read them as atomic numbers (${guesses}). Pass atom_type_mapping (e.g. { 1: 'Si', 2: 'O' }) to name them.`]
      : [])
  })
})

// === Indexed and byte-sourced XYZ, XDATCAR and LAMMPS ===

// Above index_above_bytes, XYZ, XDATCAR and LAMMPS open indexed: frames decode on demand and
// plot rows come from headers. Byte sources decode to one string, or past the JS string limit
// to TextLines over line-aligned chunks. Everything any of these runs exposes must equal the
// eager string run's.
describe(`indexed and byte-sourced XYZ, XDATCAR and LAMMPS`, () => {
  const site_text = (path: string) => () =>
    read_maybe_gz(join(process.cwd(), `src/site`, path))
  // unsorted ids, scaled coordinates, velocities, forces, charges (q) and ITEM: TIME
  const md_dump = (n_frames: number, torn = ``) =>
    Array.from({ length: n_frames }, (_, frame_idx) =>
      lammps_frame(
        `id type xs ys zs vx vy vz fx fy fz q`,
        [3, 1, 2].map(
          (id) =>
            `${id} ${1 + ((id + frame_idx) % 2)} 0.${id} 0.5 -0 ${id} 0 1 -1 0.5 ${frame_idx} 0.${id}`,
        ),
        { timestep: frame_idx * 10, time: frame_idx * 0.5, pbc: `xy xz yz pp pp ff` },
      ).replace(`0.0 10.0\n0.0 10.0\n0.0 10.0`, `0.0 10.0 1.0\n0.0 10.0 0.5\n0.0 10.0 0.25`),
    ).join(`\n`) + torn
  const untyped_lines = (step: number) => [`1 0 0 0`, `3 1 1 1`, `2 ${step} 2 2`]
  const untyped_dump = [0, 1, 2]
    .map((step) => lammps_frame(`type x y z`, untyped_lines(step), { timestep: step }))
    .join(`\n`)
  // Two frames of one LAMMPS layout, ids unsorted (the numeric read must sort its columns)
  const two_frames = (columns: string, rows: string[], pbc?: string) =>
    [0, 1].map((timestep) => lammps_frame(columns, rows, { timestep, pbc })).join(`\n`)
  const collected = (run: TrajectoryRun) =>
    collect(run, { vector_keys: [`velocity`] }).then(
      (stream) => ({ stream }),
      (error: unknown) => ({ error: String(error) }),
    )
  const expect_same_run = async (run: TrajectoryRun, eager: TrajectoryRun): Promise<void> => {
    expect(run.provenance.format).toBe(eager.provenance.format)
    expect(run.frame_count).toBe(eager.frame_count)
    for (let frame_idx = 0; frame_idx < eager.frame_count; frame_idx++)
      expect(run.read_frame(frame_idx)).toStrictEqual(eager.read_frame(frame_idx))
    await run.properties.done
    await vector_maxima_settled(run.properties)
    expect(run.properties.rows).toStrictEqual(eager.properties.rows)
    expect(run.properties.vector_max_magnitudes).toStrictEqual(
      eager.properties.vector_max_magnitudes,
    )
    expect(run.metadata).toStrictEqual(eager.metadata)
    expect(run.warnings).toStrictEqual(eager.warnings)
    // velocity is absent from most inputs, so both runs must also reject alike
    expect(await collected(run)).toStrictEqual(await collected(eager))
  }
  // oxfmt-ignore
  it.each<[string, string, () => string, OpenOptions?]>([
    [`vasp-XDATCAR.MD`, `XDATCAR`, site_text(`trajectories/vasp-XDATCAR.MD.gz`)],
    [`vasp-XDATCAR-traj`, `XDATCAR`, site_text(`trajectories/vasp-XDATCAR-traj.gz`)],
    // a leading blank line moved the title onto line 2 (content sniff and parser both failed)
    [`vasp-XDATCAR.MD after a blank line`, `md_run`, () => `\n${site_text(`trajectories/vasp-XDATCAR.MD.gz`)()}`],
    [`vasp-XDATCAR-traj after blank lines`, `XDATCAR`, () => `\n \n${site_text(`trajectories/vasp-XDATCAR-traj.gz`)()}`],
    [`a variable-cell XDATCAR with wrapped species`, `XDATCAR`, () => `${variable_cell(10, 1)}\n${variable_cell(20, 2)}\n${variable_cell(20, 3)}`],
    [`an XDATCAR with CRLF endings and a torn last line`, `XDATCAR`, () => xdatcar(`H\n2`, [config(1, `0.5 0.5 0.5`, `0.1 0.1 0.1`), config(2, `0.5 0.5 0.5`, `0.1 0.1`)]).replaceAll(`\n`, `\r\n`)],
    [`lammps-sample`, `sample.lammpstrj`, site_text(`trajectories/lammps-sample.lammpstrj.gz`)],
    [`mdanalysis-chain-dump`, `chain.lammpstrj`, site_text(`trajectories/mdanalysis-chain-dump.lammpstrj`)],
    [`mdanalysis-additional-columns`, `extra.lammpstrj`, site_text(`trajectories/mdanalysis-additional-columns.lammpstrj`)],
    [`Al-fcc.dump`, `Al-fcc.dump`, site_text(`structures/Al-fcc.dump`)],
    [`unsorted scaled triclinic MD frames with a torn tail`, `md.lammpstrj`, () => md_dump(4, `\nITEM: TIMESTEP\n40\nITEM: NUMBER OF ATOMS\n3\nITEM: BOX BOUNDS pp pp pp\n0 10`)],
    [`CRLF MD frames with a half-written last atom line`, `md.lammpstrj`, () => `${md_dump(3)}\n9 1 0.5`.replaceAll(`\n`, `\r\n`)],
    [`frames without ids or element names`, `untyped.lammpstrj`, () => untyped_dump, { atom_type_mapping: {} }],
    [`a type mapped to a non-element`, `mapped.lammpstrj`, () => untyped_dump, { atom_type_mapping: { 1: `Xx` as ElementSymbol, 2: `O`, 3: `Fe` } }],
    [`V8Ta12W71Re8-mace-omat`, `mace.xyz`, site_text(`trajectories/V8Ta12W71Re8-mace-omat.xyz`)],
    [`ase-images-Ag-0-to-97`, `images.xyz`, site_text(`trajectories/ase-images-Ag-0-to-97.xyz.gz`)],
    [`mp-1184225`, `mp.extxyz`, site_text(`trajectories/mp-1184225.extxyz`)],
    [`EXTXYZ frames with a torn tail`, `md.extxyz`, () => `${synthetic_extxyz(6, 5)}5\nLattice="1 0 0 0 1 0 0 0 1"\nAu 0 0 0`],
    // the numeric read must take build_xyz_frame's way with each of these
    [`EXTXYZ with forces missing on some atoms`, `md.extxyz`, () => `2\nLattice="5 0 0 0 5 0 0 0 5" Properties=species:S:1:pos:R:3:forces:R:3 energy=1\nH 0 0 0 1 2 3\nO 1 1 1\n2\nProperties=species:S:1:pos:R:3:forces:R:3 energy=2\nH 0 0 0 1 2 3\nO 1 1 1 NaN 0 0`],
    [`i-PI frames in Bohr and Å`, `md.xyz`, () => `2\n# CELL(abcABC): 10 10 10 90 90 90 Step: 4 positions{angstrom} cell{angstrom}\nH 0 0 0\nO 1 1 1\n2\n# CELL(abcABC): 10 10 10 90 90 90 Step: 5 positions{atomic_unit} cell{atomic_unit}\nH 0 0 0.5\nO 1 1 1`],
    [`XYZ with lower-case species and exponents`, `md.xyz`, () => `2\nenergy=1\nh 0 0 0\nO 1 1 1\n2\nstep=3\nh 0 0 0\no 1 1 1e-3`],
    [`EXTXYZ with forces from frame 1 on`, `md.extxyz`, () => `2\nLattice="5 0 0 0 5 0 0 0 5" Properties=species:S:1:pos:R:3 energy=1\nH 0 0 0\nO 1 1 1\n2\nLattice="5 0 0 0 5 0 0 0 5" Properties=species:S:1:pos:R:3:forces:R:3 energy=2\nH 0 0 0 0 3 4\nO 1 1 1 1 0 0`],
    [`EXTXYZ with velocities, stress and partial pbc`, `md.extxyz`, () => `2\nLattice="5 0 0 0 5 0 0 0 5" Properties=species:S:1:pos:R:3:velocities:R:3 energy=1 pbc="T F T"\nH 0 0 0 1 2 3\nO 1 1 1 1 1 1\n2\nLattice="5 0 0 0 5 0 0 0 5" Properties=species:S:1:pos:R:3:velocities:R:3 stress="1 0 0 0 1 0 0 0 1"\nH 0 0 0 1 2 3\nO 1 1 1 1 1 1`],
    [`LAMMPS with a non-finite compute column`, `md.lammpstrj`, () => two_frames(`id element x y z fx fy fz c_pe`, [`2 Si 1 2 3 1 2 3 NaN`, `1 O 5 5 5 1 1 1 2`])],
    [`LAMMPS with a scalar named like a vector channel`, `md.lammpstrj`, () => two_frames(`id type x y z velocity`, [`2 1 1 2 3 1`, `1 2 5 5 5 1`])],
    [`LAMMPS with an integer-named column`, `md.lammpstrj`, () => two_frames(`id type x y z 1`, [`2 1 1 2 3 1`, `1 2 5 5 5 1`])],
    [`LAMMPS with per-atom masses and image flags`, `md.lammpstrj`, () => two_frames(`id mass x y z ix iy iz`, [`2 28.0855 1 2 3 1 0 -1`, `1 15.999 5 5 5 0 0 0`], `pp pp ff`)],
    [`EXTXYZ with disordered occu sites`, `md.extxyz`, () => [0, 1].map((step) => `4\nLattice="5 0 0 0 5 0 0 0 5" Properties=species:S:1:pos:R:3:occu:R:1 step=${step}\nFe 0 0 ${step} 0.5\nCo 0 0 ${step} 0.5\nO 1 1 1 0.75\nO 2 2 2 1`).join(`\n`)],
    [`CRLF EXTXYZ with non-ASCII comments and a half-written last line`, `md.extxyz`, () => `${synthetic_extxyz(4, 3).replaceAll(`pbc=`, `note="Å→漢 🎉" pbc=`)}3\nstep=9\nAu 0 0 0\nCu 1 1 1\nAu 2 2`.replaceAll(`\n`, `\r\n`)],
  ])(`%s reads the same frames, plot rows and warnings`, async (_label, filename, make_text, options = {}) => {
    const text = make_text()
    const eager = await open(text, filename, { ...options, index_above_bytes: Infinity })
    const indexed = await open(text, filename, { ...options, index_above_bytes: 0 })
    // indexed plot rows and vector maxima arrive with the scan, eager ones with the run
    expect([eager.properties.complete, indexed.properties.complete]).toStrictEqual([true, false])
    expect(indexed.properties.vector_maxima_pending).toBe(true)
    await expect_same_run(indexed, eager)
    // The eager XYZ and LAMMPS opens read numeric frames directly (as XDATCAR's does): they
    // must equal the parsers' Site records as trajectory_from_frames encodes them
    const eager_format = eager.provenance.format
    if (eager_format === `xyz` || eager_format === `lammps`) {
      const collector = create_warning_collector(() => {})
      const mapping = options.atom_type_mapping ?? TEST_ATOM_TYPES
      const { frames, metadata } =
        eager_format === `xyz`
          ? parse_xyz_trajectory(text, collector)
          : parse_lammps_trajectory(text, collector.warn, mapping)
      const { provenance } = eager
      const { warnings } = collector
      await expect_same_run(
        eager,
        trajectory_from_frames(frames, { provenance, metadata, warnings }),
      )
    }
    const bytes = new TextEncoder().encode(text)
    // every run below costs a full comparison, so a large fixture only gets one run from
    // mid-line chunk cuts (the small inputs cover byte sources and tiny chunks)
    const small = bytes.length < 50_000
    for (const source of small ? [bytes.buffer, new Blob([bytes])] : [])
      await expect_same_run(await open(source, filename, { ...options, index_above_bytes: 0 }), eager)
    // Chunks cut from windows far smaller than a frame (mid-frame, mid-line, and widened past
    // lines longer than the window) must index exactly like one string
    const format = eager.provenance.format
    if (format !== `xyz` && format !== `xdatcar` && format !== `lammps`)
      throw new Error(`unexpected format ${format}`)
    for (const chunk_bytes of small ? [37, 256, 4099] : [4099]) {
      const chunks = await decode_text_chunks(bytes.buffer, chunk_bytes)
      expect(chunks.length).toBeGreaterThanOrEqual(Math.min(bytes.length / chunk_bytes, 2))
      const lines = new TextLines(chunks)
      // the format sniff open_trajectory runs on text past one string
      expect(has_multiple_xyz_frames(lines)).toBe(format === `xyz`)
      const provenance = { filename, source_bytes: bytes.length }
      const mapping = options.atom_type_mapping ?? TEST_ATOM_TYPES
      const lazy = indexed_text_run(lines, format, provenance, create_warning_collector(), mapping)
      onTestFinished(() => lazy.dispose())
      await expect_same_run(lazy, eager)
    }
  })

  // Reads and position sweeps of the common layouts build no Site records to encode
  // (2-3.5x per frame; ASE 20k atoms: 4x)
  it.each<[string, () => string | ArrayBuffer]>([
    [`md.extxyz`, () => synthetic_extxyz(4, 5)],
    // oxfmt-ignore
    [`ordered-occu.extxyz`, () => Array(2).fill(`2\nLattice="5 0 0 0 5 0 0 0 5" Properties=species:S:1:pos:R:3:occu:R:1\nFe 0 0 0 1\nO 1 1 1 1.0`).join(`\n`)],
    [`XDATCAR`, site_text(`trajectories/vasp-XDATCAR.MD.gz`)],
    // oxfmt-ignore
    [`md.lammpstrj`, () => two_frames(`id type xs ys zs vx vy vz fx fy fz q`, [`2 1 0.1 0.2 0.3 1 2 3 1 0 1 0.5`, `1 2 0.5 0.5 0.5 1 1 1 0 0 0 -0.5`])],
    [`md.traj`, () => make_ase_md_buffer(5)],
  ])(`%s reads numeric frames without Site records`, async (filename, make_text) => {
    const run = await open(make_text(), filename, { index_above_bytes: 0 })
    await run.properties.done
    const spies = [
      vi.spyOn(helpers_module, `create_trajectory_frame`),
      vi.spyOn(frame_module, `encode_frame`),
    ]
    for (let frame_idx = 0; frame_idx < run.frame_count; frame_idx++)
      await run.read_frame(frame_idx)
    await collect(run, { vector_keys: filename === `md.lammpstrj` ? [`velocity`] : [] })
    expect(spies.map((spy) => spy.mock.calls.length)).toStrictEqual([0, 0])
  })
})

// === XYZ / extended XYZ ===

describe(`XYZ`, () => {
  const xyz_frame = (atoms: string[], comment = ``): string =>
    `${atoms.length}\n${comment}\n${atoms.join(`\n`)}`
  const pbc_comment = `Lattice="10 0 0 0 10 0 0 0 10" Properties=species:S:1:pos:R:3`
  const extxyz_pbc_frame = (field: string) => xyz_frame([`Si 0 0 0`], `${pbc_comment}${field}`)
  const four_atoms = (last = `H 1 1 1`) => [`H 0 0 0`, `H 1 0 0`, `H 0 1 0`, last]

  // CIF/CP2K/GROMACS-labelled species (`O1`, `Fe_hs`, `OW`) were skipped as unknown, failing
  // the frame, and a label past 3 chars hid every frame from the walk (an error about the count
  // line). Each now reads as its leading element and keeps the raw token as its site label.
  it(`reads labelled species as their leading element and keeps the labels`, async () => {
    const labels = `Fe_hs Co1 O1 OW Sn1 Cl2 C`.split(` `)
    // atom idx sits at [idx, idx, idx], O1 at z = frame step
    const frame = (z: number) =>
      xyz_frame(
        labels.map((label, idx) => `${label} ${idx} ${idx} ${label === `O1` ? z : idx}`),
        `step=${z}`,
      )
    const content = `${frame(0)}\n${frame(1)}`
    for (const index_above_bytes of [Infinity, 0]) {
      const run = await open(content, `labelled.xyz`, { index_above_bytes })
      const frames = await frames_of(run)
      for (const decoded of frames)
        expect(elements_of(decoded)).toStrictEqual([`Fe`, `Co`, `O`, `O`, `Sn`, `Cl`, `C`])
      const site_labels = frames[1].structure.sites.map(({ label }) => label)
      expect(site_labels).toStrictEqual([...labels.slice(0, -1), `C7`])
      expect(frames[1].structure.sites[2].xyz).toStrictEqual([2, 2, 1])
      expect(run.warnings).toStrictEqual([
        `XYZ species are labels (first "Fe_hs" in ${index_above_bytes ? `frame 1 (line 1)` : `indexed frame 1`} at line 3); read each as its leading element ("Fe_hs" -> Fe) and kept it as the site label`,
      ])
    }
  })

  // Isotope symbols were skipped as unknown, leaving D2O as a lone O
  it(`reads D and T as hydrogen`, async () => {
    const frame = xyz_frame([`O 0 0 0`, `D 1 0 0`, `T 0 1 0`])
    for (const index_above_bytes of [Infinity, 0]) {
      const run = await open(`${frame}\n${frame}`, `heavy.xyz`, { index_above_bytes })
      for (const decoded of await frames_of(run))
        expect(elements_of(decoded)).toStrictEqual([`O`, `H`, `H`])
      expect(run.warnings).toStrictEqual([])
    }
  })

  // ASE writes the cell double-quoted, but single-quoted extXYZ exists and the sibling `pbc`
  // reader already takes both. Matching only `"` dropped the cell silently, so the frame came
  // back with no lattice at all and every fractional coordinate sat on the origin, as did ASE's
  // braced and bracketed arrays. Comma-separated cells (ASE accepts them) were rejected.
  it.each<[string, string, string?]>([
    [`double-quoted`, `Lattice="4 0 0 0 4 0 0 0 4"`],
    [`single-quoted`, `Lattice='4 0 0 0 4 0 0 0 4'`, `'`],
    [`comma-separated`, `Lattice="4, 0, 0, 0, 4, 0, 0, 0, 4"`],
    [`braced`, `Lattice={4 0 0 1 5 0 0 0 6}`],
    [`comma-bracketed`, `Lattice=[4, 0, 0, 1, 5, 0, 0, 0, 6]`],
  ])(`reads a %s extXYZ Lattice and Properties`, async (_case, lattice_field, quote = `"`) => {
    const comment = `${lattice_field} Properties=${quote}species:S:1:pos:R:3:charge:R:1${quote} pbc="T T T"`
    const run = await open(xyz_frame([`Si 0 0 0 0.5`, `Si 1 1 1 -0.5`], comment), `cell.xyz`)
    const [frame] = await frames_of(run)
    const charges = frame.structure.sites.map(({ properties }) => properties?.charge)
    expect(charges).toStrictEqual([0.5, -0.5])
    const flat = (lattice_field.match(/\d+/gu) ?? []).map(Number)
    const { matrix } = lattice_of(frame)
    expect(matrix).toStrictEqual([flat.slice(0, 3), flat.slice(3, 6), flat.slice(6, 9)])
    // fractional coordinates map back onto [1, 1, 1], not the origin
    const xyz = create_frac_to_cart(matrix)(frame.structure.sites[1].abc)
    for (const coord of xyz) expect(coord).toBeCloseTo(1, 12)
  })

  // i-PI writes its cell into the comment and its lengths in Bohr unless tagged otherwise:
  // read as Å, the cell was dropped and every coordinate came out 1.89x too large
  const bohr = BOHR_TO_ANGSTROM
  // oxfmt-ignore
  it.each([
    [`abcABC in Bohr`, `CELL(abcABC): 10 10 12 90 90 120 Step: 4 Bead: 0 positions{atomic_unit} cell{atomic_unit}`,
      [[10 * bohr, 0, 0], [-5 * bohr, 5 * Math.sqrt(3) * bohr, 0], [0, 0, 12 * bohr]], bohr, 4],
    // untagged lengths are Bohr, as in i-PI's reader
    [`untagged abcABC`, `CELL(abcABC): 10 10 10 90 90 90 Step: 0`,
      [[10 * bohr, 0, 0], [0, 10 * bohr, 0], [0, 0, 10 * bohr]], bohr, 0],
    // h holds the lattice vectors as columns
    [`H in Å`, `CELL(H): 10 2 0 0 10 0 0 0 10 Step: 1 Bead: 0 x_centroid{angstrom} cell{angstrom}`,
      [[10, 0, 0], [2, 10, 0], [0, 0, 10]], 1, 1],
    // GENH is the general (unrotated) cell in the positions' frame, its lattice vectors as
    // rows: i-PI's read_xyz gives |a|, |b|, |c| = 4, 4.0853, 5.2811 for the second case
    [`GENH in nm`, `CELL(GENH): 1 0.2 0 0 1 0 0 0 1 Step: 3 positions{nanometer} cell{nanometer}`,
      [[10, 2, 0], [0, 10, 0], [0, 0, 10]], 10, 3],
    [`GENH in Å`, `CELL(GENH): 4 0 0 1.5 3.8 0 0.7 -0.6 5.2 Step: 6 positions{angstrom} cell{angstrom}`,
      [[4, 0, 0], [1.5, 3.8, 0], [0.7, -0.6, 5.2]], 1, 6],
    // a unit tag counts without a cell too
    [`no cell`, `Step: 5 positions{atomic_unit}`, undefined, bohr, 5],
    // only positions are lengths
    [`forces in a Bohr cell`, `CELL(abcABC): 10 10 10 90 90 90 Step: 2 forces{atomic_unit} cell{atomic_unit}`,
      [[10 * bohr, 0, 0], [0, 10 * bohr, 0], [0, 0, 10 * bohr]], 1, 2],
  ])(`reads an i-PI header with %s`, async (_label, header, matrix, pos_scale, step) => {
    const frame = xyz_frame([`H 0 0 1`, `H 1 0 0`], `# ${header}`)
    const [parsed] = await frames_of(await open(`${frame}\n${frame}`, `sim.pos_0.xyz`))
    expect(parsed.step).toBe(step)
    if (matrix === undefined) expect(`lattice` in parsed.structure).toBe(false)
    else {
      lattice_of(parsed).matrix.flat().forEach((val, idx) => {
        expect(val).toBeCloseTo(matrix.flat()[idx], 12)
      })
    }
    // oxfmt-ignore
    expect(parsed.structure.sites.map(({ xyz }) => xyz)).toStrictEqual([[0, 0, pos_scale], [pos_scale, 0, 0]])
  })

  // oxfmt-ignore
  it.each([
    [`CELL(abcABC): 10 10 positions{angstrom}`, `Invalid i-PI CELL(abcABC): "10 10"`],
    [`CELL(abcABC): 1 1 1 90 90 90 positions{furlong} cell{angstrom}`, `i-PI length unit {furlong} is not supported`],
    [`CELL(XYZ): 1 1 1 positions{angstrom}`, `i-PI CELL(XYZ) is not supported (abcABC, H or GENH)`],
  ])(`rejects the i-PI header %s`, async (header, error) => {
    const frame = xyz_frame([`H 0 0 1`], `# ${header}`)
    await expect(open(`${frame}\n${frame}`, `sim.xyz`)).rejects.toThrow(error)
  })

  // `total_energy` (an MD total) was folded into `energy`, so an exported OUTCAR frame lost it
  // on re-import, and a bare `t` (often a time) was read as a temperature
  it(`keeps total_energy apart from energy and reads no temperature from t`, async () => {
    const content = [
      xyz_frame([`H 0 0 0`], `energy=-8.17 total_energy=-7.82 temp=300`),
      xyz_frame([`H 0 0 0`], `etot=-7.82 t=0.5`),
    ].join(`\n`)
    const [explicit, aliased] = await frames_of(await open(content, `md.xyz`))
    expect(explicit.metadata).toStrictEqual({
      energy: -8.17,
      total_energy: -7.82,
      temperature: 300,
    })
    expect(aliased.metadata).toStrictEqual({ total_energy: -7.82, t: 0.5 })
  })

  // An extXYZ stress follows ASE (eV/A^3, tensile positive): it was stored raw, in a different
  // unit and sign from every other reader, and gave no pressure (a .traj of it did)
  it(`converts an extXYZ stress like ASE .traj and derives the pressure`, async () => {
    const cell = `Lattice="5 0 0 0 5 0 0 0 5" Properties=species:S:1:pos:R:3`
    const content = [
      xyz_frame([`H 0 0 0`], `${cell} stress="0.01 0 0 0 0.02 0 0 0 -0.03"`),
      xyz_frame([`H 0 0 0`], `${cell} stress="0.01 0 0 0 0.02 0 0 0 0.03" pressure=7`),
      // Voigt order xx yy zz yz xz xy, as ASE writes a 6-component stress: it was ignored
      xyz_frame([`H 0 0 0`], `${cell} stress="0.01 0.02 -0.03 0 0 0"`),
      // ASE's braced array, read like the quoted form: it was dropped
      xyz_frame([`H 0 0 0`], `${cell} stress={0.01 0 0 0 0.02 0 0 0 -0.03}`),
    ].join(`\n`)
    const [derived, stated, voigt, braced] = await frames_of(await open(content, `stress.xyz`))
    expect(voigt.metadata?.stress).toStrictEqual(derived.metadata?.stress)
    expect(braced.metadata).toStrictEqual(derived.metadata)
    const gpa = EV_PER_A3_TO_GPA
    // oxfmt-ignore
    expect(derived.metadata?.stress).toStrictEqual([[-0.01 * gpa, -0, -0], [-0, -0.02 * gpa, -0], [-0, -0, 0.03 * gpa]])
    expect(derived.metadata?.pressure).toBeCloseTo(0, 12) // trace is zero
    expect(derived.metadata?.stress_max).toBeCloseTo(0.03 * gpa, 12)
    expect(stated.metadata?.pressure).toBe(7) // a stated pressure wins
  })

  // Issue #449: generated structures of different sizes dumped into one XYZ or JSON must browse
  const h_sites = (count: number) =>
    Array.from({ length: count }, () => ({ species: [{ element: `H` }], xyz: [0, 0, 0] }))
  // oxfmt-ignore
  it.each([
    [`bag.xyz`, [xyz_frame([`H 0 0 0`]), xyz_frame(four_atoms())].join(`\n`)],
    [`bag.json`, JSON.stringify({ frames: [1, 4].map((count, step) => ({ structure: { sites: h_sites(count) }, step })) })],
  ])(`loads %s frames with differing atom counts`, async (filename, content) => {
    const frames = await frames_of(await open(content, filename))
    expect(frames.map((frame) => frame.structure.sites.length)).toStrictEqual([1, 4])
  })

  it(`extracts comment-line properties, step and per-frame lattices`, async () => {
    const comments = [
      `Lattice="5.0 0.0 0.0 0.0 5.0 0.0 0.0 0.0 5.0" energy=-10.5 volume=100.0 pressure=1.5 temperature=300 force_max=0.1 E_gap=2.0 step=42 Time=2`,
      `Lattice="5.1 0 0 0 5.1 0 0 0 5.1" energy=-9.2 step=43`,
    ]
    const content = comments.map((text) => xyz_frame([`H 0 0 0`, `H 1 0 0`], text)).join(`\n`)
    const run = await open(content, `test.xyz`)
    expect(run.provenance.format).toBe(`xyz`)
    expect(run.frame_count).toBe(2)
    expect(run.metadata).toStrictEqual({})
    const frames = await frames_of(run)
    expect(frames.map(({ step }) => step)).toStrictEqual([42, 43])
    expect(frames[0].metadata).toStrictEqual({
      energy: -10.5,
      volume: 125, // the Lattice volume overrides a volume= token in the comment
      pressure: 1.5,
      temperature: 300,
      force_max: 0.1,
      bandgap: 2,
      time: 2, // absolute and unitless: recorded per frame, never turned into a time_step
    })
    expect(run.time_step).toBeUndefined()
    expect(frames.map((frame) => lattice_of(frame).a)).toStrictEqual([5, 5.1])
    expect(frames[1].metadata?.volume).toBeCloseTo(5.1 ** 3, 10)
  })

  // An unreadable pbc= falls back to [T, T, T] with one warning per file, not per frame
  // oxfmt-ignore
  it.each<[string, readonly [boolean, boolean, boolean], boolean?]>([
    [` pbc="F F F"`, [false, false, false]],
    [` pbc="T F T"`, [true, false, true]],
    [` pbc='T F T'`, [true, false, true]],
    [` pbc=T F T`, [true, false, true]],
    [` pbc="true FALSE t"`, [true, false, true]],
    [` pbc=TFT`, [true, false, true]],
    // Compact bare must work mid-line (following Key= must not be swallowed)
    [` pbc=TFF Energy=-1.0`, [true, false, false]],
    [` Energy=-1 pbc=TFF step=3`, [true, false, false]],
    [` pbc=F`, [false, false, false]],
    [` pbc=1`, [true, true, true]],
    [` pbc="1 0 1"`, [true, false, true]],
    [` pbc="F F F extra"`, [false, false, false]],
    // ASE's bracketed and braced arrays: read as junk, they wrapped atoms along an open axis
    [` pbc=[T, T, F]`, [true, true, false]],
    [` pbc=[T,T,F]`, [true, true, false]],
    [` pbc=[T, T, F,]`, [true, true, false]],
    [` pbc={T T F}`, [true, true, false]],
    [` pbc=[ T, T, F ]`, [true, true, false]],
    [` pbc={ T T F }`, [true, true, false]],
    [` pbc=[True, False, True]`, [true, false, true]],
    // junk tokens must not resolve via Object.prototype (e.g. `constructor`)
    [` pbc="constructor constructor constructor"`, [true, true, true], true],
    [` pbc="T F"`, [true, true, true], true],
    [``, [true, true, true]],
  ])(`parses EXTXYZ pbc field %p`, async (field, expected, warns = false) => {
    const frame = extxyz_pbc_frame(field)
    const run = await open(`${frame}\n${frame}\n${frame}`, `pbc.extxyz`)
    expect(lattice_of(run.preview).pbc).toStrictEqual(expected)
    expect(run.warnings).toStrictEqual(
      warns ? [`Invalid EXTXYZ pbc (first seen in frame 1 (line 1)); defaulting to fully periodic [T, T, T]`] : [],
    )
  })

  // oxfmt-ignore
  it.each<[string, string, number[][]]>([
    // forces directly after pos, after momenta, and after a scalar column
    [`species:S:1:pos:R:3:forces:R:3`, `H 0 0 0 0.1 0 0\nH 1 0 0 0 0 0.3`, [[0.1, 0, 0], [0, 0, 0.3]]],
    [`species:S:1:pos:R:3:momenta:R:3:forces:R:3`, `H 0 0 0 9.9 9.9 9.9 0.1 0.2 0.3`, [[0.1, 0.2, 0.3]]],
    [`species:S:1:pos:R:3:node_energy:R:1:forces:R:3`, `H 0 0 0 9.9 0.1 0.2 0.3`, [[0.1, 0.2, 0.3]]],
    // the libAtoms/QUIP/GAP column name
    [`species:S:1:pos:R:3:force:R:3`, `H 0 0 0 0.1 0.2 0.3`, [[0.1, 0.2, 0.3]]],
  ])(`reads forces at Properties column offset: %s`, async (properties, atom_lines, expected_forces) => {
    const frame = xyz_frame(atom_lines.split(`\n`), `Properties=${properties}`)
    const { metadata, structure } = (await open(`${frame}\n${frame}`, `test.extxyz`)).preview
    // the per-atom vectors live on the sites only; metadata carries just their statistics
    expect(metadata).not.toHaveProperty(`forces`)
    expect(structure.sites.map(({ properties: props }) => props.force)).toStrictEqual(expected_forces)
    const norms = expected_forces.map((vec) => Math.hypot(...vec))
    expect(metadata?.force_max).toBeCloseTo(Math.max(...norms), 12)
    const mean_sq = norms.reduce((sum, norm) => sum + norm ** 2, 0) / norms.length
    expect(metadata?.force_norm).toBeCloseTo(Math.sqrt(mean_sq), 12)
  })

  // oxfmt-ignore
  it.each([
    // every declared column lands in site properties under its canonical name
    [`forces:R:3:charges:R:1:velocities:R:3:momenta:R:3:masses:R:1:tag:S:1:frozen:L:1`, `H 0 0 0 0.1 0.2 0.3 -0.5 1 2 3 4 5 6 1.008 core T`,
      { force: [0.1, 0.2, 0.3], charge: -0.5, velocity: [1, 2, 3], momentum: [4, 5, 6], mass: 1.008, tag: `core`, frozen: true }],
    // move_mask stays owned by read_extxyz_move_flags: one `selective_dynamics` triple,
    // no second copy under the declared name
    [`move_mask:L:3`, `H 0 0 0 T F T`, { selective_dynamics: [true, false, true], constraint_basis: `cartesian` }],
    [`move_mask:L:1`, `H 0 0 0 F`, { selective_dynamics: [false, false, false], constraint_basis: `cartesian` }],
    // Source metadata must not masquerade as viewer-generated image/supercell provenance.
    [`orig_site_idx:I:1:orig_unit_cell_idx:I:1:completion_image:L:1`, `H 0 0 0 7 2 T`,
      { orig_site_idx: 7, orig_unit_cell_idx: 2, completion_image: true }],
    // names the reader interprets match in any case; any other column keeps its own
    [`Mass:R:1:Charges:R:1`, `H 0 0 0 1.5 -0.5`, { Mass: 1.5, charge: -0.5 }],
    // Only named tensor columns with nine real entries use row-major 3×3 matrices.
    [`ms:R:1:channels:R:9`, `H 0 0 0 10 1 2 3 4 5 6 7 8 9`, { ms: 10, channels: [1, 2, 3, 4, 5, 6, 7, 8, 9] }],
    [`magnetic_shielding:R:9`, `H 0 0 0 1 2 3 4 5 6 7 8 9`, { shielding: [[1, 2, 3], [4, 5, 6], [7, 8, 9]] }],
    [`efg_local:R:9`, `H 0 0 0 1 2 3 4 5 6 7 8 9`, { electric_field_gradient_local: [[1, 2, 3], [4, 5, 6], [7, 8, 9]] }],
    // `occu` goes into the species, not the properties
    [`Occu:R:1:charge:R:1`, `H 0 0 0 1 -0.5`, { charge: -0.5 }],
    // A column too short on the line is dropped for that atom rather than stored as NaN
    [`charge:R:1:extra:R:1`, `H 0 0 0 0.5`, { charge: 0.5 }],
    // Non-finite numeric tokens are dropped the same way
    [`charge:R:1`, `H 0 0 0 not_a_number`, {}],
    // Fortran exponents are read in every numeric column
    [`charge:R:1`, `H 1.0D3 0 0 -2.5d-1`, { charge: -0.25 }],
  ])(`extXYZ column handling for Properties=...:%s`, async (tail, atom_line, expected) => {
    const frame = xyz_frame([atom_line], `Properties=species:S:1:pos:R:3:${tail}`)
    const { structure } = (await open(`${frame}\n${frame}`, `test.extxyz`)).preview
    const [site] = structure.sites
    expect(site.properties).toStrictEqual(expected)
    expect(site.provenance).toBeUndefined()
    expect(get_element_counts(structure)).toStrictEqual({ H: 1 })
    if (atom_line.includes(`1.0D3`)) expect(site.xyz).toStrictEqual([1000, 0, 0])
  })

  it.each([Infinity, 0])(
    `keeps extXYZ tensor axes and explicit units through frame reads (index threshold %s)`,
    async (index_above_bytes) => {
      const first = xyz_frame(
        [`O 0 0 0 1 2 3 4 5 6 7 8 9`],
        `${pbc_comment}:MS:R:9 ms_units=ppm`,
      )
      const second = xyz_frame(
        [`O 1 1 1 0 1 0 1 2 0 0 0 -2`],
        `${pbc_comment}:electric_field_gradient:R:9`,
      )
      const run = await open(`${first}\n${second}`, `nmr.extxyz`, { index_above_bytes })
      const [shielding, gradient] = (await frames_of(run)).map((frame) => frame.structure)
      expect(shielding.sites[0].properties).toStrictEqual({
        shielding: [
          [1, 2, 3],
          [4, 5, 6],
          [7, 8, 9],
        ],
      })
      expect(shielding.properties?.tensor_units).toStrictEqual({ shielding: `ppm` })
      expect(gradient.sites[0].properties).toStrictEqual({
        electric_field_gradient: [
          [0, 1, 0],
          [1, 2, 0],
          [0, 0, -2],
        ],
      })
      expect(gradient.properties?.tensor_units).toBeUndefined()
    },
  )

  it(`loads all six site gradients and their units from the JARVIS stishovite demo`, () => {
    const example = read_maybe_gz(`src/site/tensors/stishovite.extxyz.gz`)
    const structure = parse_xyz(example)
    expect(structure.properties?.tensor_units).toStrictEqual({
      electric_field_gradient: `V/A^2`,
    })
    // Opposite signs on the off-diagonal entries distinguish the two local orientations.
    const off_diagonal = structure.sites.map(({ properties }) => {
      const { electric_field_gradient } = properties
      assert(is_finite_matrix3x3(electric_field_gradient))
      return electric_field_gradient[0][1]
    })
    expect(off_diagonal).toStrictEqual([-10.806, 10.806, 86.75, -86.75, 86.75, -86.75])
  })

  it.each([
    [`ms:R:9`, `1 2 3 4 5 6 7 8 NaN`, `no numeric shielding`],
    [`efg:R:9`, `1 2 3 4 5 6 7 8`, `no numeric electric_field_gradient`],
    [`shielding:R:1:ms:R:9`, `1 2 3 4 5 6 7 8 9 10`, `conflicting columns for shielding`],
  ])(`rejects corrupt extXYZ tensor columns %s`, (declaration, values, error) => {
    expect(() =>
      parse_xyz(xyz_frame([`Si 0 0 0 ${values}`], `${pbc_comment}:${declaration}`)),
    ).toThrow(error)
  })

  const occu_column = `:occu:R:1`
  it(`only merges split extXYZ occupancies with identical, valid tensors`, () => {
    const first = `1 0 0 0 2 0 0 0 3`
    const split = (second: string) =>
      parse_xyz(
        xyz_frame(
          [`Fe 0 0 0 0.5 ${first}`, `Fe 0 0 0 0.5 ${second}`],
          `${pbc_comment}${occu_column}:ms:R:9 ms_units=ppm`,
        ),
      )
    const { sites } = split(first)
    expect(sites).toHaveLength(1)
    expect(sites[0].species).toStrictEqual([{ element: `Fe`, occu: 1 }])
    expect(sites[0].properties.shielding).toStrictEqual([
      [1, 0, 0],
      [0, 2, 0],
      [0, 0, 3],
    ])
    expect(() => split(`9 0 0 0 8 0 0 0 7`)).toThrow(/conflicting shielding/)
    expect(() => split(`1 0 0 0 2 0 0 0 NaN`)).toThrow(/no numeric shielding/)
  })

  const charge_column = `:oxidation_state:R:1`
  // oxfmt-ignore
  it.each([
    [`ordered sites`, occu_column, [`Fe 0 0 0 1`, `O 1 1 1 1`], [[[`Fe`, 1]], [[`O`, 1]]], []],
    [`a mixed site, a vacancy and a split repeated element`, occu_column,
      [`Fe 0 0 0 0.5`, `Co 0 0 0 0.5`, `O 1 1 1 0.75`, `Li 2 2 2 0.25`, `Li 2 2 2.000001 0.25`, `O 0 0 0 1`],
      [[[`Fe`, 0.5], [`Co`, 0.5]], [[`O`, 0.75]], [[`Li`, 0.5]], [[`O`, 1]]], []],
    // an unknown species (`X`) skipped inside a run keeps it, one elsewhere ends it
    [`unknown species in and between runs`, occu_column, [`Fe 0 0 0 0.5`, `X 0 0 0 0.2`, `Co 0 0 0 0.3`, `X 1 1 1 1`, `Ni 0 0 0 0.5`, `X 2 2 2 1`, `Cu 2 2 2 0.5`],
      [[[`Fe`, 0.5], [`Co`, 0.3]], [[`Ni`, 0.5]], [[`Cu`, 0.5]]], [`unknown element symbol "X"`]],
    [`near but not co-located lines`, occu_column, [`Ho 0.00018 3.118003 5.61193 1`, `Ho -0.00036 3.117691 5.61193 1`, `Cu 4 4 4 0.5`, `Au 4 4 4.00002 0.5`, `Fe 3 3 3 0.5`, `O 1 1 1 1`, `Co 3 3 3 0.5`],
      [[[`Ho`, 1]], [[`Ho`, 1]], [[`Cu`, 0.5]], [[`Au`, 0.5]], [[`Fe`, 0.5]], [[`O`, 1]], [[`Co`, 0.5]]], []],
    [`out-of-range occupancies`, occu_column, [`Fe 0 0 0 0`, `O 1 1 1 1.5`], [[[`Fe`, 0]], [[`O`, 1.5]]],
      [`XYZ occu 0 outside (0, 1]`]],
    // the eager open reads ordered occu frames numerically: a co-located pair must still merge
    [`co-located fully occupied lines`, occu_column, [`Fe 0 0 0 1`, `Co 0 0 0 1`, `O 1 1 1 1`], [[[`Fe`, 1], [`Co`, 1]], [[`O`, 1]]],
      [`XYZ site occupancies sum to 2 > 1`]],
    [`a site summing past full occupancy`, occu_column, [`Fe 0 0 0 0.7`, `Co 0 0 0 0.7`], [[[`Fe`, 0.7], [`Co`, 0.7]]],
      [`XYZ site occupancies sum to 1.4 > 1`]],
    [`charged symbols`, ``, [`Fe2+ 0 0 0`, `O2- 1 1 1`, `Fe2.5+ 2 2 2`],
      [[[`Fe`, 1, 2]], [[`O`, 1, -2]], [[`Fe`, 1, 2.5]]], []],
    [`a charged symbol after plain ones`, ``, [`Na 0 0 0`, `Cl- 1 1 1`],
      [[[`Na`, 1, undefined]], [[`Cl`, 1, -1]]], []],
    [`a mixed-valence site in an oxidation_state column`, occu_column + charge_column,
      [`Fe 0 0 0 0.5 2`, `Fe 0 0 0 0.5 3`, `O 1 1 1 1 -2`], [[[`Fe`, 0.5, 2], [`Fe`, 0.5, 3]], [[`O`, 1, -2]]], []],
    [`a charged symbol disagreeing with its column`, charge_column, [`Fe2+ 0 0 0 3`],
      [[[`Fe`, 1, 2]]], [`"Fe2+" disagrees with its oxidation_state 3`]],
    [`charged tokens naming no element`, ``, [`Hw+ 0 0 0`, `D+ 1 1 1`, `Q+ 2 2 2`],
      [[[`H`, 1, undefined]], [[`H`, 1, undefined]]], [`species are labels (first "Hw+"`, `unknown element symbol "Q+"`]],
    [`a skipped atom with a non-numeric charge`, charge_column, [`X 1 1 1 -`, `Fe 0 0 0 2`],
      [[[`Fe`, 1, 2]]], [`unknown element symbol "X"`]],
  ])(`extXYZ species: %s`, async (_case, columns, atoms, expected, warnings) => {
    const frame = xyz_frame(atoms, pbc_comment + columns)
    const species = expected.map((site) => site.map(([element, occu, oxidation_state]) =>
      oxidation_state === undefined ? { element, occu } : { element, occu, oxidation_state }
    ))
    for (const index_above_bytes of [Infinity, 0]) {
      const run = await open(`${frame}\n${frame}`, `species.extxyz`, { index_above_bytes })
      for (const { structure: { sites } } of await frames_of(run)) {
        expect(sites.map((site) => site.species)).toStrictEqual(species)
        for (const site of sites) expect(site.properties).toStrictEqual({})
      }
      expect(run.warnings).toStrictEqual(warnings.map((message) => expect.stringContaining(message)))
    }
    if (warnings.length) return
    // Export writes charges only when every species has one.
    const all_charged = expected.flat().every(([, , state]) => state !== undefined)
    const exported = parse_xyz(structure_to_xyz_str(parse_xyz(frame)))
    const uncharged = species.map((site) => site.map(({ element, occu }) => ({ element, occu })))
    expect(exported.sites.map((site) => site.species)).toStrictEqual(all_charged ? species : uncharged)
  })

  it.each([Infinity, 0])(
    `preserves frame labels with an index threshold of %s`,
    async (index_above_bytes) => {
      const config_type = `reference "old" C:\\data step 8 Lattice='2 0 0 0 2 0 0 0 2' pbc='F F F' Properties=old`
      const escaped = config_type.replaceAll(/["\\]/gu, `\\$&`)
      const comment = `config_type="${escaped}" note=old\\ step=7 ${pbc_comment} step=52 icsd_id=000001 sample-id='42-B' formula="Cr4 Te8 O22" constructor=ase by: free prose time=1,2 elapsed=0.5ps energy=nan E="-003"`
      const frame = xyz_frame([`Cr 0 0 0`], comment)
      // oxfmt-ignore
      const labels = { config_type, note: `old step=7`, icsd_id: `000001`, 'sample-id': `42-B`, formula: `Cr4 Te8 O22`, constructor: `ase` }
      const run = await open(`${frame}\n${frame}`, `labels.extxyz`, { index_above_bytes })
      await run.properties.done
      expect(run.properties.rows.map((row) => row.labels)).toStrictEqual([labels, labels])
      const decoded = await materialize_frame_result(run.read_frame(1))
      expect(decoded.step).toBe(52)
      expect(lattice_of(decoded)).toMatchObject({ pbc: [true, true, true], a: 10 })
      expect(decoded.metadata).toStrictEqual({ ...labels, energy: -3, volume: 1000 })
      const exported = await open(trajectory_frame_to_extxyz_str(decoded), `labels.extxyz`)
      expect(exported.properties.rows[0].labels).toStrictEqual(labels)
    },
  )

  it.each([
    [`Fe 0 0 0 half`, `occu:R:1`, `line 3 has no numeric occu (column 5): "Fe 0 0 0 half"`],
    [`Fe 0 0 0`, `occu:R:1`, `line 3 has no numeric occu (column 5)`],
    [`Fe 0 0 0 1 1 1`, `occu:R:3`, `declares occu with more than 1 column`],
  ])(`extXYZ occu rejects %s with Properties=...:%s`, (atom, tail, message) => {
    const text = xyz_frame([atom], `Properties=species:S:1:pos:R:3:${tail}`)
    expect(() => parse_xyz_trajectory(text, create_warning_collector())).toThrow(message)
  })

  it.each<[string, Record<string, number>]>([
    [`frame=5`, { step: 5 }], // 'e' of frame must not match energy
    [`step=100 dt=0.5`, { step: 100 }], // 'p' of step / 't' of dt must not match pressure/temperature
    [`E = 2.0`, { step: 0, energy: 2.0 }],
    [`Temperature: 300`, { step: 0, temperature: 300 }],
    // Fortran exponents were dropped from comment scalars though read in every atom column
    [`energy=-1.5D-3 pressure=2.0d+1`, { step: 0, energy: -0.0015, pressure: 20 }],
    // a separator comma ended the bare value, which then read as NaN and was dropped
    [`energy=-1.5, temperature=300`, { step: 0, energy: -1.5, temperature: 300 }],
    // CP2K MD and geometry-optimization headers: `i` is the step, `E` in Hartree
    // oxfmt-ignore
    [` i =        5, time =        2.500, E =       -34.4655669852`, { step: 5, time: 2.5, energy: -34.4655669852 * HARTREE_TO_EV }],
    // oxfmt-ignore
    [` i =        3, E =      -17.1643447508`, { step: 3, energy: -17.1643447508 * HARTREE_TO_EV }],
    // xTB optimization and MD headers, also in Hartree; only its own `xtb:` token counts
    // oxfmt-ignore
    [` energy: -5.070544 gnorm: 0.000076 xtb: 6.4.1 (23d549d)`, { step: 0, energy: -5.070544 * HARTREE_TO_EV }],
    [`energy=-2 note="from xtb: 6.4.1 (23d549d)"`, { step: 0, energy: -2 }],
    [`time=1,2 E=3`, { step: 0, energy: 3 }], // an inner comma is no separator
  ])(`anchors comment metadata keys at word boundaries: %s`, async (comment, expected) => {
    const frame = xyz_frame([`H 0.0 0.0 0.0`], comment)
    const { metadata, step } = (await open(`${frame}\n${frame}`, `test.xyz`)).preview
    const { energy, pressure, temperature, time, i } = metadata ?? {}
    const unset = {
      energy: undefined,
      pressure: undefined,
      temperature: undefined,
      time: undefined,
      i: undefined,
    }
    expect({ step, energy, pressure, temperature, time, i }).toStrictEqual({
      ...unset,
      ...expected,
    })
  })

  // Writer casing must not split one key into two half-populated series: `Free_Energy=` in
  // one frame and `free_energy=` in the next are the same plot line; of two, the leftmost wins
  it(`folds extXYZ metadata keys to lower case across frames`, async () => {
    const content = [
      xyz_frame([`H 0 0 0`], `Free_Energy=-1.5 MyFlag=T`),
      xyz_frame([`H 0 0 0`], `free_energy=-2.5 myflag=F FREE_ENERGY=-9 MYFLAG=T`),
    ].join(`\n`)
    const frames = await frames_of(await open(content, `casing.extxyz`))
    expect(frames.map((frame) => frame.metadata?.free_energy)).toStrictEqual([-1.5, -2.5])
    expect(frames.map((frame) => frame.metadata?.myflag)).toStrictEqual([true, false])
    // no original-case duplicate survives to split one series into two
    const keys = frames.flatMap((frame) => Object.keys(frame.metadata ?? {}))
    expect(keys).toStrictEqual(keys.map((key) => key.toLowerCase()))
  })

  it(`preserves quoted extXYZ dipoles and polarizability tensors`, async () => {
    const comment = `step=4 lattice="10 0 0 0 10 0 0 0 10" dipole="1 2 3" polarizability="1 4 0 0 2 0 0 0 3" virial="1 4 0 0 2 0 0 0 3" alpha="_JSON [[1, 4, 0], [0, 2, 0], [0, 0, 3]]"`
    const frame = xyz_frame([`H 0 0 0`], comment)
    const { metadata } = (await open(`${frame}\n${frame}`, `signals.extxyz`)).preview
    expect(metadata?.lattice).toBeUndefined()
    expect(metadata?.dipole).toStrictEqual([1, 2, 3])
    // like ASE: generic 9 values stay flat in their listed order, only its 3x3 keys (virial,
    // stress) are column-major, and other matrices come as JSON rows
    expect(metadata?.polarizability).toStrictEqual([1, 4, 0, 0, 2, 0, 0, 0, 3])
    // oxfmt-ignore
    expect(metadata?.virial).toStrictEqual([[1, 0, 0], [4, 2, 0], [0, 0, 3]])
    // oxfmt-ignore
    expect(metadata?.alpha).toStrictEqual([[1, 4, 0], [0, 2, 0], [0, 0, 3]])
  })

  // ASE's braced and bracketed arrays are values like quoted ones (only `[Si]_bulk`, an array
  // glued to more text, stays a bare label); nested arrays, which ASE rejects, are dropped
  // oxfmt-ignore
  it.each<[string, Partial<ReturnType<typeof parse_xyz_comment_metadata>>]>([
    [`config_type=[Si]_bulk`, { labels: { config_type: `[Si]_bulk` } }],
    [`label={foo}`, { labels: { label: `foo` } }],
    [`elements=[Fe,O]`, { labels: { elements: `Fe,O` } }],
    [`dipole=[0.1,0.2,0.3]`, { signals: { dipole: [0.1, 0.2, 0.3] } }],
    [`virial={1 4 0 0 2 0 0 0 3}`, { signals: { virial: [[1, 0, 0], [4, 2, 0], [0, 0, 3]] } }],
    [`virial=[[1,0,0],[0,1,0],[0,0,1]]`, {}],
  ])(`reads extXYZ comment array %s`, (comment, expected) => {
    const empty = { step: undefined, properties: {}, flags: {}, signals: {}, labels: {} }
    const parsed = parse_xyz_comment_metadata(comment)
    // labels has no prototype, so that no key collides with one
    expect({ ...parsed, labels: { ...parsed.labels } }).toStrictEqual({ ...empty, ...expected })
  })

  // the pair regex is shared: a call that throws mid-scan must not leave the next one offset
  it(`reads comment metadata after a call that threw`, () => {
    expect(() => parse_xyz_comment_metadata(`a=1 b="_JSON [1,"`)).toThrow(/JSON/)
    expect(parse_xyz_comment_metadata(`energy=-3.5 x=2`).properties).toStrictEqual({
      energy: -3.5,
      x: 2,
    })
  })

  it(`round-trips exported forces to the same site key through both readers`, async () => {
    const force = [-0.1, 0.2, 0.3]
    const exported = structure_to_xyz_str(
      make_crystal(5, [{ element: `Si`, xyz: [0, 0, 0], properties: { force } }]),
    )
    expect(exported).toContain(`forces:R:3`)
    const run = await open(exported, `export.extxyz`)
    expect(run.preview.structure.sites[0].properties?.force).toStrictEqual(force)
    expect(parse_xyz(exported)?.sites[0].properties?.force).toStrictEqual(force)
  })

  // oxfmt-ignore
  it.each([
    [`invalid text count`, `invalid\ncomment\nH 0.0 0.0 0.0\n${VALID_XYZ_FRAME}`, 1],
    [`negative count`, `-1\ncomment\nH 0.0 0.0 0.0\n${VALID_XYZ_FRAME}`, 1],
    [`zero count`, `0\ncomment\n\n${VALID_XYZ_FRAME}`, 1],
    [`empty lines and malformed frames`, `\n\n${VALID_XYZ_FRAME}\n\ninvalid\ncomment\nH 0.0 0.0 0.0\n\n${VALID_XYZ_FRAME}`, 2],
  ])(`skips %s and parses valid frames`, async (_name, content, frame_count) => {
    expect((await open(content, `test.xyz`)).frame_count).toBe(frame_count)
  })

  // LAMMPS `dump xyz` writes atom types where symbols go (no dump_modify element) and the step
  // as ` Atoms. Timestep: N`: the frame walk rejected every frame of it
  it.each([{}, { index_above_bytes: 0 }])(`reads a LAMMPS dump xyz (%o)`, async (options) => {
    const content = [0, 100]
      .map((step) => xyz_frame([`1 0 0 0`, `2 1 0 0`, `2 0 1 0`], ` Atoms. Timestep: ${step}`))
      .join(`\n`)
    const run = await open(content, `dump.xyz`, options)
    const frames = await frames_of(run)
    expect(frames.map(({ step }) => step)).toStrictEqual([0, 100])
    for (const frame of frames) expect(elements_of(frame)).toStrictEqual([`H`, `He`, `He`])
    expect(frames[1].metadata?.timestep).toBeUndefined()
    const warning =
      /^XYZ species column holds integers \(first "1" in .*frame 1.* at line 3\); read them as atomic numbers/
    expect(run.warnings).toStrictEqual([expect.stringMatching(warning)])
  })

  // A title after the count (`3 water`) hides a frame from the walk, and decoding the first
  // frame alone silently dropped the rest: like parse_xyz, read it only as the whole file
  it(`reads a titled count line only when its frame is the whole file`, async () => {
    const frame = (z: number) =>
      `3 water\ncomment\nO 0 0 ${z}\nH 0.76 0.59 ${z}\nH -0.76 0.59 ${z}`
    expect((await open(`${frame(0)}\n`, `water.xyz`)).frame_count).toBe(1)
    await expect(open([0, 1, 2].map(frame).join(`\n`), `water.xyz`)).rejects.toThrow(
      `XYZ count line 1 "3 water" is not a bare atom count, and its 3-atom frame leaves lines 6-15 unread`,
    )
    // a species no label reading resolves is named, not reported as a bad count line
    const unreadable = `${xyz_frame([`Unobtainium 0 0 0`, `H 1 0 0`])}\nleftover line`
    await expect(open(unreadable, `bad.xyz`)).rejects.toThrow(
      `XYZ line 3 species "Unobtainium" is no element symbol or species label (e.g. Fe, Fe1, O_a) in "Unobtainium 0 0 0"`,
    )
  })

  // One warning per unknown symbol, not per atom: Wannier centres (`X`) flooded the list
  // An indexed frame decodes for its plot row and again on every read: each warning once
  // oxfmt-ignore
  it.each([[Infinity, `frame 1 (line 1)`], [0, `indexed frame 1`]])(
    `normalises symbol casing and warns once per unknown symbol (index above %d bytes)`, async (index_above_bytes, label) => {
    const frame = xyz_frame([`FE 0 0 0`, `si 1 0 0`, `X 2 0 0`, `O 3 0 0`, `X 4 0 0`, `Q 5 0 0`])
    const run = await open(`${frame}\n${frame}`, `ghost.xyz`, { index_above_bytes })
    await run.properties.done
    for (let read = 0; read < 3; read++)
      expect((await frames_of(run)).map(elements_of)).toStrictEqual([[`Fe`, `Si`, `O`], [`Fe`, `Si`, `O`]])
    expect(run.warnings).toStrictEqual([
      `Skipping XYZ atoms with unknown element symbol "X", first in ${label} at line 5`,
      `Skipping XYZ atoms with unknown element symbol "Q", first in ${label} at line 8`,
    ])
  })

  // Frame 2 starts at line 7 (frame 1 is lines 1-6); its 4th atom is line 12. A frame 3
  // follows so the bad line cannot be mistaken for a torn tail.
  // oxfmt-ignore
  it.each([
    [`a short atom line`, four_atoms(`H 1 0`), `XYZ frame 2 (line 7) line 12 has 3 columns, expected at least 4: "H 1 0"`],
    [`a non-numeric coordinate`, four_atoms(`H 1 abc 0`), `XYZ frame 2 (line 7) line 12 has non-numeric coordinates: "H 1 abc 0"`],
    [`parseFloat-style trailing junk`, four_atoms(`H 1.0abc 0 0`), `XYZ frame 2 (line 7) line 12 has non-numeric coordinates: "H 1.0abc 0 0"`],
  ])(`rejects a frame with %s, naming frame and line`, async (_label, bad_atoms, error) => {
    const content = [xyz_frame(four_atoms()), xyz_frame(bad_atoms), xyz_frame(four_atoms())].join(`\n`)
    await expect(open(content, `corrupt.xyz`)).rejects.toThrow(error)
  })

  // Frames 0-1 are complete (lines 1-12); the tail starts at line 13. Only a tail a writer can
  // leave behind mid-write counts as truncation: missing atom lines, a missing comment line,
  // or a half-written last atom line.
  // oxfmt-ignore
  it.each([
    [`missing atom lines`, `4\ncomment\nH 0 0 0\nH 1 0 0`, `Dropping truncated final XYZ frame 3 (line 13): 2 of 4 atom lines`],
    [`a missing comment line`, `4`, `Dropping truncated final XYZ frame 3 (line 13): 0 of 4 atom lines`],
    [`a half-written last atom line`, xyz_frame(four_atoms(`H 1 0`)), `Dropping truncated final XYZ frame 3 (line 13): partial atom line 18 "H 1 0"`],
    // the half-written line is one the frame scan samples (3rd atom line): it used to reject the
    // header outright, so the torn frame vanished without a warning
    [`a half-written third atom line in a 3-atom frame`, `3\ncomment\nH 0 0 0\nH 1 0 0\nH 0 1`, `Dropping truncated final XYZ frame 3 (line 13): partial atom line 17 "H 0 1"`],
    [`a missing atom line after a half-written third`, `4\ncomment\nH 0 0 0\nH 1 0 0\nH 0 1`, `Dropping truncated final XYZ frame 3 (line 13): 3 of 4 atom lines`],
    [`a non-numeric coordinate on the last atom line`, xyz_frame(four_atoms(`H 1 1 1.2e`)), `Dropping truncated final XYZ frame 3 (line 13): partial atom line 18 "H 1 1 1.2e"`],
    // cut inside a declared column after pos: kept, it silently lost every force of the frame
    [`a last atom line cut inside its forces`, xyz_frame([`H 0 0 0 0 0 1`, `H 1 0 0 0 1 0`, `H 0 1 0 1 0 0`, `H 1 1 1 0.1`], `Properties=species:S:1:pos:R:3:forces:R:3`), `Dropping truncated final XYZ frame 3 (line 13): partial atom line 18 "H 1 1 1 0.1"`],
    // truncation wins over a corrupt header: the header of a frame cut short is never decoded
    [`missing atom lines and a corrupt Lattice`, `4\nLattice="1 0 0"\nH 0 0 0\nH 1 0 0`, `Dropping truncated final XYZ frame 3 (line 13): 2 of 4 atom lines`],
    // the warning names the frame's own count line, not a numeric comment line inside it
    [`missing atom lines under a numeric comment`, `4\n3\nH 0 0 0\nH 1 0 0\nH 0 1 0`, `Dropping truncated final XYZ frame 3 (line 13): 3 of 4 atom lines`],
    [`missing atom lines, with CRLF line endings`, `4\r\ncomment\r\nH 0 0 0\r\nH 1 0 0`, `Dropping truncated final XYZ frame 3 (line 13): 2 of 4 atom lines`],
  ])(`drops a final frame with %s in both the eager parser and the indexed run`, async (_label, tail, warning) => {
    const content = [xyz_frame(four_atoms()), xyz_frame(four_atoms()), tail].join(`\n`)
    const eager = await open(content, `appending.xyz`)
    expect(await steps_of(eager)).toStrictEqual([0, 1])
    expect(eager.warnings).toStrictEqual([warning])

    // The indexed run drops the tail at open so frame_count excludes it
    const indexed = await open(content, `appending.xyz`, { index_above_bytes: 0 })
    expect(indexed.frame_count).toBe(2)
    expect(indexed.warnings).toStrictEqual([warning])
    expect(() => materialize_frame_result(indexed.read_frame(2))).toThrow(RangeError)
    await indexed.properties.done
    expect(indexed.properties.rows.map(({ frame_number }) => frame_number)).toStrictEqual([0, 1])
  })

  // Tails that are not truncation are kept (or skipped silently, like a 0-atom frame anywhere)
  // oxfmt-ignore
  it.each([
    [`a complete frame without a trailing newline`, xyz_frame(four_atoms()), [0, 1, 2]],
    [`a complete frame followed by blank lines`, `${xyz_frame(four_atoms())}\n\n\n`, [0, 1, 2]],
    [`a zero-atom frame`, `0\ncomment`, [0, 1]],
    // a declared column no line carries is a writer quirk, not a torn last line
    [`a frame missing a declared column on every line`, xyz_frame(four_atoms(), `Properties=species:S:1:pos:R:3:forces:R:3`), [0, 1, 2]],
  ])(`keeps every complete frame before %s`, async (_label, tail, steps) => {
    const content = [xyz_frame(four_atoms()), xyz_frame(four_atoms()), tail].join(`\n`)
    for (const options of [{}, { index_above_bytes: 0 }]) {
      const run = await open(content, `complete.xyz`, options)
      expect(await steps_of(run)).toStrictEqual(steps)
      expect(run.warnings).toStrictEqual([])
    }
  })

  // Frames the walk cannot sample (`nan` coordinates after an MD blow-up, a stray title) are
  // stepped over; they vanished silently, which mid-file also renumbered every later frame.
  // Frames are 6 lines (count, comment, 4 atoms), so frame 2 spans lines 7-12.
  const nan_frame = xyz_frame([`H nan nan nan`, ...four_atoms().slice(1)])
  // oxfmt-ignore
  it.each([
    [`a nan frame between two`, [xyz_frame(four_atoms()), nan_frame, xyz_frame(four_atoms(`H 2 2 2`))], [0, 1], `Skipping XYZ lines 7-12 between frames 1 and 2`],
    [`an Infinity frame between two`, [xyz_frame(four_atoms()), xyz_frame([`H Infinity 0 0`, ...four_atoms().slice(1)]), xyz_frame(four_atoms())], [0, 1], `Skipping XYZ lines 7-12 between frames 1 and 2`],
    [`nan frames at the end`, [xyz_frame(four_atoms()), xyz_frame(four_atoms()), nan_frame, nan_frame], [0, 1], `Skipping XYZ lines 13-24 after frame 2`],
    [`a title before the first frame`, [`water box`, xyz_frame(four_atoms()), xyz_frame(four_atoms())], [0, 1], `Skipping XYZ lines 1-1 before frame 1`],
    // a blow-up's onset frame passes the walk's samples: its nan last line is no torn line
    [`a blow-up onset ending the file`, [xyz_frame(four_atoms()), xyz_frame(four_atoms()), xyz_frame(four_atoms(`H nan 0 0`))], [0, 1], `Skipping XYZ lines 13-18 after frame 2: non-finite coordinates from line 18 "H nan 0 0" on`],
    [`blow-up onset frames before nan frames`, [xyz_frame(four_atoms()), xyz_frame(four_atoms()), xyz_frame(four_atoms(`H 1 -Infinity 1`)), xyz_frame(four_atoms(`H inf 1 1`)), nan_frame], [0, 1], `Skipping XYZ lines 13-30 after frame 2: non-finite coordinates from line 18 "H 1 -Infinity 1" on`],
  ])(`warns about lines holding no frame: %s`, async (_label, parts, steps, warning) => {
    const content = parts.join(`\n`)
    for (const options of [{}, { index_above_bytes: 0 }]) {
      const run = await open(content, `blowup.xyz`, options)
      expect(await steps_of(run)).toStrictEqual(steps)
      expect(run.warnings).toStrictEqual([expect.stringContaining(warning)])
    }
  })

  // A complete frame with a defect is corruption, not truncation: both readers throw the same
  // error as for any other frame (the indexed run on that frame's read) instead of dropping a
  // final one with a "truncated" warning. A nan line past a mid-run frame's samples is an MD
  // blow-up: eager skips that frame, the indexed run fails only its read and plot row.
  // oxfmt-ignore
  it.each([
    [`a corrupt Lattice`, xyz_frame(four_atoms(), `Lattice="1 0 0 0 1 0"`), `Invalid EXTXYZ Lattice: expected 9 finite numbers, got "1 0 0 0 1 0"`],
    // nested arrays, which ASE rejects too, were dropped without a word
    [`a nested Lattice`, xyz_frame(four_atoms(), `Lattice=[[4,0,0],[1,5,0],[0,0,6]]`), `Invalid EXTXYZ Lattice: expected 9 finite numbers, got "[4,0,0"`],
    [`no recognised element`, xyz_frame([`Xx 0 0 0`, `Xx 1 0 0`]), `XYZ frame 2 (line 7) has no atom with a recognised element symbol in its 2 atom lines (first species column: "Xx")`],
    [`a short atom line before the last`, xyz_frame([...four_atoms(`H 1 0`), `H 1 1 1`]), `XYZ frame 2 (line 7) line 12 has 3 columns, expected at least 4: "H 1 0"`],
    [`non-finite coordinates mid-run`, xyz_frame(four_atoms(`H nan 0 0`)), `Non-finite XYZ coordinates in frame 2 (line 7) line 12 "H nan 0 0"`, true],
  ])(`fails a complete frame with %s in both readers`, async (_label, bad_frame, error, mid_run = false) => {
    const content = [xyz_frame(four_atoms()), bad_frame, ...(mid_run ? [xyz_frame(four_atoms())] : [])].join(`\n`)
    const good_frames = mid_run ? [0, 2] : [0]
    const eager = open(content, `corrupt.xyz`)
    if (!mid_run) await expect(eager).rejects.toThrow(error)
    else expect([await steps_of(await eager), (await eager).warnings]).toStrictEqual([good_frames, [`Skipping 1 XYZ frame(s): ${error}`]])
    const indexed = await open(content, `corrupt.xyz`, { index_above_bytes: 0 })
    const indexed_error = error.replace(`frame 2 (line 7)`, `indexed frame 2`)
    expect(indexed.frame_count).toBe(mid_run ? 3 : 2)
    expect(() => materialize_frame_result(indexed.read_frame(1))).toThrow(indexed_error)
    await indexed.properties.done
    expect(indexed.properties.rows.map(({ frame_number }) => frame_number)).toStrictEqual(good_frames)
    expect(indexed.warnings.at(-1)).toBe(`Skipping plot data of frame 2: ${indexed_error}`)
    expect(indexed.warnings.join(`\n`)).not.toContain(`truncated`)
    // with every frame non-finite the open fails on the first instead of yielding none
    const all_bad = [bad_frame, bad_frame].join(`\n`)
    if (mid_run) for (const options of [{}, { index_above_bytes: 0 }])
      await expect(open(all_bad, `corrupt.xyz`, options)).rejects.toThrow(`Non-finite XYZ coordinates in`)
  })
})

// === ASE ULM trajectories ===

describe(`ASE`, () => {
  // What ase.io.Trajectory writes: numbers and pbc in frame 0 only, a molecule's missing cell
  // as zeros, and calculator results (forces as an ndarray) under `calculator.`
  // `forces` is the calculator's forces ndarray as [shape, values]
  const ase_frames = (pbc: boolean[], cell: number[][], forces?: [number[], number[]]) =>
    make_ase_buffer(
      [0, 1].map((frame_idx) => (array) => ({
        ...(frame_idx === 0 && { pbc, [`numbers.`]: array([2], (idx) => [14, 8][idx]) }),
        [`positions.`]: array([2, 3], (idx) => idx + 0.1 * frame_idx),
        cell: cell.map((row) => row.map((value) => value * (1 + 0.025 * frame_idx))),
        info: {
          bandgap: 1.5 - 0.1 * frame_idx,
          temperature: 300,
          // ase.io.jsonio's encoding of an ndarray inside info
          dipole: { __ndarray__: [[3], `float64`, [0.1, 0.2, frame_idx]] },
          virial: { __ndarray__: [[3, 3], `float64`, [1, 2, 3, 4, 5, 6, 7, 8, 9]] },
          charge: { __ndarray__: [[], `float64`, [-1]] },
          mask: { __ndarray__: [[2], `bool`, [true, false]] },
        },
        ...(forces && {
          [`calculator.`]: {
            name: `unknown`,
            parameters: {},
            energy: -1 - frame_idx,
            [`magmoms.`]: array([2, 3], (idx) => idx - frame_idx),
            [`charges.`]: array([2], (idx) => 0.5 - idx),
            [`forces.`]: array(forces[0], (idx) => forces[1][idx]),
            // eV/Å³, tension positive: 0.01 on the diagonal is -1.602 GPa of pressure
            stress: [0.01, 0.01, 0.01, 0, 0, 0],
          },
        }),
      })),
    )
  // oxfmt-ignore
  const box = [[4, 0, 0], [0, 4, 0], [0, 0, 10]]
  const no_warnings = (message: string) => expect.unreachable(message)

  // ASE only repeats pbc when it changes, and writes a molecule's missing cell as zeros
  // oxfmt-ignore
  it.each([
    [`a slab`, [true, true, false], box],
    [`a cell with no periodic axis`, [false, false, false], box],
    [`a molecule's all-zero cell`, [false, false, false], [[0, 0, 0], [0, 0, 0], [0, 0, 0]]],
  ])(`reads %s, every frame keeping the pbc written in frame 0`, async (_label, pbc, cell) => {
    const run = await open(ase_frames(pbc, cell), `pbc.traj`)
    expect(run.warnings).toStrictEqual([])
    const has_cell = cell.flat().some(Boolean)
    for (const { structure, metadata } of await frames_of(run)) {
      const lattice_pbc = `lattice` in structure ? structure.lattice.pbc : `no lattice`
      expect(lattice_pbc).toStrictEqual(has_cell ? pbc : `no lattice`)
      expect(metadata?.volume !== undefined).toBe(has_cell)
    }
  })

  it(`reads a frame without atoms but with calculator results`, async () => {
    const buffer = make_ase_buffer([
      (array) => ({
        pbc: [false, false, false],
        cell: box,
        [`numbers.`]: array([0], () => 0),
        [`positions.`]: array([0, 3], () => 0),
        [`calculator.`]: { energy: 0, [`magmoms.`]: array([0, 3], () => 0) },
      }),
    ])
    const [{ structure }] = await frames_of(await open(buffer, `empty.traj`))
    expect(structure.sites).toStrictEqual([])
  })

  // ASE opens indexed only, but its rows must be the canonical rows of the decoded frames
  it(`reads calculator forces and stress, and extracts the canonical plot rows`, async () => {
    // oxfmt-ignore
    const buffer = ase_frames([true, true, true], box, [[2, 3], [0.3, 0, 0, 0, 0.4, 0]])
    const run = await open(buffer, `calc.traj`)
    // Row extraction starts after open resolves. Frames with forces decode whole for the
    // vector maxima; frame 0's decode at open (which found its forces) serves its row, so the
    // scan reads frame 1's six position, force and magmom components and two charges (with
    // frame 0's numbers)
    const reads = vi.spyOn(DataView.prototype, `getFloat64`)
    await run.properties.done
    expect(reads).toHaveBeenCalledTimes(20)
    const frames = await frames_of(run)
    const eager = trajectory_from_frames(frames).properties
    expect(run.properties.rows).toStrictEqual(eager.rows)
    expect(run.properties.vector_max_magnitudes).toStrictEqual(eager.vector_max_magnitudes)
    expect(Object.keys(eager.vector_max_magnitudes ?? {})).toStrictEqual([`force`, `magmoms`])
    expect(Object.keys(run.properties.rows[1].properties)).toStrictEqual(
      expect.arrayContaining([`bandgap`, `temperature`, `a`, `volume`, `density`, `pressure`]),
    )
    const { signals } = await collect(run, { signal_keys: [`dipole`] })
    expect(Array.from(signals?.dipole.values ?? [])).toStrictEqual([0.1, 0.2, 0, 0.1, 0.2, 1])
    for (const [frame_idx, { structure, metadata }] of frames.entries()) {
      // oxfmt-ignore
      expect(structure.sites.map(({ properties }) => properties.force)).toStrictEqual([[0.3, 0, 0], [0, 0.4, 0]])
      // non-collinear magmoms and charges, named like the extXYZ reader's columns
      expect(
        structure.sites.map(({ properties }) => [properties.magmoms, properties.charge]),
      ).toStrictEqual(
        [0, 3].map((start) => [
          [0, 1, 2].map((axis) => start + axis - frame_idx),
          0.5 - start / 3,
        ]),
      )
      // info ndarrays arrive decoded: left as `{ __ndarray__ }` no signal or row could read them
      // oxfmt-ignore
      expect(metadata).toMatchObject({ energy: -1 - frame_idx, force_max: 0.4, dipole: [0.1, 0.2, frame_idx],
        virial: [[1, 2, 3], [4, 5, 6], [7, 8, 9]], charge: -1, mask: [true, false] })
      expect(metadata?.force_norm).toBeCloseTo(Math.sqrt((0.09 + 0.16) / 2), 14)
      expect(metadata?.pressure).toBeCloseTo(-0.01 * 160.2176634, 12)
      // calculator bookkeeping is not a frame property, and the vectors stay off metadata
      for (const key of [`name`, `parameters`, `forces`])
        expect(metadata).not.toHaveProperty(key)
    }
  })

  // Like every other parser, unusable forces drop from their frame with a warning naming it,
  // shown once although the indexed run decodes each frame for its row and again per read
  // oxfmt-ignore
  it.each<[string, [number[], number[]], string]>([
    [`too few rows`, [[1, 3], [0.3, 0, 0]], `expected 2 finite 3-vectors, got 1`],
    [`a NaN component`, [[2, 3], [0.3, 0, 0, 0, Number.NaN, 0]], `entry 1 of 2 is [0,null,0], not a finite 3-vector`],
  ])(`drops ASE calculator forces with %s and warns`, async (_label, forces, detail) => {
    const buffer = ase_frames([true, true, true], box, forces)
    const run = await open(buffer, `calc.traj`)
    await run.properties.done
    const frames = await frames_of(run)
    const expected = [1, 2].map((num) => `Ignoring ASE calculator forces of frame ${num}: ${detail}`)
    expect(run.warnings).toStrictEqual(expected)
    expect(run.properties.rows).toStrictEqual(trajectory_from_frames(frames).properties.rows)
    for (const [frame_idx, { structure, metadata }] of frames.entries()) {
      expect(structure.sites.some(({ properties }) => `force` in properties)).toBe(false)
      expect(metadata).not.toHaveProperty(`force_max`)
      expect(metadata).toMatchObject({ energy: -1 - frame_idx })
    }
  })

  // ASE's reader: a frame with its own numbers carries its own pbc too, one without takes frame
  // 0's numbers and pbc (its writer repeats both in every frame once they change). The display
  // decode walked back to the nearest earlier header instead, disagreeing with ASE, with its
  // own frame-0 masses and with read_atoms. A frame whose header cannot be read breaks only itself.
  it(`takes a frame's topology from its own numbers or frame 0's, like ASE and read_atoms`, async () => {
    const water = [8, 1, 1]
    // each frame's own numbers and pbc, if any
    // oxfmt-ignore
    const own: [number[]?, Pbc?][] = [[water, [true, true, true]], [undefined, [true, false, true]], [],
      [[26, 26, 26]], [], [water, [false, false, false]], []]
    const buffer = make_ase_buffer(
      own.map(([numbers, pbc], frame_idx) => (array) => ({
        ...(numbers && { [`numbers.`]: array([3], (idx) => numbers[idx]) }),
        ...(pbc && { pbc }),
        [`positions.`]: array([3, 3], (idx) => idx * 0.7 + frame_idx),
        cell: box,
      })),
    )
    const summary = (source: ReturnType<typeof open_ase_frames>, frame_idx: number) => {
      const { structure } = frame_module.materialize_frame(source.read(frame_idx))
      return {
        elements: structure.sites.map(({ species }) => species[0].element).join(``),
        pbc: `lattice` in structure ? structure.lattice.pbc : undefined,
      }
    }
    const source = open_ase_frames(buffer, no_warnings)
    // decoded out of order: no frame's topology depends on which frame was read before it
    const expected = { elements: `OHH`, pbc: [true, true, true] }
    expect([5, 4, 1, 6, 2].map((frame_idx) => summary(source, frame_idx))).toStrictEqual([
      { elements: `OHH`, pbc: [false, false, false] },
      ...Array.from({ length: 4 }, () => expected),
    ])
    // own numbers without own pbc is no ASE header: both readers reject it
    expect(() => source.read(3)).toThrow(`missing pbc`)
    assert(source.read_atoms)
    expect(() => source.read_atoms?.({ frame_idx: 3 })).toThrow(
      `ASE PBC must contain three booleans`,
    )
    for (const frame_idx of [1, 2, 5]) {
      const { pbc } = await source.read_atoms({ frame_idx })
      expect(pbc).toStrictEqual(summary(source, frame_idx).pbc)
    }
    const no_topology = make_ase_buffer([
      (array) => ({ [`positions.`]: array([1, 3], () => 0) }),
    ])
    expect(() => open_ase_frames(no_topology, no_warnings).read(0)).toThrow(`missing numbers`)
    // frame 4's header length now claims more bytes than any header may hold
    const view = new DataView(buffer)
    view.setBigInt64(Number(view.getBigInt64(48 + 4 * 8, true)), 2n ** 40n, true)
    const corrupt = open_ase_frames(buffer, no_warnings)
    expect(summary(corrupt, 6)).toStrictEqual(expected)
    expect(() => corrupt.read(4)).toThrow(`frame 5 of 7`)
  })

  // The VS Code host reads a .traj through a file descriptor (ase_file_source) instead of
  // holding the file: every read is a fresh copy of just the requested range, as pread gives
  it(`frames read through a ByteSource of ranged copies equal the in-memory reads`, () => {
    const buffer = read_binary_test_file(`ase-LiMnO2-chgnet-relax.traj`)
    const reads: number[] = []
    let released = false
    const ranged: ByteSource = {
      byte_length: buffer.byteLength,
      read: (offset, length) => {
        reads.push(length)
        buffer_source(buffer).read(offset, length) // throws out of bounds
        return new DataView(buffer.slice(offset, offset + length))
      },
      release: () => (released = true),
    }
    const from_file = open_ase_frames(ranged, no_warnings)
    const in_memory = open_ase_frames(buffer, no_warnings)
    for (let frame_idx = 0; frame_idx < in_memory.frame_count; frame_idx++) {
      expect(from_file.read(frame_idx)).toStrictEqual(in_memory.read(frame_idx))
      expect(from_file.plot_row_frame(frame_idx)).toStrictEqual(
        in_memory.plot_row_frame(frame_idx),
      )
    }
    // ranged reads only: none as long as the shorter of the two frames
    expect(Math.max(...reads)).toBeLessThan(1340)
    // an analysis batch reads only its atoms' rows, not whole columns
    const batch_bytes = (count: number) => {
      reads.length = 0
      const batch = from_file.read_atoms?.({ frame_idx: 1, start: 0, count })
      expect(batch).toStrictEqual(in_memory.read_atoms?.({ frame_idx: 1, start: 0, count }))
      return reads.reduce((sum, length) => sum + length, 0)
    }
    const n_atoms = from_file.read(1).sites.length
    expect(batch_bytes(1)).toBeLessThan(batch_bytes(n_atoms))
    from_file.release?.()
    expect(released).toBe(true)
    expect(() => from_file.read(0)).toThrow(`ASE trajectory buffer was released`)
  })

  // An MLIP blow-up's frames hold NaN positions to the end of the run: those are dropped at
  // open (keeping the first frame, whose read fails), a mid-run one fails its own read
  it(`skips frames with non-finite positions like the text readers`, async () => {
    const non_finite_buffer = (nan_atoms: number[][]) =>
      make_ase_buffer(
        nan_atoms.map((nan_idx, frame_idx) => (array) => ({
          ...(frame_idx === 0 && {
            pbc: [true, true, true],
            [`numbers.`]: array([2], () => 1),
          }),
          [`positions.`]: array([2, 3], (idx) => (nan_idx.includes(idx) ? Number.NaN : idx)),
          cell: box,
        })),
      )
    const buffer = non_finite_buffer([[], [5], [], [5], [0, 5]])
    const run = await open(buffer, `blowup.traj`)
    expect(run.frame_count).toBe(3)
    expect(run.warnings).toStrictEqual([
      `Skipping ASE frames 4-5 of 5: non-finite positions, as after an MD blow-up`,
    ])
    expect(() => materialize_frame_result(run.read_frame(1))).toThrow(
      `ASE trajectory frame 2 of 5 (byte offset 360): Non-finite position at site 2`,
    )
    const all_non_finite = non_finite_buffer([[0], [0]])
    await expect(open(all_non_finite, `blowup.traj`)).rejects.toThrow(`site 1`)
  })

  it.each([4, 70_000])(
    `analyzes %i atoms in bounded batches using stored momenta and masses`,
    async (n_atoms) => {
      const buffer = make_ase_md_buffer(n_atoms)
      const source = open_ase_frames(buffer, no_warnings)
      onTestFinished(() => source.release?.())
      const run = await open(buffer, `md.traj`)
      assert(source.read_atoms && run.compute_hotspots)
      expect(run.metadata).toMatchObject({ mass_unit: `amu`, velocity_unit: `A/fs` })
      expect(run.atom_masses).toStrictEqual(Array(n_atoms).fill(2))
      const options = {
        frame_idx: 1,
        start: 1,
        count: 3,
        velocity_key: `velocity`,
        mass_source: `recorded`,
        selection_key: `tags`,
      } as const
      const reads = vi.spyOn(DataView.prototype, `getFloat64`)
      const batch = await source.read_atoms(options)
      // Three requested atoms must not scan the rest of a 70k-atom frame.
      expect(reads.mock.calls.length).toBeLessThanOrEqual(3 * 9)
      reads.mockRestore()
      expect(batch).toMatchObject({
        start: 1,
        total_atoms: n_atoms,
        time: 14,
        pbc: [false, false, false],
      })
      const count = Math.min(3, n_atoms - 1)
      expect(batch.positions).toStrictEqual(
        Float64Array.from(
          Array.from({ length: count }, (_, idx) => [(1 + idx) / n_atoms + 1, 1, 1]).flat(),
        ),
      )
      expect(batch.velocities).toStrictEqual(
        Float64Array.from(
          Array.from({ length: count }, () => [2 * FS_IN_ASE_TIME, 0, 0]).flat(),
        ),
      )
      expect(batch.masses).toStrictEqual(new Float64Array(count).fill(2))
      expect(batch.selected).toStrictEqual(
        Uint8Array.from({ length: count }, (_, idx) => (idx + 1) % 2),
      )
      const { energies } = await source.read_atoms({ ...options, energy_key: `energies` })
      expect(energies).toStrictEqual(
        Float64Array.from({ length: count }, (_, idx) => (1 + idx) / 2),
      )
      // Replacing the heat-capacity masses must not change p/m's original isotope masses.
      const standard = await source.read_atoms({ ...options, mass_source: `standard` })
      expect(standard.velocities).toStrictEqual(batch.velocities)
      expect(standard.masses?.[0]).toBe(1.008)
      batch.positions.fill(-1)
      expect((await source.read_atoms(options)).positions[0]).toBe(1 + 1 / n_atoms)
      if (n_atoms > ATOM_BATCH_SIZE) {
        const tail = await source.read_atoms({ frame_idx: 0, start: ATOM_BATCH_SIZE })
        expect(tail.atomic_numbers).toHaveLength(n_atoms - ATOM_BATCH_SIZE)
        expect(tail.positions[0]).toBe(1 + ATOM_BATCH_SIZE / n_atoms)
      }
      const result = await run.compute_hotspots({
        velocity_unit: `A/fs`,
        mass_unit: `amu`,
        mass_source: `recorded`,
        bins: 1,
      })
      expect(result.frames).toBe(2)
      expect(result.weighting).toBe(`recorded time`)
      expect(result.time_weight).toBe(4)
      const expected = (2.5 * FS_IN_ASE_TIME ** 2 * 1e10 * AMU_KG) / ELEMENTARY_CHARGE_C
      expect(Math.abs(hotspot_mean(result, `energy`) - expected)).toBeLessThan(
        expected * 2e-12,
      )
      expect(() => source.read_atoms?.({ ...options, velocity_key: `missing` })).toThrow(
        /Unknown ASE velocity property/,
      )
      expect(() =>
        source.read_atoms?.({ frame_idx: 0, energy_key: `kinetic_energy` }),
      ).toThrow(/frame totals cannot locate hotspots/)
      expect(() => source.read_atoms?.({ ...options, selection_key: `absent` })).toThrow(
        /no atom selection property/,
      )
      const controller = new AbortController()
      controller.abort(new Error(`cancel analysis`))
      expect(() => source.read_atoms?.(options, controller.signal)).toThrow(`cancel analysis`)
      run.dispose()
      await expect(run.compute_hotspots({})).rejects.toThrow(/disposed/)
      source.release?.()
      expect(() => source.read_atoms?.(options)).toThrow(/released/)
    },
  )

  it(`uses ASE's elemental mass convention when no isotope masses are stored`, async () => {
    const source = open_ase_frames(make_ase_md_buffer(2, false), no_warnings)
    onTestFinished(() => source.release?.())
    expect(source.atom_masses).toBeUndefined()
    const batch = await source.read_atoms?.({
      frame_idx: 1,
      mass_source: `standard`,
      velocity_key: `velocity`,
    })
    expect(batch?.masses).toStrictEqual(Float64Array.of(1.008, 1.008))
    expect(batch?.velocities?.[0]).toBe((4 / 1.008) * FS_IN_ASE_TIME)
    // frames keep the raw momenta next to the derived velocity, so an extXYZ export writes
    // ASE's own momenta column (minus the velocity reimport derives from it)
    const [, frame] = await frames_of(await open(make_ase_md_buffer(2, false), `md.traj`))
    expect(frame.structure.sites[0].properties).toMatchObject({
      momentum: [4, 0, 0],
      velocity: [(4 / 1.008) * FS_IN_ASE_TIME, 0, 0],
    })
    const exported = trajectory_frame_to_extxyz_str(frame)
    expect(exported).toContain(`Properties=species:S:1:pos:R:3:momenta:R:3:energies:R:1 `)
    expect(exported.split(`\n`)[2].split(/\s+/).slice(-4).map(Number)).toStrictEqual([
      4, 0, 0, 0,
    ])
    // recorded masses go out as ASE's `masses`, so the momenta reimport to the same velocity
    const [, recorded] = await frames_of(await open(make_ase_md_buffer(2), `md.traj`))
    const [site] = recorded.structure.sites
    expect(site.properties).toMatchObject({ mass: 2, velocity: [2 * FS_IN_ASE_TIME, 0, 0] })
    const with_masses = trajectory_frame_to_extxyz_str(recorded)
    expect(with_masses).toMatch(/:masses:R:1[: ]/)
    expect(with_masses).not.toContain(`velocity:R:3`)
    const [reparsed] = parse_xyz_trajectory(with_masses, create_warning_collector()).frames
    expect(reparsed.structure.sites[0].properties?.velocity).toStrictEqual(
      site.properties?.velocity,
    )
  })
  // Result keys lose their ULM trailing dot; malformed ndarray descriptors are skipped
  // without dropping the scalar results next to them
  // oxfmt-ignore
  it.each([
    [{ [`dipole.`]: { ndarray: [[3], `float64`, 0] }, [`polarizability.`]: { ndarray: [[3, 3], `float64`, 0] } },
      { dipole: [1, 2, 3], polarizability: [[1, 0, 0], [0, 2, 0], [0, 0, 3]] }],
    [{ energy: -1.25, [`dipole.`]: { ndarray: [`not-a-shape`, `float64`, 0] } }, { energy: -1.25 }],
  ])(`ase_calculator_data reads %j`, (calculator, expected) => {
    const read_ndarray = ({ ndarray }: { ndarray: unknown[] }) => {
      if (!Array.isArray(ndarray[0])) throw new TypeError(`malformed descriptors must not be read`)
      return ndarray[0].length === 1 ? [[1, 2, 3]] : [[1, 0, 0], [0, 2, 0], [0, 0, 3]]
    }
    expect(ase_calculator_data({ [`calculator.`]: calculator }, read_ndarray)).toStrictEqual(expected)
  })

  // ASE always writes the calculator as a nested ULM item, so its key carries a trailing
  // dot; `forces.`/`magmoms.` are ndarray pointers that must not leak into metadata
  it(`reads dotted calculator keys without leaking ndarray pointers`, async () => {
    const run = await open(read_binary_test_file(`ase-LiMnO2-chgnet-relax.traj`), `relax.traj`)
    for (const frame of await frames_of(run)) {
      expect(JSON.stringify(frame.metadata)).not.toMatch(/ndarray/)
      const stress = frame.metadata?.stress as number[][]
      expect(stress.map((row) => row.length)).toStrictEqual([3, 3, 3])
    }
  })

  // oxfmt-ignore
  it.each<[string, (view: DataView, offset: number) => void]>([
    [`JSON`, (view, offset) => { new Uint8Array(view.buffer, offset + 8, 4).fill(0xff) }],
    [`negative length`, (view, offset) => view.setBigInt64(offset, -1n, true)],
    [`oversized header`, (view, offset) => view.setBigInt64(offset, 50n * 1024n ** 2n + 1n, true)],
    [`truncated header`, (view, offset) => view.setBigInt64(offset, BigInt(view.byteLength), true)],
  ])(
    `names the frame and byte offset of corrupt %s in playback and analysis`,
    async (_corruption, corrupt) => {
      const buffer = read_binary_test_file(`ase-LiMnO2-chgnet-relax.traj`).slice(0)
      const view = new DataView(buffer)
      const { offsets_pos } = read_ase_header(view)
      const frame_1_offset = Number(view.getBigInt64(offsets_pos + 8, true))
      corrupt(view, frame_1_offset)
      const error = new RegExp(
        `^ASE trajectory frame 2 of 2 \\(byte offset ${frame_1_offset}\\): `,
      )

      const indexed = await open(buffer, `corrupt.traj`, { index_above_bytes: 0 })
      expect(indexed.frame_count).toBe(2)
      expect((await materialize_frame_result(indexed.read_frame(0))).step).toBe(0)
      expect(() => materialize_frame_result(indexed.read_frame(1))).toThrow(error)
      assert(indexed.compute_hotspots)
      await expect(indexed.compute_hotspots({ start_frame: 1, end_frame: 2, velocity_unit: `A/fs`, mass_unit: `amu` })).rejects.toThrow(error)
      expect(() => materialize_frame_result(indexed.read_frame(2))).toThrow(RangeError)
      await indexed.properties.done
      expect(indexed.properties.rows.map(({ frame_number }) => frame_number)).toStrictEqual([0])
      expect(indexed.warnings).toStrictEqual([
        expect.stringMatching(/^Skipping plot data of frame 2/),
      ])
    },
  )
})

// === JSON (pymatgen Trajectory, frame arrays, single structures) ===

describe(`JSON`, () => {
  // oxfmt-ignore
  const cubic = (len: number) => [[len, 0, 0], [0, len, 0], [0, 0, len]]
  const pymatgen = (fields: Record<string, unknown>) =>
    JSON.stringify({
      '@class': `Trajectory`,
      species: [{ element: `H` }],
      coords: [[[0.5, 0.5, 0.5]], [[0.5, 0.5, 0.5]]],
      lattice: cubic(10),
      ...fields,
    })
  // What MontyEncoder writes for pymatgen objects
  const numpy = (data: unknown) => ({ '@module': `numpy`, '@class': `array`, data })

  // malformed fields are present-but-wrong-shape so they pass the routing gate, then hit
  // the shape validation -> clear error instead of a cryptic `.map` throw
  // oxfmt-ignore
  it.each<[string, Record<string, unknown>, RegExp | string]>([
    [`species object`, { species: { element: `Si` } }, /species/],
    [`null element`, { species: [{ element: null }] }, /species/],
    [`blank element`, { species: [{ element: `  ` }] }, /species/],
    [`unknown element string`, { species: [`Xx`] }, /species/],
    [`unknown element object`, { species: [{ element: `Xx` }] }, /species/],
    [`coords object`, { coords: { a: 1 } }, /coords/],
    [`2x3 lattice`, { lattice: cubic(1).slice(0, 2) }, /Expected 3x3 matrix/],
    [`3x2 lattice`, { lattice: [[1, 0], [0, 1], [0, 0]] }, /lattice matrix row 1: expected 3 coordinates, got 2/],
    [`string lattice`, { lattice: `not a matrix` }, /Expected 3x3 matrix/],
    [`lattice stack of the wrong length`, { lattice: [cubic(1)], constant_lattice: false }, `'lattice' holds 1 matrices for 2 frames`],
    [`frame with the wrong site count`, { coords: [[[0, 0, 0]], [[0, 0, 0], [1, 1, 1]]] }, `coords[1] has 2 sites, expected 1`],
    [`non-finite coordinate`, { coords: [[[0, 0, 0]], [[0, null, 0]]] }, `coords[1][0] is not a finite 3-vector`],
  ])(`throws a clear error on malformed pymatgen %s`, async (_label, fields, error) => {
    await expect(open(pymatgen(fields), `test.json`)).rejects.toThrow(error)
  })

  // pymatgen stores no stress unit (VASP kB, compression positive; CHGNet GPa), so a GPa
  // pressure or stress curve derived from it would be a guess
  it(`applies per-frame lattices, site properties, raw stress and the femtosecond time step`, async () => {
    // oxfmt-ignore
    const stress = [[-1, 0, 0], [0, -2, 0], [0, 0, -3]]
    const run = await open(
      pymatgen({
        lattice: [cubic(4), cubic(8)],
        constant_lattice: false,
        site_properties: [{ magmom: [1] }, { magmom: [2] }],
        // MontyEncoder's numpy array and a plain list
        frame_properties: [
          { energy: -1, stress: numpy(stress) },
          { energy: -2, stress },
        ],
        time_step: 2,
      }),
      `variable-cell.json`,
    )
    expect(run.provenance.format).toBe(`pymatgen-json`)
    const frames = await frames_of(run)
    // oxfmt-ignore
    expect(frames.map((frame) => frame.structure.sites[0].xyz)).toStrictEqual([[2, 2, 2], [4, 4, 4]])
    // oxfmt-ignore
    expect(frames.map((frame) => frame.structure.sites[0].properties)).toStrictEqual([{ magmom: 1 }, { magmom: 2 }])
    // plot rows copy every numeric metadata scalar, so none here means no curve either
    expect(frames.map(({ metadata }) => metadata)).toStrictEqual([
      { energy: -1, stress, volume: 64 },
      { energy: -2, stress, volume: 512 },
    ])
    expect(run.time_step).toStrictEqual({ value: 2, unit: `fs` })
  })

  // oxfmt-ignore
  it.each([
    // coords_are_displacement: positions[i] = base_positions + cumsum(coords[0..i])
    [`displacements from base_positions`, { coords: [[[0.1, 0, 0]], [[0.1, 0, 0]]], coords_are_displacement: true, base_positions: [[0.5, 0.5, 0.5]] },
      [[6, 5, 5], [7, 5, 5]]],
    // Trajectory.to_displacements(): base_positions is a numpy array
    [`numpy base_positions`, { coords: [[[0.1, 0, 0]], [[0.1, 0, 0]]], coords_are_displacement: true, base_positions: numpy([[0.5, 0.5, 0.5]]) },
      [[6, 5, 5], [7, 5, 5]]],
    // Trajectory(lattice, species=["H"], coords): species serialize as plain strings
    [`string species`, { species: [`H`] }, [[5, 5, 5], [5, 5, 5]]],
    // Trajectory.from_molecules(): no lattice, Cartesian coords
    [`a molecule trajectory`, { lattice: null, coords: [[[0.5, 0, 0]], [[0.7, 0, 0]]] }, [[0.5, 0, 0], [0.7, 0, 0]]],
  ])(`reads %s`, async (_label, fields, expected_xyz) => {
    const run = await open(pymatgen(fields), `test.json`)
    expect(run.time_step).toBeUndefined()
    const frames = await frames_of(run)
    expect(frames.map((frame) => frame.structure.sites[0].xyz)).toStrictEqual(expected_xyz)
    const periodic = (fields as { lattice?: unknown }).lattice !== null
    expect(frames.every(({ structure }) => `lattice` in structure === periodic)).toBe(true)
  })

  // Trajectory.from_structures of an oxidation-decorated structure: MontyEncoder writes
  // Species/Element dicts, whose decoration must reach every frame like structure JSON does
  it(`keeps decorated species in every frame and through structure JSON export`, async () => {
    const monty = (cls: string, fields: Record<string, unknown>) => ({
      '@module': `pymatgen.core.periodic_table`,
      '@class': cls,
      ...fields,
    })
    // oxfmt-ignore
    const coords = [[[0, 0, 0], [0.5, 0.5, 0.5]], [[0.1, 0, 0], [0.5, 0.5, 0.5]]]
    const run = await open(
      pymatgen({
        species: [
          monty(`Species`, { element: `Fe`, oxidation_state: 3, spin: null }),
          monty(`Element`, { element: `O` }),
        ],
        coords,
      }),
      `decorated.json`,
    )
    const frames = await frames_of(run)
    const expected = [
      [{ element: `Fe`, oxidation_state: 3, occu: 1, spin: null }],
      [{ element: `O`, occu: 1 }],
    ]
    for (const { structure } of frames)
      expect(structure.sites.map((site) => site.species)).toStrictEqual(expected)
    // parsed frames share species; the run hands each read its own copy
    expect(frames[0].structure.sites[0].species).not.toBe(frames[1].structure.sites[0].species)
    const reread = structure_from_json(JSON.parse(structure_to_json_str(frames[1].structure)))
    // oxfmt-ignore
    expect(reread.sites.map(({ species }) => species[0].oxidation_state)).toStrictEqual([3, undefined])
  })

  // Forces go onto the sites; unusable ones are dropped from that frame alone, with a warning
  // naming the frame and the mismatch (same rule and wording as vaspout.h5)
  // oxfmt-ignore
  it.each([
    [`numpy`, numpy([[0.3, 0, 0]]), [[0.3, 0, 0], [0, 0, 0]], `expected 1 finite 3-vectors, got 2`],
    [`plain list`, [[0.3, 0, 0]], [[0.3, 0]], `entry 0 of 1 is [0.3,0], not a finite 3-vector`],
  ])(
    `reads %s frame forces onto the sites, ignoring bad ones`,
    async (_label, forces, bad_forces, reason) => {
      const run = await open(
        pymatgen({ frame_properties: [{ forces }, { forces: bad_forces }] }),
        `f.json`,
      )
      const [good, bad] = await frames_of(run)
      expect(good.structure.sites[0].properties.force).toStrictEqual([0.3, 0, 0])
      expect(good.metadata).toMatchObject({ force_max: 0.3 })
      for (const { metadata } of [good, bad]) expect(metadata).not.toHaveProperty(`forces`)
      expect(bad.metadata).not.toHaveProperty(`force_max`)
      expect(bad.structure.sites[0].properties).not.toHaveProperty(`force`)
      expect(run.warnings).toStrictEqual([`Ignoring pymatgen forces of frame 2: ${reason}`])
    },
  )

  // pymatgen's default verbosity writes matrix + pbc only; older dumps have no pbc at all.
  // Frames are promoted like single JSON structures (lattice params, pbc, abc+xyz) but are
  // NOT wrapped: other trajectory readers keep coordinates as written, and MSD/VACF unwrap
  // by minimum image from them.
  it.each([
    [`array`, (structure: unknown) => [{ structure, step: 7 }], 7],
    [`{ frames }`, (structure: unknown) => ({ frames: [{ structure, step: 7 }] }), 7],
    [`stepless { frames }`, (structure: unknown) => ({ frames: [{ structure }] }), 0],
    [`single structure`, (structure: unknown) => structure, 0],
  ])(
    `parses the %s shape as format json with rebuilt lattices`,
    async (_label, wrap_frame, step) => {
      // oxfmt-ignore
      const raw_structure = { lattice: { matrix: cubic(4) }, sites: [
        { species: [{ element: `Na`, occu: 1 }], abc: [1.25, 0, 0], label: `Na`, properties: {} },
        { species: [{ element: `Cl`, occu: 1 }], xyz: [2, 2, 2], label: `Cl`, properties: {} },
      ] }
      const run = await open(JSON.stringify(wrap_frame(raw_structure)), `test.json`)
      expect(run.provenance.format).toBe(`json`)
      expect(await steps_of(run)).toStrictEqual([step])
      const { structure } = run.preview
      // oxfmt-ignore
      expect(lattice_of(run.preview)).toStrictEqual({
        matrix: cubic(4), a: 4, b: 4, c: 4, alpha: 90, beta: 90, gamma: 90, volume: 64, pbc: [true, true, true],
      })
      // derived coordinates filled in, written ones kept unwrapped
      expect(structure.sites[0].abc).toStrictEqual([1.25, 0, 0])
      expect(structure.sites[0].xyz).toStrictEqual([5, 0, 0])
      expect(structure.sites[1].abc).toStrictEqual([0.5, 0.5, 0.5])
      expect(structure.sites[1].xyz).toStrictEqual([2, 2, 2])
    },
  )

  // an ASE JSON database opens one frame per row, its index the step (a `step` key-value pair,
  // numeric or not, stays metadata), with forces on the sites and the force stats derived
  it(`reads an ASE JSON database as one frame per row`, async () => {
    const row = (energy: number, step?: number | string) => ({
      cell: cubic(4),
      numbers: [29],
      pbc: [true, true, true],
      positions: [[0, 0, 0]],
      energy,
      forces: [[0.3, 0, 0.4]],
      ...(step !== undefined && { key_value_pairs: { step, temperature: 300 } }),
    })
    const db = { 1: row(-1, 10), 2: row(-2, `final`), ids: [1, 2], nextid: 3 }
    const runs_of = async (value: object) => [
      await open(JSON.stringify(value), `cu.json`),
      trajectory_from_json(value),
    ]
    for (const run of await runs_of(db)) {
      expect(run.provenance.format).toBe(`ase-json`)
      const frames = await frames_of(run)
      expect(frames.map(({ step, metadata }) => [step, metadata?.energy])).toStrictEqual([
        [0, -1],
        [1, -2],
      ])
      expect(frames.map(({ metadata }) => metadata?.step)).toStrictEqual([10, `final`])
      expect(frames[0].metadata).toMatchObject({ temperature: 300 })
      expect(frames[1].structure.sites[0].properties.force).toStrictEqual([0.3, 0, 0.4])
      expect(frames[1].metadata?.force_max).toBeCloseTo(0.5, 12)
      expect(lattice_of(frames[1]).volume).toBeCloseTo(64, 12)
    }
    // a one-row database is a one-frame run
    for (const run of await runs_of({ 1: row(-3), ids: [1], nextid: 2 })) {
      expect(run.provenance.format).toBe(`ase-json`)
      const frames = await frames_of(run)
      expect(frames.map(({ step, metadata }) => [step, metadata?.energy])).toStrictEqual([
        [0, -3],
      ])
    }
  })

  // oxfmt-ignore
  it.each([
    [null, /Invalid data format/],
    [{}, /Unrecognized trajectory format/],
    [[], /at least one frame/],
    [{ frames: [{ step: 0 }] }, /Invalid structure in trajectory frame 1/],
    [{ sites: [] }, /Invalid structure in single structure/],
    [{ frames: [
      { sites: [{ species: [`H`], xyz: [0, 0, 0] }] },
      { sites: [{ species: [`H`], xyz: [Number.NaN, 0, 0], abc: [0, 0, 0] }] },
    ] }, `Invalid structure in trajectory frame 2: JSON site 1 xyz must contain 3 finite numbers`],
  ])(`trajectory_from_json rejects %j`, (value, error) => {
    expect(() => trajectory_from_json(value)).toThrow(error)
  })
})

describe(`unsupported format messages`, () => {
  // oxfmt-ignore
  it.each([
    [`test.nc`, ``, `NetCDF`],
    [`test.dcd`, ``, `DCD`],
    [`run.NC.gz`, ``, `NetCDF`],
    [`test.lammpstrj.bz2`, ``, `BZ2 decompression is not supported`],
    [`trajectory.xyz.xz`, ``, `XZ decompression is not supported`],
    [`movie.xyz.Z`, ``, `LZW decompression is not supported`],
    [`data.json.zip`, ``, null], // single-file ZIPs inflate in the browser
    [`unknown.bin`, String.fromCharCode(0, 1, 2, 3), `Binary format not supported`],
    [`md.dump`, `ITEM: TIMESTEP\n0\n`, null],
    [`test.xyz`, ``, null],
    [`XDATCAR`, ``, null],
    [`test.traj`, ``, null],
  ])(`get_unsupported_format_message(%s) → %s`, (filename, content, expected) => {
    const message = get_unsupported_format_message(filename, content)
    if (expected === null) expect(message).toBeNull()
    else expect(message).toContain(expected)
  })
})

// === HDF5 slice budgets (h5-utils) ===

describe(`HDF5 slice budgets`, () => {
  // An h5wasm dataset stub: `size` bytes per value, `slice` serving hyperslab reads
  const fake_dataset = (
    shape: number[],
    slice: DatasetReader['slice'],
    size = 8,
  ): DatasetReader => ({ metadata: { chunks: null, size }, shape, slice })
  // oxfmt-ignore
  it.each([
    [`finite`, 12n, 12], [`unsafe`, 2n ** 60n, null], [`overflowing`, 10n ** 400n, null], [`multi-value`, [1, 2], null],
  ])(`validates %s scalar input without admitting lossy numbers`, (_label, value, expected) => {
    expect(to_scalar_number(value)).toBe(expected)
  })

  it(`reads h5py booleans as 0/1 and rejects inexact BigInt arrays`, () => {
    expect(to_number_array([[true, true, false]], true)).toStrictEqual([1, 1, 0])
    expect(to_number_array(false, true)).toStrictEqual([0])
    expect(to_number_array([1n, 2n])).toStrictEqual([1, 2])
    expect(to_number_array([2n ** 60n])).toBeNull()
  })

  it.each([NaN, Infinity, -Infinity])(`rejects Float64 channel value %s`, (invalid) => {
    const dataset = fake_dataset([3], () => Float64Array.of(-0, 1, invalid))
    expect(() => read_numeric_buffer(dataset, `/velocity`, [[]])).toThrow(
      `HDF5 dataset /velocity hyperslab must contain finite numbers`,
    )
  })

  // The widest per-frame dataset bounds a shared slice
  it.each([[[1]], [[3]], [[9]], [[3000]], [[3, 1, 9]]])(
    `caps a frame slice over %j values/frame at 8 MiB of logical Float64 output`,
    (values_per_frame) => {
      const frame_count = hdf5_frames_per_slice(...values_per_frame)
      const widest = Math.max(...values_per_frame) * Float64Array.BYTES_PER_ELEMENT
      expect(frame_count * widest).toBeLessThanOrEqual(HDF5_MAX_LOGICAL_SLICE_BYTES)
      expect((frame_count + 1) * widest).toBeGreaterThan(HDF5_MAX_LOGICAL_SLICE_BYTES)
    },
  )

  it(`rejects one sample or one hyperslab above the logical limit before reading`, () => {
    const too_many = HDF5_MAX_LOGICAL_SLICE_BYTES / Float64Array.BYTES_PER_ELEMENT + 1
    expect(() => hdf5_frames_per_slice(too_many)).toThrow(
      `above the ${HDF5_MAX_LOGICAL_SLICE_BYTES}-byte application slice limit`,
    )
    const slice = vi.fn()
    const shape = [too_many]
    const dataset = fake_dataset(shape, slice)
    expect(() => read_numeric_hyperslab(dataset, `/large`, [[]])).toThrow(
      `above the ${HDF5_MAX_LOGICAL_SLICE_BYTES}-byte application limit`,
    )
    shape[0] = HDF5_MAX_WHOLE_DATASET_BYTES / 8 + 1
    expect(() => read_numeric_buffer(dataset, `/large`, [[]])).toThrow(
      `above the ${HDF5_MAX_WHOLE_DATASET_BYTES}-byte application limit`,
    )
    expect(slice).not.toHaveBeenCalled()
    // an undecoded 2-byte [n_atoms] masses used to yield 2*n_atoms plausible byte values
    const undecoded = fake_dataset([4], () => new Uint8Array(8), 2)
    expect(() => read_numeric_hyperslab(undecoded, `/masses`, [[]])).toThrow(
      `HDF5 dataset /masses hyperslab returned 8 values, expected 4`,
    )
    // and an overlong step axis is rejected before a hyperslab read could truncate it
    expect(() =>
      read_numeric_1d(fake_dataset([3], vi.fn()), `/steps/positions`, 2, `TorchSim HDF5`),
    ).toThrow(`TorchSim HDF5 dataset /steps/positions has shape [3], expected [2]`)
  })

  // A whole-dataset read has no frame axis to slice along, so it gets its own, much larger
  // budget: the 8 MiB hyperslab cap was sized for one frame and rejected ordinary AIMD runs
  it.each([
    [[2000, 200, 3], true], // 9.6 MB — a 200-atom, 2000-step vaspout.h5
    [[200_000, 2000, 3], false], // 9.6 GB — no browser tab survives this
  ])(`bounds a whole-dataset read of shape %j at 128 MiB (allowed: %s)`, (shape, allowed) => {
    const to_array = vi.fn(() => [])
    const dataset = { shape, to_array, slice: vi.fn() } as unknown as H5Dataset
    const h5_file = { get: () => dataset } as unknown as H5File
    const read = () => read_dataset(h5_file, `/ion_dynamics/position_ions`, `vaspout.h5`)
    if (allowed) expect(read()).toStrictEqual([])
    else {
      expect(read).toThrow(`above the ${HDF5_MAX_WHOLE_DATASET_BYTES}-byte application limit`)
      expect(to_array).not.toHaveBeenCalled() // the guard runs before the read
    }
  })

  it(`copies large axis chunks and sampled hyperslabs without spreading into the call stack`, () => {
    const entry_count = 130_000
    const axis = fake_dataset([entry_count], () =>
      Float64Array.from({ length: entry_count }, (_unused, idx) => idx),
    )
    const values = read_numeric_1d(axis, `/steps/positions`, entry_count, `HDF5`)
    expect(values).toHaveLength(entry_count)
    expect(values.at(-1)).toBe(entry_count - 1)

    const samples = fake_dataset([3, 2], () => Float64Array.from([1, 2, 3, 4, 5, 6]))
    expect(read_numeric_samples(samples, `/direct-copy`, 3, 2)).toStrictEqual(
      Float64Array.from([1, 2, 3, 4, 5, 6]),
    )
    for (const width of [1, 3])
      expect(() => read_numeric_samples(samples, `/wrong-width`, 3, width)).toThrow(
        `HDF5 dataset /wrong-width returned 6 values for ${3 * width} requested entries`,
      )
  })

  it.each([1, 3])(`splits oversized numeric samples with stride %i`, (stride) => {
    const sample_size = HDF5_MAX_LOGICAL_SLICE_BYTES / 8 + 3
    // h5wasm reads a missing or null bound as the whole axis
    const bounds = (range: Parameters<DatasetReader['slice']>[0][number] = []) =>
      range.map((bound) => bound ?? undefined)
    const slice = vi.fn<DatasetReader['slice']>((ranges) => {
      const [start = 0, end = 5, sample_stride = 1] = bounds(ranges[0])
      const [column_start = 0, column_end = sample_size, column_stride = 1] = bounds(ranges[1])
      const columns = Math.ceil((column_end - column_start) / column_stride)
      const length = Math.ceil((end - start) / sample_stride) * columns
      expect(length * 8).toBeLessThanOrEqual(HDF5_MAX_LOGICAL_SLICE_BYTES)
      return Float64Array.from(
        { length },
        (_unused, idx) =>
          (start + Math.floor(idx / columns) * sample_stride) * sample_size +
          column_start +
          (idx % columns) * column_stride,
      )
    })
    const dataset = fake_dataset([5, sample_size], slice)
    const values = read_numeric_samples(
      dataset,
      `/large-samples`,
      5,
      sample_size,
      stride,
      undefined,
      1,
      5,
    )
    for (let idx = 0; idx < values.length; idx++) {
      const frame_idx = 1 + Math.floor(idx / sample_size) * stride
      if (values[idx] !== frame_idx * sample_size + (idx % sample_size))
        throw new Error(`Sample value changed at ${idx}`)
    }
    expect(values).toHaveLength(Math.ceil(4 / stride) * sample_size)
    assert.deepStrictEqual(
      read_numeric_buffer(dataset, `/large-samples`, [[1, 2]]),
      values.subarray(0, sample_size),
    )
  })

  it(`fills response arrays with capped hyperslabs`, () => {
    const sample_size = 3
    const sample_count = hdf5_frames_per_slice(sample_size) + 1
    const slice = vi.fn((ranges: [number, number, number][]) => {
      const [start, end, stride] = ranges[0]
      const count = Math.ceil((end - start) / stride)
      return Float64Array.from(
        { length: count * sample_size },
        (_unused, value_idx) => start + Math.floor(value_idx / sample_size) * stride,
      )
    })
    const dataset = fake_dataset([sample_count, sample_size], slice)
    const values = read_numeric_samples(dataset, `/dipole`, sample_count, sample_size)
    expect(slice).toHaveBeenCalledTimes(2)
    expect(values).toHaveLength(sample_count * sample_size)
    expect(values.at(-1)).toBe(sample_count - 1)
  })
})

// === HDF5 (synthetic TorchSim / Reference MD files) ===

describe(`HDF5`, () => {
  const two_gold_atoms = [79, 79]
  const frame_positions = [0, 0, 0, 1, 1, 1]
  const zero_positions = [0, 0, 0, 0, 0, 0]
  const cubic_cell = [10, 0, 0, 0, 10, 0, 0, 0, 10]
  const zero_cell = Array(9).fill(0)
  // oxfmt-ignore
  const cell_21 = [[21, 0, 0], [0, 10, 0], [0, 0, 10]]
  const REPLICA_1 = `/molecules/h2o/replicas/1`
  const site_like = (xyz: number[], element: ElementSymbol) => ({
    xyz,
    species: [{ element }],
  })
  const open_replica = async (n_frames: number, hdf5_group_path = REPLICA_1) =>
    open(await make_reference_md_h5_buffer([100, 101], n_frames), `reference-md.h5`, {
      hdf5_group_path,
    })
  // Reference MD replica 1: atom 0 drifts +0.5 A/frame along x, atom 1 +1 A/frame along y
  const replica_xyz = (frame_idx: number) => [
    [5 + frame_idx * 0.5, 0, 0],
    [5, 1 + frame_idx, 0],
  ]
  // One H atom walking along x under /data, one frame per entry of `steps`
  const h_walk_h5 = (
    prefix: string,
    steps: number[],
    extra: (data: H5Group, steps_group: H5Group) => void = () => {},
  ) =>
    h5_bytes(prefix, (file) => {
      const data = file.create_group(`data`)
      create_dataset(
        data,
        `positions`,
        flat_frames(steps.length, (frame_idx) => [frame_idx, 0, 0]),
        [steps.length, 1, 3],
      )
      create_dataset(data, `atomic_numbers`, [1], [1])
      const steps_group = file.create_group(`steps`)
      create_dataset(steps_group, `positions`, steps, [steps.length])
      extra(data, steps_group)
    })
  // Two gold atoms, two written frames and a zero-filled third (an interrupted writer)
  const torn_data_h5 = (
    prefix: string,
    extra: (data: H5Group, steps_group: H5Group) => void,
    dynamic_topology = true,
  ) =>
    h5_bytes(prefix, (file) => {
      const data = file.create_group(`data`)
      create_dataset(
        data,
        `positions`,
        [...frame_positions, ...frame_positions, ...zero_positions],
        [3, 2, 3],
      )
      create_dataset(
        data,
        `atomic_numbers`,
        dynamic_topology ? [...two_gold_atoms, ...two_gold_atoms, 0, 0] : two_gold_atoms,
        dynamic_topology ? [3, 2] : [2],
      )
      extra(data, file.create_group(`steps`))
    })

  const cube = (edge: number) => [edge, 0, 0, 0, edge, 0, 0, 0, edge]
  // TorchSim writes an all-zero cell with pbc=false for non-periodic states (molecules): it
  // must not become a lattice (downstream inverts it and hits a singular matrix). A real cell
  // keeps its lattice whether periodic or decorative, per frame when the cell is dynamic.
  // oxfmt-ignore
  it.each([
    { label: `all-zero dynamic cell, pbc=false`, cells: [cube(0), cube(0)], pbc: [0, 0, 0],
      edges: [undefined, undefined] },
    { label: `static cubic cell, pbc=true`, cells: [cube(3.4)], pbc: [1, 1, 1], edges: [3.4] },
    { label: `growing decorative cell, pbc=false`, cells: [cube(3.4), cube(3.6)], pbc: [0, 0, 0], edges: [3.4, 3.6] },
  ])(`TorchSim $label → per-frame lattice edges $edges`, async ({ cells, pbc, edges }) => {
    const n_frames = cells.length
    const buffer = await h5_bytes(`torch-sim-cell`, (file) => {
      const data = file.create_group(`data`)
      const steps = file.create_group(`steps`)
      const frame_steps = Array.from({ length: n_frames }, (_unused, idx) => idx)
      create_dataset(
        data,
        `positions`,
        flat_frames(n_frames, () => [0, 0, 0, 1.4, 1.4, 1.4]),
        [n_frames, 2, 3],
      )
      create_dataset(data, `atomic_numbers`, [6, 6], [2])
      create_dataset(data, `cell`, cells.flat(), [n_frames, 3, 3])
      create_dataset(data, `pbc`, pbc, [3])
      create_dataset(steps, `positions`, frame_steps, [n_frames])
      create_dataset(steps, `cell`, frame_steps, [n_frames])
    })
    const run = await open(buffer, `torch-sim.h5`)
    expect(run.frame_count).toBe(n_frames)
    const window = await collect(run, { start_frame: n_frames - 1 })
    expect(window.n_frames).toBe(1)
    expect(window.lattice_matrices?.[0]?.[0][0]).toBe(cells.at(-1)?.[0])
    for (const [frame_idx, edge] of edges.entries()) {
      const { structure } = await materialize_frame_result(run.read_frame(frame_idx))
      expect(`lattice` in structure ? structure.lattice.matrix[0][0] : undefined).toBe(edge)
      expect(structure.sites[1].xyz).toStrictEqual([1.4, 1.4, 1.4])
    }
  })

  it(`reads full TorchSim frames larger than one native slice without losing atoms`, async () => {
    const n_atoms = Math.floor(HDF5_MAX_LOGICAL_SLICE_BYTES / 24) + 1
    const values = Float64Array.from({ length: n_atoms * 6 }, (_unused, idx) => idx / 8)
    const content = await h5_bytes(`large-numeric-frame`, (file) => {
      const data = file.create_group(`data`)
      const steps = file.create_group(`steps`)
      for (const name of [`positions`, `velocities`])
        data.create_dataset({ name, data: values, shape: [2, n_atoms, 3] })
      for (const name of [`positions`, `velocities`]) create_dataset(steps, name, [0, 1], [2])
      data.create_dataset({
        name: `atomic_numbers`,
        data: new Uint8Array(n_atoms).fill(14),
        shape: [n_atoms],
      })
    })
    const run = await open(content, `large-numeric-frame.h5`)
    const frame = await run.read_frame(1)
    expect(frame.sites).toHaveLength(n_atoms)
    expect(frame.vector_keys).toStrictEqual([`velocity`])
    for (let atom_idx = 0; atom_idx < n_atoms; atom_idx++)
      for (let axis = 0; axis < 3; axis++) {
        const expected = values[n_atoms * 3 + atom_idx * 3 + axis]
        if (
          frame.coordinates[atom_idx * 9 + axis] !== expected ||
          frame.coordinates[atom_idx * 9 + 6 + axis] !== expected
        )
          throw new Error(`Atom ${atom_idx} axis ${axis} changed`)
      }
  })

  // a streamed run sliced this frameless dataset's atom axis as frames: 3 values in all
  it(`collects a single-frame [n_atoms, 3] TorchSim file past one atom batch`, async () => {
    const n_atoms = ATOM_BATCH_SIZE + 1
    const positions = Array.from({ length: n_atoms * 3 }, (_unused, idx) => idx / 8)
    const content = await h5_bytes(`single-frame-large`, (file) => {
      create_dataset(file, `positions`, positions, [n_atoms, 3])
      create_dataset(file, `atomic_numbers`, Array(n_atoms).fill(14), [n_atoms])
    })
    const collected = await collect(await open(content, `single-frame-large.h5`))
    expect(collected.positions).toStrictEqual(Float64Array.from(positions))
  })

  // The reads run synchronously (8 MB slices), each reporting, instead of one 0% for the whole
  // stream (2.6 s for 192 MB of positions). Reference MD reads every frame once whatever the
  // stride, and serves velocities from that read: a strided budget estimate as the total stopped
  // its progress near 70%.
  it.each([
    [
      `TorchSim positions`,
      () => {
        const [n_frames, n_atoms] = [600, 1200] // 2.16M values: three 8 MB slices as float64
        return h5_bytes(`progress`, (file) => {
          const data = Float32Array.from(
            { length: n_frames * n_atoms * 3 },
            (_, idx) => idx % 7,
          )
          file.create_dataset({ name: `positions`, data, shape: [n_frames, n_atoms, 3] })
          create_dataset(file, `atomic_numbers`, Array(n_atoms).fill(14), [n_atoms])
        })
      },
      {},
      {},
      3,
    ],
    [
      `Reference MD velocities, stride 2`,
      () => make_reference_md_h5_buffer([100, 101], 12),
      { hdf5_group_path: `/molecules/h2o/replicas/1` },
      { frame_stride: 2, vector_keys: [`velocity`] },
      2,
    ],
  ])(
    `reports collect_positions progress per HDF5 read: %s`,
    async (_name, make, open_options, options, min_reports) => {
      const content = await make()
      const percents: number[] = []
      await collect(await open(content, `progress.h5`, open_options), {
        ...options,
        on_progress: ({ current, stage }) => {
          expect(stage).toBe(`Reading HDF5 datasets`)
          percents.push(current)
        },
      })
      expect(percents[0]).toBe(0)
      expect(percents.length).toBeGreaterThanOrEqual(min_reports)
      expect(percents.every((pct, idx) => idx === 0 || pct > percents[idx - 1])).toBe(true)
      expect(percents.at(-1)).toBeGreaterThanOrEqual(95)
      expect(percents.at(-1)).toBeLessThan(100) // the run's completion is the consumer's to report
    },
  )

  it(`collects TorchSim signals with independent steps, shapes, units, and provenance`, async () => {
    const run = await open(await make_torch_sim_signal_buffer(), `torch-sim.h5`)
    expect(run.provenance.format).toBe(`hdf5`)
    expect(await steps_of(run)).toStrictEqual([0, 1, 2, 3])
    expect(run.atom_masses).toStrictEqual([1.008, 15.999])
    expect(run.metadata.mass_unit).toBe(`amu`)
    // Lazy HDF5 signals are descriptors (no `values`) until collect_positions streams them;
    // only the velocity sits on the geometry's step axis
    expect(run.signals).toStrictEqual({
      velocity: { sample_shape: [2, 3], sample_count: 4, frame_aligned: true, unit: `A/fs` },
      dipole: { sample_shape: [3], sample_count: 2, frame_aligned: false },
      polarizability: { sample_shape: [3, 3], sample_count: 3, frame_aligned: false },
    })
    expect(Object.values(run.signals ?? {}).every(is_signal_descriptor)).toBe(true)
    const selection = {
      start_frame: 1,
      end_frame: 3,
      signal_keys: [`velocity`, `dipole`],
      vector_keys: [`velocity`],
    }
    // Two frames (positions, velocity vector, step), two velocity samples and one dipole.
    const max_bytes = (2 * 13 + 2 * 7 + 4) * Float64Array.BYTES_PER_ELEMENT
    const window = await collect(run, { ...selection, max_bytes })
    await expect(collect(run, { ...selection, max_bytes: max_bytes - 1 })).rejects.toThrow(
      `needs ${max_bytes} bytes`,
    )
    expect(window.steps).toStrictEqual([1, 2])
    expect(window.signals?.velocity.steps).toStrictEqual([1, 2])
    expect(window.signals?.dipole.steps).toStrictEqual([2])
    expect(window.positions).toHaveLength(12)
    expect(window.vectors?.velocity).toHaveLength(12)
    const frame = await materialize_frame_result(run.read_frame(3))
    expect(frame.structure.sites.map(({ properties }) => properties.velocity)).toStrictEqual([
      [1.8, 1.9, 2],
      [2.1, 2.2, 2.3],
    ])
    const { signals } = await collect(run, {
      signal_keys: [`velocity`, `dipole`, `polarizability`],
    })
    expect(signals?.velocity).toMatchObject({
      sample_shape: [2, 3],
      steps: [0, 1, 2, 3],
      unit: `A/fs`,
    })
    expect(signals?.dipole.steps).toStrictEqual([0, 2])
    expect(signals?.polarizability).toMatchObject({
      sample_shape: [3, 3],
      steps: [0, 2, 4],
      values: Float64Array.from([
        1, 0, 0, 0, 2, 0, 0, 0, 3, 2, 0, 0, 0, 3, 0, 0, 0, 4, 3, 0, 0, 0, 4, 0, 0, 0, 5,
      ]),
    })
    expect(run.time_step).toStrictEqual({ value: 0.5, unit: `fs` })
    expect(run.metadata).toMatchObject({
      temperature: 300,
      model: `mace-mpa-0`,
      thermostat: `langevin`,
      random_seed: 17,
      discovered_datasets: {
        masses: `/data/masses`,
        signals: {
          velocity: `/data/velocities`,
          dipole: `/data/dipole`,
          polarizability: `/data/polarizability`,
        },
      },
    })
  })

  // with one atom, a [n, 1, 3] signal is that atom's vector, not TorchSim's size-1 system axis
  it(`keeps a one-atom TorchSim velocity per atom`, async () => {
    const buffer = await h5_bytes(`one-atom`, (file) => {
      const [data, steps] = [file.create_group(`data`), file.create_group(`steps`)]
      create_dataset(data, `positions`, [0, 0, 0, 0.1, 0, 0], [2, 1, 3])
      create_dataset(data, `atomic_numbers`, [1], [1])
      create_dataset(data, `velocities`, [1, 2, 3, 4, 5, 6], [2, 1, 3])
      create_dataset(steps, `positions`, [0, 1], [2])
      create_dataset(steps, `velocities`, [0, 1], [2])
    })
    const run = await open(buffer, `one-atom.h5`)
    expect(run.signals?.velocity).toMatchObject({ sample_shape: [1, 3], frame_aligned: true })
  })

  it(`streams a frame-aligned TorchSim velocity strided through vector_keys but not one on its own step axis`, async () => {
    const aligned = await open(await make_torch_sim_signal_buffer(), `torch-sim.h5`)
    const native = await collect(aligned, { signal_keys: [`velocity`] })
    const strided = await collect(aligned, { frame_stride: 2, vector_keys: [`velocity`] })
    expect(strided.steps).toStrictEqual([0, 2])
    // the strided per-frame read is the native series with the odd frames dropped
    expect(strided.vectors?.velocity).toStrictEqual(
      Float64Array.from([
        ...(native.signals?.velocity.values.subarray(0, 6) ?? []),
        ...(native.signals?.velocity.values.subarray(12, 18) ?? []),
      ]),
    )
    // the same [n_atoms, 3] dataset sampled every other geometry step has no per-frame layout
    const offset = await open(
      await make_torch_sim_signal_buffer({ velocity_steps: [0, 2] }),
      `offset-velocities.h5`,
    )
    expect(offset.signals?.velocity).toStrictEqual({
      sample_shape: [2, 3],
      sample_count: 2,
      frame_aligned: false,
      unit: `A/fs`,
    })
    await expect(collect(offset, { vector_keys: [`velocity`] })).rejects.toThrow(
      `TorchSim HDF5 vector velocity does not share geometry steps`,
    )
    const { signals } = await collect(offset, { signal_keys: [`velocity`] })
    expect(signals?.velocity).toMatchObject({ steps: [0, 2] })
    expect(signals?.velocity.values).toHaveLength(12)
  })

  it(`materialises singleton TorchSim and Reference MD inputs with eager signals`, async () => {
    const torch = await open(
      await h_walk_h5(`singleton-torch`, [0], (data, steps) => {
        create_dataset(data, `dipole`, [1, 2, 3], [1, 3])
        create_dataset(steps, `dipole`, [0], [1])
        // per-system tensor with TorchSim's size-1 system axis
        create_dataset(data, `stress`, [1, 0, 0, 0, 2, 0, 0, 0, 3], [1, 1, 3, 3])
        create_dataset(steps, `stress`, [0], [1])
      }),
      `singleton.h5`,
    )
    expect(await steps_of(torch)).toStrictEqual([0])
    expect(torch.signals?.dipole).toMatchObject({
      steps: [0],
      values: Float64Array.from([1, 2, 3]),
    })
    expect(torch.signals?.stress).toMatchObject({ sample_shape: [3, 3] })
    const reference = await open_replica(1)
    expect(reference.frame_count).toBe(1)
    const reference_velocity = reference.signals?.velocity
    expect(reference_velocity && is_loaded_signal(reference_velocity)).toBe(true)
    expect(reference_velocity).toMatchObject({ values: Float64Array.from([1, 0, 0, 0, 2, 0]) })
  })

  // TorchSim writes stress as [n_frames, 1, 3, 3]. With 3 atoms it passed for a vector per
  // atom: the read failed the open, and [n_frames, 3, 3] put stress rows on the atoms
  it.each([[[2, 1, 3, 3]], [[2, 3, 3]]])(
    `keeps %j stress of a 3-atom TorchSim run off its atoms`,
    async (stress_shape) => {
      const forces = Array.from({ length: 18 }, (_unused, idx) => idx)
      const buffer = await h5_bytes(`torch-sim-3-atoms`, (file) => {
        const data = file.create_group(`data`)
        const steps = file.create_group(`steps`)
        create_dataset(data, `positions`, Array<number>(18).fill(0.5), [2, 3, 3])
        create_dataset(data, `atomic_numbers`, [20, 9, 9], [1, 3])
        create_dataset(data, `forces`, forces, [2, 3, 3])
        create_dataset(data, `stress`, forces.toReversed(), stress_shape)
        for (const name of [`positions`, `forces`, `stress`])
          create_dataset(steps, name, [0, 1], [2])
      })
      const run = await open(buffer, `caf2.h5`)
      const { structure } = await materialize_frame_result(run.read_frame(1))
      expect(structure.sites.map(({ properties }) => properties)).toStrictEqual([
        { force: [9, 10, 11] },
        { force: [12, 13, 14] },
        { force: [15, 16, 17] },
      ])
      expect(run.signals?.stress).toMatchObject({ sample_shape: [3, 3], sample_count: 2 })
    },
  )

  it(`recovers zero-filled step tails after structural validation`, async () => {
    const make_buffer = (position_steps: number[], dynamic_topology = true) =>
      torn_data_h5(
        `torn-steps`,
        (data, steps) => {
          create_dataset(data, `pbc`, [1, 1, 1, 1, 1, 1, 0, 0, 0], [3, 3])
          create_dataset(steps, `positions`, position_steps, [3])
        },
        dynamic_topology,
      )
    for (const dynamic_topology of [true, false]) {
      const torn = await open(await make_buffer([0, 1, 0], dynamic_topology), `torn-steps.h5`)
      expect(await steps_of(torn)).toStrictEqual([0, 1])
      expect(torn.metadata.dropped_steps).toBe(1)
      expect(await collect(torn)).toMatchObject({ pbc: [true, true, true] })
    }
    await expect(open(await make_buffer([0, 0, 0]), `corrupt-steps.h5`)).rejects.toThrow(
      `must increase strictly`,
    )
  })

  // Scan tail frames backwards without rereading them; stop at the first nonzero frame. Both
  // fail step validation: x positions per frame, then the step axis
  // oxfmt-ignore
  it.each([
    // writer killed between positions and steps: frame 2 has positions but no step
    [`a written frame ahead of the zero-filled tail`, [1, 2, 3, 0], [0, 1, 0, 0]],
    // an all-zero step axis over real data is corrupt steps, not a torn tail
    [`an all-zero step axis over real positions`, [1, 2, 3, 4], [0, 0, 0, 0]],
  ])(
    `reads each tail frame at most once while scanning %s`,
    async (_desc, x_positions, position_steps) => {
      const frames = x_positions.map((x_pos) => [x_pos, x_pos, x_pos])
      const content = await h5_bytes(`torn-scan`, (file) => {
        const data = file.create_group(`data`)
        create_dataset(data, `positions`, frames.flat(), [frames.length, 1, 3])
        create_dataset(data, `atomic_numbers`, [1], [1])
        create_dataset(file.create_group(`steps`), `positions`, position_steps, [4])
      })
      const slice_spy = vi.spyOn(H5Dataset.prototype, `slice`)
      await expect(open(content, `torn-scan.h5`)).rejects.toThrow(/must increase strictly/)
      const position_reads = slice_spy.mock.calls.filter(
        (_call, idx) => (slice_spy.mock.contexts[idx] as H5Dataset).path === `/data/positions`,
      )
      expect(position_reads).toStrictEqual(
        (frames[3].some(Boolean) ? [3] : [3, 2]).map((frame_idx) => [
          // oxfmt-ignore
          [[frame_idx, frame_idx + 1, 1], [0, 1, 1]],
        ]),
      )
    },
  )

  it(`trims zero-filled response and energy step tails with the geometry`, async () => {
    const content = await torn_data_h5(`torn-response-steps`, (data, steps) => {
      create_dataset(
        data,
        `velocities`,
        [...frame_positions, ...frame_positions, ...zero_positions],
        [3, 2, 3],
      )
      create_dataset(data, `energy`, [-1, -2, 0], [3])
      for (const name of [`positions`, `velocities`, `energy`])
        create_dataset(steps, name, [0, 1, 0], [3])
    })
    const run = await open(content, `torn-response-steps.h5`)
    expect((await frames_of(run)).map(({ metadata }) => metadata?.energy)).toStrictEqual([
      -1, -2,
    ])
    expect(run.signals?.velocity).toMatchObject({ sample_count: 2 })
    const { signals } = await collect(run, { signal_keys: [`velocity`] })
    expect(signals?.velocity.steps).toStrictEqual([0, 1])
  })

  it(`keeps non-aligned energy on its native signal cadence`, async () => {
    const content = await h_walk_h5(`native-energy`, [0, 1, 2, 3], (data, steps) => {
      create_dataset(data, `energy`, [-1, -2, -3], [3])
      create_dataset(steps, `energy`, [0, 2, 4], [3])
    })
    const run = await open(content, `native-energy.h5`)
    expect(
      (await frames_of(run)).every(({ metadata }) => metadata?.energy === undefined),
    ).toBe(true)
    const { signals } = await collect(run, { signal_keys: [`energy`] })
    expect(signals?.energy).toMatchObject({
      steps: [0, 2, 4],
      values: Float64Array.from([-1, -2, -3]),
    })
  })

  it(`streams uniform dynamic PBC and rejects genuinely varying flags`, async () => {
    const steps = Array.from({ length: 12 }, (_unused, frame_idx) => frame_idx)
    const make_buffer = (pbc: number[]) =>
      h_walk_h5(`dynamic-pbc`, steps, (data) => create_dataset(data, `pbc`, pbc, [12, 3]))
    const uniform = await open(
      await make_buffer(flat_frames(12, () => [1, 0, 1])),
      `uniform-pbc.h5`,
    )
    expect(await collect(uniform)).toMatchObject({ pbc: [true, false, true] })
    const varying = await open(
      await make_buffer(
        flat_frames(12, (frame_idx) => (frame_idx === 6 ? [0, 0, 0] : [1, 1, 1])),
      ),
      `varying-pbc.h5`,
    )
    await expect(collect(varying)).rejects.toThrow(`PBC flags that vary between frames`)
    const selected = await collect(varying, { start_frame: 6, end_frame: 7 })
    expect(selected.n_frames).toBe(1)
    expect(selected.pbc).toStrictEqual([false, false, false])
  })

  it.each([12, 1002])(`streams %i HDF5 frames with variable cells`, async (n_frames) => {
    const steps = Array.from({ length: n_frames }, (_unused, frame_idx) => frame_idx * 2)
    const content = await h_walk_h5(`long-generic`, steps, (data) => {
      create_dataset(data, `energy`, steps, [n_frames])
      create_dataset(
        data,
        `cells`,
        flat_frames(n_frames, (frame_idx) => [10 + frame_idx, 0, 0, 0, 10, 0, 0, 0, 10]),
        [n_frames, 3, 3],
      )
    })
    const slice_spy = vi.spyOn(H5Dataset.prototype, `slice`)
    const run = await open(content, `long-generic.h5`)
    expect(run.frame_count).toBe(n_frames)
    expect(run.properties.rows).toHaveLength(n_frames === 12 ? 12 : 502)
    const last = n_frames - 1
    expect(run.properties.rows.at(-1)).toStrictEqual({
      frame_number: last,
      step: last * 2,
      properties: { energy: last * 2, volume: (10 + last) * 100 },
    })
    expect(await materialize_frame_result(run.read_frame(11))).toMatchObject({
      step: 22,
      structure: { sites: [{ xyz: [11, 0, 0] }], lattice: { matrix: cell_21 } },
    })
    slice_spy.mockClear()
    const stream = await collect(run)
    expect(slice_spy).toHaveBeenCalledTimes(2) // one positions hyperslab, one cells hyperslab
    expect(stream.lattice_matrices?.[11]).toStrictEqual(cell_21)
  })

  it(`reconstructs a selected replica trajectory from Reference MD velocities`, async () => {
    const run = await open_replica(3)
    expect(run.provenance).toMatchObject({
      format: `reference-md-hdf5`,
      hdf5_group: REPLICA_1,
    })
    const frames = await frames_of(run)
    expect(frames.map(({ step }) => step)).toStrictEqual([0, 2, 4])
    expect(frames.map((frame) => frame.structure.sites.map(({ xyz }) => xyz))).toStrictEqual(
      [0, 1, 2].map(replica_xyz),
    )
    expect(
      frames.map(({ metadata }) => [metadata?.energy, metadata?.temperature]),
    ).toStrictEqual([
      [10, 310],
      [11, 311],
      [12, 312],
    ])
    expect(run.time_step).toStrictEqual({ value: 0.25, unit: `ps` })
    expect(run.atom_masses).toStrictEqual([1.008, 15.999])
    expect(run.metadata.mass_unit).toBe(`amu`)
    expect(run.signals).toStrictEqual({
      velocity: { sample_shape: [2, 3], sample_count: 3, frame_aligned: true, unit: `A/ps` },
      dipole: { sample_shape: [3], sample_count: 3, frame_aligned: true, unit: `e*A` },
    })
    const { signals } = await collect(run, { signal_keys: [`velocity`, `dipole`] })
    expect(signals?.velocity).toMatchObject({
      sample_shape: [2, 3],
      steps: [0, 2, 4],
      unit: `A/ps`,
      values: Float64Array.from([1, 0, 0, 0, 2, 0, 1, 0, 0, 0, 2, 0, 1, 0, 0, 0, 2, 0]),
    })
    expect(signals?.dipole.values).toStrictEqual(
      Float64Array.from([10, 0, 0, 11, 0, 0, 12, 0, 0]),
    )
    expect(run.metadata).toMatchObject({
      molecule: `h2o`,
      replica_idx: 1,
      global_id: 101,
      member_seed: 8,
      ensemble: `NVE`,
      reconstructed_positions: `trapezoidal integration of atomic_velocity_angstrom_per_ps`,
    })
  })

  it(`keeps long Reference MD runs lazy while preserving exact random access`, async () => {
    const run = await open_replica(12)
    expect(run.frame_count).toBe(12)
    expect(run.properties.rows).toHaveLength(12)
    const slice_spy = vi.spyOn(H5Dataset.prototype, `slice`)
    for (const frame_idx of [0, 5, 7, 11]) {
      const numeric = await run.read_frame(frame_idx)
      expect(numeric.sites).toStrictEqual(Uint8Array.of(1, 8))
      expect(numeric.topology).toStrictEqual({ kind: `fixed-order`, revision: 0 })
      const frame = materialize_frame_result(numeric)
      expect(frame.structure.sites.map(({ xyz }) => xyz)).toStrictEqual(replica_xyz(frame_idx))
      expect(frame.structure.sites.map(({ properties }) => properties)).toStrictEqual([
        { velocity: [1, 0, 0] },
        { velocity: [0, 2, 0] },
      ])
    }
    // Forward reads integrate on from the previous frame, reading each velocity sample once
    const velocity_ranges = slice_spy.mock.calls
      .filter((_call, idx) =>
        (slice_spy.mock.contexts[idx] as H5Dataset).path.endsWith(`velocity_angstrom_per_ps`),
      )
      .map(([ranges]) => ranges[0].slice(0, 2))
    expect(velocity_ranges).toStrictEqual([
      [0, 6],
      [5, 8],
      [7, 12],
    ]) // frame 0 is read on open
    // and bit-identically to a replay from the checkpoint (a fresh run's first read)
    const varied_velocity = (frame_idx: number) =>
      Array.from({ length: 12 }, (_unused, idx) => Math.sin(1.7 * frame_idx + idx) / 3)
    const varied_run = async () =>
      open(
        await make_reference_md_h5_buffer([100, 101], 12, undefined, varied_velocity),
        `reference-md.h5`,
        { hdf5_group_path: REPLICA_1 },
      )
    const site_xyz = async (source: TrajectoryRun, frame_idx: number) =>
      materialize_frame_result(await source.read_frame(frame_idx)).structure.sites.map(
        ({ xyz }) => xyz,
      )
    const sequential = await varied_run()
    for (let frame_idx = 0; frame_idx < 12; frame_idx++) {
      const xyz = await site_xyz(sequential, frame_idx)
      if (frame_idx % 4 === 3)
        expect(xyz).toStrictEqual(await site_xyz(await varied_run(), frame_idx))
    }
    // the open pass settles the exact velocity maximum, so no scan reads frames after it
    const maxima: Record<string, number> = {}
    for (let frame_idx = 0; frame_idx < 12; frame_idx++)
      raise_vector_maxima(await sequential.read_frame(frame_idx), maxima)
    const fresh = await varied_run()
    expect(fresh.properties.vector_maxima_pending).toBe(false)
    expect(fresh.properties.vector_max_magnitudes).toStrictEqual(maxima)
    expect(Object.keys(maxima)).toStrictEqual([`velocity`])
    const stream = await collect(run, { frame_stride: 2, vector_keys: [`velocity`] })
    expect(stream).toMatchObject({
      n_frames: 6,
      n_atoms: 2,
      frame_stride: 2,
      steps: [0, 4, 8, 12, 16, 20],
    })
    expect(stream.vectors?.velocity).toHaveLength(36)
    const window = await collect(run, {
      start_frame: 3,
      end_frame: 8,
      frame_stride: 2,
      vector_keys: [`velocity`],
      signal_keys: [`velocity`],
    })
    expect(window.steps).toStrictEqual([6, 10, 14])
    expect(window.positions).toStrictEqual(
      Float64Array.from([3, 5, 7].flatMap((idx) => replica_xyz(idx).flat())),
    )
    expect(window.signals?.velocity.steps).toStrictEqual([6, 8, 10, 12, 14])
    expect(window.signals?.velocity.values).toHaveLength(30)
    expect(window.vectors?.velocity).toHaveLength(18)
    // Streamed integration replays bit-identically to the materialised frames
    expect(stream.positions).toStrictEqual(
      Float64Array.from(
        [0, 2, 4, 6, 8, 10].flatMap((frame_idx) => replica_xyz(frame_idx).flat()),
      ),
    )
    await expect(collect(run, { max_bytes: 64, signal_keys: [`velocity`] })).rejects.toThrow(
      `native-cadence signals need`,
    )
  })

  it(`bounds Reference MD checkpoints and replays exactly across a boundary`, async () => {
    const checkpoint_bytes = 6 * 1024 * 1024
    const budget_bytes = 32 * 1024 * 1024
    const interval = reference_checkpoint_interval(1500, checkpoint_bytes, budget_bytes)
    expect(interval).toBe(300)
    expect(Math.ceil(1500 / interval) * checkpoint_bytes).toBeLessThanOrEqual(budget_bytes)
    const run = await open_replica(2000)
    expect(run.properties.rows.at(-1)).toStrictEqual({
      frame_number: 1999,
      step: 3998,
      properties: { time_ps: 999.5, volume: 1000, energy: 2009, temperature: 2309 },
    })
    for (const frame_idx of [255, 256, 257]) {
      const frame = await materialize_frame_result(run.read_frame(frame_idx))
      expect(frame.structure.sites.map(({ xyz }) => xyz)).toStrictEqual(replica_xyz(frame_idx))
    }
    expect(Number(run.metadata.position_checkpoint_bytes)).toBeLessThanOrEqual(budget_bytes)
  })

  const two_runs = [
    { name: `run_a`, atomic_number: 79, x_position: 1 },
    { name: `run_b`, atomic_number: 1, x_position: 9 },
  ]
  // oxfmt-ignore
  it.each([
    [`a generic file whose group names mimic the Reference MD layout`, () => h5_bytes(`generic-with-reference-names`, (file) => {
        for (const name of [`frames`, `molecules`, `simulation`]) file.create_group(name)
        for (const name of [`run_a`, `run_b`]) {
          const group = file.create_group(name)
          create_dataset(group, `positions`, [0, 0, 0], [1, 1, 3])
          create_dataset(group, `atomic_numbers`, [1], [1])
        }
      })],
    [`two complete groups`, () => make_grouped_h5_buffer(two_runs)],
  ])(`requires a group choice for %s`, async (_label, make_buffer) => {
    const error = await rejection_of(open(await make_buffer(), `ambiguous.h5`))
    expect(error).toBeInstanceOf(Hdf5GroupSelectionRequiredError)
    expect((error as Hdf5GroupSelectionRequiredError).groups).toStrictEqual([`/run_a`, `/run_b`])
  })

  it(`parses the selected group and keeps unrelated /data signals out of it`, async () => {
    const run = await open(await make_grouped_h5_buffer(two_runs, true), `mixed-groups.h5`, {
      hdf5_group_path: `/run_b`,
    })
    expect(run.preview.structure.sites[0]).toMatchObject(site_like([9, 0, 0], `H`))
    expect(run.time_step).toStrictEqual({ value: 0.5, unit: `fs` })
    expect(run.metadata.temperature).toBe(301)
    expect(run.atom_masses).toBeUndefined()
    expect(run.signals).toBeUndefined()
  })

  it(`prefers the canonical TorchSim /data structure over unrelated complete groups`, async () => {
    const groups = [
      { name: `data`, atomic_number: 79, x_position: 1 },
      { name: `model`, atomic_number: 1, x_position: 9 },
    ]
    const run = await open(await make_grouped_h5_buffer(groups), `canonical-data.h5`)
    expect(run.preview.structure.sites[0]).toMatchObject(site_like([1, 0, 0], `Au`))
  })

  it(`scopes nested TorchSim steps, signals, masses, and metadata to the selected run`, async () => {
    const content = await h5_bytes(`nested-torch-sim`, (file) => {
      const write_run = (
        parent: H5File | H5Group,
        atomic_number: number,
        offset: number,
        mass: number,
      ) => {
        const data = parent.create_group(`data`)
        const steps = parent.create_group(`steps`)
        create_dataset(data, `positions`, [offset, 0, 0, offset + 0.1, 0, 0], [2, 1, 3])
        create_dataset(data, `atomic_numbers`, [atomic_number], [1])
        create_dataset(data, `masses`, [mass], [1])
        create_dataset(data, `dipole`, [offset, 0, 0, offset + 1, 0, 0], [2, 3])
        create_dataset(steps, `positions`, [0, 2], [2])
        create_dataset(steps, `dipole`, [0, 2], [2])
      }
      const run_a = file.create_group(`run_a`)
      write_run(run_a, 79, 1, 197)
      run_a.create_attribute(`temperature`, 300)
      run_a.create_attribute(`dt_fs`, 0.5)
      const run_b = file.create_group(`run_b`)
      write_run(run_b, 1, 9, 1)
      run_b.create_attribute(`temperature`, 600)
      run_b.create_attribute(`dt_fs`, 1)
      write_run(file, 8, 50, 16) // a root-level /data that must not leak into /run_b
    })
    const run = await open(content, `nested-runs.h5`, { hdf5_group_path: `/run_b/data` })
    expect(await steps_of(run)).toStrictEqual([0, 2])
    expect(run.preview.structure.sites[0]).toMatchObject(site_like([9, 0, 0], `H`))
    expect(run.atom_masses).toStrictEqual([1])
    // the dipole is sampled on the run's own geometry steps [0, 2]
    expect(run.signals?.dipole).toStrictEqual({
      sample_shape: [3],
      sample_count: 2,
      frame_aligned: true,
    })
    const { signals } = await collect(run, { signal_keys: [`dipole`] })
    expect(signals?.dipole).toMatchObject({
      steps: [0, 2],
      values: Float64Array.from([9, 0, 0, 10, 0, 0]),
    })
    expect(run.time_step).toStrictEqual({ value: 1, unit: `fs` })
    expect(run.metadata).toMatchObject({
      temperature: 600,
      discovered_datasets: {
        masses: `/run_b/data/masses`,
        signals: { dipole: `/run_b/data/dipole` },
      },
    })
  })

  const three_frames: H5Spec = [
    `positions`,
    [1, 2, 3].flatMap(() => frame_positions),
    [3, 2, 3],
  ]

  // oxfmt-ignore
  it.each<[string, H5Spec[], (run: TrajectoryRun) => Promise<void> | void]>([
    [`an explicit non-periodic PBC dataset next to a cell`,
      [[`positions`, frame_positions, [1, 2, 3]], [`atomic_numbers`, two_gold_atoms, [2]], [`cell`, cubic_cell, [3, 3]], [`pbc`, [0, 0, 0], [3]]],
      (run) => expect(lattice_of(run.preview).pbc).toStrictEqual([false, false, false])],
    [`a singleton framed cell reused across every position frame`,
      [three_frames, [`atomic_numbers`, two_gold_atoms, [2]], [`cell`, cubic_cell, [1, 3, 3]]],
      async (run) => {
        expect((await frames_of(run)).map((frame) => lattice_of(frame).volume)).toStrictEqual([1000, 1000, 1000])
      }],
    // Interrupted writers zero-fill trailing chunks; atomic number 0 marks the torn tail.
    // Same per-step resiliency contract as the vaspout.h5 parser.
    [`a torn trailing frame, reported as dropped_steps`,
      [[`positions`, [...frame_positions, ...frame_positions, ...zero_positions], [3, 2, 3]], [`atomic_numbers`, [...two_gold_atoms, ...two_gold_atoms, 0, 0], [3, 2]]],
      (run) => {
        expect(run.frame_count).toBe(2)
        expect(run.metadata.dropped_steps).toBe(1)
      }],
  ])(`accepts %s`, async (_label, datasets, check) => {
    const run = await open(await make_h5_buffer(datasets), `accepted.h5`)
    expect(run.warnings).toStrictEqual([])
    await check(run)
  })

  // oxfmt-ignore
  const torn_tail = (tail_positions: number[], tail_atoms: number[], tail_cell?: number[]): H5Spec[] => [
    [`positions`, [...frame_positions, ...tail_positions], [2, 2, 3]],
    [`atomic_numbers`, [...two_gold_atoms, ...tail_atoms], [2, 2]],
    ...(tail_cell ? [[`cell`, [...cubic_cell, ...tail_cell], [2, 3, 3]] satisfies H5Spec] : []),
  ]
  // oxfmt-ignore
  it.each<[string, H5Spec[], RegExp]>([
    [`partial per-frame atomic numbers`, [three_frames, [`atomic_numbers`, [...two_gold_atoms, ...two_gold_atoms], [2, 2]]],
      /atomic numbers have shape \[2, 2\].*\[3, 2\]/],
    [`partial per-frame cells`, [three_frames, [`atomic_numbers`, two_gold_atoms, [2]], [`cell`, [1, 2].flatMap(() => cubic_cell), [2, 3, 3]]],
      /cells have shape \[2, 3, 3\].*\[3, 3, 3\]/],
    [`a torn tail with non-zero positions`, torn_tail(frame_positions, [0, 0]), /Invalid HDF5 trajectory frame 2/],
    [`a torn tail with non-finite positions`, torn_tail([Number.NaN, 0, 0, 0, 0, 0], [0, 0]), /dataset \/positions hyperslab must contain finite numbers/],
    [`a torn tail with non-zero atomic numbers`, torn_tail(zero_positions, two_gold_atoms, zero_cell), /Invalid HDF5 trajectory frame 2/],
    [`a torn tail with non-zero cells`, torn_tail(zero_positions, [0, 0], cubic_cell), /Invalid HDF5 trajectory frame 2/],
    // Interior corruption must not truncate valid later data
    [`a corrupt interior frame`, [three_frames, [`atomic_numbers`, [...two_gold_atoms, 0, 0, ...two_gold_atoms], [3, 2]]], /Invalid HDF5 trajectory frame 2/],
    [`an unparsable first frame`, [[`positions`, frame_positions, [1, 2, 3]], [`atomic_numbers`, [0, 0], [1, 2]]], /Unknown atomic number/],
    [`missing atomic numbers`, [[`positions`, frame_positions, [1, 2, 3]]], /Missing required dataset\(s\) in TorchSim HDF5 group \/: .*atomic numbers \(atomic_numbers/],
  ])(`rejects %s`, async (_label, datasets, expected) => {
    await expect(open(await make_h5_buffer(datasets), `invalid.h5`)).rejects.toThrow(expected)
  })

  const pbc_attribute_h5 = (pbc: number[] | string) => () =>
    h5_bytes(`pbc-attribute`, (file) => {
      create_dataset(file, `positions`, [0, 0, 0], [1, 1, 3])
      create_dataset(file, `atomic_numbers`, [1], [1])
      file.create_attribute(`pbc`, pbc)
    })
  // oxfmt-ignore
  it.each([
    [`a PBC attribute outside 0/1`, pbc_attribute_h5([0, 2, 1]), undefined, /attribute pbc\/periodic_boundary_conditions must contain only 0\/1/],
    [`a non-numeric PBC attribute`, pbc_attribute_h5(`T T F`), undefined, /attribute pbc\/periodic_boundary_conditions must contain only 0\/1/],
    [`non-increasing independent signal steps`, () => make_torch_sim_signal_buffer({ dipole_steps: [2, 2] }), undefined, /\/steps\/dipole must increase strictly/],
    [`a known signal without its step axis`, () => make_torch_sim_signal_buffer({ include_dipole_steps: false }), undefined, /signal \/data\/dipole is missing \/steps\/dipole/],
    [`a truncated Reference MD replica id array`, () => make_reference_md_h5_buffer([100]), REPLICA_1, /\/replicas\/global_ids.*expected \[2\]/],
    [`a singular Reference MD cell`, () => make_reference_md_h5_buffer([100, 101], 3, [10, 0, 0, 0, 10, 0, 0, 0, 0]), `/molecules/h2o/replicas/0`,
      `Reference MD HDF5 cell volume must be positive`],
  ])(`rejects %s`, async (_label, make_buffer, hdf5_group_path, expected) => {
    await expect(open(await make_buffer(), `invalid.h5`, { hdf5_group_path })).rejects.toThrow(expected)
  })
})
