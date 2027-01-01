import * as draw from '#lib/convex-hull/canvas-draw.ts'
import * as helpers from '#lib/convex-hull/helpers.ts'
import {
  compute_e_above_hull,
  decompose_hull_composition,
  get_energy_per_atom,
} from '#lib/convex-hull/thermodynamics.ts'
import { compute_hull_model, hull_plot_position } from '#lib/convex-hull/model.ts'
import type { ConvexHullEntry, PhaseData } from '#lib/convex-hull/types.ts'
import {
  MAGNETIC_ORDERING_CATEGORY,
  STABILITY_CLASS_CATEGORY,
} from '#lib/convex-hull/types.ts'
import type { ElementSymbol } from '#lib/element/index.ts'
import type { ColorScale } from '#lib/plot/core/types.ts'
import { type Rect, rects_overlap } from '#lib/plot/core/layout.ts'
import { DEFAULT_FONT_SPEC, measure_text_line } from '#lib/plot/core/text-metrics.ts'
import { resolve_color_scale } from '#lib/plot/core/scales.ts'
import * as d3_sc from 'd3-scale-chromatic'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  test,
  vi,
} from 'vite-plus/test'
import { make_rng } from '../numeric-helpers.ts'
import { mock_canvas_context } from '../setup.ts'
import { make_phase } from '../test-fixtures.ts'

// Entry with only the fields given (no energy default): the polymorph metric selection
// depends on which energy fields are absent
const phase = (
  entry_id: string,
  composition: Record<string, number>,
  fields: Partial<PhaseData> = {},
): PhaseData => ({ entry_id, composition, ...fields })

describe(`helpers: energy color scale + point color`, () => {
  test(`get_energy_color_scale: null outside energy mode/empty, distinct colours otherwise, non-finite ignored`, () => {
    expect(helpers.get_energy_color_scale(`stability`, `interpolateViridis`, [])).toBeNull()
    expect(helpers.get_energy_color_scale(`energy`, `interpolateViridis`, [])).toBeNull()
    const scale = helpers.get_energy_color_scale(`energy`, `interpolateViridis`, [
      { e_above_hull: 0 },
      { e_above_hull: Number.NaN },
      { e_above_hull: Number.POSITIVE_INFINITY },
      { e_above_hull: 0.5 },
    ])
    const color_at = (e_above_hull: number) =>
      helpers.get_point_color_for_entry({ e_above_hull }, `energy`, undefined, scale)
    expect(color_at(0)).toMatch(/^(?<prefix>#|rgb)/)
    expect(color_at(0)).not.toBe(color_at(0.5))
    // Domain is [0, 0.5]: the infinite value did not stretch it
    expect(color_at(0.5)).toBe(color_at(0.5 + 1e-9))
    // No distance → neutral grey
    expect(helpers.get_point_color_for_entry({}, `energy`, undefined, scale)).toBe(`#666`)
  })

  test.each([`stability`, `energy`] as const)(`entry.color wins in %s mode`, (color_mode) => {
    const entry = { e_above_hull: 0.2, color: `#f00` }
    const colors = { stable: `#111`, unstable: `#222` }
    expect(helpers.get_point_color_for_entry(entry, color_mode, colors, () => `#abc`)).toBe(
      `#f00`,
    )
  })

  // A bare name keeps the colors of the pre-ColorScaleConfig API (pinned); a config's
  // value_range replaces the [min, max(max, 0.1)] auto range
  test.each<[ColorScale, (string | undefined)[]]>([
    [`interpolateViridis`, [`#440154`, `#471063`, `#453882`, `#2eb37c`, `#fde725`, `#fde725`]],
    [
      { scheme: `interpolateViridis`, value_range: [0, 1] },
      [0, 0.013, 0.05, 0.2, 0.31, 0.5].map(d3_sc.interpolateViridis),
    ],
  ])(`get_energy_color_scale maps hull distances through %j`, (color_scale, colors) => {
    const entries = [0, 0.013, 0.05, 0.2, 0.31].map((e_above_hull) => ({ e_above_hull }))
    const scale = helpers.get_energy_color_scale(`energy`, color_scale, entries)
    expect([0, 0.013, 0.05, 0.2, 0.31, 0.5].map((val) => scale?.(val))).toStrictEqual(colors)
  })

  // The energy color bar draws resolve_color_scale over hull_distance_range, so the points
  // must take exactly its colors (a flat [0.3, 0.3] range once put them at the palette start)
  test.each([[[0.3, 0.3]], [[0, 0.05]], [[0.2, 0.5]]])(
    `points match the energy bar over %j`,
    (dists) => {
      const entries = dists.map((e_above_hull) => ({ e_above_hull }))
      const bar = resolve_color_scale(
        `interpolateViridis`,
        helpers.hull_distance_range(entries),
      )
      const points = helpers.get_energy_color_scale(`energy`, `interpolateViridis`, entries)
      for (const val of [...dists, 0.1]) expect(points?.(val)).toBe(bar.color_fn(val))
    },
  )

  // Faces share the points' color_scale, whose value_range spans hull distances (>= 0): faces
  // (formation energies <= 0) take only its scheme, and their color bar draws the same colors
  test.each<ColorScale>([`interpolateViridis`, { value_range: [0, 0.5] }])(
    `formation-energy faces and their color bar share one range for %j`,
    (color_scale) => {
      const e_forms = [-1, -0.5, -0.2, 0]
      const faces = e_forms.map((e_form, facet_idx) => ({ e_form, facet_idx }))
      const face_color = draw.face_color_resolver(faces as draw.HullFace[], {
        mode: `formation_energy`,
        uniform_color: `#123456`,
        color_scale,
        element_colors: {},
        elements: [],
      })
      const face_colors = faces.map((face) => face_color(face as draw.HullFace))
      expect(face_colors).toStrictEqual([`#440154`, `#21918c`, `#7ad151`, `#fde725`])
      const bar = draw.face_color_scale(color_scale, e_forms)
      expect(bar.color_scale.value_range).toStrictEqual([-1, 0])
      expect(e_forms.map(bar.color_fn)).toStrictEqual(face_colors)
      // a near-flat hull still spans 0.1 eV/atom instead of a zero-width range
      expect(
        draw.face_color_scale(color_scale, [-0.3, -0.29]).color_scale.value_range,
      ).toStrictEqual([-0.3, -0.3 + 0.1])
    },
  )

  test(`hull_face_sets averages each face, 4 per tetrahedron, shared faces once`, () => {
    const vertex = (e_form_per_atom: number) => ({ e_form_per_atom }) as ConvexHullEntry
    const triangle = [vertex(-0.3), vertex(0), vertex(-0.6)]
    const tetrahedron = [vertex(-0.4), vertex(0), vertex(-0.8), vertex(-1.2)]
    // shares its first 3 vertices' face with `tetrahedron`, drawn only for the first
    const neighbor = [...tetrahedron.slice(0, 3), vertex(-2)]
    const face_sets = draw.hull_face_sets([triangle, tetrahedron, neighbor])
    expect(face_sets.map((face) => face.e_form)).toStrictEqual(
      [-0.3, -2 / 3, -0.8, -1.6 / 3, -0.4, -2.8 / 3, -3.2 / 3, -0.8].map((value) =>
        expect.closeTo(value, 12),
      ),
    )
    expect(face_sets.map((face) => face.facet_idx)).toStrictEqual([0, 1, 1, 1, 1, 2, 2, 2])
    // each of the 8 distinct vertices is projected once per frame
    const project = vi.fn(() => ({ x: 0, y: 0, depth: 0 }))
    expect(draw.build_hull_faces(face_sets, project)).toHaveLength(8)
    expect(project).toHaveBeenCalledTimes(8)
  })

  test(`stability mode colours and explicit is_stable=false overriding zero distance`, () => {
    const colors = { stable: `#111`, unstable: `#222` }
    const point_color = (entry: { is_stable?: boolean; e_above_hull?: number }) =>
      helpers.get_point_color_for_entry(entry, `stability`, colors, null)
    expect(point_color({ is_stable: true })).toBe(`#111`)
    expect(point_color({ e_above_hull: 0 })).toBe(`#111`)
    expect(point_color({ e_above_hull: 0.1 })).toBe(`#222`)
    const entry = { is_stable: false, e_above_hull: 0 }
    expect(helpers.visible_entries([entry], true, false, null, [])).toStrictEqual([])
    expect(helpers.visible_entries([entry], false, true, null, [])).toStrictEqual([entry])
    expect(point_color(entry)).toBe(`#222`)
    expect(
      helpers.get_point_color_for_entry({ is_stable: true }, `stability`, undefined, null),
    ).toBe(`#0072B2`)
  })

  test(`entry_within_hull_dist keeps stable entries and finite distances within the cutoff`, () => {
    const entries = [
      { is_stable: true, e_above_hull: 5 },
      { e_above_hull: 0.1 },
      { e_above_hull: 0.2 },
      {},
    ]
    const within = entries.map((entry) => helpers.entry_within_hull_dist(entry, 0.1))
    expect(within).toStrictEqual([true, true, false, false]) // unknown distance ≠ stable
  })

  test(`hull_distance_range floors the max at 0.1 and skips non-finite values`, () => {
    const entry = (e_above_hull?: number) => ({ composition: {}, energy: 0, e_above_hull })
    expect(helpers.hull_distance_range([])).toStrictEqual([0, 0.1])
    const mixed = [entry(0.02), entry(NaN), entry(0.05)]
    expect(helpers.hull_distance_range(mixed)).toStrictEqual([0.02, 0.1])
    expect(helpers.hull_distance_range([entry(0.3), entry(0.5)])).toStrictEqual([0.3, 0.5])
  })
})

describe(`canvas-draw: markers and hit testing`, () => {
  class StubPath2D {
    constructor(public data?: string) {}
    arc(): void {}
  }
  beforeEach(() => vi.stubGlobal(`Path2D`, StubPath2D))
  afterEach(() => vi.unstubAllGlobals())

  // canvas hover/selection drawing falls back to a zero-radius marker instead of throwing
  test.each([NaN, Infinity, -Infinity])(`create_marker_path handles size %s`, (size) => {
    expect(draw.create_marker_path(size, `circle`)).toStrictEqual(
      draw.create_marker_path(0, `circle`),
    )
  })

  // draw_hull_labels on a stub canvas (6 px per character) with every label shown
  const draw_labels = (
    entries: ConvexHullEntry[],
    [width, height]: [number, number],
    fillText: (text: string, left: number, top: number) => void,
  ) => {
    const measureText = (text: string) => ({ width: 6 * text.length })
    const ctx = { font: ``, fillText, measureText, save() {}, restore() {} }
    draw.draw_hull_labels(ctx as never, entries, {
      project: (x, y) => ({ x, y, depth: 0 }),
      elements: [`Li`, `Fe`, `O`],
      scale: 1,
      text_color: `black`,
      width,
      height,
      show_stable_labels: true,
      show_unstable_labels: true,
      max_hull_dist_show_labels: 1,
    })
  }

  // Where labels compete for room, hull phases claim it before phases above the hull, however
  // deep the latter's E_form: ranking by E_form alone gave the space to an unstable LiO
  test(`draw_hull_labels places stable phases' labels before unstable ones`, () => {
    const painted: string[] = []
    // Only the slot below the shared point fits the canvas, so one label can be placed
    const at = { x: 12, y: 0, z: 0 }
    const entries = [
      {
        ...at,
        reduced_formula: `LiO`,
        composition: { Li: 1, O: 1 },
        e_form_per_atom: -0.5,
        e_above_hull: 0.1,
        is_stable: false,
      },
      {
        ...at,
        reduced_formula: `FeO`,
        composition: { Fe: 1, O: 1 },
        e_form_per_atom: -0.1,
        e_above_hull: 0,
        is_stable: true,
      },
    ] as ConvexHullEntry[]
    draw_labels(entries, [24, 100], (text) => painted.push(text))
    expect(painted).toStrictEqual([`FeO`])
  })

  // Placed labels are looked up by canvas cell: each one drawn must still clear every other
  test(`draw_hull_labels never overlaps labels on a crowded canvas`, () => {
    const rng = make_rng(3)
    const [width, height] = [300, 200]
    const entries = Array.from({ length: 600 }, (_, idx) => {
      const composition = { Li: idx + 1, Fe: 1, O: 1 } // distinct: one label per formula
      return { x: rng() * width, y: rng() * height, z: 0, composition, is_stable: true }
    }) as ConvexHullEntry[]
    // each label's box: its segments run left to right from its first (subscripts a few px lower)
    const boxes: Rect[] = []
    draw_labels(entries, [width, height], (text, x, y) => {
      const last = boxes.at(-1)
      if (last && last.x + last.width === x) last.width += 6 * text.length
      else boxes.push({ x, y, width: 6 * text.length, height: 12 })
    })
    // crowded: far fewer labels fit than were asked for, yet more than one per 64 px cell
    expect(boxes.length).toBeGreaterThan(20)
    expect(boxes.length).toBeLessThan(300)
    for (const [idx, box] of boxes.entries()) {
      expect(boxes.slice(idx + 1).filter((other) => rects_overlap(box, other))).toStrictEqual(
        [],
      )
    }
  })

  test(`marker_path_data returns d3 symbols for known markers, null otherwise`, () => {
    expect(draw.marker_path_data(5, `circle`)).toMatch(/^M/)
    expect(draw.marker_path_data(5, `triangle`)).not.toBe(draw.marker_path_data(5, `circle`))
    expect(draw.marker_path_data(5, `blob` as never)).toBeNull()
  })

  test(`find_hull_entry_at_mouse uses the scaled marker radius plus 5px slack, front point first`, () => {
    const canvas = {
      getBoundingClientRect: () => ({ left: 10, top: 10 }),
    } as unknown as HTMLCanvasElement
    const entry = { x: 100, y: 100, z: 0, is_stable: false } as ConvexHullEntry
    const point = { entry, projected: { x: 100, y: 100, depth: 0 } }
    const hit = (client_x: number, scale = 1, points = [point]) =>
      draw.find_hull_entry_at_mouse(
        canvas,
        { clientX: client_x, clientY: 110 } as MouseEvent,
        draw.build_hull_pick_index(points, scale),
      )
    expect(hit(118)).toBe(entry) // 8 px away < 4 + 5
    expect(hit(119)).toBeNull() // strict radius boundary
    expect(hit(120)).toBeNull() // 10 px away
    expect(hit(120, 2)).toBe(entry) // radius scales with the container: 4 * 2 + 5 = 13 > 10
    const index = draw.build_hull_pick_index([point], 1)
    expect(draw.find_hull_entry_at_mouse(undefined, {} as MouseEvent, index)).toBeNull()
    // points are painted in array order, so the last one at the cursor is the one on top
    const behind = { ...point, entry: { ...entry, entry_id: `behind` } }
    expect(hit(110, 1, [behind, point])).toBe(entry)
  })

  // A 2D context recording every call and property write as [name, ...args]
  const recording_ctx = () => {
    const calls: unknown[][] = []
    const ctx = new Proxy({} as CanvasRenderingContext2D, {
      get: (_target, key) =>
        key === `canvas`
          ? { width: 1, height: 1 }
          : (...args: unknown[]) => calls.push([key, ...args]),
      set: (_target, key, value) => calls.push([key, value]) > 0,
    })
    return { ctx, calls }
  }

  // A circle is an arc at the point itself, with no save/translate/restore per marker (60% of
  // a 50k-point frame); any other shape still moves the origin to its outline
  test.each([
    [`circle`, `beginPath arc fill beginPath arc fill stroke`],
    [`diamond`, `save translate fill restore save translate fill stroke restore`],
  ] as const)(`draw_hull_points paints a %s marker`, (marker, ops) => {
    const { ctx, calls } = recording_ctx()
    const entry = { x: 0, y: 0, z: 2, is_stable: true, marker } as ConvexHullEntry
    const point = { entry, projected: { x: 30, y: 40, depth: 0 } }
    draw.draw_hull_points(ctx, [point], {
      scale: 2,
      shadow_factor: 0.5,
      selected_entry: null,
      highlight_style: helpers.merge_highlight_style({}),
      is_highlighted: () => false,
      get_point_color: () => `#123456`,
    })
    const drawn = calls.filter(([key]) => !/Style$|^lineWidth$/.test(String(key)))
    expect(drawn.map(([key]) => key)).toStrictEqual(ops.split(` `))
    // the shadow sits |z| * shadow_factor * scale = 2 px off, at 0.8x the marker radius
    const radius = draw.point_radius(entry) * 2
    const placed = drawn.filter(([key]) => key === `arc` || key === `translate`)
    expect(placed.map((call) => call.slice(1, marker === `circle` ? 4 : 3))).toStrictEqual(
      marker === `circle`
        ? [
            [32, 42, 0.8 * radius],
            [30, 40, radius],
          ]
        : [
            [32, 42],
            [30, 40],
          ],
    )
  })

  // `both` is size + colour, as in the 2D ScatterPlot path. ring_growth: how far past
  // size * size_multiplier the ring reaches, in marker radii (null = no ring); at time 0 the
  // pulse sits mid-cycle (pulse_val = 0.5), so its ring grows by 0.5 * pulse_val. raw_stroke:
  // the ring strokes the user's color as given, its own alpha included
  test.each([
    [`color`, true, null, false],
    [`size`, false, 0, true],
    [`both`, true, 0, true],
    [`pulse`, false, 0.25, false],
  ] as const)(
    `pulse overlay draws highlight effect %s`,
    (effect, recolored, ring_growth, raw_stroke) => {
      const { ctx, calls } = recording_ctx()
      const entry = { x: 0, y: 0, z: 0, is_stable: false } as ConvexHullEntry
      const color = `rgba(18, 52, 86, 0.5)`
      const highlight_style = { ...helpers.merge_highlight_style({ effect }), color }
      const opts = { scale: 1, shadow_factor: 0, selected_entry: null, highlight_style }
      const hull_opts = {
        ...opts,
        is_highlighted: () => true,
        get_point_color: () => `#000000`,
      }
      const point = { entry, projected: { x: 0, y: 0, depth: 0 } }
      draw.draw_pulse_overlay(ctx, [point], hull_opts, { time: 0, opacity: 1 })
      const last_fill = calls.findLast(([key]) => key === `fillStyle`)?.[1]
      expect(last_fill).toBe(recolored ? color : `#000000`)
      const size = draw.point_radius(entry)
      const radius = size * highlight_style.size_multiplier + (ring_growth ?? 0) * size
      expect(calls.some((call) => call[0] === `arc` && call[3] === radius)).toBe(
        ring_growth !== null,
      )
      const strokes = calls.filter(([key]) => key === `strokeStyle`).map((call) => call[1])
      expect(strokes.includes(color)).toBe(raw_stroke)
    },
  )

  // of the axis' corner, the leftmost, whose label has to keep off it
  test.each([
    [`tilted`, 20, -1, { corner_idx: 2, goes_up: false }],
    [`from below`, -20, -1, { corner_idx: 2, goes_up: true }],
    [`top-down`, 0, -1, undefined],
    [`flat energies`, 20, 0, undefined],
  ])(
    `a ternary hull reports where the energy axis it shows runs: %s`,
    (_, elevation, min, expected) => {
      const { draw_axes, camera_default } = draw.HULL_CANVAS_STRATEGIES[3]
      const camera = { ...camera_default, elevation }
      const energy_range = { min, max: 0, center: min / 2, z_scale: 1 }
      const project = (x: number, y: number, energy: number) => ({
        x: x + y,
        y: -100 * energy * Math.sign(elevation),
        depth: 0,
      })
      const view = { project, energy_range, text_color: `black`, font_size: 12, scale: 1 }
      const ctx = mock_canvas_context({ rotate: vi.fn() })
      expect(draw_axes?.(ctx, camera, view)).toStrictEqual(expected)
    },
  )

  test(`draw_corner_labels offsets 2D and 3D corners away from their centroid`, () => {
    const fillText = vi.fn()
    const ctx = { save: vi.fn(), restore: vi.fn(), fillText }
    const project = vi.fn((coord_x: number, coord_y: number, coord_z: number) => ({
      x: coord_x,
      y: coord_y,
      depth: coord_z,
    }))
    const elements: ElementSymbol[] = [`H`, `He`]
    const opts = { project, elements, text_color: `black`, font_size: 16, offset: 0.1 }
    const corners = [
      [1, 0],
      [0, 1, 1],
    ]
    draw.draw_corner_labels(ctx as never, corners, [0, 0, 0], opts)
    expect(project).toHaveBeenNthCalledWith(1, 1.1, 0, 0)
    const direction_scale = 0.1 / Math.sqrt(2)
    expect(project).toHaveBeenNthCalledWith(2, 0, 1 + direction_scale, 1 + direction_scale)
    expect(fillText).toHaveBeenNthCalledWith(1, `H`, 1.1, 0)
    expect(fillText).toHaveBeenNthCalledWith(2, `He`, 0, 1 + direction_scale)
    // on a canvas of known size they shrink with it, and the one at the energy axis clears its 0:
    // above an axis going down, below one going up
    const project_flat = (coord_x: number) => ({ x: 100 + coord_x, y: 100, depth: 0 })
    for (const [width, font_size] of [
      [1000, 16],
      [200, 12],
    ]) {
      const canvas = { ...ctx, font: ``, measureText: () => ({ width: 20 }) }
      for (const [energy_axis, shift] of [
        [undefined, 0],
        [{ corner_idx: 1, goes_up: false }, -font_size],
        [{ corner_idx: 1, goes_up: true }, font_size],
      ] as const) {
        const labels = { ...opts, project: project_flat, width, height: 400, energy_axis }
        draw.draw_corner_labels(canvas as never, corners, [0, 0, 0], labels)
        expect(canvas.font).toBe(`bold ${font_size}px Arial`)
        const label_ys = fillText.mock.calls.slice(-2).map((call) => call[2])
        expect(label_ys).toStrictEqual([100, 100 + shift])
      }
    }
  })
})

describe(`helpers: thresholds and tooltips`, () => {
  test(`compute_max_hull_dist_in_data returns robust default and range`, () => {
    expect(helpers.compute_max_hull_dist_in_data([])).toBeCloseTo(0.5)
    const dists = [{ e_above_hull: 0 }, { e_above_hull: 0.2 }] as PhaseData[]
    expect(helpers.compute_max_hull_dist_in_data(dists)).toBeCloseTo(0.201, 10)
  })

  test(`auto_threshold_reset re-derives on source change unless the user moved the slider`, () => {
    const next = helpers.auto_threshold_reset(0.1)
    const source_a = [1]
    const source_b = [2]
    expect(next(source_a, 0.1, 0.4)).toBe(0.4) // first call: adopt auto value
    expect(next(source_a, 0.4, 0.4)).toBeUndefined() // same source: leave alone
    expect(next(source_b, 0.4, 0.3)).toBe(0.3) // new source, untouched slider: re-derive
    expect(next(source_a, 0.25, 0.4)).toBeUndefined() // user changed it: preserve
  })

  // show all (max_hull_dist) up to 25 entries, the static default from 100, linear between
  test.each([
    [`few entries`, 10, 0.5, 0.1, 0.5],
    [`at the lower threshold`, 25, 0.5, 0.1, 0.5],
    [`at the upper threshold`, 100, 0.5, 0.1, 0.1],
    [`very many entries`, 500, 0.5, 0.1, 0.1],
    [`interpolated mid-range`, 62, 0.5, 0.1, 0.5 * (1 - 37 / 75) + 0.1 * (37 / 75)],
    [`interpolated at 50 entries`, 50, 0.6, 0.2, 0.6 * (2 / 3) + 0.2 / 3],
  ])(
    `compute_auto_hull_dist_threshold: %s (n=%i)`,
    (_name, n_entries, max_hull_dist, static_default, expected) => {
      expect(
        helpers.compute_auto_hull_dist_threshold(n_entries, max_hull_dist, static_default),
      ).toBeCloseTo(expected, 12)
    },
  )

  test.each([{ Li: 1 }, { O: 0, Li: 1 }])(`copies the active element in %o`, (composition) => {
    expect(helpers.build_entry_tooltip_text({ composition, energy: -1 }, null)).toBe(
      `Li (Lithium)\n`,
    )
  })

  test(`build_entry_tooltip_text lists composition, energies and id`, () => {
    const compound = {
      composition: { Li: 1, O: 1, Fe: -1 },
      energy: -6,
      e_form_per_atom: -3,
      e_above_hull: 0,
      entry_id: `mp-1`,
    }
    expect(helpers.build_entry_tooltip_text(compound, null)).toBe(
      `\nComposition: Li: 1/2, O: 1/2\nE_above_hull: 0 eV/atom\nE_form: −3 eV/atom\nID: mp-1`,
    )
    // an absolute energy_per_atom is not a formation energy, so it is not labelled as one
    const absolute_only = { composition: { Li: 1, O: 1 }, energy: -12, energy_per_atom: -6 }
    expect(helpers.build_entry_tooltip_text(absolute_only, null)).toBe(
      `\nComposition: Li: 1/2, O: 1/2\n`,
    )
  })
})

describe(`helpers: composition label entries`, () => {
  // oxfmt-ignore
  test.each([
    { name: `keeps one lowest-energy label entry per normalized composition`,
      entries: [phase(`higher-fe-o`, { Fe: 2, O: 3 }, { energy: -1, e_form_per_atom: -0.2 }),
        phase(`lower-fe-o`, { Fe: 4, O: 6 }, { energy: -2, e_form_per_atom: -0.4 }),
        phase(`li-o`, { Li: 1, O: 1 }, { energy: -3, e_form_per_atom: -0.1 })],
      expected: [`lower-fe-o`, `li-o`] },
    { name: `does not merge distinct stoichiometries with the same elements`,
      entries: [phase(`fe-o`, { Fe: 1, O: 1 }, { e_form_per_atom: -1 }),
        phase(`fe2-o3`, { Fe: 2, O: 3 }, { e_form_per_atom: -2 })], expected: [`fe-o`, `fe2-o3`] },
    { name: `falls back to per-atom energy computed from total energy`,
      entries: [phase(`higher-total`, { A: 2, B: 2 }, { energy: -4 }),
        phase(`lower-total`, { A: 1, B: 1 }, { energy: -3 })], expected: [`lower-total`] },
    { name: `keeps explicit energy_per_atom ahead of computed total energy`,
      entries: [phase(`explicit-per-atom`, { A: 1, B: 1 }, { energy: 0, energy_per_atom: -4 }),
        phase(`computed-per-atom`, { A: 2, B: 2 }, { energy: -12 })],
      expected: [`explicit-per-atom`] },
    // per-entry metrics compared A's E_form (-0.1) with B's absolute -4 eV/atom
    { name: `compares polymorphs by their common metric, not each one's first`,
      entries: [phase(`abs-lower`, { A: 1, B: 1 }, { energy: -10, e_form_per_atom: -0.1 }),
        phase(`abs-higher`, { A: 1, B: 1 }, { energy: -8 })], expected: [`abs-lower`] },
    { name: `skips entries with empty compositions`, entries: [phase(`empty`, { Fe: 0 })], expected: [] },
  ])(`$name`, ({ entries, expected }) => {
    const label_entries = helpers.get_composition_label_entries(entries)
    expect(label_entries.map((entry) => entry.entry_id)).toStrictEqual(expected)
  })
})

describe(`helpers: polymorph statistics`, () => {
  const lio = (entry_id: string, fields: Partial<PhaseData>) =>
    phase(entry_id, { Li: 1, O: 1 }, fields)

  // Stats for entry `1`, as [total, higher, lower, equal]. One row per energy-metric
  // selection branch (e_form > energy_per_atom > energy/atoms > e_above_hull > none).
  // oxfmt-ignore
  test.each([
    { name: `different compositions → no polymorphs`,
      all: [lio(`1`, { e_above_hull: 0.1 }), phase(`2`, { Li: 1, O: 2 }, { e_above_hull: 0.2 })],
      exp: [0, 0, 0, 0] },
    { name: `same fractional comp (1:1 ≈ 2:2 ≈ 0.5:0.5) → polymorphs, excludes self`,
      all: [lio(`1`, { e_above_hull: 0.1 }), phase(`2`, { Li: 2, O: 2 }, { e_above_hull: 0.2 }),
        phase(`3`, { Li: 0.5, O: 0.5 }, { e_above_hull: 0.05 })], exp: [2, 1, 1, 0] },
    { name: `counts higher/lower/equal`,
      all: [lio(`1`, { e_above_hull: 0.1 }), lio(`2`, { e_above_hull: 0.05 }),
        lio(`3`, { e_above_hull: 0.1 }), lio(`4`, { e_above_hull: 0.2 })], exp: [3, 1, 1, 1] },
    { name: `duplicate IDs exclude every copy but anonymous entries still count`,
      all: [lio(`1`, { energy_per_atom: -2 }), lio(``, { energy_per_atom: -2 }),
        lio(`2`, { energy_per_atom: 0 }), lio(`1`, { energy_per_atom: -1 }),
        lio(`3`, { energy_per_atom: -1 })], exp: [3, 1, 1, 1] },
    // e_above_hull alone would report every polymorph as equal (1 diamond, 2 graphite)
    { name: `REGRESSION: stable polymorphs (e_above_hull=0) ranked by energy_per_atom`,
      all: [phase(`1`, { C: 1 }, { e_above_hull: 0, energy_per_atom: -9.0 }),
        phase(`2`, { C: 1 }, { e_above_hull: 0, energy_per_atom: -8.9 }),
        phase(`3`, { C: 1 }, { e_above_hull: 0, energy_per_atom: -9.1 })], exp: [2, 1, 1, 0] },
    // energy_per_atom would rank 2 lower and 3 higher
    { name: `prefers e_form_per_atom over energy_per_atom`,
      all: [lio(`1`, { energy_per_atom: -5.0, e_form_per_atom: -3.0 }),
        lio(`2`, { energy_per_atom: -5.1, e_form_per_atom: -2.9 }),
        lio(`3`, { energy_per_atom: -4.9, e_form_per_atom: -3.1 })], exp: [2, 1, 1, 0] },
    // energy/atoms would rank 2 lower and 3 higher
    { name: `prefers energy_per_atom over raw energy`,
      all: [lio(`1`, { energy_per_atom: -5, energy: -10 }),
        lio(`2`, { energy_per_atom: -4.9, energy: -12 }),
        lio(`3`, { energy_per_atom: -5.1, energy: -8 })], exp: [2, 1, 1, 0] },
    // -5 - 1/2 = -5.5 eV/atom with its MP correction, below the uncorrected -5.2
    { name: `applies the MP correction to energy_per_atom`,
      all: [lio(`1`, { energy_per_atom: -5, correction: -1 }), lio(`2`, { energy_per_atom: -5.2 })],
      exp: [1, 1, 0, 0] },
    { name: `falls back to energy/atoms when per-atom fields are missing`,
      all: [lio(`1`, { energy: -10 }), lio(`2`, { energy: -12 }), lio(`3`, { energy: -8 })],
      exp: [2, 1, 1, 0] },
    { name: `skips the group when any energy is invalid (NaN/Infinity/missing)`,
      all: [lio(`1`, { e_above_hull: 0.1 }), lio(`2`, { e_above_hull: NaN }),
        lio(`3`, { e_above_hull: Infinity }), lio(`4`, {})], exp: [0, 0, 0, 0] },
    { name: `floating-point tolerance in composition`,
      all: [phase(`1`, { Li: 1, O: 2 }, { e_above_hull: 0.1 }),
        phase(`2`, { Li: 1 + 1e-10, O: 2 + 2e-10 }, { e_above_hull: 0.15 })], exp: [1, 1, 0, 0] },
  ])(`$name`, ({ all, exp: [total, higher, lower, equal] }) => {
    const stats = helpers.compute_all_polymorph_stats(all).get(`1`)
    expect(stats).toStrictEqual({ total, higher, lower, equal })
  })
})

describe(`helpers: batch polymorph stats computation`, () => {
  test.each([0, 1, 1000])(`ranks %s entries without quadratic energy reads`, (length) => {
    let reads = 0
    const entries = Array.from({ length }, (_, idx) => ({
      entry_id: `mp-${idx}`,
      composition: { Li: 1 },
      energy: idx,
      get energy_per_atom() {
        reads++
        return idx
      },
    }))
    const stats = helpers.compute_all_polymorph_stats(entries)
    expect(stats.size).toBe(length)
    for (let idx = 0; idx < length; idx++) {
      expect(stats.get(`mp-${idx}`)).toStrictEqual({
        total: length - 1,
        higher: length - idx - 1,
        lower: idx,
        equal: 0,
      })
    }
    expect(reads).toBeLessThanOrEqual(10 * length)
  })

  test(`normalizes stoichiometry and skips entries without entry_id`, () => {
    const stats_map = helpers.compute_all_polymorph_stats([
      // Li:O ratio 1:2 and 2:4 are the same fractional composition
      phase(`mp-1`, { Li: 1, O: 2 }, { e_above_hull: 0 }),
      phase(`mp-2`, { Li: 2, O: 4 }, { e_above_hull: 0.1 }),
      { composition: { Li: 1, O: 1 }, e_above_hull: 0 }, // no entry_id
    ])
    expect([...stats_map.keys()]).toStrictEqual([`mp-1`, `mp-2`]) // the id-less entry is skipped
    expect(stats_map.get(`mp-1`)?.total).toBe(1) // sees mp-2 as polymorph
    // LiCoO2 and LiCoO3 share the LiCo point of an O-open hull but are no polymorphs
    const open = [2, 3].map((n_oxygen) =>
      phase(
        `LiCoO${n_oxygen}`,
        { Li: 1, Co: 1 },
        { energy: -1, full_composition: { Li: 1, Co: 1, O: n_oxygen } },
      ),
    )
    expect(helpers.compute_all_polymorph_stats(open).get(`LiCoO2`)?.total).toBe(0)
  })
})

describe(`helpers: highlight_matcher`, () => {
  type E = { entry_id?: string; structure_id?: string }
  const both: E = { entry_id: `mp-1`, structure_id: `s-1` }
  const only_eid: E = { entry_id: `mp-2` }
  const only_sid: E = { structure_id: `s-2` }

  // oxfmt-ignore
  test.each([
    // Edge cases
    [`empty list`, both, [], false],
    [`entry has no ids (string)`, {}, [`mp-1`], false],
    [`entry has no ids (object)`, {}, [both], false],
    [`id-less or null item never matches an entry without entry_id`, only_sid, [{}, null], false],
    // String matching
    [`string matches entry_id`, both, [`mp-1`], true],
    [`string matches structure_id`, both, [`s-1`], true],
    [`string matches only entry_id`, only_eid, [`mp-2`], true],
    [`string matches only structure_id`, only_sid, [`s-2`], true],
    [`string no match`, both, [`x`, `y`], false],
    // Object matching
    [`object structure_id match`, both, [{ structure_id: `s-1` }], true],
    [`object structure_id no match`, both, [{ structure_id: `x` }], false],
    [`object entry_id fallback`, both, [{ entry_id: `mp-1` }], true],
    [`object entry_id no match`, both, [{ entry_id: `x` }], false],
    // REGRESSION: structure_id takes precedence, ignores entry_id match
    [`REGRESSION: structure_id priority`, both, [{ entry_id: `mp-1`, structure_id: `x` }], false],
    // Mixed list
    [`mixed list finds match`, both, [`no`, { structure_id: `s-1` }], true],
    // Null/undefined handling
    [`null/undefined in list`, both, [null, undefined, { entry_id: `mp-1` }], true],
  ] as [string, E, (string | E | null | undefined)[], boolean][])(
    `%s`,
    (_, entry, list, expected) => {
      expect(helpers.highlight_matcher(list as (string | E)[])(entry)).toBe(expected)
    },
  )
})

describe(`helpers: temperature interpolation`, () => {
  const make_entry = (
    temps: number[],
    energies: number[],
    extra: Partial<PhaseData> = {},
  ): PhaseData => ({
    composition: { Fe: 1 },
    energy: 0,
    temperatures: temps,
    free_energies: energies,
    ...extra,
  })

  describe(`analyze_temperature_data`, () => {
    const no_temps = [
      { composition: { Fe: 1 }, energy: 0 },
      { composition: { Li: 1 }, energy: 0 },
    ]
    // oxfmt-ignore
    test.each([
      [`empty entries`, [], []],
      [`entries without temp data`, no_temps, []],
      [`the union of temperatures from multiple entries`,
        [make_entry([300, 600], [-1, -2]), make_entry([600, 900, 1200], [-1, -2, -3])],
        [300, 600, 900, 1200]],
      [`entries with mismatched array lengths ignored`, [make_entry([300, 600], [-1]), make_entry([900], [-2])], [900]],
      [`entries with empty arrays ignored`, [make_entry([], []), make_entry([300, 600], [-1, -2])], [300, 600]],
    ] as [string, PhaseData[], number[]][])(
      `available_temperatures for %s`,
      (_desc, entries, expected) => {
        const result = helpers.analyze_temperature_data(entries)
        expect(result.has_temp_data).toBe(expected.length > 0)
        expect(result.available_temperatures).toStrictEqual(expected)
      },
    )
  })

  // without interpolation a non-tabulated T would drop every entry with G(T) data, so it
  // snaps to the nearest tabulated one (as does an out-of-range T with interpolation)
  test.each([
    [700, [], true, 700],
    [700, [300, 900], true, 700],
    [undefined, [300, 900], true, 300],
    [1200, [300, 900], true, 900],
    [100, [300, 900], true, 300],
    [700, [300, 900], false, 900],
    [400, [300, 900], false, 300],
    [600, [300, 900], false, 300],
    [900, [300, 900], false, 900],
    [undefined, [], true, undefined],
  ] as const)(`get_valid_temperature(%s, %j, %s) = %s`, (temp, temps, interp, want) =>
    expect(helpers.get_valid_temperature(temp, temps, interp)).toBe(want),
  )

  // undefined only comes back for an undefined temperature, so a defined one needs no fallback
  test(`get_valid_temperature narrows its return type for a defined temperature`, () => {
    expectTypeOf(helpers.get_valid_temperature(700, [], true)).toEqualTypeOf<number>()
    const maybe_temp = undefined as number | undefined
    const narrowed = helpers.get_valid_temperature(maybe_temp, [], true)
    expectTypeOf(narrowed).toEqualTypeOf<number | undefined>()
    expect(narrowed).toBeUndefined()
  })

  describe(`interpolate_energy_at_temperature`, () => {
    // oxfmt-ignore
    test.each([
      [`midpoint of [300,600]`, make_entry([300, 600], [-1, -2]), 450, 500, -1.5],
      [`quarter of [300,600]`, make_entry([300, 600], [-1, -2]), 375, 500, -1.25],
      // non-uniform spacing: 650 is halfway between knots 400 and 900
      [`non-uniform spacing`, make_entry([300, 400, 900], [-1, -1.2, -2]), 650, 600, -1.6],
      // unsorted temps: tightest bracket 300-600 (gap 300) within max_gap 400
      [`tightest bracket (unsorted)`, make_entry([900, 300, 600], [-3, -1, -2]), 450, 400, -1.5],
    ])(`interpolates %s`, (_desc, entry, temp, max_gap, expected) => {
      expect(helpers.interpolate_energy_at_temperature(entry, temp, max_gap)).toBeCloseTo(
        expected,
      )
    })

    // oxfmt-ignore
    test.each([
      [`T below range`, make_entry([300, 600], [-1, -2]), 200, 500],
      [`T above range`, make_entry([300, 600], [-1, -2]), 700, 500],
      [`gap exceeds max_gap`, make_entry([300, 900], [-1, -2]), 600, 500],
      // unsorted: tightest bracket 300-600 (gap 300) still exceeds max_gap 200
      [`tightest bracket exceeds max_gap`, make_entry([900, 300, 600], [-3, -1, -2]), 450, 200],
    ])(`returns null when %s`, (_desc, entry, temp, max_gap) => {
      expect(helpers.interpolate_energy_at_temperature(entry, temp, max_gap)).toBeNull()
    })
  })

  describe(`filter_entries_at_temperature with interpolation`, () => {
    const static_entry: PhaseData = { composition: { Fe: 1 }, energy: -0.5 }
    const tabulated = make_entry([300, 600], [-1, -2])
    const wide_gap = make_entry([300, 900], [-1, -2])
    type FilterOptions = Parameters<typeof helpers.filter_entries_at_temperature>[2]
    // interpolation is on by default
    test.each([
      [`exact temperature match`, [tabulated], 300, undefined, [-1]],
      [`interpolation when bracketed`, [tabulated], 450, undefined, [-1.5]],
      [`interpolation off → dropped`, [tabulated], 450, { interpolate: false }, []],
      [`gap too wide → dropped`, [wide_gap], 600, { max_interpolation_gap: 500 }, []],
      [`static entries kept unchanged`, [static_entry, tabulated], 450, {}, [-0.5, -1.5]],
    ] as [string, PhaseData[], number, FilterOptions, number[]][])(
      `%s`,
      (_desc, entries, temp, options, expected) => {
        const result = helpers.filter_entries_at_temperature(entries, temp, options)
        expect(result.map((entry) => entry.energy)).toStrictEqual(
          expected.map((energy) => expect.closeTo(energy, 10)),
        )
        // G(T) is per atom; both fields are updated for temperature-dependent entries
        for (const entry of result.filter((ent) => ent.temperatures)) {
          expect(entry.energy_per_atom).toBe(entry.energy)
        }
      },
    )

    // `correction` and the 0 K hull cache (`e_form_per_atom` and friends) both silently
    // outrank G(T) if left in the spread, so the temperature switch moves nothing.
    test(`drops correction and the cached hull quantities G(T) invalidates`, () => {
      const entry = make_entry([300, 600], [-9.8, -9.6], {
        composition: { Fe: 2, O: 3 },
        energy: -50,
        correction: -2.5,
        e_form_per_atom: -1.5, // all three computed at 0 K
        e_above_hull: 0.25,
        is_stable: false,
      })
      const [filtered] = helpers.filter_entries_at_temperature([entry], 600)
      const hull_keys = [`correction`, `e_form_per_atom`, `e_above_hull`, `is_stable`] as const
      for (const key of hull_keys) expect(filtered[key], key).toBeUndefined()
      // keeping the correction would make this -9.6 + (-2.5 / 5) = -10.1
      expect(get_energy_per_atom(filtered)).toBeCloseTo(-9.6, 12)
    })

    test(`hull distance follows G(T) rather than a stale cached formation energy`, () => {
      // Fe and O at -8 and -5 eV/atom put the tie line at -6.2, and a stable
      // Fe2O3 at -8.2 eV/atom (E_form -2.0) holds the hull below the query.
      const refs: PhaseData[] = [
        { composition: { Fe: 1 }, energy: -8, energy_per_atom: -8 },
        { composition: { O: 1 }, energy: -5, energy_per_atom: -5 },
        { composition: { Fe: 2, O: 3 }, energy: -41, energy_per_atom: -8.2 },
      ]
      // E_form -0.6 at 300 K and 0.0 at 900 K, so the distance above that hull
      // has to move by exactly 0.6 eV/atom between the two temperatures.
      const compound = make_entry([300, 900], [-6.8, -6.2], {
        composition: { Fe: 2, O: 3 },
        energy: -34,
        e_form_per_atom: -1.5, // stale: from the 0 K energy
      })

      const at_temp = (temperature: number): number => {
        const [filtered] = helpers.filter_entries_at_temperature([compound], temperature)
        return compute_e_above_hull(filtered, refs)
      }

      expect(at_temp(300)).toBeCloseTo(1.4, 10)
      expect(at_temp(900)).toBeCloseTo(2.0, 10)
    })
  })

  describe(`get_entry_label`, () => {
    const li_fe_o2 = { Li: 1, Fe: 1, O: 2 }
    const elements: ElementSymbol[] = [`Li`, `Fe`, `La`, `Ni`, `O`]
    // oxfmt-ignore
    test.each([
      [`reduced_formula`, { reduced_formula: `LiFeO2`, composition: li_fe_o2 }, `LiFeO2`],
      [`name fallback`, { name: `lithium iron oxide`, composition: li_fe_o2 }, `lithium iron oxide`],
      [`reduced_formula over name`,
        { reduced_formula: `LiFeO2`, name: `lithium iron oxide`, composition: li_fe_o2 }, `LiFeO2`],
      // built from the composition: subscript 1 omitted, zero counts dropped, unreduced cells kept
      [`composition fallback`, { composition: li_fe_o2 }, `LiFeO2`],
      [`zero-count elements`, { composition: { Li: 1, Fe: 0, O: 2 } }, `LiO2`],
      [`single element`, { composition: { Fe: 1 } }, `Fe`],
      [`unreduced cell`, { composition: { La: 12, Ni: 6, O: 25 } }, `La12Ni6O25`],
      [`multi-atom unary`, { composition: { La: 4 } }, `La4`],
      // counts keep their digits: 2 significant figures printed Ni1.3e2O2.6e2 and Li2.3
      [`large cell`, { composition: { Ni: 128, O: 256 } }, `Ni128O256`],
      [`fractional count`, { composition: { Li: 2.25, O: 1 } }, `Li2.25O`],
      // the given element order, not the composition key order
      [`elements order`, { composition: { O: 3, Fe: 1, Li: 2 } }, `Li2FeO3`],
    ] as [string, { composition: Record<string, number> }, string][])(
      `%s → %s`,
      (_desc, entry, expected) => {
        expect(helpers.get_entry_label(entry, elements)).toBe(expected)
      },
    )
  })
})

describe(`helpers: entry categories (magnetic preset)`, () => {
  const mag_entry = (overrides: Partial<PhaseData> = {}): PhaseData => ({
    composition: { Fe: 1, O: 1 },
    energy: -1,
    ...overrides,
  })
  const magnetic = MAGNETIC_ORDERING_CATEGORY
  const cat = (entry: PhaseData) => helpers.get_entry_category(entry, magnetic)

  // oxfmt-ignore
  test.each([
    [`FM`, `FM`], [`fm`, `FM`], [` Ferromagnetic `, `FM`], [`FiM`, `FiM`],
    [`ferrimagnetic`, `FiM`], [`AFM`, `AFM`], [`Antiferromagnetic`, `AFM`], [`NM`, `NM`],
    [`non-magnetic`, `NM`], [`nonmagnetic`, `NM`], [`diamagnetic`, `NM`],
    [`Unknown`, null], [``, null],
  ] as const)(`magnetic preset normalizes '%s' to %s`, (raw, expected) => {
    expect(cat(mag_entry({ magnetic_ordering: raw }))).toBe(expected)
  })

  // oxfmt-ignore
  test.each([
    [`no magnetic fields`, mag_entry(), null],
    [`non-string field`, mag_entry({ data: { ordering: 42 } }), null],
    [`data.magnetic_ordering`, mag_entry({ data: { magnetic_ordering: `AFM` } }), `AFM`],
    [`data.ordering (MP convention)`, mag_entry({ data: { ordering: `FiM` } }), `FiM`],
    [`attributes.magnetic_ordering`, mag_entry({ attributes: { magnetic_ordering: `NM` } }), `NM`],
    [`attributes.ordering`, mag_entry({ attributes: { ordering: `fm` } }), `FM`],
    [`top-level field winning over data dict`, mag_entry({ magnetic_ordering: `FM`, data: { ordering: `AFM` } }), `FM`],
    [`unrecognized top-level falling through to data`, mag_entry({ magnetic_ordering: `Unknown`, data: { ordering: `AFM` } }), `AFM`],
    [`property order beats source order`, mag_entry({ ordering: `FM`, data: { magnetic_ordering: `AFM` } } as Partial<PhaseData>), `AFM`],
  ] as [string, PhaseData, string | null][])(
    `get_entry_category reads %s`,
    (_desc, entry, expected) => expect(cat(entry)).toBe(expected),
  )

  test(`apply_category_style assigns shapes by ordering, respects explicit markers`, () => {
    const entries = [
      mag_entry({ magnetic_ordering: `FM` }),
      mag_entry({ magnetic_ordering: `FiM` }),
      mag_entry({ magnetic_ordering: `AFM` }),
      mag_entry({ magnetic_ordering: `NM` }),
      { ...mag_entry({ magnetic_ordering: `FM` }), marker: `star` as const },
      mag_entry(), // no ordering -> no marker assigned
    ]
    const markers = helpers.apply_category_style(entries, magnetic).map((ent) => ent.marker)
    expect(markers).toStrictEqual([
      `triangle`,
      `diamond`,
      `square`,
      `circle`,
      `star`,
      undefined,
    ])
  })

  test(`apply_category_style stamps category colors, explicit marker and color win per field`, () => {
    const entry = (stability_class?: string, fields: Partial<ConvexHullEntry> = {}) =>
      ({ ...mag_entry(), stability_class, ...fields }) as ConvexHullEntry
    const entries = [
      entry(`TP`),
      entry(`FP`, { marker: `square` }),
      entry(`FN`, { color: `#123` }),
      entry(`TN`, { marker: `wye`, color: `#456` }),
      entry(),
    ]
    const styled = helpers.apply_category_style(entries, STABILITY_CLASS_CATEGORY)
    expect(styled.map(({ marker, color }) => [marker, color])).toStrictEqual([
      [`star`, `#009E73`],
      [`square`, `#D55E00`],
      [`triangle`, `#123`],
      [`wye`, `#456`],
      [undefined, undefined],
    ])
    for (const idx of [3, 4]) expect(styled[idx]).toBe(entries[idx])
  })

  test.each([
    [`no magnetic data`, [mag_entry(), mag_entry({ composition: { Li: 1 } })], magnetic],
    [`null config`, [mag_entry({ magnetic_ordering: `FM` })], null],
    [
      `explicit marker and color`,
      [{ ...mag_entry(), stability_class: `TP`, marker: `wye`, color: `#000` }],
      STABILITY_CLASS_CATEGORY,
    ],
  ] as [string, PhaseData[], typeof magnetic | null][])(
    `apply_category_style returns input array identity-unchanged with %s`,
    (_desc, entries, config) =>
      expect(helpers.apply_category_style(entries, config)).toBe(entries),
  )

  test(`visible_entries filters by hidden category values`, () => {
    const entries = [
      mag_entry({ magnetic_ordering: `FM`, is_stable: true }),
      mag_entry({ magnetic_ordering: `AFM`, is_stable: true }),
      mag_entry({ magnetic_ordering: `AFM`, is_stable: false, e_above_hull: 0.1 }),
      mag_entry({ is_stable: true }), // no ordering -> unaffected by category filters
    ]
    const visible = (...args: [boolean, boolean, typeof magnetic | null, string[]]) =>
      helpers.visible_entries(entries, ...args)
    expect(visible(true, true, magnetic, [`AFM`])).toStrictEqual([entries[0], entries[3]])
    // Stability filter still applies on top of the category filter
    expect(visible(false, true, magnetic, [`FM`])).toStrictEqual([entries[2]])
    // No hidden values or no category config -> all visible
    expect(visible(true, true, magnetic, [])).toStrictEqual(entries)
    expect(visible(true, true, null, [`AFM`])).toStrictEqual(entries)
  })

  test(`custom category config resolves values, markers and filtering`, () => {
    const electronic = {
      label: `Electronic`,
      property: `electronic_class`,
      markers: { metal: `circle`, semiconductor: `diamond`, insulator: `square` },
      aliases: { 'semi-conductor': `semiconductor` },
    } as const
    const entry = (electronic_class?: string) =>
      ({ composition: { Si: 1 }, energy: -1, electronic_class }) as PhaseData
    const category = (ent: PhaseData) => helpers.get_entry_category(ent, electronic)
    // Case-insensitive canonical match + alias normalization + data dict fallback
    expect(category(entry(`Metal`))).toBe(`metal`)
    expect(category(entry(`semi-conductor`))).toBe(`semiconductor`)
    expect(category(entry(`half-metal`))).toBeNull()
    expect(category({ ...entry(), data: { electronic_class: `insulator` } })).toBe(`insulator`)
    // Marker assignment + filtering use the same config
    const entries = [entry(`metal`), entry(`insulator`), entry()]
    expect(
      helpers.apply_category_style(entries, electronic).map((ent) => ent.marker),
    ).toStrictEqual([`circle`, `square`, undefined])
    const visible = helpers.visible_entries(entries, true, true, electronic, [`metal`])
    expect(visible).toStrictEqual([entries[1], entries[2]])
  })

  test(`build_entry_tooltip_text includes magnetic ordering when present`, () => {
    expect(
      helpers.build_entry_tooltip_text(mag_entry({ magnetic_ordering: `FiM` }), magnetic),
    ).toContain(`Magnetic: FiM`)
    expect(helpers.build_entry_tooltip_text(mag_entry(), magnetic)).not.toContain(`Magnetic`)
  })
})

// A composition probe rings its point on the hull and ties it to each product; a probe on a
// stable entry is that entry, so it gets the ring only
describe(`build_hull_overlay probe`, () => {
  const model = compute_hull_model(
    [
      make_phase({ Li: 1 }, 0, { entry_id: `Li` }),
      make_phase({ O: 1 }, 0, { entry_id: `O` }),
      make_phase({ Li: 2, O: 1 }, -2, { entry_id: `Li2O` }),
    ],
    { energy_source_mode: `on-the-fly` },
  )
  const system = { entries: model.entries, elements: [...model.elements] }
  const { elements } = system
  test.each([
    [{ Li: 1, O: 1 }, 2, [`probe`, `75%`, `25%`]],
    [{ Li: 2, O: 1 }, 0, [`probe`]],
  ])(`probe %j`, (composition, n_segments, ring_labels) => {
    const mixture = decompose_hull_composition(composition, model.entries, elements)
    if (!mixture) throw new Error(`no decomposition for ${JSON.stringify(composition)}`)
    const probe = { composition, ...mixture }
    const overlay = helpers.build_hull_overlay(system, null, undefined, probe)
    expect(overlay.segments).toHaveLength(n_segments)
    expect(overlay.rings.map(({ label }) => label)).toStrictEqual(ring_labels)
    const at = hull_plot_position(composition, probe.energy, elements, 2)
    expect(overlay.rings[0].at).toStrictEqual(at)
    for (const { from } of overlay.segments) expect(from).toStrictEqual(at)
  })

  // Tooltips dodge these: a chain hugging each line (not one box over a diagonal's triangle)
  // and a box over each ring plus its label. Points off the number line (an annotation's NaN
  // e_form) cover nothing, so PlotTooltip never gets a NaN or endless exclusion box
  test(`overlay_rects cover lines and labelled rings, not the space beside them`, () => {
    const point = (x: number, y: number) => ({ x, y })
    const overlay = {
      segments: [
        { from: point(0, 0), to: point(60, 60) },
        { from: point(0, 0), to: point(60, Infinity) },
      ],
      rings: [
        { at: point(200, 100), label: `WWWW` },
        { at: point(300, NaN), label: `NaN` },
      ],
    }
    const rects = helpers.overlay_rects(overlay, ({ x, y }) => ({ x, y }))
    const covers = (x: number, y: number) =>
      rects.some((rect) => rects_overlap(rect, { x, y, width: 0.1, height: 0.1 }))
    expect(rects).toHaveLength(Math.ceil(Math.hypot(60, 60) / 12) + 1)
    expect(rects.flatMap(Object.values).every(Number.isFinite)).toBe(true)
    expect([covers(30, 30), covers(59, 59), covers(10, 50), covers(50, 10)]).toStrictEqual([
      true,
      true,
      false,
      false,
    ])
    // ring circle, then its label (measured in the drawn 12 px bold font) 13 px to the right,
    // and nothing past the label
    const label_font = { ...DEFAULT_FONT_SPEC, font_weight: `bold` }
    const label_end = 200 + 13 + measure_text_line(`WWWW`, label_font).width
    expect([190, label_end - 1, label_end + 1].map((x) => covers(x, 100))).toStrictEqual([
      true,
      true,
      false,
    ])
  })

  test.each([
    [true, true],
    [undefined, false],
  ])(`annotation line dashed=%s draws dashed=%s`, (dashed, expected) => {
    const [from, to] = [
      { composition: { Li: 1 }, e_form: 0 },
      { composition: { Li: 2, O: 1 }, e_form: -0.5 },
    ]
    const overlay = helpers.build_hull_overlay(system, null, { lines: [{ from, to, dashed }] })
    expect(overlay.segments.map((segment) => segment.dashed)).toStrictEqual([expected])
  })

  // Li-Fe-O with one ternary below the element triangle: 3 facets share their spokes, so
  // 9 facet edges dedupe to 3 sides + 3 spokes
  const ternary = compute_hull_model(
    [
      ...[`Li`, `Fe`, `O`].map((el) => make_phase({ [el]: 1 }, 0)),
      make_phase({ Li: 1, Fe: 1, O: 1 }, -1),
    ],
    { energy_source_mode: `on-the-fly` },
  )
  test.each([
    [`Li-O`, model, undefined, { color: undefined, dashed: true }, 2],
    [`Li-O`, model, { color: `#f00` }, { color: `#f00`, dashed: true }, 2],
    [`Li-O`, model, { dashed: false }, { color: undefined, dashed: false }, 2],
    [`Li-Fe-O`, ternary, undefined, { color: undefined, dashed: true }, 6],
  ])(
    `hull_tie_lines of %s with style %j`,
    (_name, hull, line_style, expected_style, n_lines) => {
      const lines = helpers.hull_tie_lines(hull, line_style)
      expect(lines).toHaveLength(n_lines)
      const pairs = lines.map(({ from, to }) =>
        [from, to]
          .map(({ composition }) => JSON.stringify(composition))
          .toSorted()
          .join(` - `),
      )
      expect(new Set(pairs).size).toBe(n_lines)
      for (const { from, to, ...style } of lines) {
        expect(style).toStrictEqual(expected_style)
        for (const mark of [from, to]) {
          const entry = hull.entries.find((ent) => ent.composition === mark.composition)
          expect(mark.e_form).toBe(entry?.e_form_per_atom)
        }
      }
      expect(helpers.hull_tie_lines({ entries: hull.entries, facets: [] })).toStrictEqual([])
    },
  )
  test(`hull_tie_lines skips edges to vertices without a finite E_form`, () => {
    const entries = [0, -0.5, NaN, undefined].map(
      (e_form_per_atom, idx) =>
        ({ composition: { Li: idx + 1 }, e_form_per_atom }) as ConvexHullEntry,
    )
    const facets = [
      [0, 1, 2],
      [1, 3],
    ].map((vertex_indices) => ({ vertex_indices, normal: [], offset: 0 }))
    const lines = helpers.hull_tie_lines({ entries, facets })
    expect(lines.map(({ from, to }) => [from.e_form, to.e_form])).toStrictEqual([[0, -0.5]])
  })
})

describe(`compare_stability`, () => {
  const scored = (
    entry_id: string | undefined,
    e_above_hull: number | undefined,
    is_synthetic?: boolean,
  ) => ({ entry_id, e_above_hull, is_synthetic })

  test.each([0, 0.05])(
    `threshold %s: classes by entry_id, counts, unscored, metrics`,
    (thresh) => {
      const reference = [
        scored(`tp`, thresh - 0.01),
        scored(`fp`, thresh + 0.1),
        scored(`fn`, thresh),
        scored(`tn`, thresh + 0.2),
        scored(`just-above`, thresh + 1e-9), // no tolerance: unstable
        scored(`excluded`, -0.3), // excluded entry below the hull counts as stable
        scored(`inf-pred`, thresh - 0.1),
        scored(`no-partner`, 0.1),
        scored(undefined, 0),
        scored(`no-pred-dist`, 0),
        scored(`nan-pred`, 0),
        scored(`nan-ref`, NaN),
        scored(`synthetic-element:Li`, 0, true),
        scored(`synthetic-element:Na`, 0, true),
      ]
      const predicted = [
        scored(`tp`, thresh),
        scored(`fp`, thresh - 0.2),
        scored(`fn`, thresh + 0.01),
        scored(`tn`, thresh + 0.5),
        scored(`just-above`, thresh),
        scored(`excluded`, thresh - 1e-7),
        scored(`inf-pred`, Infinity), // scored as predicted unstable
        scored(`no-pred-dist`, undefined),
        scored(`nan-pred`, NaN),
        scored(`nan-ref`, 0),
        scored(`leftover`, 0), // predicted-only: not unscored
        scored(`synthetic-element:Li`, 5, true),
        scored(`synthetic-element:O`, 0, true),
      ]
      const result = helpers.compare_stability(reference, predicted, {
        stability_threshold: thresh,
      })
      expect(Object.fromEntries(result.classes)).toStrictEqual({
        tp: `TP`,
        fp: `FP`,
        fn: `FN`,
        tn: `TN`,
        'just-above': `FP`,
        excluded: `TP`,
        'inf-pred': `FN`,
      })
      expect(result.counts).toStrictEqual({ TP: 2, FP: 2, FN: 2, TN: 1 })
      // no-partner, no-pred-dist, nan-pred, nan-ref (no id: ignored)
      expect(result.n_unscored).toBe(4)
      expect(result).toMatchObject({ precision: 0.5, recall: 0.5, f1: 0.5, accuracy: 3 / 7 })
    },
  )

  // F1 = 2TP / (2TP + FP + FN): 0 without true positives, NaN only with no TP, FP or FN;
  // the other metrics are NaN when their denominator is 0
  test.each([
    [`only false positives`, [0.5], [0], [0, NaN, 0, 0]],
    [`only false negatives`, [0], [0.5], [NaN, 0, 0, 0]],
    [`only true negatives`, [0.5], [0.5], [NaN, NaN, NaN, 1]],
    [`no entries`, [], [], [NaN, NaN, NaN, NaN]],
  ])(`%s: precision, recall, f1, accuracy = %j`, (_desc, ref_dists, pred_dists, metrics) => {
    const [reference, predicted] = [ref_dists, pred_dists].map((dists) =>
      dists.map((dist) => scored(`a`, dist)),
    )
    const { precision, recall, f1, accuracy } = helpers.compare_stability(reference, predicted)
    expect([precision, recall, f1, accuracy]).toStrictEqual(metrics)
  })

  test.each([
    [`reference`, [scored(`a`, 0), scored(`a`, 1)], [scored(`a`, 0)]],
    [`predicted`, [scored(`a`, 0)], [scored(`a`, 0), scored(`a`, 1)]],
  ])(`throws on duplicate entry_id in %s entries`, (side, reference, predicted) => {
    expect(() => helpers.compare_stability(reference, predicted)).toThrow(
      `duplicate entry_id "a" in ${side} entries`,
    )
  })

  test.each([NaN, Infinity])(`throws a RangeError for stability_threshold=%s`, (thresh) => {
    expect(() => helpers.compare_stability([], [], { stability_threshold: thresh })).toThrow(
      RangeError,
    )
  })

  // Li-Fe-O entries with E_form uniform in [-1, 0.1] eV/atom over element energies
  const elem_energy = { Li: -2, Fe: -3, O: -4 }
  // [atom count, elemental reference energy (eV)] of a composition
  const atoms_and_ref = (composition: Record<string, number>) =>
    Object.entries(composition).reduce(
      ([n_atoms, e_ref], [el, amt]) => [
        n_atoms + amt,
        e_ref + amt * elem_energy[el as keyof typeof elem_energy],
      ],
      [0, 0],
    )
  const make_entries = (prefix: string, count: number, seed: number) => {
    const rng = make_rng(seed)
    return Array.from({ length: count }, (_, idx) => {
      const composition = Object.fromEntries(
        Object.keys(elem_energy).map((el) => [el, 1 + Math.floor(rng() * 4)]),
      )
      if (idx % 3 === 0) delete composition.Li // binaries too
      const [n_atoms, e_ref] = atoms_and_ref(composition)
      return make_phase(composition, (e_ref + n_atoms * (0.1 - 1.1 * rng())) / n_atoms, {
        entry_id: `${prefix}-${idx}`,
      })
    })
  }
  const elements = Object.entries(elem_energy).map(([el, energy]) =>
    make_phase({ [el]: 1 }, energy, { entry_id: `element-${el}` }),
  )
  const on_the_fly = { energy_source_mode: `on-the-fly` } as const

  test(`candidates vs known phases: only candidates scored, on-hull copies stable`, () => {
    const known = [...elements, ...make_entries(`known`, 15, 3)].map(
      ({ entry_id: _id, ...entry }) => entry,
    )
    // excluded copies of the known hull vertices (also as scaled formulas, whose raw hull
    // distances land ~1e-16 off 0) sit on both hulls: compute_hull_stability snaps them to 0
    const on_hull = compute_hull_model(known, on_the_fly)
      .entries.filter((entry) => entry.is_stable && !entry.is_synthetic)
      .flatMap((entry, idx) =>
        [1, 2, 3].map((mult) => ({
          ...make_phase(
            Object.fromEntries(
              Object.entries(entry.composition).map(([el, amt]) => [el, (amt ?? 0) * mult]),
            ),
            entry.energy_per_atom,
            { entry_id: `on-hull-${idx}-${mult}` },
          ),
          exclude_from_hull: true,
        })),
      )
    const [unpredicted, ...candidates] = make_entries(`candidate`, 61, 4)
    const rng = make_rng(5)
    const reference = compute_hull_model(
      [
        ...known,
        ...on_hull,
        ...[unpredicted, ...candidates].map((entry) => ({
          ...entry,
          exclude_from_hull: true,
        })),
      ],
      on_the_fly,
    )
    const predicted = compute_hull_model(
      [
        ...known,
        ...on_hull,
        ...candidates.map((entry) => ({
          ...entry,
          energy_per_atom: (entry.energy_per_atom ?? 0) + (rng() - 0.5) * 0.8, // ±0.4 eV/atom
          exclude_from_hull: true,
        })),
      ],
      on_the_fly,
    )
    const comparison = helpers.compare_stability(reference.entries, predicted.entries)
    expect(comparison.n_unscored).toBe(1) // the candidate without a prediction
    expect(comparison.classes.size).toBe(candidates.length + on_hull.length)
    for (const { entry_id } of on_hull)
      expect(comparison.classes.get(entry_id ?? ``)).toBe(`TP`)
    // the rest classify by plain comparison of the two hulls' distances
    const dist_by_id = (model: typeof reference) =>
      new Map(model.entries.map((entry) => [entry.entry_id, entry.e_above_hull ?? NaN]))
    const [true_by_id, pred_by_id] = [dist_by_id(reference), dist_by_id(predicted)]
    const counts = { TP: on_hull.length, FP: 0, FN: 0, TN: 0 }
    for (const { entry_id } of candidates) {
      const [true_stable, pred_stable] = [true_by_id, pred_by_id].map(
        (dists) => (dists.get(entry_id) ?? NaN) <= 0,
      )
      counts[`${true_stable === pred_stable ? `T` : `F`}${pred_stable ? `P` : `N`}`]++
    }
    expect(comparison.counts).toStrictEqual(counts)
    expect(Object.values(counts).every((count) => count > 0)).toBe(true)
  })

  const strip = (entries: PhaseData[]) =>
    entries.map(({ e_form_per_atom: _e_form, e_above_hull: _hull, ...entry }) => entry)
  test.each([
    [
      `on-the-fly reference`,
      (entries: PhaseData[]) => compute_hull_model(entries, on_the_fly),
    ],
    [
      `reference with matching precomputed E_form`,
      (entries: PhaseData[]) =>
        compute_hull_model(
          entries.map((entry) => {
            const [n_atoms, e_ref] = atoms_and_ref(entry.composition)
            return { ...entry, e_form_per_atom: ((entry.energy ?? 0) - e_ref) / n_atoms }
          }),
        ),
    ],
  ])(`identical energies score F1 = 1 (%s)`, (_desc, reference_model) => {
    const entries = [...elements, ...make_entries(`id`, 30, 6)]
    const comparison = helpers.compare_stability(
      reference_model(entries).entries,
      compute_hull_model(strip(entries), on_the_fly).entries,
    )
    expect(comparison.counts.FP + comparison.counts.FN).toBe(0)
    expect(comparison.counts.TP).toBeGreaterThan(0)
    expect(comparison.f1).toBe(1)
    expect(comparison.n_unscored).toBe(0)
  })
})
