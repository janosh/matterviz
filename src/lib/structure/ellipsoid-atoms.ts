// One InstancedMesh of unit spheres, each instance stretched by its site's
// ellipsoid transform (axes · diag(semi_axes)). Three's instance node
// transforms normals by the inverse transpose, so the stretched spheres shade correctly.
import { type Matrix3x3, type Vec3, grow_capacity } from '#lib/math.ts'
import { atom_field_color, type AtomColorField } from './atom-color-field.ts'
import type { InstancedAtom } from './atom-instances.ts'
import { cutaway_excludes, cutaway_planes } from './cutaway.ts'
import { set_instance_color, set_material_opacity } from './instance-colors.ts'
import { create_fat_segments, update_fat_segments } from './polyhedra-render.ts'
import { tensor_axis_color, TENSOR_SHELL_OPACITY, type TensorLayer } from './site-tensors.ts'
import {
  dot,
  fwidth,
  mix,
  normalView,
  positionGeometry,
  positionViewDirection,
  smoothstep,
  uniform,
  vec3,
  vec4,
} from 'three/tsl'
import {
  Color,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  Matrix4,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  SphereGeometry,
} from 'three/webgpu'
import type { Intersection, Raycaster } from 'three/webgpu'

export type EllipsoidAtom = InstancedAtom & {
  ellipsoid: Matrix3x3
  layer_idx?: number
  shell_color?: string
  axis_values?: Vec3
}

// Each principal plane cuts the unit sphere at one zero coordinate. Measure distance
// in screen pixels using the unstretched coordinates so the rings stay thin at any zoom.
function tensor_shell_material({ opacity, visible }: MeshStandardNodeMaterial) {
  const alpha = uniform(TENSOR_SHELL_OPACITY)
  const surface = uniform(1)
  const rings = uniform(1)
  const shell = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    opacity,
    visible,
  })
  const local = positionGeometry.toVarying(`vTensorLocal`)
  const distance = local.abs().div(fwidth(local).max(1e-6))
  const nearest = distance.x.min(distance.y).min(distance.z)
  const ring = smoothstep(0.25, 1.25, nearest).oneMinus()
  const rim = dot(normalView, positionViewDirection).abs().clamp().oneMinus().pow(2)
  const accent = ring.mul(rings).max(rim.mul(surface))
  // Boost the rings to 92% at the default 20% fill. Both fade to zero together.
  // Three multiplies the result by the group's opacity, including ghost images.
  const ring_alpha = alpha.mul(0.92 / TENSOR_SHELL_OPACITY).min(1)
  shell.colorNode = vec4(
    vec3(accent.mul(-0.45).add(1.3)),
    mix(alpha.mul(surface), ring_alpha, accent),
  )
  return { material: shell, alpha, surface, rings }
}

const color = new Color()
const matrix = new Matrix4()

// Picks and reports instanceId as the index into the atoms passed to update, like the sphere
// meshes, so the scene's per-mesh pointer handlers resolve sites the same way. A `ghost` group
// draws edit-atoms mode's image atoms faded and at half opacity, like the image spheres.
export class EllipsoidAtoms extends Group {
  constructor(private readonly ghost = false) {
    super()
  }
  private mesh: InstancedMesh<
    SphereGeometry,
    MeshStandardNodeMaterial | MeshBasicNodeMaterial
  > | null = null
  private axes?: ReturnType<typeof create_fat_segments>
  private segments = 0
  private readonly material = new MeshStandardNodeMaterial()
  private shell?: ReturnType<typeof tensor_shell_material>

  // Buffers are rewritten in place while capacity suffices; a new tessellation or a larger
  // atom count replaces the mesh
  update(
    atoms: readonly EllipsoidAtom[],
    segments: number,
    color_field?: AtomColorField,
  ): void {
    // Most structures have neither tensors nor ghost ellipsoids. Avoid tessellating
    // empty groups, but keep an existing buffer ready for the next populated frame.
    if (!atoms.length) {
      if (this.mesh) this.mesh.count = 0
      return
    }
    const capacity = this.mesh?.instanceMatrix.count ?? 0
    if (!this.mesh || atoms.length > capacity || segments !== this.segments) {
      this.retire()
      this.segments = segments
      const geometry = new SphereGeometry(1, segments, segments)
      const mesh = new InstancedMesh(
        geometry,
        this.material,
        grow_capacity(capacity, atoms.length),
      )
      mesh.instanceMatrix.setUsage(DynamicDrawUsage)
      mesh.frustumCulled = false
      mesh.raycast = () => undefined // the group picks, see raycast below
      this.add(mesh)
      this.mesh = mesh
    }
    const { mesh } = this
    // A selected tensor replaces the thermal layer for the whole structure.
    mesh.material =
      atoms[0].shell_color === undefined
        ? this.material
        : (this.shell ??= tensor_shell_material(this.material)).material
    for (const [slot, { position, ellipsoid, shell_color, color: css }] of atoms.entries()) {
      const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = ellipsoid
      // oxfmt-ignore
      matrix.set(
        xx, xy, xz, position[0],
        yx, yy, yz, position[1],
        zx, zy, zz, position[2],
        0, 0, 0, 1,
      )
      mesh.setMatrixAt(slot, matrix)
      set_instance_color(color, shell_color ?? css ?? `#999999`, this.ghost)
      if (color_field && shell_color === undefined)
        atom_field_color(color_field, position, color)
      mesh.setColorAt(slot, color) // allocates instanceColor before the first render
    }
    mesh.count = atoms.length
    mesh.boundingSphere = null // raycast recomputes it for the moved instances
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }

  // One overlay per group. A principal axis is unoriented, so draw both halves,
  // tip to tip through the ellipsoid. Each column already includes its length.
  update_axes(atoms: readonly EllipsoidAtom[], mode: TensorLayer['axis_color']): void {
    if (!mode || !atoms.length) {
      if (this.axes) this.axes.visible = false
      return
    }
    const positions = new Float32Array(atoms.length * 18)
    const colors = new Float32Array(positions.length)
    let offset = 0
    for (const { position, ellipsoid, axis_values } of atoms) {
      if (!axis_values) continue
      for (const [col, value] of axis_values.entries()) {
        if (value === 0) continue
        const css = tensor_axis_color(col, value, mode)
        set_instance_color(color, css, this.ghost)
        for (const sign of [-1, 1]) {
          color.toArray(colors, offset)
          for (let idx = 0; idx < 3; idx++)
            positions[offset++] = position[idx] + sign * ellipsoid[idx][col]
        }
      }
    }
    const points = positions.subarray(0, offset)
    const rgb = colors.subarray(0, offset)
    if (this.axes) {
      this.axes.visible = true
      update_fat_segments(this.axes, points, rgb)
    } else {
      this.axes = create_fat_segments(points, rgb)
      this.axes.renderOrder = 1
      Object.assign(this.axes.material, {
        linewidth: 2.5,
        // Test against opaque cores and bonds. The translucent shells don't write depth.
        depthWrite: false,
        transparent: true,
        opacity: this.material.opacity,
      })
      this.add(this.axes)
    }
  }

  set_opacity(
    opacity: number,
    fill = TENSOR_SHELL_OPACITY,
    show_shell = true,
    show_rings = true,
  ): void {
    if (!Number.isFinite(fill) || fill < 0 || fill > 1)
      throw new Error(`Site tensor opacity must be between 0 and 1`)
    set_material_opacity(this.material, opacity, this.ghost)
    // Options can arrive before the first matching site, e.g. when unhiding an element.
    if (this.shell || fill !== TENSOR_SHELL_OPACITY || !show_shell || !show_rings) {
      this.shell ??= tensor_shell_material(this.material)
      this.shell.alpha.value = fill
      this.shell.surface.value = Number(show_shell)
      this.shell.rings.value = Number(show_rings)
      this.shell.material.opacity = this.material.opacity
      this.shell.material.visible =
        this.material.visible && fill > 0 && (show_shell || show_rings)
    }
    if (this.axes) this.axes.material.opacity = this.material.opacity
  }

  override dispose(): void {
    this.retire()
    this.material.dispose()
    this.shell?.material.dispose()
    if (this.axes) {
      this.remove(this.axes)
      this.axes.geometry.dispose()
      this.axes.material.dispose()
      this.axes = undefined
    }
  }

  // Triangle hits on the stretched spheres, minus those a cutaway clipped away
  override raycast(raycaster: Raycaster, intersects: Intersection[]): void {
    if (!this.mesh?.material.visible) return
    const hits: Intersection[] = []
    InstancedMesh.prototype.raycast.call(this.mesh, raycaster, hits)
    const planes = cutaway_planes(this)
    for (const hit of hits)
      if (!cutaway_excludes(planes, hit.point)) intersects.push({ ...hit, object: this })
  }

  private retire(): void {
    if (!this.mesh) return
    this.remove(this.mesh)
    this.mesh.geometry.dispose()
    this.mesh.dispose()
    this.mesh = null
  }
}
