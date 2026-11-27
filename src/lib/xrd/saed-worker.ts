import { serve_worker } from 'svelte-widgets/worker-serve'
import { compute_saed_pattern } from './saed.ts'

serve_worker(compute_saed_pattern)
