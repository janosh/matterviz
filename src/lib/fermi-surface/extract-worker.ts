// Web Worker entry for Fermi surface extraction (marching cubes + zone folding per band).
// serve_worker hands back one grid object per retained input, so compute.ts's upsampled
// grids (cached by identity) persist between extractions
import { serve_worker } from 'svelte-widgets/worker-serve'
import { extract_fermi_surface } from './compute.ts'
import { fermi_surface_transferables } from './extract-job.ts'

serve_worker(extract_fermi_surface, fermi_surface_transferables)
