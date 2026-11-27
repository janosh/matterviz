import { serve_worker } from 'svelte-widgets/worker-serve'
import { compute_opportunity_map } from './opportunity-map.ts'
import type { OpportunityCell, OpportunityRequest } from './opportunity-map.ts'

serve_worker<OpportunityRequest, undefined, OpportunityCell[]>(compute_opportunity_map)
