import { svelte } from '@sveltejs/vite-plugin-svelte'
import { resolve } from 'node:path'
import { make_config } from 'svelte-widgets/vite-config'
import { defineConfig, type PluginOption } from 'vite-plus'
import {
  hdf5_free_parse_worker,
  lib_aliases,
  threlte_catalogue,
  vite_plugin_json_gz,
} from '../../src/vite-plugins.ts'

// Fail the build instead of shipping a worker that only breaks inside a VS Code webview
const self_contained_worker: PluginOption = {
  name: `self-contained-worker`,
  generateBundle(_options, bundle) {
    const files = Object.keys(bundle)
    if (files.length > 1) {
      throw new Error(`Webview workers must be single files, got ${files.join(`, `)}`)
    }
  },
}

// The symmetry worker loads moyo's WASM as a sibling asset, which a webview worker can neither
// carry nor fetch. The webview registers its WASM URL, which keeps symmetry analysis on the
// main thread (see symmetry/analyze.ts), so its worker entry is never started: stub it.
const stub_moyo_worker: PluginOption = {
  name: `stub-moyo-worker`,
  load: (identifier: string) =>
    identifier.replace(/\?.*$/, ``).endsWith(`/symmetry/moyo-worker.ts`)
      ? `throw new Error('symmetry analysis runs on the main thread in the VS Code webview')`
      : null,
}

export default defineConfig(({ mode }) => ({
  // Relative asset URLs: the webview loads dist/webview.js from a vscode-resource URL, so the
  // default absolute `/assets/<worker>.js` would resolve against that origin's root and 404.
  base: `./`,
  // vite@8's Plugin type and the svelte plugin's bundled copy are two instances
  // of the same type; comparing them exceeds TS's instantiation depth, so widen
  // to vite's own PluginOption[] to keep defineConfig's overload check shallow.
  plugins: [
    vite_plugin_json_gz(),
    threlte_catalogue(),
    mode === `test`
      ? {
          // just ignore svelte files in test mode
          name: `svelte-mock`,
          resolveId: (identifier: string) =>
            identifier.endsWith(`.svelte`) ? identifier : null,
          load: (identifier: string) =>
            identifier.endsWith(`.svelte`) ? `export default {}` : null,
        }
      : svelte(),
  ] as PluginOption[],
  // Webview workers start from blob URLs of their fetched scripts (see file-viewer/main.ts),
  // where neither relative imports nor relative asset URLs resolve, so each worker must be one
  // self-contained file. This inlines the lazily imported h5wasm chunk, making the HDF5 parse
  // worker ~5 MB.
  worker: {
    format: `es`,
    plugins: () =>
      [
        vite_plugin_json_gz(),
        hdf5_free_parse_worker(),
        stub_moyo_worker,
        self_contained_worker,
      ] as PluginOption[],
    rolldownOptions: { output: { codeSplitting: false } },
  },
  build: {
    outDir: `dist`,
    rolldownOptions: {
      input: resolve(import.meta.dirname, `../../src/lib/file-viewer/main.ts`),
      output: { entryFileNames: `webview.js`, format: `es` },
    },
    emptyOutDir: false,
    // The entry's stylesheet, WASM and static imports, for the extension's create_html
    manifest: `manifest.json`,
    chunkSizeWarningLimit: 6000,
    // Taken from the shared config rather than repeated: vite's default target lacks
    // light-dark(), so LightningCSS downlevels app.css's tokens into an OS-prefers-color-scheme
    // polyfill that ignores the color-scheme the webview sets from VS Code's theme.
    cssTarget: make_config().build.cssTarget,
  },
  resolve: { alias: lib_aliases },
}))
