// @vitest-environment happy-dom
// Stale renders must not write the viewer node; a context that never becomes ready
// must error instead of leaving a blank panel. Mock `./viewer` and @jupyterlab/*
// (@microsoft/fast throws outside a real browser); keep @lumino/widgets real.
import type { DocumentRegistry } from '@jupyterlab/docregistry'
import { beforeEach, expect, test, vi } from 'vite-plus/test'

const create_display = vi.fn((root: HTMLElement) => {
  root.textContent = `mounted`
  return { app: true }
})
const load_display = vi.fn(async () => {})
let finish_unmount: () => void = () => {}
const unmount = vi.fn(() => new Promise<void>((resolve) => (finish_unmount = resolve)))
const parse_in_worker = vi.fn(
  (
    _content: string,
    filename: string,
    _is_base64: boolean,
    _options: { signal: AbortSignal },
  ): Promise<unknown> => Promise.resolve({ type: `structure`, data: { sites: [] }, filename }),
)

vi.mock(`../src/viewer.ts`, () => ({ create_display, load_display, parse_in_worker, unmount }))
vi.mock(`@jupyterlab/ui-components`, () => ({
  LabIcon: class {
    constructor(public readonly options: { name: string; svgstr: string }) {}
  },
}))
vi.mock(`@jupyterlab/apputils`, () => ({ WidgetTracker: Object }))
vi.mock(`@jupyterlab/application`, () => ({ ILayoutRestorer: Symbol(`ILayoutRestorer`) }))
vi.mock(`@jupyterlab/docregistry`, () => ({
  ABCWidgetFactory: class {
    widgetCreated = { connect: vi.fn() }
    constructor(public readonly options: FactoryOptions) {}
  },
  Base64ModelFactory: Object,
  DocumentWidget: Object,
}))

type FactoryOptions = { modelName: string; fileTypes: string[]; defaultFor: string[] }
const { default: plugin, MatterVizViewer, MAX_PARSE_BYTES } = await import(`../src/index.ts`)
const { BASE64_FILE_TYPES, TEXT_FILE_TYPES } = await import(`../src/file-types.ts`)

// Handler is an arrow property, so the signal's thisArg can be ignored.
const make_signal = () => {
  const handlers = new Set<() => void>()
  return {
    connect: (handler: () => void) => handlers.add(handler),
    disconnect: (handler: () => void) => handlers.delete(handler),
    emit: () => {
      for (const handler of handlers) handler()
    },
  }
}

const make_context = (content: string, ready: Promise<void>) => {
  const contentChanged = make_signal()
  return {
    path: `structures/Li2O.cif`,
    ready,
    contentsModel: { format: `text` },
    model: { contentChanged, toString: () => content },
    set_content: (next: string) => {
      content = next
      contentChanged.emit()
    },
  }
}

const new_viewer = (context: ReturnType<typeof make_context>) =>
  new MatterVizViewer(context as unknown as DocumentRegistry.Context)

beforeEach(() => vi.clearAllMocks())

test.each([`x`, `€`, `😀`])(
  `an oversize %s file's error must not clobber a newer render`,
  async (character) => {
    const context = make_context(`data`, Promise.resolve())
    const viewer = new_viewer(context)
    await vi.waitFor(() => expect(create_display).toHaveBeenCalledTimes(1))
    expect(parse_in_worker).toHaveBeenCalledExactlyOnceWith(
      `data`,
      `Li2O.cif`,
      false,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )

    // Size guard unmounts before writing its error.
    const { length: character_bytes } = new TextEncoder().encode(character)
    context.set_content(character.repeat(Math.floor(MAX_PARSE_BYTES / character_bytes) + 1))
    await vi.waitFor(() => expect(unmount).toHaveBeenCalledTimes(1))

    // Newer render wins while that unmount is still in flight.
    context.set_content(`data`)
    await vi.waitFor(() => expect(create_display).toHaveBeenCalledTimes(2))

    finish_unmount()
    await Promise.resolve()

    expect(viewer.node.querySelector(`.mv-file-viewer-error`)).toBeNull()
    expect(viewer.node.textContent).toBe(`mounted`)
    // The oversize revision never reached the parser; disposing aborts the last parse
    expect(parse_in_worker).toHaveBeenCalledTimes(2)
    const last_signal = parse_in_worker.mock.calls.at(-1)?.[3]?.signal
    viewer.dispose()
    expect(last_signal?.aborted).toBe(true)
  },
)

// Jupyter's contents API sends base64 as 76-column lines (Python's base64.encodebytes)
test.each([false, true])(
  `base64 padding (76-column wrapped: %s) does not push an exactly-at-limit file over the cap`,
  async (wrapped) => {
    // 100 MiB leaves one byte in the final base64 quartet (two padding characters).
    const payload = `${`A`.repeat(Math.ceil(MAX_PARSE_BYTES / 3) * 4 - 2)}==`
    const content = wrapped ? `${payload.replaceAll(/.{76}/g, `$&\n`)}\n` : payload
    const context = make_context(content, Promise.resolve())
    context.contentsModel.format = `base64`
    const viewer = new_viewer(context)
    try {
      await vi.waitFor(() => expect(create_display).toHaveBeenCalledOnce())
      expect(parse_in_worker).toHaveBeenCalledExactlyOnceWith(
        content,
        `Li2O.cif`,
        true,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      )
    } finally {
      viewer.dispose()
    }
  },
)

test(`a context that fails to become ready reports the failure`, async () => {
  const context = make_context(`data`, Promise.reject(new Error(`File not found`)))
  const viewer = new_viewer(context)

  await vi.waitFor(() =>
    expect(viewer.node.querySelector(`.mv-file-viewer-error`)).not.toBeNull(),
  )
  expect(viewer.node.textContent).toContain(`Cannot display Li2O.cif`)
  expect(viewer.node.textContent).toContain(`File not found`)
  expect(create_display).not.toHaveBeenCalled()
  viewer.dispose()
})

test(`a viewer that failed to load is loaded again by the next render`, async () => {
  vi.resetModules()
  vi.doMock(`../src/viewer.ts`, () => Promise.reject(new Error(`offline`)))
  const fresh = await import(`../src/index.ts`)
  const context = make_context(`data`, Promise.resolve())
  const viewer = new fresh.MatterVizViewer(context as unknown as DocumentRegistry.Context)
  await vi.waitFor(() => expect(viewer.node.textContent).toContain(`Cannot display Li2O.cif`))
  vi.doMock(`../src/viewer.ts`, () => ({
    create_display,
    load_display,
    parse_in_worker,
    unmount,
  }))
  context.set_content(`data`)
  await vi.waitFor(() => expect(viewer.node.textContent).toBe(`mounted`))
  viewer.dispose()
})

test.each([`superseded`, `disposed`, `load failure`, `mount failure`] as const)(
  `releases an unmounted trajectory after %s`,
  async (reason) => {
    const pending = Promise.withResolvers<unknown>()
    parse_in_worker.mockReturnValueOnce(pending.promise)
    const context = make_context(`data`, Promise.resolve())
    const viewer = new_viewer(context)
    await vi.waitFor(() => expect(parse_in_worker).toHaveBeenCalledOnce())
    if (reason === `disposed`) viewer.dispose()
    else if (reason === `superseded`) {
      context.set_content(`new data`)
      await vi.waitFor(() => expect(create_display).toHaveBeenCalledOnce())
    } else if (reason === `load failure`) {
      load_display.mockRejectedValueOnce(new Error(`load failed`))
    } else {
      create_display.mockImplementationOnce(() => {
        throw new Error(`mount failed`)
      })
    }
    const dispose = vi.fn()
    pending.resolve({ type: `trajectory`, data: { dispose }, filename: `movie.xyz` })
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
    // a discarded result loads no viewer code
    expect(load_display).toHaveBeenCalledTimes(reason === `disposed` ? 0 : 1)
    expect(create_display).toHaveBeenCalledTimes(
      reason === `disposed` || reason === `load failure` ? 0 : 1,
    )
    viewer.dispose()
    finish_unmount()
  },
)

// JSON and HDF5 stay "Open With" entries: defaultFor would displace Lab's own JSON viewer and
// claim every Keras/NetCDF4 .h5
test(`activate registers every file type and one text and one binary factory`, () => {
  const methods = [`addFileType`, `getModelFactory`, `addModelFactory`, `addWidgetFactory`]
  const docRegistry = Object.fromEntries(methods.map((method) => [method, vi.fn()]))
  void plugin.activate({ docRegistry } as never, null)
  const names = (specs: { name: string }[]) => specs.map(({ name }) => name)
  const registered = docRegistry.addFileType.mock.calls.map(([spec]) => spec)
  expect(names(registered)).toEqual(names([...TEXT_FILE_TYPES, ...BASE64_FILE_TYPES]))
  expect(docRegistry.addModelFactory).toHaveBeenCalledOnce()
  const [text, binary]: FactoryOptions[] = docRegistry.addWidgetFactory.mock.calls.map(
    ([factory]) => factory.options,
  )
  expect([text.modelName, binary.modelName]).toEqual([`text`, `base64`])
  expect([text.fileTypes, binary.fileTypes]).toEqual([
    expect.arrayContaining([`json`]),
    expect.arrayContaining([`matterviz-h5`, `matterviz-hdf5`]),
  ])
  const opt_in = /^(?:json|matterviz-h5|matterviz-hdf5)$/
  expect(
    [...text.defaultFor, ...binary.defaultFor].filter((name) => opt_in.test(name)),
  ).toEqual([])
})
