<script lang="ts">
  // Demo pages bind isosurface_settings. Other viewer inputs are read-only here.
  import { register_stub } from './reactive-renderer-registry.ts'

  let { isosurface_settings = $bindable(), ...rest }: Record<string, unknown> = $props()
  register_stub({
    read: () => ({ ...rest, isosurface_settings }),
    write(key, value) {
      if (key !== `isosurface_settings`) throw new Error(`Unexpected binding: ${key}`)
      isosurface_settings = value
    },
  })
</script>
