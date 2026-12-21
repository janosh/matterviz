<script lang="ts">
  // Unary phase ladder: one temperature axis, one row per dataset (experiment first, then
  // models). Each row shows its phases' stability ranges as colored bands, transitions as
  // ticks with ±n_sigma error bars, and hovering a tick gives its offset from its counterpart
  // in the reference row. The ticks are one tab stop (arrow keys move between them), and the
  // temperature axis sticks to the bottom of the viewport while the rows scroll past.
  import { format_num } from 'svelte-widgets/format'
  import { clamp } from 'svelte-widgets/utils'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import { scaleLinear } from 'd3-scale'
  import { untrack } from 'svelte'
  import ChartHeaderControls, {
    EXPORT_ONLY,
  } from '#lib/plot/core/components/ChartHeaderControls.svelte'
  import { json_source, type ExportProps } from 'svelte-widgets/export'
  import type { HTMLAttributes } from 'svelte/elements'
  import { format_label_svg } from '#lib/composition/formula-markup.ts'
  import type { Vec2 } from '#lib/math.ts'
  import PlotTooltip from '#lib/plot/core/components/PlotTooltip.svelte'
  import { ColorKey } from '#lib/tooltip/index.ts'
  import { pointer_pos } from '#lib/plot/core/interactions.ts'
  import {
    DEFAULT_FONT_SPEC,
    type FontSpec,
    measure_text_line,
  } from '#lib/plot/core/text-metrics.ts'
  import { ellipsize_to_width } from '#lib/plot/core/utils/hierarchy-chart.ts'
  import {
    is_range,
    is_sigma,
    phase_label,
    pt_phase_colors,
  } from './pressure-temperature/data.ts'
  import { sanitize_svg } from 'svelte-widgets/sanitize'
  import {
    ladder_bands,
    ladder_errors,
    ladder_extent,
    ladder_phases,
    missing_transitions,
    transition_delta,
    type LadderBand,
    type LadderDelta,
    type LadderHover,
    type LadderRow,
    type LadderTransition,
  } from './phase-ladder.ts'
  import type { PtPhase } from './pressure-temperature/types.ts'
  import type { TempUnit } from './types.ts'

  let {
    rows,
    phases,
    temperature_range,
    temperature_unit = `K`,
    reference_row = 0,
    n_sigma = 1,
    on_hover,
    export_formats,
    export_filename = `phase-ladder`,
    on_export,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `children`> & {
    // One row per dataset, drawn top to bottom
    rows: LadderRow[]
    // Names, colors and descriptions by phase id. When given, every phase a row uses must be
    // listed; phases share one color across all rows either way.
    phases?: PtPhase[]
    // Shown window, defaults to every transition plus padding
    temperature_range?: Vec2
    // Unit of all temperatures and uncertainties (labels only, nothing is converted)
    temperature_unit?: TempUnit
    // Index of the row others are compared to (Δ in tooltips, dashed guide lines); null: none
    reference_row?: number | null
    // Error bars span ±n_sigma standard errors
    n_sigma?: number
    // Called with the hovered band or transition, null when the pointer leaves
    on_hover?: (info: LadderHover | null) => void
  } & ExportProps = $props()
  const uid = $props.id()

  const BAND_H = 18
  const TOP = 6
  const AXIS_H = 40
  const TICK_HIT_PX = 6
  const NARROW_PX = 480
  const LABEL_FONT = { ...DEFAULT_FONT_SPEC, font_size: 12, font_weight: `600` }
  const FLAG_FONT = { ...DEFAULT_FONT_SPEC, font_size: 10 }
  const PHASE_FONT = { ...DEFAULT_FONT_SPEC, font_size: 11, font_weight: `600` }

  let width = $state(0)
  let svg_el = $state<SVGSVGElement>()

  // Malformed input shows the problems and draws nothing, never a half-valid ladder
  const extent = $derived(temperature_range ?? ladder_extent(rows, temperature_unit))
  const errors = $derived(
    [
      ...ladder_errors(rows, phases),
      reference_row !== null &&
        !rows[reference_row] &&
        `reference_row ${reference_row} is not a row index (0 to ${rows.length - 1})`,
      !is_sigma(n_sigma) && `n_sigma must be finite and non-negative, got ${n_sigma}`,
      temperature_range &&
        !is_range(temperature_range) &&
        `temperature_range must be [min, max] with min < max, got ${JSON.stringify(temperature_range)}`,
      !extent && `no row has a transition: pass temperature_range`,
    ].flatMap((error) => (error ? [error] : [])),
  )
  const valid = $derived(errors.length === 0)

  const all_phases = $derived(ladder_phases(rows, phases))
  const phase_by_id = $derived(new Map(all_phases.map((phase) => [phase.id, phase])))
  const colors = $derived(pt_phase_colors(all_phases))
  const reference = $derived(
    valid && reference_row !== null ? (rows[reference_row] ?? null) : null,
  )

  // === Layout ===
  // Wide: labels in a left gutter; narrow: each label on its own line above its band
  const narrow = $derived(width < NARROW_PX)
  const pitch = $derived(narrow ? 44 : 34)
  const gutter = $derived.by(() => {
    if (narrow) return 0
    const needed = Math.max(
      0,
      ...rows.map(({ label, flag }) =>
        Math.max(
          measure_text_line(label, LABEL_FONT).width,
          flag ? measure_text_line(`⚠ ${flag}`, FLAG_FONT).width : 0,
        ),
      ),
    )
    return Math.min(needed + 18, 0.4 * width)
  })
  const plot_left = $derived(narrow ? 8 : gutter)
  const plot_right = $derived(Math.max(plot_left + 1, width - 14))
  const rows_bottom = $derived(TOP + rows.length * pitch)
  const band_top = (row_idx: number) =>
    TOP + row_idx * pitch + (narrow ? 18 : (pitch - BAND_H) / 2)
  const [t_min, t_max] = $derived(extent ?? [0, 1])
  const x_scale = $derived(scaleLinear().domain([t_min, t_max]).range([plot_left, plot_right]))
  // clamped in temperature: a scale maps ±Infinity (open-ended bands) to NaN
  const to_px = (temp: number) => x_scale(clamp(temp, t_min, t_max))
  const in_window = (temp: number) => temp >= t_min && temp <= t_max
  // about one tick per 80 px
  const n_ticks = $derived(Math.max(2, Math.floor((plot_right - plot_left) / 80)))
  const x_ticks = $derived(x_scale.ticks(n_ticks))

  // Labels cut to fit with an ellipsis: the gutter when wide; when narrow, the plot width,
  // shared with the flag that follows the label, which keeps up to half of it
  const fit = (text: string, max_px: number, font: FontSpec) =>
    ellipsize_to_width(text, max_px, font, 1) ?? ``
  const row_text = ({ label, flag }: LadderRow) => {
    const room = narrow ? plot_right - plot_left : gutter - 14
    const flag_full = flag ? `${narrow ? ` · ` : ``}⚠ ${flag}` : ``
    const flag_px = measure_text_line(flag_full, FLAG_FONT).width
    const text = fit(
      label,
      narrow && flag ? Math.max(room / 2, room - flag_px) : room,
      LABEL_FONT,
    )
    const flag_room = narrow ? room - measure_text_line(text, LABEL_FONT).width : room
    return { text, flag_text: flag ? fit(flag_full, flag_room, FLAG_FONT) : `` }
  }

  const fmt = (value: number) => format_num(value, `.6~g`)
  const fmt_sigma = (sigma: number) => format_num(n_sigma * sigma, `.2~r`)

  const row_shapes = $derived(
    valid
      ? rows.map((row, row_idx) => {
          const top = band_top(row_idx)
          const all_bands = ladder_bands(row)
          const bands = all_bands.flatMap((band) => {
            const [left, right] = [to_px(band.start), to_px(band.end)]
            if (!(right > left)) return []
            // known phases are named where the name fits
            const name = band.unknown ? null : name_of(band.phase)
            const fits = name && right - left >= measure_text_line(name, PHASE_FONT).width + 8
            return [{ band, left, right, label: fits ? name : null }]
          })
          const mid = top + BAND_H / 2
          const ticks = row.transitions.flatMap((transition, idx) => {
            const { temperature, uncertainty } = transition
            if (!in_window(temperature)) return []
            const spread = n_sigma * (uncertainty ?? 0)
            const ends = [temperature - spread, temperature + spread]
            // an end past the window gets no cap, so a cut-off bar doesn't look whole
            const caps = ends.filter(in_window).map((temp) => `M${x_scale(temp)},${mid - 4}v8`)
            const bar = spread
              ? `M${to_px(ends[0])},${mid}H${to_px(ends[1])}${caps.join(``)}`
              : null
            return [{ transition, idx, at: x_scale(temperature), bar }]
          })
          return {
            row,
            ...row_text(row),
            top,
            bands,
            ticks,
            // e.g. `α-Ti up to 1155 K, β-Ti up to 1941 K, Liquid`, for screen readers
            summary: all_bands
              .map((band) =>
                band.above
                  ? `${band_name(band)} ${band.above.lower_bound ? `until at least` : `up to`} ${fmt(band.above.temperature)} ${temperature_unit}`
                  : band_name(band),
              )
              .join(`, `),
          }
        })
      : [],
  )
  const reference_lines = $derived(
    reference?.transitions.filter(({ temperature }) => in_window(temperature)) ?? [],
  )

  // === Hover ===
  let hover = $state.raw<LadderHover | null>(null)
  let hover_px = $state.raw<Vec2 | null>(null)
  const set_hover = (info: LadderHover | null, px: Vec2 | null) => {
    hover = info
    hover_px = px
    on_hover?.(info)
  }
  // Hover describes the current rows, so drop it when they change
  $effect(() => {
    void [rows, phases, reference_row]
    untrack(() => {
      if (hover) set_hover(null, null)
    })
  })
  // The reference row a row is compared to, none for the reference itself
  const compared_to = (row_idx: number) => (row_idx === reference_row ? null : reference)
  // Hover info of a band, or of the transition at index transition_idx
  const describe = (
    row_idx: number,
    band: LadderBand | null,
    transition_idx: number | null = null,
  ): LadderHover => {
    const row = rows[row_idx]
    const ref = compared_to(row_idx)
    const has_transition = transition_idx !== null
    return {
      row,
      row_idx,
      band,
      transition: has_transition ? row.transitions[transition_idx] : null,
      delta: ref && has_transition ? transition_delta(row, transition_idx, ref) : null,
      missing: ref ? missing_transitions(row, ref) : [],
    }
  }
  const hover_at = ([px_x, px_y]: Vec2): LadderHover | null => {
    const row_idx = Math.floor((px_y - TOP) / pitch)
    const shape = row_shapes[row_idx]
    if (!shape || px_x < plot_left || px_x > plot_right) return null
    if (px_y < shape.top - TICK_HIT_PX || px_y > shape.top + BAND_H + TICK_HIT_PX) return null
    const dist = (at: number) => Math.abs(at - px_x)
    const [nearest] = shape.ticks
      .filter(({ at }) => dist(at) <= TICK_HIT_PX)
      .toSorted((tick_1, tick_2) => dist(tick_1.at) - dist(tick_2.at))
    if (nearest) return describe(row_idx, null, nearest.idx)
    const band = shape.bands.find(({ left, right }) => px_x >= left && px_x <= right)?.band
    return band ? describe(row_idx, band) : null
  }
  const on_mousemove = (event: MouseEvent) => {
    const pos = pointer_pos(event, event.currentTarget as Element)
    const px: Vec2 | null = pos ? [pos.x, pos.y] : null
    set_hover(px ? hover_at(px) : null, px)
  }

  // === Keyboard ===
  // Roving tabindex: one tick is the ladder's tab stop (the first one until another gets
  // focus), arrow keys move focus between ticks and Escape hides the focused tick's tooltip
  type TickKey = [row_idx: number, idx: number]
  let tab_stop = $derived.by((): TickKey | null => {
    const row_idx = row_shapes.findIndex(({ ticks }) => ticks.length > 0)
    return row_idx === -1 ? null : [row_idx, row_shapes[row_idx].ticks[0].idx]
  })
  // Tick a key moves focus to from [row_idx, idx]: ←/→ the row's previous/next tick, Home/End
  // its first/last (with Ctrl/⌘ the ladder's), ↑/↓ the tick nearest in temperature on the
  // closest row above/below that has one
  type Tick = (typeof row_shapes)[number][`ticks`][number]
  const key_target = (key: string, to_end: boolean, [row_idx, idx]: TickKey) => {
    const with_ticks = row_shapes.flatMap(({ ticks }, other) => (ticks.length ? [other] : []))
    const ticks = row_shapes[row_idx].ticks
    const pos = ticks.findIndex((tick) => tick.idx === idx)
    const at = ticks[pos].at
    const nearest = (row_ticks: Tick[]) =>
      row_ticks.toSorted(
        (tick_1, tick_2) => Math.abs(tick_1.at - at) - Math.abs(tick_2.at - at),
      )[0]
    // key -> [target row, its tick to focus]
    const moves = new Map<
      string,
      [number | undefined, (row_ticks: Tick[]) => Tick | undefined]
    >([
      [`ArrowLeft`, [row_idx, (row_ticks) => row_ticks[pos - 1]]],
      [`ArrowRight`, [row_idx, (row_ticks) => row_ticks[pos + 1]]],
      [`Home`, [to_end ? with_ticks[0] : row_idx, (row_ticks) => row_ticks[0]]],
      [`End`, [to_end ? with_ticks.at(-1) : row_idx, (row_ticks) => row_ticks.at(-1)]],
      [`ArrowUp`, [with_ticks.findLast((other) => other < row_idx), nearest]],
      [`ArrowDown`, [with_ticks.find((other) => other > row_idx), nearest]],
    ])
    const [row, choose] = moves.get(key) ?? []
    const tick = row === undefined ? undefined : choose?.(row_shapes[row].ticks)
    return row === undefined || !tick ? null : ([row, tick.idx] as TickKey)
  }
  const on_keydown = (event: KeyboardEvent) => {
    if (!tab_stop) return
    if (event.key === `Escape`) {
      if (hover) set_hover(null, null)
      return
    }
    const target = key_target(event.key, event.ctrlKey || event.metaKey, tab_stop)
    if (!target) return
    event.preventDefault()
    svg_el?.querySelector<SVGGElement>(`[data-tick="${target.join(`-`)}"]`)?.focus()
  }

  // === Text ===
  const name_of = (id: string | null | undefined) => {
    const phase = id == null ? undefined : phase_by_id.get(id)
    return phase ? phase_label(phase) : `?`
  }
  const band_name = ({ phase, unknown }: LadderBand) =>
    unknown
      ? phase
        ? `Unknown (${name_of(phase)} expected)`
        : `Unknown phase`
      : name_of(phase)
  const transition_name = ({ from, to }: LadderTransition) =>
    `${name_of(from)} → ${name_of(to)}`
  const temp_text = ({ temperature, lower_bound }: LadderTransition) =>
    `${lower_bound ? `≥ ` : ``}${fmt(temperature)} ${temperature_unit}`
  const delta_text = ({ delta, bound }: LadderDelta) =>
    delta === null
      ? `unknown (both lower bounds)`
      : `${bound === `lower` ? `≥ ` : bound === `upper` ? `≤ ` : ``}${format_num(delta, `+.4~g`)} ${temperature_unit}`
  // Spoken description of a transition tick, the tooltip's content for keyboard users
  const tick_label = (row_idx: number, idx: number) => {
    const [row, ref] = [rows[row_idx], compared_to(row_idx)]
    const transition = row.transitions[idx]
    const delta = ref && transition_delta(row, idx, ref)
    return `${row.label}: ${transition_name(transition)} at ${temp_text(transition)}${delta && ref ? `, Δ vs ${ref.label} ${delta_text(delta)}` : ``}`
  }
  // Range of a band in words: `1155 – 1941 K`, `below 1155 K`, `above 1941 K`
  const range_text = ({ start, end, below }: LadderBand): string => {
    const unit = ` ${temperature_unit}`
    if (below?.lower_bound) return `≥ ${fmt(start)}${unit}, phase unknown`
    if (start === -Infinity && end === Infinity) return `nothing known`
    if (start === -Infinity) return `below ${fmt(end)}${unit}`
    if (end === Infinity) return `above ${fmt(start)}${unit}`
    return `${fmt(start)} – ${fmt(end)}${unit}`
  }
</script>

<!-- a phase named in a transition's tooltip, keyed to its band colour -->
{#snippet phase_key(id: string | null | undefined)}
  <ColorKey color={id == null ? null : colors.get(id)}>{name_of(id)}</ColorKey>
{/snippet}

<div
  {...rest}
  class={[`phase-ladder`, rest.class]}
  bind:contentRect={null, (box: DOMRectReadOnly) => (width = box.width)}
>
  {#if !valid}
    <StatusMessage
      type="error"
      message="Invalid phase ladder: {errors[0]}{errors.length > 1
        ? ` (+${errors.length - 1} more)`
        : ``}"
    />
  {:else if width > 0}
    <!-- the box the tooltip counts its position from and is kept in: the rows and axis,
         inside any padding the caller's style gives the root -->
    <div style="position: relative">
      <!-- keys from the focused tick bubble up here -->
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <svg
        bind:this={svg_el}
        {width}
        height={rows_bottom}
        role="group"
        aria-label="Phase stability ranges by temperature for {rows.length} datasets"
        aria-roledescription="phase ladder"
        onmousemove={on_mousemove}
        onmouseleave={() => set_hover(null, null)}
        onkeydown={on_keydown}
      >
        <defs>
          <pattern
            id="ladder-hatch-{uid}"
            patternUnits="userSpaceOnUse"
            width="6"
            height="6"
            patternTransform="rotate(45)"
          >
            <line x1="0" y1="0" x2="0" y2="6" class="hatch" />
          </pattern>
        </defs>

        <g class="grid">
          {#each x_ticks as tick (tick)}
            <line x1={x_scale(tick)} x2={x_scale(tick)} y1={TOP} y2={rows_bottom} />
          {/each}
        </g>

        {#each row_shapes as { row, text, flag_text, top, bands, ticks, summary }, row_idx (row.label)}
          <g
            class={[`ladder-row`, { reference: row_idx === reference_row }]}
            data-row={row.label}
            aria-label="{row.label}: {summary}{row.flag ? ` (${row.flag})` : ``}"
            role="group"
          >
            {#if narrow}
              <text class="row-label" x={plot_left} y={top - 6}>
                {text}{#if flag_text}<tspan class="flag">{flag_text}</tspan>{/if}<title>
                  {row.label}{row.flag ? ` · ⚠ ${row.flag}` : ``}
                </title>
              </text>
            {:else}
              <text
                class="row-label"
                x={gutter - 10}
                y={top + BAND_H / 2 - (row.flag ? 5 : 0)}
                text-anchor="end"
                dominant-baseline="middle"
              >
                {text}<title>{row.label}</title>
              </text>
              {#if flag_text}
                <text
                  class="flag"
                  x={gutter - 10}
                  y={top + BAND_H / 2 + 9}
                  text-anchor="end"
                  dominant-baseline="middle"
                >
                  {flag_text}<title>{row.flag}</title>
                </text>
              {/if}
            {/if}

            {#each bands as { band, left, right, label } (band.start)}
              {const lit = $derived(
                hover?.row_idx === row_idx && hover.band?.start === band.start,
              )}
              <rect
                class={[`band`, { unknown: band.unknown, lit }]}
                x={left}
                y={top}
                width={right - left}
                height={BAND_H}
                fill={band.phase === null ? `none` : colors.get(band.phase)}
                data-phase={band.phase ?? `unknown`}
              />
              {#if band.unknown}
                <rect
                  class="hatched"
                  x={left}
                  y={top}
                  width={right - left}
                  height={BAND_H}
                  fill="url(#ladder-hatch-{uid})"
                />
              {/if}
              {#if label}
                <text class="phase-label" x={(left + right) / 2} y={top + BAND_H / 2}>
                  {@html sanitize_svg(format_label_svg(label, true))}
                </text>
              {/if}
            {/each}

            {#each ticks as { transition, idx, at, bar } (transition.temperature)}
              {const lit = $derived(hover?.transition === transition)}
              {const is_stop = $derived(tab_stop?.[0] === row_idx && tab_stop[1] === idx)}
              <!-- focus shows the tooltip, so keyboard users get Δ and σ too -->
              <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
              <g
                class={[`transition`, { lit }]}
                data-to={transition.to}
                data-tick="{row_idx}-{idx}"
                role="img"
                tabindex={is_stop ? 0 : -1}
                aria-label={tick_label(row_idx, idx)}
                onfocus={() => {
                  tab_stop = [row_idx, idx]
                  set_hover(describe(row_idx, null, idx), [at, top])
                }}
                onblur={() => set_hover(null, null)}
              >
                {#if bar}<path class="error-bar" d={bar} />{/if}
                <line x1={at} x2={at} y1={top - 4} y2={top + BAND_H + 4} />
                {#if transition.lower_bound}
                  <text class="bound-marker" x={at + 3} y={top + BAND_H / 2}>≥</text>
                {/if}
              </g>
            {/each}
          </g>
        {/each}

        <g class="reference-lines">
          {#each reference_lines as { temperature, to } (temperature)}
            <line
              x1={x_scale(temperature)}
              x2={x_scale(temperature)}
              y1={TOP}
              y2={rows_bottom}
              data-to={to}
            />
          {/each}
        </g>
      </svg>
      <!-- its own svg, so it can stick to the viewport's bottom edge while the rows scroll -->
      <svg class="axis" {width} height={AXIS_H} aria-hidden="true">
        <line x1={plot_left} x2={plot_right} y1={0.5} y2={0.5} />
        {#each x_ticks as tick (tick)}
          <line x1={x_scale(tick)} x2={x_scale(tick)} y1={0.5} y2={4.5} />
          <text x={x_scale(tick)} y={15} text-anchor="middle">{fmt(tick)}</text>
        {/each}
        <text class="axis-title" x={(plot_left + plot_right) / 2} y={33} text-anchor="middle">
          Temperature ({temperature_unit})
        </text>
      </svg>

      {#if hover && hover_px}
        {const { row, row_idx, band, transition, delta, missing } = $derived(hover)}
        {const ref = $derived(compared_to(row_idx))}
        <PlotTooltip
          x={hover_px[0]}
          y={hover_px[1]}
          offset={{ x: 12, y: 12 }}
          bg_color={band?.phase && !band.unknown ? colors.get(band.phase) : undefined}
          constrain_to={{ width, height: rows_bottom + AXIS_H }}
          fallback_size={{ width: 200, height: 90 }}
        >
          <div class="ladder-tooltip">
            <strong>{row.label}</strong>
            {#if row.flag}<p class="flag">⚠ {row.flag}</p>{/if}
            {#if transition}
              {const { uncertainty } = $derived(transition)}
              <p>{@render phase_key(transition.from)} → {@render phase_key(transition.to)}</p>
              <dl>
                <dt>T</dt>
                <dd>
                  {temp_text(transition)}
                  {#if uncertainty && n_sigma}<small>± {fmt_sigma(uncertainty)}</small>{/if}
                </dd>
                {#if delta && ref}
                  <dt>Δ vs {ref.label}</dt>
                  <dd>
                    {delta_text(delta)}
                    {#if delta.sigma && n_sigma && delta.delta !== null}<small>
                        ± {fmt_sigma(delta.sigma)}
                      </small>{/if}
                  </dd>
                {/if}
              </dl>
              {#if delta?.from_differs && ref}
                <p class="note">
                  {ref.label} enters {@render phase_key(transition.to)} from {@render phase_key(
                    delta.reference.from,
                  )}
                </p>
              {:else if !delta && ref}
                <p class="note">
                  No matching transition into {@render phase_key(transition.to)} in {ref.label}
                </p>
              {/if}
              {#if n_sigma && (uncertainty || delta?.sigma)}<small>
                  ± {n_sigma}σ standard error
                </small>{/if}
            {:else if band}
              {const description = $derived(
                band.phase && !band.unknown ? phase_by_id.get(band.phase)?.description : null,
              )}
              <p>{band_name(band)}</p>
              {#if description}<p class="note">{description}</p>{/if}
              <dl>
                <dt>Range</dt>
                <dd>{range_text(band)}</dd>
              </dl>
            {/if}
            {#if missing.length && ref}
              <p class="note">
                Missing vs {ref.label}: {missing
                  .map((miss) => `${transition_name(miss)} (${temp_text(miss)})`)
                  .join(`, `)}
              </p>
            {/if}
          </div>
        </PlotTooltip>
      {/if}
    </div>
  {/if}
  {#if valid}
    <ChartHeaderControls
      show_controls={EXPORT_ONLY}
      export_pane={{
        filename: export_filename,
        export_formats,
        on_export,
        sources: { json: json_source(() => ({ temperature_unit, rows })) },
      }}
    />
  {/if}
</div>

<style>
  .phase-ladder {
    position: relative;
    width: 100%;
    font-size: 11px;
    svg {
      display: block;
      overflow: visible;
    }
    text {
      fill: var(--text-color, #333);
      user-select: none;
    }
  }
  .grid line {
    stroke: var(--phase-ladder-grid-color, color-mix(in srgb, currentColor 10%, transparent));
  }
  .row-label {
    font-size: 12px;
    font-weight: 600;
    .reference & {
      font-weight: 800;
    }
  }
  .flag {
    font-size: 10px;
    font-weight: normal;
    fill: var(--phase-ladder-flag-color, var(--warning-color, #b45309));
    color: var(--phase-ladder-flag-color, var(--warning-color, #b45309));
  }
  .band {
    fill-opacity: var(--phase-ladder-band-opacity, 0.85);
    stroke: var(--phase-ladder-band-border, color-mix(in srgb, currentColor 25%, transparent));
    stroke-width: 0.5;
    &.unknown {
      fill-opacity: var(--phase-ladder-unknown-opacity, 0.25);
      stroke-dasharray: 3 2;
    }
    &.lit {
      stroke: var(--text-color, #333);
      stroke-width: 1.5;
    }
  }
  .hatch {
    stroke: var(--phase-ladder-hatch-color, light-dark(#999, #777));
    stroke-width: 1.5;
  }
  .phase-label {
    font-size: 11px;
    font-weight: 600;
    text-anchor: middle;
    dominant-baseline: middle;
    paint-order: stroke;
    stroke: var(
      --phase-ladder-label-halo,
      light-dark(rgba(255, 255, 255, 0.7), rgba(0, 0, 0, 0.6))
    );
    stroke-width: 3px;
    stroke-linejoin: round;
  }
  .transition {
    stroke: var(--phase-ladder-tick-color, var(--text-color, #333));
    /* focus scrolling keeps the tick clear of the sticky axis */
    scroll-margin: 8px 0 48px;
    line {
      stroke-width: 2;
    }
    &.lit line {
      stroke-width: 3.5;
    }
    &:focus-visible {
      outline: 1px solid var(--accent-color, cornflowerblue);
      outline-offset: 2px;
    }
    .error-bar {
      fill: none;
      stroke-width: 1.2;
    }
    .bound-marker {
      stroke: none;
      font-size: 13px;
      font-weight: 700;
      dominant-baseline: middle;
    }
  }
  .reference-lines line {
    stroke: var(--phase-ladder-reference-color, var(--text-color, #333));
    stroke-opacity: 0.45;
    stroke-dasharray: 4 3;
  }
  .axis {
    position: sticky;
    bottom: 0;
    background: var(--phase-ladder-axis-bg, var(--page-bg, white));
    line {
      stroke: var(--text-color, #333);
      stroke-opacity: 0.6;
    }
    .axis-title {
      font-size: 12px;
    }
  }
  .ladder-tooltip {
    min-width: 140px;
    p {
      margin: 2px 0;
    }
    .note {
      font-size: 10px;
      font-style: italic;
    }
    small {
      opacity: 0.75;
    }
    dl {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 1px 8px;
      margin: 2px 0 0;
    }
    dd {
      margin: 0;
      font-variant-numeric: tabular-nums;
    }
  }
</style>
