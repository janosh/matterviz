import type { DataSeries } from '#lib/plot/index.ts'
import { mulberry32 } from '#lib/math.ts'
import { trajectory_property_config } from '#lib/labels.ts'
import { smooth_moving_average } from '#lib/plot/core/data-cleaning.ts'
import type { TrajectoryMetadata } from '#lib/trajectory/index.ts'
import {
  available_x_quantities,
  build_x_map,
  extract_label_and_unit,
  find_temperature,
  generate_axis_labels,
  generate_axis_ranges,
  generate_axis_scale_types,
  generate_plot_series,
  with_visible_properties,
  get_frame_step_samples,
  get_frame_time_step,
  plateau_estimate,
  prepare_trajectory_scatter_series,
  should_hide_plot,
  summarize_properties,
} from '#lib/trajectory/plotting.ts'
import type { PlotSeriesOptions } from '#lib/trajectory/plotting.ts'
import { describe, expect, it } from 'vite-plus/test'

const DEFAULT_PROPERTY_CONFIG = {
  energy: { label: `Energy`, unit: `eV` },
  force_max: { label: `F<sub>max</sub>`, unit: `eV/Å` },
  volume: { label: `Volume`, unit: `Å³` },
} as const

const COMMON_TRAJECTORIES = {
  multi_property: [
    { energy: -10.0, force_max: 0.1, volume: 100.0 },
    { energy: -10.5, force_max: 0.2, volume: 101.0 },
    { energy: -11.0, force_max: 0.3, volume: 102.0 },
  ],
}

const create_rows = (property_frames: Record<string, number>[]): TrajectoryMetadata[] =>
  property_frames.map((properties, frame_number) => ({
    frame_number,
    step: frame_number,
    properties,
  }))

type SeriesOptions = Partial<
  Pick<DataSeries, `visible` | `label` | `unit` | `y_axis` | `axis_group`>
>

const create_series = (
  y_values: number[],
  { visible = true, label = `Test`, unit = ``, y_axis = `y`, axis_group }: SeriesOptions = {},
): DataSeries => ({
  x: y_values.map((_, idx) => idx),
  y: y_values,
  label,
  unit,
  ...(axis_group && { axis_group }),
  visible,
  y_axis,
  markers: `line` as const,
  metadata: [],
  line_style: { color: `blue`, width: 2 },
  point_style: { fill: `blue`, radius: 4, stroke: `blue`, stroke_width: 1 },
})

const find_series_by_label = (series: DataSeries[], search_term: string) =>
  series.find((srs) => srs.label?.toLowerCase().includes(search_term.toLowerCase()))
const plot_options = (options: PlotSeriesOptions): PlotSeriesOptions => options

describe(`generate_plot_series`, () => {
  it.each([
    `energy`,
    `potential_energy`,
    `kinetic_energy`,
    `total_energy`,
    `energy_per_atom`,
    `Potential (Energy)`,
  ])(`plots changes in %s without modifying source values or other quantities`, (key) => {
    const rows = create_rows([
      { force_max: 4, temperature: 400, scf_energy_delta: 0.1 },
      { [key]: -1_746_205, force_max: 3, temperature: 401, scf_energy_delta: 0.01 },
      { [key]: -1_746_180, force_max: 2, temperature: 402, scf_energy_delta: 0.001 },
      { [key]: -1_746_209, force_max: 1, temperature: 403, scf_energy_delta: 0.0001 },
    ])
    const source = structuredClone(rows)
    const unit = key === `energy_per_atom` ? `eV/atom` : `eV`
    const options = {
      property_config: {
        ...trajectory_property_config,
        [key]: { label: `Custom label`, unit },
      },
    }
    const absolute = generate_plot_series(rows, options)
    const relative = generate_plot_series(rows, { ...options, relative_energy: true })
    expect(relative.find((srs) => srs.id === key)).toMatchObject({
      x: [2, 3, 4], // 1-based frame numbers of frame_number 1-3
      y: [0, 25, -4],
      label: `Δ Custom label`,
      unit,
      metadata: { series_label: `Δ Custom label (${unit})`, property_key: key },
    })
    for (const original of absolute.filter((srs) => srs.id !== key)) {
      expect(relative.find((srs) => srs.id === original.id)).toEqual(original)
    }
    expect(generate_plot_series(rows, options)).toEqual(absolute)
    expect(rows).toEqual(source)
  })

  it.each([NaN, Infinity, -Infinity])(`plots %s gaps but fits finite pairs`, (gap) => {
    const values = [gap, -10, -8, gap, -4]
    const rows = create_rows(values.map((energy) => ({ energy, pressure: energy })))
    const series = generate_plot_series(rows, { relative_energy: true })
    expect(series.map(({ y }) => y)).toEqual([[gap, 0, 2, gap, 6], values])
    expect(summarize_properties(rows, (row) => row.step)).toMatchObject(
      [`energy`, `pressure`].map((key) => ({ key, n_samples: 3, mean: -22 / 3, drift: 6 })),
    )
  })

  it(`omits frame, step, and time coordinates from eager trajectory series`, () => {
    const series = generate_plot_series(
      create_rows([
        { energy: -10, frame_id: 0, production_step: 0, time_ps: 0, [`Time (ps)`]: 0 },
        { energy: -11, frame_id: 1, production_step: 10, time_ps: 0.25, [`Time (ps)`]: 0.25 },
        { energy: -12, frame_id: 2, production_step: 20, time_ps: 0.5, [`Time (ps)`]: 0.5 },
      ]),
      { property_config: DEFAULT_PROPERTY_CONFIG },
    )
    expect(series.map(({ label }) => label)).toEqual([`Energy`])
    expect(series[0].x).toEqual([1, 2, 3])
    expect(series[0].y).toEqual([-10, -11, -12])
  })

  it(`groups energy and force series by unit`, () => {
    const rows = create_rows(
      COMMON_TRAJECTORIES.multi_property.map(({ energy, ...properties }) => ({
        ...properties,
        energy,
      })),
    )
    const series = generate_plot_series(rows, {
      property_config: DEFAULT_PROPERTY_CONFIG,
      default_visible_properties: new Set([`energy`, `force_max`]),
    })
    expect(series).toHaveLength(3)
    expect(
      generate_plot_series(rows, { include_all_properties: true }).map((srs) => srs.id),
    ).toEqual([`energy`, `force_max`, `volume`])
    // Dense properties share one source-frame grid rather than copying it per column.
    for (const srs of series) expect(srs.x).toBe(series[0].x)
    // Units belong on the axis label, not duplicated in the legend series text
    for (const srs of series) expect(srs.label).not.toMatch(/\([^)]+\)/)

    const energy = find_series_by_label(series, `energy`)
    expect(energy).toMatchObject({
      unit: `eV`,
      y_axis: `y`,
      visible: true,
      metadata: expect.objectContaining({ property_key: `energy` }),
    })
    expect(find_series_by_label(series, `f`)).toMatchObject({
      unit: `eV/Å`,
      y_axis: `y2`,
      visible: true,
      metadata: expect.objectContaining({ property_key: `force_max` }),
    })
    const selected = with_visible_properties(series, [`volume`])
    expect(selected.map((srs) => srs.id)).toEqual(series.map((srs) => srs.id))
    for (const [idx, srs] of selected.entries()) {
      expect(srs.x).toBe(series[idx].x)
      expect(srs.y).toBe(series[idx].y)
      expect(srs.visible).toBe(srs.id === `volume`)
    }
    // volume omitted from default_visible_properties, not the 2-group cap
    expect(find_series_by_label(series, `volume`)).toMatchObject({
      visible: false,
      metadata: expect.objectContaining({ property_key: `volume` }),
    })
    // Enabling another force series must join Force's axis without displacing Energy.
    const force = series.find((srs) => srs.id === `force_max`)
    if (!force) throw new Error(`Expected force_max series`)
    for (const visible of [[`energy`, `force_max`], [`force_max`]]) {
      const grouped = with_visible_properties(
        [...series, { ...force, id: `force_other` }],
        visible,
      )
      expect(grouped.at(-1)).toMatchObject({
        visible: false,
        y_axis: grouped.find((srs) => srs.id === `force_max`)?.y_axis,
      })
    }
  })

  it.each([
    {
      name: `keeps every series in a selected unit group visible`,
      frames: [
        { selected: 1, same_group: 10, hidden_group: 100 },
        { selected: 2, same_group: 20, hidden_group: 200 },
      ],
      options: plot_options({
        property_config: {
          selected: { label: `Selected`, unit: `shared` },
          same_group: { label: `Same group`, unit: `shared` },
          hidden_group: { label: `Hidden group`, unit: `other` },
        },
        default_visible_properties: new Set([`selected`]),
      }),
      expected: {
        Selected: { visible: true, y_axis: `y` },
        [`Same group`]: { visible: true, y_axis: `y` },
        [`Hidden group`]: { visible: false, y_axis: `y` },
      },
    },
    {
      name: `uses priority rather than property order when visible groups overflow`,
      frames: [
        { temperature: 300, force: 1, energy: -10 },
        { temperature: 310, force: 0.5, energy: -11 },
      ],
      options: plot_options({
        property_config: {
          temperature: { label: `Temperature`, unit: `K` },
          force: { label: `Force`, unit: `eV/Å` },
          energy: { label: `Energy`, unit: `eV` },
        },
        default_visible_properties: new Set([`temperature`, `force`, `energy`]),
      }),
      expected: {
        Energy: { visible: true, y_axis: `y` },
        Force: { visible: true, y_axis: `y2` },
        Temperature: { visible: false, y_axis: `y` },
      },
    },
    {
      name: `falls back to the highest-priority group when no property is selected`,
      frames: [
        { temperature: 300, energy: -10 },
        { temperature: 310, energy: -11 },
      ],
      options: plot_options({
        property_config: {
          temperature: { label: `Temperature`, unit: `K` },
          energy: { label: `Energy`, unit: `eV` },
        },
        default_visible_properties: new Set(),
      }),
      expected: {
        Energy: { visible: true, y_axis: `y` },
        Temperature: { visible: false, y_axis: `y` },
      },
    },
  ])(`$name`, ({ frames, options, expected }) => {
    const series = generate_plot_series(create_rows(frames), options)
    expect(
      Object.fromEntries(
        series.map(({ label, visible, y_axis }) => [label, { visible, y_axis }]),
      ),
    ).toEqual(expected)
    // visible series lead the legend regardless of property order
    const visibility = series.map(({ visible }) => visible)
    expect(visibility).toEqual(
      visibility.toSorted((left, right) => Number(right) - Number(left)),
    )
  })

  it.each([
    [0, 2, 4],
    [1, 3],
    [0, 1],
    [3, 4],
  ])(
    `keeps sparse property samples %j aligned to their source frames`,
    (...present_frames) => {
      const rows = create_rows(
        Array.from({ length: 5 }, (_, idx) => ({
          energy: -10 - idx,
          ...(present_frames.includes(idx) && { temperature: 300 + idx * 10 }),
        })),
      )
      for (const row of rows) row.frame_number = 2 + row.frame_number * 10
      const series = generate_plot_series(rows)
      // the frame axis counts from 1, so frame index 2 + idx * 10 plots one higher
      expect(find_series_by_label(series, `temperature`)).toMatchObject({
        x: present_frames.map((idx) => 3 + idx * 10),
        y: present_frames.map((idx) => 300 + idx * 10),
      })
    },
  )

  it(`renders long eager data as a smoothed trend over a faint peak-preserving trace`, () => {
    const frames = Array.from({ length: 24_001 }, (_unused, frame_number) => ({
      energy:
        frame_number === 12_000
          ? 100
          : frame_number === 12_001
            ? Infinity
            : Math.sin(frame_number),
    }))
    const raw_series = generate_plot_series(create_rows(frames))
    expect(raw_series[0].y).toHaveLength(24_001)
    expect(raw_series[0].line_underlays).toBeUndefined()

    const [smoothed] = prepare_trajectory_scatter_series(raw_series, 500)
    const underlay = smoothed.line_underlays?.[0]
    const raw_y = smoothed.raw_y
    if (!underlay || !raw_y) throw new Error(`Expected aligned raw trajectory data`)

    expect([smoothed.x.length, raw_y.length, underlay.x.length]).toEqual([500, 500, 500])
    expect(smoothed.x).toEqual(underlay.x)
    expect(raw_y).toEqual(underlay.y)
    expect(Math.max(...Array.from(smoothed.y))).toBeLessThan(20)
    expect(Math.max(...Array.from(underlay.y))).toBe(100)
    expect(raw_y).toEqual(
      Array.from(smoothed.x, (frame_num) => raw_series[0].y[frame_num - 1]),
    )
    expect(smoothed.line_style).toMatchObject({ width: 2.5, curve: `monotone` })
    expect(underlay.line_style).toEqual({
      color: `color-mix(in srgb, #4e79a7 18%, transparent)`,
      width: 1,
      curve: `linear`,
    })

    const [resampled] = prepare_trajectory_scatter_series([smoothed], 250)
    const resampled_underlay = resampled.line_underlays?.[0]
    if (!resampled_underlay || !resampled.raw_y) {
      throw new Error(`Expected resampled raw trajectory data`)
    }
    expect(resampled.raw_y).toEqual(resampled_underlay.y)
    expect(Math.max(...Array.from(resampled_underlay.y))).toBe(100)

    const duplicate_x = {
      x: [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5],
      y: [0, 20, -5, 9, 2, 50, -10, 7, 3, 40, -1, 11],
    }
    const [once_sampled] = prepare_trajectory_scatter_series([duplicate_x], 8)
    const [twice_sampled] = prepare_trajectory_scatter_series([once_sampled], 4)
    expect({ x: twice_sampled.x, raw_y: twice_sampled.raw_y }).toEqual({
      x: [0, 2, 3, 5],
      raw_y: [0, 50, -10, 11],
    })

    const large_values = Array(10_000).fill(1e306)
    const [large_smoothed] = prepare_trajectory_scatter_series(
      [{ x: large_values.map((_value, idx) => idx), y: large_values }],
      64,
    )
    expect(large_smoothed.y).toEqual(Array(64).fill(1e306))

    // Hidden series skip sampling; re-showing one reuses its cached samples, but a new point
    // limit (plot resize) must not
    const prepare_first = (visible: boolean, limit = 500) =>
      prepare_trajectory_scatter_series([{ ...raw_series[0], visible }], limit)[0]
    expect(prepare_first(false).x).toBe(raw_series[0].x)
    const reshown = prepare_first(true)
    expect(reshown.x).toBe(smoothed.x)
    expect(reshown.visible).toBe(true)
    expect(prepare_first(true, 250).x).toHaveLength(250)
  })

  it.each([
    [`regular`, [0, 2, 6, 11, 16, 24, 28, 31]],
    [`duplicates`, [0, 2, 7, 11, 16, 24, 28, 31]],
    [`gaps`, [0, 2, 7, 12, 19, 24, 27, 31]],
    [`nonmonotonic`, [0, 2, 7, 14, 20, 25, 27, 31]],
  ] as const)(`preserves selected samples and raw alignment on %s axes`, (shape, selected) => {
    const source_x = Array.from({ length: 32 }, (_unused, idx) =>
      shape === `duplicates`
        ? Math.floor(idx / 3)
        : shape === `nonmonotonic`
          ? Math.sin(idx) * 32
          : idx,
    )
    const source_y = source_x.map((_unused, idx) =>
      shape === `gaps` && idx % 5 < 2 ? NaN : Math.sin(idx * 7) * 100,
    )
    if (shape === `gaps`) source_x[4] = Infinity
    for (const indices of [selected, [0, 31]]) {
      const [sampled] = prepare_trajectory_scatter_series(
        [{ x: source_x, y: source_y }],
        indices.length,
      )
      expect(sampled.x).toEqual(indices.map((idx) => source_x[idx]))
      expect(sampled.raw_y).toEqual(indices.map((idx) => source_y[idx]))
      const smoothed = smooth_moving_average(source_y, 5)
      expect(sampled.y).toEqual(indices.map((idx) => smoothed[idx]))
    }
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, 1, 0, -1])(
    `rejects an invalid scatter point budget of %s`,
    (max_points) => {
      expect(() => prepare_trajectory_scatter_series([], max_points)).toThrow(
        `max_points must be finite and at least 2`,
      )
    },
  )

  it(`rejects misaligned raw values before the short-series early return`, () => {
    expect(() =>
      prepare_trajectory_scatter_series([{ x: [0, 1], y: [2, 3], raw_y: [2] }], 100),
    ).toThrow(`aligned arrays`)
  })

  it.each([
    { name: `empty trajectory`, frames: [], expected_length: 0 },
    { name: `single frame`, frames: [{ energy: -10.0 }], expected_length: 0 },
  ])(`handles edge case: $name`, ({ frames, expected_length }) => {
    const rows = create_rows(frames)
    expect(generate_plot_series(rows)).toHaveLength(expected_length)
    expect(generate_plot_series(rows, { include_all_properties: true })).toHaveLength(
      frames.length,
    )
  })

  // oxfmt-ignore
  it.each([
    { name: `constant`, key: `test_prop`, values: [10.0, 10.0, 10.0], should_include: false },
    { name: `constant kinetic energy`, key: `kinetic_energy`, values: [0, 0, 0], should_include: true },
    { name: `constant energy per atom`, key: `energy_per_atom`, values: [-9, -9, -9], should_include: true },
    { name: `normalized constant energy`, key: `Potential (Energy)`, values: [10, 10, 10], should_include: true },
    { name: `entity-spaced constant energy`, key: `Kinetic&nbsp;energy`, values: [0, 0, 0], should_include: true },
    { name: `nearly constant`, key: `test_prop`, values: [10.000001, 10.000002, 10.000001], should_include: false },
    { name: `varying`, key: `test_prop`, values: [10.0, 10.1, 10.2], should_include: true },
    {
      name: `near-constant energy (always kept)`,
      key: `energy`,
      values: [-789.391026308538, -789.391026308539, -789.39102630854],
      should_include: true,
      match: {
        visible: true,
        unit: `eV`,
        y_axis: `y`,
        label: `Energy`,
        markers: `line+points`,
      },
    },
  ])(`filters $name properties`, ({ key, values, should_include, match }) => {
    const rows = create_rows(values.map((value) => ({ [key]: value })))
    const series = generate_plot_series(rows)
    expect(series).toHaveLength(should_include ? 1 : 0)
    if (match) expect(find_series_by_label(series, key)).toMatchObject(match)
    expect(generate_plot_series(rows, { relative_energy: true }).map((srs) => srs.id))
      .toEqual(series.map((srs) => srs.id))
    const distribution = generate_plot_series(rows, { include_all_properties: true })
    expect(distribution).toHaveLength(1)
    expect(distribution[0].y).toEqual(values)
  })
})

describe(`summarize_properties`, () => {
  it(`reports mean, std, range and the least-squares drift per varying property`, () => {
    // energy falls linearly (drift = full change, std > 0), volume jitters around 100 with no
    // trend, force is constant and so not reported; `step` is an axis coordinate, not a property
    const rows = create_rows([
      { energy: -10, volume: 100, force_max: 0.5, step: 0 },
      { energy: -11, volume: 102, force_max: 0.5, step: 10 },
      { energy: -12, volume: 102, force_max: 0.5, step: 20 },
      { energy: -13, volume: 100, force_max: 0.5, step: 30 },
    ])
    const by_key = new Map(summarize_properties(rows).map((stat) => [stat.key, stat]))
    expect([...by_key.keys()].toSorted()).toEqual([`energy`, `volume`])
    expect(by_key.get(`energy`)).toMatchObject({
      n_samples: 4,
      mean: -11.5,
      min: -13,
      max: -10,
    })
    expect(by_key.get(`energy`)?.drift).toBeCloseTo(-3, 12)
    expect(by_key.get(`energy`)?.std).toBeCloseTo(Math.sqrt(5 / 3), 12)
    expect(by_key.get(`volume`)?.drift).toBeCloseTo(0, 12)
    // the drift is slope x span, so it is invariant to the x scale a caller chooses
    const in_steps = summarize_properties(rows, (row) => row.step).find(
      (stat) => stat.key === `energy`,
    )
    expect(in_steps?.drift).toBeCloseTo(-3, 12)
    // Irregular dump steps: energy falls 1 per step; the frame axis sees (0,-10) (1,-11)
    // (2,-13) (3,-19) while the step axis recovers the exact slope x span
    // oxfmt-ignore
    const irregular = create_rows([{ energy: -10 }, { energy: -11 }, { energy: -13 }, { energy: -19 }])
    for (const [idx, step] of [0, 1, 3, 9].entries()) irregular[idx].step = step
    const [by_frame, by_step] = [undefined, (row: TrajectoryMetadata) => row.step].map(
      (x_of) => summarize_properties(irregular, x_of)[0].drift,
    )
    expect(by_step).toBeCloseTo(-9, 12)
    expect(by_frame).not.toBeCloseTo(-9, 6)
  })
})

describe(`temperature aliases`, () => {
  it.each([
    [[`temperature`], `temperature`],
    [[`Temperature`], `Temperature`],
    [[`temp`], `temp`],
    [[`Temp`], `Temp`], // LAMMPS thermo column
    [[`c_temp`], `c_temp`], // LAMMPS compute
    [[`v_temp`], `v_temp`], // LAMMPS variable
    [[`T`], `T`],
    // the most specific alias wins whatever the column order
    [[`T`, `c_temp`, `Temp`, `temperature`], `temperature`],
    [[`T`, `c_temp`, `Temp`], `Temp`],
    [[`T`, `v_temp`], `v_temp`],
    // a lower-case t is a time (whose column must not shadow T's plateau), and no other key
    // merely containing an alias counts
    [[`t`], undefined],
    [[`t`, `T`], `T`],
    [[`tempo`, `c_temp_ions`, `energy`, `Tc`], undefined],
  ])(`columns %j hold the temperature under %s`, (keys, expected) => {
    // each column its own values: 1300 and 1310 offset by 100 per column
    const rows = create_rows(
      [1300, 1310].map((value) =>
        Object.fromEntries(keys.map((key, key_idx) => [key, value + 100 * key_idx])),
      ),
    )
    expect(find_temperature(rows)?.[0]).toBe(expected)
    if (!expected) return
    // the alias plots as a temperature and feeds the plateau
    expect(extract_label_and_unit(expected, trajectory_property_config)).toMatchObject({
      clean_label: `Temperature`,
      unit: `K`,
    })
    expect(plateau_estimate(rows, expected, 1)?.mean).toBe(1305 + 100 * keys.indexOf(expected))
  })
  it.each([`t`, `tempo`, `Tc`])(`%s gets no temperature label`, (key) => {
    expect(extract_label_and_unit(key, trajectory_property_config).unit).toBe(``)
  })
})

describe(`plateau_estimate`, () => {
  // T relaxes 1500 -> 1360 over 8 frames, then alternates 1350/1370 for 8 more: the last half
  // (frames 8..15 of 0..15, threshold 7.5) is exactly the plateau, mean 1360, sample std
  // sqrt(8 * 10² / 7)
  const temperatures = [1500, 1480, 1460, 1440, 1420, 1400, 1380, 1365]
  const rows = create_rows([
    ...temperatures.map((Temperature) => ({ Temperature })),
    ...Array.from({ length: 8 }, (_, idx) => ({ Temperature: idx % 2 ? 1370 : 1350 })),
  ])
  it(`averages the tail of a property, matching its key loosely`, () => {
    // pair averages are all 1360 (the alternation is anticorrelated), so blocking stays at
    // single samples: sem = std / sqrt(8)
    expect(plateau_estimate(rows, `temperature`, 0.5)).toEqual({
      mean: 1360,
      std: expect.closeTo(Math.sqrt(800 / 7), 12),
      sem: expect.closeTo(10 / Math.sqrt(7), 12),
      sem_block_size: 1,
      n_samples: 8,
      first_frame: 8,
    })
    // the whole run includes the relaxation, so the mean rises
    expect(plateau_estimate(rows, `temperature`, 1)?.mean).toBeGreaterThan(1380)
  })
  it(`skips NaN samples in the tail instead of returning NaN`, () => {
    // frames 2..5 form the tail; the two NaN (e.g. a frame the solid fraction failed on) drop
    const with_gaps = create_rows([9, 9, 1350, NaN, 1370, NaN].map((T) => ({ T })))
    expect(plateau_estimate(with_gaps, `T`, 0.6)).toMatchObject({
      mean: 1360,
      std: expect.closeTo(Math.sqrt(200), 12),
      n_samples: 2,
    })
  })
  // AR(1) series x_i = ρ x_(i-1) + sqrt(1 - ρ²) ξ_i of unit variance: its mean has the exact
  // variance [(1 + ρ)/(1 - ρ) - 2ρ(1 - ρ^N)/(N (1 - ρ)²)]/N, i.e. σ sqrt((1 + ρ)/((1 - ρ) N))
  // up to 0.5% here, and σ/sqrt(N) at ρ = 0. Measured over 200 seeds, the ratio of the blocked
  // SEM to it averages 1.00, 0.98, 0.96 with a 5-95% spread of 0.98-1.03, 0.88-1.11, 0.79-1.24
  // (blocks still slightly correlated bias it low), so the mean of 20 seeds must land within
  // 3%, 10%, 15%. The naive σ/sqrt(N) is 0.58 and 0.23 of the truth at ρ = 0.5 and 0.9.
  it.each([
    [0, 0.03, 1],
    [0.5, 0.1, 0.58],
    [0.9, 0.15, 0.23],
  ])(
    `block-averages the SEM of an AR(1) series with ρ = %s to within %s`,
    (rho, tolerance, naive_share) => {
      const n_samples = 4096
      const exact = Math.sqrt(
        ((1 + rho) / (1 - rho) -
          (2 * rho * (1 - rho ** n_samples)) / (n_samples * (1 - rho) ** 2)) /
          n_samples,
      )
      expect(exact / Math.sqrt((1 + rho) / ((1 - rho) * n_samples))).toBeCloseTo(1, 2)
      const [ratios, naive_ratios] = [[] as number[], [] as number[]]
      for (let seed = 1; seed <= 20; seed++) {
        const random = mulberry32(seed)
        const gaussian = () =>
          Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
        let value = gaussian()
        const series = Array.from({ length: n_samples }, () => {
          value = rho * value + Math.sqrt(1 - rho * rho) * gaussian()
          return { x: value }
        })
        const { sem = NaN, std = NaN } = plateau_estimate(create_rows(series), `x`, 1) ?? {}
        ratios.push(sem / exact)
        naive_ratios.push(std / Math.sqrt(n_samples) / exact)
      }
      const average = (values: number[]) =>
        values.reduce((sum, value) => sum + value, 0) / values.length
      expect(Math.abs(average(ratios) - 1)).toBeLessThan(tolerance)
      expect(Math.abs(average(naive_ratios) - naive_share)).toBeLessThan(0.02)
    },
  )
  // A ramp never decorrelates: 16 samples block down to the 4 means 1.5, 5.5, 9.5, 13.5, whose
  // sample std 4 sqrt(5/3) over sqrt(4) is the (lower bound on the) SEM. Of 8 samples, pair
  // means that raise the naive SEM by sqrt(3/2) = 1.22 stay within its error bar
  // 1 + 1/sqrt(14) = 1.27 (the plateau: single samples are read), by sqrt(7)/2 = 1.32 not
  // (pairs are read, though within the pairs' own wider bar 1 + 1/sqrt(6))
  it.each([
    [
      `a ramp at its largest blocks of at least 4`,
      [...Array(16).keys()],
      2 * Math.sqrt(5 / 3),
      4,
    ],
    [`a rise within its error bar at single samples`, [3, 2, 3, 0, 0, 0, 0, 0], 1 / 2, 1],
    [`a rise past its error bar at pairs`, [3, 1, 0, 0, 0, 0, 0, 0], 1 / 2, 2],
  ])(`reads the SEM of %s`, (_name, values, sem, sem_block_size) => {
    const sample_rows = create_rows(values.map((x) => ({ x })))
    expect(plateau_estimate(sample_rows, `x`, 1)).toMatchObject({
      sem: expect.closeTo(sem, 12),
      sem_block_size,
      n_samples: values.length,
    })
  })
  it.each([
    [`missing key`, rows, `pressure`, 0.5],
    [`one sample in the tail`, create_rows([{ T: 1 }, { T: 2 }]), `T`, 0.5],
    [
      `one finite sample in the tail`,
      create_rows([1, 2, NaN, 4].map((T) => ({ T }))),
      `T`,
      0.5,
    ],
  ])(`%s gives null`, (_name, input_rows, key, fraction) => {
    expect(plateau_estimate(input_rows, key, fraction)).toBeNull()
  })
  it.each([0, -0.1, 1.5, NaN])(`rejects tail_fraction %s`, (fraction) => {
    expect(() => plateau_estimate(rows, `temperature`, fraction)).toThrow(/tail_fraction/)
  })
})

describe(`should_hide_plot`, () => {
  const multi = COMMON_TRAJECTORIES.multi_property

  // oxfmt-ignore
  it.each([
    { name: `no series`, series: [], expected: true },
    { name: `constant series`, series: [create_series([1.0, 1.0, 1.0])], expected: true },
    { name: `varying series`, series: [create_series([1.0, 2.0, 3.0])], expected: false },
    { name: `hidden varying series`, series: [create_series([1.0, 2.0, 3.0], { visible: false })], expected: false },
    { name: `single-frame trajectory`, frames: [{ energy: -10 }], series: [create_series([1.0, 2.0, 3.0])], expected: true },
    { name: `NaN values`, series: [create_series([1.0, NaN, 1.0])], expected: true },
    { name: `Infinity values`, series: [create_series([1.0, Infinity, 1.0])], expected: true },
    { name: `all NaN values`, series: [create_series([NaN, NaN, NaN])], expected: true },
    { name: `leading NaN values`, series: [create_series([NaN, 1, 2])], expected: false },
    { name: `only one Infinity sample`, series: [create_series([NaN, Infinity, NaN])], expected: true },
    { name: `repeated Infinity samples`, series: [create_series([Infinity, Infinity, NaN])], expected: true },
    { name: `tiny variation on its own axis`, series: [create_series([1e-20, 2e-20, 3e-20])], expected: false },
    { name: `large offset on its own axis`, series: [create_series([-1e6, -1e6 + 1, -1e6])], expected: false },
    { name: `energy offsets dwarf variations`, series: [create_series([-1_750_000, -1_749_999, -1_750_001]), create_series([9500, 9501, 9499])], expected: true },
    { name: `meaningful second axis`, series: [create_series([-1e6, -1e6, -1e6]), create_series([4, 4.1, 4.2], { y_axis: `y2` })], expected: false },
    { name: `hidden offsets do not flatten visible curves`, series: [create_series([-1e6, -1e6, -1e6], { visible: false }), create_series([4, 4.1, 4.2])], expected: false },
    { name: `invalid x values cannot show variation`, series: [{ ...create_series([1, 2, 3]), x: [NaN, 1, Infinity] }], expected: true },
    { name: `flat second axis`, series: [create_series([1, 1]), create_series([2, 2], { y_axis: `y2` })], expected: true },
    { name: `logarithmic variation`, series: [create_series([1e-8, 1e-6, 1e-4], { axis_group: `eV (SCF)` }), create_series([1, 1, 1], { axis_group: `eV (SCF)` })], expected: false },
  ])(`$name → hide=$expected`, ({ frames = multi, series, expected }) => {
    expect(should_hide_plot(frames.length, series)).toBe(expected)
  })

  it.each([0, 0.004, 0.005, 0.006])(
    `compares a %s axis fraction independently of units and series order`,
    (fraction) => {
      for (const scale of [1e-12, 1, 1e12]) {
        const series = [create_series([0, fraction * scale]), create_series([scale, scale])]
        expect(should_hide_plot(2, series)).toBe(fraction < 0.005)
        expect(should_hide_plot(2, series.toReversed())).toBe(fraction < 0.005)
      }
    },
  )

  it(`keeps energy changes visible after removing each series' initial offset`, () => {
    const rows = create_rows(
      [0, 1, 2].map((idx) => ({
        energy: -1_750_000 + idx,
        kinetic_energy: 9500 + idx,
        total_energy: -1_740_500 + 2 * idx,
      })),
    )
    expect(should_hide_plot(3, generate_plot_series(rows))).toBe(true)
    expect(should_hide_plot(3, generate_plot_series(rows, { relative_energy: true }))).toBe(
      false,
    )
  })
})

describe(`generate_axis_labels`, () => {
  it(`excludes hidden series and labels each axis`, () => {
    expect(
      generate_axis_labels([
        create_series([1, 2], { label: `Visible`, unit: `eV` }),
        create_series([3, 4], { visible: false, label: `Hidden`, unit: `eV` }),
        create_series([5, 6], { label: `Another`, unit: `Å`, y_axis: `y2` }),
      ]),
    ).toEqual({ y: `Visible (eV)`, y2: `Another (Å)` })
    expect(
      generate_axis_labels([create_series([1, 2], { label: `Dimensionless`, unit: `` })]),
    ).toEqual({ y: `Dimensionless`, y2: `Value` })
  })
})

describe(`generate_axis_scale_types`, () => {
  const all_linear = { y: `linear`, y2: `linear` }
  // oxfmt-ignore
  it.each([
    { name: `positive non-SCF series spanning >=3 decades stays linear`,
      series: [create_series([1e-6, 1e-4, 1e-2, 1])], expected: all_linear },
    { name: `positive SCF axis group spanning >=3 decades goes log`,
      series: [create_series([1e-6, 1e-4, 1e-2, 1], { label: `SCF`, unit: `eV`, axis_group: `eV (SCF)` })],
      expected: { y: `log`, y2: `linear` } },
    { name: `per-axis decision: linear energy on y, log residual on y2`, series: [
      create_series([-10, -11, -12], { label: `Energy`, unit: `eV` }),
      create_series([1, 1e-3, 1e-7], { label: `Residual`, unit: `eV`, y_axis: `y2`, axis_group: `eV (SCF)` }),
    ], expected: { y: `linear`, y2: `log` } },
  ])(`$name`, ({ series, expected }) => {
    expect(generate_axis_scale_types(series)).toEqual(expected)
  })
})

describe(`generate_axis_ranges`, () => {
  // A fraction's axis shows 0-1 whatever its data spans (0.36-0.5 auto-ranged in the demo); an
  // axis it shares with an unranged series (a unitless score), or without it, stays auto
  const rows = create_rows([
    { temperature: 1480, solid_fraction: 0.5, order_score: 3 },
    { temperature: 1400, solid_fraction: 0.42, order_score: 2 },
    { temperature: 1360, solid_fraction: 0.36, order_score: 1 },
  ])
  it.each([
    [[`temperature`, `solid_fraction`], { y: [0, 1], y2: undefined }],
    [[`solid_fraction`], { y: [0, 1], y2: undefined }],
    [[`temperature`], { y: undefined, y2: undefined }],
    [[`solid_fraction`, `order_score`], { y: undefined, y2: undefined }],
  ])(`visible %j: ranges %j`, (visible, expected) => {
    const series = with_visible_properties(generate_plot_series(rows), visible)
    expect(generate_axis_ranges(series)).toEqual(expected)
  })
})

describe(`SCF convergence series axis grouping and log scale`, () => {
  // vaspout.h5 single-point SCF pseudo-frames: energy plus residuals spanning many decades
  const scf_frames = [
    { energy: -10.1, scf_energy_delta: 2.5, scf_rms: 0.9, scf_charge_rms: 0.5 },
    { energy: -10.6, scf_energy_delta: 5e-2, scf_rms: 1e-2, scf_charge_rms: 8e-3 },
    { energy: -10.62, scf_energy_delta: 3e-4, scf_rms: 2e-4, scf_charge_rms: 9e-5 },
    { energy: -10.6201, scf_energy_delta: 8e-7, scf_rms: 4e-7, scf_charge_rms: 2e-7 },
  ]

  it(`puts scf_energy_delta on its own log-scaled axis next to linear energy`, () => {
    const series = generate_plot_series(create_rows(scf_frames))

    const energy_series = series.find((srs) => srs.label === `Energy`)
    const delta_series = series.find((srs) => srs.label?.includes(`ΔE`))
    expect(energy_series?.visible).toBe(true)
    expect(energy_series?.y_axis).toBe(`y`)
    expect(delta_series?.visible).toBe(true)
    expect(delta_series?.y_axis).toBe(`y2`)
    // axis_group separates it from the eV energy group while unit stays displayable
    expect(delta_series?.unit).toBe(`eV`)
    expect(delta_series?.axis_group).toBe(`eV (SCF)`)
  })

  it(`keeps energy + force on the axes for relax trajectories (scf delta hidden)`, () => {
    const relax_frames = [
      { energy: -20.0, force_max: 1.2, scf_energy_delta: 1e-1 },
      { energy: -20.5, force_max: 0.6, scf_energy_delta: 1e-3 },
      { energy: -20.7, force_max: 0.1, scf_energy_delta: 1e-6 },
    ]
    const series = generate_plot_series(create_rows(relax_frames))

    expect(series.find((srs) => srs.label === `Energy`)?.visible).toBe(true)
    expect(series.find((srs) => srs.label?.includes(`F`))?.visible).toBe(true)
    expect(series.find((srs) => srs.label?.includes(`ΔE`))?.visible).toBe(false)
    expect(generate_axis_scale_types(series)).toEqual({ y: `linear`, y2: `linear` })
  })
})

// A LAMMPS dump written every 500 steps records steps 0, 500, 1000 …, so plotting against
// the frame index while labelling the axis "Step" misstates the x axis by a factor of 500.
describe(`x axis quantity`, () => {
  const strided_rows = (): TrajectoryMetadata[] =>
    [0, 500, 1000, 1500].map((step, frame_number) => ({
      frame_number,
      step,
      properties: {
        energy: -10 - frame_number,
        force_max: frame_number + 0.1,
        ...(frame_number % 2 && { volume: 100 + frame_number }),
      },
    }))

  // oxfmt-ignore
  it.each([
    { steps: [0, 1, 2, 3], time_step: undefined, time_unit: undefined, expected: [`frame`] },
    { steps: [0, 1, 2, 3], time_step: 2, time_unit: `fs`, expected: [`frame`, `time`] },
    { steps: [0, 500, 1000, 1500], time_step: 2, time_unit: undefined, expected: [`frame`, `step`] },
    { steps: [0, 500, 1000, 1500], time_step: 2, time_unit: `fs`, expected: [`frame`, `step`, `time`] },
    // non-monotonic steps cannot be interpolated in either direction
    { steps: [0, 500, 200, 1500], time_step: 2, time_unit: `fs`, expected: [`frame`] },
    { steps: [7], time_step: 2, time_unit: `fs`, expected: [`frame`] },
  ])(
    `offers $expected for steps $steps with time_step $time_step`,
    ({ steps, time_step, time_unit, expected }) => {
      const samples = { frame_numbers: steps.map((_step, idx) => idx), steps }
      expect(available_x_quantities(samples, time_step, time_unit)).toEqual(expected)
    },
  )

  // oxfmt-ignore
  it.each([
    { quantity: `frame` as const, expected_x: [1, 2, 3, 4], label: `Frame`, unit: `` },
    { quantity: `step` as const, expected_x: [0, 500, 1000, 1500], label: `Step`, unit: `` },
    { quantity: `time` as const, expected_x: [0, 1000, 2000, 3000], label: `Time`, unit: `fs` },
  ])(`plots $quantity on the x axis`, ({ quantity, expected_x, label, unit }) => {
    const rows = strided_rows()
    const samples = get_frame_step_samples(rows)
    const x_map = build_x_map(samples, quantity, { time_step: 2, time_unit: `fs` })

    expect(x_map.label).toBe(label)
    expect(x_map.unit).toBe(unit)
    const series = generate_plot_series(rows, { x_map })
    const energy = find_series_by_label(series, `energy`)
    expect(energy?.x).toEqual(expected_x)
    // 1-based frame numbers are also the default axis without an x_map
    if (quantity === `frame`)
      expect(find_series_by_label(generate_plot_series(rows), `energy`)?.x).toEqual(expected_x)
    expect(series.find((srs) => srs.id === `force_max`)?.x).toBe(energy?.x)
    expect(series.find((srs) => srs.id === `volume`)?.x).toEqual([
      expected_x[1],
      expected_x[3],
    ])
    const changed_axis = generate_plot_series(rows, {
      x_map: { ...x_map, to_x: (frame) => x_map.to_x(frame) * 3 },
    })
    expect(find_series_by_label(changed_axis, `energy`)?.x).toEqual(
      expected_x.map((value) => value * 3),
    )
  })

  it(`falls back to frame numbering when the data cannot support the request`, () => {
    const samples = { frame_numbers: [0, 1, 2], steps: [0, 1, 2] }
    // no timestep recorded, and steps that merely repeat the frame index add nothing
    const x_map = build_x_map(samples, `time`, {})
    expect(x_map.quantity).toBe(`frame`)
    // numbered from 1 like the step input; to_frame hands back the 0-based index
    expect([0, 2].map(x_map.to_x)).toEqual([1, 3])
    expect([1, 3, 99].map(x_map.to_frame)).toEqual([0, 2, 2])
    // with no samples to grid on, frame numbers still count from 1
    const empty_map = build_x_map({ frame_numbers: [], steps: [] }, `frame`)
    expect([empty_map.to_x(0), empty_map.to_frame(1), empty_map.to_frame(3.4)]).toEqual([
      1, 0, 2,
    ])
  })

  // Plot skimming feeds the hovered x back in to pick a frame, so to_frame must invert
  // to_x exactly at sampled points and land on the nearest frame in between
  it.each([`frame`, `step`, `time`] as const)(
    `round-trips %s x values to frames`,
    (quantity) => {
      const samples = get_frame_step_samples(strided_rows())
      const x_map = build_x_map(samples, quantity, { time_step: 2, time_unit: `fs` })

      for (const frame_idx of [0, 1, 2, 3]) {
        expect(x_map.to_frame(x_map.to_x(frame_idx))).toBe(frame_idx)
      }
      // a value between two frames snaps to the closer one
      const midpoint = (x_map.to_x(1) + x_map.to_x(2)) / 2
      expect(x_map.to_frame(midpoint)).toBe(2)
      // out-of-range values clamp instead of indexing past the ends
      expect(x_map.to_frame(x_map.to_x(0) - 1e6)).toBe(0)
      expect(x_map.to_frame(x_map.to_x(3) + 1e6)).toBe(3)
    },
  )

  // An indexed trajectory only records steps at sampled frames, so intermediate frames
  // have to be interpolated rather than dropped
  it(`interpolates steps between sampled frames of an indexed trajectory`, () => {
    // A midpoint on a sparse frame grid must round up just as on a dense one.
    const frames = build_x_map({ frame_numbers: [0, 11], steps: [0, 1100] }, `frame`)
    expect(frames.to_frame(8.5)).toBe(8)
    const rows = [0, 10, 20].map((frame_number) => ({
      frame_number,
      step: frame_number * 100,
      properties: { energy: -10 - frame_number },
    }))
    const x_map = build_x_map(get_frame_step_samples(rows), `step`, {})
    expect([0, 5, 15].map(x_map.to_x)).toEqual([0, 500, 1500])
    expect([500, 1500].map(x_map.to_frame)).toEqual([5, 15])
    const series = generate_plot_series(rows, { x_map })
    expect(find_series_by_label(series, `energy`)?.x).toEqual([0, 1000, 2000])
  })

  it.each([
    { frame_numbers: [0, 1, 2], steps: [0, 500, 1000], time_step: 2, expected: 1000 },
    { frame_numbers: [0, 1, 2], steps: [0, 500, 1000], time_step: undefined, expected: null },
    { frame_numbers: [0, 1], steps: [0, 500], time_step: Number.MAX_VALUE, expected: null },
    // Indexed: a step recorded only every 10th frame spans 10 frames, so the per-frame dt
    // is a tenth of the per-sample one. Reading steps alone reports 1000 here.
    { frame_numbers: [0, 10, 20], steps: [0, 500, 1000], time_step: 2, expected: 100 },
    // Sampling that thins out mid-file: the step/frame ratio still holds, so dt survives
    { frame_numbers: [0, 10, 30], steps: [0, 500, 1500], time_step: 2, expected: 100 },
    // Same frame spacing but a step delta that jumps: genuinely non-uniform
    { frame_numbers: [0, 10, 20], steps: [0, 500, 1500], time_step: 2, expected: null },
  ])(
    `derives frame timestep $expected from steps $steps at frames $frame_numbers`,
    ({ frame_numbers, steps, time_step, expected }) => {
      expect(get_frame_time_step({ frame_numbers, steps }, time_step)).toBe(expected)
    },
  )
})
