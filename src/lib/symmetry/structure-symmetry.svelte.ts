import type { Crystal } from '#lib/structure/index.ts'
import { getAbortSignal } from 'svelte'
import { analyze_structure_symmetry, type SymmetryDataset } from './analyze.ts'

// The symmetry dataset of a reactive structure (call during component init), re-analyzed when
// it changes. The previous result stays until the new one lands, so a streamed structure (a
// notebook slider) keeps its symmetry-derived overlays up instead of blanking them every step;
// results are tagged with their structure (`of`) so consumers can tell a stale one from the
// current and draw it with the structure it belongs to. No structure (or lattice) clears it. A
// rerun or unmount aborts a superseded worker job, whose result never lands.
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
  }
}
