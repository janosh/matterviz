<script lang="ts">
  // Sunburst of space group counts with crystal systems as the inner ring, from space group
  // numbers, symbols or counts and from structures analyzed in the browser
  import type { ComponentProps } from 'svelte'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import ViewerNotices from '#lib/layout/ViewerNotices.svelte'
  import type { StructureInput } from '#lib/plot/core/structure-input.ts'
  import { spacegroup_sunburst_data } from '#lib/symmetry/spacegroups.ts'
  import type { SpacegroupData } from '#lib/symmetry/spacegroups.ts'
  import { create_spacegroup_counts } from '#lib/symmetry/structure-spacegroups.svelte.ts'
  import Sunburst from './Sunburst.svelte'

  let {
    data = [],
    structures,
    label_text = `label+value`,
    controls_open = $bindable(false),
    zoom_root_id = $bindable(null),
    ...rest
  }: Omit<ComponentProps<typeof Sunburst>, `data`> & {
    // Space groups to count, as numbers (1-230), Hermann-Mauguin symbols or numeric strings,
    // or pre-counted as { space_group: count }. Unparsable entries are left out and named in
    // a notice.
    data?: SpacegroupData
    // Structures whose space groups are found in the browser (moyo, off-thread) and counted
    // on top of `data`
    structures?: StructureInput
  } = $props()

  const spacegroups = create_spacegroup_counts(
    () => data,
    () => structures,
  )
  const nodes = $derived(spacegroup_sunburst_data(spacegroups.counts))
  // dismissing hides the notice until the message changes
  let error_msg = $derived(spacegroups.error)
</script>

<!-- one positioned root: the notice floats over the chart instead of pushing it down -->
<div style="position: relative; height: 100%" aria-busy={spacegroups.computing}>
  <Sunburst {...rest} data={nodes} {label_text} bind:controls_open bind:zoom_root_id />
  <ViewerNotices>
    <StatusMessage bind:message={error_msg} type="error" dismissible />
  </ViewerNotices>
</div>
