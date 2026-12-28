<script lang="ts">
  // One line of text that, where it doesn't fit, gives up its middle rather than its end, so a
  // file name keeps its extension and an ID its last characters. The element around it sets the
  // width it may take.
  let { text }: { text: string } = $props()
  // the last 8 graphemes stay, so the cut never splits an emoji or a letter from its accent
  const chars = $derived([...new Intl.Segmenter().segment(text)])
  const split = $derived(chars[Math.max(Math.ceil(chars.length / 2), chars.length - 8)]?.index)
</script>

<!-- The real text stays whole for copying and screen readers; the overlay shows its two ends -->
<span class="middle-ellipsis">
  <span class="whole">{text}</span><span
    class="ends"
    data-start={text.slice(0, split)}
    data-end={text.slice(split)}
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
