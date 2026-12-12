import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInThisContext } from 'node:vm'
import { gunzipSync, gzipSync } from 'node:zlib'
import { describe, expect, test } from 'vite-plus/test'
import {
  nowrap_delimiters_preprocess,
  three_compat_alias,
  threlte_catalogue,
  vite_plugin_json_gz,
  vite_plugin_moyo_wasm_source,
} from '../../src/vite-plugins.ts'

const fixture_path = `${import.meta.dirname}/fixtures/file-viewer/all-viz-types.json.gz`
const expected_data = JSON.parse(gunzipSync(readFileSync(fixture_path)).toString(`utf-8`))

function make_plugin(command: `build` | `serve` = `serve`) {
  const plugin = vite_plugin_json_gz()
  const config_resolved = plugin.configResolved as (cfg: { command: string }) => void
  config_resolved.call({}, { command })
  return plugin.load as (this: { error: (msg: string) => void }, identifier: string) => unknown
}

describe(`vite_plugin_json_gz`, () => {
  test(`query-aware mode resolves relative and subpath imports and delegates Vite URLs`, () => {
    const plugin = vite_plugin_json_gz({ resolve_queries: true })
    const resolve_id = plugin.resolveId as unknown as (
      source: string,
      importer?: string,
    ) => string | null
    const importer = join(tmpdir(), `vite.config.ts`)
    expect(resolve_id(`./data.json.gz`, importer)).toBe(join(tmpdir(), `data.json.gz`))
    expect(resolve_id(`./data.json.gz?raw`, importer)).toBeNull()
    expect(resolve_id(`./data.json.gz?url`, importer)).toBeNull()
    for (const source of [
      `/src/data.json.gz`,
      `/@fs/tmp/data.json.gz`,
      `pkg/data.json.gz`,
      `#site/data.json.gz`,
    ]) {
      expect(resolve_id(source, importer)).toBeNull()
    }
    expect(resolve_id(`./data.json.gz`)).toBeNull()
    // Build imports are filesystem paths, not dev-server URLs; retain explicit resolution.
    const configure = plugin.configResolved as (cfg: { command: string }) => void
    configure({ command: `build` })
    expect(resolve_id(`${fixture_path}?import`)).toBe(fixture_path)
    // subpath imports map through package.json `imports`, not onto the importer's directory
    const repo_root = join(import.meta.dirname, `../..`)
    expect(resolve_id(`#site/data.json.gz`, importer)).toBe(
      join(repo_root, `src/site/data.json.gz`),
    )
    expect(resolve_id(`#root/data.json.gz`, importer)).toBe(join(repo_root, `data.json.gz`))
    expect(resolve_id(`#unknown/data.json.gz`, importer)).toBeNull()
    // a `?keys=` pick keeps its query, in either mode
    expect(resolve_id(`#lib/element/data.json.gz?keys=symbol,name`, importer)).toBe(
      `${join(repo_root, `src/lib/element/data.json.gz`)}?keys=symbol,name`,
    )
  })

  // the rows rebuild the picked keys of each object: null stays null, an absent key stays absent
  test.each([`serve`, `build`] as const)(`?keys= picks keys as rows in %s mode`, (command) => {
    const path = join(tmpdir(), `pick-${command}-${Date.now()}.json.gz`)
    const items = [
      { a: 1, b: null, c: 0 },
      { a: [2], c: 3 },
    ]
    writeFileSync(path, gzipSync(JSON.stringify(items)))
    const load = make_plugin(command)
    const { code } = load.call({ error: () => {} }, `${path}?keys=b,a`) as { code: string }
    const picked = runInThisContext(code.replace(/^export default /, ``))
    expect(picked).toStrictEqual([{ b: null, a: 1 }, { a: [2] }])
    const errors: string[] = []
    load.call({ error: (msg: string) => errors.push(msg) }, `${path}?keys=a,missing`)
    expect(errors).toEqual([expect.stringContaining(`no object has key(s) missing`)])
  })

  test.each([`foo.json`, `bar.ts`, `data.gz`, `${fixture_path}?url`, `${fixture_path}?raw`])(
    `returns null for non-matching id: %s`,
    (identifier) => {
      const load = make_plugin()
      expect(load.call({ error: () => {} }, identifier)).toBeNull()
    },
  )

  test(`dev/serve mode returns JS module matching decompressed content`, () => {
    const load = make_plugin(`serve`)
    const { code: result, map } = load.call({ error: () => {} }, fixture_path) as {
      code: string
      map: { mappings: string }
    }
    expect(map).toEqual({ mappings: `` }) // no inline sourcemap repeating the dataset
    // a JSON.parse of one compact string literal, which V8 parses faster than an object literal
    const literal = /^export default JSON\.parse\((?<str>.*)\)$/s.exec(result)?.groups?.str
    expect(literal).toBeDefined()
    const json_str: string = JSON.parse(literal ?? ``)
    expect(json_str).toBe(JSON.stringify(expected_data))
  })

  test(`build mode returns raw JSON with moduleType:'json'`, () => {
    const load = make_plugin(`build`)
    const result = load.call({ error: () => {} }, fixture_path) as {
      code: string
      moduleType: string
    }
    expect(result.moduleType).toBe(`json`)
    // compact, whatever the fixture's indentation
    expect(result.code).toBe(JSON.stringify(expected_data))
  })

  test.each([
    [`missing file`, `/nonexistent/file.json.gz`],
    [
      `invalid JSON`,
      (() => {
        const path = join(tmpdir(), `bad-json-${Date.now()}.json.gz`)
        writeFileSync(path, gzipSync(`{not valid json!!!`))
        return path
      })(),
    ],
  ])(`calls this.error for %s`, (_label, path) => {
    const load = make_plugin()
    const errors: string[] = []
    load.call({ error: (msg: string) => errors.push(msg) }, path)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain(`Failed to decompress`)
  })
})

describe(`three_compat_alias`, () => {
  // A string alias would prefix-match and rewrite three/webgpu, three/tsl and
  // three/examples/* onto the compat shim, which only re-exports the WebGL-only names.
  test.each([
    [`three`, true],
    [`three/webgpu`, false],
    [`three/tsl`, false],
    [`three/examples/jsm/controls/OrbitControls.js`, false],
    [`threejs`, false],
  ])(`%s matches: %s`, (specifier, expected) => {
    expect(three_compat_alias.find.test(specifier)).toBe(expected)
  })

  test(`resolves to an existing shim regardless of importing config depth`, () => {
    expect(three_compat_alias.replacement).toMatch(/src\/lib\/scene\/three-compat\.ts$/)
    expect(readFileSync(three_compat_alias.replacement, `utf-8`)).toContain(`three`)
  })
})

// Three tree-shakes only while nothing asks for its whole namespace: threlte's <T.Name>
// catalogue is cut to the names in use, and no module imports three dynamically (a dynamic
// import's value is the whole namespace too). Either one kept all of three in the bundle.
describe(`threlte_catalogue`, () => {
  const lib_dir = `${import.meta.dirname}/../../src/lib`
  const plugin = threlte_catalogue()
  const resolve_id = plugin.resolveId as (source: string, importer?: string) => string | null
  const t_module = `/repo/node_modules/@threlte/core/dist/components/T/T.js`

  test.each([
    [`three`, t_module, true],
    [three_compat_alias.replacement, t_module, true],
    [`three`, `/repo/node_modules/@threlte/core/dist/context/fragments/scene.js`, false],
    [`three/webgpu`, t_module, false],
    [`three`, undefined, false],
  ])(`%s imported by %s is the catalogue: %s`, (source, importer, expected) => {
    expect(resolve_id(source, importer) !== null).toBe(expected)
  })

  test(`exports the classes named as <T.Name> in the scanned components, all of them three's`, async () => {
    const load = plugin.load as (id: string) => string | null
    expect(load(`/some/other/module.js`)).toBeNull()
    const code = load(resolve_id(`three`, t_module) ?? ``) ?? ``
    const names = /^export \{ (?<names>.+) \} from 'three'$/
      .exec(code)
      ?.groups?.names.split(`, `)
    // SphereGeometry is used by MatterViz, EdgesGeometry by @threlte/extras.
    expect(names).toEqual(expect.arrayContaining([`SphereGeometry`, `EdgesGeometry`, `Mesh`]))
    expect(names).toEqual(names?.toSorted())
    const three = await import(`three/webgpu`)
    expect(names?.filter((name) => !(name in three))).toEqual([])
    // a scan that finds no component would hand threlte an empty catalogue
    const empty = threlte_catalogue(`${lib_dir}/element`).load as typeof load
    expect(() => empty(resolve_id(`three`, t_module) ?? ``)).toThrow(`no <T.Name>`)
  })

  test(`no library module imports three dynamically`, () => {
    const dynamic = globSync(`**/*.{ts,svelte}`, { cwd: lib_dir }).filter((file) =>
      /import\(\s*[`'"]three(?:\/webgpu|\/tsl)?[`'"]\s*\)/.test(
        readFileSync(`${lib_dir}/${file}`, `utf8`),
      ),
    )
    expect(dynamic).toEqual([])
  })
})

// The plugin keys on wasm-bindgen's exact glue literal; if a moyo-wasm upgrade changes it
// the build must fail rather than ship bundles that resolve the .wasm next to the glue again
describe(`vite_plugin_moyo_wasm_source`, () => {
  const glue_id = `/node_modules/@spglib/moyo-wasm/moyo_wasm.js`
  const glue_literal = `new URL('moyo_wasm_bg.wasm', import.meta.url)`
  const glue_code = `const wasm_url = ${glue_literal};\nexport default wasm_url`
  const transform = (code: string, identifier: string) => {
    const plugin = vite_plugin_moyo_wasm_source(`test-moyo`, `WASM_SOURCE`)
    return (plugin.transform as (code: string, identifier: string) => unknown)(
      code,
      identifier,
    )
  }

  test(`replaces the glue literal with the source expression`, () => {
    expect(transform(glue_code, glue_id)).toEqual({
      code: `const wasm_url = WASM_SOURCE;\nexport default wasm_url`,
      map: null,
    })
  })

  test.each([
    [`non-moyo id`, `/node_modules/other/index.js`],
    [`other moyo-wasm file`, `/node_modules/@spglib/moyo-wasm/moyo_wasm.d.ts`],
  ])(`leaves a %s untouched`, (_label, identifier) => {
    expect(transform(glue_code, identifier)).toBeNull()
  })

  test(`throws when the glue no longer contains the literal`, () => {
    expect(() => transform(`export const unrelated = 1`, glue_id)).toThrow(
      `test-moyo: ${glue_literal} not found in ${glue_id}`,
    )
  })

  test(`the installed moyo-wasm glue still carries the literal`, () => {
    const glue_path = `${import.meta.dirname}/../../node_modules/@spglib/moyo-wasm/moyo_wasm.js`
    expect(readFileSync(glue_path, `utf-8`)).toContain(glue_literal)
  })
})

const build_config = async (config_path: string) => {
  const { default: config_export } = await import(/* @vite-ignore */ `../../${config_path}`)
  return typeof config_export === `function`
    ? config_export({ command: `build`, mode: `production` })
    : config_export
}

test.each([
  `vite.config.ts`,
  `src/elements/vite.config.ts`,
  `extensions/anywidget/vite.config.ts`,
  `extensions/jupyterlab/vite.config.ts`,
  `extensions/vscode/vite.config.ts`,
])(`%s limits the production Three.js catalogue`, async (config_path) => {
  const config = await build_config(config_path)
  expect(config.plugins).toContainEqual(
    expect.objectContaining({ name: threlte_catalogue().name, apply: `build` }),
  )
})

// Site and VS Code workers are ES modules: the site so lazily imported chunks (h5wasm, ~4.8 MB)
// stay out of the parse worker every file open loads (iife inlines them), VS Code because its
// webview workers must be single files and h5wasm is inlined there on purpose
test.each([
  [`vite.config.ts`, true],
  [`extensions/vscode/vite.config.ts`, false],
])(`%s builds ES workers (code splitting: %s)`, async (config_path, splits) => {
  const config = await build_config(config_path)
  expect(config.worker?.format).toBe(`es`)
  expect(config.worker?.rolldownOptions?.output?.codeSplitting ?? true).toBe(splits)
})

// markdown emits inline math as an {@html} string
const math_html = `{@html "\\u003cmath>x\\u003c/math>"}`
// a lone bracket or operator in inline code or next to math must not start or end a line
test.each([
  [
    `<code>&#123; label, to &#125;[]</code>`,
    `<code>&#123;&nbsp;label, to&nbsp;&#125;[]</code>`,
  ],
  [`<code>f(x) =&gt; y</code>`, `<code>f(x)&nbsp;=&gt; y</code>`],
  [`<code>{\`{ a: 1 }\`}</code>`, `<code>{\`{ a: 1 }\`}</code>`],
  [`<code>[1, 0]</code>`, undefined],
  [`<code>{value} }</code>`, undefined], // a Svelte expression is left alone
  [`<pre><code>{ a }</code></pre>`, undefined],
  [`<pre class="x">text\n<code>a =&gt; b</code></pre>`, undefined],
  [
    `error (${math_html}), and`,
    `error <span style="white-space: nowrap">(${math_html}),</span> and`,
  ],
  [`so ${math_html} holds`, undefined], // no touching punctuation: free to wrap around it
])(`nowrap_delimiters_preprocess(%s)`, (content, expected) => {
  const out = nowrap_delimiters_preprocess.markup({
    content,
    filename: `/repo/src/routes/x/+page.md`,
  })
  expect(out?.code).toBe(expected)
})
