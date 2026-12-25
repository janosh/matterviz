<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import { element_core } from '#lib/element/core.ts'
  import type { ElementSymbol } from '#lib/element/types.ts'
  import { humanize } from '#lib/labels.ts'
  import { array_extent } from '#lib/math.ts'
  import { sanitize_formula } from '#lib/sanitize.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { ColorKey, TooltipContent, TooltipValue } from '#lib/tooltip/index.ts'
  import type {
    BinaryPhaseDiagram,
    CompUnit,
    DiagramBoundary,
    LeverRuleResult,
    PhaseDiagramTooltipProp,
    PhaseHoverInfo,
    TemperatureBand,
    TempUnit,
  } from './types.ts'
  import { format_label_html } from '#lib/composition/formula-markup.ts'
  import {
    boundary_description,
    lever_rule_rows,
    overlay_name,
    phase_colors,
    phase_labeler,
    provenance_caption,
    region_label,
    status_color,
    VERDICT_STYLES,
  } from './diagram.ts'
  import { convert_temp, format_composition, temp_delta } from './utils.ts'

  let {
    hover_info,
    data,
    overlays = [],
    overlay_colors = [],
    phase_color_keys = [],
    match_of = () => undefined,
    temp_unit = `K`,
    comp_unit = `at%`,
    tooltip,
    temperature_bands = [],
  }: {
    hover_info: PhaseHoverInfo
    data: BinaryPhaseDiagram
    // Overlay diagrams in hover_info.overlay_hits order, null for a hidden one: each shown
    // one's phase set at the hovered point is listed too
    overlays?: readonly (BinaryPhaseDiagram | null)[]
    // Each overlay's boundary stroke color in `overlays` order: its name is keyed to it
    overlay_colors?: readonly string[]
    // Color keys shared with the diagram, so lever-rule swatches match its region fills
    phase_color_keys?: readonly string[]
    // Phase id -> the reference phase it stands in for (the diagram's phase_matches)
    match_of?: (id: string) => string | undefined
    temp_unit?: TempUnit
    comp_unit?: CompUnit
    tooltip?: PhaseDiagramTooltipProp
    // the diagram's bands: those around the hovered temperature are named, with their title
    temperature_bands?: readonly TemperatureBand[]
  } = $props()

  const hovered_bands = $derived(
    temperature_bands.filter(
      ({ min, max, label, title }) =>
        Boolean(label || title) &&
        (min ?? -Infinity) <= hover_info.temperature &&
        hover_info.temperature <= (max ?? Infinity),
    ),
  )

  const [component_a, component_b] = $derived(data.components)
  const label_of = $derived(phase_labeler(data))
  const shown_overlays = $derived(overlays.filter((overlay) => overlay !== null))
  // Each diagram's phase fills, computed once per diagram rather than per hover
  const colors_of = $derived(
    new Map(
      [data, ...shown_overlays].map((diagram) => [
        diagram,
        phase_colors(diagram.phases, phase_color_keys),
      ]),
    ),
  )
  // A lever rule's two ends with their labels and the fill colors of `diagram`
  const lever_parts = (lever: LeverRuleResult, diagram: BinaryPhaseDiagram) =>
    lever_rule_rows(lever, phase_labeler(diagram)).map((row) => {
      const color = colors_of.get(diagram)?.get(row.id)
      if (!color) throw new Error(`No color for lever-rule phase "${row.id}"`)
      return { ...row, color }
    })
  // Each shown overlay with its phase set and lever rule; hidden overlays keep none, even in
  // a snapshot taken while one was shown
  const overlay_rows = $derived(
    overlays.flatMap((overlay, idx) => {
      const hit = hover_info.overlay_hits[idx]
      if (!overlay || !hit) return []
      return [
        {
          name: overlay_name(overlay, overlays.length),
          color: overlay_colors[idx],
          label: region_label(hit.region, phase_labeler(overlay)),
          lever: hit.lever_rule && lever_parts(hit.lever_rule, overlay),
        },
      ]
    }),
  )
  // Reference phases the hovered field's phases stand in for
  const matches = $derived(
    (hover_info.region?.phases ?? []).flatMap((id) => {
      const target = match_of(id)
      return target ? [[label_of(id), target] as const] : []
    }),
  )
  const html_label = (label: string) => sanitize_label(format_label_html(label, true))
  const safe_formula = (comp: string) => sanitize_formula(comp, true)

  // Temperatures arrive in K; shown in the display unit (or `unit`)
  const fmt_temp = (kelvin: number, unit: TempUnit = temp_unit): string =>
    format_num(convert_temp(kelvin, `K`, unit), `.0f`)
  const fmt_comp = (value: number) => format_composition(value, comp_unit, false)
  // TooltipValue unit of a composition (bare fractions have none)
  const comp_unit_label = $derived(comp_unit === `fraction` ? `` : comp_unit)

  // Weight fraction of components[1] from its mole fraction; null without atomic masses
  //   w_B = (x_B M_B) / (x_A M_A + x_B M_B)
  const weight_fraction = $derived.by(() => {
    const mass_a = element_core.get(component_a as ElementSymbol)?.atomic_mass
    const mass_b = element_core.get(component_b as ElementSymbol)?.atomic_mass
    if (!mass_a || !mass_b) return null
    const { composition: frac_b } = hover_info
    const denom = (1 - frac_b) * mass_a + frac_b * mass_b
    return denom > 0 ? (frac_b * mass_b) / denom : null
  })

  // Temperature span of the hovered region: its lowest and highest vertex temperatures
  const stability = $derived(
    hover_info.region && array_extent(hover_info.region.vertices.map(([, temp]) => temp)),
  )

  // Temperatures where a boundary crosses `composition`: interpolated on each segment that
  // spans it (vertices are often far apart)
  const boundary_temps_at = (points: DiagramBoundary[`points`], composition: number) =>
    points.slice(1).flatMap(([x_end, t_end], idx) => {
      const [x_start, t_start] = points[idx]
      if (x_start === x_end) return []
      const frac = (composition - x_start) / (x_end - x_start)
      return frac >= 0 && frac <= 1 ? [t_start + frac * (t_end - t_start)] : []
    })

  // Distance in temperature to the nearest phase boundary at the cursor's composition
  // (isotherms, magnetic and polymorphic lines bound no field the cursor could leave by T)
  const FIELD_KINDS = new Set([`liquidus`, `solidus`, `solvus`, `transus`, `miscibility_gap`])
  const boundary_distance = $derived.by(() => {
    const { composition, temperature } = hover_info
    let nearest: { boundary: DiagramBoundary; delta_t: number } | null = null
    for (const boundary of data.boundaries) {
      if (!FIELD_KINDS.has(boundary.kind)) continue
      for (const boundary_temp of boundary_temps_at(boundary.points, composition)) {
        const delta_t = temperature - boundary_temp
        if (!nearest || Math.abs(delta_t) < Math.abs(nearest.delta_t)) {
          nearest = { boundary, delta_t }
        }
      }
    }
    return nearest && { ...nearest, text: boundary_description(nearest.boundary, label_of) }
  })

  const lever = $derived(hover_info.lever_rule && lever_parts(hover_info.lever_rule, data))

  const observation = $derived(hover_info.observation)
  // a composition difference in the display unit (at.% points or mole fraction)
  const comp_scale = (delta: number) => (comp_unit === `fraction` ? delta : delta * 100)
  const signed = (val: number, fmt: string) => `${val > 0 ? `+` : ``}${format_num(val, fmt)}`
</script>

{#snippet lever_bar(title: string, parts: ReturnType<typeof lever_parts>, overlay = false)}
  <div class={[`lever`, overlay && `overlay-lever`]}>
    <div class="bar">
      <span {title}>{title}</span>
      {#each parts as { label, fraction, color }, idx (idx)}
        <div style:width="{fraction * 100}%" style:background={color} title={label}></div>
      {/each}
      <i style:left="{parts[0].fraction * 100}%"></i>
    </div>
    <div class="phase-info">
      {#each parts as { label, fraction, location }, idx (idx)}
        <span>
          {@html html_label(label)}: {format_num(fraction * 100, `.0f`)}
          <small>%</small>
          <span>at <TooltipValue value={fmt_comp(location)} unit={comp_unit_label} /></span>
        </span>
      {/each}
    </div>
  </div>
{/snippet}

<TooltipContent data={hover_info} snippet_arg={hover_info} {tooltip}>
  <div class="phase-diagram-tooltip">
    <!-- phase name and temperature share the top line, so a short name doesn't leave it
    mostly empty (a boundaries-only diagram has no phase set to name) -->
    <header>
      {#if data.regions.length}
        <strong>{@html html_label(region_label(hover_info.region, label_of))}</strong>
      {/if}
      {#if hover_info.point}
        {const { category, kind } = $derived(hover_info.point)}
        <span class="badge">{humanize(category === `unary` ? `${kind}_point` : kind)}</span>
      {/if}
      <span class="temperature" title="Temperature">
        <TooltipValue value={fmt_temp(hover_info.temperature)} unit={temp_unit} />
        {#if temp_unit !== `°C`}
          <small>
            (<TooltipValue value={fmt_temp(hover_info.temperature, `°C`)} unit="°C" />)
          </small>
        {/if}
      </span>
    </header>

    {#if hover_info.point}
      {const { description, temperature } = $derived(hover_info.point)}
      <div class="point-description">
        {@html html_label(description)} at
        <TooltipValue value={fmt_temp(temperature)} unit={temp_unit} />
      </div>
    {/if}

    {#each hovered_bands as { label, title }, idx (idx)}
      <div class="temperature-band">
        {#if label}<strong>{label}</strong>{/if}{label && title ? `: ` : ``}{title ?? ``}
      </div>
    {/each}

    {#if observation}
      {const { row, phase, composition, temperature, predicted_x, predicted_t, pass } =
        $derived(observation)}
      <section class="observation">
        <span class="status" style:background={status_color(row.status)}>
          {humanize(row.status)}
        </span>
        <strong>{row.reaction ?? humanize(row.kind)}</strong>
        <div>
          T = <TooltipValue value={fmt_temp(temperature)} unit={temp_unit} />
          {#if row.sigma_T_K}
            ± {format_num(temp_delta(row.sigma_T_K, temp_unit), `.3~`)} {temp_unit}
          {/if}
        </div>
        {#if phase}
          {const { name, sigma_x } = $derived(phase)}
          <div>
            {name}: x = <TooltipValue value={fmt_comp(composition)} unit={comp_unit_label} />
            {#if sigma_x}± {fmt_comp(sigma_x)} {comp_unit_label}{/if}
          </div>
        {/if}
        {#if pass !== null || predicted_t !== null || predicted_x !== null}
          <div class="prediction">
            {#if pass !== null}
              {const verdict = $derived(pass ? `pass` : `fail`)}
              <span class="verdict" style:background={VERDICT_STYLES[verdict].color}>
                {verdict}
              </span>
            {/if}
            {#if predicted_t !== null}
              Predicted T =
              <TooltipValue value={fmt_temp(predicted_t)} unit={temp_unit} /> ({signed(
                temp_delta(predicted_t - temperature, temp_unit),
                `.3~`,
              )}
              {temp_unit}){predicted_x === null ? `` : `,`}
            {/if}
            {#if predicted_x !== null}
              {predicted_t === null ? `Predicted` : ``} x =
              <TooltipValue value={fmt_comp(predicted_x)} unit={comp_unit_label} />
              ({signed(comp_scale(predicted_x - composition), `.3~`)} {comp_unit_label})
            {/if}
            {#if predicted_t === null && predicted_x === null}no predicted value{/if}
          </div>
        {/if}
        {#if row.source}
          {const { citation, doi } = $derived(row.source)}
          <cite>
            {citation}
            {#if doi}
              <a href="https://doi.org/{doi}" target="_blank" rel="noreferrer">doi:{doi}</a>
            {/if}
          </cite>
        {/if}
      </section>
    {/if}

    <dl>
      <dt>Composition</dt>
      <dd>
        <TooltipValue value={fmt_comp(hover_info.composition)} unit={comp_unit_label} />
        {@html safe_formula(component_b)}
        <small>
          (<TooltipValue value={fmt_comp(1 - hover_info.composition)} unit={comp_unit_label} />
          {@html safe_formula(component_a)})
        </small>
      </dd>
      {#if weight_fraction !== null}
        <dt>Weight</dt>
        <dd>
          {format_num(weight_fraction * 100, `.1f`)} <small>%</small>
          {@html safe_formula(component_b)}
        </dd>
      {/if}
      {#if stability}
        <dt>Stable</dt>
        <dd>
          {fmt_temp(stability[0])} – {fmt_temp(stability[1])}
          <small>{temp_unit}</small>
        </dd>
      {/if}
      {#each overlay_rows as { name, color, label }, idx (idx)}
        <dt><ColorKey {color}>{name}</ColorKey></dt>
        <dd class="overlay-phase">{@html html_label(label)}</dd>
      {/each}
      {#each matches as [phase, target], idx (idx)}
        <dt>Stands in for</dt>
        <dd>{@html html_label(target)} <small>({@html html_label(phase)})</small></dd>
      {/each}
    </dl>

    {#if lever}
      {@render lever_bar(`Lever rule`, lever)}
    {/if}
    {#each overlay_rows as { name, lever: overlay_lever }, row_idx (row_idx)}
      {#if overlay_lever}
        {@render lever_bar(`${name} lever rule`, overlay_lever, true)}
      {/if}
    {/each}

    {#if boundary_distance}
      {const { text, delta_t } = $derived(boundary_distance)}
      {const display_delta = $derived(Math.abs(temp_delta(delta_t, temp_unit)))}
      <div class="boundary-info">
        {Math.round(display_delta)}
        <small>{temp_unit}</small>
        {delta_t > 0 ? `above` : `below`}
        {@html html_label(text)}
      </div>
    {/if}

    {#each [data, ...shown_overlays] as diagram, idx (idx)}
      {const caption = $derived(provenance_caption(diagram))}
      {#if caption}
        <footer class="provenance">
          {#if shown_overlays.length}
            <strong>{idx ? overlay_name(diagram, overlays.length) : `Main`}:</strong>
          {/if}
          {caption}
        </footer>
      {/if}
    {/each}
  </div>
</TooltipContent>

<style>
  .phase-diagram-tooltip {
    --border: color-mix(in srgb, currentColor 18%, transparent);
    min-width: 130px;
    max-width: 220px;
  }
  :is(header, .point-description, .observation) {
    margin-bottom: 5px;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--border);
  }
  header {
    font-size: 13px;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .temperature {
    white-space: nowrap;
    /* right-aligned beside a phase name or badge, left on a boundaries-only diagram */
    &:not(:first-child) {
      margin-left: auto;
    }
  }
  .badge {
    font-size: 10px;
    font-weight: 500;
    background: light-dark(rgba(220, 38, 38, 0.15), rgba(239, 68, 68, 0.25));
    color: light-dark(#b91c1c, #fca5a5);
    padding: 1px 5px;
    border-radius: 3px;
  }
  .point-description {
    font-size: 11px;
    font-style: italic;
    opacity: 0.9;
  }
  .observation {
    font-size: 11px;
    display: grid;
    gap: 2px;
    :is(.status, .verdict) {
      color: white;
      font-size: 10px;
      padding: 0 5px;
      border-radius: 3px;
    }
    .status {
      justify-self: start;
    }
    cite {
      font-size: 10px;
      opacity: 0.8;
      white-space: normal;
    }
    a {
      color: inherit;
    }
  }
  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 2px 8px;
    margin: 0;
  }
  dt {
    opacity: 0.7;
    font-weight: 500;
    &::after {
      content: ':';
    }
  }
  :is(dd, .temperature) {
    margin: 0;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    small {
      opacity: 0.6;
      font-weight: normal;
      margin-left: 4px;
    }
  }
  :is(.lever, .boundary-info) {
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--border);
  }
  .bar {
    position: relative;
    height: 14px;
    border-radius: 3px;
    overflow: hidden;
    display: flex;
    background: light-dark(rgba(0, 0, 0, 0.1), rgba(255, 255, 255, 0.15));
    & > div {
      height: 100%;
      opacity: 0.8;
    }
    & > i {
      position: absolute;
      top: -1px;
      width: 2px;
      height: 16px;
      background: light-dark(#1a1a1a, white);
      transform: translateX(-50%);
      border-radius: 1px;
    }
    /* label sits inside the bar instead of on its own line above it; z-index since the
    translucent segments after it in the DOM would otherwise paint over it */
    & > span {
      position: absolute;
      z-index: 1;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      color: white;
      text-shadow:
        0 0 2px black,
        0 0 1px black;
      font-size: 10px;
      font-weight: 600;
      line-height: 12px;
      white-space: nowrap;
      /* a long overlay name ellipsizes instead of being clipped at both ends */
      max-width: calc(100% - 8px);
      overflow: hidden;
      text-overflow: ellipsis;
    }
  }
  .phase-info {
    display: flex;
    justify-content: space-between;
    margin-top: 3px;
    font-size: 10px;
    font-variant-numeric: tabular-nums;
    small {
      opacity: 0.6;
      margin-left: 2px;
    }
  }
  .provenance {
    margin-top: 6px;
    padding-top: 4px;
    border-top: 1px solid var(--border);
    font-size: 9px;
    opacity: 0.7;
  }
  /* an overlay's bar follows the main lever rule's phase row, slimmer and without a rule */
  .lever + .overlay-lever {
    margin-top: 4px;
    padding-top: 0;
    border-top: none;
  }
  .overlay-lever .bar {
    height: 12px;
  }
  .boundary-info {
    font-size: 10px;
    opacity: 0.85;
    font-style: italic;
  }
</style>
