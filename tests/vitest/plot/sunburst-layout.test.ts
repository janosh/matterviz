import { PLOT_COLORS } from '#lib/colors/index.ts'
import type { OtherBucketInfo, SunburstLayoutOptions, SunburstNode } from '#lib/plot/index.ts'
import {
  type SunburstLayoutResult,
  compute_sunburst_layout,
  sunburst_from_labels_parents,
  sunburst_from_paths,
} from '#lib/plot/core/utils/hierarchy-layout.ts'
import { hsl } from 'd3-color'
import { describe, expect, test, vi } from 'vite-plus/test'

const close = (val: number) => expect.closeTo(val, 9)
const named_leaves = (values: Record<string, number>) =>
  Object.entries(values).map(([label, value]) => ({ label, value }))

const ring_labels = (data: SunburstNode[], opts: SunburstLayoutOptions, depth = 1) =>
  compute_sunburst_layout(data, opts)
    .arcs.filter((arc) => arc.depth === depth)
    .toSorted((arc_a, arc_b) => arc_a.x0 - arc_b.x0)
    .map((arc) => arc.label)

// Every branch's children, including merged buckets, fill its full angle and value.
const expect_complete_rings = ({ arcs, max_depth }: SunburstLayoutResult) => {
  for (const branch of arcs.filter((arc) => arc.depth < max_depth)) {
    expect(branch.is_leaf).toBe(false)
    const kids = arcs.filter((arc) => arc.parent_idx === branch.node_idx)
    expect(kids.reduce((sum, kid) => sum + kid.value, 0)).toBe(branch.value)
    expect(kids.at(-1)?.x1).toStrictEqual(close(branch.x1))
  }
}

const tree: SunburstNode[] = [
  {
    label: `A`,
    pattern: `/`,
    children: [
      { label: `A1`, value: 4, pattern: { shape: `dots`, size: 6 } },
      { label: `A2`, value: 6 },
    ],
  },
  { label: `B`, value: 10 },
]

describe(`compute_sunburst_layout`, () => {
  test(`partition geometry, pre-order indexing, ids and colors`, () => {
    const { arcs, root, max_depth } = compute_sunburst_layout(tree)
    expect(root).toBe(arcs[0])
    expect(max_depth).toBe(2)
    const [value_c_0, value_c_1] = PLOT_COLORS
    // Pre-order subtrees are contiguous. Only colors are inherited.
    const fields = (arc: (typeof arcs)[0]) => [
      arc.id,
      arc.node_idx,
      arc.subtree_end,
      arc.parent_idx,
      arc.depth,
      arc.value,
      arc.is_leaf,
      arc.color,
      arc.pattern ?? null,
    ]
    expect(arcs.map(fields)).toStrictEqual([
      [``, 0, 4, null, 0, 20, false, `transparent`, null],
      [`A`, 1, 3, 0, 1, 10, false, value_c_0, `/`],
      [`A/A1`, 2, 2, 1, 2, 4, true, value_c_0, { shape: `dots`, size: 6 }],
      [`A/A2`, 3, 3, 1, 2, 6, true, value_c_0, null],
      [`B`, 4, 4, 0, 1, 10, true, value_c_1, null],
    ])
    // A comes first and splits its half-circle 4:6 between its two children.
    expect(arcs.map((arc) => [arc.x0, arc.x1])).toStrictEqual(
      [
        [0, 1],
        [0, 0.5],
        [0, 0.2],
        [0.2, 0.5],
        [0.5, 1],
      ].map((pair) => pair.map(close)),
    )
    expect(arcs.every((arc) => arc.y0 === arc.depth && arc.y1 === arc.depth + 1)).toBe(true)
    // breadcrumbs + fractions (spot-check on A1)
    expect(arcs[2]).toMatchObject({
      path: [`A`, `A/A1`],
      label_path: [`A`, `A1`],
      fraction: close(0.2),
      parent_fraction: close(0.4),
    })
  })

  // Persisted zoom ids must keep pointing to the same unlabeled sibling.
  test(`auto ids follow input order, not the order sort/bucketing leave behind`, () => {
    const data: SunburstNode[] = [
      { label: `p`, children: [{ value: 1 }, { value: 1 }, { value: 100 }] },
    ]
    const leaf_ids = (opts: object) =>
      compute_sunburst_layout(data, opts)
        .arcs.filter((arc) => arc.depth === 2)
        .map((arc) => arc.id)
    expect(leaf_ids({})).toStrictEqual([`p/0`, `p/1`, `p/2`])
    // the 100-valued child was written third and keeps `p/2` however it is reordered
    expect(leaf_ids({ min_fraction: 0.1 })).toStrictEqual([`p/2`, `p/Other`])
    expect(leaf_ids({ max_children: 1 })).toStrictEqual([`p/2`, `p/Other`])
    expect(leaf_ids({ sort: `descending` })).toStrictEqual([`p/2`, `p/0`, `p/1`])
  })

  test.each([{ max_children: [1] }, { min_fraction: 0.2 }])(
    `ratios count folded leaves, merged children and unmeasured sources once with %j`,
    (opts) => {
      const data = [
        { label: `big`, value: 20, metadata: { rate: [1, 2] } },
        { label: `file`, value: 1, metadata: { rate: [1, 1] } },
        {
          label: `left`,
          children: [
            { label: `same`, value: 1, metadata: { rate: [2, 2] } },
            { label: `unknown`, value: 1 },
          ],
        },
        {
          label: `right`,
          children: [
            { label: `same`, value: 1, metadata: { rate: [0, 8] } },
            { label: `empty`, value: 1, metadata: { rate: [0, 0] } },
          ],
        },
      ]
      const { arcs, root } = compute_sunburst_layout(data, { ...opts, ratio_key: `rate` })
      expect(root?.ratio).toStrictEqual({
        numerator: 4,
        denominator: 13,
        measured: 5,
        leaves: 6,
      })
      expect(arcs.find((arc) => arc.id === `Other`)).toMatchObject({
        pattern: `/`,
        ratio: { numerator: 3, denominator: 11, measured: 4, leaves: 5 },
      })
      const merged = opts.min_fraction ? `Other/Other` : `Other/same`
      expect(arcs.find((arc) => arc.id === merged)?.ratio).toStrictEqual({
        numerator: 2,
        denominator: 10,
        measured: opts.min_fraction ? 3 : 2,
        leaves: opts.min_fraction ? 4 : 2,
      })
    },
  )

  test(`Other sums paired counts before dividing and skips unpaired files on both sides`, () => {
    const { arcs } = compute_sunburst_layout(
      [
        { label: `big`, value: 40, metadata: { base: [4, 4], rate: [1, 1] } },
        { label: `first`, value: 3, metadata: { base: [2, 4], rate: [3, 3] } },
        { label: `second`, value: 2, metadata: { base: [0, 5], rate: [1, 7] } },
        { label: `unpaired`, value: 1, metadata: { base: [90, 90] } },
      ],
      { max_children: 1, ratio_key: `rate`, baseline_key: `base` },
    )
    expect(arcs.find((arc) => arc.is_other)).toMatchObject({
      pattern: `/`,
      ratio: { numerator: 4, denominator: 10, baseline: [2, 9], measured: 2, leaves: 3 },
    })
  })

  test.each(
    [[1], [1, 0], [1, -1], [1, NaN], [`1`, 2], Array<number>(2)].map((rate) => ({ rate })),
  )(`rejects invalid ratio pair $rate`, ({ rate }) => {
    expect(() =>
      compute_sunburst_layout({ value: 1, metadata: { rate } }, { ratio_key: `rate` }),
    ).toThrow(/numerator, denominator/)
  })

  describe(`zoom-aware bucketing`, () => {
    const data = [
      { label: `fat`, value: 900 },
      { label: `thin`, children: named_leaves({ a: 40, b: 30, c: 30 }) },
    ]
    const ids_under_thin = (zoom_root_id: string | null) =>
      compute_sunburst_layout(data, { min_fraction: 0.1, zoom_root_id })
        .arcs.filter((arc) => arc.depth === 2)
        .map((arc) => arc.id)

    // oxfmt-ignore
    test.each([
      [`at the data root, every child of the thin branch is below the threshold`, null, [`thin/Other`]],
      // 40/30/30 of 100 all clear 10%, so the bucket dissolves into the real nodes
      [`zooming the thin branch re-measures its children against it`, `thin`, [`thin/a`, `thin/b`, `thin/c`]],
      [`an unresolvable zoom_root_id falls back to the root total`, `ghost`, [`thin/Other`]],
    ])(`%s`, (_name, zoom_root_id, expected) => {
      expect(ids_under_thin(zoom_root_id)).toStrictEqual(expected)
    })

    test(`bucketing outside the zoomed subtree is unchanged`, () => {
      const nested = [
        { label: `zoomed`, children: named_leaves({ x: 50, y: 50 }) },
        { label: `other`, children: named_leaves({ p: 1, q: 1, r: 1 }) },
      ]
      const under_other = (zoom_root_id: string | null) =>
        compute_sunburst_layout(nested, { min_fraction: 0.1, zoom_root_id })
          .arcs.filter((arc) => arc.id.toString().startsWith(`other/`))
          .map((arc) => arc.id)
      expect(under_other(null)).toStrictEqual([`other/Other`])
      expect(under_other(`zoomed`)).toStrictEqual([`other/Other`])
    })

    test(`zoom_root_id and expanded_parents resolve synthetic merged nodes`, () => {
      const user = (label: string, vasp: number, qe: number) => ({
        label,
        children: [
          { label: `gpu`, children: named_leaves({ vasp, qe }) },
          { label: `cpu`, value: 15 },
        ],
      })
      // alice 915 keeps; bob 45 + carol 40 fold under 0.05 * 1000 into Other/{gpu 55, cpu 30}
      const users = [user(`alice`, 800, 100), user(`bob`, 20, 10), user(`carol`, 15, 10)]
      const ids = (opts: SunburstLayoutOptions) =>
        compute_sunburst_layout(users, { min_fraction: 0.05, ...opts })
          .arcs.filter((arc) => arc.id.toString().startsWith(`Other/`))
          .map((arc) => arc.id)
          .toSorted((left, right) => `${left}`.localeCompare(`${right}`))
      // the merged gpu's jobs (35, 20) are below the root threshold and fold again
      expect(ids({})).toStrictEqual([`Other/cpu`, `Other/gpu`, `Other/gpu/Other`])
      // zoomed to the merged gpu node they measure against its 55 and both clear it;
      // clicking Other/gpu/Other expands that same (synthetic) parent by id
      const unfolded = [`Other/cpu`, `Other/gpu`, `Other/gpu/qe`, `Other/gpu/vasp`]
      expect(ids({ zoom_root_id: `Other/gpu` })).toStrictEqual(unfolded)
      expect(ids({ expanded_parents: new Set([`Other/gpu`]) })).toStrictEqual(unfolded)
    })

    // Bucketing off means no basis lookup at all, so the option cannot perturb anything
    test.each([null, `thin`])(`zoom_root_id %s is inert without bucketing`, (zoom_root_id) => {
      expect(
        compute_sunburst_layout(data, { zoom_root_id }).arcs.map((arc) => arc.id),
      ).toStrictEqual(compute_sunburst_layout(data, {}).arcs.map((arc) => arc.id))
    })
  })

  test(`explicit ids win over auto-generated ones; duplicates warn`, () => {
    const { arcs } = compute_sunburst_layout([
      { id: `sys`, label: `A`, children: [{ id: `sys/1`, label: `A1`, value: 2 }] },
    ])
    expect(arcs.map((arc) => arc.id)).toStrictEqual([``, `sys`, `sys/1`])

    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    compute_sunburst_layout([
      { label: `A`, value: 1 },
      { label: `A`, value: 2 },
    ])
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/duplicate node id "A"/))
  })

  describe(`value modes`, () => {
    // parent with own value 5 + single child worth 3
    const node: SunburstNode = { label: `P`, value: 5, children: [{ label: `c1`, value: 3 }] }

    test.each([
      [`leaf-sum`, 3, 1], // parent value ignored; child is the only leaf -> full span
      [`remainder`, 8, 3 / 8], // own value added on top of children, rest is a gap
      [`total`, 5, 3 / 5], // explicit values authoritative, shortfall leaves a gap
    ] as const)(`%s: root=%d, child spans %f`, (value_mode, root_value, child_span) => {
      const { root, arcs } = compute_sunburst_layout(node, { value_mode })
      expect(root?.value).toBe(root_value)
      expect(arcs[1].x1 - arcs[1].x0).toBeCloseTo(child_span, 9)
    })

    test(`total warns when children exceed their parent's value`, () => {
      const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
      const children = named_leaves({ c1: 8, c2: 4 })
      const { arcs } = compute_sunburst_layout(
        { label: `P`, value: 10, children },
        { value_mode: `total` },
      )
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/children of "P" sum to 12/))
      // layout does NOT clamp the overflow: c2 ends at 12/10 of the circle
      expect(arcs[2].x1).toBeCloseTo(1.2, 9)
      // a non-finite parent value is coerced to 0, which its children overflow just the
      // same - silently collapsing the whole subtree to zero width without the warning
      compute_sunburst_layout({ label: `Q`, value: NaN, children }, { value_mode: `total` })
      expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/children of "Q" sum to 12/))
    })
  })

  const unordered = named_leaves({ small: 1, big: 9, mid: 5 })
  test.each([
    [`none`, [`small`, `big`, `mid`]],
    [`descending`, [`big`, `mid`, `small`]],
    [`ascending`, [`small`, `mid`, `big`]],
  ] as const)(`sort %s ordering`, (sort, expected) => {
    expect(ring_labels(unordered, { sort })).toStrictEqual(expected)
  })

  describe(`colors`, () => {
    test(`explicit colors win and are inherited by descendants`, () => {
      const grandkids = [{ label: `A2a`, value: 1 }]
      const { arcs } = compute_sunburst_layout([
        {
          label: `A`,
          color: `teal`,
          children: [
            { label: `A1`, value: 1 },
            { label: `A2`, value: 1, color: `crimson`, children: grandkids },
          ],
        },
      ])
      expect(arcs.map((arc) => [arc.label, arc.color])).toStrictEqual([
        [undefined, `transparent`],
        [`A`, `teal`],
        [`A1`, `teal`],
        [`A2`, `crimson`],
        [`A2a`, `crimson`],
      ])
    })

    test(`level_lighten brightens inherited colors by depth`, () => {
      const grandkids = [{ label: `A1a`, value: 1 }]
      const { arcs } = compute_sunburst_layout(
        [{ label: `A`, color: `#1f77b4`, children: [{ label: `A1`, children: grandkids }] }],
        { level_lighten: 0.4 },
      )
      const [, arc_a, arc_a1, arc_a1a] = arcs
      expect(arc_a.color).toBe(`#1f77b4`) // explicit, untouched
      // lightness strictly increases with depth
      expect(hsl(arc_a1.color).l).toBeGreaterThan(hsl(arc_a.color).l)
      expect(hsl(arc_a1a.color).l).toBeGreaterThan(hsl(arc_a1.color).l)
      expect(arc_a1.color).toMatch(/^#[0-9a-f]{6}$/)
    })
  })

  test(`degenerate inputs: empty, single node, zero values`, () => {
    expect(compute_sunburst_layout([])).toStrictEqual({ arcs: [], root: null, max_depth: 0 })

    // a lone leaf gets an arc of its own under an invisible root, like a list of one
    for (const lone of [
      { label: `only`, value: 3 },
      { label: `only`, value: 3, children: [] },
    ]) {
      const single = compute_sunburst_layout(lone)
      expect(single).toStrictEqual(compute_sunburst_layout([lone]))
      expect(single.arcs.map(({ id, depth, value }) => [id, depth, value])).toStrictEqual([
        [``, 0, 3],
        [`only`, 1, 3],
      ])
    }

    const zeros = compute_sunburst_layout(named_leaves({ A: 0, B: 0 }))
    expect(zeros.arcs).toHaveLength(3)
    for (const arc of zeros.arcs) {
      // zero-value subtrees collapse to zero width without NaN
      expect([arc.x0, arc.x1, arc.fraction].some(Number.isNaN)).toBe(false)
      expect(arc.fraction).toBe(0)
    }
  })

  test(`does not mutate the input data; metadata and label_short carried through`, () => {
    const leaf = { label: `A1`, label_short: `5%`, value: 4, metadata: { num: 42 } }
    const data: SunburstNode<{ num: number }>[] = [{ label: `A`, children: [{ ...leaf }] }]
    const { arcs } = compute_sunburst_layout(data)
    expect(arcs.map((arc) => arc.label_short)).toStrictEqual([undefined, undefined, `5%`])
    expect(arcs[2].metadata).toStrictEqual({ num: 42 })
    for (const key of [`x0`, `value`, `id`]) expect(data[0]).not.toHaveProperty(key)
    expect(data[0].children?.[0]).toStrictEqual(leaf)
  })
})

describe(`sunburst_from_paths`, () => {
  test(`builds a nested tree from path rows that round-trips through the layout`, () => {
    const roots = sunburst_from_paths([
      { path: [`cubic`, `225`], value: 12 },
      { path: [`cubic`, `221`], value: 3 },
      { path: [`hexagonal`, `194`], value: 5 },
    ])
    expect(roots).toMatchObject([
      {
        id: `cubic`,
        children: [
          { id: `cubic/225`, value: 12 },
          { id: `cubic/221`, value: 3 },
        ],
      },
      { id: `hexagonal`, children: [{ id: `hexagonal/194`, value: 5 }] },
    ])
    const { root, arcs } = compute_sunburst_layout(roots)
    expect(root?.value).toBe(20)
    expect(arcs.filter((arc) => arc.depth === 2)).toHaveLength(3)
  })

  test(`duplicate full paths accumulate; prefix rows set interior values`, () => {
    const dup = sunburst_from_paths([
      { path: [`a`, `b`], value: 1 },
      { path: [`a`, `b`], value: 2 },
    ])
    expect(dup[0].children?.[0].value).toBe(3)

    // interior values are meaningful with value_mode 'total'/'remainder'
    const prefix = sunburst_from_paths([
      { path: [`a`], value: 10 },
      { path: [`a`, `b`], value: 3 },
    ])
    expect(prefix).toMatchObject([{ value: 10, children: [{ value: 3 }] }])
    expect(compute_sunburst_layout(prefix, { value_mode: `total` }).root?.value).toBe(10)
  })

  test(`color/metadata attach to the terminal node only; empty path throws`, () => {
    const roots = sunburst_from_paths([
      { path: [`a`, `b`], value: 1, color: `teal`, metadata: { tag: `x` } },
    ])
    expect(roots[0].children?.[0]).toMatchObject({ color: `teal`, metadata: { tag: `x` } })
    expect(roots[0].color).toBeUndefined()
    expect(() => sunburst_from_paths([{ path: [], value: 1 }])).toThrow(/empty path/)
  })
})

describe(`sunburst_from_labels_parents`, () => {
  const from_lp = sunburst_from_labels_parents // shorthand for the error table below

  test(`builds a tree from plotly trace arrays (matbench/pymatviz export style)`, () => {
    const roots = sunburst_from_labels_parents(
      [`triclinic`, `1`, `2`, `cubic`, `225`],
      [``, `triclinic`, `triclinic`, ``, `cubic`],
      [10, 4, 6, 12, 12],
      { ids: [`triclinic`, `triclinic/1`, `triclinic/2`, `cubic`, `cubic/225`] },
    )
    expect(roots).toMatchObject([
      { id: `triclinic`, children: [{ id: `triclinic/1` }, { id: `triclinic/2` }] },
      { id: `cubic`, children: [{ id: `cubic/225` }] },
    ])
    // pairs with value_mode 'total' like plotly branchvalues='total'
    const { root, arcs } = compute_sunburst_layout(roots, { value_mode: `total` })
    expect(root?.value).toBe(22)
    expect(arcs.find((arc) => arc.id === `cubic`)?.value).toBe(12)
  })

  test(`labels work as keys when no ids given; null/undefined parents mark roots`, () => {
    const roots = sunburst_from_labels_parents([`a`, `b`], [``, `a`], [1, 1])
    expect(roots).toMatchObject([{ label: `a`, children: [{ label: `b` }] }])
    expect(sunburst_from_labels_parents([`a`, `b`], [null, undefined])).toHaveLength(2)
  })

  // oxfmt-ignore
  test.each([
    [`parents length mismatch`, () => from_lp([`a`, `b`], [``]), /equal length/],
    [`values length mismatch`, () => from_lp([`a`], [``], [1, 2]), /equal length/],
    [`ids length mismatch`, () => from_lp([`a`], [``], [1], { ids: [`x`, `y`] }), /equal length/],
    [`dup labels`, () => from_lp([`a`, `a`], [``, ``]), /duplicate node label "a".*opts\.ids/],
    [
      `dup ids`,
      () => from_lp([`a`, `b`], [``, ``], [1, 1], { ids: [`x`, `x`] }),
      /duplicate node id "x"/,
    ],
    [`unknown parent`, () => from_lp([`a`], [`ghost`]), /unknown parent "ghost"/],
    [`cycle`, () => from_lp([`a`, `b`], [`b`, `a`]), /cycle/],
  ])(`throws on %s`, (_desc, call, regex) => {
    expect(call).toThrow(regex)
  })
})

describe(`min_fraction 'Other' bucketing`, () => {
  const long_tail = named_leaves({ big: 82, s1: 3, s2: 3, s3: 12 })
  const leaves = (values: number[]) =>
    values.map((value, idx) => ({ label: `abcde`[idx], value }))

  test(`merges sub-threshold siblings into one contiguous trailing Other leaf`, () => {
    const { arcs } = compute_sunburst_layout(long_tail, { min_fraction: 0.05 })
    expect(arcs.map((arc) => arc.label)).toStrictEqual([undefined, `big`, `s3`, `Other`])
    expect(arcs[3]).toMatchObject({
      is_other: true,
      is_leaf: true,
      value: 6,
      id: `Other`,
      path: [`Other`],
      fraction: close(0.06),
      x0: close(0.94), // smalls were reordered to the end -> contiguous trailing run
      x1: close(1),
    })
    // other_count is set only on bucketed arcs
    expect(arcs.map((arc) => arc.other_count)).toStrictEqual([
      undefined,
      undefined,
      undefined,
      2,
    ])
  })

  test(`buckets per parent with custom label and inherited color`, () => {
    const children = leaves([60, 1, 1])
    const { arcs } = compute_sunburst_layout([{ label: `P`, color: `teal`, children }], {
      min_fraction: 0.05,
      other_label: `rest`,
    })
    expect(arcs.find((arc) => arc.is_other)).toMatchObject({
      label: `rest`,
      id: `P/rest`,
      parent_idx: 1, // child of P
      color: `teal`, // inherits parent chain color
      label_path: [`P`, `rest`],
    })
  })

  test(`keeps descendants of bucketed small branches under the bucket`, () => {
    // s1 and s2 fold together, but only s1 contributes a child.
    const { arcs } = compute_sunburst_layout(
      [
        { label: `big`, value: 90 },
        { label: `s1`, children: [{ label: `s1a`, value: 3, metadata: { job: 1 } }] },
        { label: `s2`, value: 4 },
      ],
      { min_fraction: 0.05 },
    )
    expect(arcs.map((arc) => arc.label)).toStrictEqual([undefined, `big`, `Other`, `s1a`])
    expect(arcs[2]).toMatchObject({ is_other: true, is_leaf: false, value: 7, subtree_end: 3 })
    expect(arcs[3]).toMatchObject({
      id: `Other/s1a`,
      parent_idx: 2,
      depth: 2,
      value: 3,
      is_leaf: true,
      metadata: { job: 1 }, // a group of one keeps the folded node's data verbatim
      x0: close(arcs[2].x0),
      x1: close(arcs[2].x0 + (3 / 7) * (arcs[2].x1 - arcs[2].x0)),
    })
  })

  test(`merges the folded siblings' descendants by label`, () => {
    const user = (name: string, gpu: number, cpu: number): SunburstNode => ({
      label: name,
      children: [
        {
          label: `gpu`,
          color: `red`,
          children: [{ label: `vasp`, value: gpu, metadata: { user: name } }],
        },
        {
          label: `cpu`,
          color: name === `bob` ? `blue` : `red`,
          children: [{ label: `shared`, value: cpu }],
        },
      ],
    })
    const users = [user(`alice`, 800, 100), user(`bob`, 30, 15), user(`carol`, 25, 15)]
    const layout = compute_sunburst_layout(users, { min_fraction: 0.05 })
    const { arcs } = layout
    const by_id = new Map(arcs.map((arc) => [arc.id, arc]))
    // Bob and Carol merge. The small CPU sibling cannot form a bucket alone.
    expect(by_id.get(`Other`)).toMatchObject({ other_count: 2, value: 85, is_leaf: false })
    expect(
      arcs
        .filter((arc) => arc.parent_idx === by_id.get(`Other`)?.node_idx)
        .map((arc) => [arc.id, arc.value, arc.color]),
    ).toStrictEqual([
      [`Other/gpu`, 55, `red`], // unanimous color survives the merge
      [`Other/cpu`, 30, PLOT_COLORS[1]], // disagreeing colors fall back to inheritance
    ])
    // Same-label leaves merge into one synthetic leaf carrying no single job's metadata
    expect(by_id.get(`Other/gpu/vasp`)).toMatchObject({ value: 55, is_leaf: true })
    expect(by_id.get(`Other/gpu/vasp`)?.metadata).toBeUndefined()
    expect(by_id.get(`Other/cpu/shared`)).toMatchObject({ value: 30, is_leaf: true })
    expect(layout.max_depth).toBe(3)
    expect(arcs.filter((arc) => arc.depth === 3)).toHaveLength(4)
    expect_complete_rings(layout)
    // At 6% both partitions and both jobs fold again.
    const thin = compute_sunburst_layout(users, { min_fraction: 0.06 }).arcs // thr 59.1
    expect(thin.slice(6).map((arc) => [arc.id, arc.other_count, arc.is_leaf])).toStrictEqual([
      [`Other`, 2, false],
      [`Other/Other`, 2, false],
      [`Other/Other/Other`, 2, true],
    ])
    expect(thin.slice(6).every((arc) => arc.value === 85)).toBe(true)
  })

  test(`a bucket takes the pattern its members share, else none`, () => {
    const jobs = (pattern?: (idx: number) => SunburstNode[`pattern`]) => [
      { label: `big`, value: 90 },
      ...[1, 2, 3].map((idx) => ({ label: `j${idx}`, value: 1, pattern: pattern?.(idx) })),
    ]
    const bucket = (nodes: SunburstNode[]) =>
      compute_sunburst_layout(nodes, { min_fraction: 0.05 }).arcs.find((arc) => arc.is_other)
    expect(bucket(jobs(() => `/`))?.pattern).toBe(`/`)
    expect(bucket(jobs(() => ({ shape: `dots`, size: 4 })))?.pattern).toStrictEqual({
      shape: `dots`,
      size: 4,
    })
    expect(bucket(jobs((idx) => (idx === 2 ? `x` : `/`)))?.pattern).toBeUndefined()
    expect(bucket(jobs())?.pattern).toBeUndefined()
  })

  test(`only max_children can guarantee a populated ring`, () => {
    const children = Array.from({ length: 100 }, (_, idx) => ({ label: `c${idx}`, value: 10 }))
    const even = [
      { label: `big`, value: 9000 },
      { label: `branch`, children },
    ]
    expect(ring_labels(even, { min_fraction: 0.05 }, 2)).toStrictEqual([`Other`]) // nothing left to read
    expect(ring_labels(even, { max_children: 3 }, 2)).toStrictEqual([
      `c0`,
      `c1`,
      `c2`,
      `Other`,
    ])
  })

  test(`max_children keeps the largest N per parent whatever the spread`, () => {
    const flat: SunburstNode[] = Array.from({ length: 50 }, (_item, idx) => ({
      label: `job-${idx}`,
      value: idx + 1,
    }))
    // Kept children hold their input order (in angle too); only the bucket moves to the end.
    const kept = [`job-47`, `job-48`, `job-49`, `Other`]
    expect(ring_labels(flat, { max_children: 3 })).toStrictEqual(kept)
    const bucket = compute_sunburst_layout(flat, { max_children: 3 }).arcs.at(-1)
    // 1..50 sums to 1275; the three kept are 48 + 49 + 50.
    expect(bucket).toMatchObject({ is_other: true, other_count: 47, value: 1275 - 147 })
  })

  const four = leaves([4, 3, 2, 1])
  // flag the named nodes `keep`
  const pin = (nodes: SunburstNode[], ...labels: string[]) =>
    nodes.map((node) => (labels.includes(node.label ?? ``) ? { ...node, keep: true } : node))
  // oxfmt-ignore
  test.each<[string, SunburstNode[], SunburstLayoutOptions, string[]]>([
    [`a single small sibling is never bucketed`, leaves([95, 5]), { min_fraction: 0.06 }, [`a`, `b`]],
    [`min_fraction 0 disables bucketing`, long_tail, { min_fraction: 0 }, [`big`, `s1`, `s2`, `s3`]],
    // Not a hard cap: the >= 2 rule wins, because one child under a bucket's name
    // says strictly less than the child itself does.
    [`max_children lets a lone over-the-limit child through`, four, { max_children: 3 }, [`a`, `b`, `c`, `d`]],
    [`max_children buckets two over-the-limit children`, four, { max_children: 2 }, [`a`, `b`, `Other`]],
    [`max_children breaks value ties by input order`, leaves([5, 5, 5, 5, 5]), { max_children: 2 }, [`a`, `b`, `Other`]],
    // max_children alone would keep `c` (8 of 100); min_fraction 0.1 rules it out
    [`a child has to clear both max_children and min_fraction`, leaves([50, 40, 8, 2]), { max_children: 3, min_fraction: 0.1 }, [`a`, `b`, `Other`]],
    [`bucketing composes with sort descending (smalls still trail)`, long_tail, { min_fraction: 0.05, sort: `descending` }, [`big`, `s3`, `Other`]],
    // keep: never folded, takes no max_children slot, ignores min_fraction
    [`a keep child takes no max_children slot`, pin(leaves([5, 4, 3, 2, 1]), `a`), { max_children: 2 }, [`a`, `b`, `c`, `Other`]],
    [`a keep child below min_fraction stays named`, pin(leaves([80, 2, 3, 3, 12]), `b`), { min_fraction: 0.05 }, [`a`, `b`, `e`, `Other`]],
    [`the >= 2 rule counts only the non-keep children`, pin(four, `d`), { max_children: 2 }, [`a`, `b`, `c`, `d`]],
    [`keep children never fold even if all are tiny`, pin(leaves([90, 1, 1, 1]), `b`, `c`, `d`), { min_fraction: 0.05, max_children: 1 }, [`a`, `b`, `c`, `d`]],
  ])(`%s`, (_name, data, opts, expected) => {
    expect(ring_labels(data, opts)).toStrictEqual(expected)
  })

  // Ids must stay unique even when the colliding category is folded.
  const big = { label: `x`, value: 92 }
  const slivers = named_leaves({ t: 2, s: 3 })
  const count_more = ({ count }: OtherBucketInfo) => `${count} more`
  // oxfmt-ignore
  test.each<[string, SunburstNode[], SunburstLayoutOptions[`other_label`], (string | number)[]]>([
    [`no child shares the bucket's segment`, [{ label: `y`, value: 3 }, big, ...slivers], `Other`, [`A/x`, `A/Other`]],
    [`a drawn child is called Other`, [{ label: `Other`, value: 6 }, { ...big, value: 89 }, ...slivers], `Other`, [`A/Other`, `A/x`, `A/Other~2`]],
    [`a folded child is called Other`, [{ label: `Other`, value: 3 }, big, ...slivers], `Other`, [`A/x`, `A/Other~2`]],
    [`Other and Other~2 are both taken`, [{ label: `Other`, value: 3 }, { label: `Other~2`, value: 3 }, { ...big, value: 89 }, ...slivers], `Other`, [`A/x`, `A/Other~3`]],
    [`a child called Other has an id of its own`, [{ id: `mine`, label: `Other`, value: 6 }, { ...big, value: 89 }, ...slivers], `Other`, [`mine`, `A/x`, `A/Other`]],
    [`a callable other_label keeps the Other segment`, [{ label: `Other`, value: 6 }, { ...big, value: 89 }, ...slivers], count_more, [`A/Other`, `A/x`, `A/Other~2`]],
    [`a custom label matches a child`, [{ label: `rest`, value: 6 }, { ...big, value: 89 }, ...slivers], `rest`, [`A/rest`, `A/x`, `A/rest~2`]],
    [`a label matches an unlabeled child's index`, [{ value: 6 }, { ...big, value: 89 }, ...slivers], `0`, [`A/0`, `A/x`, `A/0~2`]],
  ])(`the bucket's id is unique when %s`, (_name, children, other_label, expected) => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    const data = [{ label: `A`, children }]
    const { arcs } = compute_sunburst_layout(data, { min_fraction: 0.05, other_label })
    const ring = arcs.filter((arc) => arc.depth === 2)
    expect(ring.map((arc) => arc.id)).toStrictEqual(expected)
    // only the id moves: the label is as asked for
    const label = typeof other_label === `function` ? `${ring.length - 1} more` : other_label
    expect(ring.at(-1)).toMatchObject({ is_other: true, label })
    expect(warn).not.toHaveBeenCalled() // no "duplicate node id"
  })

  // Looked up by id, a real Other beside the bucket is itself: zoomed to, its children are
  // measured against its 6 (not the bucket's 48) and unfold
  test(`zoom_root_id reaches a node called Other, not the bucket beside it`, () => {
    const jobs = [`p`, `q`, `r`].map((label) => ({ label, value: 2 }))
    const tail = Array.from({ length: 12 }, (_item, idx) => ({ label: `s${idx}`, value: 4 }))
    const children = [{ label: `Other`, children: jobs }, { label: `x`, value: 60 }, ...tail]
    const under_other = (zoom_root_id: string | null) =>
      compute_sunburst_layout([{ label: `A`, children }], { min_fraction: 0.05, zoom_root_id })
        .arcs.filter((arc) => arc.depth === 3)
        .map((arc) => arc.id)
    expect(under_other(null)).toStrictEqual([`A/Other/Other`])
    expect(under_other(`A/Other`)).toStrictEqual([`A/Other/p`, `A/Other/q`, `A/Other/r`])
  })

  // A cluster with more users than max_children plus one small idle-capacity branch
  test(`a keep child survives a crowded parent and merging into a bucket`, () => {
    const users = Array.from({ length: 14 }, (_item, idx) => ({
      label: `u${idx}`,
      value: 10 + idx,
    }))
    const cluster = [
      { label: `cluster`, children: [...users, { label: `idle`, value: 1, keep: true }] },
    ]
    const opts = { max_children: 12, min_fraction: 0.002 }
    const ring = ring_labels(cluster, opts, 2)
    expect(ring).toStrictEqual([...users.slice(2).map((user) => user.label), `idle`, `Other`])
    const bucket = compute_sunburst_layout(cluster, opts).arcs.find((arc) => arc.is_other)
    expect(bucket).toMatchObject({ other_count: 2, value: 10 + 11 })
    // Folded clusters merge their idle children by label; the merged node stays kept
    const small = (label: string) => ({
      label,
      children: [
        { label: `x`, value: 10 },
        { label: `y`, value: 9 },
        { label: `idle`, value: 1, keep: true },
      ],
    })
    const clusters = [{ label: `big`, value: 100 }, small(`p1`), small(`p2`)]
    expect(ring_labels(clusters, { max_children: 1 }, 2)).toStrictEqual([`x`, `y`, `idle`])
  })

  // One cap per parent depth: index 0 caps the top level, index 1 its children, and so on
  // oxfmt-ignore
  test.each<[string, number | number[], string[], string]>([
    [`a number caps every level`, 2, [`p`, `q`, `Other`], `ab+ cd+ de+`],
    [`[0, 2] caps only the second level`, [0, 2], [`p`, `q`, `r`, `s`], `ab+ cd+ de+ de+`],
    // the folded r and s merge their leaves by label inside the bucket, which stays uncapped
    [`[2] caps only the top level`, [2], [`p`, `q`, `Other`], `abcd abcd bcde`],
    [`[2, 0] equals [2]`, [2, 0], [`p`, `q`, `Other`], `abcd abcd bcde`],
    // a bucket's merged children sit as deep as their unfolded cousins, so share their cap
    [`[2, 2] caps the bucket's children too`, [2, 2], [`p`, `q`, `Other`], `ab+ cd+ de+`],
    [`[] folds nothing`, [], [`p`, `q`, `r`, `s`], `abcd abcd bcde bcde`],
    [`[0, 0] folds nothing`, [0, 0], [`p`, `q`, `r`, `s`], `abcd abcd bcde bcde`],
  ])(`max_children per depth: %s`, (_name, max_children, top, second) => {
    // p > q > r = s by total. `second` spells each parent's children, + for an Other bucket
    const branch = (label: string, values: number[], first = 0): SunburstNode => ({
      label,
      children: values.map((value, idx) => ({ label: `abcde`[first + idx], value })),
    })
    const two_levels = [
      branch(`p`, [9, 8, 2, 1]),
      branch(`q`, [1, 2, 7, 6]),
      branch(`r`, [1, 1, 3, 2], 1),
      branch(`s`, [1, 1, 3, 2], 1),
    ]
    const second_ring = (opts: SunburstLayoutOptions) => {
      const { arcs } = compute_sunburst_layout(two_levels, { max_children, ...opts })
      return arcs
        .filter((arc) => arc.depth === 1)
        .map((parent) =>
          arcs
            .filter((arc) => arc.parent_idx === parent.node_idx)
            .map((arc) => (arc.is_other ? `+` : arc.label))
            .join(``),
        )
        .join(` `)
    }
    expect(ring_labels(two_levels, { max_children })).toStrictEqual(top)
    expect(second_ring({})).toBe(second)
    // depths are the data's, not the view's: zooming into p keeps its children capped by
    // index 1, and only an expanded parent sheds its bucket
    expect(second_ring({ zoom_root_id: `p` })).toBe(second)
    const expanded = second_ring({ zoom_root_id: `p`, expanded_parents: new Set([`p`]) })
    expect(expanded).toBe(second.replace(/^ab\+/, `abcd`))
  })

  // The pass reorders `node.children` while d3's `each` is still walking the tree.
  // If that traversal were unsound, a level would come out unbucketed or short.
  test(`buckets every depth in one traversal`, () => {
    const deep_tree: SunburstNode[] = [1, 2, 3].map((top) => ({
      label: `t${top}`,
      children: [1, 2, 3].map((mid) => ({
        label: `t${top}m${mid}`,
        children: [1, 2, 3].map((leaf) => ({
          label: `t${top}m${mid}l${leaf}`,
          value: top * 100 + mid * 10 + leaf,
        })),
      })),
    }))
    const layout = compute_sunburst_layout(deep_tree, { max_children: 1 })
    expect(layout.max_depth).toBe(3)
    const { arcs } = layout
    const buckets = arcs.filter((arc) => arc.is_other)
    expect(buckets.map((arc) => [arc.depth, arc.other_count, arc.id])).toStrictEqual([
      [3, 2, `t3/t3m3/Other`],
      [2, 2, `t3/Other`],
      [3, 5, `t3/Other/Other`],
      [1, 2, `Other`],
      [3, 2, `Other/t2m3/Other`],
      [2, 5, `Other/Other`],
      [3, 14, `Other/Other/Other`],
    ])
    const kept_labels = [`t3m3l3`, `t3m2l3`, `t2m3l3`, `t2m2l3`]
    expect(arcs.filter((arc) => arc.depth === 3).map((arc) => arc.label)).toStrictEqual(
      kept_labels.flatMap((label) => [label, `Other`]),
    )
    expect_complete_rings(layout)
    expect(arcs[0].value).toBe(5994)
  })

  test(`a parent whose children all fall below the threshold keeps one full bucket`, () => {
    const { arcs } = compute_sunburst_layout(
      [{ label: `p`, children: named_leaves({ s1: 1, s2: 1, s3: 1 }) }],
      { min_fraction: 0.9 },
    )
    expect(arcs.map((arc) => arc.label)).toStrictEqual([undefined, `p`, `Other`])
    expect(arcs[1].is_leaf).toBe(false) // still a branch, with the bucket as its child
    expect(arcs[2]).toMatchObject({
      is_other: true,
      other_count: 3,
      value: 3,
      parent_fraction: 1,
      x0: close(0),
      x1: close(1),
    })
  })

  test(`bucketing under value_mode 'total' leaves the parent's shortfall as a gap`, () => {
    const { arcs } = compute_sunburst_layout(
      [{ label: `p`, value: 100, children: leaves([50, 2, 2]) }],
      { value_mode: `total`, min_fraction: 0.1 },
    )
    expect(arcs.map((arc) => arc.label)).toStrictEqual([undefined, `p`, `a`, `Other`])
    expect(arcs[3]).toMatchObject({
      is_other: true,
      other_count: 2,
      value: 4,
      x0: close(0.5),
      x1: close(0.54), // the remaining 46% of p stays empty
    })
  })

  test(`a callable other_label names what was folded away`, () => {
    const parent_label = `a100-80-shared`
    const other_label = vi.fn(
      (bucket: OtherBucketInfo) => `${bucket.count} smaller in ${bucket.parent_label}`,
    )
    // A count change may move the display text but never the id or compact label.
    for (const count of [3, 4]) {
      const tail = Array.from({ length: count }, (_, idx) => ({ label: `t${idx}`, value: 1 }))
      const data = [{ label: parent_label, children: [{ label: `keep`, value: 60 }, ...tail] }]
      other_label.mockClear()
      const { arcs } = compute_sunburst_layout(data, { min_fraction: 0.05, other_label })
      expect(other_label).toHaveBeenCalledExactlyOnceWith({
        count,
        value: count,
        depth: 2,
        parent_label,
      })
      expect(arcs.find((arc) => arc.is_other)).toMatchObject({
        label: `${count} smaller in ${parent_label}`,
        label_short: `Other`,
        id: `${parent_label}/Other`,
        other_count: count,
        value: count,
      })
    }

    // A literal label still names the id, as it always has.
    expect(
      compute_sunburst_layout(long_tail, {
        min_fraction: 0.05,
        other_label: `Rest`,
      }).arcs.find((arc) => arc.is_other),
    ).toMatchObject({ id: `Rest`, label: `Rest`, label_short: undefined })

    // Under the synthetic root of an array input there is no parent to name.
    const at_root = vi.fn(() => `Other`)
    compute_sunburst_layout(long_tail, { min_fraction: 0.05, other_label: at_root })
    expect(at_root).toHaveBeenCalledExactlyOnceWith({
      count: 2,
      value: 6,
      depth: 1,
      parent_label: undefined,
    })
  })
})

describe(`scale`, () => {
  test(`handles a wide tree with 10k leaves`, () => {
    const wide: SunburstNode[] = Array.from({ length: 100 }, (_branch_el, branch) => ({
      label: `branch-${branch}`,
      children: Array.from({ length: 100 }, (_leaf_el, leaf) => ({
        label: `leaf-${branch}-${leaf}`,
        value: 1 + ((branch + leaf) % 7),
      })),
    }))
    const { arcs, root, max_depth } = compute_sunburst_layout(wide)
    expect(arcs).toHaveLength(1 + 100 + 100 * 100)
    expect(max_depth).toBe(2)
    expect(arcs.at(-1)?.x1).toBeCloseTo(1, 9)
    expect(root?.subtree_end).toBe(arcs.length - 1)
  })

  test(`resolves a 10k-node parent chain quickly; detects a buried cycle`, () => {
    // a single deep chain is the worst case for naive per-node walk-up cycle
    // detection (quadratic); the shared-prefix marking makes it linear
    const n_nodes = 10_000
    const labels = Array.from({ length: n_nodes }, (_, idx) => `node-${idx}`)
    const parents = labels.map((_, idx) => (idx === 0 ? `` : `node-${idx - 1}`))
    const roots = sunburst_from_labels_parents(labels, parents)
    expect(roots).toHaveLength(1)
    let [depth, node] = [0, roots[0]]
    while (node.children?.length) [depth, node] = [depth + 1, node.children[0]]
    expect(depth).toBe(n_nodes - 1)

    parents[2500] = `node-2501` // splice a 2-cycle into the middle
    expect(() => sunburst_from_labels_parents(labels, parents)).toThrow(/cycle/)
  })
})
