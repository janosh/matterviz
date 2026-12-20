<script lang="ts" generics="T, SnippetArg = T">
  // A snippet `tooltip` replaces the default content, a config object adds prefix/suffix
  // around it, otherwise just the default renders (callers skip the whole tooltip on false)
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import type { TooltipConfig, TooltipProp } from '#lib/tooltip/index.ts'
  import type { Snippet } from 'svelte'

  let {
    data,
    snippet_arg,
    tooltip,
    children,
  }: {
    data: T // Data passed to config prefix/suffix functions
    snippet_arg: SnippetArg // Single arg passed to custom snippet (can differ from data)
    tooltip?: TooltipProp<SnippetArg, TooltipConfig<T>>
    children: Snippet
  } = $props()

  const config = $derived(typeof tooltip === `object` ? tooltip : null)
  const resolve = (part: TooltipConfig<T>[`prefix`]) =>
    typeof part === `function` ? part(data) : part
  const prefix = $derived(resolve(config?.prefix))
  const suffix = $derived(resolve(config?.suffix))
</script>

{#if typeof tooltip === `function`}
  {@render tooltip(snippet_arg)}
{:else}
  {#if prefix}
    <div class="tooltip-prefix">{@html sanitize_label(prefix)}</div>
  {/if}
  {@render children()}
  {#if suffix}
    <div class="tooltip-suffix">{@html sanitize_label(suffix)}</div>
  {/if}
{/if}

<style>
  .tooltip-prefix {
    margin-bottom: 6px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--border, rgba(128, 128, 128, 0.3));
  }
  .tooltip-suffix {
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--border, rgba(128, 128, 128, 0.3));
  }
</style>
