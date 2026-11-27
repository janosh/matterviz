import { serve_worker } from 'svelte-widgets/worker-serve'
import { compute_msd } from './compute-msd.ts'

serve_worker(compute_msd)
