import { host } from '#lib/host.ts'
import { has_controls_row } from '#lib/plot/core/cartesian-frame.svelte.ts'
import type { AutoPaddingConfig, Sides } from '#lib/plot/core/layout.ts'
import {
  AXIS_LABEL_HEIGHT,
  AXIS_TITLE_OFFSET,
  axis_title_wrap_width,
  compute_auto_padding,
  centered_rect,
  compute_element_placement,
  DEFAULT_PLOT_PADDING,
  filter_padding,
  full_footprint_or,
  LABEL_GAP_DEFAULT,
  pad_rect,
  point_in_rect,
  rect_within_rect,
  resolve_axis_title_layout,
  TITLE_EDGE_AIR,
  X_TICK_LABEL_OFFSET,
  y_axis_label_x,
  y2_axis_label_x,
  Y_TITLE_EDGE_AIR,
} from '#lib/plot/core/layout.ts'
import { clear_text_metrics_cache } from '#lib/plot/core/text-metrics.ts'
import type { MeasuredAxis, TickStrategy } from '#lib/plot/core/tick-layout.ts'
import { resolve_tick_layout, TICK_LABEL_HEIGHT } from '#lib/plot/core/tick-layout.ts'
import { beforeEach, describe, expect, it, test, vi } from 'vite-plus/test'
import { mock_canvas_context, mock_text_measurement } from '../setup.ts'

const tick_layout = (
  axis: MeasuredAxis,
  size: number,
  tick_label: MeasuredAxis['tick_label'],
  side: Parameters<typeof resolve_tick_layout>[2] = `x`,
) => resolve_tick_layout({ ...axis, tick_label }, size, side)

describe(`layout utility functions`, () => {
  // tick_positions is required: layout reads real geometry rather than guessing equal slots.
  // Cases that only care about tick text project evenly spaced centres over a nominal axis.
  const slot_axis = (
    tick_values: (string | number)[],
    axis: Partial<MeasuredAxis> = {},
    axis_size = 400,
  ): MeasuredAxis => ({
    tick_positions: Array.from(
      { length: tick_values.length },
      (_unused, idx) => ((idx + 0.5) * axis_size) / tick_values.length,
    ),
    ...axis,
    tick_values,
  })

  describe(`rectangle helpers`, () => {
    test.each([
      {
        name: `pad_rect expands equally around all sides`,
        call: () => pad_rect({ x: 10, y: 20, width: 30, height: 40 }, 2),
        expected: { x: 8, y: 18, width: 34, height: 44 },
      },
      {
        name: `centered_rect treats y as the top edge`,
        call: () => centered_rect(50, 20, 30, 10),
        expected: { x: 35, y: 20, width: 30, height: 10 },
      },
    ])(`$name`, ({ call, expected }) => {
      expect(call()).toStrictEqual(expected)
    })

    const bounds = { x: 0, y: 0, width: 10, height: 10 }
    test.each([
      { name: `inside`, rect: { x: 1, y: 1, width: 8, height: 8 }, expected: true },
      { name: `touching edge`, rect: { x: 0, y: 0, width: 10, height: 10 }, expected: true },
      { name: `over left edge`, rect: { x: -1, y: 1, width: 8, height: 8 }, expected: false },
      { name: `over top edge`, rect: { x: 1, y: -1, width: 8, height: 8 }, expected: false },
      { name: `over right edge`, rect: { x: 8, y: 1, width: 4, height: 8 }, expected: false },
      { name: `over bottom edge`, rect: { x: 1, y: 8, width: 8, height: 4 }, expected: false },
    ])(`rect_within_rect: $name`, ({ rect, expected }) => {
      expect(rect_within_rect(rect, bounds)).toBe(expected)
    })

    test.each([
      [{ x: 5, y: 5 }, true],
      [{ x: 0, y: 0 }, true],
      [{ x: 10, y: 10 }, true],
      [{ x: -1, y: 11 }, false],
    ] as const)(`point_in_rect(%o) -> %s`, (point, expected) => {
      expect(point_in_rect(point, bounds)).toBe(expected)
    })
  })

  describe(`filter_padding`, () => {
    const defaults = { t: 20, b: 60, l: 60, r: 20 }

    // missing/undefined sides fall back to the defaults; 0 and negatives are kept as given
    it.each([
      [undefined, defaults],
      [{}, defaults],
      [
        { t: 0, b: undefined, r: -5 },
        { t: 0, b: 60, l: 60, r: -5 },
      ],
    ])(`filter_padding(%j) -> %j`, (padding, expected) => {
      expect(filter_padding(padding, defaults)).toStrictEqual(expected)
    })
  })

  describe(`compute_element_placement`, () => {
    const base_config = {
      plot_bounds: { x: 50, y: 20, width: 400, height: 300 },
      element_size: { width: 100, height: 60 },
      axis_clearance: 40,
      exclude_rects: [],
      obstacles: [] as { x: number; y: number }[],
    }

    it(`keeps no-data placement inside the configured axis clearance`, () => {
      const result = compute_element_placement(base_config)
      const { plot_bounds, element_size, axis_clearance } = base_config
      expect(result.x).toBeGreaterThanOrEqual(plot_bounds.x + axis_clearance)
      expect(result.y).toBeGreaterThanOrEqual(plot_bounds.y + axis_clearance)
      expect(result.x + element_size.width).toBeLessThanOrEqual(
        plot_bounds.x + plot_bounds.width - axis_clearance,
      )
      expect(result.y + element_size.height).toBeLessThanOrEqual(
        plot_bounds.y + plot_bounds.height - axis_clearance,
      )
      expect(result.overlaps).toBe(0)
      const non_finite = compute_element_placement({
        ...base_config,
        obstacles: [{ x: NaN, y: NaN }],
      })
      expect(non_finite.overlaps).toBe(0)
    })

    it(`keeps descendants overflowing left and top inside the valid region`, () => {
      const element = document.createElement(`div`)
      const child = document.createElement(`span`)
      element.append(child)
      Object.defineProperties(element, {
        offsetWidth: { value: 100 },
        offsetHeight: { value: 60 },
      })
      element.getBoundingClientRect = () =>
        DOMRect.fromRect({ x: 100, y: 100, width: 100, height: 60 })
      child.getBoundingClientRect = () =>
        DOMRect.fromRect({ x: 80, y: 85, width: 140, height: 90 })

      expect(full_footprint_or(element, { width: 1, height: 1 })).toStrictEqual({
        width: 140,
        height: 90,
        offset_x: -20,
        offset_y: -15,
      })
      const result = compute_element_placement({
        plot_bounds: { x: 0, y: 0, width: 300, height: 200 },
        element,
        element_size: { width: 1, height: 1 },
        axis_clearance: 10,
        obstacles: [],
      })

      expect(result).toMatchObject({ x: 30, y: 25 })
    })

    it(`weighs an exclusion rectangle above every point`, () => {
      const exclusion_rect = { x: 50, y: 20, width: 500, height: 400 }
      const points = [{ x: 250, y: 150 }]

      const result = compute_element_placement({
        ...base_config,
        exclude_rects: [exclusion_rect],
        obstacles: points,
      })

      // the exclusion covers the whole plot, so every spot overlaps it: more than all points
      expect(result.overlaps).toBeGreaterThan(points.length)
    })

    // corners of the 100x60 footprint's range in this plot: x in [90, 310], y in [60, 220]
    test.each([
      [`top-left cluster`, { x: 100, y: 60 }, { x: 90, y: 60 }],
      [`bottom-right cluster`, { x: 400, y: 280 }, { x: 310, y: 220 }],
    ] as const)(
      `places in another free corner, away from a %s`,
      (_, point, cluster_corner) => {
        const result = compute_element_placement({
          ...base_config,
          obstacles: Array.from({ length: 15 }, () => point),
        })
        expect(result.overlaps).toBe(0)
        expect([90, 310]).toContain(result.x)
        expect([60, 220]).toContain(result.y)
        expect({ x: result.x, y: result.y }).not.toStrictEqual(cluster_corner)
      },
    )

    // A spot in a gap sits mid-gap, so a plot resize moves it smoothly instead of flipping it
    // between the gap's ends; no corner is free here (bars fill the left and right fifths)
    test(`centers an element in the only free gap`, () => {
      const bars = [50, 370].map((bar_x) => ({ x: bar_x, y: 20, width: 80, height: 300 }))
      const result = compute_element_placement({ ...base_config, obstacles: bars })
      expect(result.overlaps).toBe(0)
      // the gap is x in [130, 370]: a 100px element centered in it starts at 200
      expect(Math.abs(result.x - 200)).toBeLessThanOrEqual(4)
    })

    // A 60px wide exclusion fills the bottom-right corner (past x = 350), data the left and top
    test.each([
      [`beside an exclusion in the corner`, {}, { x: 210, y: 220 }],
      [
        `past two of them`,
        {
          exclude_rects: [
            { x: 280, y: 200, width: 60, height: 80 },
            { x: 350, y: 200, width: 60, height: 80 },
          ],
        },
        { x: 138, y: 220 },
      ],
      [
        `rather than in a free corner closer to the data`,
        {
          obstacles: [
            { x: 90, y: 130, width: 320, height: 10 },
            { x: 90, y: 170, width: 10, height: 10 },
          ],
        },
        { x: 210, y: 220 },
      ],
    ])(`docks %s`, (_desc, config, expected) => {
      const corner_taken = {
        ...base_config,
        exclude_rects: [{ x: 350, y: 200, width: 60, height: 80 }],
        obstacles: [
          { x: 50, y: 20, width: 70, height: 300 },
          { x: 50, y: 20, width: 400, height: 70 },
        ],
        ...config,
      }
      expect(compute_element_placement({ ...corner_taken, dock: true })).toStrictEqual({
        ...expected,
        overlaps: 0,
      })
      expect(compute_element_placement(corner_taken)).not.toMatchObject(expected)
    })
  })

  describe(`x tick label layout`, () => {
    const px_per_char = 7
    beforeEach(() => mock_text_measurement(px_per_char))
    const crowded = Array.from({ length: 12 }, () => `QUEUE_HOLD`)
    const plot_width = 400 - DEFAULT_PLOT_PADDING.l - DEFAULT_PLOT_PADDING.r
    const pad_for = ({
      x_axis,
      x2_axis,
      ...config
    }: Partial<AutoPaddingConfig>): Required<Sides> => {
      // Project over the plot width this call will actually produce, so a test that resolves
      // the same axis by hand sees the same tick geometry the padding pass did.
      const inner = (config.width ?? 400) - DEFAULT_PLOT_PADDING.l - DEFAULT_PLOT_PADDING.r
      const project_axis = (
        axis: Partial<MeasuredAxis> | undefined,
        fallback_ticks: (string | number)[],
      ): MeasuredAxis => {
        const { tick_positions: _tick_positions, ...axis_config } = axis ?? {}
        return slot_axis(axis_config.tick_values ?? fallback_ticks, axis_config, inner)
      }
      return compute_auto_padding({
        padding: {},
        default_padding: DEFAULT_PLOT_PADDING,
        width: 400,
        ...config,
        x_axis: project_axis(x_axis, crowded),
        x2_axis: x2_axis ? project_axis(x2_axis, []) : undefined,
      })
    }
    // The frame scores edge labels against the whole SVG, so a rotated edge label trails into
    // the side padding (it can no longer flip its anchor and climb into the plot). Tests about
    // the angle chosen give the axis that overhang; tests about wrapping keep a tight extent.
    const overhang = (width: number, room = DEFAULT_PLOT_PADDING.l) => ({
      axis_extent: { start: -room, end: width + room },
    })
    const rotation_for = (
      axis: Partial<MeasuredAxis>,
      side: `x` | `x2` | `y` | `y2`,
    ): number =>
      resolve_tick_layout(
        {
          ...overhang(plot_width),
          ...slot_axis(axis.tick_values ?? crowded, axis, plot_width),
        },
        plot_width,
        side,
      ).rotation
    const state_labels = [`PENDING`, `CANCELLED by 2054`]
    const x_layout = (
      tick_values: string[],
      width: number,
      axis: Partial<MeasuredAxis> = {},
    ) => resolve_tick_layout(slot_axis(tick_values, axis, width), width, `x`)
    const resolved_lines = (layout: ReturnType<typeof resolve_tick_layout>) =>
      layout.labels.map(({ lines }) => lines)

    // Negative throughout: labels anchored at their end trail left of the tick, so the
    // rightmost one cannot run off the plot.
    it.each([
      [`the minimum 1 px gap`, 71, 0],
      [`less than the minimum gap`, 70.99, -30],
      [`a shallow tilt`, 60, -30],
      [`a medium tilt`, 30, -45],
      [`a steeper tilt`, 24, -60],
      [`the steepest feasible angle`, 8, -60],
      [`no pitch at all to work with`, 0, 0],
    ])(`crowding at %s`, (_label, pitch, expected) => {
      const layout = x_layout(crowded, pitch * crowded.length, {
        ...overhang(pitch * crowded.length),
        tick_label: { max_lines: 1, auto_layout: { strategies: [`upright`, `rotate`] } },
      })
      expect(layout.rotation).toBe(expected)
    })

    it(`costs less height the shallower it tilts`, () => {
      const bands = [0, -30, -45, -60, -90].map(
        (rotation) => x_layout([`QUEUE_HOLD`], 100, { tick_label: { rotation } }).band,
      )
      expect(bands[0]).toBe(TICK_LABEL_HEIGHT)
      expect(bands.slice(1).every((band, idx) => band > bands[idx])).toBe(true)
    })

    it.each([
      [`words`, `CANCELLED by 2054`, 70, [`CANCELLED`, `by 2054`]],
      [`underscore-separated identifiers`, `QUEUE_HOLD`, 45, [`QUEUE_`, `HOLD`]],
      [`camel case`, `cancelledBy2054`, 65, [`cancelled`, `By2054`]],
      [`one-letter camel prefix`, `xAxis`, 25, [`x`, `Axis`]],
    ])(`wraps %s at semantic boundaries`, (_name, label, max_width, expected) => {
      const labels = Array(4).fill(label)
      const width = labels.length * (max_width + 6)
      const layout = x_layout(labels, width, {
        axis_extent: { start: 0, end: width },
        tick_label: { auto_layout: { strategies: [`wrap`], max_band: 100 } },
      })
      expect(layout.labels[1].lines).toStrictEqual(expected)
    })

    it(`memoizes wrap measurements to a quadratic bound`, () => {
      const measure_text = vi.fn((label: string) => ({ width: label.length * px_per_char }))
      mock_canvas_context({ measureText: measure_text })
      clear_text_metrics_cache()
      const segments =
        `alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu`.split(` `)
      x_layout([segments.join(` `)], 80, {
        tick_label: { max_lines: segments.length, auto_layout: { strategies: [`wrap`] } },
      })

      expect(measure_text.mock.calls.length).toBeLessThanOrEqual(segments.length ** 2 + 30)
    })

    it(`chooses wrapping or rotation from whichever uses less vertical space`, () => {
      const wrapped = x_layout(state_labels, 220)
      expect(wrapped.rotation).toBe(0)
      expect(wrapped.band).toBe(2 * TICK_LABEL_HEIGHT)
      expect(resolved_lines(wrapped)).toStrictEqual([[`PENDING`], [`CANCELLED`, `by 2054`]])

      const wide = x_layout(state_labels, 260)
      expect(wide).toMatchObject({ rotation: 0, band: TICK_LABEL_HEIGHT })
      expect(resolved_lines(wide)).toStrictEqual(state_labels.map((label) => [label]))

      const wrapping_disabled = x_layout(state_labels, 160, {
        ...overhang(160),
        tick_label: { max_lines: 1, auto_layout: { strategies: [`upright`, `rotate`] } },
      })
      expect(wrapping_disabled.rotation).toBe(-30)
      expect(resolved_lines(wrapping_disabled)).toStrictEqual(
        state_labels.map((label) => [label]),
      )
    })

    it.each([
      [`CANCELLED by 2054`, 90, [`CANCELLED`, `by 2054`]],
      [`CANCELLED by timeout 2054`, 60, [`CANCELLED`, `by timeout`, `2054`]],
    ] as const)(
      `wraps a lone long label instead of letting "%s" overflow`,
      (label, width, lines) => {
        const layout = x_layout([label], width, {
          tick_label: { auto_layout: { strategies: [`upright`, `wrap`] } },
        })
        expect(layout.rotation).toBe(0)
        expect(layout.band).toBe(lines.length * TICK_LABEL_HEIGHT)
        expect(resolved_lines(layout)).toStrictEqual([lines])
      },
    )

    it(`wraps labels more compactly than rotating one long line`, () => {
      const labels = [`Formation Energy Per Atom`, `Band Gap PBE Value`]
      const wrap_and_rotate = {
        tick_label: { auto_layout: { strategies: [`wrap`, `rotate`] as const } },
      }
      const layout = x_layout(labels, 320, wrap_and_rotate)
      expect(layout.strategy).toBe(`wrap`)
      expect(layout.labels[0].lines.length).toBeGreaterThan(1)
      const unwrapped = x_layout(labels, 320, {
        tick_label: { max_lines: 1, auto_layout: { strategies: [`rotate`] as const } },
      })
      expect(layout.band).toBeLessThan(unwrapped.band)
    })

    it(`keeps a shallower unwrapped angle for only a marginal band saving`, () => {
      const labels = Array.from({ length: 12 }, () => `Formation Energy`)
      // no stagger: two upright rows would fit here and win on band; this case is about the angle
      const layout = x_layout(labels, 680, {
        ...overhang(680, 100),
        tick_label: { auto_layout: { strategies: [`upright`, `wrap`, `rotate`] } },
      })
      expect(layout.rotation).toBe(-30)
      expect(resolved_lines(layout)).toStrictEqual(labels.map((label) => [label]))
    })

    it(`caps wrapping and keeps separators attached`, () => {
      expect(
        x_layout([`one two three four`], 50, {
          tick_label: { max_lines: 2, auto_layout: { strategies: [`upright`, `wrap`] } },
        }).labels[0].lines,
      ).toStrictEqual([`one two`, `three four`])
      expect(
        x_layout([`alpha - beta`, `alpha - beta`], 120, {
          tick_label: { max_lines: 4, auto_layout: { strategies: [`upright`, `wrap`] } },
        }).labels[0].lines,
      ).toStrictEqual([`alpha`, `- beta`])
    })

    // Named explicitly: these differ only by invisible code points, so `%s` would print
    // tests that look identical and a regression could not be traced back to one input.
    it.each([
      [`a non-breaking hyphen`, `solid\u2011state`],
      [`a no-break space`, `10\u00A0eV`],
      [`a narrow no-break space`, `10\u202FeV`],
      [`a leading separator`, `-alpha`],
    ])(`does not split across %s`, (_name, label) => {
      expect(resolved_lines(x_layout([label], 10))).toStrictEqual([[label]])
    })

    it(`preserves explicit whitespace and newline breaks`, () => {
      expect(
        resolved_lines(x_layout([`  padded  `], 100, { tick_label: { rotation: 0 } })),
      ).toStrictEqual([[`  padded  `]])
      const multiline = x_layout([`top\nbottom\n`], 100, { tick_label: { rotation: 45 } })
      expect(resolved_lines(multiline)).toStrictEqual([[`top`, `bottom`]])
      expect(multiline.band).toBeGreaterThan(2 * TICK_LABEL_HEIGHT)
      for (const side of [`y`, `y2`] as const) {
        const vertical_layout = resolve_tick_layout(
          slot_axis([`top\nbottom\n`], {}, 100),
          100,
          side,
        )
        expect(resolved_lines(vertical_layout)).toStrictEqual(resolved_lines(multiline))
      }
      const crowded_multiline = x_layout(
        [`abcdefghij\nklmnopqrst`, `abcdefghij\nklmnopqrst`],
        100,
        {
          ...overhang(100),
          tick_label: { auto_layout: { strategies: [`upright`, `rotate`] as const } },
        },
      )
      expect(crowded_multiline.rotation).toBe(-45)
      expect(resolved_lines(crowded_multiline)).toStrictEqual([
        [`abcdefghij`, `klmnopqrst`],
        [`abcdefghij`, `klmnopqrst`],
      ])
    })

    it(`keeps an unbreakable word intact and rotates it when crowded`, () => {
      const label = `SUPERCALIFRAGILISTIC`
      const layout = x_layout([label, label], 220, {
        ...overhang(220, 100),
        tick_label: { auto_layout: { strategies: [`upright`, `rotate`] } },
      })
      expect(layout.rotation).toBe(-30)
      expect(resolved_lines(layout)).toStrictEqual([[label], [label]])
    })

    const dense_numeric_axis = {
      tick_values: [`-6`, `-4`, `-2`, `0`, `2`, `4`, `6`],
      tick_positions: [0, 20, 40, 60, 80, 100, 120],
      axis_extent: { start: 120, end: 0 },
    }
    // Rotation follows the label side; vertical axes and lone labels stay upright.
    it.each([
      [`x labels`, {}, `x`, -1],
      [`inside x labels`, { tick_label: { inside: true } }, `x`, 1],
      [`x2 labels`, {}, `x2`, 1],
      [`inside x2 labels`, { tick_label: { inside: true } }, `x2`, -1],
      [`y labels`, dense_numeric_axis, `y`, 0],
      [`y2 labels`, dense_numeric_axis, `y2`, 0],
      [`a lone label`, { tick_values: [`SOME_VERY_LONG_LABEL`] }, `x`, 0],
    ] as [string, Partial<MeasuredAxis>, `x` | `x2` | `y` | `y2`, number][])(
      `tilt of %s`,
      (_label, axis, side, sign) => {
        expect(Math.sign(rotation_for(axis, side))).toBe(sign)
      },
    )

    it.each([
      [`no title`, {}, X_TICK_LABEL_OFFSET],
      [
        `a title`,
        { label: `state` },
        LABEL_GAP_DEFAULT + AXIS_LABEL_HEIGHT / 2 + TITLE_EDGE_AIR,
      ],
    ] as [string, Partial<MeasuredAxis>, number][])(
      `reserves the tilted labels' band below an x axis with %s`,
      (_label, base_axis, title_room) => {
        // Pinned to rotation: with thin/ellipsis in play the winner hides labels instead of
        // tilting them, and this case is about the band a tilt reserves.
        const axis: Partial<MeasuredAxis> = {
          ...base_axis,
          tick_label: {
            ...base_axis.tick_label,
            auto_layout: { strategies: [`upright`, `rotate`] as const },
          },
        }
        const tick_values = axis.tick_values ?? crowded
        const {
          b: reserved,
          l: pad_left,
          r: pad_right,
        } = pad_for({ x_axis: slot_axis(tick_values, axis, plot_width) })
        // same SVG-wide extent the padding pass scored the labels against
        const inner_width = 400 - pad_left - pad_right
        const { band } = resolve_tick_layout(
          {
            ...slot_axis(tick_values, axis, inner_width),
            axis_extent: { start: -pad_left, end: 400 - pad_left },
          },
          inner_width,
          `x`,
        )
        expect(reserved).toBe(band + title_room)
        expect(reserved).toBeGreaterThan(DEFAULT_PLOT_PADDING.b)
      },
    )

    it(`mirrors the tilt on x2 and reserves the room above`, () => {
      const rotate_only = {
        tick_label: { auto_layout: { strategies: [`upright`, `rotate`] as const } },
      }
      const angle = rotation_for(rotate_only, `x2`)
      expect(angle).toBe(-rotation_for(rotate_only, `x`))
      const x2_axis = slot_axis(crowded, {}, plot_width)
      const {
        t: pad_top,
        l: pad_left,
        r: pad_right,
      } = pad_for({ x_axis: slot_axis([]), x2_axis })
      const available_width = 400 - pad_left - pad_right
      const projected_axis = slot_axis(crowded, {}, available_width)
      const band = resolve_tick_layout(
        {
          ...projected_axis,
          tick_positions: projected_axis.tick_positions.map((position) => position + pad_left),
          axis_extent: { start: 0, end: 400 },
        },
        available_width,
        `x2`,
      ).band
      expect(band).toBeGreaterThan(TICK_LABEL_HEIGHT)
      expect(pad_top).toBeGreaterThan(TICK_LABEL_HEIGHT + 8)
      expect(pad_top).toBeLessThanOrEqual(band + 8)
    })

    it(`reserves room for wrapped labels above an x2 axis`, () => {
      // Wide enough that the labels don't rotate, tight enough that they wrap. End labels
      // may overhang into the side padding, so the band has to be measured over the same
      // extent compute_auto_padding projects onto (zero padding here, so [0, axis_size]).
      const axis_size = 160
      const x2_axis = slot_axis(state_labels, {}, axis_size)
      const { t: pad_top } = compute_auto_padding({
        padding: {},
        default_padding: { t: 0, b: 0, l: 0, r: 0 },
        width: axis_size,
        x2_axis,
      })
      const band = resolve_tick_layout(
        { ...x2_axis, axis_extent: { start: 0, end: axis_size } },
        axis_size,
        `x2`,
      ).band
      expect(band).toBeGreaterThan(TICK_LABEL_HEIGHT)
      expect(pad_top).toBeGreaterThan(TICK_LABEL_HEIGHT + 8)
      expect(pad_top).toBeLessThanOrEqual(band + 8)
    })

    // The top y2 tick label sits right under ChartShell's corner controls (gear, fullscreen),
    // so only a drawn controls row needs the extra top band
    it.each([
      [`outside y2 ticks clear the controls row`, slot_axis([0, 50, 100]), true, 40],
      [
        `hidden controls leave the default`,
        slot_axis([0, 50, 100]),
        false,
        DEFAULT_PLOT_PADDING.t,
      ],
      [
        `inside y2 ticks leave the default`,
        slot_axis([0, 50, 100], { tick_label: { inside: true } }),
        true,
        DEFAULT_PLOT_PADDING.t,
      ],
      [
        `hidden y2 tick labels leave the default`,
        slot_axis([0, 50, 100], { tick_label: { hidden: true } }),
        true,
        DEFAULT_PLOT_PADDING.t,
      ],
      [`no y2 axis leaves the default`, undefined, true, DEFAULT_PLOT_PADDING.t],
    ])(`top pad: %s`, (_desc, y2_axis, controls_row, expected) => {
      const config = {
        padding: {},
        default_padding: DEFAULT_PLOT_PADDING,
        width: 400,
        height: 300,
        controls_row,
      }
      expect(compute_auto_padding({ ...config, ...(y2_axis && { y2_axis }) }).t).toBe(expected)
    })

    // A host that cannot fullscreen renders no button, so the row it alone held is not reserved.
    it.each([
      [`hover`, true, true],
      [`never`, true, false],
      [false, true, false],
      [{ mode: `always`, hidden: [`controls`] }, true, true], // the fullscreen button remains
      [{ mode: `hover`, hidden: [`controls`, `fullscreen`] }, true, false],
      [{ mode: `always`, hidden: [`controls`] }, false, false],
      [`hover`, false, true],
    ] as const)(
      `has_controls_row(%o) with host.fullscreen=%s is %s`,
      (show_controls, host_fullscreen, expected) => {
        const prop =
          typeof show_controls === `object`
            ? { ...show_controls, hidden: [...show_controls.hidden] }
            : show_controls
        const orig_fullscreen = host.fullscreen
        host.fullscreen = host_fullscreen
        try {
          expect(has_controls_row(prop)).toBe(expected)
        } finally {
          host.fullscreen = orig_fullscreen
        }
      },
    )

    test.each([`x`, `x2`, `y`, `y2`] as const)(
      `hidden %s labels give back their room`,
      (axis) => {
        const side = ({ x: `b`, x2: `t`, y: `l`, y2: `r` } as const)[axis]
        const pad = (label: string, hidden: boolean) =>
          compute_auto_padding({
            padding: {},
            default_padding: { t: 50, b: 50, l: 50, r: 50 },
            width: 400,
            height: 300,
            [`${axis}_axis`]: slot_axis([10_000, 20_000], { label, tick_label: { hidden } }),
          })[side]
        expect(pad(``, true)).toBe(12)
        // the title moves in by the row or column of labels
        expect(pad(`Energy`, true)).toBeLessThanOrEqual(pad(`Energy`, false) - 8)
        expect(pad(`Energy`, true)).toBeGreaterThan(25)
      },
    )

    const default_b = DEFAULT_PLOT_PADDING.b
    it.each([
      [`labels that already fit upright`, { x_axis: slot_axis([`a`, `b`]) }, default_b],
      [`an explicit rotation of 0`, { x_axis: { tick_label: { rotation: 0 } } }, default_b],
      [`labels rendered inside`, { x_axis: { tick_label: { inside: true } } }, default_b],
      [`a bottom padding the caller set`, { padding: { b: 30 } }, 30],
      [
        `a bottom padding the caller set over hidden labels`,
        { padding: { b: 30 }, x_axis: { tick_label: { hidden: true } } },
        30,
      ],
    ])(`leaves the bottom padding alone with %s`, (_label, config, expected) => {
      expect(pad_for(config as Partial<AutoPaddingConfig>).b).toBe(expected)
    })
  })

  describe(`adaptive tick layout`, () => {
    // The root beforeEach in tests/vitest/setup.ts already drops the memoised metrics.
    const measured_px_per_character = 7
    beforeEach(() => mock_text_measurement(measured_px_per_character))
    const positioned_axis = (
      tick_values: string[],
      tick_positions: number[],
      axis_size: number,
    ): MeasuredAxis => ({
      tick_values,
      tick_positions,
      axis_extent: { start: 0, end: axis_size },
    })
    const uniform_axis = (tick_values: string[], axis_size: number, inset = 0): MeasuredAxis =>
      positioned_axis(
        tick_values,
        tick_values.map((_, tick_idx) =>
          tick_values.length === 1
            ? axis_size / 2
            : inset + (tick_idx * (axis_size - 2 * inset)) / (tick_values.length - 1),
        ),
        axis_size,
      )

    const long_axis = Array.from(
      { length: 500 },
      (_unused, tick_idx) => `Phase ${tick_idx} formation energy average temperature`,
    )
    // A 500-tick axis thins by density, so both endpoints survive and the interior collapses to
    // one tick: a collision-pair count would have thinned all the way down to min_visible_ticks.
    it.each<[string, MeasuredAxis, TickStrategy[], number[]]>([
      [
        `irregular projected positions`,
        positioned_axis(
          [`Alpha label`, `Beta label`, `Gamma label`, `Delta label`],
          [0, 42, 47, 200],
          200,
        ),
        [`upright`, `thin`],
        [0, 3],
      ],
      [`density for a 500-tick axis`, uniform_axis(long_axis, 1200), [`thin`], [0, 250, 499]],
    ])(`bounded thinning uses %s`, (_name, axis, strategies, visible_indices) => {
      const layout = tick_layout(axis, axis.axis_extent?.end ?? 0, {
        auto_layout: { strategies, min_visible_ticks: 2, endpoint_policy: `preserve` },
      })
      expect(layout.strategy).toBe(`thin`)
      expect(layout.visible_tick_indices).toStrictEqual(visible_indices)
      expect(layout.labels.map(({ visible }) => visible)).toStrictEqual(
        axis.tick_positions.map((_, idx) => visible_indices.includes(idx)),
      )
    })

    it(`combines bounded thinning with rotation when neither strategy fits alone`, () => {
      const tick_count = 8
      const axis_size = 120
      const tick_values = Array.from(
        { length: tick_count },
        (_unused, tick_idx) => `Category label ${tick_idx}`,
      )
      const layout = tick_layout(
        {
          ...uniform_axis(tick_values, axis_size, 20),
          // With the frame's side-padding overhang, the first label need not rotate to 90°.
          axis_extent: {
            start: -DEFAULT_PLOT_PADDING.l,
            end: axis_size + DEFAULT_PLOT_PADDING.r,
          },
        },
        axis_size,
        {
          auto_layout: {
            strategies: [`thin`, `rotate`],
            min_visible_ticks: 4,
            max_angle: 90,
            max_band: 140,
            endpoint_policy: `preserve`,
          },
        },
      )

      expect(layout).toMatchObject({ strategy: `thin`, rotation: -60 })
      expect(layout.visible_tick_indices).toHaveLength(4)
    })

    it(`hides non-finite projected ticks while preserving source index alignment`, () => {
      const layout = tick_layout(
        positioned_axis(
          [`zero`, `not-a-number`, `infinite`, `last`],
          [0, Number.NaN, Number.POSITIVE_INFINITY, 100],
          100,
        ),
        100,
        { auto_layout: { strategies: [`upright`] } },
      )

      expect(layout.labels).toHaveLength(4)
      expect(
        layout.labels.map(({ tick_index, visible }) => ({ tick_index, visible })),
      ).toStrictEqual([
        { tick_index: 0, visible: true },
        { tick_index: 1, visible: false },
        { tick_index: 2, visible: false },
        { tick_index: 3, visible: true },
      ])
      expect(layout.visible_tick_indices).toStrictEqual([0, 3])
    })

    it(`rotated y labels trade their anchor at the axis ends like upright x labels`, () => {
      // a 90° y label runs along the axis, so the edge labels anchor inward instead of
      // spilling past the first and last tick
      const layout = tick_layout(
        uniform_axis([`Bottom edge`, `Top edge`], 100),
        100,
        { rotation: 90 },
        `y`,
      )
      const anchors = layout.labels.map(({ anchor }) => anchor)
      expect(new Set(anchors).size).toBe(2)
      expect(anchors).not.toContain(`middle`)
    })

    it(`keeps readable text when every default candidate violates a hard constraint`, () => {
      const layout = tick_layout(
        uniform_axis([`temperature`, `temperature`, `temperature`], 100),
        100,
        { auto_layout: { max_angle: 45, max_band: 40 } },
      )
      expect(layout.strategy).not.toBe(`ellipsis`)
      expect(layout.visible_tick_indices.length).toBeGreaterThan(0)
      expect(
        layout.labels.filter(({ visible }) => visible).map(({ lines }) => lines.join(`\n`)),
      ).toStrictEqual(Array(layout.visible_tick_indices.length).fill(`temperature`))
      expect(layout.labels.map(({ full_text }) => full_text)).toStrictEqual(
        Array(3).fill(`temperature`),
      )
    })

    it.each([`y`, `y2`] as const)(
      `wraps %s-axis labels by default and honors max_lines`,
      (side) => {
        const layout = tick_layout(
          {
            tick_values: [`Formation Energy`],
            tick_positions: [50],
            axis_extent: { start: 100, end: 0 },
          },
          100,
          { max_lines: 2, auto_layout: { strategies: [`wrap`] } },
          side,
        )
        expect(layout).toMatchObject({ rotation: 0, strategy: `wrap` })
        expect(layout.labels.map(({ lines }) => lines)).toStrictEqual([
          [`Formation`, `Energy`],
        ])
        expect(layout.band).toBe(`Formation`.length * measured_px_per_character)
      },
    )

    it(`keeps explicit rotation when the axis geometry collapses`, () => {
      const layout = tick_layout(
        { tick_values: [`Jan`, `Feb`], tick_positions: [50, 50] },
        0,
        { rotation: 45 },
      )
      expect(layout.rotation).toBe(45)
      expect(layout.labels.every(({ rotation }) => rotation === 45)).toBe(true)
    })

    it.each([
      [`y`, false, `end`],
      [`y`, true, `start`],
      [`y2`, false, `start`],
      [`y2`, true, `end`],
    ] as const)(`anchors collapsed %s labels inside=%s at %s`, (side, inside, expected) => {
      const layout = tick_layout(
        { tick_values: [`Label`], tick_positions: [0] },
        0,
        { inside },
        side,
      )
      expect(layout.labels[0].anchor).toBe(expected)
    })

    it(`rejects mismatched geometry and unknown strategies`, () => {
      expect(() =>
        resolve_tick_layout({ tick_values: [`Jan`, `Feb`], tick_positions: [50] }, 0, `x`),
      ).toThrow(`tick_positions has 1 entries for 2 ticks`)
      expect(() =>
        resolve_tick_layout(
          {
            tick_values: [`Jan`, `Feb`],
            tick_positions: [50, 50],
            tick_label: { auto_layout: { strategies: [`unknown`] } },
          } as unknown as MeasuredAxis,
          0,
          `x`,
        ),
      ).toThrow(`Unknown tick auto_layout strategy "unknown"`)
    })
  })

  describe(`tick label texts`, () => {
    // Records the exact strings handed to the canvas, which is what proves the formatter
    // and the custom-label lookup ran before measurement rather than after it.
    const with_recorded_labels = <T>(
      px_per_char: number,
      run: () => T,
    ): { result: T; measured_labels: string[] } => {
      const measured_labels: string[] = []
      mock_canvas_context({
        measureText: (label: string) => {
          measured_labels.push(label)
          return { width: label.length * px_per_char }
        },
      })
      const context_spy = vi.mocked(HTMLCanvasElement.prototype.getContext)
      // Self-contained so two calls in one test cannot read each other's cached widths.
      clear_text_metrics_cache()
      try {
        return { result: run(), measured_labels }
      } finally {
        context_spy.mockRestore()
      }
    }
    const y_layout = (tick_values: (string | number)[], axis: Partial<MeasuredAxis> = {}) =>
      resolve_tick_layout(slot_axis(tick_values, axis, 300), 300, `y`)

    it(`lays out no labels when there are no ticks`, () => {
      expect(y_layout([]).labels).toStrictEqual([])
    })

    it(`uses the same adaptive formatter as rendered numeric ticks`, () => {
      const { result, measured_labels } = with_recorded_labels(1, () => y_layout([4500]))
      expect(result.labels.map(({ lines }) => lines)).toStrictEqual([[`4.5k`]])
      expect(measured_labels).toContain(`4.5k`)
      expect(measured_labels).not.toContain(`4500`)
    })

    it(`prefers a custom ticks Record over the numeric format`, () => {
      const ticks = { 0: `QUEUE_HOLD`, 1: `RUNNING`, 2: `DONE` }
      const { result, measured_labels } = with_recorded_labels(7, () =>
        y_layout([0, 1, 2], { format: `.2~g`, ticks }),
      )
      expect(result.labels.map(({ lines }) => lines)).toStrictEqual([
        [`QUEUE_HOLD`],
        [`RUNNING`],
        [`DONE`],
      ])
      expect(measured_labels).toStrictEqual(expect.arrayContaining(Object.values(ticks)))
      expect(measured_labels).not.toContain(`0`)
    })
  })

  describe(`compute_auto_padding`, () => {
    const defaults = { t: 20, b: 60, l: 60, r: 20 }
    const no_padding = { padding: {}, default_padding: { t: 0, b: 0, l: 0, r: 0 } }
    it(`preserves explicit padding over auto-computed, fills missing from defaults`, () => {
      const result = compute_auto_padding({
        padding: { t: 10, l: 80 },
        default_padding: defaults,
      })
      // no y2 ticks -> r is the plain default (no tick-label/title reservation)
      expect(result).toStrictEqual({ t: 10, l: 80, b: 60, r: 20 })
      const overridden = compute_auto_padding({
        padding: { l: 10, r: 10, t: 10 },
        default_padding: defaults,
        y_axis: slot_axis([100000, 200000]),
        y2_axis: slot_axis([100000, 200000]),
        x2_axis: slot_axis([1, 2, 3], { label: `Top` }),
      })
      expect(overridden).toMatchObject({ l: 10, r: 10, t: 10 })
    })

    it(`keeps provided tick positions when plot width/height are omitted`, () => {
      mock_text_measurement(7)
      const config = {
        ...no_padding,
        x_axis: {
          tick_values: Array<string>(4).fill(`formation energy per atom`),
          tick_positions: [0, 33, 66, 100],
          axis_extent: { start: 0, end: 100 },
          tick_label: { auto_layout: { strategies: [`thin`, `rotate`] as const } },
        },
      }
      // Collapsing every tick onto 0 would under-reserve compared with the sized layout.
      expect(compute_auto_padding(config).b).toBe(
        compute_auto_padding({ ...config, width: 100 }).b,
      )
    })

    it.each([
      [`ticks`, [0, 1, 2], TICK_LABEL_HEIGHT + 8],
      [`no ticks`, [], defaults.t],
    ])(`sets top padding for x2 with %s`, (_label, tick_values, expected) => {
      const { t: pad_top } = compute_auto_padding({
        padding: {},
        default_padding: defaults,
        x2_axis: slot_axis(tick_values),
      })
      expect(pad_top).toBe(expected)
    })

    it(`reserves x2 titles at their rendered offset without double counting`, () => {
      const top_padding = (tick_values: number[], axis: Partial<MeasuredAxis> = {}) =>
        compute_auto_padding({ ...no_padding, x2_axis: slot_axis(tick_values, axis) }).t
      const title_axis = { label: `Energy` }
      const default_title_pad = AXIS_TITLE_OFFSET + AXIS_LABEL_HEIGHT / 2 + TITLE_EDGE_AIR
      expect([top_padding([], title_axis), top_padding([1, 2], title_axis)]).toStrictEqual([
        default_title_pad,
        default_title_pad,
      ])
      expect([
        top_padding([1, 2], { ...title_axis, label_shift: { y: 60 } }),
        top_padding([1, 2], { ...title_axis, label_shift: { y: -14 } }),
      ]).toStrictEqual([60 + AXIS_LABEL_HEIGHT / 2 + TITLE_EDGE_AIR, top_padding([1, 2])])
    })

    // an outward tick-label or title shift grows that side's padding by exactly the shift
    it.each([
      [`t`, `x2_axis`, {}, { tick_label: { shift: { y: -10 } } }, 10],
      [`b`, `x_axis`, { label: `Energy` }, { label_shift: { y: 14 } }, 14],
      [`l`, `y_axis`, { label: `E` }, { label_shift: { x: -14 } }, 14],
      [`r`, `y2_axis`, { label: `E` }, { tick_label: { shift: { x: 20 } } }, 20],
    ] as const)(
      `%s pad grows with an outward %s shift`,
      (side, axis_key, base, shift, delta) => {
        const pad = (extra: Partial<MeasuredAxis>) =>
          compute_auto_padding({
            ...no_padding,
            [axis_key]: slot_axis([1, 10], { ...base, ...extra }),
          })[side]
        expect(pad(shift) - pad({})).toBeCloseTo(delta, 10)
      },
    )

    // y/y2 padding reserves the outside tick offset, and an axis title its rotated width +
    // outer air, else a wide tick label (e.g. "-789.389") pushes the title into the ticks
    // (mirrors the x2 case).
    it.each([
      [`l`, `y_axis`],
      [`r`, `y2_axis`],
    ] as const)(`%s padding reserves tick offset and title band for %s`, (side, axis_key) => {
      const pad = (extra: Partial<MeasuredAxis> = {}) =>
        compute_auto_padding({ ...no_padding, [axis_key]: slot_axis([1, 2], extra) })[side]
      expect(pad()).toBeCloseTo(15.2)
      expect(pad({ label: `Energy (eV)` }) - pad()).toBe(LABEL_GAP_DEFAULT + AXIS_LABEL_HEIGHT)
    })

    it(`reserves a title band for interactive options without a literal label`, () => {
      const axis = slot_axis([], { options: [{ key: `energy`, label: `Energy` }] })
      expect(compute_auto_padding({ ...no_padding, y2_axis: axis }).r).toBe(
        resolve_axis_title_layout(axis).height + Y_TITLE_EDGE_AIR,
      )
    })

    it(`measures multiline x and y title bands instead of using a fixed estimate`, () => {
      mock_text_measurement(7)
      const padding_for = (axis_key: `x_axis` | `y_axis`, label: string) =>
        compute_auto_padding({
          ...no_padding,
          width: 240,
          [axis_key]: slot_axis([], { label }),
        })
      // a wrapped x title keeps its first line in place and stacks the rest below, so each extra
      // line costs a full line of padding (centering the block would lift it into the ticks)
      for (const [axis_key, side] of [
        [`x_axis`, `b`],
        [`y_axis`, `l`],
      ] as const) {
        const two_lines = padding_for(axis_key, `Formation energy\nper atom`)[side]
        expect(two_lines - padding_for(axis_key, `Formation energy`)[side]).toBe(
          AXIS_LABEL_HEIGHT,
        )
      }
    })

    it(`wraps a y title longer than its plot's height and places it by its wrapped band`, () => {
      mock_text_measurement(7) // `Electron DOS (states/eV)`: 24 chars, 168px on one line
      const axis = slot_axis([], { label: `Electron DOS (states/eV)` })
      const left_pad = (height?: number) =>
        compute_auto_padding({ ...no_padding, width: 240, height, y_axis: axis }).l
      // a 100px plot (no top/bottom padding) wraps it to two lines, a tall or unknown one doesn't
      expect(left_pad(100) - left_pad(400)).toBe(AXIS_LABEL_HEIGHT)
      expect(left_pad()).toBe(left_pad(400))
      expect(y_axis_label_x(axis, 100, 0, 400) - y_axis_label_x(axis, 100, 0, 100)).toBe(
        AXIS_LABEL_HEIGHT / 2,
      )
      // x titles reserve the lines they render in, wrapped at least AXIS_TITLE_WRAP_WIDTH wide
      // however narrow the plot (a DOS squeezed mid-layout reserved four lines, rendered two)
      const x_axis = slot_axis([], { label: `Electron DOS (states/eV)` })
      const bottom_pad = (width: number) =>
        compute_auto_padding({ ...no_padding, width, height: 300, x_axis }).b
      expect(bottom_pad(60)).toBe(bottom_pad(400))
      expect(axis_title_wrap_width(false, 100)).toBe(100)
      expect(axis_title_wrap_width(false, 10)).toBeGreaterThan(10) // floored, not word by word
      expect(axis_title_wrap_width(true, 100)).toBeGreaterThan(100) // x titles keep their floor
    })

    it.each([
      [`volume`, undefined, `Long volume property (Å³)`],
      [undefined, `Choose a property`, `Choose a property`],
      [`removed`, undefined, `Select axis…`],
    ])(`measures interactive title key=%s label=%s`, (selected_key, label, expected) => {
      mock_text_measurement(6)
      const axis = {
        options: [
          { key: `energy`, label: `Energy`, unit: `eV` },
          { key: `volume`, label: `Long volume property`, unit: `Å³` },
        ],
        selected_key,
        label,
      }
      const layout = resolve_axis_title_layout(axis)
      expect(layout).toMatchObject({ label: expected, height: 24, interactive: true })
      expect(layout.width).toBeGreaterThan(
        resolve_axis_title_layout({ label: expected }).width,
      )
    })

    it.each([
      [`A &amp;lt; B &lt; C`, `A &lt; B < C`],
      [`&alpha; F<sub>max</sub> (eV/&Aring;)`, `α Fmax (eV/Å)`],
      // non-markup tags read as written, and <sub-x> is no subscript
      [`<uvw> family, x<sub-x>`, `<uvw> family, x<sub-x>`],
    ])(`decodes axis title %s exactly once`, (raw, text) => {
      expect(resolve_axis_title_layout({ label: raw }).label).toBe(text)
    })

    // a no-break space beside a normal one must not shift later lines' characters by one
    it(`keeps sub/superscript segments aligned with their lines when axis titles wrap`, () => {
      mock_text_measurement(7)
      const layout = resolve_axis_title_layout(
        { label: `Formation E<sub>hull</sub> at 10\u00A0 K relative to x<sup>2</sup>` },
        80,
      )
      const segments = layout.lines.flatMap((line) => line.segments)

      expect(layout.lines.length).toBeGreaterThan(1)
      for (const { text, segments: line_segments } of layout.lines)
        expect(line_segments.map((seg) => seg.text).join(``)).toBe(text)
      expect(layout.label).toBe(`Formation Ehull at 10\u00A0 K relative to x2`)
      expect(segments).toContainEqual({ text: `hull`, shift: `sub` })
      expect(segments).toContainEqual({ text: `2`, shift: `super` })
    })
  })

  describe(`y_axis_label_x / y2_axis_label_x`, () => {
    // a title band plus its air off the SVG edge
    const title_center = AXIS_LABEL_HEIGHT / 2 + Y_TITLE_EDGE_AIR
    // ticks 30 wide + 8 offset, then a 12px gap to the title band's near edge
    test.each([
      [`left auto-padding`, () => y_axis_label_x({}, 90, 30, 300), 30],
      [`left explicit padding`, () => y_axis_label_x({}, 120, 30, 300), 60],
      // a pad too tight to seat the tick band clamps the title to its own band
      [`left clamped to the title band`, () => y_axis_label_x({}, 40, 30, 300), title_center],
      [
        `left inside ticks`,
        () => y_axis_label_x({ tick_label: { inside: true } }, 60, 30, 300),
        38,
      ],
      [`right auto-padding`, () => y2_axis_label_x({}, 400, 90, 30, 300), 370],
      [`right explicit padding`, () => y2_axis_label_x({}, 400, 120, 30, 300), 340],
      [
        `right clamped to the title band`,
        () => y2_axis_label_x({}, 400, 40, 30, 300),
        400 - title_center,
      ],
      [
        `right inside ticks`,
        () => y2_axis_label_x({ tick_label: { inside: true } }, 400, 60, 30, 300),
        362,
      ],
    ])(`positions %s`, (_, get_position, expected) => {
      expect(get_position()).toBe(expected)
    })
  })
})
