import type { ElementSymbol } from '#lib/element/types.ts'
import * as math from '#lib/math.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import type { AnyStructure, Site } from './index.ts'
import type { StructureSettings } from './settings.ts'
import { is_full_occupancy, single_element_occupancy } from './partial-occupancy.ts'
import { numeric_sites } from './site.ts'
import { ADP_KEY, scale_columns, symmetric_eigen_3x3 } from './thermal-ellipsoids.ts'

export const TENSOR_AXIS_COLORS = { positive: `#0072ce`, negative: `#ffb000` }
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
} as const
export type TensorQuantity = keyof typeof TENSOR_QUANTITIES

export type TensorLayer = {
  convention?: TensorConvention
  label?: TensorQuantity
  show_shell?: boolean // default true
  show_rings?: boolean // default true
  element_scales?: Partial<Record<ElementSymbol, number>> // positive multipliers after automatic or manual scaling
  hidden_elements?: ElementSymbol[] // suppress only this tensor, keeping its atom visible
  key: string // Cartesian 3×3 tensor in site.properties[key]
  scale?: number // Å per unit across all sites. Omit to fit the largest semi-axis to 0.5 Å.
  color?: string // CSS color of the translucent shell. The atom retains its own color.
  element_colors?: Partial<Record<ElementSymbol, string>> // Shell colors overriding color by element
  opacity?: number // Shell fill from 0 (hidden, including rings) to 1 (opaque). Defaults to 0.2.
  show_axes?: boolean // overlay the principal axes, colored by sign
  anisotropy_only?: boolean // subtract the isotropic part (trace / 3) before diagonalization
}

// Additional properties share the site positions, with independent styling and scales.
export type SiteTensorSettings = TensorLayer & { overlays?: TensorLayer[] }

export const default_tensor_convention = (key: string): TensorConvention => {
  if (/^(?:efg|electric_field_gradient)(?:_|$)/i.test(key)) return `nqr`
  if (/^(?:ms|shielding|magnetic_shielding)(?:_|$)/i.test(key)) return `haeberlen`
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

// The demo toolbar and StructureControls edit the same settings object. Keep inactive
// scales with that viewer, out of serialized settings and independent of other viewers.
export type TensorScaleHistory = Map<string, Pick<TensorLayer, 'scale' | 'element_scales'>>
const saved_scales = new WeakMap<StructureSettings, TensorScaleHistory>()

export function tensor_scale_history(scene: StructureSettings): TensorScaleHistory {
  let history = saved_scales.get(scene)
  if (!history) {
    history = new Map()
    saved_scales.set(scene, history)
  }
  return history
}

export function remember_tensor_scale(history: TensorScaleHistory, layer: TensorLayer) {
  const { key, scale, element_scales } = layer
  history.set(key, { scale, element_scales })
}

// Selecting an overlay exchanges it with the active layer, retaining both sets of options.
export function select_tensor(
  current: SiteTensorSettings | undefined,
  key: string,
  preserve_scale = false,
  history?: TensorScaleHistory,
): SiteTensorSettings | undefined {
  if (key === current?.key) return current
  const selected = current?.overlays?.find((layer) => layer.key === key)
  if (current && selected) return edit_tensor_overlay(current, selected)

  if (current && history) {
    remember_tensor_scale(history, current)
    if (!key) for (const layer of current.overlays ?? []) remember_tensor_scale(history, layer)
  }
  if (!key) return
  const { scale, element_scales } = history?.get(key) ?? {
    scale: preserve_scale ? current?.scale : undefined,
  }
  return { ...current, key, convention: undefined, scale, element_scales }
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
  for (const { properties } of structure.sites) {
    if (!properties) continue
    for (const key of Object.keys(properties)) {
      if (excluded.has(key)) continue
      if (key.trim() && math.is_finite_matrix3x3(properties[key])) keys.add(key)
      else {
        excluded.add(key)
        keys.delete(key)
      }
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

const tensor_deviations = (values: Vec3, isotropic: number, deviations_only: boolean) =>
  deviations_only ? values : (values.map((value) => value - isotropic) as Vec3)

export function tensor_parameters(values: Vec3, isotropic: number, deviations_only = false) {
  const deviations = tensor_deviations(values, isotropic, deviations_only)
  const [yy, xx, zz] = nqr_order(deviations).map((idx) => deviations[idx])
  const [low, middle, high] = deviations.toSorted((left, right) => left - right)
  const span = high - low
  return {
    isotropic,
    anisotropy: zz - (xx + yy) / 2,
    reduced_anisotropy: zz,
    asymmetry: zz === 0 ? null : (yy - xx) / zz,
    span,
    // Use the crystvis sign convention for skew. A sphere has no defined ratios.
    skew: span === 0 ? null : (3 * middle) / span,
  }
}

export type PrincipalAxes = ReturnType<typeof symmetric_eigen_3x3> & { isotropic: number }

// A supercell and its image sites share the original matrix objects. Diagonalize each
// once per input change, independently of display scale and camera direction.
export function site_tensor_axes(
  sites: Site[],
  key: string,
  anisotropy_only = false,
  convention: TensorConvention = `increasing`,
): (PrincipalAxes | null)[] {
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
    let axes = { values, vectors, isotropic }
    if (convention !== `increasing`) {
      const order =
        convention === `decreasing`
          ? [2, 1, 0]
          : nqr_order(tensor_deviations(values, isotropic, anisotropy_only))
      if (convention === `haeberlen`) [order[0], order[1]] = [order[1], order[0]]
      const basis = vectors.map((row) => order.map((idx) => row[idx])) as Matrix3x3
      if (math.det_3x3(basis) < 0) for (const row of basis) row[2] = -row[2]
      axes = { values: order.map((idx) => values[idx]) as Vec3, vectors: basis, isotropic }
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
    scales?: TensorLayer['element_scales']
    hidden?: ElementSymbol[]
  },
): (TensorEllipsoid | null)[] {
  if (scale !== undefined && (!Number.isFinite(scale) || scale <= 0))
    throw new Error(`Site tensor scale must be finite and positive`)
  const hidden = elements?.hidden?.length ? new Set(elements.hidden) : undefined
  for (const factor of Object.values(elements?.scales ?? {}))
    if (!Number.isFinite(factor) || factor <= 0)
      throw new Error(`Element tensor scale must be finite and positive`)
  // One scale per frame preserves magnitude ratios between sites, even when filtered.
  let maximum = 0
  if (scale === undefined)
    for (const frame of axes) if (frame) maximum = Math.max(maximum, magnitude(frame.values))
  return axes.map((frame, site_idx) => {
    if (!frame) return null
    const element = elements?.sites[site_idx].species[0].element
    if (element && hidden?.has(element)) return null
    const factor = element ? (elements?.scales?.[element] ?? 1) : 1
    const { values, vectors } = frame
    const largest = magnitude(values)
    if (largest === 0) return null
    // Keep discs and needles invertible for picking and lighting. Three's instance
    // normal transform divides by squared column lengths in float32.
    const semi_axes = values.map((val) => {
      const length = Math.max(Math.abs(val), largest * 0.001)
      return factor * (scale === undefined ? 0.5 * (length / maximum) : scale * length)
    }) as Vec3
    if (semi_axes.some((axis) => !(axis ** 2 >= 2 ** -126 && axis ** 2 < 2 ** 128)))
      throw new Error(
        `Site tensor at index ${site_idx} exceeds the display range at scale ${scale}`,
      )
    return { values, semi_axes, transform: scale_columns(vectors, semi_axes) }
  })
}
