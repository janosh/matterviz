// A run served over a MessagePort: the worker keeps the real run (and with it the source
// bytes or HDF5 handle) and answers read_frame / collect_positions requests; the client side
// is itself a TrajectoryRun whose dispose() releases the port and lets the caller stop the
// worker once nothing else uses it.
import {
  frame_transfers,
  type FrameChannels,
  type NumericFrame,
  type VectorMaxima,
} from '../frame.ts'
import type { DisplayFrame, FramePreparation } from '../prepare.ts'
import { FramePreparer, display_frame_transfers } from '../prepare.ts'
import { to_error } from 'svelte-widgets/utils'
import { position_stream_transferables } from '../helpers.ts'
import type {
  CollectPositionsOptions,
  ParseProgress,
  PositionStreamOptions,
  TrajectoryMetadata,
  TrajectoryPositionStream,
} from '../index.ts'
import type { TrajectoryRun, TrajectoryRunSummary } from '../run.ts'
import { assert_frame_idx, disposed_error, run_fields_from_summary } from '../run.ts'
import { mirror_warning_collector, post_new_warnings } from '../parse/shared.ts'
import type { HotspotProgress, HotspotRequest, HotspotResult } from '../hotspots.ts'

type RunPortMethod =
  | `read_frame`
  | `prepare_frame`
  | `compute_hotspots`
  | `hotspot_ack`
  | `collect_positions`
  | `abort`
  | `dispose`

interface RunPortRequest {
  id: number
  method: RunPortMethod
  args: unknown[]
}

type RunPortReply =
  | { id: number; result?: unknown; error?: string; progress?: ParseProgress }
  | { id: number; hotspot: { kind: `preview` | `partial`; result: HotspotResult } }
  // Unsolicited: progressive property rows and new warnings of the served run
  | { properties: TrajectoryMetadata[]; complete: boolean }
  | { vector_maxima_settled: true; vector_max_magnitudes?: VectorMaxima }
  | { warnings: readonly string[] }

const abort_error = (): DOMException => new DOMException(`Request aborted`, `AbortError`)
const hotspot_transfers = ({ energy, population, dof, occupied_frames }: HotspotResult) =>
  [energy, population, dof, occupied_frames].map(({ buffer }) => buffer)

// Worker side. Returns the port to transfer to the client; the run is disposed when the
// client sends `dispose` or the port becomes unusable.
export const serve_run_over_port = (run: TrajectoryRun): MessagePort => {
  const channel = new MessageChannel()
  const { port1 } = channel
  let served: TrajectoryRun | null = run
  const controllers = new Map<number, AbortController>()
  const hotspot_receipts = new Map<number, () => void>()
  let queue = Promise.resolve()
  let hotspot_queue = Promise.resolve()
  let hotspot_controller: AbortController | undefined
  const preparer = new FramePreparer()
  const unsubscribe = run.properties.subscribe((batch, complete) =>
    post({ properties: batch, complete }),
  )
  const unsubscribe_maxima = run.properties.subscribe_vector_maxima((vector_max_magnitudes) =>
    post({ vector_maxima_settled: true, vector_max_magnitudes }),
  )
  const unsubscribe_warnings = post_new_warnings(run, (warnings) => post({ warnings }))
  const dispose = (): void => {
    unsubscribe()
    unsubscribe_maxima()
    unsubscribe_warnings?.()
    for (const controller of controllers.values()) controller.abort(abort_error())
    controllers.clear()
    try {
      served?.dispose()
    } finally {
      served = null
      port1.close()
    }
  }
  function post(reply: RunPortReply, transfer: Transferable[] = []): void {
    if (!served) return
    try {
      port1.postMessage(reply, { transfer })
    } catch (error) {
      if (`id` in reply) {
        try {
          port1.postMessage({ id: reply.id, error: to_error(error).message })
        } catch {
          // The port itself is unusable; disposal below releases the retained source
        }
      }
      dispose()
    }
  }
  port1.addEventListener(`message`, (event: MessageEvent<RunPortRequest>) => {
    const { id: identifier, method, args } = event.data
    if (method === `dispose` || !served) return dispose()
    if (method === `abort`) return controllers.get(Number(args[0]))?.abort(abort_error())
    if (method === `hotspot_ack`) return hotspot_receipts.get(identifier)?.()
    const controller = new AbortController()
    controllers.set(identifier, controller)
    const execute = async () => {
      const active = served
      if (!active) return
      if (controller.signal.aborted) {
        controllers.delete(identifier)
        return post({ id: identifier, error: `Request aborted` })
      }
      try {
        if (method === `read_frame` || method === `prepare_frame`) {
          const channels =
            method === `prepare_frame`
              ? (args[1] as FramePreparation).channels
              : (args[1] as FrameChannels | undefined)
          const frame = await active.read_frame(Number(args[0]), controller.signal, channels)
          controller.signal.throwIfAborted()
          const prepared =
            method === `prepare_frame`
              ? preparer.prepare(frame, args[1] as FramePreparation)
              : undefined
          const display = prepared?.frame ?? frame
          // Runs may retain numeric snapshots (including memory frames and preview data).
          // Transfer a copy rather than detach a buffer still owned by another consumer.
          const packet = {
            ...display,
            coordinates:
              display.coordinates === frame.coordinates
                ? frame.coordinates.slice()
                : display.coordinates,
            sites: frame.sites instanceof Uint8Array ? frame.sites.slice() : frame.sites,
            ...(frame.scalar_columns && {
              scalar_columns: Object.fromEntries(
                Object.entries(frame.scalar_columns).map(([key, column]) => [
                  key,
                  column.slice(),
                ]),
              ),
            }),
          }
          if (prepared) {
            prepared.frame = packet
            post({ id: identifier, result: prepared }, display_frame_transfers(prepared))
          } else post({ id: identifier, result: packet }, frame_transfers(packet))
        } else if (method === `compute_hotspots`) {
          if (!active.compute_hotspots) throw new Error(`Run cannot calculate hotspots`)
          // Only one snapshot can be in flight, even when the viewer is busy or hidden.
          const update = (
            kind: `preview` | `partial`,
            snapshot: HotspotResult,
          ): Promise<void> => {
            controller.signal.throwIfAborted()
            return new Promise((resolve, reject) => {
              const finish = (error?: DOMException): void => {
                hotspot_receipts.delete(identifier)
                controller.signal.removeEventListener(`abort`, abort)
                if (error) reject(error)
                else resolve()
              }
              const abort = () => finish(abort_error())
              hotspot_receipts.set(identifier, finish)
              controller.signal.addEventListener(`abort`, abort, { once: true })
              post(
                { id: identifier, hotspot: { kind, result: snapshot } },
                hotspot_transfers(snapshot),
              )
            })
          }
          const result = await active.compute_hotspots({
            ...(args[0] as HotspotRequest),
            signal: controller.signal,
            on_progress: (progress) => post({ id: identifier, progress }),
            on_preview:
              args[1] === true ? (snapshot) => update(`preview`, snapshot) : undefined,
            on_partial:
              args[2] === true ? (snapshot) => update(`partial`, snapshot) : undefined,
          })
          post({ id: identifier, result }, hotspot_transfers(result))
        } else if (method === `collect_positions`) {
          if (!active.collect_positions) throw new Error(`Run cannot collect positions`)
          const stream = await active.collect_positions({
            ...(args[0] as PositionStreamOptions | undefined),
            on_progress: (progress) => post({ id: identifier, progress }),
            signal: controller.signal,
          })
          post({ id: identifier, result: stream }, position_stream_transferables(stream))
        } else throw new Error(`Unsupported run port method: ${String(method)}`)
      } catch (error) {
        post({ id: identifier, error: to_error(error).message })
      } finally {
        controllers.delete(identifier)
      }
    }
    // Hotspot scans yield between numeric batches. They must not reserve the serial frame
    // queue for the whole trajectory; interactive reads and cancellation get each next turn.
    if (method === `compute_hotspots`) {
      hotspot_controller?.abort(abort_error())
      hotspot_controller = controller
      hotspot_queue = hotspot_queue.then(execute)
    } else queue = queue.then(execute)
  })
  port1.start()
  return channel.port2
}

// Best-effort release for a port the client never bound (stale reply, clone failure)
export const dispose_run_port = (port: MessagePort | undefined): void => {
  if (!port) return
  try {
    port.postMessage({ id: 0, method: `dispose`, args: [] } satisfies RunPortRequest)
  } catch {
    // Port may already be closed / detached
  }
  port.close()
}

// A worker-backed run always prepares display frames next to its decoder.
export type WorkerRun = TrajectoryRun & Required<Pick<TrajectoryRun, `prepare_frame`>>

// Client side. `release` runs once on dispose (or a port failure) and is where the caller
// releases the worker that owns the other end.
export const worker_run = (
  port: MessagePort,
  summary: TrajectoryRunSummary,
  release: () => void = () => {},
): WorkerRun => {
  const fields = run_fields_from_summary(summary)
  const { properties } = fields
  const warnings = mirror_warning_collector(summary.warnings)
  let next_id = 0
  let disposed_reason: Error | null = null
  type Pending = {
    settle: (value?: unknown, error?: Error) => void
    on_progress?: (progress: ParseProgress) => void
    on_hotspot?: (update: {
      kind: `preview` | `partial`
      result: HotspotResult
    }) => void | Promise<void>
    cancel: (reason: Error) => void
  }
  const pending = new Map<number, Pending>()
  const dispose = (reason = disposed_error(`Worker-served trajectory`)): void => {
    if (disposed_reason) return
    disposed_reason = reason
    for (const request of pending.values()) request.settle(undefined, reason)
    try {
      properties.close()
    } finally {
      try {
        dispose_run_port(port)
      } finally {
        release()
      }
    }
  }
  port.addEventListener(`message`, (event: MessageEvent<RunPortReply>) => {
    const reply = event.data
    if (`properties` in reply) {
      if (!properties.complete) properties.deliver(reply.properties, reply.complete, `Worker`)
      return
    }
    if (`vector_maxima_settled` in reply)
      return properties.settle_vector_maxima(reply.vector_max_magnitudes)
    if (`warnings` in reply) return warnings.receive(reply.warnings)
    const request = pending.get(reply.id)
    if (!request) return
    try {
      if (`hotspot` in reply) {
        void Promise.resolve(request.on_hotspot?.(reply.hotspot))
          .then(() => {
            if (pending.has(reply.id))
              port.postMessage({
                id: reply.id,
                method: `hotspot_ack`,
                args: [],
              } satisfies RunPortRequest)
          })
          .catch((error: unknown) => request.cancel(to_error(error)))
      } else if (reply.progress) request.on_progress?.(reply.progress)
      else request.settle(reply.result, reply.error ? new Error(reply.error) : undefined)
    } catch (error) {
      request.cancel(to_error(error))
    }
  })
  port.addEventListener(`messageerror`, () =>
    dispose(new Error(`Worker-served trajectory reply failed to deserialize`)),
  )
  port.start()

  const rpc = <Result>(
    method: RunPortMethod,
    args: unknown[],
    signal?: AbortSignal,
    on_progress?: (progress: ParseProgress) => void,
    on_hotspot?: Pending[`on_hotspot`],
  ): Promise<Result> => {
    if (disposed_reason) return Promise.reject(disposed_reason)
    if (signal?.aborted) return Promise.reject(to_error(signal.reason ?? abort_error()))
    return new Promise<Result>((resolve, reject) => {
      const identifier = next_id++
      const settle = (value?: unknown, error?: Error): void => {
        if (!pending.delete(identifier)) return
        signal?.removeEventListener(`abort`, on_abort)
        if (error) reject(error)
        else resolve(value as Result)
      }
      const cancel = (reason: Error): void => {
        if (!pending.has(identifier)) return
        try {
          port.postMessage({
            id: next_id++,
            method: `abort`,
            args: [identifier],
          } satisfies RunPortRequest)
        } catch {
          // Aborting a request on a dead port changes nothing
        }
        settle(undefined, reason)
      }
      const on_abort = (): void => cancel(to_error(signal?.reason ?? abort_error()))
      pending.set(identifier, { settle, on_progress, on_hotspot, cancel })
      signal?.addEventListener(`abort`, on_abort, { once: true })
      try {
        port.postMessage({ id: identifier, method, args } satisfies RunPortRequest)
      } catch (error) {
        dispose(to_error(error))
      }
    })
  }

  return {
    ...fields,
    ...(summary.has_compute_hotspots && {
      compute_hotspots: ({
        signal,
        on_progress,
        on_preview,
        on_partial,
        ...options
      }: HotspotRequest) =>
        rpc<HotspotResult>(
          `compute_hotspots`,
          [options, Boolean(on_preview), Boolean(on_partial)],
          signal,
          (progress) => on_progress?.(progress as HotspotProgress),
          ({ kind, result }) => (kind === `preview` ? on_preview : on_partial)?.(result),
        ),
    }),
    // Keep the snapshot unproxied when Svelte binds the run to reactive state.
    get preview() {
      return summary.preview
    },
    subscribe_warnings: warnings.subscribe,
    read_frame: (frame_idx, signal, channels) => {
      assert_frame_idx(summary, frame_idx)
      return rpc<NumericFrame>(`read_frame`, [frame_idx, channels], signal)
    },
    prepare_frame: (frame_idx, preparation, signal) => {
      assert_frame_idx(summary, frame_idx)
      return rpc<DisplayFrame>(`prepare_frame`, [frame_idx, preparation], signal)
    },
    ...(summary.has_collect_positions && {
      // Only the cloneable sweep options cross the port; progress and abort travel as
      // port messages
      collect_positions: ({ on_progress, signal, ...options }: CollectPositionsOptions = {}) =>
        rpc<TrajectoryPositionStream>(`collect_positions`, [options], signal, on_progress),
    }),
    dispose: () => dispose(),
  }
}
