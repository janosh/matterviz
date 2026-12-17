import { AXIS_COLORS } from '#lib/colors/index.ts'
import type { ElementSymbol } from '#lib/element/types.ts'
import * as math from '#lib/math.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import type { AnyStructure, Site } from './index.ts'
import { is_efg, type EfgUnit, type QuadrupoleMoments } from './tensor-units.ts'
import type { StructureSettings } from './settings.ts'
import { is_full_occupancy, single_element_occupancy } from './partial-occupancy.ts'
import { numeric_sites } from './site.ts'
import { ADP_KEY, scale_columns, symmetric_eigen_3x3 } from './thermal-ellipsoids.ts'

export const TENSOR_AXIS_COLORS = { positive: `#0072ce`, negative: `#ffb000`, zero: `#888` }
export function tensor_axis_color(
  idx: number,
  value: number,
  mode: TensorLayer['axis_color'],
) {
  if (mode !== `sign`) return AXIS_COLORS[idx][1]
  if (value === 0) return TENSOR_AXIS_COLORS.zero
  return value < 0 ? TENSOR_AXIS_COLORS.negative : TENSOR_AXIS_COLORS.positive
}

export const TENSOR_SHELL_COLOR = `#009c99`
export const TENSOR_SHELL_OPACITY = 0.2

export const TENSOR_CONVENTIONS = {
  increasing: `Increasing`,
  decreasing: `Decreasing`,
  haeberlen: `Haeberlen`,
  nqr: `NQR`,
} as const
export type TensorConvention = keyof typeof TENSOR_CONVENTIONS

export const TENSOR_QUANTITIES = {
  isotropic: `Isotropic`,
  anisotropy: `Anisotropy`,
  reduced_anisotropy: `Reduced anisotropy`,
  asymmetry: `Asymmetry`,
  span: `Span`,
  skew: `Skew`,
  coupling: `Coupling (MHz)`,
} as const
export type TensorQuantity = keyof typeof TENSOR_QUANTITIES

export type TensorLayer = {
  convention?: TensorConvention
  unit?: string // Override the input unit, e.g. for extXYZ without unit metadata
  efg_unit?: EfgUnit // Display unit only. Geometry and manual scale use the input unit.
  isotopes?: Partial<Record<ElementSymbol, number>> // Selected mass numbers for EFG coupling
  quadrupole_moments?: QuadrupoleMoments // Custom signed moments in mb by element and mass number
  label?: TensorQuantity
  show_shell?: boolean // default true
  show_rings?: boolean // default true
  element_scales?: Partial<Record<ElementSymbol, number>> // positive multipliers after automatic or manual scaling
  hidden_elements?: ElementSymbol[] // suppress only this tensor, keeping its atom visible
  key: string // Cartesian 3×3 tensor in site.properties[key]
  normalize_sites?: boolean // Fit each site's longest axis independently, ignoring scale and element_scales
  scale?: number // Å per unit at the default atom radius. Auto fits the longest semi-axis to 0.5 Å.
  color?: string // CSS color of the translucent shell. The atom retains its own color.
  element_colors?: Partial<Record<ElementSymbol, string>> // Shell colors overriding color by element
  opacity?: number // Shell fill from 0 (hidden, including rings) to 1 (opaque). Defaults to 0.2.
  show_axes?: boolean // Show the principal axes, with occlusion by atoms and bonds
  axis_color?: 'rgb' | 'sign' // Default red, green, blue for x, y, z in the selected order
  anisotropy_only?: boolean // subtract the isotropic part (trace / 3) before diagonalization
}

export const tensor_visible = (layer: TensorLayer): boolean =>
  Boolean(layer.show_axes) ||
  (layer.opacity !== 0 && (layer.show_shell !== false || layer.show_rings !== false))

// Additional properties share the site positions, with independent styling and scales.
export type SiteTensorSettings = TensorLayer & { overlays?: TensorLayer[] }

const is_shielding = (key: string) => /^(?:ms|shielding|magnetic_shielding)(?:_|$)/i.test(key)

export const default_tensor_convention = (key: string): TensorConvention => {
  if (is_efg(key)) return `nqr`
  if (is_shielding(key) || /^chemical_shift(?:_|$)/i.test(key)) return `haeberlen`
  return `increasing`
}

export const tensor_title = (key: string) => {
  if (key === `chemical_shift_valence`) return `Valence chemical shift (excl. G=0)`
  if (key === `shielding`) return `Magnetic shielding`
  if (key === `electric_field_gradient`) return `Electric field gradient`
  return key.replaceAll(`_`, ` `).replace(/^./, (letter) => letter.toUpperCase())
}

export function edit_tensor_overlay(
  current: SiteTensorSettings,
  selected: TensorLayer,
): SiteTensorSettings {
  const { overlays, ...primary } = current
  return {
    ...selected,
    overlays: overlays?.map((layer) => (layer.key === selected.key ? primary : layer)),
  }
}

// Only these options belong to a specific property. Keep them out of the
// shared display options when switching properties or adding an overlay.
function property_settings(layer: Partial<TensorLayer>) {
  const { scale, normalize_sites, element_scales, hidden_elements, convention } = layer
  const { unit, efg_unit, isotopes, quadrupole_moments } = layer
  return {
    scale,
    normalize_sites,
    element_scales,
    hidden_elements,
    convention,
    unit,
    efg_unit,
    isotopes,
    quadrupole_moments,
  }
}

export type TensorSettingsHistory = Map<string, Partial<ReturnType<typeof property_settings>>>
const saved_settings = new WeakMap<StructureSettings, TensorSettingsHistory>()

export function tensor_settings_history(scene: StructureSettings): TensorSettingsHistory {
  let history = saved_settings.get(scene)
  if (!history) {
    history = new Map()
    saved_settings.set(scene, history)
  }
  return history
}

export function remember_tensor_settings(history: TensorSettingsHistory, layer: TensorLayer) {
  history.set(layer.key, property_settings(layer))
}

// Selecting an overlay exchanges it with the active layer, retaining both sets of options.
export function select_tensor(
  current: SiteTensorSettings | undefined,
  key: string,
  preserve_scale = false,
  history?: TensorSettingsHistory,
): SiteTensorSettings | undefined {
  if (key === current?.key) return current
  const selected = current?.overlays?.find((layer) => layer.key === key)
  if (current && selected) return edit_tensor_overlay(current, selected)

  if (current && history) {
    remember_tensor_settings(history, current)
    if (!key)
      for (const layer of current.overlays ?? []) remember_tensor_settings(history, layer)
  }
  if (!key) return
  const saved = history?.get(key) ?? { scale: preserve_scale ? current?.scale : undefined }
  return {
    ...current,
    key,
    label: current?.label === `coupling` ? undefined : current?.label,
    ...property_settings(saved),
  }
}

const supports_tensor = ({ provenance, species }: Site) =>
  !provenance?.merged_split && is_full_occupancy(single_element_occupancy(species))

// Show swatches only for elements carrying the chosen property, without diagonalizing
// matrices a second time in the controls.
export function tensor_elements(structure: AnyStructure | undefined, key: string) {
  const elements = new Set<ElementSymbol>()
  if (structure && !numeric_sites.has(structure))
    for (const site of structure.sites) {
      if (math.is_finite_matrix3x3(site.properties?.[key]) && supports_tensor(site))
        elements.add(site.species[0].element)
    }
  return [...elements].toSorted()
}

// A key with mixed shapes cannot be selected safely. Thermal ADPs have their own controls,
// and numeric trajectory columns only carry scalars and vectors.
export function site_tensor_keys(structure: AnyStructure | undefined): string[] {
  if (!structure || numeric_sites.has(structure)) return []
  const keys = new Set<string>()
  const excluded = new Set([ADP_KEY])
  for (const site of structure.sites) {
    const { properties } = site
    if (!properties) continue
    for (const key of Object.keys(properties)) {
      if (excluded.has(key)) continue
      if (!key.trim() || !math.is_finite_matrix3x3(properties[key])) {
        excluded.add(key)
        keys.delete(key)
      } else if (!keys.has(key) && supports_tensor(site)) keys.add(key)
    }
  }
  return [...keys].toSorted()
}

// Convert a principal-axis system to a Cartesian tensor. Storing both input forms as
// matrices lets cell standardization rotate them together with the atomic coordinates.
export function tensor_from_pas(values: Vec3, vectors: Matrix3x3): Matrix3x3 {
  if (!math.is_finite_vec3(values) || !math.is_finite_matrix3x3(vectors))
    throw new Error(`Expected three finite principal values and a finite 3×3 basis`)
  const transpose = math.transpose_3x3(vectors)
  // Allow axes rounded to six decimal places: at most 2√3 × 0.5e-6 in a dot product.
  const gram = math.dot(transpose, vectors)
  if (
    gram.some((row, idx) =>
      row.some((val, col) => Math.abs(val - math.IDENTITY_3X3[idx][col]) > 2e-6),
    )
  )
    throw new Error(`Principal axes must be orthonormal columns`)
  return math.rotate_tensor(scale_columns(math.IDENTITY_3X3, values), vectors, transpose)
}

// Haeberlen and NQR order deviations from the isotropic part by magnitude, with
// opposite x/y order. Stable ties put the more positive extreme on z.
const nqr_order = (deviations: Vec3) =>
  [0, 1, 2].toSorted(
    (left, right) =>
      Math.abs(deviations[left]) - Math.abs(deviations[right]) ||
      deviations[left] - deviations[right],
  )

export type PrincipalAxes = ReturnType<typeof symmetric_eigen_3x3> & {
  key: string
  isotropic: number
  anisotropy_only: boolean
}

const tensor_deviations = ({ values, isotropic, anisotropy_only }: PrincipalAxes) =>
  anisotropy_only ? values : (values.map((value) => value - isotropic) as Vec3)

export function tensor_parameters(frame: PrincipalAxes) {
  const { key, isotropic } = frame
  const deviations = tensor_deviations(frame)
  const [yy, xx, zz] = nqr_order(deviations).map((idx) => deviations[idx])
  const [low, middle, high] = deviations.toSorted((left, right) => left - right)
  const span = high - low
  return {
    isotropic,
    anisotropy: zz - (xx + yy) / 2,
    reduced_anisotropy: zz,
    asymmetry: zz === 0 ? null : (yy - xx) / zz,
    span,
    // IUPAC 2008 (doi:10.1351/pac200880010059): shielding and shift run in
    // opposite directions. A sphere has no defined skew.
    skew: span === 0 ? null : ((is_shielding(key) ? -3 : 3) * middle) / span,
  }
}

// A supercell and its image sites share the original matrix objects. Diagonalize each
// once per input change, independently of display scale and camera direction.
export function site_tensor_axes(
  sites: Site[],
  { key, anisotropy_only = false, convention = default_tensor_convention(key) }: TensorLayer,
): (PrincipalAxes | null)[] {
  if (typeof key !== `string` || !key.trim())
    throw new TypeError(`Expected a non-empty site tensor key`)
  if (!Object.hasOwn(TENSOR_CONVENTIONS, convention))
    throw new Error(`Unknown tensor convention: ${convention}`)
  const cache = new Map<Matrix3x3, PrincipalAxes>()
  return sites.map((site, site_idx) => {
    const { properties } = site
    if (!properties || !Object.hasOwn(properties, key)) return null
    const tensor = properties[key]
    if (!math.is_finite_matrix3x3(tensor))
      throw new Error(`Expected a finite 3×3 tensor for "${key}" at site index ${site_idx}`)
    // Test the source occupancy before split sites can merge into one full sphere.
    if (!supports_tensor(site)) return null
    const cached = cache.get(tensor)
    if (cached) return cached
    const symmetric = tensor.map((row, idx) =>
      row.map((val, col) => val / 2 + tensor[col][idx] / 2),
    ) as Matrix3x3
    const [xx, yy, zz] = [symmetric[0][0], symmetric[1][1], symmetric[2][2]]
    // Keep an exactly isotropic input exactly zero after subtraction, even for 0.1.
    const isotropic = xx === yy && yy === zz ? xx : (xx + yy + zz) / 3
    if (anisotropy_only) for (let idx = 0; idx < 3; idx++) symmetric[idx][idx] -= isotropic
    const { values, vectors } = symmetric_eigen_3x3(symmetric)
    const axes = { key, values, vectors, isotropic, anisotropy_only }
    if (convention !== `increasing`) {
      const order =
        convention === `decreasing` ? [2, 1, 0] : nqr_order(tensor_deviations(axes))
      if (convention === `haeberlen`) [order[0], order[1]] = [order[1], order[0]]
      const basis = vectors.map((row) => order.map((idx) => row[idx])) as Matrix3x3
      if (math.det_3x3(basis) < 0) for (const row of basis) row[2] = -row[2]
      axes.values = order.map((idx) => values[idx]) as Vec3
      axes.vectors = basis
    }
    cache.set(tensor, axes)
    return axes
  })
}

export type TensorEllipsoid = { values: Vec3; semi_axes: Vec3; transform: Matrix3x3 }

const magnitude = ([xx, yy, zz]: Vec3) => Math.max(Math.abs(xx), Math.abs(yy), Math.abs(zz))

export function scale_site_tensors(
  axes: (PrincipalAxes | null)[],
  scale?: number,
  elements?: {
    sites: Site[]
    radius_scale?: number
    normalize_sites?: boolean
    scales?: TensorLayer['element_scales']
    hidden?: ElementSymbol[]
  },
): (TensorEllipsoid | null)[] {
  if (scale !== undefined && (!Number.isFinite(scale) || scale <= 0))
    throw new Error(`Site tensor scale must be finite and positive`)
  const { radius_scale = 1, normalize_sites } = elements ?? {}
  const hidden = elements?.hidden?.length ? new Set(elements.hidden) : undefined
  for (const factor of Object.values(elements?.scales ?? {}))
    if (!Number.isFinite(factor) || factor <= 0)
      throw new Error(`Element tensor scale must be finite and positive`)
  // One scale per frame preserves magnitude ratios between sites, even when filtered.
  let maximum = 0
  if (scale === undefined && !normalize_sites)
    for (const frame of axes) if (frame) maximum = Math.max(maximum, magnitude(frame.values))
  return axes.map((frame, site_idx) => {
    if (!frame || radius_scale === 0) return null
    const element = elements?.sites[site_idx].species[0].element
    if (element && hidden?.has(element)) return null
    const factor =
      radius_scale * (element && !normalize_sites ? (elements?.scales?.[element] ?? 1) : 1)
    const { values, vectors } = frame
    const largest = magnitude(values)
    if (largest === 0) return null
    const reference = normalize_sites ? largest : maximum
    // Keep discs and needles invertible for picking and lighting. Three's instance
    // normal transform divides by squared column lengths in float32.
    const semi_axes = values.map((val) => {
      const length = Math.max(Math.abs(val), largest * 0.001)
      return (
        factor *
        (scale === undefined || normalize_sites ? 0.5 * (length / reference) : scale * length)
      )
    }) as Vec3
    if (semi_axes.some((axis) => !(axis ** 2 >= 2 ** -126 && axis ** 2 < 2 ** 128)))
      throw new Error(
        `Site tensor at index ${site_idx} exceeds the display range at scale ${scale}`,
      )
    return { values, semi_axes, transform: scale_columns(vectors, semi_axes) }
  })
}
