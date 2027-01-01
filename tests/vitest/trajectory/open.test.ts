import { materialize_frame, materialize_frame_result } from '#lib/trajectory/frame.ts'
import type { NumericFrame } from '#lib/trajectory/frame.ts'
// open_trajectory: one entry point, one loading policy. The indexing threshold, progressive
// plot rows, progress/abort, JSON run metadata and HDF5 handle lifetime. The per-format
// parser behaviour (and the fixture table over every sample file) lives in parsers.test.ts.
import type { TrajectoryRun } from '#lib/trajectory/index.ts'
import { open_trajectory, trajectory_from_json } from '#lib/trajectory/open.ts'
import { read_ase_header } from '#lib/trajectory/parse/ase.ts'
import { DEFAULTS } from '#lib/settings.ts'
import { describe, expect, it, onTestFinished, test } from 'vite-plus/test'
import { read_binary_test_file } from '../test-fixtures.ts'
import { synthetic_extxyz } from './fixtures.ts'

const open = async (
  source: string | ArrayBuffer | Blob,
  filename?: string,
  options: Parameters<typeof open_trajectory>[1] = {},
): Promise<TrajectoryRun> => {
  const run = await open_trajectory(source, { filename, ...options })
  onTestFinished(() => run.dispose())
  return run
}

describe(`loading policy`, () => {
  const text = synthetic_extxyz(30, 20)

  it.each([`none`, `batch`, `completion`, `both`])(
    `extracts all indexed plot rows with %s subscriber errors`,
    async (failure) => {
      const long = synthetic_extxyz(2100, 3)
      const lazy = await open(long, `long.extxyz`, { index_above_bytes: 0 })
      expect(lazy.properties.complete).toBe(false)
      expect(lazy.properties.rows).toHaveLength(0)
      expect(lazy.preview.structure.sites).toHaveLength(3)
      if (failure !== `none`)
        lazy.properties.subscribe((_batch, complete) => {
          const phase = complete ? `completion` : `batch`
          if (failure === `both` || failure === phase) {
            throw new Error(`Observer failed at ${phase}`)
          }
        })
      const seen: [number, boolean][] = []
      lazy.properties.subscribe((batch, complete) => seen.push([batch.length, complete]))
      await lazy.properties.done
      // Completion resolves before its listeners run; let the terminal catch report errors.
      await Promise.resolve()
      for (const phase of [`batch`, `completion`]) {
        expect(
          lazy.warnings.some((warning) => warning.includes(`Observer failed at ${phase}`)),
        ).toBe(failure === phase || failure === `both`)
      }
      // Every batch follows the preview; a time budget can yield before the 2000-row ceiling.
      expect(seen.at(-1)).toStrictEqual([0, true])
      const batches = seen.slice(0, -1)
      expect(batches.every(([size, complete]) => size > 0 && size <= 2000 && !complete)).toBe(
        true,
      )
      expect(batches.reduce((total, [size]) => total + size, 0)).toBe(2100)
      expect(lazy.properties.rows).toHaveLength(2100)
      expect(lazy.properties.rows.at(-1)).toMatchObject({ frame_number: 2099, step: 20990 })
    },
  )

  it.each([`before scanning`, `after the first batch`])(
    `stops indexed property work when disposed %s`,
    async (phase) => {
      const lazy = await open(synthetic_extxyz(2100, 3), `long.extxyz`, {
        index_above_bytes: 0,
      })
      const seen: [number, boolean][] = []
      lazy.properties.subscribe((batch, complete) => {
        seen.push([batch.length, complete])
        if (!complete && phase === `after the first batch`) lazy.dispose()
      })
      if (phase === `before scanning`) lazy.dispose()
      await lazy.properties.done
      // Let the pending background turn observe disposal; no further source reads can land.
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(seen.at(-1)).toStrictEqual([0, true])
      expect(seen).toHaveLength(phase === `before scanning` ? 1 : 2)
      expect(lazy.properties.rows).toHaveLength(phase === `before scanning` ? 0 : seen[0][0])
    },
  )

  it.each([undefined, `frame.xyz`, `blob-id`])(
    `opens a single XYZ frame named %s, keeping its warnings, energy and unwrapped sites`,
    async (filename) => {
      // read like one frame of a longer file: the structure parser lost energy and wrapped -1 to 3
      const xyz = `1\nLattice="4 0 0 0 4 0 0 0 4" energy=-3.5 pbc="bogus"\nHe -1 0 0\n`
      const run = await open(xyz, filename)
      expect(run.frame_count).toBe(1)
      expect(run.provenance.format).toBe(`xyz`)
      expect(run.preview.structure.sites[0].xyz).toStrictEqual([-1, 0, 0])
      expect(run.properties.rows[0].properties.energy).toBe(-3.5)
      expect(run.warnings).toStrictEqual([expect.stringMatching(/^Invalid EXTXYZ pbc/)])
    },
  )

  // a 64 KiB sniff head cut inside frame 1's last atom line must not pass for one frame
  it(`opens both XYZ frames when the first sniff head ends inside frame 1`, async () => {
    const body = Array(2000).fill(`H 10.123456 1.000000 2.000000`).join(`\n`)
    const frame = `2000\n${`c`.repeat(2 ** 16 - 5 - body.length)}\n${body}` // 1 char past
    expect((await open(`${frame}\n${frame}\n`, `md.xyz`)).frame_count).toBe(2)
  })

  it.each([`info`, `calculator.`])(
    `indexes ASE energy fields stored in %s`,
    async (section) => {
      const original = read_binary_test_file(`ase-LiMnO2-chgnet-relax.traj`)
      const view = new DataView(original)
      const { offsets_pos } = read_ase_header(view)
      const frame_offset = Number(view.getBigInt64(offsets_pos + 8, true))
      const json_length = Number(view.getBigInt64(frame_offset, true))
      const header: Record<string, unknown> = JSON.parse(
        new TextDecoder().decode(new Uint8Array(original, frame_offset + 8, json_length)),
      )
      const energies = {
        energy_per_atom: -0.5,
        potential_energy: -4,
        kinetic_energy: 0,
        total_energy: -4,
      }
      header[section] = { ...(header[section] as Record<string, unknown>), ...energies }
      // Append a replacement header so every ndarray keeps its original byte offset.
      const json = new TextEncoder().encode(JSON.stringify(header))
      const bytes = new Uint8Array(original.byteLength + 8 + json.length)
      bytes.set(new Uint8Array(original))
      bytes.set(json, original.byteLength + 8)
      const { buffer } = bytes
      const patched = new DataView(buffer)
      patched.setBigInt64(offsets_pos + 8, BigInt(original.byteLength), true)
      patched.setBigInt64(original.byteLength, BigInt(json.length), true)
      const run = await open(buffer, `relax.traj`)
      expect(run.frame_count).toBe(2)
      await run.properties.done
      expect(run.properties.rows[1].properties).toMatchObject(energies)
    },
  )

  it(`reports progress and materialises below the DEFAULTS.trajectory threshold`, async () => {
    const stages: string[] = []
    const run = await open(text, `run.extxyz`, {
      on_progress: ({ stage, current }) => stages.push(`${Math.round(current)}:${stage}`),
    })
    expect(stages[0]).toMatch(/^0:Detecting/)
    expect(stages.at(-1)).toBe(`100:Complete`)
    expect(DEFAULTS.trajectory.index_above_bytes).toBeGreaterThan(1_000_000)
    expect(run.properties.complete).toBe(true)
  })

  it(`honours an already-aborted signal and an abort during text or HDF5 parsing`, async () => {
    const aborted = new AbortController()
    aborted.abort(new Error(`gone`))
    await expect(
      open_trajectory(text, { filename: `run.extxyz`, signal: aborted.signal }),
    ).rejects.toThrow(`gone`)
    // aborted from a progress report while the text parses, it rejects with that reason
    const late = new AbortController()
    const options = { signal: late.signal, on_progress: () => late.abort(new Error(`late`)) }
    await expect(open_trajectory(text, options)).rejects.toThrow(`late`)
    const controller = new AbortController()
    const pending = open_trajectory(read_binary_test_file(`gold-nanoparticle-md.h5`), {
      filename: `gold.h5`,
      signal: controller.signal,
      on_progress: () => controller.abort(new Error(`cancelled mid-parse`)),
    })
    await expect(pending).rejects.toThrow(`cancelled mid-parse`)
    // the aborted open must not leave its copy of the file in h5wasm's in-memory FS
    const { FS: file_system } = await (await import(`h5wasm`)).ready
    expect(
      file_system
        .readdir(file_system.cwd())
        .filter((name: string) => name.startsWith(`gold.h5`)),
    ).toStrictEqual([])
  })
})

describe(`JSON runs`, () => {
  const he_frame = (step: number, x_coord: number, energy: number) => ({
    step,
    structure: {
      sites: [{ species: [{ element: `He`, occu: 1 }], xyz: [x_coord, 0, 0], abc: [0, 0, 0] }],
    },
    metadata: { energy },
  })

  it(`keeps the frame metadata and run metadata of a { frames } payload`, async () => {
    const run = await open(
      JSON.stringify({
        frames: [he_frame(5, 0, -1), he_frame(6, 0.5, -2)],
        metadata: { note: `x` },
      }),
      `run.json`,
    )
    expect(run.metadata).toStrictEqual({ note: `x` })
    // oxfmt-ignore
    expect(run.properties.rows.map((row) => [row.step, row.properties.energy])).toStrictEqual([[5, -1], [6, -2]])
  })

  it(`trajectory_from_json builds the same run synchronously, with the structure parser's warnings`, () => {
    // singular: cart→frac warns and falls back to axis lengths
    // oxfmt-ignore
    const matrix = [[4, 0, 0], [8, 0, 0], [0, 0, 4]]
    const structure = { ...he_frame(0, 0, -1).structure, lattice: { matrix } }
    const run = trajectory_from_json([structure], { filename: `mem.json` })
    expect(run.frame_count).toBe(1)
    expect(run.provenance).toStrictEqual({ filename: `mem.json`, format: `json` })
    expect(run.warnings).toStrictEqual([expect.stringMatching(/^Singular JSON lattice/)])
  })

  // per-atom forces in frame metadata move to the sites, and force_max/force_norm are
  // recorded as the file parsers do; a given value wins
  it(`moves frame metadata forces to the sites with force stats`, () => {
    const frame = (metadata: Record<string, unknown>) => ({
      ...he_frame(0, 0, -1),
      structure: {
        sites: [0, 1].map((x_coord) => he_frame(0, x_coord, 0).structure.sites[0]),
      },
      metadata,
    })
    const forces = [
      [3, 4, 0],
      [0, 0, 0],
    ]
    const input = frame({ forces, force_max: 9 })
    const run = trajectory_from_json([input, frame({ force: forces }), frame({ force: [1] })])
    const frames = [0, 1, 2].map((idx) =>
      materialize_frame(run.read_frame(idx) as NumericFrame),
    )
    expect(frames[0].metadata).toStrictEqual({ force_max: 9, force_norm: Math.sqrt(12.5) })
    expect(frames[1].metadata).toStrictEqual({ force_max: 5, force_norm: Math.sqrt(12.5) })
    expect(frames[0].structure.sites.map((site) => site.properties.force)).toStrictEqual(
      forces,
    )
    expect(input.metadata).toStrictEqual({ forces, force_max: 9 }) // the input is not mutated
    // unusable forces stay in metadata with a warning
    expect(frames[2].metadata).toStrictEqual({ force: [1] })
    expect(run.warnings).toStrictEqual([
      `Ignoring trajectory frame 3 force: expected 2 finite 3-vectors, got 1`,
    ])
    expect(() => trajectory_from_json([frame({ force: forces, forces })])).toThrow(
      `trajectory frame 1 metadata has both 'force' and 'forces', keep one`,
    )
  })

  // oxfmt-ignore
  test.each([
    [`.xyz that is not XYZ`, `not xyz at all`, `broken.xyz`, /Failed to parse broken.xyz as XYZ/],
    [`truncated XYZ`, `2\ncomment\nHe 0 0 0`, `broken.xyz`,
      /Failed to parse broken.xyz as XYZ: Dropping truncated final XYZ frame 1 \(line 1\): 1 of 2 atom lines$/],
    // complete frames fail with their own error, not as a truncated one
    [`invalid XYZ coordinate`, `1\ncomment\nHe invalid 0 0`, `broken.xyz`,
      /as XYZ: XYZ frame 1 .*non-numeric coordinates/],
    [`unrecognized text`, `1\ncomment\nHe invalid 0 0`, `blob-id`, /Unsupported text format/],
    // bytes that are neither ASE nor HDF5 read as text, unless they look binary
    [`binary bytes under a text name`, new Blob([new Uint8Array([0, 1, 2, 0])]), `data.xyz`,
      /Unsupported binary format: data.xyz/],
    [`text bytes that parse as nothing`, new Blob([`x`]), `data.xyz`, /Failed to parse data.xyz/],
  ])(`rejects %s`, async (_label, content, filename, pattern) => {
    await expect(open_trajectory(content, { filename })).rejects.toThrow(pattern)
  })
})

describe(`HDF5`, () => {
  it(`rejects an unknown group path and a file with missing datasets`, async () => {
    await expect(
      open_trajectory(read_binary_test_file(`gold-nanoparticle-md.h5`), {
        filename: `gold.h5`,
        hdf5_group_path: `/nowhere`,
      }),
    ).rejects.toThrow(/Unknown HDF5 trajectory group \/nowhere/)
    await expect(
      open_trajectory(
        read_binary_test_file(
          `flame-water-cluster-bad-file.h5`,
          `tests/vitest/fixtures/trajectories`,
        ),
        { filename: `bad.h5` },
      ),
    ).rejects.toThrow(/Missing required dataset/i)
  })

  it(`keeps the h5wasm handle open for lazy reads until dispose`, async () => {
    const run = await open_trajectory(read_binary_test_file(`gold-nanoparticle-md.h5`), {
      filename: `gold.h5`,
    })
    expect((await materialize_frame_result(run.read_frame(99))).step).toBe(991)
    run.dispose()
    expect(() => materialize_frame_result(run.read_frame(5))).toThrow(/disposed/)
    expect(() => materialize_frame_result(run.read_frame(0))).toThrow(/disposed/)
    expect(run.preview.structure.sites).toHaveLength(55)
  })
})
