import { get_d3_interpolator } from '#lib/colors/index.ts'
import VolumeSlice from '#lib/isosurface/VolumeSlice.svelte'
import VolumeSliceView from '#lib/isosurface/VolumeSliceView.svelte'
import * as slice_module from '#lib/isosurface/slice.ts'
import type { VolumeSliceSettings } from '#lib/isosurface/slice-settings.ts'
import type { SliceProvider, SliceRequest, SliceResult } from '#lib/isosurface/slice.ts'
import type { VolumeSource } from '#lib/isosurface/types.ts'
import type { VolumeSliceMode } from '#lib/isosurface/slice-rendering.ts'
import type { Vec2 } from '#lib/math.ts'
import { rgb } from 'd3-color'
import { mount, tick, unmount, type ComponentProps } from 'svelte'
import { afterEach, describe, expect, test, vi, onTestFinished } from 'vite-plus/test'
import { click_export, export_via_pane, mount_in_test } from '../setup.ts'
import { cubic_matrix, make_linear_volume, remote_volume } from '../test-fixtures.ts'

// width x height ramp (0, 1, 2, ...) over the rectangle u_range x v_range, clipped to its corners
const make_slice = (
  width = 4,
  height = 4,
  [u_min, u_max]: Vec2 = [-2, 2],
  [v_min, v_max]: Vec2 = [-1, 1],
): SliceResult => ({
  data: Float64Array.from({ length: width * height }, (_, data_idx) => data_idx),
  mask: new Uint8Array(width * height).fill(1),
  width,
  height,
  min: 0,
  max: width * height - 1,
  point: [0, 0, 0],
  normal: [0, 0, 1],
  u_axis: [1, 0, 0],
  v_axis: [0, 1, 0],
  u_range: [u_min, u_max],
  v_range: [v_min, v_max],
  polygon: [
    [u_min, v_min],
    [u_max, v_min],
    [u_max, v_max],
    [u_min, v_max],
  ],
})

const style_with_color = (color: string): CSSStyleDeclaration => {
  const style = document.createElement(`div`).style
  style.color = color
  return style
}

// Route every canvas getContext call to one recording 2D context
const mock_canvas = () => {
  const context = {
    beginPath: vi.fn(),
    clearRect: vi.fn(),
    clip: vi.fn(),
    closePath: vi.fn(),
    createImageData: vi.fn(
      (width: number, height: number) =>
        ({ data: new Uint8ClampedArray(width * height * 4) }) as ImageData,
    ),
    lineTo: vi.fn(),
    moveTo: vi.fn(),
    putImageData: vi.fn(),
    restore: vi.fn(),
    save: vi.fn(),
    stroke: vi.fn(),
    lineJoin: `round`,
    lineWidth: 1,
    strokeStyle: ``,
  }
  vi.spyOn(HTMLCanvasElement.prototype, `getContext`).mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  )
  return context
}

async function mount_volume_slice(
  overrides: Partial<ComponentProps<typeof VolumeSlice>> = {},
) {
  const context = mock_canvas()
  const props = $state<ComponentProps<typeof VolumeSlice>>({
    slice: make_slice(),
    color_bar: null,
    ...overrides,
  })
  mount_in_test(VolumeSlice, props)
  await tick()
  return { canvas: document.querySelector(`canvas`), context, props }
}

afterEach(() => {
  delete document.documentElement.dataset.theme
})

describe(`VolumeSlice`, () => {
  const mode_cases = [
    { mode: `both`, fills: true, contours: true },
    { mode: `filled`, fills: true, contours: false },
    { mode: `contours`, fills: false, contours: true },
  ] satisfies { mode: VolumeSliceMode; fills: boolean; contours: boolean }[]

  test.each(mode_cases)(`renders $mode mode`, async ({ mode, fills, contours }) => {
    const { canvas, context } = await mount_volume_slice({ mode, contour_levels: [4, 8, 12] })

    expect([canvas?.width, canvas?.height]).toStrictEqual([4, 4])
    expect(canvas?.getAttribute(`aria-label`)).toBe(`Volumetric scalar-field slice`)
    expect(canvas?.getAttribute(`style`)).toContain(`aspect-ratio: 2`) // physical u:v extent
    expect(context.putImageData).toHaveBeenCalledTimes(fills ? 1 : 0)
    // the fill of data[0] = 0, for hosts to continue around the plane
    const [red, green, blue] = context.putImageData.mock.calls[0]?.[0].data.slice(-16) ?? []
    expect(canvas?.style.getPropertyValue(`--volume-slice-zero-color`)).toBe(
      fills ? `rgba(${red}, ${green}, ${blue}, 1)` : ``,
    )
    // every threshold level shares one stroked path
    expect(context.stroke).toHaveBeenCalledTimes(contours ? 1 : 0)
    expect(context.clip).toHaveBeenCalledTimes(contours ? 1 : 0)
    if (contours) {
      // the first clip-path corner is polygon corner (-2, -1) → pixel (0.5, 0.5), flipped
      // to v-up row 3.5; beyond the 4-corner clip polygon, contours add segments
      expect(context.moveTo).toHaveBeenNthCalledWith(1, 0.5, 3.5)
      expect(context.moveTo.mock.calls.length).toBeGreaterThan(4)
    } else expect(context.moveTo).not.toHaveBeenCalled()
  })

  test(`co-registers flipped contours with filled pixel rows`, async () => {
    const data = new Float64Array([0, 0, 1, 1])
    const { context } = await mount_volume_slice({
      slice: { ...make_slice(2, 2, [0, 1], [0, 1]), data, max: 1 },
      mode: `both`,
      contour_levels: [0.5],
    })
    // d3-contour locates this horizontal boundary at sampled y=1. Reflecting
    // that pixel-center coordinate through a 2-row canvas keeps it at y=1.
    expect(context.moveTo).toHaveBeenLastCalledWith(1.5, 1)
    expect(context.lineTo).toHaveBeenLastCalledWith(0.5, 1)
  })

  // Masked pixels used to sit below every level, so each threshold crossed along the mask
  // edge of any field above it; they now repeat their row's nearest in-mask value (or the
  // nearest filled row), so a uniform field contours like its unmasked self
  test.each([
    { desc: `a masked corner below explicit thresholds`, value: -20, masked: [0] },
    { desc: `a masked column`, value: 20, masked: [0, 4, 8, 12] },
    { desc: `a masked first row`, value: 20, masked: [0, 1, 2, 3] },
    { desc: `a masked last row`, value: 20, masked: [12, 13, 14, 15] },
  ])(`a uniform field with $desc contours like an unmasked one`, async ({ value, masked }) => {
    const uniform_slice = () => {
      const slice = { ...make_slice(), min: value, max: value }
      slice.data.fill(value)
      return slice
    }
    // masked first, so the reused contour buffer holds no values from an unmasked pass
    const slice = uniform_slice()
    for (const idx of masked) [slice.mask[idx], slice.data[idx]] = [0, Number.NaN]
    const { context, props } = await mount_volume_slice({
      slice,
      mode: `contours`,
      color_scale: { value_range: [0, 1] },
      contour_levels: [-10, 10],
    })
    const n_masked = context.lineTo.mock.calls.length
    context.lineTo.mockClear()
    props.slice = uniform_slice()
    await tick()
    expect(context.lineTo).toHaveBeenCalledTimes(3) // the clip path alone
    expect(n_masked).toBe(context.lineTo.mock.calls.length)
  })

  test.each([
    { value_range: undefined, position: 4 / 6 },
    { value_range: [null, 1] as [null, number], position: 1 }, // a set end wins
    { value_range: [0, null] as [number, null], position: 1 / 3 }, // the other stays shared
  ])(`colors 1 by color_range [-3, 3] and $value_range`, async ({ value_range, position }) => {
    const { context } = await mount_volume_slice({
      slice: {
        ...make_slice(2, 2, [0, 1], [0, 1]),
        data: new Float64Array(4).fill(1),
        max: 1,
      },
      mode: `filled`,
      color_range: [-3, 3],
      color_scale: { scheme: `interpolateGreys`, value_range },
    })
    const { data } = context.putImageData.mock.calls[0][0] as ImageData
    const expected = rgb(get_d3_interpolator(`interpolateGreys`)(position))
    expect(Math.abs(data[0] - expected.r)).toBeLessThanOrEqual(1)
  })

  // Canvas takes a colour value, so `currentColor` has to be sampled in JS and the slice
  // repainted on a theme flip -- the cascade cannot restyle pixels already drawn.
  const theme_colors = {
    light: `rgb(0, 0, 0)`,
    white: `rgb(20, 20, 20)`,
    dark: `rgb(255, 255, 255)`,
    black: `rgb(230, 230, 230)`,
  }
  test.each([
    [`light`, `white`],
    [`dark`, `black`],
  ] as const)(`contours recolor on %s → %s theme`, async (initial_theme, next_theme) => {
    vi.spyOn(globalThis, `getComputedStyle`).mockImplementation(() => {
      const theme = document.documentElement.dataset.theme as keyof typeof theme_colors
      return style_with_color(theme_colors[theme])
    })
    document.documentElement.dataset.theme = initial_theme
    const { context } = await mount_volume_slice({ mode: `contours`, contour_levels: [4] })
    expect(context.strokeStyle).toBe(theme_colors[initial_theme])
    document.documentElement.dataset.theme = next_theme
    await tick() // watch_dark_mode reports via MutationObserver, so not synchronously
    expect(context.strokeStyle).toBe(theme_colors[next_theme])
  })

  test(`resamples currentColor contours after an inherited style change`, async () => {
    vi.spyOn(globalThis, `getComputedStyle`).mockImplementation((element) => {
      const color =
        element
          .closest(`.volume-slice`)
          ?.getAttribute(`style`)
          ?.match(/--volume-slice-contour-color:\s*(?<color>[^;]+)/)?.groups?.color ??
        `rgb(0, 0, 0)`
      return style_with_color(color)
    })
    const { canvas, context } = await mount_volume_slice({
      mode: `contours`,
      contour_levels: [4],
    })
    expect(context.strokeStyle).toBe(`rgb(0, 0, 0)`)
    const wrapper = canvas?.closest<HTMLElement>(`.volume-slice`)
    if (!wrapper) throw new Error(`volume slice wrapper not rendered`)
    wrapper.style.setProperty(`--volume-slice-contour-color`, `rgb(12, 34, 56)`)
    await tick()
    expect(context.strokeStyle).toBe(`rgb(12, 34, 56)`)
  })

  test(`exports the sampled grid as JSON, and images alone once the slice is removed`, async () => {
    const on_export = vi.fn()
    const slice = make_slice(3, 2)
    slice.mask[4] = 0 // outside the cell/plane polygon
    slice.data[5] = Number.NaN
    const { context, props } = await mount_volume_slice({ slice, on_export })
    const result = await export_via_pane(on_export, `JSON`)
    expect(result.offered).toStrictEqual([`PNG`, `WebP`, `JPEG`, `SVG`, `JSON`])
    expect(result.filename).toBe(`volume-slice.json`)
    const { data: _data, mask: _mask, ...plane } = slice
    expect(JSON.parse(String(result.data))).toStrictEqual({
      ...plane,
      values: [
        [0, 1, 2],
        [3, null, null],
      ],
    })
    context.clearRect.mockClear()
    props.slice = null
    await tick()
    expect(context.clearRect).toHaveBeenCalledWith(0, 0, 3, 2)
    expect(await click_export(null)).toStrictEqual([`PNG`, `WebP`, `JPEG`, `SVG`])
  })

  // a config without scheme keeps the slice's diverging RdBu default, not viridis
  test.each([{ scheme: `interpolateRdBu` as const }, {}])(
    `keeps an inverted colorbar consistent with pixel colors %o`,
    async (scheme) => {
      const { context } = await mount_volume_slice({
        color_bar: {},
        color_scale: { ...scheme, value_range: [3, -1] },
      })
      const gradient = document.querySelector(`.colorbar .bar`)?.getAttribute(`style`) ?? ``
      const interpolator = get_d3_interpolator(`interpolateRdBu`)

      expect(gradient.indexOf(interpolator(0))).toBeGreaterThanOrEqual(0)
      expect(gradient.indexOf(interpolator(0))).toBeLessThan(gradient.indexOf(interpolator(1)))
      // value 3 (first data row, col 3) sits on the flipped bottom row and maps to palette start
      const { data } = context.putImageData.mock.calls[0][0] as ImageData
      const { r: red, g: green, b: blue } = rgb(interpolator(0))
      expect(Array.from(data.subarray(15 * 4, 15 * 4 + 3))).toStrictEqual([red, green, blue])
    },
  )
})

const export_toggle = () => document.querySelector(`.volume-slice-view button.export-toggle`)

// Exercise both the animation-frame sampler and the 100 ms remote request interval.
const mount_view = async (volume: VolumeSource, resolution = 4, slice?: SliceProvider) => {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  mock_canvas()
  const props = $state<ComponentProps<typeof VolumeSliceView>>({
    volume,
    volume_provider: { slice },
    settings: { resolution, position: 0.2, render_mode: `filled` },
  })
  const component = mount(VolumeSliceView, { target: document.body, props })
  let closed: Promise<void> | undefined
  const close = () => (closed ??= unmount(component))
  onTestFinished(close)
  const change = async (settings: Partial<VolumeSliceSettings>, delay = 16) => {
    props.settings = { ...props.settings, ...settings }
    await tick()
    await vi.advanceTimersByTimeAsync(delay)
  }
  await tick()
  await vi.advanceTimersByTimeAsync(0)
  return { props, close, change }
}

test.each([
  [6, 16],
  [4, 1024],
])(
  `local slices resample once per plane edit at full resolution (%i³ grid, %i pixels)`,
  async (size, resolution) => {
    const sample = vi.spyOn(slice_module, `sample_plane_slice`)
    const { props, change } = await mount_view(
      make_linear_volume(size, cubic_matrix(5), true),
      resolution,
    )
    expect(export_toggle()).not.toBeNull()
    await change({
      color_scale: { scheme: `interpolateViridis`, value_range: [0, 5] },
      contour_levels: 3,
    })
    await change({ render_mode: `contours`, symmetric: true, show_plane: false })
    expect(sample).toHaveBeenCalledOnce()
    for (const [idx, position] of [0.25, 0.3, 0.35].entries()) {
      await change({ position })
      expect(sample).toHaveBeenCalledTimes(2 + idx)
    }
    await vi.advanceTimersByTimeAsync(200)
    expect(sample.mock.calls.map(([, , options]) => options?.resolution)).toStrictEqual(
      Array.from({ length: 4 }, () => [resolution, resolution]),
    )
    props.export_formats = []
    await tick()
    expect(export_toggle()).toBeNull()
  },
)

const local = make_linear_volume(4, cubic_matrix(5), true)
const canvas_width = () => document.querySelector(`canvas`)?.width
const remote_reply = ({ resolution }: SliceRequest) =>
  Float32Array.from(make_slice(...resolution).data)

// null is an emptied number input. It must not sample a 2x2 slice before the next digit.
test.each([
  [0, false],
  [0, true],
  [null as unknown as number, true],
])(
  `native resolution uses the original grid for local and remote fields (%s, periodic=%s)`,
  async (resolution, periodic) => {
    const field = make_linear_volume(4, cubic_matrix(5), periodic)
    const provider = vi.fn<SliceProvider>(async (request) => remote_reply(request))
    const { props } = await mount_view(remote_volume(field), resolution, provider)
    expect(canvas_width()).toBe(4)
    expect(provider.mock.calls[0][0].resolution).toStrictEqual([4, 4])
    props.volume = field
    await tick()
    expect(canvas_width()).toBe(4)
    expect(provider).toHaveBeenCalledOnce()
  },
)

test(`remote drags coalesce pending work and dispatch the final plane even if aborts are ignored`, async () => {
  const pending = Promise.withResolvers<Float32Array>()
  const provider = vi.fn<SliceProvider>(() => pending.promise)
  const { props, close, change } = await mount_view(remote_volume(local), 4, provider)
  for (let frame = 1; frame <= 20; frame++) await change({ position: frame / 100 })
  await vi.advanceTimersByTimeAsync(100)
  expect(provider).toHaveBeenCalledTimes(5)
  const requests = provider.mock.calls.map(([request]) => request)
  const last = requests.at(-1)
  expect(requests.slice(0, -1).every(({ signal }) => signal.aborted)).toBe(true)
  expect(last?.plane.point).toStrictEqual([0, 0, 1])
  expect(last?.signal.aborted).toBe(false)
  // An in-place field change must invalidate even a request dispatched by a timer.
  if (!props.volume) throw new Error(`missing volume`)
  props.volume.id = `spin`
  await tick()
  expect(last?.signal.aborted).toBe(true)
  expect(provider.mock.calls.at(-1)?.[0].volume_id).toBe(`spin`)
  await change({ position: 0.6 })
  await close()
  pending.resolve(new Float32Array(16))
  await vi.advanceTimersByTimeAsync(150)
  expect(provider).toHaveBeenCalledTimes(6)
})

test(`remote slices ignore stale replies and only request sampling edits`, async () => {
  let host_state = $state(0)
  const first = Promise.withResolvers<Float32Array>()
  const latest = Promise.withResolvers<Float32Array>()
  const provider = vi
    .fn<SliceProvider>()
    .mockImplementationOnce(() => {
      void host_state
      return first.promise
    })
    .mockImplementationOnce(async (request) => remote_reply(request))
    .mockReturnValueOnce(latest.promise)
  const { props, close, change } = await mount_view(remote_volume(local), 4, provider)
  const busy = () => document.querySelector(`[aria-busy="true"]`) !== null
  const [request] = provider.mock.calls[0]
  const { signal, ...payload } = request
  expect(structuredClone(payload)).toStrictEqual({
    volume_id: `0`,
    resolution: [4, 4],
    plane: request.plane,
  })
  expect(busy()).toBe(true)
  const slider = () => document.querySelector(`input[aria-label="Slice position on canvas"]`)
  const initial = slider()
  expect(initial).not.toBeNull()
  host_state++
  await tick()
  expect(signal.aborted).toBe(false)
  await change({ position: 0.3, resolution: 6 }, 100)
  expect(signal.aborted).toBe(true)
  expect(canvas_width()).toBe(6)
  expect(busy()).toBe(false)
  expect(export_toggle()).not.toBeNull()
  const canvas = document.querySelector(`canvas`)
  first.resolve(remote_reply(request))
  await change(
    {
      color_scale: `interpolateViridis`,
      contour_levels: 4,
      render_mode: `both`,
      show_plane: false,
      cartesian_normal: [1, 0, 0],
    },
    100,
  )
  expect(provider).toHaveBeenCalledTimes(2)
  expect(canvas_width()).toBe(6)
  expect(slider()).toBe(initial)
  props.volume_provider = { slice: provider } // a new object with the same function
  await change({}, 100)
  expect(provider).toHaveBeenCalledTimes(2)
  // The last slice stays up while the next plane of its field loads, never under another field.
  await change({ position: 0.9 })
  expect(provider).toHaveBeenCalledTimes(3)
  expect(busy()).toBe(true)
  expect(document.querySelector(`canvas`)).toBe(canvas)
  expect(export_toggle()).toBeNull()
  expect(document.body.textContent).toContain(`Updating cross-section`)
  props.volume = remote_volume(local)
  await tick()
  expect(document.querySelector(`canvas`)).toBeNull()
  await close()
  expect(provider.mock.calls[2][0].signal.aborted).toBe(true)
  latest.reject(new Error(`late failure`))
})

test.each([
  [0, true],
  [Number.NaN, false], // missing samples are not zeros
])(`a slice of only %s says it is zero: %s`, async (value, says_zero) => {
  const provider: SliceProvider = async () => new Float32Array(16).fill(value)
  await mount_view(remote_volume(local), 4, provider)
  expect(document.body.textContent.includes(`Zero everywhere`)).toBe(says_zero)
})

test(`invalid slice replies recover when the source becomes local`, async () => {
  const provider = vi.fn<SliceProvider>().mockResolvedValue(new Float32Array(2))
  const { props } = await mount_view(remote_volume(local), 4, provider)
  expect(document.body.textContent).toContain(`16 Float32 scalars for 0, got 2 Float32Array`)
  expect(document.body.textContent).toContain(`Cross-section failed`)
  expect(document.querySelector(`canvas`)).toBeNull()
  props.volume = local
  await tick()
  expect(canvas_width()).toBe(4)
  expect(provider).toHaveBeenCalledOnce()
})

test(`standalone slices report missing providers and host failures, then recover`, async () => {
  const { props } = await mount_view(remote_volume(local))
  expect(document.body.textContent).toContain(`Missing slice provider`)
  props.volume_provider = {
    slice: vi.fn<SliceProvider>().mockRejectedValue(new Error(`offline`)),
  }
  await vi.advanceTimersByTimeAsync(100)
  expect(document.body.textContent).toContain(`offline`)
  props.volume_provider = { slice: async (request: SliceRequest) => remote_reply(request) }
  await vi.advanceTimersByTimeAsync(100)
  expect(canvas_width()).toBe(4)
})
