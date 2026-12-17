import type { ElementSymbol } from '#lib/element/types.ts'
import * as math from '#lib/math.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import type { AnyStructure, Site } from './index.ts'
import { is_full_occupancy, single_element_occupancy } from './partial-occupancy.ts'
import { numeric_sites } from './site.ts'
import { ADP_KEY, scale_columns, symmetric_eigen_3x3 } from './thermal-ellipsoids.ts'

export const TENSOR_AXIS_COLORS = { positive: `#0072ce`, negative: `#ffb000` }
export const TENSOR_SHELL_COLOR = `#009c99`
export const TENSOR_SHELL_OPACITY = 0.2

export type SiteTensorSettings = {
  key: string // Cartesian 3×3 tensor in site.properties[key]
  scale?: number // Å per unit across all sites. Omit to fit the largest semi-axis to 0.5 Å.
  color?: string // CSS color of the translucent shell. The atom retains its own color.
  element_colors?: Partial<Record<ElementSymbol, string>> // Shell colors overriding color by element
  opacity?: number // Shell fill from 0 (hidden, including rings) to 1 (opaque). Defaults to 0.2.
  show_axes?: boolean // overlay the principal axes, colored by sign
  anisotropy_only?: boolean // subtract the isotropic part (trace / 3) before diagonalization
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
  // Rounded directions must not introduce anisotropy into an isotropic tensor.
  if (values[0] === values[1] && values[1] === values[2])
    return scale_columns(math.IDENTITY_3X3, values)
  return math.dot(scale_columns(vectors, values), transpose)
}

type PrincipalAxes = ReturnType<typeof symmetric_eigen_3x3> & { isotropic: number }

// A supercell and its image sites share the original matrix objects. Diagonalize each
// once per input change, independently of display scale and camera direction.
export function site_tensor_axes(
  sites: Site[],
  key: string,
  anisotropy_only = false,
): (PrincipalAxes | null)[] {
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
    const axes = { ...symmetric_eigen_3x3(symmetric), isotropic }
    cache.set(tensor, axes)
    return axes
  })
}

export type TensorEllipsoid = { values: Vec3; semi_axes: Vec3; transform: Matrix3x3 }

// Signed eigenvalues are ascending, so either end can be the longest axis.
const magnitude = (values: Vec3) => Math.max(-values[0], values[2])

export function scale_site_tensors(
  axes: (PrincipalAxes | null)[],
  scale?: number,
): (TensorEllipsoid | null)[] {
  if (scale !== undefined && (!Number.isFinite(scale) || scale <= 0))
    throw new Error(`Site tensor scale must be finite and positive`)
  // One scale per frame preserves magnitude ratios between sites, even when filtered.
  let maximum = 0
  if (scale === undefined)
    for (const frame of axes) if (frame) maximum = Math.max(maximum, magnitude(frame.values))
  return axes.map((frame, site_idx) => {
    if (!frame) return null
    const { values, vectors } = frame
    const largest = magnitude(values)
    if (largest === 0) return null
    // Keep discs and needles invertible for picking and lighting. Three's instance
    // normal transform divides by squared column lengths in float32.
    const semi_axes = values.map((val) => {
      const length = Math.max(Math.abs(val), largest * 0.001)
      return scale === undefined ? 0.5 * (length / maximum) : scale * length
    }) as Vec3
    if (semi_axes.some((axis) => !(axis ** 2 >= 2 ** -126 && axis ** 2 < 2 ** 128)))
      throw new Error(
        `Site tensor at index ${site_idx} exceeds the display range at scale ${scale}`,
      )
    return { values, semi_axes, transform: scale_columns(vectors, semi_axes) }
  })
}
