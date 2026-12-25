<script lang="ts">
  // three's OrbitControls steering `camera`. `paused` holds it still for a camera flight.
  import { T, useTask, useThrelte } from '@threlte/core'
  import { untrack } from 'svelte'
  import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
  import type { OrthographicCamera, PerspectiveCamera } from 'three/webgpu'
  import type { build_orbit_props } from './props.svelte.ts'

  let {
    camera,
    orbit_props,
    paused = false,
    controls = $bindable(),
  }: {
    camera: PerspectiveCamera | OrthographicCamera
    orbit_props: ReturnType<typeof build_orbit_props>
    paused?: boolean
    controls?: OrbitControls
  } = $props()

  // Listens on the canvas's wrapper, as labels over the canvas would else take drags and wheels
  const { dom, invalidate } = useThrelte()
  const orbit: OrbitControls = new OrbitControls(
    untrack(() => camera),
    dom,
  )
  const damping = $derived(!paused && orbit_props.enableDamping)
  const spinning = $derived(!paused && orbit_props.autoRotate)

  // `change` invalidates, so a pose that came to rest stops rendering
  useTask(() => void orbit.update(), {
    autoInvalidate: false,
    running: () => damping || spinning,
  })
  // apply a new target, limits or damping (update() also writes the camera pose)
  $effect(() => {
    void [orbit_props, damping]
    orbit.update()
  })
</script>

<T
  is={orbit}
  bind:ref={controls}
  {...orbit_props}
  enablePan={false}
  enabled={!paused}
  enableDamping={damping}
  autoRotate={spinning}
  onchange={() => {
    invalidate()
    orbit_props.onchange()
  }} />
