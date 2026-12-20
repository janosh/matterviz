<script lang="ts">
  import type { CifSymmetry } from './parsers/cif-symmetry.ts'
  import Dialog from 'svelte-widgets/Dialog.svelte'
  import Structure from './Structure.svelte'

  let {
    block,
    settings,
    listed,
  }: {
    block: string
    settings: CifSymmetry[`settings`]
    listed: number
  } = $props()
  let hall_number = $derived(settings[0].hall_number)

  // Keep file drops and keyboard edits inside the modal, away from the loaded structure.
  function block_drop(event: DragEvent) {
    event.stopPropagation()
    event.preventDefault()
  }

  async function expand(content: string, hall: number) {
    const { preview_cif } = await import('./parse.ts')
    return preview_cif(content, hall)
  }
</script>

<Dialog
  aria-label="Unverified expansion"
  onkeydown={(event) => event.stopPropagation()}
  ondragenter={block_drop}
  ondragover={block_drop}
  ondrop={block_drop}
  data-export-exclude
  style="pointer-events: auto; --dialog-width: 40rem"
>
  {#snippet trigger(props)}
    <button
      type="button"
      style="align-self: center; pointer-events: auto"
      data-export-exclude
      {...props}
    >
      Preview expansion
    </button>
  {/snippet}
  {#snippet header({ close })}
    <button type="button" style="float: right" onclick={close}>Close</button>
    <strong>Unverified expansion</strong>
  {/snippet}
  {#if settings.length > 1}
    <select aria-label="Crystal setting" bind:value={hall_number}>
      {#each settings as setting (setting.hall_number)}
        <option value={setting.hall_number}>{setting.label}</option>
      {/each}
    </select>
  {:else}
    {settings[0].label}
  {/if}
  {#await expand(block, hall_number)}
    <p>Expanding sites…</p>
  {:then candidate}
    <p>
      {listed} listed sites → {candidate.sites.length} preview sites. The loaded structure is unchanged.
    </p>
    <Structure
      structure={candidate}
      show_controls={false}
      allow_file_drop={false}
      show_host_tool={false}
      style="--struct-height: min(52dvh, 30rem)"
    />
  {:catch error}
    <p role="alert">{error.message}</p>
  {/await}
</Dialog>
