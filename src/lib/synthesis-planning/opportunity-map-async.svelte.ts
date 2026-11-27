// oxlint-disable eslint-plugin-unicorn/relative-url-style -- Vite detects worker URLs syntactically
import { create_worker_client } from 'svelte-widgets/worker-client'
import { compute_opportunity_map } from './opportunity-map.ts'
import type { OpportunityCell, OpportunityRequest } from './opportunity-map.ts'

export const compute_opportunity_map_async = create_worker_client<
  OpportunityRequest,
  undefined,
  OpportunityCell[]
>({
  label: `Opportunity map`,
  create_worker: () =>
    new Worker(new URL(`./opportunity-map-worker.js`, import.meta.url), { type: `module` }),
  compute_sync: compute_opportunity_map,
  build_payload: (request) => $state.snapshot(request),
})
