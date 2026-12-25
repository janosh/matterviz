<script lang="ts" module>
  type StubNode = { tag: string; props: Record<string, unknown> }
  export const stub_state = {
    nodes: [] as StubNode[],
    pending_tag: ``,
    tasks: [] as (() => void)[],
    // each recorded task's key and scheduling options (stage, after, before), in task order
    task_specs: [] as { key?: unknown; options: Record<string, unknown> }[],
  }
</script>

<script lang="ts">
  // Recording node for `threlte_stub.T` (see threlte-stub.ts)
  import type { Snippet } from 'svelte'
  import { PerspectiveCamera } from 'three/webgpu'

  let {
    children,
    ...rest
  }: { children?: Snippet<[{ ref: unknown }]> } & Record<string, unknown> = $props()
  const node: StubNode = {
    tag: stub_state.pending_tag,
    get props() {
      return rest
    },
  }
  stub_state.nodes.push(node)
  $effect(() => () => {
    stub_state.nodes.splice(stub_state.nodes.indexOf(node), 1)
  })
</script>

<!-- <T> hands its object to its children; only a camera's children (OrbitControls) read it -->
{@render children?.({ ref: new PerspectiveCamera() })}
