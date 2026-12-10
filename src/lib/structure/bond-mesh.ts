import {
  attribute,
  cross,
  normalGeometry,
  positionGeometry,
  transformNormalToView,
  vec3,
} from 'three/tsl'
import {
  type Color,
  type Intersection,
  type Material,
  type MeshBasicNodeMaterial,
  type Node,
  type Raycaster,
  BufferGeometry,
  CylinderGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Line3,
  Matrix4,
  Mesh,
  Vector3,
} from 'three/webgpu'
import type { BondColorMode, BondData, BondPlacements } from './bond-rendering.ts'
import {
  BOND_ORDER_COLORS,
  BOND_ORDERS,
  BondFrame,
  bond_order_at,
  bond_site_1,
  bond_site_2,
  instance_count_for_order,
  prepare_bond_placements,
} from './bond-rendering.ts'
import { same_values } from '#lib/math.ts'
import { cutaway_excludes, cutaway_planes } from './cutaway.ts'
import { InstanceColors } from './instance-colors.ts'
import { css_to_linear_rgb } from '#lib/scene/colors.ts'
import type { BondPair } from './index.ts'

// Colors of bonds drawn by length: linear RGBA at LENGTH_RAMP_SIZE even steps of length from
// `min`, `scale` ramp lengths per unit of bond length (0 when every bond is as long)
export const LENGTH_RAMP_SIZE = 256
export type LengthColors = { ramp: Float32Array; min: number; scale: number }

// Linear RGB of each bond order's color, three floats per BOND_ORDERS entry: a typed array like
// the site palette, which keeps the color loop on one array type
const ORDER_RGB = Float32Array.from(
  BOND_ORDERS.flatMap((order) =>
    order ? css_to_linear_rgb(BOND_ORDER_COLORS[order]) : [0, 0, 0],
  ),
)

// Center and displacement preserve short bonds far from the origin. Sending two rounded
// endpoints instead would lose their separation. Radius/offset encode multiple bond orders.
export class BondMesh extends Mesh<InstancedBufferGeometry> {
  centers: InstancedBufferAttribute
  deltas: InstancedBufferAttribute
  sizes: InstancedBufferAttribute
  colors_start: InstanceColors
  colors_end: InstanceColors
  readonly instanceColor = null
  override count = 0
  thickness = 1
  // Set while bonds are colored by length: instances with a negative start color take theirs
  // from this ramp in the shader, leaving their two color attributes unread
  length_colors?: LengthColors
  // The palette and copies of the topology the colors were last written for (columns arrive
  // fresh per frame): playback frames keeping both skip the loop
  private marked = false // every instance's start color is negative (see update_colors)
  private colored?: {
    indices: Uint32Array
    orders: Uint8Array
    site_rgb: Float32Array
    by_order: boolean
  }

  constructor(source = new BufferGeometry(), material?: Material, capacity = 0) {
    const geometry = new InstancedBufferGeometry()
    geometry.index = source.index
    geometry.attributes = { ...source.attributes }
    super(geometry, material)
    this.centers = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
    this.deltas = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
    this.sizes = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
    this.colors_start = new InstanceColors(new Float32Array(capacity * 3), 3)
    this.colors_end = new InstanceColors(new Float32Array(capacity * 3), 3)
    geometry.setAttribute(`bondCenter`, this.centers)
    geometry.setAttribute(`bondDelta`, this.deltas)
    geometry.setAttribute(`bondSize`, this.sizes)
    geometry.setAttribute(`instanceColorStart`, this.colors_start)
    geometry.setAttribute(`instanceColorEnd`, this.colors_end)
    this.frustumCulled = false
    this.raycast = () => undefined // Editable bond picking uses the captured bond endpoints.
  }

  update(placements: BondPlacements): void {
    const count = placements.instance_count
    if (count > this.centers.count)
      throw new RangeError(
        `Bond capacity ${this.centers.count} cannot hold ${count} instances`,
      )
    this.centers.array.set(placements.centers)
    this.deltas.array.set(placements.deltas)
    this.sizes.array.set(placements.sizes)
    this.count = count
    this.geometry.instanceCount = count
    for (const buffer of [this.centers, this.deltas, this.sizes]) {
      buffer.clearUpdateRanges()
      buffer.addUpdateRange(0, count * buffer.itemSize)
      buffer.needsUpdate = true
    }
  }

  getMatrixAt(idx: number, target: Matrix4): void {
    const thickness = Math.fround(this.thickness)
    const radius = Math.fround(this.sizes.getX(idx) * thickness)
    const delta_x = this.deltas.getX(idx),
      delta_y = this.deltas.getY(idx),
      delta_z = this.deltas.getZ(idx)
    const height = Math.hypot(delta_x, delta_y, delta_z)
    const basis = this.sizes.getZ(idx)
    let right_x = 1,
      right_z = 0,
      up_x = 0,
      up_y = 0,
      up_z = delta_y < 0 ? -1 : 1
    if (basis === 2) {
      const transverse = Math.hypot(delta_x, delta_z)
      right_x = -delta_z / transverse
      right_z = delta_x / transverse
      up_x = (-delta_y / height) * right_z
      up_y = (delta_x * right_z - delta_z * right_x) / height
      up_z = (delta_y / height) * right_x
    }
    const offset = Math.fround(this.sizes.getY(idx) * thickness) * Math.sign(radius)
    target.set(
      right_x * radius,
      delta_x,
      up_x * radius,
      this.centers.getX(idx) + right_x * offset,
      0,
      delta_y,
      up_y * radius,
      this.centers.getY(idx),
      right_z * radius,
      delta_z,
      up_z * radius,
      this.centers.getZ(idx) + right_z * offset,
      0,
      0,
      0,
      1,
    )
  }

  override copy(source: this, recursive = true): this {
    super.copy(source, recursive)
    this.geometry = source.geometry.clone()
    this.centers = this.geometry.getAttribute(`bondCenter`) as InstancedBufferAttribute
    this.deltas = this.geometry.getAttribute(`bondDelta`) as InstancedBufferAttribute
    this.sizes = this.geometry.getAttribute(`bondSize`) as InstancedBufferAttribute
    this.colors_start = this.geometry.getAttribute(`instanceColorStart`) as InstanceColors
    this.colors_end = this.geometry.getAttribute(`instanceColorEnd`) as InstanceColors
    this.count = source.count
    this.thickness = source.thickness
    this.length_colors = source.length_colors
    this.colored = undefined // the cloned color attributes start with fresh history
    return this
  }

  // Mesh-owned buffers and history stay together across growth, copying and disposal.
  update_colors(
    bonds: BondData,
    placements: BondPlacements,
    // linear RGB per site: six floats copied per cylinder, a new array when a color changes
    site_rgb: Float32Array,
    uniform_color: string | undefined,
    // per-bond color for both ends, overriding the endpoint sites' colors where defined
    bond_colors?: readonly (string | undefined)[],
    // `order`: bonds with an order take its BOND_ORDER_COLORS color at both ends. `length`:
    // site_rgb is negative, which hands bonds without a color of their own to length_colors.
    mode: BondColorMode = `gradient`,
  ): boolean {
    // By length the shader reads no color: mark every instance the buffer can hold once, and
    // neither playback nor a changed topology writes a color again
    if (mode === `length` && !bond_colors) {
      if (this.marked) return false
      this.marked = true
      this.colored = undefined
      this.colors_start.array.fill(-1)
      this.colors_start.upload(this.colors_start.count)
      return true
    }
    this.marked = false
    const by_order = mode === `order`
    // Packed endpoints are unsigned indices. A uniform palette covering its highest index
    // makes every cylinder color independent of topology and bond order between frames.
    if (
      !bond_colors &&
      !by_order &&
      uniform_color !== undefined &&
      bonds instanceof BondFrame &&
      placements.max_site_idx * 3 < site_rgb.length
    ) {
      this.colored = undefined
      const changed = this.colors_start.fill_color(uniform_color)
      return this.colors_end.fill_color(uniform_color) || changed
    }
    const columns = bonds instanceof BondFrame ? bonds.columns : undefined
    const last = this.colored
    if (
      !bond_colors &&
      columns &&
      site_rgb === last?.site_rgb &&
      by_order === last.by_order &&
      same_values(columns.indices, last.indices) &&
      same_values(columns.orders, last.orders)
    )
      return false
    const [start, end] = [this.colors_start.array, this.colors_end.array]
    let offset = 0
    for (let idx = 0; idx < bonds.length; idx++) {
      const site_idx_1 = bond_site_1(bonds, idx)
      const site_idx_2 = bond_site_2(bonds, idx)
      // packed bonds hold their order's BOND_ORDERS index
      const order_idx = columns
        ? columns.orders[idx]
        : BOND_ORDERS.indexOf(bond_order_at(bonds, idx))
      const override = bond_colors?.[idx]
      // an override or order colors both ends, the palette each end by its site
      let source: ArrayLike<number> = site_rgb
      let from_1 = site_idx_1 * 3
      let from_2 = site_idx_2 * 3
      if (override) {
        source = css_to_linear_rgb(override)
        from_1 = 0
        from_2 = 0
      } else if (by_order && order_idx > 0) {
        source = ORDER_RGB
        from_1 = order_idx * 3
        from_2 = from_1
      } else if (Math.max(site_idx_1, site_idx_2) * 3 >= site_rgb.length)
        throw new RangeError(
          `Missing bond endpoint color for site indices ${site_idx_1}, ${site_idx_2}`,
        )
      const copies = instance_count_for_order(BOND_ORDERS[order_idx])
      for (let copy_idx = 0; copy_idx < copies; copy_idx++, offset += 3)
        for (let channel = 0; channel < 3; channel++) {
          start[offset + channel] = source[from_1 + channel]
          end[offset + channel] = source[from_2 + channel]
        }
    }
    this.colored =
      bond_colors || !columns
        ? undefined
        : {
            indices: columns.indices.slice(),
            orders: columns.orders.slice(),
            site_rgb,
            by_order,
          }
    this.colors_start.upload(placements.instance_count)
    this.colors_end.upload(placements.instance_count)
    return true
  }

  // Instance `idx`'s color where its length sets it (see length_colors), as the shader draws it
  length_color(idx: number, target: Color): Color | undefined {
    const colors = this.length_colors
    if (!colors || this.colors_start.getX(idx) >= 0) return undefined
    const length = Math.hypot(
      this.deltas.getX(idx),
      this.deltas.getY(idx),
      this.deltas.getZ(idx),
    )
    const fraction = Math.min(1, Math.max(0, (length - colors.min) * colors.scale))
    return target.fromArray(colors.ramp, Math.round(fraction * (LENGTH_RAMP_SIZE - 1)) * 4)
  }

  dispose(): void {
    this.geometry.dispose()
  }
}

// Unit-cylinder transforms of one bond's strands as drawn (1-3 by order, offset sideways), in
// the bonds' parent space: for highlighting or hit-testing a single bond strand by strand
let strand_layout: BondMesh | undefined
export function bond_strand_matrices(bond: BondPair, thickness: number): Matrix4[] {
  strand_layout ??= new BondMesh(new BufferGeometry(), undefined, 3)
  const layout = strand_layout
  layout.update(prepare_bond_placements([bond]))
  layout.thickness = thickness
  return Array.from({ length: layout.count }, (_unused, idx) => {
    const matrix = new Matrix4()
    layout.getMatrixAt(idx, matrix)
    return matrix
  })
}

// The drawn bonds' cylinder: picking and a measured bond's tint reuse it so their faces coincide
export const UNIT_CYLINDER = new CylinderGeometry(1, 1, 1, 8)
let bond_candidate: Mesh | undefined
const bond_axis = new Line3()
const strand_center = new Vector3()
const axis_point = new Vector3()
// Raycast a bond's strands at `hit_thickness` (an edit target's enlarged radius) for cutaway-aware
// picking, keeping only hits beside a stretch of the drawn bond (strands at `thickness`) the
// cutaway keeps: an enlarged target must not resurrect a clipped bond, but stays easy to hit
// where the bond shows.
export function raycast_bond(
  target: Mesh,
  bond: BondPair,
  thickness: number,
  raycaster: Raycaster,
  hits: Intersection[],
  hit_thickness = thickness,
): void {
  if (!target.parent) return
  bond_candidate ??= new Mesh(UNIT_CYLINDER)
  const candidate = bond_candidate
  candidate.material = target.material
  const { matrixWorld } = target.parent
  // how far the drawn strands reach from the bond axis (double/triple bonds sit beside it)
  bond_axis.start.fromArray(bond.pos_1)
  bond_axis.end.fromArray(bond.pos_2)
  const local_reach = Math.max(
    ...bond_strand_matrices(bond, thickness).map(({ elements }) => {
      strand_center.set(elements[12], elements[13], elements[14])
      bond_axis.closestPointToPoint(strand_center, false, axis_point)
      // column 0 is the strand's radial axis scaled by its radius
      return (
        strand_center.distanceTo(axis_point) +
        Math.hypot(elements[0], elements[1], elements[2])
      )
    }),
  )
  const reach = local_reach * matrixWorld.getMaxScaleOnAxis()
  bond_axis.applyMatrix4(matrixWorld)
  const planes = cutaway_planes(target)
  for (const matrix of bond_strand_matrices(bond, hit_thickness)) {
    candidate.matrixWorld.multiplyMatrices(matrixWorld, matrix)
    const first_hit = hits.length
    candidate.raycast(raycaster, hits)
    const strand_hits = hits.splice(first_hit)
    for (const hit of strand_hits) {
      bond_axis.closestPointToPoint(hit.point, true, axis_point)
      if (cutaway_excludes(planes, axis_point, reach)) continue
      hits.push({ ...hit, object: target })
    }
  }
}

export function set_bond_placement(
  material: MeshBasicNodeMaterial,
  thickness: Node<`float`>,
): void {
  const center = attribute<`vec3`>(`bondCenter`, `vec3`)
  const delta = attribute<`vec3`>(`bondDelta`, `vec3`)
  const size = attribute<`vec3`>(`bondSize`, `vec3`)
  const radius = size.x.mul(thickness)
  const offset = size.y.mul(thickness)
  const height = delta.length()
  const direction = height
    .greaterThanEqual(1e-10)
    .select(delta.div(height.max(1e-30)), vec3(0, 1, 0))
  const radial_length = direction.xz.length()
  const right = size.z
    .equal(2)
    .select(
      vec3(direction.z.negate(), 0, direction.x).div(radial_length.max(1e-30)),
      vec3(1, 0, 0),
    )
  const up = size.z
    .equal(2)
    .select(cross(right, direction), vec3(0, 0, delta.y.lessThan(0).select(-1, 1)))
  const lateral = positionGeometry.x.mul(radius).add(offset.mul(radius.sign()))
  material.positionNode = center
    .add(right.mul(lateral))
    .add(delta.mul(positionGeometry.y))
    .add(up.mul(positionGeometry.z.mul(radius)))
  const inverse_radius = radius.notEqual(0).select(radius.reciprocal(), 0)
  const inverse_height = height.greaterThanEqual(1e-10).select(height.reciprocal(), 0)
  const normal = right
    .mul(normalGeometry.x.mul(inverse_radius))
    .add(direction.mul(normalGeometry.y.mul(inverse_height)))
    .add(up.mul(normalGeometry.z.mul(inverse_radius)))
  material.normalNode = transformNormalToView(normal)
}
