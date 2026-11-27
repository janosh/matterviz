import type { Component, Snippet } from 'svelte'
import type { StructureSettings } from './settings.ts'
import type { ImageAtomCompletion } from './pbc.ts'
import type { AnyStructure } from './index.ts'
import {
  copy_prediction_input,
  copy_prediction_overlay,
  copy_prediction_provenance,
  type StructureToolGeometry,
  type StructureToolOverlay,
  type StructureToolPrediction,
  type StructureToolProvenance,
} from './prediction.ts'

export { prediction_to_json, prediction_from_json } from './prediction.ts'
export type {
  StructureToolVolume,
  StructureToolGeometry,
  StructureToolOverlay,
  StructureToolPrediction,
  StructureToolProvenance,
} from './prediction.ts'

// The host lends a full-size view without unmounting the tool that owns the computation.
export interface StructureToolViewProps {
  scene_props: StructureSettings
  supercell_scaling: string
  show_image_atoms: boolean
  image_atom_completion: ImageAtomCompletion
}
export interface StructureToolView {
  // Transient visuals that replace the viewer without exporting them.
  content?: Snippet<[StructureToolViewProps]>
}
// One computation over a captured copy of the viewer's input. A run belongs to the structure
// object it started on: assigning a new `structure` (other than via replace_input), starting
// another run or unmounting aborts `signal`, after which every callback is a silent no-op.
// In-place edits of the input are not observed.
export interface StructureToolRun {
  id: number
  structure: AnyStructure
  signal: AbortSignal
  // Publish the run's output (null clears it). Republished volume IDs keep their surfaces; the
  // first new field (an ID not published before) gets a default surface only while no
  // published field has one.
  on_overlay: (overlay: StructureToolOverlay | null) => void
  on_view: (view: StructureToolView | null) => void
  // Adopt `geometry` as the viewer's input in one undoable edit (undo clears this run's
  // output, redo restores it). The run stays current with `structure` updated and its
  // prediction rebased onto the new input, minus `geometry`. Invalid geometry throws a
  // TypeError without writing. A no-op once the run is no longer current.
  replace_input: (geometry: StructureToolGeometry) => void
  // Clear just the result/view, or cancel the computation and clear both.
  clear: () => void
  cancel: () => void
}
export type StructureToolProps = {
  structure: AnyStructure
  // Accepted (non-transient) results and reopened prediction files; hiding visual output
  // never removes this snapshot.
  prediction: StructureToolPrediction | null
  overlay_visible: boolean
  // Toggle drawing predicted properties, geometry and fields without discarding the result or
  // its edited surfaces
  set_overlay_visible: (visible: boolean) => void
  start_run: (provenance: StructureToolProvenance) => StructureToolRun
}

// Each mounted viewer owns its controller. Guards also run synchronously on callbacks, so
// an input change cannot race the effect that aborts the old computation.
export function create_structure_tool_controller(
  get_structure: () => AnyStructure | null | undefined,
  get_owner: () => unknown,
  on_prediction: (prediction: StructureToolPrediction | null) => void,
  on_view: (view: StructureToolView | null) => void,
  // Synchronously writes validated geometry into the input and rebases `run_id`'s output.
  on_replace_input: (geometry: StructureToolGeometry, run_id: number) => void,
) {
  let current: { abort: AbortController; is_current: () => boolean } | undefined
  let next_id = 0
  let disposed = false
  const clear = (): void => {
    on_prediction(null)
    on_view(null)
  }
  const invalidate = (): void => {
    const previous = current
    current = undefined
    clear()
    previous?.abort.abort()
  }
  return {
    start_run(provenance: StructureToolProvenance): StructureToolRun {
      // Reassigned when the run replaces its own input, so it stays current.
      let structure = get_structure()
      const owner = get_owner()
      if (disposed || !owner || !structure)
        throw new Error(`Cannot start a host run without a mounted, enabled structure viewer`)
      let input = copy_prediction_input(structure)
      const captured_provenance = copy_prediction_provenance(provenance)
      const previous = current
      const stale_output = previous && !previous.is_current()
      const abort = new AbortController()
      const identifier = ++next_id
      const signal = abort.signal
      const is_current = (): boolean =>
        !disposed &&
        !signal.aborted &&
        current?.abort === abort &&
        get_owner() === owner &&
        get_structure() === structure
      current = { abort, is_current }
      // A same-turn input/tool change may precede the invalidation effect. Only retain
      // previous output (and its appearance) when it still belongs to this input and tool.
      if (stale_output) on_prediction(null)
      // A previous view may close over its aborted run. Return before starting new work.
      on_view(null)
      // Abort listeners can synchronously start another run; it must retain ownership.
      previous?.abort.abort()
      const run: StructureToolRun = {
        id: identifier,
        structure: structuredClone(input),
        signal,
        on_overlay(overlay) {
          if (!is_current()) return
          if (overlay === null) return on_prediction(null)
          on_prediction({
            ...copy_prediction_overlay(overlay, input),
            input,
            run_id: identifier,
            provenance: captured_provenance,
          })
        },
        on_view(view) {
          if (is_current()) on_view(view)
        },
        replace_input(geometry) {
          if (!is_current()) return
          // Validates and copies, so a host cannot mutate the written positions afterwards.
          const copied = copy_prediction_overlay({ geometry }, input).geometry
          if (!copied) throw new TypeError(`geometry: expected positions, one per input site`)
          on_replace_input(copied, identifier)
          structure = get_structure()
          input = copy_prediction_input(structure)
          run.structure = structuredClone(input)
        },
        clear() {
          if (is_current()) clear()
        },
        cancel() {
          if (is_current()) invalidate()
        },
      }
      return run
    },
    // An id no run of this controller takes, for output no run computes (e.g. an import):
    // hosts and the viewer match output to its run by id.
    reserve_run_id: (): number => ++next_id,
    invalidate_if_changed(): void {
      if (current && !current.is_current()) invalidate()
    },
    clear: invalidate,
    // Unmounting only aborts: the viewer's output goes with it, and clearing it would write
    // state and read props (through the input getters) during teardown
    dispose(): void {
      disposed = true
      current?.abort.abort()
      current = undefined
    },
  }
}

// Host computations plug into every Structure viewer by setting `component`, which the viewer
// mounts with StructureToolProps. Register before mounting; this also reaches independently
// mounted file viewers. See the /structure/host-tool demo.
export const structure_host_tool = $state<{ component: Component<StructureToolProps> | null }>(
  { component: null },
)
