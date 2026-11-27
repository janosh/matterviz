// oxlint-disable eslint-plugin-unicorn/relative-url-style -- Vite worker detection needs the `./` prefix
// Async wrapper for compute_structure_id via a persistent Web Worker.
// Falls back to synchronous main-thread computation during SSR / where Worker is missing.
import type { AnyStructure } from '#lib/structure/index.ts'
import { create_worker_client } from 'svelte-widgets/worker-client'
import { compute_structure_id } from './compute-structure-id.ts'
import type { StructureIdOptions, StructureIdResult } from './compute-structure-id.ts'
import { to_structure_id_payload } from './worker-payload.ts'

export const compute_structure_id_async = create_worker_client<
  AnyStructure,
  StructureIdOptions,
  StructureIdResult
>({
  label: `structure-id`,
  create_worker: () =>
    new Worker(new URL(`./structure-id-worker.js`, import.meta.url), { type: `module` }),
  compute_sync: compute_structure_id,
  // Positions and lattice only (see worker-payload.ts); site properties can hold arbitrary
  // non-cloneable values (functions, DOM nodes) and nothing in the analysis reads them
  build_payload: to_structure_id_payload,
})
