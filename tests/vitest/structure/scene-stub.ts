// Stands in for the 3D canvas, which can't render in happy-dom: mock StructureScene.svelte with
// this module to record the props the scene receives, and @threlte/core's Canvas with `Canvas`
import type StructureScene from '#lib/structure/StructureScene.svelte'
import type { ComponentProps } from 'svelte'
import { OrthographicCamera } from 'three/webgpu'

type SceneProps = ComponentProps<typeof StructureScene>

export const scene_stub = {
  all: [] as SceneProps[],
  get props() {
    return this.all.at(-1)
  },
}

export const Canvas = (anchor: Node, props: { children: (anchor: Node) => void }) =>
  props.children(anchor)

export default (_anchor: Node, props: SceneProps) => {
  scene_stub.all.push(props)
  props.camera = new OrthographicCamera()
  return {}
}
