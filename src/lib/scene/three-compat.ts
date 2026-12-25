// Our builds alias bare `three` (used by three's addons and @threlte) here so the bundle has
// one three, the WebGPU build; else both ship (~125 KB brotli) and cross-copy `instanceof`
// fails. `three/webgpu` re-exports all of `three` bar WebGL-only names, of which the bundle
// needs only the one stubbed below.
export * from 'three/webgpu'

// Threlte imports WebGLRenderer as its default, but every <Canvas> here passes createRenderer
export const WebGLRenderer = function () {
  throw new Error(
    `WebGLRenderer is unavailable: matterviz renders only through WebGPURenderer.`,
  )
}
