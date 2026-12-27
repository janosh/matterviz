// Shared file-viewer types and filename patterns.
import { ext_regex, FERMI_FILE_EXTENSIONS } from '#lib/constants.ts'

export type ViewType =
  | `trajectory`
  | `structure`
  | `fermi_surface`
  | `isosurface`
  | `convex_hull`
  | `phase_diagram`
  | `pseudopotentials`
  | `json_browser`
  // DOS/bands-only vaspout.h5 results (no structure data to show a trajectory for)
  | `vaspout_electronic`

// Filename patterns for specialized file types (shared between extension host and webview)
export const FERMI_FILE_RE = ext_regex(FERMI_FILE_EXTENSIONS)
export const VOLUMETRIC_EXT_RE = /\.cube$/i

// Visualization types supported by the file viewer and their badge labels.
export const TYPE_LABELS = {
  structure: `Structure`,
  fermi_surface: `Fermi Surface`,
  band_grid: `Band Grid`,
  convex_hull: `Convex Hull`,
  volumetric: `Volumetric`,
  phase_diagram: `Phase Diagram`,
  band_structure: `Band Structure`,
  dos: `DOS`,
  bands_and_dos: `Bands + DOS`,
  brillouin_zone: `Brillouin Zone`,
  xrd: `XRD`,
  table: `Table`,
  plot: `Plot`,
  pseudopotentials: `Pseudopotentials`,
}
export type RenderableType = keyof typeof TYPE_LABELS

// Badge colors per type (CSS color values)
export const TYPE_COLORS: Record<RenderableType, string> = {
  structure: `#4fc3f7`,
  fermi_surface: `#ab47bc`,
  band_grid: `#7e57c2`,
  convex_hull: `#66bb6a`,
  volumetric: `#ffa726`,
  phase_diagram: `#ef5350`,
  band_structure: `#29b6f6`,
  dos: `#26a69a`,
  bands_and_dos: `#5c6bc0`,
  brillouin_zone: `#8d6e63`,
  xrd: `#ec407a`,
  table: `#78909c`,
  plot: `#7c3aed`,
  pseudopotentials: `#f2762e`,
}
