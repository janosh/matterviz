<script lang="ts">
  // HTML label or menu anchored to a point of a 3D scene. Pointer-transparent unless
  // `interactive`: it sits over the canvas, so it would otherwise swallow the hovers and clicks
  // meant for the geometry under it. Atom labels, which can number thousands,
  // share one element and one per-frame pass instead (SiteLabels.svelte).
  import type { Vec2, Vec3 } from '#lib/math.ts'
  import { T, useTask, useThrelte } from '@threlte/core'
  import { type Snippet, untrack } from 'svelte'
  import { Group, Raycaster, Vector2, Vector3 } from 'three/webgpu'
  import type { Object3D, OrthographicCamera, PerspectiveCamera } from 'three/webgpu'

  let {
    position = [0, 0, 0],
    center = false,
    interactive = false,
    follow_camera = true,
    occlude,
    z_range = [16777271, 0],
    children,
  }: {
    position?: Vec3 // in the space of the enclosing group
    center?: boolean // center the label on the point instead of hanging it off its top left
    interactive?: boolean
    follow_camera?: boolean // false keeps the label where it opened
    occlude?: Object3D[] // objects that hide the label when in front of it
    z_range?: Vec2 // CSS z-index at the camera's near and far plane
    children: Snippet
  } = $props()

  const { camera, size, dom, renderStage } = useThrelte()
  const anchor = new Group()
  const [world, point] = [new Vector3(), new Vector3()]
  const raycaster = new Raycaster()
  let element: HTMLElement | undefined

  // the styles last written, since reading them back from the element is slow
  const written: Partial<Record<`display` | `transform` | `zIndex`, string>> = {}
  const write = (key: keyof typeof written, value: string) => {
    if (!element || written[key] === value) return
    element.style[key] = value
    written[key] = value
  }

  const update = () => {
    const cam = camera.current as PerspectiveCamera | OrthographicCamera
    cam.updateMatrixWorld()
    anchor.updateWorldMatrix(true, false)
    world.setFromMatrixPosition(anchor.matrixWorld)
    // the camera looks down its own -z axis
    let visible = point.copy(world).applyMatrix4(cam.matrixWorldInverse).z <= 0
    const distance = point.length()
    point.applyMatrix4(cam.projectionMatrix)
    if (visible && occlude) {
      raycaster.setFromCamera(new Vector2(point.x, point.y), cam)
      const [hit] = raycaster.intersectObjects(occlude, true)
      visible = !hit || world.distanceTo(raycaster.ray.origin) < hit.distance
    }
    write(`display`, visible ? `` : `none`)
    if (!visible) return
    const [z_near, z_far] = z_range
    const slope = (z_far - z_near) / (cam.far - cam.near)
    write(`zIndex`, `${Math.round(z_far + slope * (distance - cam.far))}`)
    const left = ((point.x + 1) / 2) * size.current.width
    const top = ((1 - point.y) / 2) * size.current.height
    const shift = center ? ` translate(-50%, -50%)` : ``
    write(`transform`, `translate3d(${left.toFixed(2)}px, ${top.toFixed(2)}px, 0)${shift}`)
  }
  useTask(update, { stage: renderStage, autoInvalidate: false, running: () => follow_camera })
  // place it on mount and resize, which may draw no frame
  $effect(() => {
    void $size
    untrack(update)
  })

  const portal = (node: HTMLElement) => {
    element = node
    dom.append(node)
    return () => node.remove()
  }
</script>

<!-- inside the anchor: moving the last node of this component's DOM range would make closing
the label remove its siblings too -->
<T is={anchor} {position}>
  <div
    style="position: absolute; top: 0; left: 0; width: min-content"
    style:pointer-events={interactive ? null : `none`}
    {@attach portal}>
    {@render children()}
  </div>
</T>
