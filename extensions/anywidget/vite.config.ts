import { make_config } from 'svelte-widgets/vite-config'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { defineConfig, type Plugin, type PluginOption, type Rolldown } from 'vite-plus'
import {
  three_compat_alias,
  threlte_catalogue,
  vite_plugin_json_gz,
  vite_plugin_moyo_wasm_source,
  widget_components,
} from '../../src/vite-plugins.ts'
import { scoped_app_css } from '../../src/elements/scoped-css.ts'
import { COMPONENTS } from '../../src/elements/components.ts'
import type * as widget_module from './index.ts'
import { widget_model_schema } from './model-schema.ts'

// dist/, where the `matterviz` imports resolve
const dist_dir = resolve(import.meta.dirname, `../../dist`)

const hdf5_stub = resolve(import.meta.dirname, `hdf5-stub.ts`)

// The single-file bundle can't ship moyo's (spglib) symmetry WASM as a sibling asset, so the
// page and its workers load the installed version from jsDelivr, only once an analysis runs
const { version: moyo_version } = createRequire(import.meta.url)(
  `@spglib/moyo-wasm/package.json`,
) as { version: string }
const moyo_wasm_cdn = `https://cdn.jsdelivr.net/npm/@spglib/moyo-wasm@${moyo_version}/moyo_wasm_bg.wasm`
const moyo_wasm_from_cdn = () =>
  vite_plugin_moyo_wasm_source(`moyo-wasm-cdn`, JSON.stringify(moyo_wasm_cdn))

// The bundle loads from a blob:, CDN or file:// URL, against which emitted worker files can't
// start, so each `new Worker(new URL('./x.js', import.meta.url), options)` becomes Vite's inline
// worker: shipped as a string, run from a blob: URL (same-origin with the notebook page)
const worker_url_re =
  /new Worker\(\s*new URL\(\s*(?<quote>[`'"])(?<path>\.\/[\w.-]+)\k<quote>,\s*import\.meta\.url\s*\)\s*,/g
export const inline_workers: Plugin = {
  name: `inline-workers`,
  enforce: `pre`,
  transform(code, identifier) {
    if (!code.includes(`new Worker(`)) return null
    const imports: string[] = []
    const inlined = code.replaceAll(worker_url_re, (_match, _quote, path: string) => {
      const name = `__inline_worker_${imports.length}`
      imports.push(`import ${name} from ${JSON.stringify(`${path}?worker&inline`)}`)
      return `new ${name}(`
    })
    // any other new Worker(new URL(...)) would emit a worker file this bundle can't start
    if (/new Worker\(\s*new URL\(/.test(inlined)) {
      throw new Error(`inline-workers: unmatched new Worker(new URL(...)) in ${identifier}`)
    }
    return imports.length ? { code: `${imports.join(`\n`)}\n${inlined}`, map: null } : null
  },
}

// The class every widget element carries: anywidget.ts injects app.css scoped to it (as is, its
// bare input/button rules and :root color-scheme would restyle the whole notebook page)
export const widget_scope = `.matterviz-widget`

// Writes build/widget-model-keys.json (WIDGET_MODEL_KEYS) and build/widget-model-schema.json (each
// widget's data keys and each key's JSON kinds, typed from the props it drives, see
// model-schema.ts) so Python wrappers can generate and test their traits without a browser.
// Imports the built single file itself (what ships is what's described), with happy-dom's DOM
// globals installed since module-level code reads them
let preprocessors: Record<string, string[]> = {} // per widget_type, for emit_widget_chunks
const emit_widget_model_keys: Rolldown.Plugin = {
  name: `emit-widget-model-keys`,
  async writeBundle({ dir }) {
    if (!dir) throw new Error(`emit-widget-model-keys: build has no output dir`)
    const { Window } = await import(`happy-dom`)
    const happy_window = new Window()
    const globals = globalThis as Record<string, unknown>
    const added = Object.getOwnPropertyNames(happy_window).filter((key) => !(key in globals))
    for (const key of added) globals[key] = Reflect.get(happy_window, key)
    globals.window = happy_window
    try {
      // import() caches by URL, so a watch rebuild needs a fresh one to read the new bundle
      const bundle_url = `${pathToFileURL(`${dir}/matterviz.js`).href}?build=${Date.now()}`
      const bundle = (await import(bundle_url)) as typeof widget_module
      const model_keys = await bundle.widget_model_keys()
      const model_meta = await bundle.widget_model_meta()
      preprocessors = Object.fromEntries(
        Object.entries(model_meta).map(([type, meta]) => [type, meta.preprocessors]),
      )
      const { schema, option_types } = widget_model_schema(
        `${dist_dir}/types`,
        COMPONENTS,
        await bundle.widget_model_targets(),
        model_keys,
        model_meta,
      )
      const write_json = (name: string, data: unknown): void =>
        writeFileSync(`${dir}/${name}`, `${JSON.stringify(data, null, 2)}\n`)
      write_json(`widget-model-keys.json`, model_keys)
      write_json(`widget-model-schema.json`, schema)
      write_json(`widget-option-types.json`, option_types)
    } finally {
      for (const key of [...added, `window`]) Reflect.deleteProperty(globals, key)
      await happy_window.happyDOM.close()
    }
  },
}

// Each Svelte component's CSS import becomes a module registering that CSS with widget-css.ts
// (`import css from '<id>?inline'; widget_css.register(css)`): both outputs carry their CSS in the
// JS (no stylesheet for hosts to load), each split chunk its own components'. The wrapper's id is
// hex: vite:css and vite-plugin-svelte claim ids containing .css or .svelte
const css_module_prefix = `\0matterviz-css:`
const widget_css_module = resolve(import.meta.dirname, `widget-css.ts`)
export const register_css: Plugin = {
  name: `register-css`,
  enforce: `pre`,
  resolveId(source) {
    if (!source.endsWith(`.css`) || /[?&]inline\b/.test(source)) return null
    // other CSS would need a resolve and a different wrapper: fail rather than ship it unstyled
    if (!/^\/.+\.svelte\?svelte&type=style&lang\.css$/.test(source))
      throw new Error(`register-css: ${source} is no Svelte component style`)
    const id = `${css_module_prefix}${Buffer.from(source).toString(`hex`)}`
    return { id, moduleSideEffects: true }
  },
  load(id) {
    if (!id.startsWith(css_module_prefix)) return null
    const css_id = Buffer.from(id.slice(css_module_prefix.length), `hex`).toString()
    return `import css from ${JSON.stringify(css_id.replace(`?`, `?inline&`))}
import { widget_css } from ${JSON.stringify(widget_css_module)}
widget_css.register(css)`
  },
}

const minified = { minify: true, comments: false } as const

// svelte() ships its own copy of Vite's Plugin type; inferring the array element
// type deep-compares them and exceeds TypeScript's instantiation depth.
const plugins = [
  register_css as unknown, // before svelte(), which resolves its CSS ids itself
  inline_workers as unknown,
  moyo_wasm_from_cdn() as unknown,
  vite_plugin_json_gz() as unknown,
  svelte() as unknown,
  widget_components(`${dist_dir}/src`) as unknown,
  threlte_catalogue(`${dist_dir}/src`) as unknown,
] as PluginOption[]

// match the root matterviz printWidth: both checks cover these files, so a narrower
// width here would have each `vp check --fix` undo the other's formatting
// Writes build/split/widget-chunks.json: per widget_type, the split build's files a page showing
// the widget can load, so offline HTML exports embed only those
const emit_widget_chunks: Rolldown.Plugin = {
  name: `emit-widget-chunks`,
  generateBundle(_options, bundle) {
    const chunks = Object.values(bundle).filter((file) => file.type === `chunk`)
    // the chunk holding a module and, where others share it, the one re-exporting it for import()
    const chunks_of = (path: string): Rolldown.OutputChunk[] => {
      const found = chunks.filter(
        ({ facadeModuleId, moduleIds }) => facadeModuleId === path || moduleIds.includes(path),
      )
      if (!found.length) throw new Error(`emit-widget-chunks: no chunk holds ${path}`)
      return found
    }
    // the chunks' files and their imports', those loaded on demand only if `lazy`
    const closure = (roots: Rolldown.OutputChunk[], lazy: boolean): Set<string> => {
      const names = new Set(roots.map(({ fileName }) => fileName))
      for (const name of names) {
        const file = bundle[name]
        if (file?.type !== `chunk`) throw new Error(`emit-widget-chunks: no chunk ${name}`)
        for (const dep of [...file.imports, ...(lazy ? file.dynamicImports : [])])
          names.add(dep)
      }
      return names
    }
    const source = (name: string) => chunks_of(resolve(import.meta.dirname, `${name}.ts`))
    const shared = closure([`index`, `anywidget`, `standalone`].flatMap(source), false)
    const files = Object.entries(COMPONENTS).map(([widget_type, path]) => {
      const roots = [
        ...chunks_of(resolve(dist_dir, `src`, `${path}.svelte`)),
        ...preprocessors[widget_type].flatMap((name) => source(`preprocessors/${name}`)),
      ]
      return [widget_type, [...shared.union(closure(roots, true))].toSorted()]
    })
    this.emitFile({
      type: `asset`,
      fileName: `widget-chunks.json`,
      source: JSON.stringify(Object.fromEntries(files)),
    })
  },
}

const config = make_config({ fmt: { printWidth: 95 } })

export default defineConfig({
  ...config, // shared lint/fmt/build
  define: { SCOPED_APP_CSS: JSON.stringify(scoped_app_css(widget_scope)) },
  resolve: {
    // Array form so `three` matches exactly — a string alias prefix-matches and would
    // rewrite three/webgpu, three/tsl and three/examples/* too.
    alias: [
      // The widget never parses HDF5 client-side (the Python package parses on the Python
      // side), so stub out h5wasm (~5 MB of WASM) and the HDF5 trajectory parser and run that
      // dist/src/trajectory/open.js imports on demand (~80 kB)
      ...[`h5wasm`, /^\.\/(?:parse|runs)\/hdf5\.js$/].map((find) => ({
        find,
        replacement: hdf5_stub,
      })),
      // without h5wasm the HDF5 parse worker equals the other one: inline that once
      {
        find: `./parse-hdf5-worker.js?worker&inline`,
        replacement: `./parse-worker.js?worker&inline`,
      },
      three_compat_alias,
    ],
    // `matterviz` is a link: dependency, so its dist resolves `three/webgpu` from the repo
    // root's store while this package resolves it from its own. Two copies means the
    // lights registered by one are unknown to the other's LightsNode ("Light node not
    // found"), which renders every lit mesh black in the standalone/CDN bundle.
    dedupe: [`three`],
  },
  plugins,
  // One file per worker (an inline one has no URL to load chunks from), as classic scripts:
  // Chromium refuses module workers on file:// pages, i.e. in offline HTML exports
  worker: {
    format: `iife`,
    plugins: () => [moyo_wasm_from_cdn(), vite_plugin_json_gz()],
    rolldownOptions: { output: { codeSplitting: false } },
  },
  build: {
    ...config.build, // keep shared cssTarget: esnext (for light-dark())
    outDir: `build`,
    lib: { entry: resolve(import.meta.dirname, `index.ts`), fileName: `matterviz` },
    rolldownOptions: {
      // Nothing bundles these files again, so minify fully (Vite's ES lib builds keep whitespace
      // and pure annotations for a consumer's tree-shaking). build/matterviz.js is one file for
      // hosts loading the bundle as text, build/split/ an entry + per-widget chunks for hosts
      // importing it by URL (a 2D plot skips three.js)
      output: [
        { ...minified, codeSplitting: false, plugins: [emit_widget_model_keys] },
        {
          ...minified,
          dir: resolve(import.meta.dirname, `build/split`),
          plugins: [emit_widget_chunks],
          // widget-css.ts as a chunk without imports, so no chunk registering CSS is part of an
          // import cycle that would evaluate it before the registry
          codeSplitting: {
            groups: [{ name: `widget-css`, test: (id: string) => id === widget_css_module }],
          },
          // a shared chunk is named after one of its modules: the Svelte runtime's took d3-color's
          chunkFileNames: ({ moduleIds }) =>
            moduleIds.some((id) => id.endsWith(`/svelte/src/internal/client/runtime.js`))
              ? `svelte-[hash].js`
              : `[name]-[hash].js`,
        },
      ],
    },
  },
})
