<script lang="ts">
  // three's TransformControls arrows, moving a point that rests at `position` between drags.
  // During a drag `position` is ignored (the host may wrap what it moves back into the cell),
  // `orbit_controls` pause and `on_move` gets each step's displacement.
  import { subtract, type Vec3 } from '#lib/math.ts'
  import { T, useThrelte } from '@threlte/core'
  import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
  import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
  import { Group } from 'three/webgpu'

  let {
    position,
    snap = null,
    size = 1,
    orbit_controls,
    on_start,
    on_move,
    on_end,
  }: {
    position: Vec3
    snap?: number | null // step along each world axis (null moves freely)
    size?: number
    orbit_controls?: OrbitControls
    on_start?: () => void
    on_move?: (delta: Vec3) => void
    on_end?: () => void // also when unmounted or the pointer is lost mid-drag
  } = $props()

  const { camera, dom, invalidate, scene } = useThrelte()
  const handle = new Group()
  const { touchAction: touch_action } = dom.style // connecting sets it to none
  const controls = new TransformControls(camera.current, dom)
  let dragging = $state(false)
  let moved_to: Vec3 = [0, 0, 0]

  $effect.pre(() => {
    if (!dragging) handle.position.set(...position)
    invalidate()
  })
  $effect(() => void Object.assign(controls, { camera: $camera, translationSnap: snap, size }))

  controls.addEventListener(`change`, () => invalidate())
  controls.addEventListener(`objectChange`, () => {
    const next = handle.position.toArray()
    const delta = subtract(next, moved_to)
    moved_to = next
    if (delta.some(Boolean)) on_move?.(delta)
  })
  controls.addEventListener(`dragging-changed`, ({ value }) => {
    dragging = Boolean(value)
    if (orbit_controls) orbit_controls.enabled = !dragging
    if (dragging) moved_to = handle.position.toArray()
    if (dragging) on_start?.()
    else on_end?.()
  })

  $effect(() => {
    // pointercancel (touch scroll, OS gesture) drops the capture without a pointerup: three
    // then keeps dragging on hover
    const end_drag = () => {
      if (controls.dragging) controls.pointerUp(null)
    }
    const helper = controls.getHelper()
    controls.attach(handle)
    scene.add(helper)
    dom.addEventListener(`lostpointercapture`, end_drag)
    return () => {
      end_drag()
      dom.removeEventListener(`lostpointercapture`, end_drag)
      scene.remove(helper)
      controls.dispose()
      dom.style.touchAction = touch_action
      invalidate()
    }
  })
</script>

<T is={handle} />
