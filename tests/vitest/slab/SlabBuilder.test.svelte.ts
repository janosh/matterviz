import type { Vec3 } from '#lib/math.ts'
import type { Slab } from '#lib/slab/index.ts'
import SlabBuilder from '#lib/slab/SlabBuilder.svelte'
import type { Crystal } from '#lib/structure/index.ts'
import { flushSync } from 'svelte'
import { describe, expect, test } from 'vite-plus/test'
import { bind_props, doc_query, mount_in_test } from '../setup.ts'
import { fcc_cell, make_rocksalt } from '../test-fixtures.ts'

const fcc = (): Crystal => fcc_cell(3.615)

type BuilderState = {
  slab: Slab | null
  error: string | null
  miller_indices: Vec3
  termination_idx: number
}

describe(`SlabBuilder`, () => {
  const mount_builder = (structure: Crystal, props: { show_cell_options?: boolean } = {}) => {
    const state = $state<BuilderState>({
      slab: null,
      error: null,
      miller_indices: [1, 1, 1],
      termination_idx: 0,
    })
    mount_in_test(SlabBuilder, bind_props({ structure, ...props }, state))
    flushSync()
    return state
  }

  test(`builds a slab on mount and reports its geometry`, () => {
    const built = mount_builder(fcc())
    expect(built.error).toBeNull()
    expect(built.slab?.slab_info.miller_indices).toStrictEqual([1, 1, 1])
    expect(built.slab?.lattice.pbc).toStrictEqual([true, true, false])
    const table = doc_query(`.slab-builder dl`).textContent
    expect(table).toContain(`Interplanar spacing d`)
    expect(table).toContain(`Terminations`)
    // fcc (111) has an inversion centre between its faces; the file carries no charges
    expect(table).toMatch(/Symmetric faces\s*yes/)
    expect(table).toMatch(/Polar\s*unknown \(no oxidation states\)/)
    // fcc (111) ends on one kind of plane only: no termination choice to offer
    expect(document.querySelector(`.slab-builder select`)).toBeNull()
  })

  // Vacuum, centering and z-alignment shape only the slab's own cell, which a heterostructure
  // restacks and drops, so a builder feeding one can hide them
  test.each([true, false])(`show_cell_options=%s shows the cell-only controls`, (show) => {
    mount_builder(fcc(), { show_cell_options: show })
    const text = doc_query(`.slab-builder .controls`).textContent ?? ``
    for (const cell_only of [`Vacuum`, `center slab`, `normal along z`])
      expect(text.includes(cell_only), cell_only).toBe(show)
    expect(text).toContain(`primitive mesh`)
  })

  test(`lists every distinct termination, rebuilds on pick and resets on a new surface`, () => {
    // rocksalt (111) alternates Na and Cl planes, so it has two distinct terminations
    const built = mount_builder(make_rocksalt())
    const options = doc_query(`.slab-builder select`).querySelectorAll(`option`)
    expect(options).toHaveLength(2)
    const first_formula = built.slab?.slab_info.termination.formula
    built.termination_idx = 1
    flushSync()
    expect(built.slab?.slab_info.termination).toStrictEqual(
      built.slab?.slab_info.terminations[1],
    )
    expect(built.slab?.slab_info.termination.formula).not.toBe(first_formula)
    // reassigning equal miller indices keeps the pick
    built.miller_indices = [1, 1, 1]
    flushSync()
    expect(built.termination_idx).toBe(1)
    built.miller_indices = [1, 0, 0]
    flushSync()
    expect(built.termination_idx).toBe(0)
    expect(built.slab?.slab_info.miller_indices).toStrictEqual([1, 0, 0])
  })

  test(`invalid Miller indices surface as an error instead of throwing`, () => {
    const built = mount_builder(fcc())
    built.miller_indices = [0, 0, 0]
    flushSync()
    expect(built.slab).toBeNull()
    expect(built.error).toContain(`do not define a plane`)
    expect(doc_query(`.slab-builder .error`).textContent).toContain(`do not define a plane`)
  })
})
