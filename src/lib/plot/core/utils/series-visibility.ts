import { axis_group_key } from '#lib/plot/core/axis-assignment.ts'

// Null/empty legends hide; explicit show_legend wins. Pass the rendered entry count,
// with auto_default=false for hierarchy and Sankey charts that stay opt-in. Naming a shared
// legend opts in, even with a lone entry, as other plots add theirs.
export const resolve_legend_visibility = (
  show_legend: boolean | undefined,
  legend: { shared?: string } | null | undefined,
  entry_count: number,
  auto_default = entry_count > 1,
): boolean =>
  legend != null &&
  entry_count > 0 &&
  (show_legend ?? (auto_default || Boolean(legend.shared)))

// Tri-state settings map `auto` onto the prop's undefined state.
export const LEGEND_VISIBILITY_MODES = [`auto`, `always`, `never`] as const
export type LegendVisibilityMode = (typeof LEGEND_VISIBILITY_MODES)[number]

export const legend_mode_to_prop = (mode: LegendVisibilityMode): boolean | undefined => {
  if (mode === `auto`) return undefined
  if (mode === `always`) return true
  if (mode === `never`) return false
  throw new Error(`Invalid legend visibility mode: ${String(mode)}`)
}

// Minimal series shape the visibility helpers need - generic over the concrete series
// type (DataSeries, BarSeries, BoxPlotSeries, ...) so toggled arrays keep their type
type LegendKey = string | number
type VisSeries = {
  id?: string | number
  legend_id?: string | number
  legend_group?: string
  unit?: string
  axis_group?: string
  y_axis?: string
  visible?: boolean
}

type SeriesAxisAccessor<Series extends VisSeries> = (
  series: Series,
  series_idx: number,
) => string | undefined

export const same_legend_item = (
  target: VisSeries,
  item: VisSeries | undefined,
  target_idx: number,
  idx: number,
): boolean =>
  target.legend_id != null || item?.legend_id != null
    ? target.legend_id != null && target.legend_id === item?.legend_id
    : target_idx === idx

const can_share_axis = (series1: VisSeries, series2: VisSeries): boolean =>
  series1.axis_group?.trim() || series2.axis_group?.trim()
    ? axis_group_key(series1) === axis_group_key(series2)
    : !series1.unit || !series2.unit || series1.unit === series2.unit

// Legend interaction owns only hidden IDs; input series are never replaced or mutated.
export function create_legend_visibility<Series extends VisSeries>(
  get_series: () => Series[],
  get_hidden: () => readonly LegendKey[] | undefined,
  set_hidden: (hidden: LegendKey[]) => void,
  get_axis: SeriesAxisAccessor<Series> = (srs) => srs.y_axis,
) {
  type Snapshot = {
    hidden: readonly LegendKey[]
    isolated: Set<LegendKey>
    keys: Set<LegendKey>
  }
  type State = { hidden: readonly LegendKey[]; snapshot: Snapshot | null }
  let snapshot: Snapshot | null = null
  // State before each of the last two toggles of one item: a browser sends a double click's two
  // clicks first, so that's what the double click started from
  let clicks: (State & { idx: number })[] = []
  const get_key = (srs: Series, idx: number) => srs.legend_id ?? srs.id ?? idx
  const is_hidden = (srs: Series) => srs.visible === false
  const keys_of = (items: Series[], include?: (srs: Series, idx: number) => boolean) => {
    const keys = new Set<LegendKey>()
    items.forEach((srs, idx) => {
      if (srs && (!include || include(srs, idx))) keys.add(get_key(srs, idx))
    })
    return keys
  }
  const commit = (
    series: Series[],
    hide: (srs: Series, idx: number) => boolean = is_hidden,
  ) => {
    const keys = keys_of(series)
    // Keep selections for temporarily absent series ahead of the live series, in input order.
    const hidden = new Set((get_hidden() ?? []).filter((key) => !keys.has(key)))
    for (const key of keys_of(series, hide)) hidden.add(key)
    set_hidden([...hidden])
    return hidden
  }
  const current_state = (series: Series[]): State => ({
    hidden: get_hidden() ?? [...keys_of(series, is_hidden)],
    snapshot,
  })
  return {
    resolve: (incoming: readonly Series[]): Series[] => {
      const selected_hidden = get_hidden()
      const hidden = selected_hidden && new Set(selected_hidden)
      const seen = new Set<LegendKey>()
      const key_owners = new Map<LegendKey, Series>()
      return incoming.map((srs, idx) => {
        if (!srs) return srs
        const drawing_key = srs.id ?? idx
        if (seen.has(drawing_key))
          throw new Error(
            `Series keys must be unique, got duplicate "${drawing_key}". Supply unique IDs for every series when mixing explicit IDs with positional IDs.`,
          )
        seen.add(drawing_key)
        const series_key = get_key(srs, idx)
        const owner = key_owners.get(series_key)
        if (owner && (srs.legend_id == null || owner.legend_id !== srs.legend_id))
          throw new Error(`Legend key "${series_key}" conflicts with a drawing series ID`)
        if (owner && (owner.legend_group ?? ``) !== (srs.legend_group ?? ``))
          throw new Error(`Legend key "${series_key}" spans different legend groups`)
        key_owners.set(series_key, srs)
        return hidden ? { ...srs, visible: !hidden.has(series_key) } : srs
      })
    },
    on_toggle: (series_idx: number) => {
      const series = get_series()
      clicks = clicks.filter(({ idx }) => idx === series_idx).slice(-1)
      clicks.push({ idx: series_idx, ...current_state(series) })
      snapshot = null
      const target = series[series_idx]
      if (!target) {
        commit(series)
        return
      }
      const visible = !(target.visible ?? true)
      const axis = get_axis(target, series_idx)
      commit(series, (srs, idx) =>
        same_legend_item(target, srs, series_idx, idx)
          ? !visible
          : (visible &&
              axis !== undefined &&
              get_axis(srs, idx) === axis &&
              !can_share_axis(target, srs)) ||
            srs.visible === false,
      )
    },
    on_group_toggle: (_group_name: string, series_indices: number[]) => {
      clicks = []
      snapshot = null
      const series = get_series()
      const indices = new Set(series_indices)
      const group = keys_of(series, (_, idx) => indices.has(idx))
      const member = (srs: Series, idx: number) => group.has(get_key(srs, idx))
      const all_visible = series.every(
        (srs, idx) => !srs || !member(srs, idx) || !is_hidden(srs),
      )
      commit(series, (srs, idx) => (member(srs, idx) ? all_visible : is_hidden(srs)))
    },
    on_double_click: (series_idx: number) => {
      const series = get_series()
      const target = series[series_idx]
      if (!target) return
      const from_clicks = clicks[1]?.idx === series_idx
      const { hidden, snapshot: previous } = from_clicks ? clicks[0] : current_state(series)
      clicks = []
      const keys = keys_of(series)
      const in_sync =
        previous &&
        previous.keys.size === keys.size &&
        [...keys].every((key) => previous.keys.has(key)) &&
        hidden.length === previous.isolated.size &&
        hidden.every((key) => previous.isolated.has(key))
      const isolated = series.every(
        (srs, idx) =>
          !srs || (srs.visible !== false) === same_legend_item(target, srs, series_idx, idx),
      )
      if (isolated && in_sync) {
        set_hidden([...previous.hidden])
        snapshot = null
      } else {
        snapshot = {
          hidden: in_sync ? previous.hidden : hidden,
          keys,
          isolated: commit(
            series,
            (srs, idx) => !same_legend_item(target, srs, series_idx, idx),
          ),
        }
      }
    },
  }
}
