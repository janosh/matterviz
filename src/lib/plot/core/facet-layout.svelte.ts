import type { Vec2 } from '#lib/math.ts'
import { FACET_AXES } from '#lib/plot/core/facets.ts'
import type { FacetAxis, FacetAxisRanges, FacetLayoutContext } from '#lib/plot/core/facets.ts'
import type { Sides } from '#lib/plot/core/layout.ts'
import { untrack } from 'svelte'

interface FacetPlotAdapterOptions {
  facet_layout: () => FacetLayoutContext | undefined
  intrinsic_padding: () => Sides
  intrinsic_ranges: () => FacetAxisRanges
  shared_xy_range?: () => boolean
  ranges: () => Record<FacetAxis, Vec2>
}

// Connect one Cartesian plot's local layout/range state to FacetGrid. Reports always
// use intrinsic values; reconciled padding/ranges flow only from the grid into the plot.
export function create_facet_plot_adapter(options: FacetPlotAdapterOptions) {
  $effect(() => {
    const facet_layout = options.facet_layout()
    if (!facet_layout) return
    facet_layout.report_layout({
      padding: options.intrinsic_padding(),
      ranges: options.intrinsic_ranges(),
      shared_xy_range: options.shared_xy_range?.(),
    })
  })

  return {
    padding: (intrinsic: Required<Sides>): Required<Sides> => ({
      ...intrinsic,
      ...options.facet_layout()?.padding,
    }),
    axis_visible: (axis: FacetAxis): boolean =>
      options.facet_layout()?.axis_visibility[axis] !== false,
    apply_ranges: (): void => {
      const facet_layout = options.facet_layout()
      if (!facet_layout) return
      const ranges = untrack(options.ranges)
      for (const axis of FACET_AXES) {
        const range = facet_layout.ranges[axis]
        const current = untrack(() => ranges[axis])
        if (range && (range[0] !== current[0] || range[1] !== current[1])) {
          ranges[axis] = [range[0], range[1]]
        }
      }
    },
    // Set the live view of one axis, and share it with the grid inside a facet layout
    update_range: (axis: FacetAxis, range: Vec2): void => {
      options.ranges()[axis] = range
      options.facet_layout()?.update_range(axis, range)
    },
    reset_ranges: (): boolean => {
      const facet_layout = options.facet_layout()
      if (!facet_layout) return false
      for (const axis of FACET_AXES) facet_layout.update_range(axis, null)
      return true
    },
  }
}
