import { canvas_to_png_blob, renderer_registry, scene_registry } from '#lib/scene/capture.ts'
import type { CameraPose } from '#lib/scene/camera-flight.ts'
import { record_video, render_video_frames } from '#lib/scene/video.ts'
import { download } from 'svelte-widgets/browser'
import type { WebGPURenderer } from 'three/webgpu'
import { Camera, Color, PerspectiveCamera, Scene, Vector2 } from 'three/webgpu'
import { plan_movie, movie_frame } from '#lib/trajectory/movie.ts'
import { create_depth_cue, depth_cues } from '#lib/scene/lighting.ts'
import { crc32 } from 'node:zlib'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vite-plus/test'
import { png_blob } from '../test-fixtures.ts'

vi.mock(`svelte-widgets/browser`, async (import_original) => ({
  ...(await import_original<Record<string, unknown>>()),
  download: vi.fn(),
}))
// it probes colors through elements, which these tests stub
vi.mock(`svelte-widgets/attachments`, async (import_original) => ({
  ...(await import_original<Record<string, unknown>>()),
  get_bg_color: () => `rgb(20 20 20)`,
}))

// happy-dom has no createImageBitmap; supersampled exports decode their render through it
// loaded up front: the capture paths import it dynamically, which fake timers would stall
beforeAll(() => import(`#lib/scene/three-classes.ts`))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal(
    `createImageBitmap`,
    vi.fn(async () => ({ close: vi.fn() })),
  )
})
// Restores every vi.spyOn (console, document.createElement, URL) so stubs never leak
// across describes; the module-level `download` vi.fn is unaffected in vitest 4.
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// The chunk types of a PNG in file order, checking each chunk's CRC, plus the DPI its pHYs
// declares (null without one)
const read_png = async (blob: Blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const view = new DataView(bytes.buffer)
  const chunks: string[] = []
  let dpi: number | null = null
  for (let pos = 8; pos < bytes.length;) {
    const length = view.getUint32(pos)
    const type = new TextDecoder().decode(bytes.subarray(pos + 4, pos + 8))
    expect(view.getUint32(pos + 8 + length)).toBe(
      crc32(bytes.subarray(pos + 4, pos + 8 + length)),
    )
    if (type === `pHYs`) {
      expect([view.getUint32(pos + 8), bytes[pos + 16]]).toEqual([view.getUint32(pos + 12), 1])
      dpi = view.getUint32(pos + 8) * 0.0254
    }
    chunks.push(type)
    pos += 12 + length
  }
  return { chunks, dpi }
}

// own properties shadow the prototype's element accessors; the prototype makes exports treat
// it as the canvas it stands in for
const make_mock_canvas = (
  toBlob_impl?: (callback_fn: BlobCallback) => void,
): HTMLCanvasElement =>
  Object.setPrototypeOf(
    {
      toBlob: vi.fn(toBlob_impl ?? ((callback_fn: BlobCallback) => callback_fn(png_blob()))),
      width: 800,
      height: 600,
      clientWidth: 0,
      clientHeight: 0,
      isConnected: true,
    },
    HTMLCanvasElement.prototype,
  ) as HTMLCanvasElement

function make_canvas_with_renderer(toBlob_impl?: (callback_fn: BlobCallback) => void) {
  const canvas = make_mock_canvas(toBlob_impl)
  const renderer = {
    // Capture paths await init() before rendering, since WebGPURenderer.render() throws
    // while the GPU device is still being acquired.
    init: vi.fn().mockResolvedValue(undefined),
    render: vi.fn(),
    getPixelRatio: vi.fn().mockReturnValue(1),
    getClearAlpha: vi.fn().mockReturnValue(0),
    // floors the buffer's size, as three does
    setDrawingBufferSize: vi
      .fn()
      .mockImplementation((width: number, height: number, ratio: number) => {
        canvas.width = Math.floor(width * ratio)
        canvas.height = Math.floor(height * ratio)
      }),
    getSize: vi.fn().mockReturnValue(new Vector2(800, 600)),
    getContext: vi
      .fn()
      .mockReturnValue({
        getConfiguration: vi
          .fn()
          .mockReturnValue({ device: { limits: { maxTextureDimension2D: 8192 } } }),
      }),
  }
  renderer_registry.set(canvas, renderer as unknown as WebGPURenderer)
  // supersampled PNGs are downscaled into an offscreen canvas that encodes like the live one
  const offscreen = mock_offscreen_canvas()
  offscreen.toBlob = canvas.toBlob
  return { canvas, renderer, offscreen }
}

test.each([`success`, `flight-only`, `sink-error`, `cancel`, `blocked-sink`] as const)(
  `offline video awaits slow frames and restores dimensions on %s`,
  async (outcome) => {
    vi.useFakeTimers()
    const page_frames = vi.spyOn(globalThis, `requestAnimationFrame`)
    const { canvas, renderer } = make_canvas_with_renderer()
    const camera = new PerspectiveCamera(50, 4 / 3)
    camera.position.set(0, 0, 10)
    const original = camera.clone()
    let [requested, prepared] = [-1, -1]
    // the scene shows a step only once it is ready
    const ready = async () => void (prepared = requested)
    scene_registry.set(canvas, { scene: new Scene(), camera, ready })
    const capture_canvas = mock_offscreen_canvas()
    const plan = plan_movie(
      {
        video: { width: 1280, height: 720, fps: 30, duration_s: 0.1 },
        source_frames: [0, 0, 5],
        camera: { preset: `orbit`, turns: 0.5 },
      },
      6,
      {
        position: [0, 0, 10],
        target: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        projection: `perspective`,
        zoom: 1,
        fov: 50,
        pan: [0, 0],
      },
    )
    const abort = new AbortController()
    const captured: number[] = []
    const result = render_video_frames(
      canvas,
      {
        ...plan.video,
        total_frames: 3,
        camera_flight: plan.camera,
        signal: abort.signal,
        on_step:
          outcome === `flight-only`
            ? undefined
            : async (idx) => {
                await new Promise((resolve) => setTimeout(resolve, 200))
                requested = movie_frame(plan, idx).source_frame
              },
      },
      {
        frame: async (frame, _idx, signal) => {
          expect(signal).toBe(abort.signal)
          expect(frame).toBe(capture_canvas)
          expect([frame.width, frame.height]).toEqual([1280, 720])
          captured.push(prepared)
          if (outcome === `sink-error`) throw new Error(`encoder failed`)
          if (outcome === `cancel`) abort.abort(new Error(`cancelled`))
          if (outcome === `blocked-sink`) {
            setTimeout(() => abort.abort(new Error(`cancelled`)), 20)
            await new Promise<void>(() => {})
          }
        },
      },
    ).catch((error: unknown) => error)
    await vi.runAllTimersAsync()
    if (outcome === `success` || outcome === `flight-only`) {
      expect(await result).toBeUndefined()
      // the page gets two frames to show each step, a camera flight alone only to start
      const stepped = outcome === `success`
      expect(captured).toEqual(stepped ? [0, 0, 5] : [-1, -1, -1])
      expect(page_frames).toHaveBeenCalledTimes(stepped ? 6 : 2)
      const rendered_camera = renderer.render.mock.calls.at(-2)?.[1] as PerspectiveCamera
      expect(rendered_camera.aspect).toBe(16 / 9)
      expect(rendered_camera.position.toArray()).toEqual(
        plan.camera.keyframes.at(-1)?.position,
      )
    } else
      expect(await result).toMatchObject({
        message: outcome === `sink-error` ? `encoder failed` : `cancelled`,
      })
    // the viewer is redrawn from its own camera
    expect(renderer.render.mock.calls.at(-1)?.[1]).toBe(camera)
    expect(camera.position.toArray()).toEqual(original.position.toArray())
    expect(camera.projectionMatrix.elements).toEqual(original.projectionMatrix.elements)
    expect(renderer.setDrawingBufferSize.mock.calls).toEqual([
      [1280, 720, 1],
      [800, 600, 1],
    ])
    // the capture lock is released whatever the outcome
    await expect(canvas_to_png_blob(canvas, 72)).resolves.toBeInstanceOf(Blob)
  },
)

test.each([
  { fit: 0, flight: true },
  { fit: 1.2, flight: true },
  { fit: 0.5, flight: false },
])(`video frames reject fit $fit (camera flight: $flight)`, async ({ fit, flight }) => {
  const { canvas } = make_canvas_with_renderer()
  const pose: CameraPose = {
    position: [0, 0, 10],
    target: [0, 0, 0],
    quaternion: [0, 0, 0, 1],
    projection: `perspective`,
    zoom: 1,
    fov: 50,
    pan: [0, 0],
  }
  const video = { width: 64, height: 48, fps: 10, duration_s: 0.2 }
  const plan = plan_movie({ video, camera: { preset: `orbit` } }, 1, pose)
  const options = {
    fps: 10,
    total_frames: 2,
    fit,
    camera_flight: flight ? plan.camera : undefined,
  }
  await expect(render_video_frames(canvas, options, { frame: vi.fn() })).rejects.toThrow(
    /Fitting a video needs a camera flight and a share in \(0, 1\]/,
  )
})

// Offscreen raster canvas returned by document.createElement(`canvas`) for the current
// test; exports draw into it and read its width/height.
const mock_offscreen_canvas = (): HTMLCanvasElement & {
  getContext: ReturnType<typeof vi.fn>
} => {
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn().mockReturnValue({
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      getImageData: () => ({ data: [20, 20, 20, 255] }), // the one color tests paint
      scale: vi.fn(),
    }),
    toBlob: make_mock_canvas().toBlob,
  }
  vi.spyOn(document, `createElement`).mockReturnValue(canvas as unknown as HTMLElement)
  return canvas as unknown as HTMLCanvasElement & { getContext: ReturnType<typeof vi.fn> }
}

describe(`canvas_to_png_blob`, () => {
  test.each([
    // [dpi, display ratio, GPU texture limit, render ratio, output size]: supersampled 2x
    [72, 1, 8192, 2, [800, 600]],
    // the export ratio is absolute: a HiDPI screen's ratio is not multiplied in again
    [200, 2, 8192, (2 * 200) / 72, [2222, 1667]],
    // supersampling shrinks to what the GPU's texture limit fits: 2x of 800 px > 1000, of
    // 3333 px > 6000
    [72, 1, 1000, 1, null],
    [300, 1, 6000, 300 / 72, null],
    // and to the pixel budget: 2x of 1600x1200 is 7.7 MP, of 3333x2500 is 33 MP
    [144, 1, 16384, 4, [1600, 1200]],
    [300, 1, 16384, 300 / 72, null],
  ])(
    `GPU canvas at DPI %s, display ratio %s, limit %s renders at ratio %s into %s`,
    async (dpi, display_ratio, max_dimension, render_ratio, output_size) => {
      const { canvas, renderer, offscreen } = make_canvas_with_renderer()
      renderer.getPixelRatio.mockReturnValue(display_ratio)
      renderer.getContext().getConfiguration().device.limits.maxTextureDimension2D =
        max_dimension
      const view = { scene: new Scene(), camera: new Camera() }
      scene_registry.set(canvas, view)
      const png = await canvas_to_png_blob(canvas, dpi)
      expect(await read_png(png)).toEqual({
        chunks: [`IHDR`, `pHYs`, `IDAT`, `IEND`],
        dpi: expect.closeTo(dpi, 1), // integer pixels per meter: 2835 -> 72.009
      })
      // the drawing buffer is cleared after present, so even same-size captures re-render,
      // then render again so the viewer never keeps showing the capture frame
      expect(renderer.render.mock.calls).toEqual(
        Array.from({ length: 2 }, () => [view.scene, view.camera]),
      )
      const resize = Math.abs(render_ratio - display_ratio) > 1e-6
      expect(renderer.setDrawingBufferSize.mock.calls).toEqual(
        resize
          ? [
              [800, 600, render_ratio],
              [800, 600, display_ratio],
            ]
          : [],
      )
      // supersampled renders downscale into an offscreen canvas at the DPI's pixel size
      const context = offscreen.getContext.mock.results[0]?.value
      expect(context?.drawImage.mock.calls[0]?.slice(1) ?? null).toEqual(
        output_size && [0, 0, ...output_size],
      )
      if (output_size) expect([offscreen.width, offscreen.height]).toEqual(output_size)
    },
  )

  // Figures round their pixel size where three floors the drawing buffer's: the capture aims
  // half a pixel past a width the exact ratio would leave short, and resamples a render
  // that then comes out a pixel taller than the rounded height
  test.each([
    { size: [800, 600], limit: 3000, output: [2778, 2083], resampled: false }, // 2777.8 wide
    { size: [1000, 950], limit: 1400, output: [1389, 1319], resampled: true }, // 1319.4 tall
  ])(
    `a $size canvas exports $output px (resampled: $resampled)`,
    async ({ size, limit, output, resampled }) => {
      const { canvas, renderer, offscreen } = make_canvas_with_renderer()
      renderer.getSize.mockReturnValue(new Vector2(...size))
      renderer.getContext().getConfiguration().device.limits.maxTextureDimension2D = limit
      await canvas_to_png_blob(canvas, size[0] === 800 ? 250 : 100)
      expect(renderer.setDrawingBufferSize.mock.calls[0]).toEqual([
        ...size,
        (output[0] + 0.5) / size[0],
      ])
      expect(offscreen.getContext).toHaveBeenCalledTimes(resampled ? 1 : 0)
      if (resampled) expect([offscreen.width, offscreen.height]).toEqual(output)
    },
  )

  // a 0.3 depth cue on the scene registered for `canvas`
  const register_depth_cue = (canvas: HTMLCanvasElement, background: Color | null) => {
    const cue = create_depth_cue()
    cue.strength.value = 0.3
    const scene = new Scene()
    scene.background = background
    depth_cues.set(scene, cue)
    scene_registry.set(canvas, { scene, camera: new Camera() })
    return cue
  }
  test.each([
    [`transparent`, 0, null, undefined, 0],
    [`opaque clear color`, 1, null, undefined, 0.3],
    [`scene background`, 0, new Color(`white`), undefined, 0.3],
    // an opaque export paints its own background behind the transparent canvas
    [`figure background`, 0, null, `rgb(20, 20, 20)`, 0.3],
  ])(
    `a %s capture draws the 0.3 depth cue (clear alpha %s, scene background %s, export background %s) at %s, then redraws`,
    async (_desc, clear_alpha, background, export_background, captured) => {
      const { canvas, renderer } = make_canvas_with_renderer()
      renderer.getClearAlpha.mockReturnValue(clear_alpha)
      const cue = register_depth_cue(canvas, background)
      // the cue fades toward an export's background instead of the page's white
      const color = export_background ? `141414` : `ffffff`
      const drawn: [number, string][] = []
      renderer.render.mockImplementation((scene: Scene) => {
        const { strength, color: toward } = depth_cues.get(scene) ?? cue
        drawn.push([strength.value, toward.value.getHexString()])
      })
      await canvas_to_png_blob(canvas, 72, export_background)
      expect(drawn.splice(0)).toEqual([
        [captured, color],
        [0.3, `ffffff`],
      ])

      // a film whose every frame replaces the scene's cue
      const cues = [create_depth_cue(), create_depth_cue()]
      const on_step = (idx: number) => {
        cues[idx].strength.value = 0.3
        const scene = scene_registry.get(canvas)?.scene
        if (scene) depth_cues.set(scene, cues[idx])
      }
      const video = { fps: 60, total_frames: 2, width: 64, height: 48, on_step }
      const options = { ...video, background: export_background }
      await render_video_frames(canvas, options, { frame: async () => {} })
      expect(drawn).toEqual([
        [captured, color],
        [captured, color],
        [0.3, `ffffff`],
      ])
      expect(cues.map(({ strength }) => strength.value)).toEqual([0.3, 0.3])
    },
  )

  test.each([72, 432])(
    `rejects %s DPI when the GPU never initializes, without resizing`,
    async (dpi) => {
      vi.useFakeTimers()
      const { canvas, renderer } = make_canvas_with_renderer()
      renderer.init = vi.fn().mockReturnValue(new Promise<void>(() => {})) // never settles
      const pending = canvas_to_png_blob(canvas, dpi).catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(6000)
      expect(await pending).toMatchObject({
        message: `GPU initialization timed out after 5000ms`,
      })
      expect(renderer.render).not.toHaveBeenCalled() // render() would throw without a device
      expect(renderer.setDrawingBufferSize).not.toHaveBeenCalled()
      expect(canvas.toBlob).not.toHaveBeenCalled()
    },
  )

  test.each([
    [900, 600],
    [600, 900],
  ])(`refuses oversized PNGs for %s×%s before resizing`, async (width, height) => {
    const { canvas, renderer } = make_canvas_with_renderer()
    renderer.getSize.mockReturnValue(new Vector2(width, height))
    await expect(canvas_to_png_blob(canvas, 720)).rejects.toThrow(
      `Export resolution ${width * 10}×${height * 10} exceeds this GPU's 8192px limit`,
    )
    expect(renderer.setDrawingBufferSize).not.toHaveBeenCalled()
    expect(canvas.toBlob).not.toHaveBeenCalled()
  })

  test.each<[string, (callback_fn: BlobCallback) => void, string]>([
    [`returns null`, (callback_fn) => callback_fn(null), `Failed to generate PNG`],
    [
      `throws`,
      () => {
        throw new Error(`Canvas tainted`)
      },
      `Canvas tainted`,
    ],
  ])(`rejects when toBlob %s`, async (_desc, to_blob, message) => {
    const { canvas } = make_canvas_with_renderer(to_blob)
    await expect(canvas_to_png_blob(canvas, 72)).rejects.toThrow(message)
  })

  // figure exports draw 2D canvases themselves; only bind_renderer's canvases come here
  test(`refuses a canvas without a registered GPU renderer`, async () => {
    await expect(canvas_to_png_blob(make_mock_canvas(), 72)).rejects.toThrow(
      `No GPU renderer is registered`,
    )
  })

  // A scene still preparing what its props request (isosurfaces meshing) must not be encoded
  test.each([`resolves`, `rejects`] as const)(
    `waits for the scene's ready hook before rendering, which then %s`,
    async (outcome) => {
      const { canvas, renderer } = make_canvas_with_renderer()
      const ready = Promise.withResolvers<undefined>()
      const scene = new Scene()
      scene_registry.set(canvas, { scene, camera: new Camera(), ready: () => ready.promise })
      const capture = canvas_to_png_blob(canvas, 144)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(renderer.setDrawingBufferSize).not.toHaveBeenCalled()
      expect(renderer.render).not.toHaveBeenCalled()
      // the camera may change while waiting: the capture uses the latest registration
      const camera = new PerspectiveCamera()
      scene_registry.set(canvas, { scene, camera })
      if (outcome === `resolves`) {
        ready.resolve(undefined)
        await capture
        expect(renderer.render.mock.calls).toEqual(
          Array.from({ length: 2 }, () => [scene, camera]),
        )
      } else {
        ready.reject(new Error(`viewer unmounted`))
        await expect(capture).rejects.toThrow(`viewer unmounted`)
        expect(renderer.render).not.toHaveBeenCalled()
        expect(canvas.toBlob).not.toHaveBeenCalled()
      }
    },
  )

  // a second capture starting mid-encode read the export ratio as the one to restore
  test(`overlapping captures take turns and leave the live pixel ratio`, async () => {
    const pending: BlobCallback[] = []
    const { canvas, renderer } = make_canvas_with_renderer((callback_fn) =>
      pending.push(callback_fn),
    )
    let ratio = 1
    renderer.getPixelRatio.mockImplementation(() => ratio)
    renderer.setDrawingBufferSize.mockImplementation(
      (_w: number, _h: number, next: number) => {
        ratio = next
      },
    )
    scene_registry.set(canvas, { scene: new Scene(), camera: new Camera() })
    const captures = [canvas_to_png_blob(canvas, 200), canvas_to_png_blob(canvas, 144)]
    // each supersampled capture encodes twice: its render, then the downscale
    for (let encode_idx = 0; encode_idx < 4; encode_idx++) {
      await vi.waitFor(() => expect(pending).toHaveLength(encode_idx + 1))
      pending[encode_idx](png_blob())
    }
    await Promise.all(captures)
    // each renders at its supersampled ratio and restores the live one
    expect(renderer.setDrawingBufferSize.mock.calls.map((call) => call[2])).toEqual([
      (2 * 200) / 72,
      1,
      4,
      1,
    ])
  })

  test.each([`setDrawingBufferSize`, `render`, `toBlob`] as const)(
    `restores the renderer and rejects when high-DPI %s fails`,
    async (failure_stage) => {
      const { canvas, renderer } = make_canvas_with_renderer()
      scene_registry.set(canvas, { scene: new Scene(), camera: new Camera() })
      const method = failure_stage === `toBlob` ? canvas.toBlob : renderer[failure_stage]
      vi.mocked(method).mockImplementationOnce(() => {
        throw new Error(`${failure_stage} failed`)
      })

      await expect(canvas_to_png_blob(canvas, 300)).rejects.toThrow(`${failure_stage} failed`)
      expect(renderer.setDrawingBufferSize).toHaveBeenLastCalledWith(800, 600, 1)
      expect(canvas.toBlob).toHaveBeenCalledTimes(failure_stage === `toBlob` ? 1 : 0)
      await expect(canvas_to_png_blob(canvas, 72)).resolves.toBeInstanceOf(Blob)
    },
  )

  test.each([
    { width: 800, height: 600, deadline_ms: 31_920 },
    { width: 20_000, height: 20_000, deadline_ms: 300_000 },
  ])(`bounds a stalled $width×$height PNG encode`, async ({ width, height, deadline_ms }) => {
    vi.useFakeTimers()
    const { canvas, renderer } = make_canvas_with_renderer(() => {}) // never invokes callback
    renderer.setDrawingBufferSize.mockImplementation(() => {}) // keeps the size under test
    Object.assign(canvas, { width, height })
    const settled = vi.fn()
    void canvas_to_png_blob(canvas, 72).then(settled, settled)
    await vi.advanceTimersByTimeAsync(deadline_ms - 1)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: expect.stringContaining(`toBlob timed out`) }),
    )
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe(`record_video`, () => {
  beforeEach(() => {
    vi.spyOn(console, `error`).mockImplementation(() => {})
  })

  test.each([
    [`webm`, undefined],
    [`mp4`, undefined],
    [`webm`, `video/webm;codecs=vp9`],
    [`mp4`, `video/mp4;codecs=avc1`],
    [`webm`, `video/mp4;codecs=av01`],
    [`mp4`, `video/webm;codecs=av1`],
  ] as const)(`refuses %s when only %s is supported`, async (format, supported_mime) => {
    vi.stubGlobal(
      `MediaRecorder`,
      supported_mime
        ? { isTypeSupported: (mime: string) => mime === supported_mime }
        : undefined,
    )
    await expect(
      record_video(make_mock_canvas(), `test`, { format, fps: 30, total_frames: 1 }),
    ).rejects.toThrow(`AV1 recording (video/${format};codecs=`)
    expect(download).not.toHaveBeenCalled()
  })

  test.each([
    `resize`,
    `width`,
    `height`,
    `webgl`,
    `unconfigured`,
    `init-failure`,
    `init-timeout`,
  ])(
    `handles video setup failure at %s without leaving the renderer resized`,
    async (failure) => {
      vi.useFakeTimers()
      vi.stubGlobal(`MediaRecorder`, { isTypeSupported: () => true })
      const { canvas, renderer } = make_canvas_with_renderer()
      const on_finish = vi.fn()
      let message = `resize failed`
      if (failure === `resize`)
        renderer.setDrawingBufferSize.mockImplementationOnce(() => {
          throw new Error(message)
        })
      else if (failure === `width` || failure === `height`) {
        message = `Export resolution ${failure === `width` ? `9600×7200` : `7200×9600`} exceeds this GPU's 8192px limit per dimension`
      } else if (failure === `webgl`) {
        renderer.getContext.mockReturnValue({
          MAX_TEXTURE_SIZE: 0x0d33,
          MAX_RENDERBUFFER_SIZE: 0x84e8,
          getParameter: (parameter: number) => (parameter === 0x0d33 ? 8192 : 4096),
        })
        message = `Export resolution 4800×3600 exceeds this GPU's 4096px limit per dimension`
      } else if (failure === `unconfigured`) {
        renderer.getContext().getConfiguration.mockReturnValue(null)
        message = `GPU canvas is not configured`
      } else {
        renderer.init.mockImplementation(() =>
          failure === `init-timeout`
            ? new Promise(() => {})
            : Promise.reject(new Error(`device failed`)),
        )
        message =
          failure === `init-timeout`
            ? `GPU initialization timed out after 5000ms`
            : `device failed`
      }

      const [width, height] =
        failure === `width` ? [9600, 7200] : failure === `height` ? [7200, 9600] : [4800, 3600]
      const result = record_video(canvas, `test.webm`, {
        width,
        height,
        fps: 30,
        total_frames: 0,
        on_finish,
      }).catch((error: unknown) => error)
      await vi.runAllTimersAsync()
      expect(await result).toMatchObject({ message: expect.stringContaining(message) })
      if (failure === `resize`) {
        expect(renderer.setDrawingBufferSize).toHaveBeenLastCalledWith(800, 600, 1)
      } else {
        expect(renderer.setDrawingBufferSize).not.toHaveBeenCalled()
      }
      expect(on_finish).toHaveBeenCalledOnce()
      expect(renderer.render).not.toHaveBeenCalled()
      expect(download).not.toHaveBeenCalled()
    },
  )

  test.each([`before-start`, `progress`, `render-wait`])(
    `cancels during %s without recording`,
    async (phase) => {
      vi.stubGlobal(`MediaRecorder`, { isTypeSupported: () => true })
      const request_frame = vi.fn().mockReturnValue(123)
      const cancel_frame = vi.fn()
      vi.stubGlobal(`requestAnimationFrame`, request_frame)
      vi.stubGlobal(`cancelAnimationFrame`, cancel_frame)
      const { canvas, renderer } = make_canvas_with_renderer()
      const controller = new AbortController()
      const cancel = () => controller.abort(new Error(`cancelled`))
      const on_step = vi.fn()
      if (phase === `before-start`) cancel()
      const result = record_video(canvas, `test.webm`, {
        fps: 30,
        total_frames: 100,
        signal: controller.signal,
        on_step,
        on_progress: () => {
          if (phase === `progress`) cancel()
        },
      }).catch((error: unknown) => error)
      if (phase === `render-wait`) {
        await vi.waitFor(() => expect(request_frame).toHaveBeenCalledOnce())
        cancel()
        expect(cancel_frame).toHaveBeenCalledWith(123)
      }
      expect(await result).toEqual(new Error(`cancelled`))
      expect(on_step).toHaveBeenCalledTimes(phase === `render-wait` ? 1 : 0)
      expect(renderer.init).toHaveBeenCalledTimes(phase === `before-start` ? 0 : 1)
      expect(download).not.toHaveBeenCalled()
    },
  )

  test.each([
    [`success`, undefined],
    [`success-mp4`, undefined, { stop_delay_ms: 6000 }],
    [`success-save`, undefined, { stop_delay_ms: 6000 }],
    [`success-size-scaled`, undefined, { fps: 1 / 60, stop_delay_ms: 40_000 }],
    [`save-error`, `folder write failed`],
    [`download-error`, `download failed`],
    [`timeout`, `MediaRecorder stop timed out after 30000ms`],
    [
      `timeout-size-cap`,
      `MediaRecorder stop timed out after 300000ms`,
      { fps: 1 / 6000, cleanup_delay_ms: 300_000 },
    ],
    [`step-error`, `step failed`],
    [`start-error`, `MediaRecorder error: encoder failed`],
    [`start-throw`, `start failed`],
    [`start-timeout`, `MediaRecorder start timed out after 5000ms`],
    [`stop-error`, `stop failed`],
    [`abort-step`, `cancelled`],
    [`abort-read`, `cancelled`],
    [`abort-start`, `cancelled`],
    [`abort-start-string`, `cancelled`],
    [`abort-delay`, `cancelled`],
    [`abort-stop`, `cancelled`],
    [`abort-stop-delayed`, `cancelled`, { stop_delay_ms: 6000, cleanup_delay_ms: 1000 }],
    [`abort-finish`, `cancelled`],
    [`restore-size-error`, `resize restore failed`],
    [`finish-error`, `restore failed`],
  ] as const)(`releases resources after %s`, async (outcome, error_message, settings?) => {
    const {
      fps = 24,
      stop_delay_ms = 0,
      cleanup_delay_ms = 30_000,
    }: { fps?: number; stop_delay_ms?: number; cleanup_delay_ms?: number } = settings ?? {}
    vi.useFakeTimers()
    const controller = new AbortController()
    const cancel = () =>
      controller.abort(outcome === `abort-start-string` ? `cancelled` : new Error(`cancelled`))
    const recorder_stop = vi.fn()
    const recorder_create = vi.fn()
    const success = outcome.startsWith(`success`)
    const format = outcome === `success-mp4` ? `mp4` : undefined
    // the video is 2x or 3x the viewer's 800x600 drawing buffer
    const [video_width, video_height] = format === `mp4` ? [2400, 1800] : [1600, 1200]
    const mime_type = format === `mp4` ? `video/mp4;codecs=av01` : `video/webm;codecs=av1`
    let recording_started = false
    let recording_started_at = 0
    let stop_started = 0
    let cleanup_delay = 0
    class MockMediaRecorder extends EventTarget {
      constructor(stream: MediaStream, options: MediaRecorderOptions) {
        super()
        recorder_create(stream, options)
      }
      static isTypeSupported(mime: string): boolean {
        return mime === mime_type
      }
      state: MediaRecorder[`state`] = `inactive`
      start = vi.fn(() => {
        this.state = `recording`
        if (outcome === `start-throw`) throw new Error(`start failed`)
        if (outcome.startsWith(`abort-start`)) setTimeout(cancel, 1)
        if (outcome === `start-timeout`) return
        // Cold encoders can start after the entire short trajectory would have finished.
        setTimeout(() => {
          if (outcome === `start-error`) {
            this.dispatchEvent(new ErrorEvent(`error`, { error: new Error(`encoder failed`) }))
            return
          }
          recording_started = true
          recording_started_at = performance.now()
          this.dispatchEvent(new Event(`start`))
          if (outcome === `abort-delay`) setTimeout(cancel, 1)
        }, 500)
      })
      stop = vi.fn(() => {
        if (!outcome.startsWith(`start-`) && !outcome.startsWith(`abort-start`))
          expect(recording_started, `do not stop before the encoder starts`).toBe(true)
        recorder_stop()
        stop_started = performance.now()
        if (outcome === `stop-error`) throw new Error(`stop failed`)
        this.state = `inactive`
        if (outcome === `abort-stop`) cancel()
        if (outcome === `abort-stop-delayed`) setTimeout(cancel, 1000)
        const finish = () => {
          this.dispatchEvent(
            Object.assign(new Event(`dataavailable`), { data: new Blob([`encoded frame`]) }),
          )
          if (!outcome.startsWith(`timeout`)) this.dispatchEvent(new Event(`stop`))
        }
        if (stop_delay_ms) setTimeout(finish, stop_delay_ms)
        else finish()
      })
    }
    vi.stubGlobal(`MediaRecorder`, MockMediaRecorder)

    const tracks = [
      { requestFrame: vi.fn(), stop: vi.fn() },
      { requestFrame: vi.fn(), stop: vi.fn() },
    ]
    const stream = {
      getVideoTracks: vi.fn().mockReturnValue([tracks[0]]),
      getTracks: vi.fn().mockReturnValue(tracks),
    }
    const { canvas, renderer } = make_canvas_with_renderer()
    const view = { scene: new Scene(), camera: new Camera() }
    // The exact device limit is valid; only larger dimensions must be refused.
    renderer.getContext().getConfiguration().device.limits.maxTextureDimension2D =
      format === `mp4` ? 2400 : 1600
    scene_registry.set(canvas, view)
    const completed_frames = success || outcome === `timeout-size-cap`
    const total_frames =
      completed_frames ||
      [`step-error`, `abort-step`, `abort-delay`, `abort-read`].includes(outcome)
        ? 2
        : 0
    if (total_frames) {
      canvas.width = 300
      canvas.height = 150
      renderer.getSize.mockReturnValue(new Vector2(300, 150))
    }
    let current_step = -1
    let rendered_step = -1
    const captured_steps: number[] = []
    renderer.render.mockImplementation(() => (rendered_step = current_step))
    const capture_canvas = {
      captureStream: vi.fn().mockReturnValue(stream),
      width: 0,
      height: 0,
      getContext: () => ({
        clearRect: vi.fn(),
        // recordings hold no transparency: they get the page color
        fillRect() {
          expect(this).toHaveProperty(`fillStyle`, `rgb(20 20 20)`)
        },
        drawImage: (source: HTMLCanvasElement) => {
          expect(source).toBe(canvas)
          captured_steps.push(rendered_step)
        },
      }),
    }
    vi.spyOn(document, `createElement`).mockReturnValue(
      capture_canvas as unknown as HTMLCanvasElement,
    )
    const expected_error = new Error(error_message)
    if (outcome === `restore-size-error`)
      renderer.setDrawingBufferSize.mockImplementation((width) => {
        if (width === 800) throw expected_error
      })
    const custom_save = outcome === `success-save` || outcome === `save-error`
    const on_save = vi.fn(async (_blob: Blob) => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      if (outcome === `save-error`) throw expected_error
    })
    if (outcome === `download-error`) {
      vi.mocked(download).mockImplementationOnce(() => {
        throw expected_error
      })
    }
    const read = Promise.withResolvers<undefined>()
    const on_step = vi.fn(async (step: number) => {
      canvas.width = 800
      canvas.height = 600
      renderer.getSize.mockReturnValue(new Vector2(800, 600))
      current_step = step
      if (outcome === `step-error` && step === 1) throw expected_error
      if (outcome === `abort-step` && step === 1) cancel()
      if (outcome === `abort-read` && step === 1) await read.promise
    })

    const export_promise = record_video(canvas, `test.WEBM`, {
      format,
      fps,
      total_frames,
      width: video_width,
      height: video_height,
      on_step,
      on_save: custom_save ? on_save : undefined,
      signal: controller.signal,
      on_finish: () => {
        cleanup_delay = performance.now() - stop_started
        expect(renderer.setDrawingBufferSize).toHaveBeenLastCalledWith(800, 600, 1)
        for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce()
        if (outcome === `abort-finish`) cancel()
        if (outcome === `finish-error`) throw expected_error
      },
    })
    const result = export_promise.catch((error: unknown) => error)
    if (success && stop_delay_ms && fps === 24) {
      await vi.advanceTimersByTimeAsync(6000)
      expect(recorder_stop).toHaveBeenCalledOnce()
      expect(download).not.toHaveBeenCalled()
      expect(on_save).not.toHaveBeenCalled()
      for (const track of tracks) expect(track.stop).not.toHaveBeenCalled()
      expect(renderer.setDrawingBufferSize).toHaveBeenLastCalledWith(
        video_width,
        video_height,
        1,
      )
    }
    if (outcome === `abort-read`) {
      await vi.advanceTimersByTimeAsync(600)
      expect(on_step).toHaveBeenLastCalledWith(1, controller.signal)
      cancel()
      expect(recorder_stop).toHaveBeenCalledOnce()
      read.resolve(undefined)
    }
    await vi.runAllTimersAsync()
    if (outcome.startsWith(`timeout`) || outcome === `abort-stop-delayed`)
      expect(cleanup_delay).toBe(cleanup_delay_ms)
    if (error_message) expect(await result).toEqual(expected_error)
    else {
      await expect(export_promise).resolves.toBeUndefined()
      // a video at its own size renders through a copy of the camera, at that aspect
      expect(renderer.render).toHaveBeenLastCalledWith(view.scene, expect.any(Camera))
      const container = format ?? `webm`
      if (custom_save) expect(on_save).toHaveBeenCalledExactlyOnceWith(expect.any(Blob))
      else
        expect(download).toHaveBeenCalledExactlyOnceWith(
          expect.any(Blob),
          `test.${container}`,
          `video/${container}`,
        )
      const blob = custom_save
        ? on_save.mock.calls[0][0]
        : vi.mocked(download).mock.calls[0][0]
      if (!(blob instanceof Blob)) throw new TypeError(`Expected a video Blob`)
      expect(blob.type).toBe(`video/${container}`)
      expect(await blob.text()).toBe(`encoded frame`)
    }

    expect(recorder_create).toHaveBeenCalledExactlyOnceWith(stream, {
      mimeType: mime_type,
      // 0.1 bit per pixel and frame, at least 1 Mbps
      videoBitsPerSecond: fps === 24 ? video_width * video_height * 2.4 : 1_000_000,
    })
    expect(recorder_stop).toHaveBeenCalledTimes(outcome === `stop-error` ? 2 : 1)
    expect(renderer.setDrawingBufferSize.mock.calls).toEqual([
      [video_width, video_height, 1],
      [800, 600, 1],
    ])
    expect(capture_canvas.captureStream).toHaveBeenCalledWith(fps)
    expect([capture_canvas.width, capture_canvas.height]).toEqual([video_width, video_height])
    expect(captured_steps).toEqual(completed_frames ? [0, 1] : total_frames ? [0] : [])
    if (outcome === `success`) {
      // Frame preparation fits inside each 24 FPS interval; it must not add another delay.
      expect(stop_started - recording_started_at).toBeLessThan(
        (total_frames * 1000) / fps + 10,
      )
    }
    expect(tracks[0].requestFrame).toHaveBeenCalledTimes(
      completed_frames ? 2 : total_frames ? 1 : 0,
    )
    expect(download).toHaveBeenCalledTimes(
      !custom_save && (success || outcome === `download-error`) ? 1 : 0,
    )
    expect(on_save).toHaveBeenCalledTimes(custom_save ? 1 : 0)
    for (const track of tracks) expect(track.stop).toHaveBeenCalledOnce()
  })
})
