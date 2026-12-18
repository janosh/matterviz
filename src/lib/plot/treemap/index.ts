export * from './treemap.ts'
export type {
  TreemapLabelAlign,
  TreemapLabelFit,
  TreemapLabelFormatter,
  TreemapLabelLine,
  TreemapLabelMode,
} from './labels.ts'
export { default as Treemap } from './Treemap.svelte'
// Shared with Sunburst; pass chart="treemap"
export { default as TreemapControls } from '#lib/plot/core/components/HierarchyControls.svelte'
