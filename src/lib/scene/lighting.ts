// Depth cueing, shared by SceneLights and SurfaceMaterial: a scene fog node with a linear
// fade from none at the content's nearest point to `strength` at its farthest, toward the
// viewer's CSS background color (the canvas is clear).
import { get_bg_color } from 'svelte-widgets/attachments'
import { agxToneMapping, mix, output, positionView, uniform, vec4 } from 'three/tsl'
import {
  type Camera,
  Color,
  type Node,
  type Object3D,
  type Scene,
  type WebGPURenderer,
} from 'three/webgpu'
import { agx_exposure, untone_agx } from './tone-mapping.ts'

// color: background in linear sRGB; the fade starts at view depth `near` and reaches
// `strength` `span` deeper; `shown` is 0 while a transparent capture suspends the cue, kept
// apart from `strength` so a strength change during the capture survives its release
const cue_uniforms = () => ({
  color: uniform(new Color(1, 1, 1)),
  near: uniform(0),
  span: uniform(1),
  strength: uniform(0),
  shown: uniform(1),
})
export type DepthCue = ReturnType<typeof cue_uniforms> & { factor: Node<`float`> }
// Each scene's active DepthCue (set by SceneLights while its fog is on), so materials that
// tone-map themselves (SurfaceMaterial) can apply the same fade before their own untone_agx
// step, and transparent captures can suspend it. Keyed by the scene (an Object3D root).
export const depth_cues = new WeakMap<Object3D, DepthCue>()

// Scenes drawn through a post-processing pipeline (AmbientOcclusion), by scene: captures
// (PNG, video, thumbnails) draw through render_scene so they keep the effect
export const scene_renders = new WeakMap<Object3D, (camera: Camera) => void>()
// Key of SceneLights' per-frame camera and depth-cue update, so AmbientOcclusion's render task
// can run after it (both run in the render stage, before Threlte's auto render)
export const scene_lights_task = Symbol(`matterviz-scene-lights`)
// The same update by scene, so captures light and fade the scene for the camera they draw with
export const scene_aims = new WeakMap<Object3D, (camera: Camera) => void>()
export const render_scene = (renderer: WebGPURenderer, scene: Scene, camera: Camera) => {
  scene_aims.get(scene)?.(camera)
  const render = scene_renders.get(scene)
  if (render) render(camera)
  else renderer.render(scene, camera)
}

export const create_depth_cue = (): DepthCue => {
  const uniforms = cue_uniforms()
  const { near, span, strength, shown } = uniforms
  const factor = positionView.z
    .negate()
    .sub(near)
    .div(span)
    .clamp(0, 1)
    .mul(strength)
    .mul(shown)
  return { ...uniforms, factor }
}

// Under AgX the fade mixes displayed colors: AgX compresses highlights, so mixing toward an
// untoned background before the tone map would wash out even a slight fade
export const depth_cue_fog = (cue: DepthCue, agx: boolean): Node => {
  const { color, factor } = cue
  // @types/three declares agxToneMapping's result as a bare Node
  const toned = agxToneMapping(output.rgb, agx_exposure) as Node<`vec3`>
  const rgb = agx
    ? untone_agx(mix(toned, color, factor), agx_exposure)
    : mix(output.rgb, color, factor)
  return vec4(rgb, output.a)
}

// The canvas is transparent, so its background is its ancestors' backgrounds composited down
// to the first opaque one or the page canvas (get_bg_color crosses shadow roots: notebooks
// like marimo mount widgets in one). Painting that into a 1px canvas resolves any CSS color
// syntax to sRGB bytes.
let probe: CanvasRenderingContext2D | null | undefined
export function css_background_rgb(element: Element): [number, number, number] {
  probe ??= document.createElement(`canvas`).getContext(`2d`, { willReadFrequently: true })
  if (!probe) throw new Error(`css_background_rgb needs a 2D canvas context`)
  probe.fillStyle = get_bg_color(element)
  probe.fillRect(0, 0, 1, 1)
  const [red, green, blue] = probe.getImageData(0, 0, 1, 1).data
  return [red, green, blue]
}
