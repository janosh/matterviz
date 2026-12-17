// Shared Svelte wiring for viewer convenience inputs. Acquisition and parsing stay in
// open_material; viewers only validate and commit the typed result they understand.
import type { FileLoadCallback } from '#lib/io/index.ts'
import { raw_file_drop_zone } from '#lib/io/file-drop.ts'
import { to_error } from 'svelte-widgets/utils'
import { untrack } from 'svelte'
import type { MaterialSource, OpenedMaterial } from './open.ts'
import {
  deliver_raw_file,
  MaterialOpenError,
  open_material,
  source_provenance,
} from './open.ts'

export interface MaterialLoaderInputs<Value> {
  prefer_structure?: boolean
  source: () => MaterialSource | undefined
  current_value: () => Value | undefined
  allow_file_drop: () => boolean
  on_file_drop?: () => FileLoadCallback | undefined
  set_loading?: (loading: boolean) => void
  set_error: (message: string | undefined) => void
  set_dragover?: (over: boolean) => void
  commit: (opened: OpenedMaterial) => void
  report_error: (message: string, metadata?: Partial<OpenedMaterial[`provenance`]>) => void
}

// `url` marks a URL load, so its completion claims ownership of the URL
type LoadOptions = {
  url?: string
  drop?: boolean
  commit?: (opened: OpenedMaterial) => void
  is_current?: () => boolean
}

class MaterialCommitError extends Error {
  constructor(
    message: string,
    readonly provenance: OpenedMaterial[`provenance`],
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'MaterialCommitError'
  }
}

export function create_material_loader<Value>(inputs: MaterialLoaderInputs<Value>) {
  let active_controller: AbortController | undefined
  // A drop batch and a source load each hold the spinner; it goes off once neither runs, so
  // a superseded drop's batch ending cannot hide a newer URL load still in flight
  let batch_loading = false
  let source_loading = false
  const sync_loading = (): void => inputs.set_loading?.(batch_loading || source_loading)
  let loaded_url: string | undefined
  // Set once this loader has produced a value, so the viewer's own edits to it (and the proxy
  // a bindable hands back) still read as ours. Only a value present before we produced one
  // belongs to the caller and cancels the fetch.
  let loader_owns_value = false

  const cancel_load = (): void => {
    active_controller?.abort()
    active_controller = undefined
    source_loading = false
    sync_loading()
  }

  // The drop zone owns loading indicators and error reporting across its whole batch.
  const load = async (source: MaterialSource, opts: LoadOptions = {}): Promise<void> => {
    const { url, drop = false, is_current } = opts
    active_controller?.abort()
    const controller = new AbortController()
    active_controller = controller
    const stale = () => controller !== active_controller || (is_current && !is_current())
    source_loading = !drop
    sync_loading()
    inputs.set_error(undefined)
    try {
      const on_file_drop = !opts.commit && inputs.on_file_drop?.()
      if (on_file_drop) {
        await deliver_raw_file(source, on_file_drop, controller.signal)
        if (controller !== active_controller) return
      } else {
        const opened = await open_material(source, {
          signal: controller.signal,
          prefer_structure: inputs.prefer_structure,
        })
        if (stale()) return opened.dispose()
        try {
          const commit = opts.commit ?? inputs.commit
          commit(opened)
        } catch (error) {
          // The value is stored before the host is notified, so a throwing on_file_load is the
          // host's failure: keep the value and let the URL go on owning it
          loader_owns_value = true
          if (url) loaded_url = url
          throw new MaterialCommitError(
            `on_file_load failed for ${opened.filename}: ${to_error(error).message}`,
            opened.provenance,
            { cause: error },
          )
        } finally {
          opened.dispose()
        }
        loader_owns_value = true
      }
      if (url) loaded_url = url
    } catch (error) {
      if (controller.signal.aborted || (!(error instanceof MaterialCommitError) && stale()))
        return
      // Before a payload is parsed it has no logical filename, so fall back to what the source
      // says about itself: on_error must always name the payload that failed
      const metadata =
        error instanceof MaterialOpenError || error instanceof MaterialCommitError
          ? error.provenance
          : source_provenance(source)
      const filename = metadata.filename ?? metadata.source_filename
      const message =
        error instanceof MaterialOpenError && error.stage === `parse`
          ? `Failed to parse ${filename ?? `material`}: ${error.message}`
          : to_error(error).message
      if (!drop) return inputs.report_error(message, { ...metadata, filename })
      throw error instanceof MaterialOpenError
        ? new Error(error.message, { cause: error })
        : error
    } finally {
      if (controller === active_controller) {
        active_controller = undefined
        source_loading = false
        sync_loading()
      }
    }
  }

  $effect(() => {
    const source = inputs.source()
    const url =
      typeof source === `string` || source instanceof URL ? String(source) : undefined
    if (!url) {
      cancel_load()
      loaded_url = undefined
      loader_owns_value = false
      if (source) void untrack(() => load(source))
      return
    }
    // A host on_file_drop owns the value, so it is neither read (reading it would subscribe
    // this effect to every host write and refetch the same URL) nor treated as a cancel
    if (
      !inputs.on_file_drop?.() &&
      inputs.current_value() !== undefined &&
      !loader_owns_value
    ) {
      cancel_load()
      return
    }
    if (loaded_url === url) return
    void untrack(() => load(url, { url }))
  })

  $effect(() => cancel_load)

  const drop_zone = raw_file_drop_zone({
    allow: inputs.allow_file_drop,
    on_drop: (source) => load(source, { drop: true }),
    on_error: (message) => inputs.report_error(message),
    on_dragover: inputs.set_dragover,
    set_loading: (loading) => {
      batch_loading = loading
      sync_loading()
    },
  })
  // Subdocuments share cancellation, loading state and error handling with file opens.
  return Object.assign(drop_zone, { load })
}
