import {
  attribute,
  cross,
  float,
  normalGeometry,
  positionGeometry,
  transformNormalToView,
  uniform,
  vec3,
} from 'three/tsl'
import {
  BufferGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  type Material,
  type Matrix4,
  Mesh,
  MeshStandardNodeMaterial,
  type Node,
  Quaternion,
  Vector3,
} from 'three/webgpu'
import { type ArrowPlacements, MAX_HEAD_FRACTION, arrow_parts } from './vectors.ts'
import { InstanceColors } from './instance-colors.ts'

// Both primitives share eight placement floats per arrow. Their dimensions are uniforms;
// the vertex shader derives each center and scale without per-frame CPU transforms.
export class ArrowMesh extends Mesh<InstancedBufferGeometry> {
  origins: InstancedBufferAttribute
  rotations: InstancedBufferAttribute
  lengths: InstancedBufferAttribute
  // `instanceColor` would enable Three's matrix-instancing color path on this custom mesh.
  colors: InstanceColors
  override count = 0
  part = 0
  dimensions: [number, number, number] = [0, 0, 0]

  constructor(
    source = new BufferGeometry(),
    material?: Material,
    capacity = 0,
    shared?: Pick<ArrowMesh, 'origins' | 'rotations' | 'lengths' | 'colors'>,
  ) {
    const geometry = new InstancedBufferGeometry()
    geometry.index = source.index
    geometry.attributes = { ...source.attributes }
    geometry.type = source.type
    super(geometry, material)
    this.origins =
      shared?.origins ?? new InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
    this.rotations =
      shared?.rotations ?? new InstancedBufferAttribute(new Float32Array(capacity * 4), 4)
    this.lengths =
      shared?.lengths ?? new InstancedBufferAttribute(new Float32Array(capacity), 1)
    this.colors = shared?.colors ?? new InstanceColors(new Float32Array(capacity * 3), 3)
    geometry.setAttribute(`arrowOrigin`, this.origins)
    geometry.setAttribute(`arrowRotation`, this.rotations)
    geometry.setAttribute(`arrowLength`, this.lengths)
    geometry.setAttribute(`arrowColor`, this.colors)
    this.frustumCulled = false
    this.raycast = () => undefined // Arrow overlays are display-only.
  }

  getMatrixAt(idx: number, target: Matrix4): void {
    const length = this.lengths.getX(idx)
    const rotation = new Quaternion().fromArray(this.rotations.array, idx * 4)
    const position = new Vector3().fromBufferAttribute(this.origins, idx)
    const size = new Vector3()
    if (length > 0) {
      // the shader reads the dimensions from an f32 uniform
      const [shaft_size, head_size, head_length] = this.dimensions
      const { shaft_len, shaft_radius, head_len, head_radius } = arrow_parts(length, [
        Math.fround(shaft_size),
        Math.fround(head_size),
        Math.fround(head_length),
      ])
      const [radius, extent, offset] =
        this.part === 0
          ? [shaft_radius, shaft_len, shaft_len * 0.5]
          : [head_radius, head_len, shaft_len + head_len * 0.5]
      if (extent > 0) size.set(radius, extent, radius)
      position.add(new Vector3(0, offset, 0).applyQuaternion(rotation))
    }
    target.compose(position, rotation, size)
  }

  override copy(source: this, recursive = true): this {
    super.copy(source, recursive)
    this.geometry = source.geometry.clone()
    this.origins = this.geometry.getAttribute(`arrowOrigin`) as InstancedBufferAttribute
    this.rotations = this.geometry.getAttribute(`arrowRotation`) as InstancedBufferAttribute
    this.lengths = this.geometry.getAttribute(`arrowLength`) as InstancedBufferAttribute
    this.colors = this.geometry.getAttribute(`arrowColor`) as InstanceColors
    this.count = source.count
    this.part = source.part
    this.dimensions = [...source.dimensions]
    return this
  }

  upload(placements: ArrowPlacements): void {
    const { count, origins, rotations, lengths } = placements
    if (count > this.origins.count)
      throw new RangeError(
        `Arrow capacity ${this.origins.count} cannot hold ${count} instances`,
      )
    this.origins.array.set(origins)
    this.rotations.array.set(rotations)
    this.lengths.array.set(lengths)
    for (const buffer of [this.origins, this.rotations, this.lengths]) {
      buffer.clearUpdateRanges()
      buffer.addUpdateRange(0, count * buffer.itemSize)
      buffer.needsUpdate = true
    }
  }

  update_colors(css_colors: readonly string[] | string): boolean {
    const count = this.count
    if (typeof css_colors !== `string` && css_colors.length !== count)
      throw new RangeError(`Expected ${count} arrow colors, received ${css_colors.length}`)
    if (typeof css_colors === `string`) return this.colors.fill_color(css_colors, count)
    for (let idx = 0; idx < count; idx++) this.colors.write_color(idx, css_colors[idx])
    return this.colors.flush(count)
  }

  override dispose(): void {
    this.geometry.dispose()
  }
}

export function arrow_material(part: number) {
  const dimensions = uniform(new Vector3())
  const material = new MeshStandardNodeMaterial()
  const origin = attribute<`vec3`>(`arrowOrigin`, `vec3`)
  const length = attribute<`float`>(`arrowLength`, `float`)
  const rotation = attribute<`vec4`>(`arrowRotation`, `vec4`)
  const valid = length.greaterThan(0)
  // Line for line the TSL twin of arrow_parts (vectors.ts), which the CPU matrices, export
  // and tests use; keep both in step since node tests can't run this shader.
  const resolve = (size: Node<`float`>, ref_len: Node<`float`>) =>
    size.lessThan(0).select(ref_len.mul(size.negate()), size)
  const full_head_len = resolve(dimensions.z, length)
  const head_len = full_head_len.min(length.mul(MAX_HEAD_FRACTION))
  const head_scale = full_head_len
    .greaterThan(head_len)
    .select(head_len.div(full_head_len), float(1))
  const shaft_len = length.sub(head_len)
  const head_radius = resolve(dimensions.y, length).mul(head_scale)
  const full_shaft_radius = resolve(dimensions.x, shaft_len)
  const shaft_radius = head_scale
    .lessThan(1)
    .and(head_radius.greaterThan(0))
    .select(full_shaft_radius.min(head_radius), full_shaft_radius)
  const [radius, extent] = part === 0 ? [shaft_radius, shaft_len] : [head_radius, head_len]
  const visible = valid.and(extent.greaterThan(0))
  const scale = visible.select(vec3(radius, extent, radius), vec3(0))
  const offset = valid.select(
    part === 0 ? shaft_len.mul(0.5) : shaft_len.add(head_len.mul(0.5)),
    0,
  )
  const rotate = (vector: Node<`vec3`>) => {
    const product = cross(rotation.xyz, vector).add(vector.mul(rotation.w))
    return vector.add(cross(rotation.xyz, product).mul(2))
  }
  material.positionNode = rotate(positionGeometry.mul(scale).add(vec3(0, offset, 0))).add(
    origin,
  )
  const inverse_scale = scale.abs().greaterThan(0).select(scale.reciprocal(), vec3(0))
  material.normalNode = transformNormalToView(rotate(normalGeometry.mul(inverse_scale)))
  material.colorNode = attribute(`arrowColor`, `vec3`)
  return { material, dimensions }
}
