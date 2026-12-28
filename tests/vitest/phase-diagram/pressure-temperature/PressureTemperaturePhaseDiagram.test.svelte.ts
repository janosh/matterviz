import PressureTemperaturePhaseDiagram from '#lib/phase-diagram/pressure-temperature/PressureTemperaturePhaseDiagram.svelte'
import type {
  PressureUnit,
  PtHoverInfo,
  PtPhaseDiagramData,
  PtSpecialPointType,
} from '#lib/phase-diagram/pressure-temperature/types.ts'
import type { TempUnit } from '#lib/phase-diagram/types.ts'
import type { AxisConfig } from '#lib/plot/core/types.ts'
import type { Vec2 } from '#lib/math.ts'
import {
  iron_pt_diagram,
  water_pt_diagram,
} from '#site/phase-diagrams/pressure-temperature.ts'
import { iron_pt_model } from '#site/phase-diagrams/phase-ladder.ts'
import { type ComponentProps, tick } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import {
  bind_props,
  clip_rect,
  fire,
  keydown,
  mock_canvas_context,
  mount_sized,
  mouse,
  pin_cycle,
  plot_svg,
  translate_of,
} from '../../setup.ts'

const mount_diagram = (
  props: Partial<ComponentProps<typeof PressureTemperaturePhaseDiagram>> = {},
): Promise<HTMLElement> =>
  mount_sized(
    PressureTemperaturePhaseDiagram,
    // copy descriptors, not values, so bind_props accessors survive
    Object.defineProperties(
      { data: iron_pt_diagram },
      Object.getOwnPropertyDescriptors(props),
    ),
    { selector: `.pt-phase-diagram`, width: 600, height: 450 },
  )

// Iron demo window: 0..150 GPa on x, 300..4000 K on y, both linear and unpadded, so a
// [pressure, temperature] maps onto the plot-area clip rect directly. happy-dom's
// getBoundingClientRect is all zeros, so client coords are plot-SVG pixels.
const to_client = (wrapper: HTMLElement, pressure: number, temp: number) => {
  const { x: left, y: top, width, height } = clip_rect(wrapper)
  return {
    clientX: left + (pressure / 150) * width,
    clientY: top + height - ((temp - 300) / 3700) * height,
  }
}
const hover = async (wrapper: HTMLElement, pressure: number, temp: number): Promise<void> => {
  plot_svg(wrapper).dispatchEvent(mouse(`mousemove`, to_client(wrapper, pressure, temp)))
  await tick()
}
const tooltip_text = (wrapper: HTMLElement): string | null =>
  wrapper.querySelector(`.plot-tooltip`)?.textContent ?? null
const count = (wrapper: HTMLElement, selector: string): number =>
  wrapper.querySelectorAll(selector).length
// Vertices of the first uncertainty band's path
const band_coords = (wrapper: HTMLElement): Vec2[] =>
  [
    ...(wrapper.querySelector(`.uncertainty-band`)?.getAttribute(`d`) ?? ``).matchAll(
      /(?<coord_x>-?[\d.e]+),(?<coord_y>-?[\d.e]+)/g,
    ),
  ].map((match): Vec2 => [Number(match.groups?.coord_x), Number(match.groups?.coord_y)])
// One a|b line with per-point sigmas in a P × T window
const one_line = (
  points: Vec2[],
  sigmas: { sigma_t?: number[]; sigma_p?: number[] },
  pressure_range: Vec2,
): PtPhaseDiagramData => ({
  phases: [{ id: `a` }, { id: `b` }],
  boundaries: [{ id: `ab`, phases: [`a`, `b`], points, ...sigmas }],
  pressure_range,
  temperature_range: [0, 1000],
})
// Text as wide as half its font size per character
const mock_text_width = () =>
  mock_canvas_context({
    measureText(this: { font: string }, text: string) {
      return { width: (text.length * Number(/(?<px>\d+)px/.exec(this.font)?.groups?.px)) / 2 }
    },
  })
const axis_text = (wrapper: HTMLElement, axis: `x` | `y`): string =>
  wrapper.querySelector(`.${axis}-axis`)?.textContent ?? ``

describe(`PressureTemperaturePhaseDiagram`, () => {
  // water: log pressure axis in Pa, explicit regions, a triple and a critical point
  // oxfmt-ignore
  test.each([
    [`iron`, {}, { phases: [`alpha`, `delta`, `epsilon`, `gamma`, `liquid`], boundaries: 7, bands: 7, specials: [`triple`, `triple`, `triple`], x_label: `Pressure (GPa)` }],
    [`water`, { data: water_pt_diagram, pressure_axis: { scale_type: `log` as const } }, { phases: [`ice-ih`, `liquid`, `supercritical`, `vapor`], boundaries: 3, bands: 3, specials: [`critical`, `triple`], x_label: `Pressure (Pa)` }],
  ])(
    `renders %s regions, boundaries, bands and special points`,
    async (_label, props, expected) => {
      const wrapper = await mount_diagram(props)
      const attrs = (selector: string, attr: string) =>
        [...wrapper.querySelectorAll(selector)]
          .map((node) => node.getAttribute(attr) ?? ``)
          .toSorted((left, right) => left.localeCompare(right))
      const { x_label, ...counts } = expected
      expect({
        phases: attrs(`.regions path`, `data-phase`),
        boundaries: count(wrapper, `.boundary`),
        bands: count(wrapper, `.uncertainty-band`),
        specials: attrs(`.special-point`, `data-type`),
      }).toEqual(counts)
      expect(axis_text(wrapper, `x`)).toContain(x_label)
      expect(count(wrapper, `.error-bars`)).toBe(0) // default uncertainty is `band`
      expect(wrapper.querySelector(`.status-message`)).toBeNull()
    },
  )

  // δ-Fe's sliver is too thin for its label, the other four fit
  test(`iron region labels skip regions too small for them`, async () => {
    const wrapper = await mount_diagram()
    const labels = wrapper.querySelector(`.region-labels`)?.textContent ?? ``
    for (const name of [`α`, `γ`, `ε`, `Liquid`]) expect(labels).toContain(name)
    expect(labels).not.toContain(`δ`)
    expect(count(wrapper, `.region-labels text`)).toBe(4)
  })

  // Every iron boundary has sigmas; special-point bars show for every mode but `none`
  // oxfmt-ignore
  test.each([
    [`band`, { bands: 7, has_bars: false, special_bars: 3 }], [`bars`, { bands: 0, has_bars: true, special_bars: 3 }],
    [`both`, { bands: 7, has_bars: true, special_bars: 3 }], [`none`, { bands: 0, has_bars: false, special_bars: 0 }],
  ] as const)(`uncertainty=%s`, async (uncertainty, expected) => {
    const wrapper = await mount_diagram({ uncertainty })
    expect({
      bands: count(wrapper, `.uncertainty-band`),
      has_bars: count(wrapper, `.error-bars`) > 0,
      // one capped-bar path per special point, all three iron triple points carry sigmas
      special_bars: count(wrapper, `.special-error-bars`),
    }).toEqual(expected)
  })

  // A temperature error widens a constant-T line along the temperature axis: y unswapped, x
  // swapped. The band spans 2 sigma of the 1000 K window, a fraction of the chart extent.
  test.each([false, true])(
    `sigma_t band follows the temperature axis (swap_axes=%s)`,
    async (swap_axes) => {
      // oxfmt-ignore
      const data = one_line([[0, 500], [10, 500]], { sigma_t: [100, 100] }, [0, 10])
      const wrapper = await mount_diagram({ data, swap_axes })
      const coords = band_coords(wrapper)
      expect(coords).toHaveLength(4)
      const span = (axis: 0 | 1) =>
        Math.max(...coords.map((point) => point[axis])) -
        Math.min(...coords.map((point) => point[axis]))
      const { width, height } = clip_rect(wrapper)
      // the d3 path writes coordinates to 3 decimals, so spans are good to ~1e-3 px
      expect(span(swap_axes ? 0 : 1)).toBeCloseTo(0.2 * (swap_axes ? width : height), 2)
      expect(span(swap_axes ? 1 : 0)).toBeCloseTo(swap_axes ? height : width, 2)
    },
  )

  // On a log pressure axis a -sigma_p reaching P <= 0 runs to the axis floor: mapped 6 decades
  // below it instead, the band of this slanted line flared ~900 px past the chart
  test(`log-axis pressure errors reaching P <= 0 stay near the chart`, async () => {
    // oxfmt-ignore
    const data = one_line([[1, 0], [100, 1000]], { sigma_p: [2, 2] }, [1, 100])
    const wrapper = await mount_diagram({ data, pressure_axis: { scale_type: `log` } })
    const ys = band_coords(wrapper).map(([, coord_y]) => coord_y)
    expect(ys).toHaveLength(4)
    const { y: top, height } = clip_rect(wrapper)
    for (const coord_y of ys) {
      expect(coord_y).toBeGreaterThan(top - height / 2)
      expect(coord_y).toBeLessThan(top + 1.5 * height)
    }
  })

  // oxfmt-ignore
  test.each([
    [`one error`, { ...iron_pt_diagram, phases: [...iron_pt_diagram.phases, { id: `alpha` }] }, `Invalid pressure-temperature phase diagram: duplicate phase id 'alpha'`],
    [`several errors`, { ...iron_pt_diagram, pressure_range: [10, 0], temperature_range: [5, 5] }, `Invalid pressure-temperature phase diagram: pressure_range must be [min, max] with min < max, got [10,0] (+1 more)`],
  ] satisfies [string, PtPhaseDiagramData, string][])(
    `invalid data (%s) shows the error and draws nothing`,
    async (_label, data, message) => {
      const wrapper = await mount_diagram({ data })
      await vi.waitFor(() =>
        expect(wrapper.querySelector(`.status-message.error`)?.textContent?.trim()).toBe(
          message,
        ),
      )
      expect(count(wrapper, `.regions path`)).toBe(0)
      expect(count(wrapper, `.boundary`)).toBe(0)
      expect(count(wrapper, `.special-point`)).toBe(0)
    },
  )

  test(`hover over a region shows its phase, lights it, and clears outside the plot`, async () => {
    const on_phase_hover = vi.fn<(info: PtHoverInfo | null) => void>()
    const wrapper = await mount_diagram({ on_phase_hover })
    await hover(wrapper, 50, 1000)
    const info = on_phase_hover.mock.lastCall?.[0]
    expect(info?.phase?.id).toBe(`epsilon`)
    expect(info?.boundary_hit).toBeNull()
    expect(info?.special_point).toBeNull()
    // px -> data inverts a linear scale: round-off ~1e-13 at these magnitudes, 9 digits is safe
    expect(info?.point[0]).toBeCloseTo(50, 9)
    expect(info?.point[1]).toBeCloseTo(1000, 9)
    const text = tooltip_text(wrapper) ?? ``
    expect(text).toContain(`ε-Fe`)
    expect(text).toContain(`hcp`)
    // the chip wears the region's colour, so its name needs no key
    expect(wrapper.querySelector(`.plot-tooltip .color-key`)).toBeNull()
    expect(wrapper.querySelector(`.regions path.lit`)?.getAttribute(`data-phase`)).toBe(
      `epsilon`,
    )
    // the tooltip is anchored from the hovered data point, so it moves with the cursor
    const tooltip_left = () =>
      Number(
        wrapper.querySelector<HTMLElement>(`.plot-tooltip`)?.style.left.replace(/px$/, ``),
      )
    const left_at_50 = tooltip_left()
    await hover(wrapper, 60, 1000)
    // px -> data -> px round trip through linear scales: sub-1e-9 px, 6 digits is safe
    expect(tooltip_left() - left_at_50).toBeCloseTo((10 / 150) * clip_rect(wrapper).width, 6)

    plot_svg(wrapper).dispatchEvent(mouse(`mousemove`, { clientX: 5, clientY: 5 }))
    await tick()
    expect(on_phase_hover).toHaveBeenLastCalledWith(null)
    expect(tooltip_text(wrapper)).toBeNull()
  })

  // alpha-epsilon carries sigma_p [0.9, 0.8, ...] at its vertices; its 2nd vertex (12.4 GPa,
  // 420 K) is far from the α-γ-ε triple point marker (> 12 px), so it hits the line only
  test.each([
    [1, `± 0.8`, `± 1σ standard error`],
    [2, `± 1.6`, `± 2σ standard error`],
  ])(
    `hover on a boundary at n_sigma=%d shows its sigma`,
    async (n_sigma, sigma_text, note) => {
      const on_phase_hover = vi.fn<(info: PtHoverInfo | null) => void>()
      const wrapper = await mount_diagram({ on_phase_hover, n_sigma })
      await hover(wrapper, 12.4, 420)
      const hit = on_phase_hover.mock.lastCall?.[0]?.boundary_hit
      expect(hit?.boundary.id).toBe(`alpha-epsilon`)
      // sigmas are linearly interpolated at the nearest point, here a vertex up to round-off
      expect(hit?.sigma_p).toBeCloseTo(0.8, 6)
      expect(hit?.sigma_t).toBeNull()
      const text = tooltip_text(wrapper) ?? ``
      expect(text).toContain(`α-Fe ⇌ ε-Fe`)
      expect(text).toContain(sigma_text)
      expect(text).toContain(note)
      // on the neutral chip, the line's phases keyed to their region fills
      const region_fill = (phase: string) =>
        wrapper.querySelector(`.regions path[data-phase="${phase}"]`)?.getAttribute(`fill`)
      const keys = [
        ...wrapper.querySelectorAll<HTMLElement>(`.plot-tooltip section .color-key`),
      ].map((key) => [key.textContent, key.style.getPropertyValue(`--key-color`)])
      expect(keys).toEqual([
        [`α-Fe`, region_fill(`alpha`)],
        [`ε-Fe`, region_fill(`epsilon`)],
      ])
      expect(wrapper.querySelector(`.boundary.lit`)?.getAttribute(`data-boundary`)).toBe(
        `alpha-epsilon`,
      )
    },
  )

  // γ–ε–L carries sigma_t 140 K and sigma_p 4 GPa: a temperature error converts without the
  // zero offset (140 K = 140 °C = 252 °F), shown to 2 significant digits in plain decimals
  test.each([
    [`K`, `± 140`],
    [`°C`, `± 140`],
    [`°F`, `± 250`],
  ] as const)(
    `hover on a triple point names it with its phases and sigmas (%s)`,
    async (display_temp_unit, sigma_t_text) => {
      const wrapper = await mount_diagram({ display_temp_unit })
      await hover(wrapper, 90, 2950)
      const text = tooltip_text(wrapper) ?? ``
      expect(text).toContain(`γ–ε–L`)
      expect(text).toContain(`Triple point`)
      expect(text).toContain(sigma_t_text)
      expect(text).toContain(`± 4`)
    },
  )

  // On a log axis region edges are straight in pixels, not in data units: between the last two
  // melting points (factor ~4 in P) the drawn ice|liquid line sags below the data-space chord,
  // and a cursor between the two must read liquid, the field drawn under it
  test(`log-axis hover hit-tests the drawn regions`, async () => {
    const on_phase_hover = vi.fn<(info: PtHoverInfo | null) => void>()
    const wrapper = await mount_diagram({
      data: water_pt_diagram,
      pressure_axis: { scale_type: `log` },
      on_phase_hover,
    })
    const melting = water_pt_diagram.boundaries.find((line) => line.id === `melting`)
    const [[p_1, t_1], [p_2, t_2]] = melting?.points.slice(-2) ?? []
    const pressure = Math.sqrt(p_1 * p_2) // pixel midpoint of the segment
    const drawn_t = (t_1 + t_2) / 2
    const chord_t = t_1 + ((t_2 - t_1) * (pressure - p_1)) / (p_2 - p_1)
    expect(chord_t - drawn_t).toBeGreaterThan(2) // the two tests disagree by > 2 K here
    const { x: left, y: top, width, height } = clip_rect(wrapper)
    const temp = (drawn_t + chord_t) / 2
    const [p_min, p_max] = water_pt_diagram.pressure_range ?? [1, 1]
    const [t_min, t_max] = water_pt_diagram.temperature_range ?? [0, 1]
    const clientX = left + (Math.log10(pressure / p_min) / Math.log10(p_max / p_min)) * width
    const clientY = top + height - ((temp - t_min) / (t_max - t_min)) * height
    plot_svg(wrapper).dispatchEvent(mouse(`mousemove`, { clientX, clientY }))
    await tick()
    expect(on_phase_hover.mock.lastCall?.[0]?.phase?.id).toBe(`liquid`)
  })

  // Hover and pin describe the data and view they were taken in, so changing either drops them
  // oxfmt-ignore
  test.each([
    [`data`, (state: { data: PtPhaseDiagramData }) => (state.data = { ...iron_pt_diagram })],
    [`temperature unit`, (state: { display_temp_unit: TempUnit }) => (state.display_temp_unit = `°C`)],
    [`pressure unit`, (state: { display_pressure_unit: PressureUnit }) => (state.display_pressure_unit = `kbar`)],
    [`swapped axes`, (state: { swap_axes: boolean }) => (state.swap_axes = true)],
  ] as const)(`changing the %s clears hover and pin`, async (_label, change) => {
    const state = $state<{
      data: PtPhaseDiagramData
      display_temp_unit: TempUnit
      display_pressure_unit: PressureUnit
      swap_axes: boolean
    }>({ data: iron_pt_diagram, display_temp_unit: `K`, display_pressure_unit: `GPa`, swap_axes: false })
    const on_pin = vi.fn<(info: PtHoverInfo | null) => void>()
    const on_phase_hover = vi.fn<(info: PtHoverInfo | null) => void>()
    const wrapper = await mount_diagram(bind_props({ on_pin, on_phase_hover }, state))
    await hover(wrapper, 50, 1000)
    await fire(plot_svg(wrapper), mouse(`click`))
    expect(wrapper.querySelector(`.pin-marker`)).not.toBeNull()
    // the pin hands back the hovered snapshot itself (was a deep $state proxy of it)
    expect(on_pin.mock.lastCall?.[0]).toBe(on_phase_hover.mock.lastCall?.[0])
    change(state)
    await tick()
    expect(wrapper.querySelector(`.pin-marker`)).toBeNull()
    expect(tooltip_text(wrapper)).toBeNull()
    expect(on_pin).toHaveBeenLastCalledWith(null)
    expect(on_phase_hover).toHaveBeenLastCalledWith(null)
  })

  // Marks are the ε and liquid regions, empty space the margin left of the plot
  test(`click pins the hovered tooltip, a second click, the margin or Escape unpin it`, async () => {
    const on_pin = vi.fn<(info: PtHoverInfo | null) => void>()
    const wrapper = await mount_diagram({ on_pin })
    const svg = plot_svg(wrapper)
    // oxfmt-ignore
    const spots: [number, number][] = [[50, 1000], [50, 3500]]
    const text = await pin_cycle(
      async (step, mark_idx) => {
        if (step === `escape`) svg.dispatchEvent(keydown(`Escape`))
        else if (step === `leave`) svg.dispatchEvent(mouse(`mouseleave`))
        else if (mark_idx === null) {
          svg.dispatchEvent(mouse(`mousemove`, { clientX: 5, clientY: 5 }))
        } else {
          const [pressure, temp] = spots[mark_idx]
          const nudge = step === `nudge` ? 1 : 0 // further into the same region
          await hover(wrapper, pressure + 5 * nudge, temp + 100 * nudge)
        }
        if (step === `click`) svg.dispatchEvent(mouse(`click`))
      },
      {
        lit: (idx) =>
          wrapper
            .querySelector(`.regions path[data-phase="${[`epsilon`, `liquid`][idx]}"]`)
            ?.classList.contains(`lit`) ?? false,
      },
    )
    expect(text).toContain(`ε-Fe`)
    // pin_cycle pins mark 0 three times, unpinning by a second click, Escape and a margin click
    const calls = on_pin.mock.calls.map(([info]) => info?.phase?.id ?? null)
    expect(calls).toEqual([`epsilon`, null, `epsilon`, null, `epsilon`, null])
  })

  test(`pinning draws a marker at the pinned point until Escape`, async () => {
    const wrapper = await mount_diagram()
    const svg = plot_svg(wrapper)
    await hover(wrapper, 50, 1000)
    expect(wrapper.querySelector(`.pin-marker`)).toBeNull()
    await fire(svg, mouse(`click`))
    const { clientX, clientY } = to_client(wrapper, 50, 1000)
    // data -> px round trip through the linear scales: sub-1e-9 px round-off, 6 digits is safe
    const marker = translate_of(wrapper.querySelector(`.pin-marker`))
    expect(marker.x).toBeCloseTo(clientX, 6)
    expect(marker.y).toBeCloseTo(clientY, 6)
    await fire(svg, keydown(`Escape`))
    expect(wrapper.querySelector(`.pin-marker`)).toBeNull()
  })

  test(`legend click hides and restores a phase region`, async () => {
    const state = $state({ hidden_phases: [] as string[] })
    const on_phase_hover = vi.fn<(info: PtHoverInfo | null) => void>()
    const wrapper = await mount_diagram(bind_props({ on_phase_hover }, state))
    const legend_item = wrapper.querySelector(
      `.legend-item[aria-label="Toggle visibility for γ-Fe"]`,
    )
    const gamma = () => wrapper.querySelector(`.regions path[data-phase="gamma"]`)
    expect(gamma()).not.toBeNull()
    await fire(legend_item)
    expect(state.hidden_phases).toEqual([`gamma`])
    expect(gamma()).toBeNull()
    expect(count(wrapper, `.regions path`)).toBe(4)
    expect(legend_item?.getAttribute(`aria-pressed`)).toBe(`false`)
    // a hidden phase's area reads as unmapped on hover
    await hover(wrapper, 2, 1400)
    expect(on_phase_hover.mock.lastCall?.[0]?.phase).toBeNull()
    expect(tooltip_text(wrapper)).toContain(`No mapped phase`)
    await fire(legend_item)
    expect(state.hidden_phases).toEqual([])
    expect(gamma()).not.toBeNull()
  })

  // a display_pressure_unit's label, swapped or not, is pinned in the pressure_axis test below
  // oxfmt-ignore
  test.each([
    [{}, `Pressure (GPa)`, `Temperature (K)`],
    [{ swap_axes: true }, `Temperature (K)`, `Pressure (GPa)`],
    [{ display_temp_unit: `°C` as const }, `Pressure (GPa)`, `Temperature (°C)`],
  ])(`axis labels for %j`, async (props, x_label, y_label) => {
    const wrapper = await mount_diagram(props)
    expect(axis_text(wrapper, `x`)).toContain(x_label)
    expect(axis_text(wrapper, `y`)).toContain(y_label)
  })

  // Axis configs are by quantity: swapping sides keeps the log scale on pressure, and a pinned
  // range is in display units, so it converts along when the unit changes (from any source)
  test(`pressure_axis follows swaps and its pinned range converts with the unit`, async () => {
    const state = $state<{
      pressure_axis: AxisConfig
      display_pressure_unit: PressureUnit
      swap_axes: boolean
    }>({ pressure_axis: { range: [0, 100] }, display_pressure_unit: `GPa`, swap_axes: false })
    const wrapper = await mount_diagram(bind_props({}, state))
    state.display_pressure_unit = `kbar`
    await tick()
    expect(state.pressure_axis.range).toEqual([0, 1000])
    expect(axis_text(wrapper, `x`)).toContain(`Pressure (kbar)`)
    state.swap_axes = true
    await tick()
    expect(axis_text(wrapper, `y`)).toContain(`Pressure (kbar)`)
    expect(state.pressure_axis.range).toEqual([0, 1000])
  })

  // Liquid and vapor share a face around the critical point: traced regions leave it unfilled
  // and say so instead of silently dropping it
  test(`traced regions that can't be named raise a notice`, async () => {
    const { regions: _explicit, ...water } = water_pt_diagram
    const wrapper = await mount_diagram({ data: water, pressure_axis: { scale_type: `log` } })
    expect(count(wrapper, `.regions path`)).toBe(1)
    expect(wrapper.querySelector(`.status-message`)?.textContent).toMatch(
      /1 region\(s\) couldn't be assigned a phase/,
    )
  })

  // Ends 1 apart in a 10 x 10 window join at their mean, 1.05 (11%) from the a|c end: past
  // the 5% the component passes silently. An invalid width draws none of iron's 7 bands
  // instead of NaN paths.
  // oxfmt-ignore
  test.each([
    [`joined far apart`, { data: { phases: [{ id: `a` }, { id: `b` }, { id: `c` }], boundaries: [{ id: `ab`, phases: [`a`, `b`], points: [[5, 0], [5, 4]] }, { id: `ac`, phases: [`a`, `c`], points: [[0, 6], [4, 5]] }, { id: `bc`, phases: [`b`, `c`], points: [[10, 6], [6, 5]] }], pressure_range: [0, 10], temperature_range: [0, 10] } satisfies PtPhaseDiagramData }, `warning`, `Tracing regions bridged a gap of 11% of the plot between boundary ends; check where the boundaries meet`, 0],
    [`negative n_sigma`, { n_sigma: -1 }, `error`, `n_sigma must be finite and non-negative, got -1`, 0],
  ] as const)(`%s shows a notice`, async (_label, props, type, message, bands) => {
    const wrapper = await mount_diagram(props)
    expect(wrapper.querySelector(`.status-message.${type}`)?.textContent?.trim()).toBe(message)
    expect(count(wrapper, `.uncertainty-band`)).toBe(bands)
  })

  // 150 GPa = 1500 kbar: ticks and tooltip follow the display unit, data stays in GPa
  test(`display_pressure_unit converts ticks and tooltip values`, async () => {
    const on_phase_hover = vi.fn<(info: PtHoverInfo | null) => void>()
    const wrapper = await mount_diagram({ display_pressure_unit: `kbar`, on_phase_hover })
    expect(axis_text(wrapper, `x`)).toContain(`1.4k`)
    await hover(wrapper, 50, 1000)
    expect(on_phase_hover.mock.lastCall?.[0]?.point[0]).toBeCloseTo(50, 9) // data units
    expect(tooltip_text(wrapper)).toMatch(/P\s*500\s*kbar/)
  })
  // compare_data ghosts a second dataset's lines over the first: dotted, in its own group,
  // hoverable, with legend entries naming both datasets that toggle each
  const ghost: PtPhaseDiagramData = {
    phases: [{ id: `a`, name: `two words` }],
    boundaries: [],
    special_points: [{ id: `ghost`, type: `custom`, position: [195, 500] }],
  }
  // a's region is `span` K high and 200 GPa wide of a 1000 K x 400 GPa window (swapped: T on x)
  test.each([
    [300, 500, [`two words`], false, `start`],
    [120, 500, [`two`, `words`], false, `end`],
    [50, 490, [`two words`], true, `end`],
    [50, 500, null, false, `start`], // the point's marker is in the way
    [50, 500, [`two words`], true, undefined, { show_special_points: false }],
    [50, 500, [`two words`], true, undefined, { hidden_special_types: [`triple`] }],
    [
      50,
      500,
      null,
      false,
      undefined,
      { hidden_special_types: [`triple`], compare_data: ghost },
    ],
    [25, 490, null, false, `start`],
    [120, 500, null, false, `start`, { show_labels: false }],
    [120, 500, null, false, `start`, { show_regions: false }],
  ])(
    `label of a region %i K wide by a point at %i K: %j, sideways: %s, special point's label at its %s`,
    async (span, point_temp, lines, sideways, text_anchor, props: object = {}) => {
      mock_text_width()
      const wrapper = await mount_diagram({
        data: {
          phases: [{ id: `a`, name: `two words` }],
          boundaries: [],
          regions: [
            {
              phase: `a`,
              vertices: [
                [100, 500],
                [300, 500],
                [300, 500 + span],
                [100, 500 + span],
              ],
            },
          ],
          special_points: [
            { id: `point`, type: `triple`, position: [195, point_temp], label: `point` },
          ],
          pressure_range: [0, 400],
          temperature_range: [0, 1000],
        },
        swap_axes: true,
        ...props,
      })
      const texts = [...wrapper.querySelectorAll(`.region-labels text`)]
      expect(texts.map((text) => text.textContent?.trim())).toEqual(lines ?? [])
      if (lines)
        expect(texts[0].parentElement?.getAttribute(`transform`)).toContain(
          `rotate(${sideways ? -90 : 0})`,
        )
      const special_label = wrapper.querySelector(`.special-label`)
      expect(special_label?.getAttribute(`text-anchor`)).toBe(text_anchor)
    },
  )

  test(`compare_data draws ghosted boundaries, bands and special points`, async () => {
    // own phase ids and data's title: the tooltip names phases from compare_data's list, the
    // legend marks the comparison
    const model_id = (id: string) => `model-${id}`
    // a metastable line is dash-dotted, and no style.dash makes a ghost look like a data line
    const renamed: PtPhaseDiagramData = {
      ...iron_pt_model,
      title: iron_pt_diagram.title,
      phases: iron_pt_model.phases.map((phase) => ({ ...phase, id: model_id(phase.id) })),
      boundaries: iron_pt_model.boundaries.map(({ phases: [one, two], ...boundary }, idx) => ({
        ...boundary,
        phases: [model_id(one), model_id(two)],
        metastable: idx === 0,
        style: { dash: `6 4` },
      })),
      special_points: iron_pt_model.special_points?.map((point) => ({
        ...point,
        phases: point.phases?.map(model_id),
      })),
    }
    const state = $state({
      compare_data: renamed,
      show_compare: true,
      show_boundaries: true,
      hidden_special_types: [] as PtSpecialPointType[],
    })
    const on_phase_hover = vi.fn<(info: PtHoverInfo | null) => void>()
    // data's lines keep their style.dash, else dashed when metastable, else solid
    const [first, second, ...rest] = iron_pt_diagram.boundaries
    const data = {
      ...iron_pt_diagram,
      boundaries: [
        { ...first, metastable: true },
        { ...second, style: { dash: `2 2` } },
        ...rest,
      ],
    }
    const wrapper = await mount_diagram(bind_props({ data, on_phase_hover }, state))
    const dashes = (selector: string) =>
      [...wrapper.querySelectorAll(selector)].map((path) =>
        path.getAttribute(`stroke-dasharray`),
      )
    expect(dashes(`.boundaries .boundary`)).toEqual([`6 4`, `2 2`, ...Array(5).fill(null)])
    expect(dashes(`.compare .compare-boundary`)).toEqual([`6 3 1 3`, ...Array(6).fill(`1 4`)])
    // only data's special points are labelled
    expect(count(wrapper, `.special-label`)).toBe(
      iron_pt_diagram.special_points?.filter(({ label }) => label).length,
    )
    // a label that would leave the plot area, which clips it, on the right extends leftwards
    const [point] = iron_pt_diagram.special_points ?? []
    mock_text_width()
    const special_points = Array.from({ length: 100 }, (_, idx) => {
      const label = `x`.repeat(idx + 1)
      return { ...point, id: label, label }
    })
    const labelled = await mount_diagram({ data: { ...iron_pt_diagram, special_points } })
    const expect_labels_fit = (font_size: number) => {
      const starts = [...labelled.querySelectorAll(`.special-label[text-anchor=start]`)]
      const { x, width } = clip_rect(labelled)
      const room = x + width - Number(starts[0].getAttribute(`x`))
      expect(starts).toHaveLength(Math.floor(room / (font_size / 2)))
    }
    expect_labels_fit(13)
    labelled.style.setProperty(`--pt-label-font-size`, `26px`)
    await vi.waitFor(() => expect_labels_fit(26))
    // a point just past the right or bottom edge leaves no label in the plot
    const [pressure_at, temp_at] = point.position
    for (const axis of [
      { pressure_axis: { range: [0, pressure_at - 0.25] as Vec2 } },
      { temperature_axis: { range: [temp_at + 5, 3000] as Vec2 } },
    ]) {
      const zoomed = await mount_diagram({
        data: { ...iron_pt_diagram, special_points },
        ...axis,
      })
      expect(count(zoomed, `.special-label`)).toBe(0)
    }
    // a compare line is hit-tested like a data line, keyed apart from data's line of that id
    const eps_liquid = iron_pt_model.boundaries.find(({ id }) => id === `epsilon-liquid`)
    const [pressure, temp] = eps_liquid?.points[5] ?? [NaN, NaN]
    await hover(wrapper, pressure, temp)
    const hit = on_phase_hover.mock.lastCall?.[0]?.boundary_hit
    expect([hit?.boundary.id, hit?.compare]).toEqual([`epsilon-liquid`, true])
    expect(tooltip_text(wrapper)).toMatch(/ε-Fe ⇌ Liquid\s*Fe \(illustrative\) \(comparison\)/)
    // the comparison's own phase ids have no region, its name is keyed to its line colour
    const compare_keys = [
      ...wrapper.querySelectorAll<HTMLElement>(`.plot-tooltip section .color-key`),
    ].map((key) => [key.textContent, key.style.getPropertyValue(`--key-color`)])
    expect(compare_keys).toEqual([
      [`Fe (illustrative) (comparison)`, expect.stringContaining(`--pt-compare-color`)],
    ])
    expect(
      wrapper.querySelector(
        `.legend-item[aria-label="Toggle visibility for Fe (illustrative) (comparison)"]`,
      ),
    ).not.toBeNull()
    expect(count(wrapper, `.boundary.lit`)).toBe(0)
    expect(count(wrapper, `.compare-boundary.lit`)).toBe(1)
    // new compare_data drops the hover, which described the old one
    state.compare_data = { ...iron_pt_model }
    await tick()
    expect(on_phase_hover).toHaveBeenLastCalledWith(null)
    expect(count(wrapper, `.compare-boundary.lit`)).toBe(0)
    // hiding a special point type hides compare_data's markers of that type too
    await fire(
      wrapper.querySelector(`.legend-item[aria-label="Toggle visibility for Triple point"]`),
    )
    expect(state.hidden_special_types).toEqual([`triple`])
    expect(count(wrapper, `.compare-special-point`)).toBe(0)
    state.hidden_special_types = []
    await tick()
    expect(count(wrapper, `.compare .uncertainty-band`)).toBe(7)
    expect(count(wrapper, `.compare-special-point`)).toBe(3)
    // compare_data is drawn in its accent color with hatched bands, data's in its own color
    // with solid ones; the hatch id is per instance, so two diagrams on a page don't share it
    const attrs = (root: Element, selector: string, attr: string) => [
      ...new Set([...root.querySelectorAll(selector)].map((el) => el.getAttribute(attr))),
    ]
    for (const selector of [`.compare-boundary`, `.compare .uncertainty-band`]) {
      expect(attrs(wrapper, selector, `stroke`)).toEqual([
        expect.stringContaining(`var(--pt-compare-color`),
      ])
    }
    const [hatch_url] = attrs(wrapper, `.compare .uncertainty-band`, `fill`)
    const hatch_id = hatch_url?.match(/^url\(#(?<id>.+)\)$/)?.groups?.id
    expect(wrapper.querySelector(`pattern[id="${hatch_id}"]`)).not.toBeNull()
    expect(attrs(wrapper, `.boundaries .uncertainty-band`, `fill`)).not.toContain(hatch_url)
    const other = await mount_diagram({ compare_data: iron_pt_model })
    const other_fills = attrs(other, `.compare .uncertainty-band`, `fill`)
    expect([other_fills.length, other_fills[0]?.startsWith(`url(#`)]).toEqual([1, true])
    expect(other_fills).not.toContain(hatch_url)
    expect(count(wrapper, `.boundary`)).toBe(7) // the primary lines stay
    // ghosts draw compare_data's own (shifted) points, not data's
    const d_of = (selector: string) =>
      wrapper.querySelector(`${selector}[data-boundary="delta-liquid"]`)?.getAttribute(`d`)
    expect(d_of(`.compare-boundary`)).not.toBe(d_of(`.boundary`))
    const legend_item = (label: string) =>
      wrapper.querySelector(`.legend-item[aria-label="Toggle visibility for ${label}"]`)
    expect(legend_item(`Fe (illustrative)`)).not.toBeNull()
    await fire(legend_item(`Model (synthetic)`))
    expect(state.show_compare).toBe(false)
    expect(count(wrapper, `.compare-boundary`)).toBe(0)
    expect(count(wrapper, `.boundary`)).toBe(7)
    await fire(legend_item(`Fe (illustrative)`))
    expect(state.show_boundaries).toBe(false)
    expect(count(wrapper, `.boundary`)).toBe(0)
  })

  // compare_data in other units draws (lines, bands, error bars, markers) where the same data in
  // data's units does: points and σ converted first, σ_T without the °C offset. The unit round
  // trip costs f64 round-off (measured: 0 for °C, 5.7e-14 px = 1 ulp for kbar), so numbers
  // match within 1e-9 px and everything else exactly.
  // oxfmt-ignore
  test.each([
    [`°C`, { temperature_unit: `°C` }, ([pressure, temp]: Vec2): Vec2 => [pressure, temp - 273.15], 1],
    [`kbar`, { pressure_unit: `kbar` }, ([pressure, temp]: Vec2): Vec2 => [10 * pressure, temp], 10],
  ] as const)(`compare_data in %s converts to data's units`, async (_unit, units, to_unit, p_scale) => {
    const ghosts = async (compare_data: PtPhaseDiagramData) => {
      const wrapper = await mount_diagram({ compare_data, uncertainty: `both` })
      // the band hatch id is per instance
      return [...wrapper.querySelectorAll(`.compare path`)].map((path) =>
        path.outerHTML.replace(/url\(#[^)]+\)/, `url(#hatch)`),
      )
    }
    const converted: PtPhaseDiagramData = {
      ...iron_pt_model,
      ...units,
      boundaries: iron_pt_model.boundaries.map((boundary) => ({
        ...boundary,
        points: boundary.points.map(to_unit),
        sigma_p: boundary.sigma_p?.map((sigma) => p_scale * sigma),
      })),
      special_points: iron_pt_model.special_points?.map((point) => ({
        ...point,
        position: to_unit(point.position),
        sigma_p: point.sigma_p && p_scale * point.sigma_p,
      })),
    }
    const [got, want] = [await ghosts(converted), await ghosts(iron_pt_model)]
    expect(want.length).toBeGreaterThan(20)
    const number_re = /-?\d+(?:\.\d+)?(?:e-?\d+)?/g
    const [got_html, want_html] = [got, want].map((paths) => paths.join(``))
    expect(got_html.replaceAll(number_re, `#`)).toBe(want_html.replaceAll(number_re, `#`))
    const [got_nums, want_nums] = [got_html, want_html].map(
      (html) => html.match(number_re)?.map(Number) ?? [],
    )
    const diffs = got_nums.map((num, idx) => Math.abs(num - want_nums[idx]))
    expect(Math.max(...diffs)).toBeLessThan(1e-9)
  })

  test(`compare_data's own special point types get toggleable legend entries`, async () => {
    const state = $state({ hidden_special_types: [] as PtSpecialPointType[] })
    const data = { ...iron_pt_diagram, special_points: [] }
    const wrapper = await mount_diagram(
      bind_props({ data, compare_data: iron_pt_model }, state),
    )
    expect(count(wrapper, `.compare-special-point`)).toBe(3)
    await fire(
      wrapper.querySelector(`.legend-item[aria-label="Toggle visibility for Triple point"]`),
    )
    expect(state.hidden_special_types).toEqual([`triple`])
    expect(count(wrapper, `.compare-special-point`)).toBe(0)
    // the data lines' legend entry follows the special types
    await fire(
      wrapper.querySelector(
        `.legend-item[aria-label="Toggle visibility for Fe (illustrative)"]`,
      ),
    )
    expect(count(wrapper, `.boundary`)).toBe(0)
  })

  test(`invalid compare_data shows an error and draws no ghosts`, async () => {
    const compare_data = { ...iron_pt_model, phases: [] }
    const wrapper = await mount_diagram({ compare_data })
    expect(wrapper.querySelector(`.status-message.error`)?.textContent?.trim()).toBe(
      `Invalid comparison data: phases must be non-empty`,
    )
    expect(count(wrapper, `.compare-boundary`)).toBe(0)
    expect(count(wrapper, `.boundary`)).toBe(7)
  })
})
