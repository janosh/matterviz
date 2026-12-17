import type { IsosurfaceResult } from './types.ts'

// The colored level that scalars in a geometry reply were requested for
type Mesh = IsosurfaceResult & { scalars_key?: string }

// Each signed host request has its own key. Local levels of the same volume share one
// worker job, so moving a slider queues the latest levels without starving that worker.
export function create_surface_requests(refresh: () => void, fail: (error: unknown) => void) {
  // Missing keys need work. A failure is null. A valid empty mesh has zero vertices.
  const results = new Map<string, Mesh | null>()
  const pending = new Map<string, AbortController>()
  let queued = false
  // Collect simultaneous replies without waiting an extra animation frame.
  function notify() {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (results.size) refresh()
    })
  }

  // Only live requests can publish, even if a host ignores abort and the key is reused.
  async function run(
    job: string,
    compute: (signal: AbortSignal) => Promise<Mesh[]> | Mesh[],
    keys = [job],
  ) {
    if (pending.has(job)) return
    const controller = new AbortController()
    const { signal } = controller
    pending.set(job, controller)
    let async_job = false
    try {
      let meshes = compute(signal)
      if (!Array.isArray(meshes)) {
        async_job = true
        meshes = await meshes
      }
      if (meshes.length !== keys.length) throw new RangeError(`Incomplete surface batch`)
      if (!signal.aborted) {
        for (const [idx, key] of keys.entries()) results.set(key, meshes[idx])
      }
    } catch (error) {
      if (signal.aborted) return
      for (const key of keys) results.set(key, null)
      fail(error)
    } finally {
      if (!signal.aborted) {
        pending.delete(job)
        if (async_job) notify()
      }
    }
  }

  function retain(live: Set<string>, displayed: string[] = []) {
    for (const [job, controller] of pending) {
      if (live.has(job)) continue
      pending.delete(job)
      controller.abort()
    }
    const kept = new Set(displayed)
    for (const key of results.keys()) if (!live.has(key) && !kept.has(key)) results.delete(key)
  }

  return {
    results,
    run,
    retain,
    get busy() {
      return pending.size > 0
    },
  }
}
