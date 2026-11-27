import { serve_worker } from 'svelte-widgets/worker-serve'
import { compute_chempot_system } from './compute.ts'

serve_worker(compute_chempot_system)
