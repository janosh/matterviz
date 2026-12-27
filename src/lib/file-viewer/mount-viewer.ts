// One dispatch table from a detected data type to the viewer component that renders it,
// shared by the webview entry (main.ts create_display) and JsonBrowser panels so the two
// can never drift apart in which props each viewer receives.
import type { PhaseData } from '#lib/convex-hull/types.ts'
import type { BandGridData, FermiSurfaceData } from '#lib/fermi-surface/types.ts'
import { is_fermi_surface_data } from '#lib/fermi-surface/types.ts'
import {
  auto_isosurface_settings,
  DEFAULT_ISOSURFACE_SETTINGS,
  type VolumetricFileData,
} from '#lib/isosurface/types.ts'
import type { BinaryPhaseDiagram } from '#lib/phase-diagram/types.ts'
import { build_structure_props_from_settings, type DefaultSettings } from '#lib/settings.ts'
import { normalize_band_structure, normalize_dos } from '#lib/spectral/helpers.ts'
import type { PseudopotentialEntry } from '#lib/pseudopotential/index.ts'
import type { AnyStructure } from '#lib/structure/index.ts'
import type { StructureToolPrediction } from '#lib/structure/prediction.ts'
import Structure from '#lib/structure/Structure.svelte'
import type { XrdPattern } from '#lib/xrd/index.ts'
import { mount } from 'svelte'
import type { CifFile } from './parse.ts'
import type { RenderableType } from './types.ts'

// `volumetric` JSON is normalised by the caller into a VolumetricFileData before mounting
export type ViewerMountType = Exclude<RenderableType, `volumetric`> | `isosurface`

export interface MountViewerOptions {
  prediction?: StructureToolPrediction
  cif?: CifFile
  // A parsed structure/volumetric file's recoverable warnings, shown by Structure as a notice
  parse_warnings?: string[]
  defaults: DefaultSettings
  // Closes the hosting panel (JsonBrowser); viewers without a close affordance ignore it
  on_close?: () => void
}

// Every embedded viewer fills its host; its fullscreen toggle follows host.fullscreen
export const VIEWER_COMMON_PROPS = { style: `height: 100%; border-radius: 0` } as const

// A module imported ahead of the synchronous mount reading it
export const lazy_module = <T>(load: () => Promise<T>) => {
  let loaded: T | undefined
  const get = (): T => {
    if (!loaded) throw new Error(`Viewer read before load_viewer loaded it`)
    return loaded
  }
  return Object.assign(get, { load: async () => (loaded ??= await load()) })
}
const brillouin_zone = lazy_module(() => import('#lib/brillouin/BrillouinZone.svelte'))
const convex_hull = lazy_module(() => import('#lib/convex-hull/ConvexHull.svelte'))
const fermi_surface = lazy_module(() => import('#lib/fermi-surface/FermiSurface.svelte'))
const phase_diagram = lazy_module(
  () => import('#lib/phase-diagram/IsobaricBinaryPhaseDiagram.svelte'),
)
const pseudopotentials = lazy_module(
  () => import('#lib/pseudopotential/PseudopotentialViewer.svelte'),
)
const plot_panel = lazy_module(() => import('./PlotPanel.svelte'))
export const spectral = lazy_module(() => import('./mount-spectral.ts'))
const xrd = lazy_module(() => import('#lib/xrd/XrdPlot.svelte'))

const lazy_viewers = {
  band_grid: fermi_surface,
  band_structure: spectral,
  bands_and_dos: spectral,
  brillouin_zone,
  convex_hull,
  dos: spectral,
  fermi_surface,
  phase_diagram,
  plot: plot_panel,
  pseudopotentials,
  table: plot_panel,
  xrd,
}

// Await before mount_viewer. Structure needs no loading: Trajectory brings it into every bundle
export const load_viewer = async (type: ViewerMountType): Promise<void> => {
  if (type !== `structure` && type !== `isosurface`) await lazy_viewers[type].load()
}

// Mount the loaded viewer for `type` into `target` and return the component handle. Throws on a
// type this table does not know so a new RenderableType cannot silently render nothing.
export function mount_viewer(
  target: HTMLElement,
  type: ViewerMountType,
  data: unknown,
  { defaults, on_close, prediction, cif, parse_warnings }: MountViewerOptions,
): ReturnType<typeof mount> {
  target.innerHTML = ``
  void target.offsetHeight // force layout so Three.js measures real dimensions
  // The outer file viewer (main.ts) owns drops; nested viewers still expose their drop API
  // standalone
  const no_file_drop = { ...VIEWER_COMMON_PROPS, allow_file_drop: false }
  const structure_props = {
    ...build_structure_props_from_settings(defaults),
    ...no_file_drop,
    persist_settings: false,
  }

  if (type === `structure`) {
    return mount(Structure, {
      target,
      props: {
        structure: data as AnyStructure,
        prediction,
        cif,
        parse_warnings,
        ...structure_props,
      },
    })
  }
  if (type === `isosurface`) {
    const { structure, volumes } = data as VolumetricFileData
    const [first_volume] = volumes
    if (!first_volume) throw new Error(`mount_viewer: volumetric data has no volumes`)
    // The host's isosurface finish applies; the first volume only supplies the layers
    const isosurface_settings = auto_isosurface_settings(first_volume, {
      ...DEFAULT_ISOSURFACE_SETTINGS,
      ...defaults.isosurface,
    })
    return mount(Structure, {
      target,
      props: {
        structure,
        volumetric_data: volumes,
        isosurface_settings,
        parse_warnings,
        ...structure_props,
      },
    })
  }
  if (type === `fermi_surface` || type === `band_grid`) {
    const fermi_props = is_fermi_surface_data(data as FermiSurfaceData | BandGridData)
      ? { fermi_data: data as FermiSurfaceData }
      : { band_data: data as BandGridData }
    // color_property stays unset so per-state data colors by its first property by default.
    const { color_property: _property, ...fermi_defaults } = defaults.fermi
    return mount(fermi_surface().default, {
      target,
      props: { ...fermi_defaults, ...fermi_props, ...no_file_drop },
    })
  }
  if (type === `convex_hull`) {
    return mount(convex_hull().default, {
      target,
      props: { entries: data as PhaseData[], ...no_file_drop },
    })
  }
  if (type === `phase_diagram`) {
    return mount(phase_diagram().default, {
      target,
      props: { data: data as BinaryPhaseDiagram, ...VIEWER_COMMON_PROPS },
    })
  }
  if (type === `bands_and_dos` || type === `band_structure` || type === `dos`) {
    const record = data as Record<string, unknown>
    const bands =
      type === `dos` ? null : normalize_band_structure(record.band_structure ?? data)
    const dos = type === `band_structure` ? null : normalize_dos(record.dos ?? data)
    if (type !== `dos` && !bands) throw new Error(`Invalid band structure data`)
    if (type !== `band_structure` && !dos) throw new Error(`Invalid DOS data`)
    return spectral().mount_spectral(target, { bands, dos }, VIEWER_COMMON_PROPS)
  }
  if (type === `brillouin_zone`) {
    const { structure, k_lattice, reciprocal_lattice, bz_order, vertices, faces } =
      data as Record<string, unknown>
    // detect_view_type accepts a bare {k_lattice | reciprocal_lattice, ...} document, which
    // without its lattice handed over showed the empty "Drop a structure file" state
    const bz_props: Record<string, unknown> = {
      ...defaults.brillouin,
      ...no_file_drop,
      structure,
      k_lattice: k_lattice ?? reciprocal_lattice,
      // passed through unchecked: an order outside 1-3 shows BrillouinZone's error
      ...(bz_order !== undefined && { bz_order }),
    }
    if (vertices && faces) bz_props.bz_data = data
    return mount(brillouin_zone().default, { target, props: bz_props })
  }
  if (type === `pseudopotentials`) {
    return mount(pseudopotentials().default, {
      target,
      props: {
        pseudopotentials: data as PseudopotentialEntry[],
        allow_file_drop: false,
        style: `height: 100%; box-sizing: border-box; padding: 1em; overflow-y: auto`,
      },
    })
  }
  if (type === `xrd`) {
    return mount(xrd().default, {
      target,
      props: { patterns: data as XrdPattern, ...no_file_drop },
    })
  }
  if (type === `table` || type === `plot`) {
    // PlotPanel declares no rest props, so the shared style prop is not passed
    return mount(plot_panel().default, {
      target,
      props: { data, ...(type === `table` && { initial_type: `table` as const }), on_close },
    })
  }
  throw new Error(`mount_viewer: no viewer registered for type ${type}`)
}
