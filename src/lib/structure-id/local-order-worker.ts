import { serve_worker } from 'svelte-widgets/worker-serve'
import { compute_local_order, type LocalOrderOptions } from './compute-local-order.ts'
import { type StructureIdPayload, structure_from_payload } from './worker-payload.ts'

// The per-atom arrays are fresh per request, so they move back instead of being copied
serve_worker(
  (payload: StructureIdPayload, options?: LocalOrderOptions) =>
    compute_local_order(structure_from_payload(payload), options),
  ({ q_l, q_l_bar, n_neighbors, n_solid_bonds, solid }) =>
    [q_l, q_l_bar, n_neighbors, n_solid_bonds, solid].map(({ buffer }) => buffer),
)
