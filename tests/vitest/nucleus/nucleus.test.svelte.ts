import {
  nuclear_radius,
  Nucleus,
  NUCLEON_COLORS,
  NUCLEON_RADIUS,
  pack_nucleons,
} from '#lib/nucleus/index.ts'
import { euclidean_dist } from '#lib/math.ts'
import { type ComponentProps, flushSync, mount, unmount } from 'svelte'
import { Color, type InstancedMesh } from 'three/webgpu'
import { expect, test, vi } from 'vite-plus/test'
import { threlte_stub } from '../isosurface/threlte-stub.ts'

vi.mock(`@threlte/core`, async (original) =>
  (await import(`../isosurface/threlte-stub.ts`)).mock_threlte_core(original),
)

test.each([
  [1, 0],
  [1, 1],
  [2, 2],
  [8, 8],
  [26, 30],
  [82, 126],
])(`%i protons and %i neutrons pack into a mixed ball`, (protons, neutrons) => {
  const nucleons = pack_nucleons(protons, neutrons)
  const n_nucleons = protons + neutrons
  expect(nucleons.filter(({ kind }) => kind === `proton`)).toHaveLength(protons)
  expect(nucleons).toHaveLength(n_nucleons)
  expect(pack_nucleons(protons, neutrons)).toStrictEqual(nucleons)
  for (const [idx, { position }] of nucleons.entries()) {
    expect(Math.hypot(...position)).toBeLessThan(1.4 * nuclear_radius(n_nucleons))
    const gaps = nucleons
      .filter((_, other) => other !== idx)
      .map((other) => euclidean_dist(position, other.position) / (2 * NUCLEON_RADIUS))
    if (gaps.length === 0) continue
    expect(Math.min(...gaps)).toBeGreaterThan(0.85) // hardly overlaps
    expect(Math.min(...gaps)).toBeLessThan(1.01) // touches a neighbor
  }
})

test(`pack_nucleons handles no nucleons and rejects fractions`, () => {
  expect(pack_nucleons(0, 0)).toStrictEqual([])
  expect(() => pack_nucleons(1.5, 0)).toThrow(`got 1.5 protons`)
})

test(`Nucleus colors its nucleons and reports hovers and clicks`, () => {
  const on_click = vi.fn()
  const props: ComponentProps<typeof Nucleus> = $state({
    protons: 2,
    neutrons: 2,
    colors: { neutron: `#00ff00` },
    on_click,
    hovered_idx: null,
  })
  const component = mount(Nucleus, { target: document.body, props })
  flushSync()
  type Handler = (event: { instanceId?: number }) => void
  const node = () => {
    const found = threlte_stub.nodes.findLast(({ props: { is } }) => is)?.props
    if (!found) throw new Error(`no mesh`)
    return found as { is: InstancedMesh } & Record<
      `onpointermove` | `onpointerleave` | `onclick`,
      Handler
    >
  }
  const color_at = (idx: number) => {
    const color = new Color()
    node().is.getColorAt(idx, color)
    return color.getHexString()
  }
  const nucleons = pack_nucleons(2, 2)
  const base = nucleons.map(({ kind }) =>
    kind === `neutron` ? `00ff00` : NUCLEON_COLORS.proton.slice(1),
  )
  expect(nucleons.map((_, idx) => color_at(idx))).toStrictEqual(base)

  node().onpointermove({ instanceId: 1 })
  flushSync()
  expect(props.hovered_idx).toBe(1)
  expect(color_at(1)).not.toBe(base[1])
  node().onclick({ instanceId: 3 })
  expect(on_click).toHaveBeenCalledExactlyOnceWith(nucleons[3])

  // another element's mesh gets no pointerleave of the old one
  props.protons = 3
  flushSync()
  expect(props.hovered_idx).toBeNull()
  expect(node().is.count).toBe(5)
  void unmount(component)
})
