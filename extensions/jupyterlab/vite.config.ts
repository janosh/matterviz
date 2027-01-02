import { svelte } from '@sveltejs/vite-plugin-svelte'
import { resolve } from 'node:path'
import type { Plugin, PluginOption } from 'vite-plus'
import { defineConfig } from 'vite-plus'
import {
  hdf5_free_parse_worker,
  lib_aliases,
  threlte_catalogue,
  vite_plugin_json_gz,
} from '../../src/vite-plugins.ts'

// Root and extension Vite instances have recursively incompatible Plugin types.
const json_gz_plugin = () => vite_plugin_json_gz() as unknown as PluginOption

// `__vitePreload` uses `import(<expression>)`, which webpack can't analyze. With
// modulePreload off the dep lists are empty, so stub to `base_module()`.
const preload_helper_id = `\0vite/preload-helper.js`
const stub_vite_preload = (): Plugin => ({
  name: `stub-vite-preload`,
  enforce: `pre`,
  resolveId: (identifier: string) => (identifier === preload_helper_id ? identifier : null),
  load: (identifier: string) =>
    identifier === preload_helper_id
      ? `export const __vitePreload = (base_module) => base_module()`
      : null,
})

// webpack bundles any `new URL('x.js', import.meta.url)` it sees through its .js rule, so a worker
// URL became a module's exports, and inlines a build-machine file:/// path for import.meta.url.
// Resolve assets against the labextension's runtime static URL instead (`vp run build` copies
// lib/assets/ there unchanged, so the moyo worker still finds its WASM beside it).
const public_path = `__webpack_public_path__`
const asset_url = /new URL\("(?:\.\.?\/)?(?<path>assets\/[^"]+)", import\.meta\.url\)/g
export const assets_from_public_path = (): Plugin => ({
  name: `assets-from-public-path`,
  renderChunk: (code: string) =>
    code
      .replaceAll(
        asset_url,
        (_match, path: string) => `new URL(${JSON.stringify(path)}, ${public_path})`,
      )
      .replaceAll(`import.meta.url`, public_path),
})

export default defineConfig({
  // Relative asset URLs so @jupyter/builder can re-emit them under static/.
  // Absolute `/assets/...` 404 when Lab isn't served from the domain root.
  base: `./`,
  plugins: [
    json_gz_plugin(),
    threlte_catalogue() as unknown as PluginOption,
    stub_vite_preload(),
    assets_from_public_path(),
    svelte({ compilerOptions: { runes: true } }),
  ],
  // the default `iife` format emits each worker as one file
  worker: {
    plugins: () => [json_gz_plugin(), hdf5_free_parse_worker() as unknown as PluginOption],
  },
  build: {
    outDir: `lib`,
    target: `es2023`,
    modulePreload: false, // empty lists; stub above still required
    cssCodeSplit: false, // one file for package.json `style`
    // webpack minifies next; a second pass here only slows builds / stacks.
    minify: false,
    sourcemap: true,
    rolldownOptions: {
      input: resolve(import.meta.dirname, `src/index.ts`),
      // App-mode would drop `export default plugin` and Lab would load a no-op.
      preserveEntrySignatures: `strict`,
      // Shared Lab singletons — private copies break plugin-token identity.
      external: (identifier: string) => /^@(?:jupyterlab|lumino)\//.test(identifier),
      output: {
        format: `es`,
        entryFileNames: `index.js`,
        chunkFileNames: `chunks/[name]-[hash].js`,
        // package.json `style` points at a fixed path
        assetFileNames: (asset) =>
          asset.names?.some((name) => name.endsWith(`.css`))
            ? `index.css`
            : `assets/[name]-[hash][extname]`,
      },
    },
    chunkSizeWarningLimit: 6000, // three.js + MatterViz graph
  },
  resolve: { alias: lib_aliases },
})
