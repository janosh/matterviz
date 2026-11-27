// oxlint-disable eslint-plugin-unicorn/relative-url-style -- Vite worker detection needs the `./` prefix
// compute_vacf via a persistent Web Worker (main-thread fallback without Worker); see
// create_worker_client for `.cancel` / `.mount` semantics
import { plain_position_stream } from '#lib/trajectory/async-result.svelte.ts'
import { create_worker_client } from 'svelte-widgets/worker-client'
import { compute_vacf } from './compute-vacf.ts'
import type { VacfInput, VacfOptions, VacfResult } from './index.ts'

export const compute_vacf_async = create_worker_client<VacfInput, VacfOptions, VacfResult>({
  label: `VACF`,
  create_worker: () =>
    new Worker(new URL(`./vacf-worker.js`, import.meta.url), { type: `module` }),
  compute_sync: compute_vacf,
  build_payload: (input) => ({
    ...plain_position_stream(input),
    velocities: input.velocities ?? null,
    velocity_unit: input.velocity_unit ?? null,
  }),
  // The stream (hundreds of MB) crosses once; an options edit then posts the options alone
  // and the worker's copy keeps its unwrapped coordinates (unwrapped_positions_of)
  retained_inputs: 1,
})
