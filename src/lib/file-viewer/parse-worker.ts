// Module worker for file parsing. TrajectoryRun instances stay in this worker and cross the
// boundary as a summary plus a MessagePort implementing read_frame/collect_positions.
// oxlint-disable eslint-plugin-unicorn/require-post-message-target-origin
import type { ParseProgress } from '#lib/trajectory/index.ts'
import { Hdf5GroupSelectionRequiredError } from '#lib/trajectory/parse/index.ts'
import { summarize_run } from '#lib/trajectory/run.ts'
import { dispose_run_port, serve_run_over_port } from '#lib/trajectory/runs/worker.ts'
import { to_error } from 'svelte-widgets/utils'
import type { ParseWorkerRequest, ParseWorkerResponse } from './parse-worker-protocol.ts'
import { parse_file_content, type ParseResult } from './parse.ts'

const prepare_parse_result = (
  identifier: number,
  result: ParseResult,
): { response: ParseWorkerResponse; transfer: Transferable[] } => {
  if (result.type !== `trajectory`) {
    // Moved, not copied: a CHGCAR grid is tens of MB, which a copy holds twice until GC.
    // A Set, since a buffer listed twice makes postMessage throw DataCloneError.
    const volumes =
      result.type === `isosurface`
        ? result.data.volumes
        : result.type === `structure`
          ? (result.prediction?.volumes ?? [])
          : []
    const buffers = new Set(volumes.map(({ values }) => values.buffer as ArrayBuffer))
    return { response: { id: identifier, result }, transfer: [...buffers] }
  }
  const run = result.data
  const run_port = serve_run_over_port(run)
  return {
    response: { id: identifier, result: { ...result, data: summarize_run(run) }, run_port },
    transfer: [run_port],
  }
}

export const handle_parse_worker_request = async (
  request: ParseWorkerRequest,
  on_progress?: (progress: ParseProgress) => void,
): Promise<{ response: ParseWorkerResponse; transfer: Transferable[] }> => {
  const { id: identifier, filename } = request
  try {
    const result = await parse_file_content(
      request.content,
      filename,
      request.is_base64,
      request.load_options,
      on_progress,
    )
    return prepare_parse_result(identifier, result)
  } catch (error) {
    return {
      response: {
        id: identifier,
        error: to_error(error).message,
        ...(error instanceof Hdf5GroupSelectionRequiredError && {
          hdf5_group_paths: error.groups,
        }),
      },
      transfer: [],
    }
  }
}

// Any first message marks the worker started, so a later crash isn't taken for a load failure
self.postMessage({ id: -1 } satisfies ParseWorkerResponse)

self.addEventListener(`message`, (event: MessageEvent<ParseWorkerRequest>) => {
  const { id: identifier } = event.data
  void (async () => {
    const on_progress = (progress: ParseProgress): void =>
      self.postMessage({ id: identifier, progress } satisfies ParseWorkerResponse)
    const { response, transfer } = await handle_parse_worker_request(event.data, on_progress)
    try {
      self.postMessage(response, { transfer })
    } catch (error) {
      dispose_run_port(response.run_port)
      self.postMessage({
        id: identifier,
        error: `Failed to clone parse result: ${to_error(error).message}`,
      })
    }
  })()
})
