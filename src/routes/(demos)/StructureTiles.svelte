<script lang="ts">
  // One tile per picked structure (styled in demo.css), tinted with its plot series color
  import type { Crystal } from '#lib'
  import { MiddleEllipsis } from '#lib/layout/index.ts'
  import { add_alpha, plot_color } from '#lib/colors/index.ts'
  import { structure_map } from '#site/structures.ts'
  import type { Snippet } from 'svelte'

  let { struct_ids, tile }: { struct_ids: string[]; tile: Snippet<[Crystal]> } = $props()
</script>

<div class="selected-structures-grid">
  {#each struct_ids as struct_id, idx (struct_id)}
    {const struct_obj = $derived(structure_map.get(struct_id))}
    {#if struct_obj}
      <div class="structure-tile" style:background-color={add_alpha(plot_color(idx), 0.15)}>
        <h3><MiddleEllipsis text={struct_id} /></h3>
        {@render tile(struct_obj)}
      </div>
    {/if}
  {/each}
</div>
