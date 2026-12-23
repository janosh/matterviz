import adapter from '@sveltejs/adapter-static'
import { sveltekit } from '@sveltejs/kit/vite'
import { common } from '@wooorm/starry-night'
import svelte_grammar from '@wooorm/starry-night/source.svelte'
import tsx_grammar from '@wooorm/starry-night/source.tsx'
import vue_grammar from '@wooorm/starry-night/text.html.vue'
import { create_highlighter } from 'svelte-widgets/highlight'
import { create_markdown } from 'svelte-widgets/markdown'
import { markdown_vite } from 'svelte-widgets/markdown/vite'
import { make_config } from 'svelte-widgets/vite-config'
import { readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { gunzipSync } from 'node:zlib'
import { prop_docs_plugin } from 'svelte-widgets/prop-docs/vite-plugin'
import source_links from 'svelte-widgets/source-links/vite-plugin'
import { configDefaults, defineConfig, type Plugin } from 'vite-plus'
import { BaseSequencer, type TestSpecification } from 'vite-plus/test/node'
import * as shared from './src/vite-plugins.ts'

// vp check runs tsconfig.json's contentMappers only with this set, else it rejects the key.
// Remove once https://github.com/oxc-project/oxc/pull/31011 ships in vite-plus.
process.env.TSRS_LINT_RUN_EXTERNAL_CODE = `1`

// svelte-widgets' default highlighter only knows starry-night's `common` bundle plus
// Svelte, which would leave the tsx/vue fences in the framework-interop docs unstyled
const highlighter = create_highlighter([...common, svelte_grammar, tsx_grammar, vue_grammar])
export const docs = markdown_vite(
  create_markdown({
    examples: { hide_style: true, collapsible: true, csr: true, lazy: true },
    highlight: highlighter.highlight,
    math: true,
    typography: true,
  }),
)

// Extensions raw_text_plugin below claims and hands back as a plain string. Covers exactly
// the structure/trajectory/phonon fixtures this repo imports (from src/site and tests), not
// every format the library can parse: it therefore carries trajectory extensions that
// STRUCTURE_EXTENSIONS in src/lib/constants.ts lacks (xyz, extxyz, lammpstrj, yaml.gz) and
// omits ones no fixture imports (.vasp, .cube). Add an extension here before importing a
// fixture that uses it, else rolldown parses the fixture as JavaScript and the build dies.
// plus LOBSTER output (`*.lobster`), VASP's extensionless POSCAR and the samples' SOURCE.txt
const TEXT_EXT_RE =
  /(?:\.(?:xyz|extxyz|magres|OUTCAR|out|cif|mmcif|poscar|pdb|mol2|mol|sdf|lmp|data|dump|lammpstrj|yaml(?:\.gz)?|BORN|lobster|txt)|\/POSCAR)$/
// starry-night's `both.css` switches to its dark palette via
// `@media (prefers-color-scheme: dark)`, i.e. it follows the OS instead of the
// app's theme toggle. Re-target that one block to the app's `data-theme`
// attribute so manually chosen themes get readable syntax colors (auto mode
// already resolves data-theme from the OS, so OS support is preserved).
const starry_night_theme_plugin: Plugin = {
  name: `vite-plugin-starry-night-theme`,
  transform(code, identifier) {
    if (!identifier.includes(`starry-night/style/both.css`)) return null
    const dark_query =
      /@media \(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{(?<dark_rules>[^}]*)\}\s*\}/u
    // warn (don't silently no-op) if upstream restructured both.css and the regex stops matching
    if (!dark_query.test(code))
      this.warn(`starry-night dark-palette query not found; update regex`)
    return code.replace(dark_query, `:root[data-theme='dark'], :root[data-theme='black'] {$1}`)
  },
}

const json_gz_options = { resolve_queries: true }

// Rolldown doesn't honor ?raw for unknown file types in import.meta.glob.
// Claims the file before rolldown's parser sees it, returns raw text as a string export.
const raw_text_plugin: Plugin = {
  name: `vite-plugin-raw-text`,
  enforce: `pre`,
  resolveId(source, importer) {
    // Rolldown needs the explicit file resolution during builds. Dev/test URLs from
    // restored Vitest modules go through Vite's URL resolver instead.
    if (!/^[./#]/.test(source)) return null
    if (this.environment.mode !== `build` && (!source.startsWith(`.`) || !importer))
      return null
    const [clean, query] = shared.split_query(source)
    if (query.includes(`url`)) return null
    const is_raw_gz = clean.endsWith(`.json.gz`) && query.includes(`raw`)
    if (!TEXT_EXT_RE.test(clean) && !is_raw_gz) return null
    const abs = shared.resolve_specifier(clean, importer)
    return abs && abs + query
  },
  load(identifier) {
    const [clean_id, query] = shared.split_query(identifier)
    if (query.includes(`url`)) return null
    const is_raw_gz = clean_id.endsWith(`.json.gz`) && query.includes(`raw`)
    if (!TEXT_EXT_RE.test(clean_id) && !is_raw_gz) return null
    try {
      const buf = readFileSync(clean_id)
      const text = clean_id.endsWith(`.gz`)
        ? gunzipSync(buf).toString(`utf-8`)
        : buf.toString(`utf-8`)
      return { code: `export default ${JSON.stringify(text)}`, map: null }
    } catch (error) {
      // resolveId already claimed this file, so surface a clear error (like
      // vite_plugin_json_gz) instead of returning null and falling back to default loading
      return this.error(`Failed to read ${clean_id}: ${error}`)
    }
  },
}

// Vite's rolldown dep scanner reads each .svelte <script> as `virtual-module:<file>?id=N` and
// hands imports of .svelte files inside node_modules (deep `svelte-widgets/X.svelte` imports)
// to rolldown, which cannot resolve their `./Sibling.svelte` imports against that virtual id:
// the scan fails and dev skips dependency pre-bundling. Resolve them against the real file.
const scan_virtual_relative_imports = {
  name: `scan-virtual-relative-imports`,
  resolveId(source: string, importer?: string) {
    const file = importer?.match(/^virtual-module:(?<file>.*\/node_modules\/[^?]*)/)?.groups
      ?.file
    if (!file || !source.startsWith(`.`)) return null
    const base = resolve(dirname(file), source)
    // extensionless specifiers like `./fullscreen.svelte` name a compiled `.svelte.js` module
    return [base, `${base}.js`].find((path) =>
      statSync(path, { throwIfNoEntry: false })?.isFile(),
    )
  },
}

// vite-plugin-svelte makes Vitest inline all of node_modules/svelte so tests get its browser
// runtime. The compiler is ~230 stateless ES modules without browser-specific imports, so
// loading it natively gives identical output while sparing every test file that imports
// `svelte/compiler` a module-runner transform and evaluation of the whole compiler.
const native_svelte_compiler: Plugin = {
  name: `test:native-svelte-compiler`,
  configResolved: {
    order: `post`,
    handler({ test }: { test?: { server?: { deps?: { inline?: unknown } } } }) {
      const inline = test?.server?.deps?.inline
      if (!Array.isArray(inline) || !inline.includes(`svelte`))
        throw new Error(`Expected Vitest to inline svelte, got ${String(inline)}`)
      inline[inline.indexOf(`svelte`)] = /\/node_modules\/svelte(?!\/src\/compiler\/)/u
    },
  },
}

// Vitest shards by path hash, which can put several of the slowest component suites in one
// shard. Deal files largest-first in snake order (shards 1 2 3 4 4 3 2 1 ...) instead: every
// shard keeps an equal file count, and file size is a cheap, deterministic proxy for test time.
class SizeShardSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard ?? { index: 1, count: 1 }
    const keyed = files.map((spec) => ({ spec, size: statSync(spec.moduleId).size }))
    keyed.sort((a, b) => b.size - a.size || (a.spec.moduleId < b.spec.moduleId ? -1 : 1))
    const snake_shard = (idx: number) => {
      const lap_pos = idx % (2 * count)
      return lap_pos < count ? lap_pos : 2 * count - 1 - lap_pos
    }
    return keyed.filter((_, idx) => snake_shard(idx) === index - 1).map(({ spec }) => spec)
  }
}

const plugins = [
  // the anywidget entry's component loaders (import analysis needs them resolved to mock them)
  ...(process.env.VITEST
    ? [native_svelte_compiler, shared.widget_components(`${import.meta.dirname}/src/lib`)]
    : []),
  shared.vite_plugin_json_gz(json_gz_options),
  // The site also uses Threlte directly in its routes and embedded examples.
  shared.threlte_catalogue(resolve(import.meta.dirname, `src`)),
  raw_text_plugin,
  starry_night_theme_plugin,
  source_links(),
  shared.component_types,
  prop_docs_plugin(),
  sveltekit({
    extensions: [`.svelte`, `.md`],
    // tests inject component CSS from JS: a separate CSS module rides on module meta that
    // Vitest's fs module cache drops, so a cached styled component's CSS import failed
    ...(process.env.VITEST && { compilerOptions: { css: `injected` } }),
    preprocess: [docs.preprocess, shared.nowrap_delimiters_preprocess],
    adapter: adapter({ strict: false }), // don't fail on symlinks
    prerender: {
      handleHttpError: ({ path, message }) => {
        if (path.startsWith(`/elements/`)) return // ignore missing element photos
        throw new Error(message) // fail the build for other errors
      },
    },
  }),
  docs.plugin,
]

// Test files run in worker threads, which ignore TZ changes (Node applies them on the main thread
// only), so pin a zone with DST before Vitest spawns them: dates resolve the same on every
// machine, and CI's UTC no longer hides DST bugs
if (process.env.VITEST) process.env.TZ = `America/Asuncion`

const config = make_config()

export default defineConfig({
  ...config, // shared lint/fmt/build
  // The site contains large scientific datasets; gzip size reporting recompresses them
  // just to print a table. Deployment and package-size validation don't use that table.
  build: { ...config.build, reportCompressedSize: false },
  plugins,
  optimizeDeps: {
    // Deps the startup scan misses trigger a re-optimize + reload mid page load (two Svelte
    // runtimes, a 500 from `get_first_child`). It skips dynamic imports inside functions only
    // markup calls, like +layout.svelte's `{@attach link_sources}` source links, and worker
    // entries (`new URL(..., import.meta.url)`), whose reload flaked the camera-flight e2e.
    include: [`svelte-widgets/source-links`, `svelte-widgets/worker-serve`],
    rolldownOptions: { plugins: [scan_virtual_relative_imports] },
  },
  // The @threlte/extras barrel loads three-perf (for PerfMonitor, unused here), which imports
  // troika-three-text. Left to Node, troika (no `exports` map) loads as UMD and require()s
  // three, tripping three's THREE_CJS_DEPRECATED warning on every SSR start. Bundled, Vite
  // uses troika's ESM build.
  ssr: { noExternal: [`three-perf`, /^troika-/] },
  // ES workers keep lazily imported chunks (h5wasm, ~4 MB) separate: the default iife format
  // inlines them, so every file parse loaded HDF5 support. Workers get their own plugin list,
  // so .json.gz fixtures need the plugin there too.
  worker: { format: `es`, plugins: () => [shared.vite_plugin_json_gz(json_gz_options)] },
  fmt: {
    ...config.fmt,
    printWidth: 95,
    ignorePatterns: [
      `src/site/structures/*.json`,
      `src/site/tensors/*.json`,
      `src/site/molecules/*.json`,
      `src/site/phase-diagrams/binary/data/*.json`,
      `src/lib/structure/parsers/cif-settings.json`,
      `src/lib/xrd/atomic_scattering_params.json`,
      `tests/vitest/fixtures/xrd/*.json`,
    ],
  },
  lint: {
    ...config.lint,
    rules: {
      ...config.lint.rules,
      // Timer/animation callbacks return opaque handles that Promise ignores. The rule (still on
      // in vite-plus 1.0) mistakes those conventional executors for meaningful Promise returns.
      'no-promise-executor-return': `off`,
      // Since vite-plus 1.10 it also flags `return void_call()` as an early exit of a void
      // function. Strict TypeScript rejects a path that misses a value the return type needs
      'typescript/consistent-return': `off`,
      // Parsers, UTF-16 fixtures and stable hashes deliberately operate on code units;
      // replacing these APIs with code points can change encodings and hash values.
      'eslint-plugin-unicorn/prefer-code-point': `off`,
      // Worker URLs need their `./` (the anywidget build's inline-workers plugin throws without
      // it), but this rule checks only quoted literals, never the backtick strings used here
      'eslint-plugin-unicorn/relative-url-style': `off`,
      'eslint-plugin-unicorn/require-post-message-target-origin': `off`,
      // Where code picks sqrt of squares (bonds, labels, polyhedra, camera fit), it's ~1.7x faster
      // than Math.hypot (8 vs 14 ns per 3D norm in Node, agreeing to ~2 ulp) or matches a sibling
      // computation bit for bit; hypot stays fine elsewhere
      'eslint-plugin-unicorn/prefer-modern-math-apis': `off`,
      // Local imports name their file. ignorePackages would skip `#lib/*` too, so ignore what
      // isn't local instead, plus the bare `#lib`/`#site` barrels. Resolving each import, the
      // rule also flags `#lib/x.svelte` loading x.svelte.ts. tests/vitest/import-specifiers.test.ts
      // covers what oxlint can't see: import(), vi.mock() & co., .md files and extensions/
      'eslint-plugin-import/extensions': [
        `error`,
        `always`,
        {
          pathGroupOverrides: [`[!#.]*`, `[!#.]*/**`, `#{lib,site}`].map((pattern) => ({
            pattern,
            action: `ignore`,
          })),
        },
      ],
    },
    overrides: [
      ...config.lint.overrides,
      {
        // mocks and parsed JSON in tests, and the plain .mjs scripts, are untyped by design
        files: [`tests/**`, `src/scripts/**`],
        rules: {
          'typescript/no-unsafe-argument': `off`,
          'typescript/no-unsafe-call': `off`,
          'typescript/no-unsafe-member-access': `off`,
          'typescript/no-unsafe-return': `off`,
        },
      },
    ],
    // extensions/** are separate packages with dependencies and test mocks that are not
    // type-compatible with the root project, so lint them in their own packages.
    ignorePatterns: [
      `static/**`,
      `extensions/anywidget/**`,
      `extensions/jupyterlab/**`,
      `extensions/vscode/**`,
    ],
  },

  test: {
    environment: `happy-dom`,
    // threads die with a killed vitest; forks workers stuck in a sync loop outlive it
    // (https://github.com/vitest-dev/vitest/issues/11915), and threads run the suite ~13% faster
    pool: `threads`,
    css: true,
    coverage: { reporter: [`text`, `json-summary`] },
    setupFiles: `tests/vitest/environment.ts`,
    // the slowest tests take ~2 s idle, up to ~7 s at load 40
    testTimeout: 10_000,
    sequence: { sequencer: SizeShardSequencer },
    // The VS Code extension's tests run under its own vitest (pnpm -C extensions/vscode test):
    // they need the `vscode` module mocked and the extension's own dependency tree
    include: [`tests/vitest/**/*.test.ts`, `tests/vitest/**/*.test.svelte.ts`],
    // The perf tripwires import every heavy subsystem (~6 s of transform/import for nothing
    // when skipped), so they only exist for the opt-in run (MATTERVIZ_PERF=1; own CI job)
    exclude: [
      ...configDefaults.exclude,
      ...(process.env.MATTERVIZ_PERF === `1` ? [] : [`tests/vitest/perf-baselines.test.ts`]),
    ],
  },

  // Pre-commit work, driven by `vp staged` from .pre-commit-config.yaml: format and lint only
  // the staged files, and run the (whole-project) Svelte type check only when a TS/Svelte
  // file is staged. Commands get the staged paths appended; svelte-check takes no file list,
  // so those two run as thunks that ignore the names. No shell: one command per entry.
  // `pnpm typecheck` passes svelte-check --config: without it svelte-check crawls the whole
  // workspace and loads every nested vite/svelte config (e.g. scratch checkouts in tmp/).
  // It also installs extensions/anywidget's deps when missing (CI installs them up front): tests
  // import reactive.svelte.ts, whose `anywidget/types` import only that install provides.
  staged: {
    '*.{ts,js,mjs,svelte,css,json,md,yml,yaml}': `vp fmt`,
    '*.{ts,js,mjs,svelte}': [
      // Files under lint ignorePatterns (e.g. extensions/**) can be the only ones staged
      `vp lint --no-error-on-unmatched-pattern`,
      () => `npx svelte-kit sync`,
      () => `pnpm typecheck`,
    ],
  },

  server: { port: 3000 },

  preview: { port: 3000 },

  resolve: {
    dedupe: [`svelte`],
    conditions: process.env.VITEST ? [`browser`] : undefined,
    // Tests and docs examples import the package by name; serve that from source, not dist/.
    // A package-name self-reference can't be a #subpath import, so it stays a Vite alias
    // (tsconfig.json mirrors it in `paths`).
    alias: [shared.three_compat_alias, shared.matterviz_alias],
  },

  // Binary/compressed files imported via ?url that rolldown would otherwise
  // try to read as UTF-8. Text formats (.xyz, .cif, .poscar) are handled
  // by vite-plugin-raw-text above (they use ?raw, not ?url).
  assetsInclude: [
    `src/site/xrd/**`,
    `**/*.tdb`,
    `**/*.bxsf.gz`,
    `**/*.frmsf.gz`,
    `**/*.cube.gz`,
    `**/*.xyz.gz`,
    `**/*.lammpstrj.gz`,
    `**/*CHGCAR*.gz`,
    `**/*LOCPOT*.gz`,
    `**/*ELFCAR*.gz`,
    `**/*.traj`,
    `**/*.h5`,
    `**/*.bz2`,
    `**/vasp-XDATCAR*.gz`,
  ],
})
