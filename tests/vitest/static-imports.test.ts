// Guards consumer bundle size: modules every plot and table imports must not statically
// reach heavy modules. A static import keeps a module in the importer's chunk even when
// the importing code path never runs (element/data.ts builds lookup tables at load time,
// so bundlers cannot drop it), which put three.js and the full element dataset into
// every 2D plot page.
import { readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  isExportDeclaration,
  isImportDeclaration,
  isNamedImports,
  ScriptKind,
  SyntaxKind,
  type StringLiteral,
} from 'tsrs/ast'
import { API } from 'tsrs/sync'
import { afterAll, describe, expect, it } from 'vite-plus/test'

const lib_dir = resolve(import.meta.dirname, `../../src/lib`)
const HEAVY_PACKAGES = [`three`, `@threlte/`]
// tsrs parses in its own process, closed after the tests
const api = new API()
afterAll(() => api.close())

// Runtime import specifiers of a module, parsed (not regex-matched): `import type`,
// `export type` and all-type named imports are erased; dynamic import() is lazy.
function runtime_imports(file: string, text = readFileSync(file, `utf8`)): string[] {
  const scripts = file.endsWith(`.svelte`)
    ? [...text.matchAll(/<script\b[^>]*>(?<body>[\s\S]*?)<\/script>/gu)].map(
        (match) => match.groups?.body ?? ``,
      )
    : [text]
  return scripts.flatMap((script) => {
    using parsed = api.createSourceFile(file, script, { scriptKind: ScriptKind.TS })
    return parsed.sourceFile.statements.flatMap((stmt) => {
      if (isImportDeclaration(stmt)) {
        const clause = stmt.importClause
        const bindings = clause?.namedBindings
        const all_named_type_only =
          clause !== undefined &&
          !clause.name &&
          bindings !== undefined &&
          isNamedImports(bindings) &&
          bindings.elements.length > 0 &&
          bindings.elements.every((element) => element.isTypeOnly)
        const type_only =
          clause?.phaseModifier === SyntaxKind.TypeKeyword || all_named_type_only
        return type_only ? [] : [(stmt.moduleSpecifier as StringLiteral).text]
      }
      if (isExportDeclaration(stmt) && stmt.moduleSpecifier && !stmt.isTypeOnly)
        return [(stmt.moduleSpecifier as StringLiteral).text]
      return []
    })
  })
}

// local file for `#lib/…` and relative specifiers, null for packages; throws on a local
// specifier that doesn't resolve, so the walk can't silently skip part of the graph
function resolve_local(with_query: string, from_file: string): string | null {
  const spec = with_query.replace(/\?.*$/u, ``) // `?keys=` picks of a .json.gz
  if (!spec.startsWith(`#`) && !spec.startsWith(`.`)) return null
  if (spec.startsWith(`#`) && !spec.startsWith(`#lib/`))
    throw new Error(`${from_file}: unhandled import alias ${spec}`)
  const base = spec.startsWith(`#lib/`)
    ? resolve(lib_dir, spec.slice(5))
    : resolve(dirname(from_file), spec)
  const stem = base.replace(/\.js$/u, ``)
  const found = [base, `${stem}.ts`, `${stem}.svelte.ts`, `${stem}/index.ts`].find((path) =>
    statSync(path, { throwIfNoEntry: false })?.isFile(),
  )
  if (!found) throw new Error(`${from_file}: cannot resolve ${spec}`)
  return found
}

// every module and package specifier statically reachable from `entry`
function static_closure(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>()
  const packages = new Set<string>()
  const queue = [resolve(lib_dir, entry)]
  while (queue.length) {
    const file = queue.pop()
    if (!file || files.has(file)) continue
    files.add(file)
    if (!/\.(?:ts|svelte)$/u.test(file)) continue
    for (const spec of runtime_imports(file)) {
      const local = resolve_local(spec, file)
      if (local) queue.push(local)
      else packages.add(spec)
    }
  }
  return { files, packages }
}

describe(`static import graph`, () => {
  // the formula sanitizer and the export pane plots and tables import directly. (Plot components themselves
  // reach element data through unused barrel re-exports, which bundlers prune.)
  it.each([`sanitize.ts`, `io/ExportPane.svelte`])(
    `%s reaches neither three.js nor the element dataset`,
    (entry) => {
      const { files, packages } = static_closure(entry)
      expect(files.size).toBeGreaterThan(1) // the walker followed imports
      const heavy = [...packages].filter((pkg) =>
        HEAVY_PACKAGES.some((prefix) => pkg.startsWith(prefix)),
      )
      expect(heavy).toStrictEqual([])
      expect(files.has(resolve(lib_dir, `element/data.ts`))).toBe(false)
    },
  )

  // modules that workers bundle read element/core.ts: the full table is 115 kB per worker
  it.each([
    `composition/format.ts`,
    `composition/parse.ts`,
    `structure/bonding.ts`,
    `structure/polyhedra.ts`,
    `structure/density.ts`,
    `convex-hull/helpers.ts`,
    `synthesis-planning/phases.ts`,
    `file-viewer/parse-worker.ts`,
  ])(`%s does not reach the full element dataset`, (entry) => {
    const { files } = static_closure(entry)
    expect(files).toContain(resolve(lib_dir, `element/core.ts`))
    expect(files).not.toContain(resolve(lib_dir, `element/data.ts`))
  })

  // HDF5 files are rare: open_trajectory loads the parsers on demand, and callers telling its
  // errors apart import them from hdf5-errors.ts
  it(`trajectory/open.ts loads the HDF5 trajectory parsers only on demand`, () => {
    const { files } = static_closure(`trajectory/open.ts`)
    expect(files).toContain(resolve(lib_dir, `trajectory/parse/hdf5-errors.ts`))
    for (const lazy of [`parse/hdf5.ts`, `runs/hdf5.ts`, `parse/vaspout-h5.ts`])
      expect(files).not.toContain(resolve(lib_dir, `trajectory/${lazy}`))
  })

  // Parsing happens in workers: viewers given data, not files, need neither them nor the parsers
  it(`file-viewer/open.ts loads the parsers and their workers only on demand`, () => {
    const { files } = static_closure(`file-viewer/open.ts`)
    for (const lazy of [`file-viewer/parse-in-worker.ts`, `structure/parse.ts`])
      expect(files).not.toContain(resolve(lib_dir, lazy))
    expect(static_closure(`file-viewer/parse-in-worker.ts`).files).not.toContain(
      resolve(lib_dir, `file-viewer/parse.ts`),
    )
  })

  // the webview and JupyterLab load the viewer of the opened file's type
  it.each([
    `brillouin/BrillouinZone.svelte`,
    `convex-hull/ConvexHull.svelte`,
    `fermi-surface/FermiSurface.svelte`,
    `file-viewer/JsonBrowser.svelte`,
    `phase-diagram/IsobaricBinaryPhaseDiagram.svelte`,
    `xrd/XrdPlot.svelte`,
  ])(`file-viewer/main.ts loads %s only on demand`, (lazy) => {
    expect(static_closure(`file-viewer/main.ts`).files).not.toContain(resolve(lib_dir, lazy))
  })

  // Followed into direct imports only: barrels re-export these panes, which bundlers prune
  it.each([
    [`trajectory/Trajectory.svelte`, `./analysis-panes.ts`],
    [`trajectory/Trajectory.svelte`, `./TrajectoryDataInspector.svelte`],
    [`trajectory/TrajectoryExportPane.svelte`, `#lib/trajectory/file-export.ts`],
    [`structure/StructureControls.svelte`, `#lib/isosurface/IsosurfaceControls.svelte`],
    [`structure/StructureControls.svelte`, `#lib/isosurface/VolumeSliceControls.svelte`],
    [`structure/StructureControls.svelte`, `./TensorColors.svelte`],
    [`structure/StructureControls.svelte`, `./TensorOptions.svelte`],
  ])(`%s imports %s only on demand or as a type`, (entry, lazy) => {
    expect(runtime_imports(resolve(lib_dir, entry))).not.toContain(lazy)
  })

  it(`sees heavy imports where they exist and skips type-only and dynamic ones`, () => {
    expect(static_closure(`element/index.ts`).files).toContain(
      resolve(lib_dir, `element/data.ts`),
    )
    expect(static_closure(`scene/pan.ts`).packages).toContain(`three/webgpu`)
  })

  it.each([
    [`import type { A } from 'x'`, []],
    [`import { type A } from 'x'`, []],
    [`export type { A } from 'x'`, []],
    [`const mod = await import('x')`, []],
    [`import { type A, B } from 'x'`, [`x`]],
    [`import 'x'`, [`x`]],
    [`export { B } from 'x'`, [`x`]],
  ])(`runtime_imports(%j) is %j`, (text, expected) => {
    expect(runtime_imports(`fixture.ts`, text)).toStrictEqual(expected)
  })
})
