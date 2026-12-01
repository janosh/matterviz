<script lang="ts">
  import type { SplitLayout } from '#lib/element/index.ts'
  import { clamp } from 'svelte-widgets/utils'
  import { SPLIT_LAYOUTS } from '#lib/element/helpers.ts'
  import type { HTMLAttributes } from 'svelte/elements'

  let {
    labels,
    split_layout = undefined,
    colors = undefined,
    ...rest
  }: HTMLAttributes<HTMLElement> & {
    // Series name per tile segment, in heatmap value order (2-4, like a split tile), or per
    // lane (any count) for `lanes`
    labels: readonly string[]
    // The split the tiles use; unset picks the segment count's default like ElementTile.
    // `lanes` stacks one row per label, e.g. for dumbbell tile plots.
    split_layout?: SplitLayout | `lanes`
    // Fill per segment (unset: graded shades of the text color)
    colors?: readonly string[]
  } = $props()

  // Segment outlines (SVG points) in a 100x100 box (y down), in ElementTile's paint order
  const thirds = [0, 100 / 3, 200 / 3, 100]
  const rect = (x0: number, y0: number, x1: number, y1: number): string =>
    `${x0},${y0} ${x1},${y0} ${x1},${y1} ${x0},${y1}`
  const SHAPES: Record<SplitLayout, string[]> = {
    diagonal: [`0,0 100,0 0,100`, `100,0 100,100 0,100`],
    horizontal: [0, 1, 2].map((idx) => rect(0, thirds[idx], 100, thirds[idx + 1])),
    vertical: [0, 1, 2].map((idx) => rect(thirds[idx], 0, thirds[idx + 1], 100)),
    quadrant: [0, 50].flatMap((y0) => [0, 50].map((x0) => rect(x0, y0, x0 + 50, y0 + 50))),
    triangular: [`0,0 100,0`, `100,0 100,100`, `100,100 0,100`, `0,100 0,0`].map(
      (edge) => `${edge} 50,50`,
    ),
  }
  // the label column starts this far right of the 100-wide diagram, leaders bridging the gap
  const LEADER_END = 130

  // Labels stack top to bottom in rows of equal height, ordered by their segment's centroid
  // (top first, then left). Each segment's dot sits at its centroid's x and its row's y
  // (clamped to the segment's height), so a leader running level to its label passes no
  // other segment's dot.
  const legend = $derived.by(() => {
    const n_labels = labels.length
    const layouts: readonly (SplitLayout | `lanes`)[] | undefined =
      split_layout === `lanes` ? [`lanes`] : SPLIT_LAYOUTS[n_labels]
    if (!layouts || !n_labels)
      throw new Error(
        `SplitLegend needs 2-4 labels like a split tile (any count for lanes), got ${n_labels}: ${JSON.stringify(labels)}`,
      )
    const layout = split_layout ?? layouts[0]
    if (!layouts.includes(layout))
      throw new Error(
        `SplitLegend split_layout "${layout}" is not valid for ${n_labels} segments (${layouts.join(`, `)})`,
      )
    if (colors && colors.length !== n_labels)
      throw new Error(
        `SplitLegend needs one color per label (${n_labels}), got ${colors.length}`,
      )
    const lane_y = (idx: number) => (100 * idx) / n_labels
    const shapes =
      layout === `lanes`
        ? labels.map((_label, idx) => rect(0, lane_y(idx), 100, lane_y(idx + 1)))
        : SHAPES[layout]
    const segments = shapes.map((points, idx) => {
      const coords = points.split(` `).map((point) => point.split(`,`).map(Number))
      const [cx, cy] = [0, 1].map(
        (axis) => coords.reduce((sum, point) => sum + point[axis], 0) / coords.length,
      )
      const ys = coords.map(([, y]) => y)
      const [y_min, y_max] = [Math.min(...ys), Math.max(...ys)]
      return { idx, label: labels[idx], points, cx, cy, y_min, y_max }
    })
    const rows = segments
      .toSorted((seg_a, seg_b) => seg_a.cy - seg_b.cy || seg_a.cx - seg_b.cx)
      .map((segment, row) => {
        const y = (100 * (row + 0.5)) / n_labels
        return { ...segment, y, dot_y: clamp(y, segment.y_min, segment.y_max) }
      })
    return { layout, segments, rows }
  })
</script>

<figure
  {...rest}
  class={[`split-legend`, rest.class]}
  data-layout={legend.layout}
  style:--n-rows={legend.rows.length}
>
  <svg viewBox="0 0 {LEADER_END} 100" aria-hidden="true">
    {#each legend.segments as { idx, points } (idx)}
      <polygon
        {points}
        style:fill={colors?.[idx]}
        style:fill-opacity={colors
          ? 0.8
          : 0.15 + (0.5 * idx) / Math.max(1, legend.segments.length - 1)}
      />
    {/each}
    {#each legend.rows as { idx, cx, dot_y, y } (idx)}
      <polyline class="leader" points="{cx},{dot_y} {LEADER_END - 12},{y} {LEADER_END},{y}" />
      <circle {cx} cy={dot_y} r="2.5" />
    {/each}
  </svg>
  <figcaption>
    {#each legend.rows as { idx, label } (idx)}
      <span data-segment={idx}>{label}</span>
    {/each}
  </figcaption>
</figure>

<style>
  .split-legend {
    display: grid;
    grid-template-columns: auto auto;
    grid-template-rows: minmax(0, 1fr);
    align-items: stretch;
    margin: 0;
    /* capped by the container width so narrow insets keep room beside the legend, unless
       many rows (e.g. dumbbell lanes) need more height for their labels */
    height: var(--split-legend-height, min(100%, max(20cqw, var(--n-rows) * 1.2em)));
    min-height: 0;
    font-size: var(--split-legend-font-size, min(3cqw, 11px));
    svg {
      height: 100%;
      aspect-ratio: 130 / 100;
      overflow: visible;
    }
    polygon,
    .leader {
      fill: none;
      stroke: currentColor;
      vector-effect: non-scaling-stroke;
    }
    polygon,
    circle {
      fill: currentColor;
    }
    figcaption {
      display: grid;
      /* equal rows as tall as the diagram, so each label sits level with its leader's end */
      grid-template-rows: repeat(var(--n-rows), minmax(0, 1fr));
      line-height: 1.1;
      align-items: center;
      white-space: nowrap;
      padding-left: 0.3em;
    }
  }
</style>
