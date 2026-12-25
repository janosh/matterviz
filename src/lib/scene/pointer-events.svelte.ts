// Pointer events for the objects of a 3D scene. After pointer_events() ran during a component's
// init, `onclick`, `onpointermove`, ... props on any <T> object below it are pointer handlers.
// Each DOM event is raycast against those objects (not their children) and goes to the one hit
// front_hit picks, skipping what `clip_plane` (read per event) cuts away.
import { injectPlugin, isInstanceOf, useThrelte } from '@threlte/core'
import { getAbortSignal } from 'svelte'
import { type Intersection, type Object3D, type Plane, Raycaster, Vector2 } from 'three/webgpu'
import { front_hit } from './picking.ts'

const HANDLERS = [
  `onpointerenter`,
  `onpointermove`,
  `onpointerleave`,
  `onpointerdown`,
  `onclick`,
  `oncontextmenu`,
  `onpointermissed`, // gets the bare DOM event of a click that wasn't one on the object
] as const
type HandlerName = (typeof HANDLERS)[number]
type Handlers = Partial<Record<HandlerName, (event: unknown) => void>>

const CLICK_SLOP_PX = 8 // a press released farther away is a drag, not a click

export const pointer_events = (clip_plane?: () => Plane | null) => {
  const { camera, canvas, dom } = useThrelte()
  const targets = new Map<Object3D, Handlers>()
  const raycaster = new Raycaster()
  const pointer = new Vector2()
  let enabled = true
  let hovered: Intersection | undefined
  let pressed: { hit?: Intersection; client_x: number; client_y: number } | undefined

  injectPlugin(`matterviz-pointer-events`, (args) => {
    if (!isInstanceOf(args.ref, `Object3D`)) return undefined
    $effect.pre(() => {
      const { props } = args
      const ref: Object3D = args.ref
      if (!HANDLERS.some((name) => typeof props[name] === `function`)) return undefined
      targets.set(ref, props)
      return () => targets.delete(ref)
    })
    return { pluginProps: [...HANDLERS] }
  })

  // Labels and menus over the canvas also sit in `dom`, but their events aren't the scene's.
  // OrbitControls captures the pointer, which retargets a drag's events to `dom` itself.
  const on_scene = ({ target }: Event) => target === canvas || target === dom

  const hit_at = (event: MouseEvent): Intersection | undefined => {
    if (!enabled || !on_scene(event)) return undefined
    const { left, top, width, height } = canvas.getBoundingClientRect()
    pointer.set(
      ((event.clientX - left) / width) * 2 - 1,
      1 - ((event.clientY - top) / height) * 2,
    )
    raycaster.setFromCamera(pointer, camera.current)
    return front_hit(raycaster.intersectObjects([...targets.keys()], false), clip_plane?.())
  }

  const send = (name: HandlerName, hit: Intersection | undefined, nativeEvent: MouseEvent) => {
    if (hit) targets.get(hit.object)?.[name]?.({ ...hit, nativeEvent })
  }

  // the old mark's leave comes before the new one's enter; instances are marks of their own
  const hover = (hit: Intersection | undefined, event: MouseEvent) => {
    const left = hovered
    hovered = hit
    if (left?.object === hit?.object && left?.instanceId === hit?.instanceId) return
    send(`onpointerleave`, left, event)
    send(`onpointerenter`, hit, event)
  }

  const press = (event: PointerEvent) => {
    const hit = hit_at(event)
    pressed = { hit, client_x: event.clientX, client_y: event.clientY }
    send(`onpointerdown`, hit, event)
  }

  // A click belongs to the object both pressed and released on. The others hear they were missed
  // first, except of a right click.
  const click = (name: `onclick` | `oncontextmenu`, event: MouseEvent) => {
    if (!pressed || !on_scene(event)) return
    const { hit: start, client_x, client_y } = pressed
    if (Math.hypot(event.clientX - client_x, event.clientY - client_y) > CLICK_SLOP_PX) return
    let hit = hit_at(event)
    if (hit?.object !== start?.object || hit?.instanceId !== start?.instanceId) hit = undefined
    if (name === `onclick`)
      for (const [target, handlers] of targets)
        if (target !== hit?.object) handlers.onpointermissed?.(event)
    send(name, hit, event)
  }

  $effect(() => {
    const opts = { signal: getAbortSignal() }
    const move = (event: PointerEvent) => {
      const hit = hit_at(event)
      hover(hit, event)
      send(`onpointermove`, hit, event)
    }
    const leave = (event: PointerEvent) => hover(undefined, event)
    dom.addEventListener(`pointermove`, move, opts)
    dom.addEventListener(`pointerleave`, leave, opts)
    dom.addEventListener(`pointercancel`, leave, opts)
    dom.addEventListener(`pointerdown`, press, opts)
    dom.addEventListener(`click`, (event) => click(`onclick`, event), opts)
    dom.addEventListener(`contextmenu`, (event) => click(`oncontextmenu`, event), opts)
  })

  // While off, nothing is hit: the next pointermove ends a hover, clicks reach no object
  return { set_enabled: (on: boolean): void => void (enabled = on) }
}
