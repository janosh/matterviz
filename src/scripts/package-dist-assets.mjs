// Finishes svelte-package's dist/ for consumers (`pnpm package:dist`, before the elements build)
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { json_rows_expression } from '../vite-plugins.ts'

// svelte-package keeps the `data.json.gz` imports of src/lib/element/{data,core}.ts, which
// consumers can't load. Inline the table in their place as vite_plugin_json_gz serves it
// (every key, or a `?keys=` pick), so the shipped modules derive from the one table.
const gz_path = resolve(import.meta.dirname, `../lib/element/data.json.gz`)
const dist_dir = resolve(import.meta.dirname, `../../dist`)
const elements = JSON.parse(gunzipSync(readFileSync(gz_path)).toString(`utf8`))
for (const [file, from, to] of [
  [
    `data.js`,
    /import element_data from '\.\/data\.json\.gz';/,
    `const element_data = ${json_rows_expression(elements)};`,
  ],
  [
    `data.js`,
    /export \{ default \} from '\.\/data\.json\.gz';/,
    `export default element_data;`,
  ],
  [
    `core.js`,
    /import core_data from '#lib\/element\/data\.json\.gz\?keys=(?<keys>[\w,]+)';/,
    (...match) =>
      `const core_data = ${json_rows_expression(elements, match.at(-1).keys.split(`,`))};`,
  ],
]) {
  const path = `${dist_dir}/element/${file}`
  const source = readFileSync(path, `utf8`)
  if (!from.test(source))
    throw new Error(`${path}: expected svelte-package output to match ${from}`)
  writeFileSync(path, source.replace(from, to))
}

// svelte-package copies source specifiers (`./types.ts`, `#lib/math.ts` -> `../math.ts`)
// verbatim into dist/, and declaration emit adds extensionless `import("../math")` types. Point
// each at its shipped file (`.js`, `/index.js`) and fail on any that names none. tsconfig's
// rewriteRelativeImportExtensions can't: it rejects `.ts` on `#lib/*` (TS2877), skips .d.ts.
// Then fail on repo-private specifiers left behind: svelte-package only rewrites default and
// namespace imports whose identifier is letters+digits, so e.g.
// `import element_data from '#lib/...'` would ship an unresolvable '#lib' import, as would a
// template-literal import() specifier (only import() takes one, so a comment like
// "from `#lib/x.ts`" doesn't count). This runs
// before `vp build` writes dist/elements, so that bundle goes unscanned: vite resolves every
// import into it, leaving no specifiers to leak (0 matches today).
const relative_import =
  /(?<keyword>\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(?<quote>['"`])(?<specifier>\.{1,2}\/[^'"`?$]*)\k<quote>/gu
const private_import =
  /(?:\bfrom\s*['"]|\bimport\s+['"]|\bimport\s*\(\s*['"`])(?<specifier>(?:#\w|\$app\/|\$lib|\$env\/)[^'"`]*)['"`]/gu
const leaks = []
const is_file = (path) => statSync(path, { throwIfNoEntry: false })?.isFile()
for (const entry of readdirSync(dist_dir, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(?:js|ts|svelte)$/u.test(entry.name)) continue
  const file = resolve(entry.parentPath, entry.name)
  const code = readFileSync(file, `utf8`)
  const specified = code.replaceAll(relative_import, (...args) => {
    const { keyword, quote, specifier } = args.at(-1)
    const js_specifier = specifier.replace(/(?<!\.d)\.ts$/u, `.js`)
    const target = resolve(dirname(file), js_specifier)
    const suffix = [``, `.js`, `/index.js`].find((ext) => is_file(target + ext))
    if (suffix === undefined) throw new Error(`${file}: no file for import '${specifier}'`)
    return `${keyword}${quote}${js_specifier}${suffix}${quote}`
  })
  if (specified !== code) writeFileSync(file, specified)
  for (const match of specified.matchAll(private_import))
    leaks.push(`${file.slice(dist_dir.length + 1)}: ${match.groups.specifier}`)
}
if (leaks.length) {
  throw new Error(`dist/ has ${leaks.length} unresolved private imports:\n${leaks.join(`\n`)}`)
}
