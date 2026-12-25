import { materialize_frame_result } from '#lib/trajectory/frame.ts'
import type { Crystal } from '#lib/structure/index.ts'
import app_css from '#lib/app.css?inline'
import type { Vec3 } from '#lib/math.ts'
import { parse_poscar, parse_xyz } from '#lib/structure/parse.ts'
import * as trajectory_video from '#lib/scene/video.ts'
import type { TrajectoryFrame, TrajectoryMetadata } from '#lib/trajectory/index.ts'
import { trajectory_from_frames } from '#lib/trajectory/runs/memory.ts'
import TrajectoryExportPane from '#lib/trajectory/TrajectoryExportPane.svelte'
import type { TrajectoryPropertyTable } from '#lib/trajectory/file-export.ts'
import {
  collect_frame_property_rows,
  create_poscar_frame_range_zip,
  frame_rows_to_csv,
  frame_rows_to_json,
  poscar_frame_filename,
  stream_extxyz_frame_range,
  trajectory_frame_to_extxyz_str,
} from '#lib/trajectory/file-export.ts'
import { trajectory_export_basename } from '#lib/trajectory/helpers.ts'
import { parse_xyz_trajectory } from '#lib/trajectory/parse/xyz.ts'
import { create_warning_collector } from '#lib/trajectory/parse/shared.ts'
import { type ComponentProps, mount, tick, unmount } from 'svelte'
import { fromStore, writable } from 'svelte/store'
import { set_download_handler } from 'svelte-widgets/browser'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import { doc_query, reset_section, set_input } from '../setup.ts'
import { max_abs_error } from '../numeric-helpers.ts'
import { make_crystal, with_property_rows } from '../test-fixtures.ts'
import { read_zip } from '#lib/io/zip.ts'

// Saves reach `download`'s global hook (the one VS Code webviews install), also from inside
// svelte-widgets' FileExportState, which a module mock of svelte-widgets/browser can't reach
const download = vi.fn()
beforeEach(() => set_download_handler(download))
vi.mock(`#lib/scene/video.ts`, async (import_original) => ({
  ...(await import_original<typeof trajectory_video>()),
  record_video: vi.fn().mockResolvedValue(undefined),
}))

// Si + O in a 5 A cube at the given Cartesian positions
const make_frame = (
  step: number,
  positions: Vec3[],
  metadata: Record<string, unknown> = {},
): TrajectoryFrame => ({
  structure: make_crystal(
    5,
    positions.map((xyz, idx) => ({ element: idx === 0 ? `Si` : `O`, xyz })),
  ),
  step,
  metadata,
})

// oxfmt-ignore
const two_sites: Vec3[] = [[0, 0, 0], [1, 1, 1]]
// oxfmt-ignore
const frames = [
  make_frame(0, two_sites, { energy: -10.5, force_max: 0.25 }),
  make_frame(5, [[0.1, 0, 0], [1.1, 1, 1]], { energy: -11.25, force_max: 0.1 }),
  make_frame(9, [[0.2, 0, 0], [1.2, 1, 1]], { energy: -11.5, force_max: 0.01, icsd_id: `0042` }),
]
const resolver = (idx: number) => frames[idx] ?? null
const make_async_resolver = () => vi.fn((idx: number) => Promise.resolve(frames[idx] ?? null))
const parse_exported_frames = (text: string): TrajectoryFrame[] =>
  parse_xyz_trajectory(text, create_warning_collector()).frames

describe(`trajectory_export_basename`, () => {
  test.each([
    [`run.extxyz`, `run`],
    [`run.xyz.gz`, `run`],
    [`run.extxyz.zip`, `run`], // the hand-rolled list omitted .zip and carried a dead .zst
    [`/data/md/traj.h5`, `traj`],
    [`XDATCAR`, `XDATCAR`],
    [`weird name (1).traj`, `weird_name_1`],
    [`.gz`, `trajectory`],
  ])(`%s -> %s`, (input, expected) => {
    expect(trajectory_export_basename(input)).toBe(expected)
  })
})

describe(`poscar_frame_filename`, () => {
  test.each([
    [0, 1, `run_frame_0001.vasp`], // 1-based like the range inputs
    [7, 10, `run_frame_0008.vasp`],
    [7, 100_000, `run_frame_000008.vasp`], // widens past the 4-digit floor (last frame 100000)
  ])(`frame %i of %i`, (frame_idx, total, expected) => {
    expect(poscar_frame_filename(`run.extxyz`, frame_idx, total)).toBe(expected)
  })
})

describe(`trajectory_frame_to_extxyz_str`, () => {
  // one atom in a periodic 5 A cube with extra Properties columns and comment pairs
  const parse_one_atom = (columns: string, row: string, comment = ``) =>
    parse_exported_frames(
      `1\nLattice="5 0 0 0 5 0 0 0 5" Properties=species:S:1:pos:R:3:${columns} ${comment} pbc="T T T"\n${row}`,
    )[0]

  // Frame-level fields (step, energy, …) live outside the structure the single-structure
  // exporter sees; scalars/booleans join the comment, numeric vectors and text as quoted
  // values, while non-finites and a stress of unknown units (no stress_frobenius) do not.
  test.each([0, 2])(`merges frame scalars into the comment for %i sites`, (site_count) => {
    // oxfmt-ignore
    const labels = {
      label: `some string`, quoted: `say "hi"`, windows_path: `C:\\data`, multiline: `two\nlines`,
      numeric: `001`, bool_list: `True,False`, empty: ``, uid: `_JSON "001"`, unicode: `測定`,
    }
    const lines = trajectory_frame_to_extxyz_str(
      make_frame(5, two_sites.slice(0, site_count), {
        energy: -11.25,
        force_max: 0.1,
        temperature: 300,
        converged: true,
        pressure: Number.POSITIVE_INFINITY,
        bad_energy: Number.NaN,
        stress: [1, 2, 3, 4, 5, 6],
        dipole: [0.5, -1, 2],
        ...labels,
      }),
    ).split(`\n`)
    expect(lines).toHaveLength(site_count + 2)
    const comment = lines[1]
    expect(comment).toContain(`Properties=species:S:1:pos:R:3`)
    expect(comment).toContain(`step=5`)
    expect(comment).toContain(`energy=-11.25`)
    expect(comment).toContain(`force_max=0.1`)
    expect(comment).toContain(`temperature=300`)
    expect(comment).toContain(`converged=true`)
    expect(comment).toContain(`dipole="0.5 -1 2"`)
    expect(comment).not.toContain(`stress`)
    expect(comment).toContain(`label="some string"`)
    if (site_count)
      expect(parse_exported_frames(lines.join(`\n`))[0].metadata).toMatchObject(labels)
    expect(comment).not.toMatch(/NaN|Infinity/)
  })

  test(`writes an empty uid last and rejects a multiline uid`, () => {
    const write = (uid: string) =>
      trajectory_frame_to_extxyz_str(make_frame(0, two_sites, { uid, energy: -1 }))
    const text = write(``)
    expect(text.split(`\n`)[1]).toMatch(/energy=-1 uid=""$/u)
    expect(parse_exported_frames(text)[0].metadata).toMatchObject({ uid: ``, energy: -1 })
    expect(() => write(`a\nb`)).toThrow(/uid.*line break/u)
  })

  test(`round-trips per-atom vectors and frame scalars through parse and export`, () => {
    const source = [
      `2`,
      `Properties=species:S:1:pos:R:3:forces:R:3:velocities:R:3:charges:R:1 energy=-1 n_scf_steps=7 density=2.33 coords_unwrapped=T bader="0.1 -0.2 0.3 -0.2" gaps="1 2" lone="_JSON [7]" virial="_JSON [1,2,3,4,5,6,7,8,9]"`,
      `Si 0 0 0 0.1 0.2 0.3 1e-7 2 3 0.25`,
      `O 1 1 1 -0.1 -0.2 -0.3 4 5 6 -0.5`,
    ].join(`\n`)
    const [parsed] = parse_exported_frames(source)
    const text = trajectory_frame_to_extxyz_str(parsed)
    expect(text).toContain(`forces:R:3:velocity:R:3:charge:R:1`)
    const reparsed = parse_xyz(text)
    expect(reparsed?.sites.map(({ properties }) => properties)).toEqual([
      { force: [0.1, 0.2, 0.3], velocity: [1e-7, 2, 3], charge: 0.25 },
      { force: [-0.1, -0.2, -0.3], velocity: [4, 5, 6], charge: -0.5 },
    ])
    // An old fixed allow-list of 7 comment keys dropped every other scalar on reopen. For
    // coords_unwrapped that is corruption: MSD/VACF then re-applies the minimum image.
    expect(parse_exported_frames(text)[0].metadata).toMatchObject({
      energy: -1,
      n_scf_steps: 7,
      density: 2.33,
      coords_unwrapped: true,
      // vectors of any length keep their shape (a 1-vector as ASE's `_JSON [7]`)
      bader: [0.1, -0.2, 0.3, -0.2],
      gaps: [1, 2],
      lone: [7],
      // a flat 9-vector under a 3x3 key stays flat (plain text would read back as a matrix)
      virial: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    })
    expect(text).toContain(`lone="_JSON [7]"`)
  })

  // ASE writes momenta (read back as momentum + derived velocity) and a 9-value stress in
  // eV/Å³: export restores both as ASE wrote them, without a stray velocity column
  // (non-symmetric, so a transposed stress or polarizability would show)
  test(`re-exports ASE momenta and stress as ASE writes them`, () => {
    const stress = `0.01 0.002 0 0.007 -0.03 0.004 0 0.001 0.05`
    const frame = parse_one_atom(
      `momenta:R:3`,
      `Cu 0 0 0 1 -2 3`,
      `stress="${stress}" polarizability="_JSON [[1, 4, 0], [0, 2, 0], [0, 0, 3]]"`,
    )
    const comment = trajectory_frame_to_extxyz_str(frame).split(`\n`)[1]
    expect(comment).toContain(`Properties=species:S:1:pos:R:3:momenta:R:3 `)
    expect(comment).toContain(`polarizability="_JSON [[1,4,0],[0,2,0],[0,0,3]]"`)
    const written = /stress="(?<values>[^"]+)"/
      .exec(comment)
      ?.groups?.values.split(` `)
      .map(Number)
    expect(written).toHaveLength(9)
    expect(max_abs_error(written ?? [], stress.split(` `).map(Number))).toBeLessThan(1e-15)
  })

  // the reader takes an explicit velocity column over the momenta, so one that differs from
  // the momentum-derived velocity must be written, and one that matches it must not
  test.each([
    [`differs from`, `1 0 0`, [1, 0, 0]],
    [`matches`, null, [0, 0, 0]],
  ])(
    `keeps an explicit velocity only when it %s the momenta`,
    (_label, velocity, expected) => {
      const columns = velocity ? `velocities:R:3:momenta:R:3` : `momenta:R:3`
      const frame = parse_one_atom(columns, `Cu 0 0 0 ${velocity ?? ``} 0 0 0`)
      const exported = trajectory_frame_to_extxyz_str(frame)
      expect(exported.includes(`velocity:R:3`)).toBe(velocity !== null)
      const site = parse_exported_frames(exported)[0].structure.sites[0]
      expect(site.properties?.velocity).toEqual(expected)
    },
  )

  // a mass on only some sites isn't written, so the reader divides by standard masses: the
  // velocity derived from a recorded mass then differs from what reimport derives
  test(`keeps a velocity derived from a mass the file will not hold`, () => {
    const frame = parse_one_atom(`masses:R:1:momenta:R:3`, `H 0 0 0 2 1 0 0`)
    // second site: no recorded mass, velocity derived from the standard mass
    const second = parse_one_atom(`momenta:R:3`, `H 1 1 1 1 0 0`).structure.sites[0]
    frame.structure.sites.push(second)
    const velocity = frame.structure.sites[0].properties?.velocity
    const exported = trajectory_frame_to_extxyz_str(frame)
    expect(exported).toContain(`velocity:R:3`)
    expect(parse_exported_frames(exported)[0].structure.sites[0].properties?.velocity).toEqual(
      velocity,
    )
  })
})

const extxyz_text = (...args: Parameters<typeof stream_extxyz_frame_range>) =>
  new Response(stream_extxyz_frame_range(...args)).text()

describe(`stream_extxyz_frame_range`, () => {
  test(`only resolves the next frame when the destination pulls it`, async () => {
    const read = make_async_resolver()
    const reader = stream_extxyz_frame_range(0, 2, read).getReader()
    await tick()
    expect(read).not.toHaveBeenCalled()
    const { value } = await reader.read()
    expect(new TextDecoder().decode(value)).toBe(
      `${trajectory_frame_to_extxyz_str(frames[0])}\n`,
    )
    await reader.cancel()
    expect(read.mock.calls.map(([idx]) => idx)).toEqual([0])
  })

  test(`cancelling the stream aborts a pending frame and suppresses late progress`, async () => {
    const pending = Promise.withResolvers<TrajectoryFrame>()
    const progress = vi.fn()
    const read = vi.fn((_idx: number, _signal?: AbortSignal) => pending.promise)
    const reader = stream_extxyz_frame_range(0, 2, read, progress).getReader()
    const result = reader.read()
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
    await reader.cancel()
    expect(read.mock.calls[0][1]?.aborted).toBe(true)
    pending.resolve(frames[0])
    await result
    await tick()
    expect(progress).not.toHaveBeenCalled()
  })

  // Uses an async resolver: indexed trajectories load frames from a loader, not a frames array.
  test(`round-trips full and sub-ranges through the trajectory parser`, async () => {
    const on_progress = vi.fn()
    const async_resolver = make_async_resolver()
    const text = await extxyz_text(0, 2, async_resolver, on_progress)
    expect(text).toBe(
      frames.map((frame) => `${trajectory_frame_to_extxyz_str(frame)}\n`).join(``),
    )
    expect(async_resolver.mock.calls.map(([idx]) => idx)).toEqual([0, 1, 2])
    // oxfmt-ignore
    expect(on_progress.mock.calls).toEqual([[1, 3], [2, 3], [3, 3]])
    const reparsed = parse_exported_frames(text)
    expect(reparsed).toHaveLength(3)
    expect(reparsed.map((frame) => frame.step)).toEqual([0, 5, 9])
    expect(reparsed.map((frame) => frame.metadata?.energy)).toEqual([-10.5, -11.25, -11.5])
    expect(reparsed[2].structure.sites[0].xyz[0]).toBeCloseTo(0.2, 6)
    const sub_range = await extxyz_text(1, 2, resolver)
    expect(parse_exported_frames(sub_range).map((frame) => frame.step)).toEqual([5, 9])
  })

  test.each([
    [-1, 1],
    [2, 1],
    [0.5, 1],
    [0, Number.NaN],
  ])(`rejects the range %s-%s`, async (start, end) => {
    await expect(extxyz_text(start, end, resolver)).rejects.toThrow(
      `Invalid trajectory frame range`,
    )
  })

  // Silently emitting a short file would look like a successful export of a shorter run.
  // Index 3 is the 4th frame: messages number frames from 1 like the viewer
  test(`throws when a frame cannot be resolved`, async () => {
    await expect(extxyz_text(0, 5, resolver)).rejects.toThrow(
      `Trajectory frame 4 is not available for export`,
    )
  })
})

describe(`create_poscar_frame_range_zip`, () => {
  // written with the platform's deflate, read back the same way (Python's zipfile and unzip -t
  // accept these archives too)
  const read_files = async (blob: Blob) =>
    Object.fromEntries(
      await Promise.all(
        (await read_zip(blob)).map(async ({ name, stream }) => [
          name,
          await new Response(await stream()).text(),
        ]),
      ),
    )

  test(`writes one numbered POSCAR per frame, each holding that frame's geometry`, async () => {
    const blob = await create_poscar_frame_range_zip(0, 2, resolver, `run.extxyz`, 3)
    expect(blob.type).toBe(`application/zip`)
    const files = await read_files(blob)
    expect(Object.keys(files).toSorted()).toEqual([
      `run_frame_0001.vasp`,
      `run_frame_0002.vasp`,
      `run_frame_0003.vasp`,
    ])
    const first = files[`run_frame_0001.vasp`]
    expect(first.split(`\n`)[1]).toBe(`1.0`) // POSCAR scale line
    expect(first).toContain(`Si O`)
    expect(first.endsWith(`\n`)).toBe(true)
    // filenames alone can't catch frames written in the wrong order or with stale coordinates
    for (const [frame_idx, expected_x] of [
      [0, 0],
      [1, 0.1],
      [2, 0.2],
    ] as const) {
      const text = files[`run_frame_000${frame_idx + 1}.vasp`]
      const parsed = parse_poscar(text)
      expect(parsed?.sites[0].xyz[0]).toBeCloseTo(expected_x, 6)
    }
    // names by absolute frame number, not position in the exported range
    const sub = await create_poscar_frame_range_zip(1, 2, resolver, `run.extxyz`, 3)
    expect(Object.keys(await read_files(sub)).toSorted()).toEqual([
      `run_frame_0002.vasp`,
      `run_frame_0003.vasp`,
    ])
  })

  test(`names the frame a serializer choked on`, async () => {
    // POSCAR needs a lattice; the raw error would name neither the frame nor the range
    const lattice_less = { structure: { sites: frames[0].structure.sites }, step: 0 }
    await expect(
      create_poscar_frame_range_zip(0, 0, () => lattice_less as TrajectoryFrame, `run`, 1),
    ).rejects.toThrow(`Failed to serialize trajectory frame 1:`)
  })
})

const trajectory = trajectory_from_frames(frames)
const plot_metadata: TrajectoryMetadata[] = [
  { frame_number: 0, step: 0, properties: { energy: -10.5, force_max: 0.25 } },
  { frame_number: 1, step: 5, properties: { energy: -11.25, force_max: 0.1 } },
  { frame_number: 2, step: 9, properties: { energy: -11.5, force_max: 0.01 } },
]

const run_without_properties = with_property_rows(trajectory, [])

test.each([`extXYZ`, `POSCAR`, `properties`] as const)(
  `%s export stops before reading another frame after cancellation`,
  async (format) => {
    const controller = new AbortController()
    const { signal } = controller
    const cancelled = new Error(`cancelled`)
    const resolve_frame = vi.fn(async (idx: number, read_signal?: AbortSignal) => {
      expect(read_signal?.aborted).toBe(false)
      if (idx === 1) controller.abort(cancelled)
      return frames[idx]
    })
    const progress = vi.fn()
    const write = {
      extXYZ: () =>
        stream_extxyz_frame_range(0, 2, resolve_frame, progress, signal).pipeTo(
          new WritableStream(),
        ),
      POSCAR: () =>
        create_poscar_frame_range_zip(0, 2, resolve_frame, `run`, 3, progress, signal),
      properties: () =>
        collect_frame_property_rows(
          0,
          2,
          resolve_frame,
          run_without_properties,
          progress,
          signal,
        ),
    }[format]
    await expect(write()).rejects.toBe(cancelled)
    expect(resolve_frame.mock.calls.map(([idx]) => idx)).toEqual([0, 1])
    for (const [, read_signal] of resolve_frame.mock.calls)
      expect(read_signal?.reason).toBe(cancelled)
    resolve_frame.mockClear()
    await expect(write()).rejects.toBe(cancelled)
    expect(resolve_frame).not.toHaveBeenCalled()
    expect(progress).toHaveBeenCalledExactlyOnceWith(1, 3)
  },
)

describe(`collect_frame_property_rows`, () => {
  test(`one row per frame carrying the extractor's numbers`, async () => {
    const on_progress = vi.fn()
    const table = await collect_frame_property_rows(0, 2, resolver, trajectory, on_progress)
    expect(table.source).toBe(`properties`)
    // 0-based frame indices (the CSV/JSON writers number from 1); step stays the file's own
    // oxfmt-ignore
    expect(table.rows.map(({ frame, step }) => [frame, step])).toEqual([[0, 0], [1, 5], [2, 9]])
    expect(on_progress.mock.calls).toEqual([[3, 3]])
    expect(table.rows[0].properties).toMatchObject({
      energy: -10.5,
      force_max: 0.25,
      a: 5,
      b: 5,
      c: 5,
      alpha: 90,
      volume: 125,
    })
  })

  // An indexed trajectory holds only its first frames in memory; reading `frames` directly
  // would export a 1-row table for a 3-frame range.
  // oxfmt-ignore
  test.each([
    [`absent properties`, run_without_properties, make_async_resolver],
    [`sparse properties`, with_property_rows(trajectory, [plot_metadata[0], plot_metadata[2]]), () => vi.fn(resolver)],
  ] as const)(
    `resolves every indexed frame with %s`,
    async (_description, run, make_resolver) => {
      const resolver_spy = make_resolver()
      const { rows, source } = await collect_frame_property_rows(0, 2, resolver_spy, run)
      expect(source).toBe(`frames`)
      expect(rows).toHaveLength(3)
      expect(resolver_spy.mock.calls.map(([idx]) => idx)).toEqual([0, 1, 2])
      expect(rows.map(({ properties }) => properties.energy)).toEqual([-10.5, -11.25, -11.5])
      expect(rows[2].labels).toEqual({ icsd_id: `0042` })
    },
  )

  test(`reads run properties instead of frames when they cover the range`, async () => {
    let reads = 0
    const metadata = Array.from({ length: 1024 }, (_, idx) => ({
      ...plot_metadata[idx % plot_metadata.length],
      get frame_number() {
        reads++
        return idx
      },
    }))
    const run = with_property_rows(trajectory, metadata, metadata.length)
    reads = 0
    const spy_resolver = vi.fn(resolver)
    const on_progress = vi.fn()
    const { rows, source } = await collect_frame_property_rows(
      900,
      902,
      spy_resolver,
      run,
      on_progress,
    )
    expect(source).toBe(`properties`)
    expect(reads).toBeLessThan(32)
    expect(spy_resolver).not.toHaveBeenCalled()
    expect(on_progress.mock.calls).toEqual([[3, 3]])
    // oxfmt-ignore
    expect(rows.map(({ frame, step }) => [frame, step])).toEqual([[900, 0], [901, 5], [902, 9]])
    expect(rows[2].properties).toEqual({ energy: -11.5, force_max: 0.01 })
    // the property-row shortcut must not skip the resolver path's range check
    await expect(collect_frame_property_rows(2, 1, resolver, run)).rejects.toThrow(
      `Invalid trajectory frame range`,
    )
  })
})

const make_property_table = (
  rows: TrajectoryPropertyTable[`rows`],
): TrajectoryPropertyTable => ({
  start_frame: rows[0]?.frame ?? 0,
  end_frame: rows.at(-1)?.frame ?? 0,
  source: `frames`,
  rows,
})

describe(`frame_rows_to_csv`, () => {
  test(`heads every property column with its unit and writes one row per frame`, async () => {
    const table = await collect_frame_property_rows(0, 2, resolver, trajectory)
    const lines = frame_rows_to_csv(table).split(`\n`)
    expect(lines[0]).toBe(
      `frame,step,energy (eV),force_max (eV/Å),volume (Å³),a (Å),b (Å),c (Å),` +
        `alpha (°),beta (°),gamma (°),density (g/cm³),icsd_id`,
    )
    expect(lines).toHaveLength(4) // header + 3 frames
    expect(lines[1].startsWith(`1,0,-10.5,0.25,125,5,5,5,90,90,90,`)).toBe(true)
    expect(lines[3].startsWith(`3,9,-11.5,0.01,`)).toBe(true)
    expect(lines[3].endsWith(`,0042`)).toBe(true)
  })

  // rows_to_csv keys off the first row alone, so a property only later frames carry would
  // otherwise vanish from the file entirely. An integer-like key stays behind frame and step.
  test(`aligns missing and unitless property columns across frames`, () => {
    const table = make_property_table([
      { frame: 0, step: 0, properties: { frame: 999, step: 999, energy: -1, 2: 5 } },
      {
        frame: 1,
        step: 1,
        properties: { energy: -2, temperature: 300, some_custom_prop: 1.5 },
        labels: { frame: `last`, 'energy (eV)': `hot, cold`, 'label:frame': `aliased` },
      },
    ])
    expect(frame_rows_to_csv(table).split(`\n`)).toEqual([
      `frame,step,2,property:frame,property:step,energy (eV),temperature (K),some_custom_prop,label:frame,label:energy (eV),label:label:frame`,
      `1,0,5,999,999,-1,,,,,`,
      `2,1,,,,-2,300,1.5,last,"hot, cold",aliased`,
    ])
  })
})

describe(`frame_rows_to_json`, () => {
  test(`pairs bare per-frame numbers with a units map and the range's provenance`, async () => {
    const table = await collect_frame_property_rows(1, 2, resolver, trajectory)
    const parsed = JSON.parse(frame_rows_to_json(table))
    expect(parsed.frame_range).toEqual([2, 3])
    expect(parsed.n_frames).toBe(2)
    expect(parsed.source).toBe(`properties`)
    expect(parsed.units).toMatchObject({
      energy: `eV`,
      force_max: `eV/Å`,
      volume: `Å³`,
      alpha: `°`,
    })
    expect(parsed.rows).toHaveLength(2)
    expect(parsed.rows[0]).toMatchObject({ frame: 2, step: 5, energy: -11.25, volume: 125 })
  })

  // Identity, numeric properties and labels can each use the same name.
  test(`records properties as the source when the table came from them`, async () => {
    const colliding = trajectory_from_frames(frames, {
      properties: plot_metadata.map((row) => ({
        ...row,
        properties: { ...row.properties, frame: 999, step: 999 },
        labels: { step: `iteration`, energy: `potential` },
      })),
    })
    const parsed = JSON.parse(
      frame_rows_to_json(await collect_frame_property_rows(0, 2, resolver, colliding)),
    )
    expect(parsed.source).toBe(`properties`)
    expect(parsed.units).toEqual({ energy: `eV`, force_max: `eV/Å` })
    expect(parsed.rows).toEqual(
      plot_metadata.map(({ frame_number, step, properties }) => ({
        ...properties,
        frame: frame_number + 1,
        step,
        'property:frame': 999,
        'property:step': 999,
        'label:step': `iteration`,
        'label:energy': `potential`,
      })),
    )
  })
})

describe(`TrajectoryExportPane property export`, () => {
  afterEach(() => {
    document.body.replaceChildren()
    vi.mocked(download).mockClear()
    vi.mocked(trajectory_video.record_video).mockClear()
    vi.mocked(navigator.clipboard.writeText).mockClear()
    vi.unstubAllGlobals()
  })

  const open_pane = (props: ComponentProps<typeof TrajectoryExportPane>) =>
    mount(TrajectoryExportPane, {
      target: document.body,
      props: Object.defineProperties(
        { export_pane_open: true, filename: `run.extxyz` },
        Object.getOwnPropertyDescriptors(props),
      ),
    })

  // finds a button by its accessible name: aria-label, else its text
  const click = async (name: string) => {
    const button = await vi.waitFor(() => {
      const found = [...document.querySelectorAll(`button`)].find(
        (btn) => (btn.getAttribute(`aria-label`) ?? btn.textContent?.trim()) === name,
      )
      if (!found || found.disabled) throw new Error(`${name} button not ready`)
      return found
    })
    button.dispatchEvent(new Event(`click`, { bubbles: true }))
  }

  test(`static capture pauses playback until frame preparation settles, even on failure`, async () => {
    const resume = vi.fn()
    const pause_playback = vi.fn(() => resume)
    const pending = Promise.withResolvers<undefined>()
    const pane = open_pane({
      run: trajectory,
      wrapper: document.createElement(`div`),
      export_formats: [`svg`],
      pause_playback,
      prepare_display_frame: () => pending.promise,
    })
    await click(`Download SVG`)
    await vi.waitFor(() => expect(pause_playback).toHaveBeenCalledOnce())
    expect(resume).not.toHaveBeenCalled()
    pending.reject(new Error(`overlay failed`))
    await vi.waitFor(() => expect(resume).toHaveBeenCalledOnce())
    expect(download).not.toHaveBeenCalled()
    await unmount(pane)
  })

  test(`static capture without a run skips frame preparation`, async () => {
    const error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
    const prepare_display_frame = vi.fn(() => Promise.resolve())
    const pane = open_pane({
      wrapper: document.createElement(`div`),
      export_formats: [`svg`],
      prepare_display_frame,
    })
    await click(`Download SVG`)
    // happy-dom has no layout, so the capture itself fails after the step under test
    await vi.waitFor(() => expect(error_spy).toHaveBeenCalled())
    expect(prepare_display_frame).not.toHaveBeenCalled()
    error_spy.mockRestore()
    await unmount(pane)
  })

  // download() also takes Blobs (the POSCAR zip); a CSV/JSON export handing one over would
  // stringify to `[object Blob]` in the saved file. Waits for the single download and checks
  // its filename and MIME type when given.
  const downloaded_text = async (...file: [name: string, mime: string] | []) => {
    await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1))
    const [content, ...saved_as] = vi.mocked(download).mock.calls[0]
    if (file.length) expect(saved_as).toEqual(file)
    // extXYZ alone is a Blob of text parts (a long run's text outgrows one string)
    const is_extxyz = content instanceof Blob && String(saved_as[0]).endsWith(`.extxyz`)
    const text = is_extxyz ? await content.text() : content
    if (typeof text !== `string`) throw new TypeError(`expected text, got ${typeof content}`)
    return text.split(`\n`)
  }

  // POSCAR cannot write a frame without a cell, so the button refuses before the click rather
  // than failing partway through a zip the user is already waiting on
  // oxfmt-ignore
  test.each([
    null,
    [[NaN, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[1, 0, 0], [0, 1, 0], [0, 0, 0]],
  ])(`refuses exports requiring the invalid lattice %s`, async (matrix) => {
    const molecule = {
      ...trajectory,
      preview: {
        ...trajectory.preview,
        structure: {
          sites: trajectory.preview.structure.sites.map(({ abc: _abc, ...site }) => site),
          ...(matrix && { lattice: { matrix } }),
        } as Crystal,
      },
    }
    open_pane({ run: molecule })
    const poscar = doc_query<HTMLButtonElement>(`button[aria-label="Download POSCAR ZIP"]`)
    expect(poscar.disabled).toBe(true)
    expect(poscar.title).toContain(`unit cell`)
    const hint_id = poscar.getAttribute(`aria-describedby`)
    expect(hint_id).toBeTypeOf(`string`)
    expect(document.querySelector(`[id="${hint_id}"]`)?.textContent).toContain(`unit cell`)
    expect(document.body.textContent).toContain(
      matrix
        ? matrix[2][2] === 0
          ? `nonsingular unit cell`
          : `finite 3x3 lattice matrix`
        : `this structure has no lattice`,
    )
    const xyz = doc_query<HTMLButtonElement>(`button[aria-label="Download extXYZ"]`)
    expect(xyz.disabled).toBe(Boolean(matrix?.flat().some((value) => !Number.isFinite(value))))
    if (xyz.disabled) {
      expect(xyz.title).toContain(`finite 3x3 lattice matrix`)
      expect(
        document.querySelector(`[id="${xyz.getAttribute(`aria-describedby`)}"]`)?.textContent,
      ).toContain(`finite 3x3 lattice matrix`)
    }
    // Preview is frame index 0 (shown as frame 1); excluding it must allow the valid rest.
    const start_input = doc_query<HTMLInputElement>(`.settings-section input[type="number"]`)
    set_input(start_input, `2`)
    await tick()
    expect(poscar.disabled).toBe(false)
    expect(xyz.disabled).toBe(false)
    await click(`Download extXYZ`)
    const exported = parse_exported_frames((await downloaded_text()).join(`\n`))
    expect(exported.map(({ step }) => step)).toEqual([5, 9])
  })

  // the pane's own formats (trajectory files, videos) answer to export_formats and on_export
  // like the image ones
  test.each([
    [
      [`extxyz`, `webm`],
      [`extXYZ`, `WebM`],
    ],
    [[`png`], [`PNG`]],
  ] as const)(
    `export_formats=%j offers %j, which on_export takes`,
    async (formats, offered) => {
      vi.stubGlobal(`MediaRecorder`, { isTypeSupported: () => true })
      const wrapper = Object.assign(document.createElement(`div`), {
        className: `viewport-stage`,
      })
      wrapper.append(document.createElement(`canvas`))
      document.body.append(wrapper)
      vi.mocked(trajectory_video.record_video).mockImplementation(
        async (_canvas, _filename, options) => {
          await options?.on_save?.(new Blob([`video`], { type: `video/webm` }))
        },
      )
      const on_export = vi.fn()
      open_pane({
        run: trajectory,
        wrapper,
        on_step_change: vi.fn(),
        export_formats: formats,
        on_export,
      })
      await tick()
      const labels = [...document.querySelectorAll(`button[aria-label^="Download "]`)].map(
        (button) => button.getAttribute(`aria-label`)?.replace(`Download `, ``),
      )
      expect(labels).toEqual(offered)
      const has_video = offered.some((label) => label === `WebM`)
      // the video section and its settings come with the formats
      for (const text of [`Video · AV1`, `Video Settings`, `Plan camera flight`]) {
        expect(document.body.textContent.includes(text), text).toBe(has_video)
      }
      if (!has_video) return
      await click(`Download WebM`)
      await vi.waitFor(() => expect(on_export).toHaveBeenCalledOnce())
      await click(`Download extXYZ`)
      await vi.waitFor(() => expect(on_export).toHaveBeenCalledTimes(2))
      expect(
        on_export.mock.calls.map(([format, { filename, mime }]) => [format, filename, mime]),
      ).toEqual([
        [`webm`, `run.webm`, `video/webm`],
        [`extxyz`, `run.extxyz`, `chemical/x-xyz`],
      ])
      expect(download).not.toHaveBeenCalled()
    },
  )

  // a caller's export_filename names the files as given; only the source file's name is
  // cleaned up (extension dropped, unsafe characters replaced)
  test.each([
    [undefined, `run`],
    [`my run.v2`, `my run.v2`],
  ])(`export_filename=%j names the files %j`, async (export_filename, basename) => {
    open_pane({ run: trajectory, export_filename })
    await tick()
    const name = doc_query<HTMLInputElement>(`.export-destination input[type="text"]`)
    expect(name.value).toBe(basename)
    await click(`Download extXYZ`)
    await downloaded_text(`${basename}.extxyz`, `chemical/x-xyz`)
  })

  test.each([false, true])(
    `video export requires frame navigation=%s`,
    async (can_navigate) => {
      vi.stubGlobal(`MediaRecorder`, { isTypeSupported: () => true })
      const style = document.createElement(`style`)
      style.textContent = app_css
      document.body.append(style)
      const wrapper = document.createElement(`div`)
      const display_ready = Promise.withResolvers<undefined>()
      const prepare_display_frame = vi.fn(() => display_ready.promise)
      const resolve_frame = vi.fn((idx: number, signal?: AbortSignal) =>
        materialize_frame_result(trajectory.read_frame(idx, signal)),
      )
      const on_step_change = vi.fn()
      open_pane({
        run: trajectory,
        wrapper,
        on_step_change: can_navigate ? on_step_change : undefined,
        prepare_display_frame: can_navigate ? prepare_display_frame : undefined,
        resolve_frame,
      })
      await tick()
      for (const section of document.querySelectorAll(`.settings-section`)) {
        const styles = getComputedStyle(section)
        expect(styles.display).toBe(`flex`)
        expect(styles.flexDirection).toBe(`column`)
        expect(styles.gap).toBe(`6pt`)
      }
      const number_inputs = document.querySelectorAll<HTMLInputElement>(
        `.settings-section input[type="number"]`,
      )
      set_input(number_inputs[2], `45`)
      set_input(number_inputs[3], `1280`)
      await tick()
      await reset_section(`video settings`)
      // oxfmt-ignore
      expect([...number_inputs].slice(2).map((input) => input.value)).toEqual([`30`, `1920`, `1080`, `20`])
      expect(doc_query<HTMLButtonElement>(`button[aria-label="Download WebM"]`).disabled).toBe(
        true,
      )
      // a canvas outside the structure view (a plot's markers) is not what video records
      wrapper.append(document.createElement(`canvas`))
      await tick()
      expect(doc_query(`.export-info`).textContent).not.toContain(`•`)
      const canvas = document.createElement(`canvas`)
      const stage = Object.assign(document.createElement(`div`), {
        className: `viewport-stage`,
      })
      stage.append(canvas)
      wrapper.append(stage)
      // the size estimate in binary units, like the bytes it divides (format_bytes)
      await vi.waitFor(() =>
        expect(doc_query(`.export-info`).textContent).toMatch(/• ~[\d.]+ KiB/),
      )
      for (const label of [`extXYZ`, `POSCAR ZIP`, `CSV`, `JSON`, `WebM`, `MP4`]) {
        const button = doc_query<HTMLButtonElement>(`button[aria-label="Download ${label}"]`)
        expect(button.disabled, label).toBe(!can_navigate && [`WebM`, `MP4`].includes(label))
      }
      if (can_navigate) {
        const initial_info = doc_query(`.export-info`).textContent
        const replacement = document.createElement(`canvas`)
        replacement.width = 1000
        replacement.height = 1000
        canvas.replaceWith(replacement)
        await vi.waitFor(() =>
          expect(doc_query(`.export-info`).textContent).toBe(initial_info),
        )
        for (const [idx, [width, height, bitrate_mbps]] of [
          [640, 360, 8],
          [2560, 1440, 40],
        ].entries()) {
          for (const [offset, value] of [width, height, bitrate_mbps].entries()) {
            set_input(number_inputs[3 + offset], String(value))
          }
          await tick()
          for (const label of [`WebM`, `MP4`]) {
            vi.mocked(trajectory_video.record_video).mockClear()
            let captured = false
            if (idx === 0 && label === `WebM`)
              vi.mocked(trajectory_video.record_video).mockImplementationOnce(
                async (_canvas, _filename, options) => {
                  await options?.on_step?.(0)
                  captured = true
                },
              )
            const format = label.toLowerCase()
            await click(`Download ${label}`)
            await vi.waitFor(() =>
              expect(trajectory_video.record_video).toHaveBeenCalledExactlyOnceWith(
                replacement,
                `run.${format}`,
                expect.objectContaining({
                  format,
                  total_frames: 3,
                  fps: 30,
                  width,
                  height,
                  bitrate: bitrate_mbps * 1e6,
                }),
              ),
            )
            expect(navigator.clipboard.writeText).not.toHaveBeenCalled()
            if (idx === 0 && label === `WebM`) {
              expect(on_step_change).toHaveBeenCalledWith(0)
              expect(prepare_display_frame).toHaveBeenCalledWith(0, expect.any(AbortSignal))
              expect(resolve_frame).not.toHaveBeenCalled()
              expect(captured).toBe(false)
              display_ready.resolve(undefined)
              await vi.waitFor(() => expect(captured).toBe(true))
            }
          }
        }
        replacement.remove()
        await vi.waitFor(() =>
          expect(
            doc_query<HTMLButtonElement>(`button[aria-label="Download WebM"]`).disabled,
          ).toBe(true),
        )
      }
    },
  )

  test.each([
    [`video/webm;codecs=av1`, `WebM`],
    [`video/mp4;codecs=av01`, `MP4`],
    [`video/webm;codecs=vp9`, null],
    [`video/mp4;codecs=avc1`, null],
    [undefined, null],
  ])(`enables only AV1 exports with %s support`, async (supported_mime, enabled_label) => {
    vi.stubGlobal(
      `MediaRecorder`,
      supported_mime
        ? { isTypeSupported: (mime: string) => mime === supported_mime }
        : undefined,
    )
    const wrapper = Object.assign(document.createElement(`div`), {
      className: `viewport-stage`,
    })
    wrapper.append(document.createElement(`canvas`))
    open_pane({ run: trajectory, wrapper, on_step_change: vi.fn() })
    await tick()
    for (const label of [`WebM`, `MP4`]) {
      expect(
        doc_query<HTMLButtonElement>(`button[aria-label="Download ${label}"]`).disabled,
      ).toBe(label !== enabled_label)
    }
    // a container this browser cannot record says so in its tooltip, not in a warning box
    const tooltips = [...document.querySelectorAll<HTMLElement>(`.export-item.disabled`)].map(
      (item) => item.title,
    )
    expect(tooltips).toEqual(
      [`WebM`, `MP4`]
        .filter((label) => label !== enabled_label)
        .map((label) => `This browser does not record AV1 as ${label}`),
    )
    expect(document.querySelector(`.warning`)).toBeNull()
    expect(document.body.textContent.includes(`Video Settings`)).toBe(Boolean(enabled_label))
    expect(doc_query<HTMLButtonElement>(`button[aria-label="Download extXYZ"]`).disabled).toBe(
      false,
    )
  })

  test.each([
    [`success`, ``],
    [`failure`, `recording failed`],
    [`restore-null`, `Trajectory frame 3 is unavailable`],
    [`restore-error`, `restore failed`],
    [`cancel`, ``],
    [`cancel-read`, ``],
    [`unmount`, ``],
    [`unmount-restore`, ``],
    [`run-swap`, ``],
  ] as const)(
    `video export handles %s without downloading cancelled output`,
    async (outcome, error_message) => {
      vi.stubGlobal(`MediaRecorder`, { isTypeSupported: () => true })
      const error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
      const wrapper = Object.assign(document.createElement(`div`), {
        className: `viewport-stage`,
      })
      wrapper.append(document.createElement(`canvas`))
      const state = fromStore(writable(trajectory))
      let current_step_idx = 2
      const read = Promise.withResolvers<undefined>()
      const restore = Promise.withResolvers<undefined>()
      const on_step_change = vi.fn((idx: number) => {
        current_step_idx = idx
      })
      const resolve_frame = vi.fn(async (idx: number, signal?: AbortSignal) => {
        if (idx === 0 && signal) await read.promise
        if (idx === 2) {
          await restore.promise
          if (outcome === `restore-null`) return null
          if (outcome === `restore-error`) throw new Error(error_message)
        }
        return frames[idx]
      })
      let export_signal: AbortSignal | undefined
      vi.mocked(trajectory_video.record_video).mockImplementationOnce(
        async (
          _canvas,
          _filename,
          {
            signal,
            on_step,
            on_finish,
            on_save,
          }: Parameters<typeof trajectory_video.record_video>[2],
        ) => {
          export_signal = signal
          try {
            await on_step?.(0, signal)
            if (outcome === `failure`) throw new Error(`recording failed`)
            if ([`cancel`, `cancel-read`, `unmount`, `run-swap`].includes(outcome))
              await new Promise<void>((_resolve, reject) => {
                signal?.addEventListener(
                  `abort`,
                  () => reject(new DOMException(`cancelled`, `AbortError`)),
                  { once: true },
                )
              })
          } finally {
            await on_finish?.()
          }
          signal?.throwIfAborted()
          await on_save?.(new Blob([], { type: `video/webm` }))
        },
      )
      const pane = open_pane({
        get run() {
          return state.current
        },
        wrapper,
        current_step_idx,
        on_step_change,
        resolve_frame,
      })
      await click(`Download WebM`)
      await vi.waitFor(() => expect(resolve_frame).toHaveBeenCalledWith(0, export_signal))
      expect(
        document.querySelector(`.export-progress [role="status"]`)?.textContent,
      ).toContain(`Exporting WEBM`)
      const export_settled = vi.fn()
      const export_result = vi.mocked(trajectory_video.record_video).mock.results[0]
      void Promise.resolve(export_result.value).then(export_settled, export_settled)
      expect(current_step_idx).toBe(2)
      if (outcome === `cancel-read`) await click(`Cancel export`)
      read.resolve(undefined)
      if (outcome !== `cancel-read`) await vi.waitFor(() => expect(current_step_idx).toBe(0))
      if (outcome === `cancel`) await click(`Cancel export`)
      if (outcome === `unmount`) await unmount(pane)
      if (outcome === `run-swap`) {
        state.current = trajectory_from_frames(frames.slice(0, 1))
        await tick()
        await vi.waitFor(() => expect(export_signal?.aborted).toBe(true))
        expect(resolve_frame).toHaveBeenCalledOnce()
        expect(current_step_idx).toBe(0)
      } else if (outcome !== `unmount`) {
        await vi.waitFor(() =>
          expect(resolve_frame.mock.calls.some(([idx]) => idx === 2)).toBe(true),
        )
        const restore_signal = resolve_frame.mock.calls.find(([idx]) => idx === 2)?.[1]
        expect(restore_signal).toBeInstanceOf(AbortSignal)
        expect(restore_signal).not.toBe(export_signal)
        expect(restore_signal?.aborted).toBe(false)
        expect(current_step_idx).toBe(outcome === `cancel-read` ? 2 : 0)
        if (outcome === `unmount-restore`) {
          await unmount(pane)
          expect(restore_signal?.aborted).toBe(true)
        } else {
          restore.resolve(undefined)
          await vi.waitFor(() => expect(current_step_idx).toBe(2))
        }
      }
      await vi.waitFor(() => expect(export_settled).toHaveBeenCalledOnce())
      expect(download).toHaveBeenCalledTimes(outcome === `success` ? 1 : 0)
      if (outcome.startsWith(`unmount`)) {
        expect(current_step_idx).toBe(0)
        expect(resolve_frame).toHaveBeenCalledTimes(outcome === `unmount` ? 1 : 2)
        expect(on_step_change.mock.calls.map(([idx]) => idx)).toEqual([2, 0])
      }
      if (outcome === `cancel-read`) expect(on_step_change).not.toHaveBeenCalledWith(0)
      if (!outcome.startsWith(`unmount`)) {
        await vi.waitFor(() => expect(document.querySelector(`.export-progress`)).toBeNull())
        expect(
          document
            .querySelector(`.export-destination + [role="alert"]`)
            ?.textContent?.trim() ?? ``,
        ).toBe(error_message)
        resolve_frame.mockImplementation(async (idx) => frames[idx])
        await click(`Download WebM`)
        await vi.waitFor(() => expect(trajectory_video.record_video).toHaveBeenCalledTimes(2))
        await vi.waitFor(() => expect(document.querySelector(`.export-progress`)).toBeNull())
      }
      error_spy.mockRestore()
    },
  )

  test.each([`extXYZ`, `POSCAR ZIP`, `CSV`, `JSON`])(
    `cancelled %s exports never download`,
    async (format) => {
      const read = Promise.withResolvers<undefined>()
      const resolve_frame = vi.fn((idx: number) => read.promise.then(() => frames[idx]))
      open_pane({ run: run_without_properties, resolve_frame })
      await click(`Download ${format}`)
      await vi.waitFor(() => expect(resolve_frame).toHaveBeenCalledOnce())
      await click(`Cancel export`)
      read.resolve(undefined)
      await vi.waitFor(() => expect(document.querySelector(`.export-progress`)).toBeNull())
      expect(resolve_frame).toHaveBeenCalledOnce()
      expect(download).not.toHaveBeenCalled()
      expect(document.querySelector(`.export-destination + [role="alert"]`)).toBeNull()
    },
  )

  // Indexed runs must use resolve_frame to export every frame, not their in-memory window.
  test.each([
    [`stored properties`, trajectory, []],
    [`indexed frames`, run_without_properties, [0, 1, 2]],
  ] as const)(
    `downloads the whole frame range as CSV from %s after resetting the range`,
    async (_source, run, expected_reads) => {
      const resolve_frame = make_async_resolver()
      const state = fromStore(writable({ ...run, frame_count: 1 }))
      open_pane({
        get run() {
          return state.current
        },
        resolve_frame,
      })
      await tick()
      const reset_selector = `button[aria-label="Reset frame range to defaults"]`
      expect(document.querySelector(reset_selector)).toBeNull()
      state.current = run
      await tick()
      expect(document.querySelector(reset_selector)).toBeNull()

      const start_input = doc_query<HTMLInputElement>(`.settings-section input[type="number"]`)
      set_input(start_input, `2`)
      await tick()
      doc_query<HTMLButtonElement>(reset_selector).click()
      await tick()
      expect(document.querySelector(reset_selector)).toBeNull()

      await click(`Download CSV`)
      const lines = await downloaded_text(`run_frames_1-3.csv`, `text/csv`)
      expect(resolve_frame.mock.calls.map(([idx]) => idx)).toEqual(expected_reads)
      expect(lines).toHaveLength(4)
      expect(lines[0]).toContain(`energy (eV)`)
      expect(lines.slice(1).map((line) => line.split(`,`)[0])).toEqual([`1`, `2`, `3`])
    },
  )

  // The phonon explorer E2E drives this exact path (End Frame → Download extXYZ) to compare
  // frames, so the button name and the range it honours are a contract, not a detail
  test(`downloads only the selected frame range as extXYZ`, async () => {
    open_pane({ run: trajectory })
    await tick()
    const [, end_input] = document.querySelectorAll<HTMLInputElement>(
      `.settings-section input[type="number"]`,
    )
    set_input(end_input, `2`) // inclusive 1-based: frames 1-2
    await tick()

    await click(`Download extXYZ`)
    const lines = await downloaded_text(`run.extxyz`, `chemical/x-xyz`)
    const exported = parse_exported_frames(lines.join(`\n`))
    expect(exported.map(({ step }) => step)).toEqual([0, 5])
  })

  // with Save As, the dialog opens before any frame is serialized; dismissing it cancels the
  // export like the cancel button, without an error, and a picked file gets the extXYZ
  test.each([`dismissed`, `picked`] as const)(`Save As dialog %s`, async (outcome) => {
    const written: string[] = []
    const picker = vi.fn(async () => {
      if (outcome === `dismissed`) throw new DOMException(`Aborted`, `AbortError`)
      return {
        createWritable: async () =>
          new WritableStream<Uint8Array>({
            write: (chunk) => void written.push(new TextDecoder().decode(chunk)),
          }),
      }
    })
    vi.stubGlobal(`showSaveFilePicker`, picker)
    const error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
    const read_frame = vi.spyOn(trajectory, `read_frame`)
    open_pane({ run: trajectory })
    const ask = await vi.waitFor(() => {
      const found = [...document.querySelectorAll(`input[type="radio"]`)].find(
        (radio) => radio.parentElement?.textContent?.trim() === `Ask each time`,
      )
      if (!(found instanceof HTMLInputElement)) throw new TypeError(`Save As radio not ready`)
      return found
    })
    ask.click()
    await click(`Download extXYZ`)
    await vi.waitFor(() => expect(picker).toHaveBeenCalledOnce())
    expect(picker).toHaveBeenCalledWith(
      expect.objectContaining({ suggestedName: `run.extxyz` }),
    )
    if (outcome === `picked`)
      await vi.waitFor(() =>
        expect(parse_exported_frames(written.join(``)).map(({ step }) => step)).toEqual([
          0, 5, 9,
        ]),
      )
    else {
      // a macrotask drains the dismissal's rejection chain, then the DOM catches up
      await new Promise((resolve) => setTimeout(resolve, 0))
      await tick()
    }
    expect(
      document.querySelector(`.export-destination + [role="alert"]`)?.textContent?.trim() ??
        ``,
    ).toBe(``)
    expect(error_spy).not.toHaveBeenCalled()
    expect(download).not.toHaveBeenCalled()
    // no frame is read before the dialog is answered
    expect(written).toHaveLength(outcome === `picked` ? 3 : 0)
    if (outcome === `dismissed`) expect(read_frame).not.toHaveBeenCalled()
    else
      expect(picker.mock.invocationCallOrder[0]).toBeLessThan(
        read_frame.mock.invocationCallOrder[0],
      )
    error_spy.mockRestore()
    read_frame.mockRestore()
  })

  // Inputs show 1-based frames, and a newly loaded run (even one of the same length) starts
  // from its full range instead of inheriting the previous run's start
  test.each([3, 5])(`frame range resets on swapping in a %i-frame run`, async (next_count) => {
    const state = fromStore(writable(trajectory))
    open_pane({
      get run() {
        return state.current
      },
    })
    await tick()
    const number_inputs = () => [
      ...document.querySelectorAll<HTMLInputElement>(`.settings-section input[type="number"]`),
    ]
    const ranges = () => number_inputs().map(({ min, max, value }) => `${min}-${max}:${value}`)
    expect(ranges()).toEqual([`1-3:1`, `1-3:3`])
    set_input(number_inputs()[0], `2`)
    await tick()
    expect(ranges()).toEqual([`1-3:2`, `2-3:3`])
    state.current = trajectory_from_frames(
      Array.from({ length: next_count }, (_unused, idx) => frames[idx % frames.length]),
    )
    await tick()
    expect(ranges()).toEqual([`1-${next_count}:1`, `1-${next_count}:${next_count}`])
  })

  test(`copies JSON to the clipboard`, async () => {
    open_pane({ run: trajectory })
    await click(`Copy JSON to clipboard`)
    await vi.waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1))
    const parsed = JSON.parse(vi.mocked(navigator.clipboard.writeText).mock.calls[0][0])
    expect(parsed).toMatchObject({ frame_range: [1, 3], n_frames: 3, source: `properties` })
    expect(parsed.rows.map(({ energy }: { energy: number }) => energy)).toEqual([
      -10.5, -11.25, -11.5,
    ])
    expect(download).not.toHaveBeenCalled()
  })
})
