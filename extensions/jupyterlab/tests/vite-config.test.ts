// webpack (jupyter-builder's second stage) bundles any `new URL('x.js', import.meta.url)` through
// its .js rule, so worker URLs became module exports, and inlines a file:/// build path for
// import.meta.url. The Vite stage resolves assets against webpack's runtime public path instead.
import { describe, expect, test } from 'vite-plus/test'
import { assets_from_public_path } from '../vite.config.ts'

const render = (code: string): string => {
  const { renderChunk } = assets_from_public_path()
  if (typeof renderChunk !== `function`) throw new TypeError(`renderChunk missing`)
  return renderChunk.call({} as never, code, {} as never, {} as never, {} as never) as string
}

describe(`assets_from_public_path`, () => {
  test.each([
    [
      `new Worker(new URL(new URL("../assets/moyo-worker-a1.js", import.meta.url).href, "" + import.meta.url), { type: \`module\` })`,
      `new Worker(new URL(new URL("assets/moyo-worker-a1.js", __webpack_public_path__).href, "" + __webpack_public_path__), { type: \`module\` })`,
    ],
    [
      `new URL(new URL("../assets/moyo_wasm_bg-b2.wasm", import.meta.url).href, import.meta.url)`,
      `new URL(new URL("assets/moyo_wasm_bg-b2.wasm", __webpack_public_path__).href, __webpack_public_path__)`,
    ],
    [
      `new URL("./assets/x.wasm", import.meta.url)`,
      `new URL("assets/x.wasm", __webpack_public_path__)`,
    ],
    [
      `__vitePreload(() => base_module(), [], import.meta.url)`,
      `__vitePreload(() => base_module(), [], __webpack_public_path__)`,
    ],
  ])(`%s`, (code, expected) => {
    const rendered = render(code)
    expect(rendered).toBe(expected)
    expect(rendered).not.toContain(`import.meta`)
  })
})
