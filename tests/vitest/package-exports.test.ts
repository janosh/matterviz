import * as lib from '#lib'
import type { VacfInput, VacfOptions, VacfResult } from '#lib'
import type { WorkerClient, WorkerRequestOptions } from 'svelte-widgets/worker-client'
import type {
  DecorationSide,
  FreeAnnotationDecorationItem,
  PlotTitleLineKind,
} from '#lib/plot/index.ts'
import { resolve_plot_title } from '#lib/plot/index.ts'
import ChartShell from '#lib/plot/core/components/ChartShell.svelte'
import StructureBarPlot from '#lib/plot/bar/StructureBarPlot.svelte'
import type { Component, Snippet } from 'svelte'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  utimesSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { HullModel } from 'matterviz/convex-hull'
import type { StructureToolRun } from 'matterviz'
import type { StructureSettings, StructureToolProps } from 'matterviz/structure'
import { afterAll, describe, expect, expectTypeOf, test } from 'vite-plus/test'
import { preprocess } from 'svelte/compiler'
import { docs } from '../../vite.config.ts'

const repo_root = resolve(import.meta.dirname, `../..`)
const lib_dir = join(repo_root, `src/lib`)
const dist_dir = join(repo_root, `dist/src`)
const types_dir = join(repo_root, `dist/types`)
// `prepare` skips the svelte-package build whenever dist/ already exists (and always under
// MATTERVIZ_SKIP_PREPARE, which CI sets), so dist/ is an explicit build step there. Locally the
// built-output checks skip; CI builds dist first, so a missing dist there means the checks
// would silently stop running
const has_dist = existsSync(join(dist_dir, `index.js`))
if (!has_dist) {
  if (process.env.CI)
    throw new Error(`dist/ missing — run pnpm package:dist before the unit tests`)
  console.warn(`dist/ not built: skipping built-output checks (run \`pnpm package:dist\`)`)
}
const pkg = JSON.parse(readFileSync(join(repo_root, `package.json`), `utf8`)) as {
  exports: Record<string, string | Record<string, string>>
  sideEffects: string[]
  scripts: Record<string, string>
}

// Extensions svelte-package compiles (.ts/.svelte -> .js/.svelte) or copies verbatim into ./dist/src
const source_extensions = [`.ts`, `.svelte`, `.js`, `.mjs`]

// Map a built ./dist/* target back to candidate source files in src/lib, preserving the path
// structure exactly: ./dist/src/foo.js must originate from src/lib/foo.ts, NOT src/lib/foo/index.ts.
// This way an export pointing at a flat file when the source is a directory (or vice versa) fails.
// dist/elements is a vite bundle of the custom elements in src/elements, not svelte-package output
const bundled_dist_dirs: Record<string, string> = { elements: `src/elements/index.svelte.ts` }

function source_candidates(dist_target: string): string[] {
  const rel = dist_target
    .replace(/^\.\/dist\/(?:(?:src|types)\/)?/, ``)
    .replace(/\.d\.ts$/, ``)
  const bundle_source = bundled_dist_dirs[rel.split(`/`)[0]]
  if (bundle_source) return [join(repo_root, bundle_source)]
  if (/\.(?:css|json)$/.test(rel)) return [join(lib_dir, rel)] // assets copied verbatim
  const base = rel.replace(/\.(?:js|mjs|cjs)$/, ``)
  return source_extensions.map((ext) => join(lib_dir, `${base}${ext}`))
}

// Flatten every path-valued target across all export conditions (types/svelte/default/...)
const export_targets = Object.entries(pkg.exports).flatMap(([subpath, value]) =>
  (typeof value === `string` ? [value] : Object.values(value)).map((target) => ({
    subpath,
    target,
  })),
)

// Public module directories = any src/lib subfolder with an index.ts entry point
const module_dirs = readdirSync(lib_dir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(lib_dir, entry.name, `index.ts`)))
  .map((entry) => entry.name)

describe(`package.json exports`, () => {
  test(`reusable file-viewer barrel excludes the side-effectful webview bootstrap`, () => {
    const source = readFileSync(join(lib_dir, `file-viewer/index.ts`), `utf8`)
    expect(source).not.toMatch(/from\s+['"]\.\/main\.ts['"]/)
  })

  test.each([
    `./constants`,
    `./controls`,
    `./file-viewer/host-protocol`,
    `./file-viewer/host-transfer`,
    `./file-viewer/parse-in-worker`,
    `./file-viewer/webview`,
    `./host`,
    `./isosurface/compute`,
    `./isosurface/parse-vaspwave`,
    `./optimade`,
    `./sanitize`,
    `./settings`,
    `./shortcuts`,
    `./structure/export`,
    `./structure/measure`,
    `./theme/embedded`,
    `./trajectory/parse`,
  ])(`publishes dedicated subpath %s`, (subpath) => {
    expect(pkg.exports[subpath]).toBeDefined()
  })

  test.skipIf(!has_dist)(`the isosurface host entry runs in plain Node`, () => {
    const script = `
      import { prepare_geometry_grid, compute_isosurface_geometries, sample_volume_at_positions,
        parse_cube, cubic_surface_volume, sample_plane_slice, sample_remote_slice } from 'matterviz/isosurface/compute'
      const lattice = [[1,0,0],[0,1,0],[0,0,1]]
      const volume = { id: "density", lattice, origin: [0,0,0], dims: [2,2,2], order: 'z_fastest', periodic: false,
        values: new Float64Array([0,0,0,0,1,1,1,1]), data_range: { min: 0, max: 1, abs_max: 1, mean: 0.5 } }
      const job = { ...prepare_geometry_grid(volume, null), surfaces: [{ token: 'plane', isovalue: 0.5 }] }
      const [plane] = compute_isosurface_geometries({ volumes: [job] }).surfaces
      const plane_spec = { point: [0.5,0,0], normal: [1,0,0] }, resolution = [3,2]
      const slice = sample_plane_slice(volume, plane_spec, { resolution })
      const reply = sample_remote_slice(volume, { volume_id: volume.id, plane: plane_spec, resolution })
      console.log(JSON.stringify([[...sample_volume_at_positions(volume, plane.positions)], [...slice.data], [...reply]]))
    `
    const output = execFileSync(process.execPath, [`--input-type=module`, `-e`, script], {
      cwd: repo_root,
    })
    expect(JSON.parse(output.toString())).toEqual([
      Array(4).fill(0.5),
      Array(6).fill(0.5),
      Array(6).fill(0.5),
    ])
  })

  test(`plot publishes a curated core surface, never all of plot/core`, () => {
    // A blanket re-export would make tick math, layout solvers, pan/zoom internals and
    // decoration plumbing public API. Whole-core and single-module wildcards both leak;
    // only chart prop types and plot titles are sanctioned.
    const source = readFileSync(join(lib_dir, `plot/index.ts`), `utf8`)
    const wildcard = /export (?:type )?\*(?: as \w+)? from ['"](?<mod>\.\/core[\w/.-]*)['"]/g
    const core_wildcards = [...source.matchAll(wildcard)].map((match) => match.groups?.mod)
    expect(core_wildcards).toEqual([`./core/types.ts`, `./core/plot-title.ts`])
    expect(existsSync(join(lib_dir, `plot/core/index.ts`))).toBe(false)
    // and no subpath may reach plot/core the other way round
    expect(Object.keys(pkg.exports).filter((sub) => sub.startsWith(`./plot`))).toEqual([
      `./plot`,
    ])
  })

  test(`root barrel exposes headless hull and host prediction APIs`, () => {
    expect(lib.Structure).toBeTypeOf(`function`)
    expect(lib.Trajectory).toBeTypeOf(`function`)
    expect(lib.ConvexHull).toBeTypeOf(`function`)
    for (const name of [
      `StructureFileViewer`,
      `TrajectoryFileViewer`,
      `ConvexHull2D`,
      `ConvexHullCanvas`,
      `StructureBarPlot`,
    ]) {
      expect(lib).not.toHaveProperty(name)
    }
    expect(lib.compute_hull_model).toBeTypeOf(`function`)
    expectTypeOf<HullModel>().toHaveProperty(`entries`)
    expect(lib.structure_host_tool).toHaveProperty(`component`)
    expect(lib.prediction_to_json).toBeTypeOf(`function`)
    expect(lib.prediction_from_json).toBeTypeOf(`function`)
    expectTypeOf<lib.StructureToolRun>().toHaveProperty(`signal`)
    expectTypeOf<lib.StructureToolProps>().toHaveProperty(`start_run`)
    expectTypeOf<
      Extract<
        keyof StructureSettings,
        `structure` | `volumetric_data` | `measure_mode` | `selected_sites` | `orbit_controls`
      >
    >().toEqualTypeOf<never>()
  })

  test.skipIf(!has_dist).each([`matterviz`, `matterviz/structure`])(
    `built %s entry exposes structure viewing and host prediction APIs`,
    { timeout: 60_000 },
    async (entry) => {
      expect(import.meta.resolve(entry)).toContain(`/dist/`)
      const {
        Structure,
        compute_hull_model,
        structure_host_tool,
        prediction_to_json,
        prediction_from_json,
      } = await import(entry)
      expect(Structure).toBeTypeOf(`function`)
      if (entry === `matterviz`) expect(compute_hull_model).toBeTypeOf(`function`)
      expect(structure_host_tool).toHaveProperty(`component`, null)
      expect(prediction_to_json).toBeTypeOf(`function`)
      expect(prediction_from_json).toBeTypeOf(`function`)
      expectTypeOf<StructureToolRun>().toHaveProperty(`signal`)
      expectTypeOf<StructureToolProps>().toHaveProperty(`start_run`)
      expectTypeOf<StructureSettings>().toHaveProperty(`camera_position`)
    },
  )

  test(`plot keeps its selected public title and decoration exports`, () => {
    expectTypeOf<
      Extract<
        keyof lib.ScatterPlotOptions | keyof lib.BarPlotOptions | keyof lib.HistogramOptions,
        `series` | `width` | `height` | `wrapper` | `hovered`
      >
    >().toEqualTypeOf<never>()
    expectTypeOf<DecorationSide>().toEqualTypeOf<`top` | `right` | `bottom` | `left`>()
    expectTypeOf<FreeAnnotationDecorationItem[`kind`]>().toEqualTypeOf<`free-annotation`>()
    expectTypeOf<PlotTitleLineKind>().toEqualTypeOf<`title` | `subtitle`>()
    expect(resolve_plot_title({ text: `Title` }, { width: 100 }).title?.kind).toBe(`title`)
    // the picker behind interactive axis labels, for consumers' own property menus
    expect(lib.PopoverSelect).toBeTypeOf(`function`)
  })

  // The changelog promises the worker clients on the root barrel, typed by svelte-widgets'
  // `WorkerClient`; a client missing from its module barrel would only be reachable by
  // deep-importing a .svelte.ts file
  test(`root barrel publishes every compute_*_async worker client as a WorkerClient`, () => {
    for (const client of [
      lib.compute_msd_async,
      lib.compute_vacf_async,
      lib.compute_trajectory_spectroscopy_async,
      lib.compute_xrd_pattern_async,
      lib.compute_saed_pattern_async,
    ]) {
      expect(client).toBeTypeOf(`function`)
      expect(client.cancel).toBeTypeOf(`function`)
      expect(client.mount).toBeTypeOf(`function`)
      expect(client.holds).toBeTypeOf(`function`)
    }
    expectTypeOf(lib.compute_vacf_async).toExtend<
      WorkerClient<VacfInput, VacfOptions, VacfResult>
    >()
    expectTypeOf<WorkerRequestOptions>().toHaveProperty(`signal`)
    expectTypeOf<WorkerRequestOptions>().toHaveProperty(`on_progress`)
  })

  // A component whose children snippet takes arguments must omit the wrapper div's own
  // Snippet<[]> children from its rest props: the intersection makes a consumer's
  // {#snippet children(arg)} fail svelte-check. Checked at type level by svelte-check (lint
  // can't resolve .svelte types), over every root export plus components only reachable by path.
  test(`no component intersects its children snippet with Snippet<[]>`, () => {
    const components = { ...lib, ChartShell, StructureBarPlot }
    expect(components.BarPlot).toBeTypeOf(`function`)
    type ChildrenOf<Comp> =
      Comp extends Component<infer Props>
        ? Props extends { children?: infer Child }
          ? NonNullable<Child>
          : never
        : never
    // identical types, unlike mutual assignability (Snippet<[]> & Snippet<[A]> extends both)
    type Equals<Type_a, Type_b> =
      // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the identity idiom needs a fresh Probe per side
      (<Probe>() => Probe extends Type_a ? 1 : 2) extends <Probe>() => Probe extends Type_b
        ? 1
        : 2
        ? true
        : false
    // names whose children a no-argument snippet satisfies without being plain Snippet<[]>
    type Leaky<Comps> = {
      [Name in keyof Comps]: [ChildrenOf<Comps[Name]>] extends [never]
        ? never
        : ChildrenOf<Comps[Name]> extends Snippet
          ? Equals<ChildrenOf<Comps[Name]>, Snippet> extends true
            ? never
            : Name
          : never
    }[keyof Comps]
    expectTypeOf<Leaky<typeof components>>().toBeNever()
    // controls, so the check cannot pass by resolving nothing: the detector flags the bug's
    // shape and passes plain and argument-taking children, and real components resolve
    expectTypeOf<
      Leaky<{
        intersected: Component<{ children?: Snippet & Snippet<[number]> }>
        plain: Component<{ children?: Snippet }>
        with_args: Component<{ children?: Snippet<[number]> }>
      }>
    >().toEqualTypeOf<`intersected`>()
    expectTypeOf<ChildrenOf<typeof lib.BarPlot>>().not.toBeNever()
  })

  test.skipIf(!has_dist)(`worker-backed parser ships its sibling worker entries`, () => {
    for (const name of [`parse-worker`, `parse-hdf5-worker`])
      expect(existsSync(join(dist_dir, `file-viewer/${name}.js`)), name).toBe(true)
  })

  test.skipIf(!has_dist)(
    `dist/src/element/data.js inlines its JSON and keeps every data.ts export`,
    async () => {
      const src = readFileSync(join(repo_root, `src/lib/element/data.ts`), `utf8`)
      const src_exports = [...src.matchAll(/^export const (?<name>\w+)/gmu)].map(
        (match) => match.groups?.name,
      )
      expect(readFileSync(join(dist_dir, `element/data.js`), `utf8`)).not.toMatch(
        /from\s+['"][^'"]*\.json\.gz['"]/u,
      )
      const dist_module = await import(join(dist_dir, `element/data.js`))
      expect(new Set(Object.keys(dist_module))).toEqual(new Set([...src_exports, `default`]))
      // rebuilt from rows of values: every element as in the source table, absent keys absent
      expect(dist_module.default).toStrictEqual(lib.element_data)
      // ~139 KB with every NIST ionization stage (5430 values, ~24 KB)
      expect(statSync(join(dist_dir, `element/data.js`)).size).toBeLessThan(145_000)
    },
  )

  test.skipIf(!has_dist)(`every packaged component ships its type declaration`, () => {
    const missing = readdirSync(dist_dir, { recursive: true, encoding: `utf8` })
      .filter((entry) => entry.endsWith(`.svelte`))
      .filter(
        (entry) => !existsSync(join(types_dir, entry.replace(/\.svelte$/, `.d.svelte.ts`))),
      )
    expect(missing).toEqual([])
  })

  // svelte-package copies whatever sits in src/lib, gitignored or not: an ignored local dir
  // must never reach dist/ (and from there the npm tarball).
  // Untracked-but-not-ignored sources (new files awaiting a commit) count as sources.
  test.skipIf(!has_dist)(`every dist/src top-level entry comes from a src/lib source`, () => {
    const git_args = [
      `ls-files`,
      `--cached`,
      `--others`,
      `--exclude-standard`,
      `--`,
      `src/lib`,
    ]
    const source_stems = new Set(
      execFileSync(`git`, git_args, { cwd: repo_root, encoding: `utf8` })
        .split(`\n`)
        .filter(Boolean)
        // `utils.ts` -> utils, `state.svelte.ts` -> state.svelte, `Foo.svelte` -> Foo.svelte
        .map((file) =>
          file
            .slice(`src/lib/`.length)
            .split(`/`)[0]
            .replace(/\.(?:ts|js|mjs)$/, ``),
        ),
    )
    const orphans = readdirSync(dist_dir).filter(
      (entry) => !entry.startsWith(`.`) && !source_stems.has(entry.replace(/\.js$/, ``)),
    )
    expect(orphans, `dist/src entries without a src/lib source`).toEqual([])
  })

  // I/O-bound: importing the built structure export pulls in three.js
  test.skipIf(!has_dist)(
    `built structure export entry point retains strict public exports`,
    { timeout: 60_000 },
    async () => {
      const structure_export: Record<string, unknown> = await import(
        `${dist_dir}/structure/export.js`
      )
      expect(pkg.exports[`./structure/export`]).toEqual({
        types: `./dist/types/structure/export.d.ts`,
        default: `./dist/src/structure/export.js`,
      })
      expect(Object.keys(structure_export).toSorted()).toEqual(
        [
          `create_structure_filename`,
          `fractional_export_unavailable_reason`,
          `nearest_image`,
          `poscar_export_unavailable_reason`,
          `STRUCT_TEXT_FORMATS`,
          `structure_to_cif_str`,
          `structure_to_json_str`,
          `structure_to_poscar_str`,
          `structure_to_xyz_str`,
          `symmetrized_cif_unavailable_reason`,
          `XYZ_DISORDER_NOTE`,
          `xyz_export_unavailable_reason`,
          `xyz_writes_occu`,
        ].toSorted(),
      )
    },
  )

  test.skipIf(!has_dist)(
    `symmetry builds retain default and overridable WASM resolution`,
    () => {
      const source = readFileSync(join(dist_dir, `symmetry/analyze.js`), `utf8`)
      // with no source passed or registered (set_moyo_wasm_source), undefined must reach init()
      // untouched so wasm-bindgen resolves the .wasm next to its glue module (an asset the VS
      // Code and JupyterLab builds emit); the single-file anywidget build rewrites that
      // resolution to the pinned jsDelivr URL via the shared moyo plugin in src/vite-plugins.ts
      expect(source).toContain(`const module_or_path = registered_source`)
      expect(source).toMatch(
        /init\(module_or_path === undefined \? undefined : \{ module_or_path \}\)/,
      )
      expect(source).not.toContain(`moyo_wasm_bg.wasm`)
      const widget_config = readFileSync(
        `${repo_root}/extensions/anywidget/vite.config.ts`,
        `utf8`,
      )
      expect(widget_config).toContain(`vite_plugin_moyo_wasm_source(`)
      expect(widget_config).toContain(`https://cdn.jsdelivr.net/npm/@spglib/moyo-wasm@`)
    },
  )

  test(`embedded theme side effects stay isolated from the normal theme barrel`, () => {
    const source = readFileSync(join(lib_dir, `theme/index.ts`), `utf8`)
    expect(source).not.toContain(`./embedded`)
    // the exact list: the old themes.mjs side effect must not creep back in
    expect(pkg.sideEffects).toEqual([
      `**/*.css`,
      `**/file-viewer/main.*`,
      `**/file-viewer/parse-worker.*`,
      `**/theme/embedded.*`,
      `./dist/elements/**`,
    ])
  })

  test(`every export target points into ./dist`, () => {
    const stray = export_targets.filter(({ target }) => !target.startsWith(`./dist/`))
    expect(stray, `targets must be published from ./dist`).toEqual([])
  })

  // Nothing exported that doesn't exist: every target maps back to a real source file
  test.each(export_targets)(`"$subpath" -> $target has a source file`, ({ target }) => {
    const candidates = source_candidates(target)
    const found = candidates.some((path) => existsSync(path))
    const tried = candidates.map((path) => path.slice(repo_root.length + 1)).join(`, `)
    expect(found, `no source file for ${target} (tried ${tried})`).toBe(true)
  })

  // No folder missing: every src/lib/<dir>/index.ts module has a matching subpath export
  test.each(module_dirs)(`src/lib/%s/ is exposed via a subpath export`, (dir) => {
    expect(
      pkg.exports[`./${dir}`],
      `src/lib/${dir}/index.ts exists but "./${dir}" is missing from package.json exports`,
    ).toBeDefined()
  })
})

// Headings receive ids at runtime. Injecting them at build time would repeat one id per
// iteration for headings inside an {#each}, including in published components.
describe(`markdown preprocessor`, () => {
  const content = `<h3>Drop Structure File</h3>`

  test.each([
    `src/lib/brillouin/BrillouinZone.svelte`,
    `src/routes/test/+page.svelte`,
    String.raw`C:\repo\src\lib\brillouin\BrillouinZone.svelte`,
  ])(`%s retains unmodified headings`, async (path) => {
    const filename = path.startsWith(`src/`) ? join(repo_root, path) : path
    const result = await preprocess(content, docs.preprocess, { filename })
    expect(result.code).toBe(content)
  })

  test.skipIf(!has_dist)(`packaged components carry no injected heading ids`, () => {
    const with_ids = readdirSync(dist_dir, { recursive: true, encoding: `utf8` })
      .filter((entry) => entry.endsWith(`.svelte`))
      .filter((entry) => /<h[1-6][^>]*\bid=/.test(readFileSync(join(dist_dir, entry), `utf8`)))
    expect(with_ids, `heading ids leaked into the published package`).toEqual([])
  })
})

// A `github:janosh/matterviz#main` dependency has no dist/ (gitignored), so the root `prepare`
// hook must build it there, while dev-checkout and CI installs (dist present or
// MATTERVIZ_SKIP_PREPARE set) must stay at a bare `svelte-kit sync`. The script resolves the
// repo root from its own location, so a copy in a scratch tree exercises both dist states
// without touching the real dist/; `--dry-run` prints the commands instead of running them.
describe(`prepare hook`, () => {
  const scratch_root = mkdtempSync(join(tmpdir(), `matterviz-prepare-`))
  const script = join(scratch_root, `src/scripts/prepare.mjs`)
  cpSync(join(repo_root, `src/scripts/prepare.mjs`), script)
  cpSync(join(repo_root, `package.json`), join(scratch_root, `package.json`))
  afterAll(() => rmSync(scratch_root, { recursive: true, force: true }))

  const dry_run = (env: Record<string, string> = {}) => {
    const base_env = { ...process.env }
    delete base_env.MATTERVIZ_SKIP_PREPARE // the outer shell may set it
    return execFileSync(process.execPath, [script, `--dry-run`], {
      encoding: `utf8`,
      env: { ...base_env, ...env },
    })
      .trim()
      .split(`\n`)
  }
  test(`package.json and CI configure dependency preparation`, () => {
    expect(pkg.scripts.prepare).toBe(`node src/scripts/prepare.mjs`)
    // Git preparation strips lowercase npm_* variables before spawning npm install.
    const setup = readFileSync(join(repo_root, `.github/actions/setup/action.yml`), `utf8`)
    expect(setup).toMatch(/^\s+NPM_CONFIG_LEGACY_PEER_DEPS=true pnpm install /m)
  })

  test.each([
    [`dist/ missing`, {}, false, [`svelte-kit sync`, pkg.scripts[`package:dist`]]],
    [`dist/src/index.js present`, {}, true, [`svelte-kit sync`]],
    [
      `MATTERVIZ_SKIP_PREPARE=1 (CI setup action)`,
      { MATTERVIZ_SKIP_PREPARE: `1` },
      false,
      [`svelte-kit sync`],
    ],
  ])(`runs only what %s needs`, (_label, env, seed_dist, expected_cmds) => {
    const dist_entry = join(scratch_root, `dist/src/index.js`)
    if (seed_dist) {
      mkdirSync(join(scratch_root, `dist/src`), { recursive: true })
      writeFileSync(dist_entry, `export {}\n`)
    }
    try {
      expect(dry_run(env)).toEqual(expected_cmds)
    } finally {
      rmSync(dist_entry, { force: true })
    }
  })

  // a linked consumer imports dist/, so a source edit after the last build must not go unnoticed
  test.each([
    [`a source file newer than dist/`, 2000, true],
    [`dist/ newer than every source file`, -2000, false],
  ])(`warns on stderr when %s`, (_label, src_offset_ms, warns) => {
    const [dist_entry, source] = [
      join(scratch_root, `dist/src/index.js`),
      join(scratch_root, `src/lib/a.ts`),
    ]
    mkdirSync(join(scratch_root, `dist/src`), { recursive: true })
    mkdirSync(join(scratch_root, `src/lib`), { recursive: true })
    writeFileSync(dist_entry, `export {}\n`)
    writeFileSync(source, `export {}\n`)
    const now = Date.now() / 1000
    utimesSync(source, now + src_offset_ms / 1000, now + src_offset_ms / 1000)
    try {
      const result = spawnSync(process.execPath, [script, `--dry-run`], { encoding: `utf8` })
      expect([
        result.stdout.trim(),
        result.stderr.includes(`dist/ is older than src/lib`),
      ]).toEqual([`svelte-kit sync`, warns])
    } finally {
      rmSync(join(scratch_root, `dist`), { recursive: true, force: true })
      rmSync(join(scratch_root, `src/lib`), { recursive: true, force: true })
    }
  })
})
