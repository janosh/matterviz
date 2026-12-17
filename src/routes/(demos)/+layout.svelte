<script lang="ts">
  // oxlint-disable-next-line import/no-unassigned-import -- styles shared by all demo pages
  import './demo.css'
  import { page } from '$app/state'
  import { page_components } from '#site/state.svelte.ts'
  import type { Snippet } from 'svelte'
  import { createAttachmentKey } from 'svelte/attachments'
  import PropsTable from 'svelte-widgets/PropsTable.svelte'
  import loaders from 'virtual:prop-docs'

  let { children }: { children?: Snippet<[]> } = $props()
  let names = $derived(page_components(page.route.id ?? ``))
  const scroll_props = (component: string) => ({
    class: `bleed-1400`,
    [createAttachmentKey()]: (table: HTMLElement) => {
      // Keep the source index out of the initial page bundle.
      void import('#site/prop-type-links.ts').then(({ link_prop_types }) => {
        if (table.isConnected) link_prop_types(table, component)
      })
    },
  })
</script>

<!-- No wrapper element: the root layout's heading-anchor selector matches headings at
     most one level below <main>, so an extra div here would silently drop the anchors -->
{@render children?.()}
<!-- page-wide (up to 1400px) like the demos, so long types and descriptions wrap in their
columns; the wrapper scrolls on screens too narrow for the table's minimum -->
{#each names as name (name)}
  <PropsTable {name} {loaders} scroll_props={scroll_props(name)} />
{/each}
