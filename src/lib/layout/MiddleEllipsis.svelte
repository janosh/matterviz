<script module lang="ts">
  const segmenter = new Intl.Segmenter()
</script>

<script lang="ts">
  // One line of text that, where it doesn't fit, gives up its middle rather than its end, so a
  // file name keeps its extension and an ID its last characters. The element around it sets the
  // width it may take.
  let { text }: { text: string } = $props()
  // graphemes, so the cut never splits an emoji or a letter from its accent
  const chars = $derived(Array.from(segmenter.segment(text), ({ segment }) => segment))
  const split = $derived(chars.length - Math.min(8, Math.floor(chars.length / 2)))
</script>

<!-- The real text stays whole for copying and screen readers; the overlay shows its two ends -->
<span class="middle-ellipsis">
  <span class="whole">{text}</span><span
    class="ends"
    data-start={chars.slice(0, split).join(``)}
    data-end={chars.slice(split).join(``)}
    aria-hidden="true"></span>
</span>

<style>
  .middle-ellipsis {
    position: relative;
    display: inline-block;
    max-width: 100%;
    overflow: hidden;
    vertical-align: bottom;
    white-space: nowrap;
  }
  .whole {
    opacity: 0;
  }
  .ends {
    position: absolute;
    inset: 0;
    display: flex;
    pointer-events: none;
    white-space: pre; /* keeps a space at the split */
    &::before {
      content: attr(data-start);
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    &::after {
      content: attr(data-end);
      flex: none;
    }
  }
</style>
