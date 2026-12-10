import type { Crystal } from '#lib/structure/index.ts'
import { getAbortSignal } from 'svelte'
import { analyze_structure_symmetry, type SymmetryDataset } from './analyze.ts'

// The symmetry dataset of a reactive structure (call during component init), re-analyzed when
// it changes. The previous result stays (tagged with its structure, `of`) until the new one
// lands, so streamed structures don't blank symmetry overlays; clear() drops it at once (a new
// file is no stream), as does a structure without lattice. A superseded job never lands.
export const structure_symmetry = (get_structure: () => Crystal | null | undefined) => {
  let symmetry = $state.raw<{ data?: SymmetryDataset; error?: unknown; of?: Crystal }>({})
  $effect(() => {
    const of = get_structure()
    if (!of?.lattice) {
      symmetry = {}
      return
    }
    const signal = getAbortSignal()
    void analyze_structure_symmetry(of, {}, signal)
      .then(
        (data) => ({ data }),
        (error: unknown) => ({ error }),
      )
      .then((outcome) => {
        if (!signal.aborted) symmetry = { ...outcome, of }
      })
  })
  return {
    get current() {
      return symmetry
    },
    clear: () => (symmetry = {}),
  }
}
