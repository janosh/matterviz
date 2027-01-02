// Build helpers shared by root and extension Vite configs, outside the published src/lib.

import { globSync, readFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { Plugin } from 'vite'
import { COMPONENTS } from './elements/components.ts'

// tsrs reads .svelte files through a helper process (@sveltejs/ts-content-mapper), which loads
// Vite configs for their Svelte options. Vite+'s native module makes stdin blocking as it loads,
// and then a request that fills Node's 64 KiB read buffer exactly leaves the helper waiting for
// more input forever: lint and type checks hung in CI at random.
// Temporary: remove once importing vite-plus (1.12.0 as of writing) leaves stdin alone. The Svelte
// helper test in vite-plugins.test.ts passes without this block then.
if (process.argv[1]?.includes(`ts-content-mapper`)) {
  const { _handle } = process.stdin as { _handle?: { setBlocking?: (on: boolean) => void } }
  _handle?.setBlocking?.(false)
}

export const split_query = (path: string): [clean: string, query: string] => {
  const clean = path.replace(/\?.*$/, ``)
  return [clean, path.slice(clean.length)]
}

// package.json `imports` (`#lib/*` -> `./src/lib/*`), mapped here synchronously rather than
// through this.resolve(): awaiting a nested resolve inside resolveId hung the client build
// on CI runners with no error and no CPU use.
const repo_root = resolve(import.meta.dirname, `..`)
export const element_table_path = resolve(repo_root, `src/lib/element/data.json.gz`)
const { imports: subpath_imports }: { imports: Record<string, string> } = JSON.parse(
  readFileSync(`${repo_root}/package.json`, `utf8`),
)

const resolve_subpath_import = (specifier: string): string | null => {
  for (const [pattern, target] of Object.entries(subpath_imports)) {
    const prefix = pattern.endsWith(`/*`) ? pattern.slice(0, -1) : undefined
    if (prefix ? specifier.startsWith(prefix) : specifier === pattern) {
      return resolve(
        repo_root,
        prefix ? target.replace(`*`, specifier.slice(prefix.length)) : target,
      )
    }
  }
  return null
}

// Absolute path of a relative, absolute or `#` subpath-import specifier. `pre` plugins see
// subpath imports (#site/..., #lib/...) before Vite's resolver maps them via package.json
// `imports`, so they are mapped here instead of being joined onto the importer's directory.
export const resolve_specifier = (clean: string, importer?: string): string | null =>
  clean.startsWith(`#`)
    ? resolve_subpath_import(clean)
    : importer
      ? resolve(dirname(split_query(importer)[0]), clean)
      : clean

// Start with the widest row so optional columns retain their positions even when
// the first element lacks them (e.g. ionic_radii comes before shannon_radii).
const table_keys = (items: Record<string, unknown>[]) => {
  const rows = items.map(Object.keys).toSorted((left, right) => right.length - left.length)
  return [...new Set(rows.flat())]
}

// JS expression for an array of objects stored as one row of values per object under one list
// of keys (default: every key), rebuilt at load: key names repeated in every object were 40% of
// the element table. A key an object lacks is a hole in its row, so the rebuilt one lacks it too.
export const json_rows_expression = (
  items: Record<string, unknown>[],
  keys = table_keys(items),
): string => {
  const absent = keys.filter((key) => !items.some((item) => Object.hasOwn(item, key)))
  if (absent.length) throw new Error(`json_rows_expression: no object has key(s) ${absent}`)
  const rows = items.map(
    (item) =>
      `[${keys.map((key) => (Object.hasOwn(item, key) ? JSON.stringify(item[key]) : ``))}]`,
  )
  return `((keys) => [${rows}].map((row) => Object.fromEntries(Object.keys(row).map((idx) => [keys[idx], row[idx]]))))(${JSON.stringify(keys)})`
}

// Transparently import .json.gz files as ES modules, or with `?keys=a,b` only those keys of each
// object in an array (element/core.ts). Query-aware mode leaves ?raw and ?url to peer plugins
// and resolves relative importer paths.
export function vite_plugin_json_gz({
  resolve_queries = false,
}: { resolve_queries?: boolean } = {}): Plugin {
  let is_build = false
  // Path to read and keys to pick, or null when the id belongs to another plugin.
  const claim = (path: string): { clean: string; keys?: string[] } | null => {
    const [clean, query] = split_query(path)
    if (!clean.endsWith(`.json.gz`)) return null
    if (!query) return { clean }
    const params = new URLSearchParams(query)
    if (params.has(`raw`) || params.has(`url`)) return null
    const keys = params.get(`keys`)?.split(`,`)
    return keys || resolve_queries ? { clean, keys } : null
  }
  return {
    name: `vite-plugin-json-gz`,
    enforce: `pre`,
    configResolved(config) {
      is_build = config.command === `build`
    },
    resolveId: resolve_queries
      ? (source, importer) => {
          // Vite URLs (/src/..., /@fs/...) must go through Vite's resolver, including when
          // Vitest restores an importing module from its filesystem cache.
          if (!is_build && (!source.startsWith(`.`) || !importer)) return null
          const claimed = claim(source)
          const path = claimed && resolve_specifier(claimed.clean, importer)
          return path && claimed.keys ? `${path}?keys=${claimed.keys}` : path
        }
      : undefined,
    load(identifier) {
      const claimed = claim(identifier)
      if (!claimed) return null
      try {
        const data: unknown = JSON.parse(
          gunzipSync(readFileSync(claimed.clean)).toString(`utf-8`),
        )
        // Use the package's compact rows in direct builds too. Other JSON modules
        // still need Rolldown's JSON loader for import.meta.glob.
        if (claimed.keys || (is_build && resolve(claimed.clean) === element_table_path)) {
          const rows = data as Record<string, unknown>[] // ?keys= only makes sense on an array
          const code = `export default ${json_rows_expression(rows, claimed.keys)}`
          return { code, map: { mappings: `` } }
        }
        // Re-serialized compact: the fixtures are pretty-printed, and passing that through
        // shipped 15x the bytes (a 1 MB .json.gz hull dataset arrived as 77 MB of JS).
        const json_str = JSON.stringify(data)
        // Rolldown (production) needs moduleType:'json' for import.meta.glob
        // with import:'default' to properly unwrap the default export.
        // Dev/test server doesn't support moduleType, needs JS module format: a JSON.parse
        // string, which V8 parses several times faster than the same data as an object literal.
        if (is_build) return { code: json_str, moduleType: `json` }
        // an empty map, or dev appends an inline sourcemap embedding the whole dataset again
        const code = `export default JSON.parse(${JSON.stringify(json_str)})`
        return { code, map: { mappings: `` } }
      } catch (error) {
        return this.error(`Failed to decompress ${identifier}: ${error}`)
      }
    },
  }
}

// For `worker.plugins` of builds emitting each worker as one file, which inlines lazy imports:
// parse-in-worker.ts sends HDF5 only to parse-hdf5-worker.ts, so parse-worker.ts ships without
// h5wasm (~5 MB). Vite makes the plugins anew for every worker it bundles.
export const hdf5_free_parse_worker = (): Plugin => {
  let is_parse_worker = false
  return {
    name: `hdf5-free-parse-worker`,
    enforce: `pre`,
    buildStart({ input }) {
      is_parse_worker = Object.values(input).some((entry) =>
        /\/file-viewer\/parse-worker\.[jt]s/.test(entry),
      )
    },
    load: (identifier) =>
      is_parse_worker && identifier.includes(`/node_modules/h5wasm/`)
        ? `throw new Error('HDF5 files must go to parse-hdf5-worker')`
        : null,
  }
}

// Redirect bare `three` to the WebGPU compatibility shim without matching subpaths.
// Use a structural type because separate Vite/Vite+ Alias types exceed TS's instantiation depth.
export const three_compat_alias: { find: RegExp; replacement: string } = {
  find: /^three$/,
  replacement: resolve(import.meta.dirname, `lib/scene/three-compat.ts`),
}

// `matterviz` and `matterviz/*` (whole segments only) to the library source
export const matterviz_alias: { find: RegExp; replacement: string } = {
  find: /^matterviz(?=\/|$)/,
  replacement: resolve(import.meta.dirname, `lib`),
}

// #lib for builds outside SvelteKit (extensions), plus the three shim every bundle needs.
// Array form so `three` matches exactly — a string alias prefix-matches and would rewrite
// three/webgpu, three/tsl and three/examples/* too; `#lib` is meant to prefix-match.
export const lib_aliases: { find: string | RegExp; replacement: string }[] = [
  { find: `#lib`, replacement: resolve(import.meta.dirname, `lib`) },
  three_compat_alias,
]

// wasm-bindgen's moyo glue resolves moyo_wasm_bg.wasm next to itself, which bundlers that emit
// assets (the VS Code and JupyterLab builds) handle natively. A single-file bundle has no sibling
// asset, so this rewrites that lookup to `source` (a JS expression). Glue without the literal
// fails the build (else 404s). Hosts serving the WASM elsewhere call set_moyo_wasm_source.
const moyo_glue_url = `new URL('moyo_wasm_bg.wasm', import.meta.url)`
export const vite_plugin_moyo_wasm_source = (name: string, source: string) => ({
  name,
  enforce: `pre` as const,
  transform(code: string, identifier: string) {
    if (!identifier.includes(`@spglib/moyo-wasm/moyo_wasm.js`)) return null
    if (!code.includes(moyo_glue_url))
      throw new Error(`${name}: ${moyo_glue_url} not found in ${identifier}`)
    return { code: code.replace(moyo_glue_url, source), map: null }
  },
})

// The source-links index covers exports in .ts files. Keep Svelte declarations
// scoped to their component since e.g. Structure and Trajectory both define EventHandler.
const COMPONENT_TYPES_ID = `virtual:component-types`
export const component_types: Plugin = {
  name: `matterviz-component-types`,
  resolveId: (id) => (id === COMPONENT_TYPES_ID ? `\0${id}` : null),
  load(id) {
    if (id !== `\0${COMPONENT_TYPES_ID}`) return null
    const lines: Record<string, number> = {}
    // Top-level script declarations, excluding named type imports.
    const declaration =
      /^  (?:export )?(?:type|interface|enum) (?<name>[\w$]+)\s*(?:[=<{]|extends\b)/
    for (const file of globSync(`src/lib/**/*.svelte`, { cwd: repo_root })) {
      const path = resolve(repo_root, file)
      this.addWatchFile(path)
      const component = basename(file, `.svelte`)
      for (const [idx, line] of readFileSync(path, `utf8`).split(`\n`).entries()) {
        const name = declaration.exec(line)?.groups?.name
        if (name) lines[`${component}.${name}`] = idx + 1
      }
    }
    return `export default ${JSON.stringify(lines)}`
  },
}

// `virtual:matterviz-widget-components` (extensions/anywidget) default-exports a loader per
// widget_type importing its COMPONENTS file under lib_dir: the widget build's dist/src, so in its
// split output each widget loads only its own chunks, or src/lib for tests
const WIDGET_COMPONENTS_ID = `virtual:matterviz-widget-components`
export const widget_components = (lib_dir: string): Plugin => ({
  name: `matterviz-widget-components`,
  resolveId: (id) => (id === WIDGET_COMPONENTS_ID ? `\0${id}` : null),
  load(id) {
    if (id !== `\0${WIDGET_COMPONENTS_ID}`) return null
    const loaders = Object.entries(COMPONENTS).map(([widget_type, path]) => {
      const file = JSON.stringify(`${lib_dir}/${path}.svelte`)
      return `${JSON.stringify(widget_type)}: () => import(${file})`
    })
    return `export default {\n${loaders.join(`,\n`)}\n}`
  },
})

// @threlte/core's `<T.Mesh>` looks classes up in a catalogue it builds from `import * as THREE`,
// which keeps every export of three in the bundle (0.23 MB more than the scenes use).
// Scan the bundled components for `<T.Name>` classes. A name three doesn't export fails the
// build. `<T is={object}>` needs no entry.
const THREE_CATALOGUE_ID = `\0three-catalogue`
const threlte_names = (dir: string): Set<string> => {
  const names = new Set<string>()
  for (const file of globSync(`**/*.{svelte,md}`, { cwd: dir })) {
    const markup = readFileSync(`${dir}/${file}`, `utf8`)
    for (const match of markup.matchAll(/<T\.(?<name>[A-Z]\w*)/g)) {
      if (match.groups) names.add(match.groups.name)
    }
  }
  if (!names.size) throw new Error(`threlte-catalogue: no <T.Name> in ${dir}`)
  return names
}

export const threlte_catalogue = (source_dir = matterviz_alias.replacement): Plugin => ({
  name: `matterviz-threlte-catalogue`,
  enforce: `pre`,
  apply: `build`, // keep the full catalogue during development as edits add classes
  // the bare `three` import arrives as written, or already aliased to the compat shim
  resolveId: (source, importer) =>
    importer &&
    /@threlte[\\/]core[\\/]dist[\\/]components[\\/]T[\\/]T\.js$/.test(importer) &&
    /(?:^three$|three-compat\.ts$)/.test(source)
      ? THREE_CATALOGUE_ID
      : null,
  load(id) {
    if (id !== THREE_CATALOGUE_ID) return null
    return `export { ${[...threlte_names(source_dir)].toSorted().join(`, `)} } from 'three'`
  },
})

// A lone bracket or operator must not start or end a line. Inline <code> may wrap at its
// spaces, but each punctuation-only token (`}`, `]`, `=>`) is glued to its neighbour with a
// no-break space (opening brackets to the right, others to the left); markdown math, which
// arrives as {@html "<math>…"}, is wrapped in a nowrap span with the brackets and
// punctuation touching it, so `($x$),` can't break before the formula. Runs after the
// markdown preprocessor, so it sees markdown's entity-escaped braces as well as .svelte
// markup and `<code>{`...`}</code>` template literals. Whole <pre> blocks match first and
// come back unchanged, so their whitespace survives even after text before the <code>.
const nbsp_lone_delimiters = (text: string, nbsp: string) => {
  const ent = `&#123;|&#125;|&gt;|&lt;|&amp;`
  const opener = `(?:[([{]|&#123;)`
  const token = `(?!${opener})(?:[^\\s\\w&\`'"]|${ent}){1,4}`
  return text
    .replaceAll(new RegExp(`(?<=(?:^|\\s)${opener}{1,3}) (?=\\S)`, `g`), nbsp)
    .replaceAll(new RegExp(`(?<=\\S) (?=${token}(?:\\s|$))`, `g`), nbsp)
}
export const nowrap_delimiters_preprocess = {
  name: `nowrap-delimiters`,
  markup: ({ content, filename }: { content: string; filename?: string }) => {
    if (!filename?.match(/\/src\/.*\.(?:svelte|md)$/) || filename.includes(`node_modules`))
      return undefined
    const code = content
      .replaceAll(
        /<pre[\s>][\s\S]*?<\/pre>|(?<open><code(?:\s[^>]*)?>)(?<inner>[^<]*)<\/code>/g,
        (match: string, ...args: unknown[]) => {
          const { open, inner } = args.at(-1) as { open?: string; inner: string }
          if (open === undefined) return match
          const literal = /^\{`(?<text>[^`$]*)`\}$/.exec(inner)?.groups?.text
          const body =
            literal !== undefined
              ? `{\`${nbsp_lone_delimiters(literal, ` `)}\`}`
              : inner.includes(`{`)
                ? inner // a Svelte expression: leave it alone
                : nbsp_lone_delimiters(inner, `&nbsp;`)
          return `${open}${body}</code>`
        },
      )
      .replaceAll(
        /(?<lead>[([]*)(?<math>\{@html "\\u003cmath>(?:[^"\\]|\\.)*"\})(?<trail>[)\],.;:!?]*)/g,
        (match: string, ...args: unknown[]) => {
          const { lead, trail } = args.at(-1) as { lead: string; trail: string }
          return lead || trail ? `<span style="white-space: nowrap">${match}</span>` : match
        },
      )
    return code === content ? undefined : { code }
  },
}
