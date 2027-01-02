import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { globSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInThisContext } from 'node:vm'
import { gunzipSync, gzipSync } from 'node:zlib'
import { assert, describe, expect, onTestFinished, test } from 'vite-plus/test'
import {
  nowrap_delimiters_preprocess,
  three_compat_alias,
  threlte_catalogue,
  vite_plugin_json_gz,
  vite_plugin_moyo_wasm_source,
} from '../../src/vite-plugins.ts'

const fixture_path = `${import.meta.dirname}/fixtures/file-viewer/all-viz-types.json.gz`
function compact_json(path: string) {
  const json = gunzipSync(readFileSync(path)).toString(`utf8`)
  return JSON.stringify(JSON.parse(json))
}

function gzip_fixture(content: string) {
  const path = join(tmpdir(), `${randomUUID()}.json.gz`)
  writeFileSync(path, gzipSync(content), { flag: `wx` })
  onTestFinished(() => unlinkSync(path))
  return path
}

function make_loader(command: `build` | `serve` = `serve`) {
  const plugin = vite_plugin_json_gz()
  const config_resolved = plugin.configResolved as (cfg: { command: string }) => void
  config_resolved({ command })
  const load = plugin.load as (
    this: { error: (msg: string) => never },
    id: string,
  ) => { code: string } | null
  return load.bind({ error: assert.fail })
}

function evaluate_rows(result: { code: string } | null): Record<string, unknown>[] {
  assert(result)
  expect(result.code).toMatch(/^export default /)
  return runInThisContext(result.code.replace(/^export default /, ``))
}

describe(`vite_plugin_json_gz`, () => {
  const json = compact_json(fixture_path)
  test(`query-aware mode resolves relative and subpath imports and delegates Vite URLs`, () => {
    const plugin = vite_plugin_json_gz({ resolve_queries: true })
    const resolve_id = plugin.resolveId as (source: string, importer?: string) => string | null
    const importer = join(tmpdir(), `vite.config.ts`)
    expect(resolve_id(`./data.json.gz`, importer)).toBe(join(tmpdir(), `data.json.gz`))
    for (const source of [
      `./data.json.gz?raw`,
      `./data.json.gz?url`,
      `./data.json.gz?keys=symbol&url`,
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
    const path = gzip_fixture(`[{"a":1,"b":null,"c":0},{"a":[2],"c":3},{"b":4,"c":5}]`)
    const load = make_loader(command)
    const picked = evaluate_rows(load(`${path}?keys=b,a`))
    expect(picked).toStrictEqual([{ b: null, a: 1 }, { a: [2] }, { b: 4 }])
    expect(Object.keys(picked[0])).toStrictEqual([`b`, `a`])
    expect(() => load(`${path}?keys=a,missing,toString`)).toThrow(
      `no object has key(s) missing,toString`,
    )
  })

  test(`compacts the full element table while preserving key order`, () => {
    const path = join(import.meta.dirname, `../../src/lib/element/data.json.gz`)
    const result = make_loader(`build`)(path)
    expect(result?.code.match(/"atomic_mass"/g)).toHaveLength(1)
    expect(JSON.stringify(evaluate_rows(result))).toBe(compact_json(path))
  })

  test.each([
    `foo.json`,
    `bar.ts`,
    `data.gz`,
    `x.json.gz?url`,
    `x.json.gz?raw`,
    `x.json.gz?raw&keys=a`,
  ])(`returns null for non-matching id: %s`, (identifier) => {
    expect(make_loader()(identifier)).toBeNull()
  })

  // Serve uses a compact string literal without an inline map repeating the dataset.
  test.each([
    [
      `serve`,
      { code: `export default JSON.parse(${JSON.stringify(json)})`, map: { mappings: `` } },
    ],
    [`build`, { code: json, moduleType: `json` }],
  ] as const)(`returns compact data in %s mode`, (command, expected) => {
    expect(make_loader(command)(fixture_path)).toStrictEqual(expected)
  })

  test.each([`missing file`, `invalid JSON`])(`calls this.error for %s`, (reason) => {
    const path = reason === `missing file` ? `/nonexistent/file.json.gz` : gzip_fixture(`{bad`)
    expect(() => make_loader()(path)).toThrow(`Failed to decompress ${path}`)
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
    expect(readFileSync(three_compat_alias.replacement, `utf8`)).toMatch(
      /^export \* from ['"]three\/webgpu['"]/m,
    )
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
  const catalogue_id = resolve_id(`three`, t_module)

  test.each([
    [three_compat_alias.replacement, t_module, catalogue_id],
    [`three`, `/repo/node_modules/@threlte/core/dist/context/fragments/scene.js`, null],
    [`three/webgpu`, t_module, null],
    [`three`, undefined, null],
  ] as const)(`resolves %s imported by %s`, (source, importer, expected) => {
    expect(resolve_id(source, importer)).toBe(expected)
  })

  test(`exports unique Three.js classes used in the library`, async () => {
    assert(catalogue_id)
    const load = plugin.load as (id: string) => string | null
    expect(load(`/some/other/module.js`)).toBeNull()
    const code = load(catalogue_id)
    assert(code)
    const match = /^export \{ (?<names>.+) \} from 'three'$/.exec(code)
    assert(match?.groups)
    const names = match.groups.names.split(`, `)
    expect(names).toStrictEqual(expect.arrayContaining([`SphereGeometry`, `Mesh`]))
    expect(names).toStrictEqual([...new Set(names)].toSorted())
    const three = await import(`three/webgpu`)
    expect(names.filter((name) => !Object.hasOwn(three, name))).toStrictEqual([])
    // a scan that finds no component would hand threlte an empty catalogue
    const empty = threlte_catalogue(`${lib_dir}/element`).load as typeof load
    expect(() => empty(catalogue_id)).toThrow(`no <T.Name>`)
  })

  test(`no library module imports three dynamically`, () => {
    const dynamic = globSync(`**/*.{ts,svelte}`, { cwd: lib_dir }).filter((file) =>
      /import\(\s*[`'"]three(?:\/webgpu|\/tsl)?[`'"]\s*\)/.test(
        readFileSync(`${lib_dir}/${file}`, `utf8`),
      ),
    )
    expect(dynamic).toStrictEqual([])
  })
})

// The plugin keys on wasm-bindgen's exact glue literal; if a moyo-wasm upgrade changes it
// the build must fail rather than ship bundles that resolve the .wasm next to the glue again
describe(`vite_plugin_moyo_wasm_source`, () => {
  const glue_id = `/node_modules/@spglib/moyo-wasm/moyo_wasm.js`
  const glue_literal = `new URL('moyo_wasm_bg.wasm', import.meta.url)`
  const glue_code = `const wasm_url = ${glue_literal};\nexport default wasm_url`
  const { transform } = vite_plugin_moyo_wasm_source(`test-moyo`, `WASM_SOURCE`)

  test(`replaces the glue literal with the source expression`, () => {
    expect(transform(glue_code, glue_id)).toStrictEqual({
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

test(`the Svelte helper of tsrs answers requests that fill its 64 KiB read buffer`, async () => {
  const root = join(import.meta.dirname, `../..`)
  const helper = spawn(process.execPath, [`dist/server.js`], {
    cwd: realpathSync(`${root}/node_modules/@sveltejs/ts-content-mapper`),
    stdio: [`pipe`, `pipe`, `ignore`],
  })
  onTestFinished(() => void helper.kill())
  let output = ``
  helper.stdout.on(`data`, (chunk) => (output += chunk))
  const ask = async (id: number, method: string, params: object, n_bytes = 0) => {
    const message = (pad: number) => {
      const padded = { ...params, pad: `x`.repeat(pad) }
      const body = JSON.stringify({ jsonrpc: `2.0`, id, method, params: padded })
      return `Content-Length: ${body.length}\r\n\r\n${body}`
    }
    const unpadded = message(n_bytes).length - n_bytes // the padded length has more digits
    helper.stdin.write(message(Math.max(n_bytes - unpadded, 0)))
    await expect.poll(() => output, { timeout: 10_000 }).toContain(`"id":${id},"result"`)
  }
  await ask(1, `initialize`, {})
  await ask(2, `openProject`, {
    projectHandle: `root`,
    configFileName: `${root}/tsconfig.json`,
  })
  const file = {
    projectHandle: `root`,
    fileName: `${root}/src/lib/A.svelte`,
    content: `<p>a</p>`,
  }
  for (const id of [3, 4, 5]) await ask(id, `transform`, file, 2 ** 16)
}, 30_000)
