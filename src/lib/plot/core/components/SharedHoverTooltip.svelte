<script
  lang="ts"
  generics="
    Point extends SharedHoverPoint,
    Hit extends Point & { color: string; interpolated?: boolean }
  ">
  // Tooltip content of a shared hover (hover_config.shared): the hovered value along the shared
  // axis, then a color-keyed row per series. ScatterPlot's and BarPlot's default; a custom
  // tooltip renders it with its own `header`, row `label`, row `value` or `at` text to keep
  // the layout.
  import { parse_axis_label } from '#lib/labels.ts'
  import { series_text } from '#lib/plot/core/data-transform.ts'
  import type { SharedHoverPoint } from '#lib/plot/core/types.ts'
  import { ColorKey, TooltipValue } from '#lib/tooltip/index.ts'
  import type { Snippet } from 'svelte'
  import { sanitize_label } from 'svelte-widgets/sanitize'

  let {
    props,
    header,
    label,
    value,
    at,
  }: {
    // a shared hover's handler props: renders nothing without `shared`
    props: Point & { shared?: { axis: `x` | `y`; points: Hit[] } }
    header?: Snippet // replaces the hovered value along the shared axis
    label?: Snippet<[Hit]> // replaces a row's series label
    value?: Snippet<[Hit]> // replaces a row's value across the axis
    // Where along the shared axis a point is, as HTML (default: its axis-formatted value and
    // unit). A row says so where that differs from the hovered point's
    at?: (point: Point) => string
  } = $props()

  const where = $derived(
    at ??
      ((point: Point) => {
        const along = props.shared?.axis ?? `x`
        const { unit, label: axis_label } = point[`${along}_axis`]
        const value_unit = unit || parse_axis_label(axis_label ?? ``).unit
        return `${point[`${along}_formatted`]}${value_unit ? ` ${value_unit}` : ``}`
      }),
  )

  const MAX_ROWS = 12
  // In series order. Past MAX_ROWS, the hovered series and those nearest it across the shared
  // axis, so a tooltip of dozens of series still fits the plot
  const rows = $derived.by(() => {
    const { axis, points = [] } = props.shared ?? {}
    if (points.length <= MAX_ROWS) return points
    const across = axis === `x` ? `cy` : `cx`
    const distance = (hit: Hit) =>
      hit.series_idx === props.series_idx ? -1 : Math.abs(hit[across] - props[across])
    const nearest = new Set(
      points.toSorted((hit_a, hit_b) => distance(hit_a) - distance(hit_b)).slice(0, MAX_ROWS),
    )
    return points.filter((hit) => nearest.has(hit))
  })
</script>

{#if props.shared}
  {const along = $derived(props.shared.axis)}
  {const across = $derived(along === `x` ? `y` : `x`)}
  {const along_axis = $derived(props[`${along}_axis`])}
  {#if header}
    {@render header()}
  {:else}
    <TooltipValue
      label={along_axis.label || along}
      value={props[`${along}_formatted`]}
      unit={along_axis.unit} />
  {/if}
  {#each rows as hit (hit.series_idx)}
    {const { unit, label: axis_label } = $derived(hit[`${across}_axis`])}
    <br /><ColorKey color={hit.color}>
      {#if label}
        {@render label(hit)}
      {:else}
        {@html sanitize_label(hit.label || series_text(null, hit.series_idx))}
      {/if}
    </ColorKey>{hit.interpolated ? `: ≈ ` : `: `}{#if value}
      {@render value(hit)}
    {:else}
      <TooltipValue
        value={hit[`${across}_formatted`]}
        unit={unit || parse_axis_label(axis_label ?? ``).unit} />
    {/if}
    <!-- a sample elsewhere than the header says (off the guide, or in the values of its other
    x or y axis) says where it is; a line read where the guide meets it is from there, its
    value marked ≈ as one between samples -->
    {#if !hit.interpolated && where(hit) !== where(props)}
      <small>at {@html sanitize_label(where(hit))}</small>
    {/if}
  {/each}
  {#if rows.length < props.shared.points.length}
    <br /><small>+{props.shared.points.length - rows.length} more</small>
  {/if}
{/if}
