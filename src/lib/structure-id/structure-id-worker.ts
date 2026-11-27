import { serve_worker } from 'svelte-widgets/worker-serve'
import { type StructureIdOptions, compute_structure_id } from './compute-structure-id.ts'
import { type StructureIdPayload, structure_from_payload } from './worker-payload.ts'

serve_worker((payload: StructureIdPayload, options?: StructureIdOptions) =>
  compute_structure_id(structure_from_payload(payload), options),
)
