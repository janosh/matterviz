import FermiSlice from '#lib/fermi-surface/FermiSlice.svelte'
import * as compute_module from '#lib/fermi-surface/compute.ts'
import type {
  FermiSliceData,
  FermiSurfaceData,
  SpinChannel,
} from '#lib/fermi-surface/types.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import { createRawSnippet, mount, tick } from 'svelte'
import { describe, expect, test, vi } from 'vite-plus/test'
import { bind_props, doc_query, mount_sized } from '../setup.ts'
import { make_band_grid, make_band_grid_data } from './band-grid.ts'
import {
  BOX_TRI_FACES,
  BOX_VERTICES,
  make_fermi_isosurface,
  make_fermi_surface,
} from '../test-fixtures.ts'

// Box-shaped Fermi surface data with one sheet per band (and spin, when given)
const create_mock_fermi_data = (
  band_indices: number[] = [0, 1],
  spins: SpinChannel[] = [],
): FermiSurfaceData =>
  make_fermi_surface(
    band_indices.map((band_index, idx) =>
      make_fermi_isosurface(BOX_VERTICES, BOX_TRI_FACES, {
        band_index,
        spin: spins[idx] ?? null,
      }),
    ),
  )

describe(`FermiSlice`, () => {
  // oxfmt-ignore
  test.each([
    // one band sliced into two isolines: their shared legend_id folds them into one row
    [`omitted defaults to visible for one band`, [0, 0], undefined, [`Band 1`], []],
    [`false hides three bands`, [0, 1, 2], false, [], []],
    // a spin-polarized band slices into one sheet per spin, each its own legend row
    [`spin sheets of one band get a row each`, [0, 0], true, [`Band 1 ↑`, `Band 1 ↓`], [`up`, `down`]],
  ] as const)(`legend visibility: %s`, async (_desc, bands, show_legend, expected, spins) => {
    const plot = await mount_sized(
      FermiSlice,
      { fermi_data: create_mock_fermi_data([...bands], [...spins]), show_legend, distance: 0.05 },
      { selector: `.fermi-slice` },
    )
    await tick()
    // each box slices into one drawn isoline, so [0, 0] really draws band 1 twice
    expect(plot.querySelectorAll(`g[data-series-id^="iso-"]`)).toHaveLength(bands.length)
    const items = [...plot.querySelectorAll(`.legend-item`)]
    expect(items.map((item) => item.textContent?.trim())).toStrictEqual(expected)
    // spin-down rows are dashed as in Bands, so a band's two rows tell apart
    const dashes = items.map((item) =>
      item.querySelector(`line`)?.getAttribute(`stroke-dasharray`),
    )
    expect(dashes).toStrictEqual(expected.map((label) => (label.endsWith(`↓`) ? `4,2` : `none`)))
  })

  test(`on_error callback when compute_fermi_slice throws`, async () => {
    const mock_error = vi.fn()
    const fermi_data = create_mock_fermi_data([0])
    fermi_data.k_lattice = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ] // degenerate
    mount(FermiSlice, {
      target: document.body,
      props: { fermi_data, miller_indices: [1, 0, 0], on_error: mock_error },
    })
    await tick()
    // the compute error is forwarded once, as an Error naming the actual problem
    expect(mock_error).toHaveBeenCalledExactlyOnceWith(expect.any(Error))
    expect(mock_error.mock.calls[0][0].message).toMatch(/Degenerate plane normal/)
  })

  test(`passes class/style to the wrapper and slice_data to children`, async () => {
    type SnippetData = { slice_data: FermiSliceData | null }
    let received: SnippetData | undefined
    const children_snippet = createRawSnippet<[SnippetData]>((data) => {
      received = data()
      return { render: () => `<div class="children-rendered"></div>` }
    })

    mount(FermiSlice, {
      target: document.body,
      props: { children: children_snippet, class: `custom-class`, style: `background: red;` },
    })
    await tick()
    const wrapper = doc_query(`.fermi-slice`)
    expect(wrapper.classList.contains(`custom-class`)).toBe(true)
    expect(wrapper.getAttribute(`style`)).toContain(`background: red`)

    expect(document.querySelector(`.children-rendered`)).not.toBeNull()
    expect(received?.slice_data).toBeNull() // null when no fermi_data
    // the export button is the slice's only chrome
    const toggles = [...wrapper.querySelectorAll(`.header-controls .pane-toggle`)]
    expect(toggles.map((toggle) => toggle.getAttribute(`aria-label`))).toStrictEqual([
      `Export`,
    ])
  })

  // Labels follow the in-plane directions: a (010) slice's vertical axis runs along −kz
  const oblique: Matrix3x3 = [
    [Math.sqrt(3) / 2, -0.5, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]
  test.each<[Vec3, Matrix3x3 | undefined, string[]]>([
    [[0, 0, 1], undefined, [`kₓ`, `kᵧ`]],
    [[0, 1, 0], undefined, [`kₓ`, `−kz`]],
    [[1, 0, 0], oblique, [`k₁ ∥ [0.5, 0.87, 0]`, `kz`]],
  ])(`labels the %j slice axes by direction`, async (miller_indices, k_lattice, labels) => {
    const fermi_data = { ...create_mock_fermi_data([0]), ...(k_lattice && { k_lattice }) }
    const props = { fermi_data, miller_indices, distance: 0.05 }
    const plot = await mount_sized(FermiSlice, props, { selector: `.fermi-slice` })
    await tick()
    for (const label of labels) expect(plot.textContent).toContain(label)
  })
})

describe(`FermiSlice linked views`, () => {
  // `bound` props are two-way bound (see bind_props)
  const mount_slice = async (props: Record<string, unknown>, bound = {}) => {
    const plot = await mount_sized(
      FermiSlice,
      bind_props({ fermi_data: create_mock_fermi_data([0]), distance: 0.05, ...props }, bound),
      { selector: `.fermi-slice` },
    )
    await tick()
    return plot
  }

  // A k-point from the 3D viewer projects onto the (001) plane at z = 0.05: filled on the plane,
  // a dashed ring with its offset in the title when off it
  test.each([
    { marker: [0.2, -0.1, 0.05] as Vec3, on_plane: true, title: /On the slice plane/ },
    { marker: [0.2, -0.1, 0.45] as Vec3, on_plane: false, title: /0\.4 Å⁻¹ off/ },
  ])(`marks $marker (on plane: $on_plane)`, async ({ marker, on_plane, title }) => {
    const circle = (await mount_slice({ marker })).querySelector(`circle.fermi-marker`)
    expect(circle?.classList.contains(`on_plane`)).toBe(on_plane)
    expect(circle?.textContent).toMatch(title)
  })

  // selected_bands hides the other bands' contours (the 3D viewer's band toggles); the cursor
  // maps back to the Cartesian k on the plane (normal·k = distance)
  test(`filters contours by selected_bands and binds hovered_k on the plane`, async () => {
    const props: { hovered_k: Vec3 | null } = { hovered_k: null }
    const fermi_data = create_mock_fermi_data([0, 1, 2])
    const plot = await mount_slice({ fermi_data, selected_bands: [1] }, props)
    const drawn = [...plot.querySelectorAll(`g[data-series-id^="iso-"]`)]
    expect(drawn.map((group) => group.getAttribute(`data-series-id`))).toStrictEqual([
      `iso-1-0`,
    ])
    const rect = plot.querySelector(`rect[role="presentation"]`)
    rect?.dispatchEvent(
      new PointerEvent(`pointermove`, { clientX: 120, clientY: 90, bubbles: true }),
    )
    expect(props.hovered_k?.[2]).toBeCloseTo(0.05, 12)
    rect?.dispatchEvent(new PointerEvent(`pointerleave`))
    expect(props.hovered_k).toBeNull()
  })

  test(`samples band energies once for every shading, band and color choice`, async () => {
    const sampled = vi.spyOn(compute_module, `sample_slice_energies`)
    const shaded = vi.spyOn(compute_module, `slice_shading_rgba`)
    const grid = make_band_grid([3, 3, 3], (idx_x, idx_y) => idx_x + idx_y - 1.5)
    const state = $state({
      band_data: make_band_grid_data([[grid, grid]]),
      shading: `none`,
      selected_bands: undefined as number[] | undefined,
      band_colors: [`#ff0000`, `#00ff00`],
      mu: 0,
    })
    await mount_slice({ fermi_data: create_mock_fermi_data([0, 1]) }, state)
    expect(sampled).not.toHaveBeenCalled()
    const changes = [
      { shading: `energy` },
      { shading: `occupied` },
      { selected_bands: [1] },
      { selected_bands: undefined },
      { band_colors: [`#0000ff`, `#ffff00`] },
      { shading: `none` },
      { shading: `pockets` },
    ]
    for (const change of changes) {
      Object.assign(state, change)
      await tick()
    }
    expect(sampled).toHaveBeenCalledOnce()
    // a hidden band comes back: filtering must not drop it from the sampled map
    expect(shaded.mock.calls.map(([energy_map]) => energy_map.layers.length)).toStrictEqual([
      2, 2, 1, 2, 2, 2,
    ])
    state.mu = 0.5
    await tick()
    expect(sampled).toHaveBeenCalledTimes(2)
  })
})
