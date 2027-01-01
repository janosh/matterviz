import type { TrajectorySpectroscopyResult } from '#lib/spectral/index.ts'
import TrajectorySpectroscopyPane from '#lib/spectral/TrajectorySpectroscopyPane.svelte'
import TrajectorySpectrumPlot from '#lib/spectral/TrajectorySpectrumPlot.svelte'
import { trajectory_from_frames } from '#lib/trajectory/runs/memory.ts'
import { tick, type ComponentProps } from 'svelte'
import { describe, expect, it, vi } from 'vite-plus/test'
import { export_via_pane, mount_in_test, query, set_select } from '../setup.ts'
import { IDENTITY_MATRIX3, make_crystal } from '../test-fixtures.ts'

const curve = {
  frequencies: [0, 1, 2, 3, 4],
  power: [0, 1, 0, 0.5, 0],
  normalized_power: [0, 1, 0, 0.5, 0],
  frequency_unit: `THz` as const,
  sample_interval: 1,
  frequency_spacing: 1,
  rayleigh_resolution: 0.125,
  nyquist: 4,
}
const result = (responses = true): TrajectorySpectroscopyResult => ({
  vdos: curve,
  ir: responses ? { ...curve } : null,
  raman: responses
    ? {
        isotropic: { ...curve },
        anisotropic: { ...curve },
        vv: { ...curve },
        vh: { ...curve },
        unpolarized: { ...curve },
        selected_channel: `unpolarized`,
      }
    : null,
  peaks: [
    {
      frequency: 1,
      ir_activity: responses ? `active` : `unknown`,
      raman_activity: responses ? `active` : `unknown`,
      ir_score: responses ? 1 : null,
      raman_score: responses ? 1 : null,
      vdos_prominence: 1,
      ir_prominence: responses ? 1 : 0,
      raman_prominence: responses ? 1 : 0,
      potentially_mixed: false,
      // oxfmt-ignore
      displacement: [[[1, 0], [0, 1], [0, 0]]],
    },
  ],
  frequency_unit: `THz`,
  preprocessing: `raw`,
  velocity_source: `stored`,
  reference_positions: [[0, 0, 0]],
  elements: [`H`],
  masses: [1],
  pbc: [false, false, false],
  reference_lattice: null,
  metadata: {},
})

// the plot at a fixed 240px height, so both panels get room to lay out
const render_plot = (
  spectrum: TrajectorySpectroscopyResult,
  props: Partial<ComponentProps<typeof TrajectorySpectrumPlot>> = {},
) =>
  mount_in_test(TrajectorySpectrumPlot, { result: spectrum, style: `height: 240px`, ...props })

const labeled_select = (root: HTMLElement, label: string): HTMLSelectElement => {
  const select = Array.from(root.querySelectorAll(`select`)).find((element) =>
    element.parentElement?.textContent?.includes(label),
  )
  if (!select) throw new Error(`missing select labeled ${label}`)
  return select
}

describe(`TrajectorySpectrumPlot`, () => {
  const peak_markers = `g[data-series-id="detected-peaks"] path.marker`
  it(`renders synchronized IR/VDOS and Raman/VDOS panels`, async () => {
    const target = render_plot(result())
    await tick()
    const spectrum_plots = query(target, `.trajectory-spectrum-plots`)
    expect(spectrum_plots.style.height).toBe(`240px`)
    expect(target.querySelectorAll(`.scatter`)).toHaveLength(2)
    expect(target.textContent).toContain(`Relative IR intensity`)
    expect(target.textContent).toContain(`Raman unpolarized`)
    expect(target.textContent).toContain(`Mass-weighted VDOS`)
    await vi.waitFor(() => {
      const legend_y = target.querySelector<HTMLElement>(`.legend`)?.dataset.decorationY
      expect(Number(legend_y)).toBeGreaterThanOrEqual(72)
    })
  })

  // export props govern the panels and the grid exporting them all
  it.each([
    [undefined, true],
    [[], false],
  ] as const)(`export_formats=%j offers export: %s`, async (export_formats, offered) => {
    const target = render_plot(result(), { export_formats })
    await tick()
    const toggles = Array.from(target.querySelectorAll(`button.export-toggle`), (toggle) =>
      toggle.getAttribute(`aria-label`),
    )
    expect(toggles).toStrictEqual(offered ? [`Export`, `Export`, `Export all panels`] : [])
  })

  // the grid's pane exports the curves of all panels as one table, named as in the legends
  it.each([
    [true, [`Relative IR intensity`, `Raman unpolarized`, `Mass-weighted VDOS`]],
    [false, [`Mass-weighted VDOS`]],
  ] as const)(`all panels (responses: %s) export curves %j`, async (responses, curves) => {
    const rows = curves.flatMap((label) =>
      curve.frequencies.map((frequency, idx) => ({
        curve: label,
        frequency,
        frequency_unit: `THz`,
        normalized_power: curve.normalized_power[idx],
      })),
    )
    for (const format of [`JSON`, `CSV`] as const) {
      document.body.innerHTML = ``
      const on_export = vi.fn()
      const target = render_plot(result(responses), { on_export })
      await tick()
      const grid_toggle = query(target, `button.export-toggle[aria-label="Export all panels"]`)
      const { offered, filename, data } = await export_via_pane(
        on_export,
        format,
        grid_toggle.parentElement ?? target,
      )
      expect(offered).toStrictEqual([`PNG`, `WebP`, `JPEG`, `SVG`, `CSV`, `JSON`])
      expect(filename).toBe(`facet-grid.${format.toLowerCase()}`)
      if (format === `JSON`) expect(JSON.parse(String(data))).toStrictEqual(rows)
      else {
        expect(String(data).split(`\n`)).toStrictEqual([
          `curve,frequency,frequency_unit,normalized_power`,
          ...rows.map((row) => Object.values(row).join(`,`)),
        ])
      }
    }
  })

  it(`labels velocity-only output as vibrational rather than IR`, async () => {
    const target = mount_in_test(TrajectorySpectrumPlot, { result: result(false) })
    await tick()
    expect(target.querySelectorAll(`.scatter`)).toHaveLength(1)
    expect(target.querySelector(`.fullscreen-button`)).toBeNull()
    expect(target.textContent).toContain(`Vibrational spectrum; IR/Raman activity unavailable`)
    expect(target.textContent).not.toContain(`Relative IR intensity`)

    const plot_only_target = render_plot(result(false), { show_summary: false })
    await tick()
    expect(plot_only_target.textContent).not.toContain(
      `Vibrational spectrum; IR/Raman activity unavailable`,
    )
  })

  it(`does not project VDOS peaks beyond a response curve's Nyquist range`, async () => {
    const truncated_response = result()
    truncated_response.ir = {
      ...curve,
      frequencies: [0, 1, 2],
      power: [0, 1, 0],
      normalized_power: [0, 1, 0],
      nyquist: 2,
    }
    // the out-of-range mode comes first, so the one drawn is point 0 but peak 1
    truncated_response.peaks.unshift({ ...truncated_response.peaks[0], frequency: 3 })
    const target = render_plot(truncated_response)
    await tick()
    const ir_plot = target.querySelectorAll(`.scatter`)[0]
    expect(ir_plot.querySelectorAll(peak_markers)).toHaveLength(1)
    // a click selects it by its index among all modes, which marks it in every panel
    const selected = () =>
      Array.from(target.querySelectorAll(peak_markers), (marker) =>
        marker.getAttribute(`fill`)?.includes(`#d62728`),
      )
    expect(selected()).toStrictEqual([false, false, false])
    ir_plot
      .querySelector(peak_markers)
      ?.dispatchEvent(new MouseEvent(`click`, { bubbles: true }))
    await tick()
    expect(selected()).toStrictEqual([true, false, true])
  })

  it(`crops insignificant high-frequency tails while retaining an explicit range`, async () => {
    const long_tail_result = result(false)
    const long_tail_curve = {
      ...curve,
      frequencies: [0, 1000, 2000, 3000, 4000, 5000, 70_000],
      power: [0, 0.9, 1, 0.2, 0, 0.001, 0.0001],
      normalized_power: [0, 0.9, 1, 0.2, 0, 0.001, 0.0001],
      frequency_unit: `cm^-1` as const,
      frequency_spacing: 1000,
      rayleigh_resolution: 100,
      nyquist: 70_000,
    }
    long_tail_result.vdos = long_tail_curve
    long_tail_result.frequency_unit = `cm^-1`
    long_tail_result.peaks[0] = { ...long_tail_result.peaks[0], frequency: 2000 }
    long_tail_result.peaks.push({ ...long_tail_result.peaks[0], frequency: 70_000 })

    const cropped_target = render_plot(long_tail_result)
    await tick()
    const cropped_plot = cropped_target.querySelector(`.scatter`)
    expect(cropped_plot?.querySelector(`.x-axis .axis-label`)?.textContent).toContain(
      `Frequency (cm−1)`,
    )
    expect(cropped_plot?.querySelectorAll(peak_markers)).toHaveLength(1)

    const full_range = render_plot(long_tail_result, { frequency_range: [0, 70_000] })
    await tick()
    expect(full_range.querySelectorAll(peak_markers)).toHaveLength(2)
  })

  it(`pads a response by its own spectral resolution`, async () => {
    const divergent = result()
    divergent.vdos = {
      ...curve,
      normalized_power: [0, 0, 0, 0, 0],
      rayleigh_resolution: 0.125,
    }
    divergent.ir = { ...curve, normalized_power: [0, 0, 1, 0, 0], rayleigh_resolution: 1 }
    divergent.raman = null
    divergent.peaks = [{ ...divergent.peaks[0], frequency: 2 }]
    const target = render_plot(divergent)
    await tick()
    const x_tick_values = [...target.querySelectorAll(`.x-axis .tick text`)].map(
      (tick_element) => tick_element.textContent,
    )
    expect(x_tick_values).toContain(`1`)
    expect(x_tick_values).toContain(`3`)
  })
})

it(`pane discovers frame-metadata response signals and treats a non-periodic cell as gas`, async () => {
  const run = trajectory_from_frames(
    Array.from({ length: 4 }, (_unused, frame_idx) => ({
      step: frame_idx,
      structure: make_crystal(
        10,
        [
          {
            element: `H`,
            abc: [0, 0, 0],
            label: `H1`,
            properties: { velocity: [0, 0, 0], mass: 1 },
          },
        ],
        { pbc: [false, false, false] },
      ),
      metadata: {
        dipole: [frame_idx, 0, 0],
        polarization: [0, frame_idx, 0],
        polarizability: IDENTITY_MATRIX3,
      },
    })),
  )
  const pane_props = $state({
    run,
    pane_open: true,
    result: undefined as TrajectorySpectroscopyResult | undefined,
  })
  const target = mount_in_test(TrajectorySpectroscopyPane, pane_props)
  await tick()
  for (const key of [`dipole`, `polarization`, `polarizability`]) {
    expect(target.textContent).toContain(key)
  }
  expect(labeled_select(target, `Preprocessing`).value).toBe(`body_fixed`)
  const ir_select = labeled_select(target, `IR response`)
  const kind_select = labeled_select(target, `IR signal type`)
  expect(ir_select.value).toBe(`dipole`)
  expect(kind_select.value).toBe(`dipole`)
  set_select(ir_select, `polarization`)
  expect(ir_select.value).toBe(`polarization`)
  expect(kind_select.value).toBe(`polarization`)
  set_select(kind_select, `dipole`)
  expect(ir_select.value).toBe(`polarization`)
  expect(kind_select.value).toBe(`dipole`)
  pane_props.result = result()
  await tick()

  const inline_props = $state({
    run,
    pane_open: true,
    inline: true,
    result: undefined as TrajectorySpectroscopyResult | undefined,
  })
  const inline_target = mount_in_test(TrajectorySpectroscopyPane, inline_props)
  await tick()
  await vi.waitFor(() => expect(inline_props.result).toBeDefined())
  expect(inline_target.querySelector(`.spectroscopy-analysis-controls-toggle`)).toBeNull()
  const settings_headings = () =>
    [...inline_target.querySelectorAll(`h4`)].filter(
      (heading) => heading.textContent === `Spectroscopy analysis settings`,
    )
  // the settings live in the plot's controls pane, which mounts them on first open
  expect(settings_headings()).toHaveLength(0)
  expect(inline_target.querySelectorAll(`.spectroscopy-details-toggle`)).toHaveLength(1)
  const settings_pane = inline_target.querySelector(`.plot-controls-pane`)
  expect(settings_pane?.classList).not.toContain(`pane-open`)
  query<HTMLButtonElement>(inline_target, `.plot-controls-toggle`).click()
  await tick()
  expect(settings_pane?.classList).toContain(`pane-open`)
  expect(settings_headings()).toHaveLength(1)
  // Spectroscopy settings must sit above PlotControls' own Display section. Poll rather than
  // read the pane text once: under load the section headings were observed to fill in after
  // the tick that opened the pane.
  await vi.waitFor(() => {
    const settings_text = settings_pane?.textContent ?? ``
    const settings_idx = settings_text.indexOf(`Spectroscopy analysis settings`)
    const display_idx = settings_text.indexOf(`Display`)
    expect(settings_idx).toBeGreaterThanOrEqual(0)
    expect(display_idx).toBeGreaterThanOrEqual(0)
    expect(settings_idx).toBeLessThan(display_idx)
  })
  expect(labeled_select(inline_target, `Preprocessing`).value).toBe(`body_fixed`)
  query<HTMLButtonElement>(inline_target, `.spectroscopy-details-toggle`).click()
  await tick()
  expect(inline_target.querySelector(`.spectroscopy-details-pane`)?.textContent).toContain(
    `VDOS is derived from atomic velocities`,
  )
  const inline_spectrum_plots = query(inline_target, `.trajectory-spectrum-plots`)
  expect(inline_spectrum_plots.style.height).toBe(`100%`)
  expect(inline_target.querySelector<HTMLElement>(`.facet-grid`)?.style.height).toBe(`100%`)
  expect(inline_target.querySelector(`.trajectory`)).toBeNull()
})
