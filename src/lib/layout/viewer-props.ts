import type { ShowControlsProp } from '#lib/controls.ts'
import type { ExportProps } from 'svelte-widgets/export'
import type { SceneControlProps } from '#lib/scene/props.svelte.ts'
import type { MaterialSource } from '#lib/file-viewer/open.ts'
import type { FileLoadCallback } from '#lib/io/index.ts'
import type { ComponentProps } from 'svelte'
import type { Spinner } from 'svelte-widgets'
import type { HTMLAttributes } from 'svelte/elements'

// Props every 3D viewer (Structure, Trajectory, BrillouinZone, FermiSurface, WulffShape) takes.
// on_fullscreen_change receives `FullscreenData` plus the new `fullscreen` state.
export type Viewer3DProps<ControlName extends string, FullscreenData> = Omit<
  HTMLAttributes<HTMLDivElement>,
  `children`
> & {
  // `always`, `hover`, `never` (or a boolean), or `{ mode, hidden, style }` where `hidden` drops
  // named controls, e.g. `hidden: ['fullscreen']` or `['info-pane']`
  show_controls?: ShowControlsProp<ControlName>
  fullscreen?: boolean // whether the viewer fills the screen
  on_fullscreen_change?: (data: FullscreenData & { fullscreen: boolean }) => void
  wrapper?: HTMLDivElement // the viewer's root element
  width?: number // output: wrapper width in CSS px
  height?: number // output: wrapper height in CSS px
  hovered?: boolean // output: true while the pointer is over the viewer
}

// The single-scene viewers (BrillouinZone, FermiSurface, WulffShape) also share a settings
// pane, an export pane and scene controls. Structure and Trajectory keep camera and lighting in
// `scene_props` (StructureSettings), which their controls pane edits and persists.
export type SceneViewerProps<ControlName extends string, FullscreenData> = Viewer3DProps<
  ControlName,
  FullscreenData
> &
  ExportProps & {
    controls_open?: boolean // whether the settings pane is open
    // Camera, lighting and interaction options of the scene, e.g. { gizmo: false }; not the
    // scene, camera or projection the viewer binds or sets itself
    scene_controls?: Omit<SceneControlProps, `scene` | `camera` | `camera_projection`>
  }

// Loading props of the scene viewers that open files themselves (BrillouinZone, FermiSurface)
export type FileViewerProps = {
  // Output: true while a file is dragged over the viewer.
  dragover?: boolean
  allow_file_drop?: boolean // false when a parent owns loading
  // File to show (a structure for the zone; BXSF, FRMSF, … for Fermi surfaces): a URL, File or
  // { data, filename } payload
  source?: MaterialSource
  // Takes over loading: receives the raw content of every drop and `source` load instead of
  // the viewer parsing it
  on_file_drop?: FileLoadCallback
  // Props for the spinner shown while loading.
  spinner_props?: ComponentProps<typeof Spinner>
  // True while a file is being loaded; shows a spinner overlay.
  loading?: boolean
  // Error text of the last failed load or computation, shown in a dismissible notice.
  error_msg?: string
}
