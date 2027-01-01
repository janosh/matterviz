import type { Vec2 } from '#lib/math.ts'
import { diagram_errors } from '#lib/phase-diagram/diagram.ts'
import { find_region_at } from '#lib/phase-diagram/utils.ts'
import {
  parse_phase_diagram_svg,
  trace_region_outline,
} from '#lib/phase-diagram/svg-to-diagram.ts'
import { describe, expect, it, vi } from 'vite-plus/test'
import { pts, rect } from './fixtures/test-data.ts'

// Both fixtures draw the same diagram: plot area px x 100..500 ↔ composition 0..1,
// px y 500..100 ↔ temperature 500..1500 K. A vertical boundary at x=0.5 (T 500..1000) and a
// horizontal boundary at T=1000 (x 0..0.5) carve a rectangle out of the bottom-left corner,
// leaving an L-shaped region covering the rest.
const RECT_REGION = rect(0, 500, 0.5, 1000)
const L_REGION = pts(0.5, 500, 1, 500, 1, 1500, 0, 1500, 0, 1000, 0.5, 1000)

const simple_svg = (boundaries: string, extra = ``) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600">
    <rect x="100" y="100" width="400" height="400" fill="#aabbcc"/>
    <rect x="100" y="300" width="200" height="200" style="fill: rgb(200, 100, 50); stroke: none"/>
    <g class="y-axis" transform="translate(0, 0)">
      <line class="tick-line" x1="95" y1="500" x2="100" y2="500"/>
      <text class="tick-text" x="90" y="500">500</text>
      <line class="tick-line" x1="95" y1="100" x2="100" y2="100"/>
      <text class="tick-text" x="90" y="100">1500 K</text>
    </g>
    <g class="x-axis">
      <text class="tick-text-x" x="100" y="520">0</text>
      <text class="tick-text-x" x="500" y="520">1.0</text>
    </g>
    ${boundaries}
    ${extra}
    <text class="label-main" x="200" y="400">α + β</text>
    <text class="label-main" x="400" y="400">L + α</text>
  </svg>`

const SIMPLE_BOUNDARIES = `<line class="phase-boundary" x1="300" y1="500" x2="300" y2="300"/>
    <line class="phase-boundary" x1="100" y1="300" x2="300" y2="300"/>`

// Matplotlib export skeleton: ticks are <use> markers with the value in an XML comment,
// boundaries are line2d_N groups, labels are text_N groups with LaTeX in comments
const matplotlib_svg = (boundary_paths: string[], extra = ``) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="600" height="600">
    <defs><path id="m1" d="M 0 0 L 0 3.5" style="stroke: #000000; stroke-width: 0.8"/></defs>
    <g id="figure_1">
      <g id="patch_1"><path d="M 0 0 L 600 0 L 600 600 L 0 600 z" style="fill: #ffffff"/></g>
      <g id="axes_1">
        <g id="patch_2"><path d="M 100 100 L 500 100 L 500 500 L 100 500 z" style="fill: #ffffff"/></g>
        <g id="patch_3"><path d="M 100 300 L 300 300 L 300 500 L 100 500 z" style="fill: #ff0000; opacity: 0.5"/></g>
        ${extra}
        <g id="xtick_1"><g id="line2d_1"><use xlink:href="#m1" x="100" y="500"/></g><g id="text_1"><!-- 0.0 --></g></g>
        <g id="xtick_2"><g id="line2d_2"><use xlink:href="#m1" x="500" y="500"/></g><g id="text_2"><!-- 1.0 --></g></g>
        <g id="ytick_1"><g id="line2d_3"><use xlink:href="#m1" x="100" y="500"/></g><g id="text_3"><!-- 500 --></g></g>
        <g id="ytick_2"><g id="line2d_4"><use xlink:href="#m1" x="100" y="100"/></g><g id="text_4"><!-- 1500 --></g></g>
        ${boundary_paths
          .map(
            (d_attr, idx) =>
              `<g id="line2d_${idx + 5}"><path d="${d_attr}" style="stroke-width: 1.5"/></g>`,
          )
          .join(``)}
        <g id="text_5"><!-- La$_2$O$_3$ + La$_2$NiO$_4$ --><g transform="translate(200 400)"/></g>
        <g id="text_6"><!-- La$_2$NiO$_4$ --><g transform="translate(400, 400)"/></g>
        <g><!-- + NiO --></g>
      </g>
    </g>
  </svg>`

const MPL_BOUNDARIES = [`M 300 500 L 300 300`, `M 100 300 L 300 300`]

const expect_points_close = (actual: Vec2[], expected: Vec2[]) =>
  expect(actual).toStrictEqual(
    expected.map(([exp_x, exp_y]) => [expect.closeTo(exp_x, 6), expect.closeTo(exp_y, 6)]),
  )

describe(`parse_phase_diagram_svg`, () => {
  it.each([
    { format: `simple`, svg: simple_svg(SIMPLE_BOUNDARIES) },
    { format: `matplotlib`, svg: matplotlib_svg(MPL_BOUNDARIES) },
  ])(`traces region outlines as polygons, not bounding boxes ($format)`, ({ svg }) => {
    const data = parse_phase_diagram_svg(svg)
    expect(diagram_errors(data)).toStrictEqual([])
    expect(data.temperature_range).toStrictEqual([500, 1500])
    // vertical lines are solvus-like, horizontal ones invariants; each names the phases of the
    // regions on either side
    expect(data.boundaries.map(({ kind, points }) => [kind, points])).toStrictEqual([
      [`solvus`, pts(0.5, 500, 0.5, 1000)],
      [`invariant`, pts(0, 1000, 0.5, 1000)],
    ])
    const regions = data.regions
    expect(regions).toHaveLength(2)
    const [rect_region, l_shape] = regions
    expect(new Set(data.boundaries[0].phases)).toStrictEqual(
      new Set([...rect_region.phases, ...l_shape.phases]),
    )
    expect_points_close(rect_region.vertices, RECT_REGION)
    expect_points_close(l_shape.vertices, L_REGION)

    // The rectangle's centroid must resolve to the rectangle even though the L-shaped
    // region is defined later (a bounding box for the L would swallow it)
    expect(find_region_at(regions, 0.25, 750)).toBe(rect_region)
    expect(find_region_at(regions, 0.75, 750)).toBe(l_shape)
    expect(find_region_at(regions, 0.25, 1250)).toBe(l_shape)
  })

  // x ticks in at% (0..100) scale to mole fraction; y ticks labelled °C shift to K
  it.each([
    {
      label: `simple at% x ticks`,
      svg: simple_svg(SIMPLE_BOUNDARIES).replace(`>1.0<`, `>100<`),
      t_range: [500, 1500],
    },
    {
      label: `matplotlib at% x ticks`,
      svg: matplotlib_svg(MPL_BOUNDARIES).replace(`<!-- 1.0 -->`, `<!-- 100 -->`),
      t_range: [500, 1500],
    },
    {
      label: `simple °C y ticks`,
      svg: simple_svg(SIMPLE_BOUNDARIES)
        .replace(`>500<`, `>226.85 °C<`)
        .replace(`>1500 K<`, `>1226.85°C<`),
      t_range: [500, 1500],
    },
    {
      label: `matplotlib °C y ticks`,
      svg: matplotlib_svg(MPL_BOUNDARIES)
        .replace(`<!-- 500 -->`, `<!-- 500 °C -->`)
        .replace(`<!-- 1500 -->`, `<!-- 1500 °C -->`),
      t_range: [773.15, 1773.15],
    },
  ])(`reads $label`, ({ svg, t_range }) => {
    const data = parse_phase_diagram_svg(svg)
    expect(diagram_errors(data)).toStrictEqual([])
    expect(data.temperature_range).toStrictEqual(
      t_range.map((temp) => expect.closeTo(temp, 9)),
    )
    const [solvus] = data.boundaries
    expect(solvus.points.map(([x_val]) => x_val)).toStrictEqual([0.5, 0.5])
    const x_values = data.regions.flatMap(({ vertices }) => vertices.map(([x_val]) => x_val))
    expect([Math.min(...x_values), Math.max(...x_values)]).toStrictEqual([0, 1])
  })

  // An imported SVG stays valid when a field has no two-phase label or a horizontal line
  // separates fields that don't add up to three phases
  it(`leaves unlabelled fields uncovered and types non-three-phase lines as solvus`, () => {
    // the third region (top right, above T=1000 K) gets no label; the horizontal line at
    // 1000 K separates the labelled bottom-right field from it, one phase pair on one side
    const boundaries = `${SIMPLE_BOUNDARIES}
      <line class="phase-boundary" x1="300" y1="300" x2="500" y2="300"/>`
    const data = parse_phase_diagram_svg(simple_svg(boundaries))
    expect(diagram_errors(data)).toStrictEqual([])
    expect(data.regions.every(({ phases }) => [1, 2].includes(phases.length))).toBe(true)
    const kinds = data.boundaries.map(({ kind, phases }) => [kind, phases.length])
    expect(kinds).toStrictEqual([
      [`solvus`, 3],
      [`solvus`, 2],
      [`solvus`, 2],
    ])
  })

  // Grid vertices at px 100/200/300/400/500 ↔ x 0/0.25/0.5/0.75/1 and T 500/750/1000/1250/1500
  it.each([
    {
      label: `pinch vertex: two cells touching only diagonally stay on one outer loop`,
      // Region A is a hook: cells (1,1) and (2,2) touch only at the vertex (0.5, 1000 K); the
      // enclosed cell (1,2) is a hole whose edges also meet at that vertex, so a wrong turn
      // there would drag the hole's corners into the outer polygon
      boundaries: `<line class="phase-boundary" x1="100" y1="400" x2="300" y2="400"/>
        <line class="phase-boundary" x1="300" y1="400" x2="300" y2="200"/>
        <line class="phase-boundary" x1="200" y1="300" x2="500" y2="300"/>
        <line class="phase-boundary" x1="200" y1="300" x2="200" y2="200"/>
        <line class="phase-boundary" x1="200" y1="200" x2="300" y2="200"/>`,
      // a label in every region: an unlabelled one is left uncovered
      labels: `<text class="label-main" x="150" y="450">α + β</text><text class="label-main" x="250" y="250">L + β</text><text class="label-main" x="450" y="150">L + α</text>`,
      region_idx: 1,
      expected: pts(0, 750, 0.5, 750, 0.5, 1000, 1, 1000, 1, 1500, 0, 1500),
      n_regions: 3,
    },
    {
      label: `enclosed region: the surrounding region's polygon drops the hole edges`,
      boundaries: `<line class="phase-boundary" x1="200" y1="400" x2="400" y2="400"/>
        <line class="phase-boundary" x1="200" y1="200" x2="400" y2="200"/>
        <line class="phase-boundary" x1="200" y1="400" x2="200" y2="200"/>
        <line class="phase-boundary" x1="400" y1="400" x2="400" y2="200"/>`,
      labels: `<text class="label-main" x="150" y="450">α + β</text><text class="label-main" x="300" y="300">L + α</text>`,
      region_idx: 0,
      expected: rect(0, 500, 1, 1500),
      n_regions: 2,
    },
  ])(`traces $label`, ({ boundaries, labels, region_idx, expected, n_regions }) => {
    const data = parse_phase_diagram_svg(simple_svg(boundaries, labels))
    expect(diagram_errors(data)).toStrictEqual([])
    const { regions } = data
    expect(regions).toHaveLength(n_regions)
    expect_points_close(regions[region_idx].vertices, expected)
  })

  // label tokens become phases (the token doubling as id and label); a two-phase region lists
  // its phases left to right by where they occur, the inferred end components at the edges
  it(`turns region labels into phases, cleans matplotlib LaTeX subscripts`, () => {
    const simple = parse_phase_diagram_svg(simple_svg(SIMPLE_BOUNDARIES))
    expect(simple.phases.map(({ id, label, kind }) => [id, label, kind])).toStrictEqual([
      [`α`, `α`, `solid`],
      [`β`, `β`, `solid`],
      [`L`, `L`, `liquid`],
    ])
    // each end's component is the solid its label has and the other end's lacks; the liquid
    // never is one, and α + L's only solid also lies left, so that end is the generic B
    expect(simple.components).toStrictEqual([`β`, `B`])
    expect(simple.regions.map(({ phases }) => phases)).toStrictEqual([
      [`β`, `α`],
      [`α`, `L`],
    ])

    const mpl = parse_phase_diagram_svg(matplotlib_svg(MPL_BOUNDARIES))
    expect(mpl.phases.map(({ id }) => id)).toStrictEqual([`La2O3`, `La2NiO4`, `NiO`])
    expect(mpl.components).toStrictEqual([`La2O3`, `NiO`])
    expect(mpl.regions.map(({ phases }) => phases)).toStrictEqual([
      [`La2O3`, `La2NiO4`],
      [`La2NiO4`, `NiO`],
    ])

    // separate fields sharing a label (or spacing it differently) share a phase set
    const shared_svg = simple_svg(
      `<line class="phase-boundary" x1="233" y1="500" x2="233" y2="100"/>
      <line class="phase-boundary" x1="366" y1="500" x2="366" y2="100"/>`,
    )
      .replace(`x="200" y="400">α + β`, `x="150" y="300">A + B`)
      .replace(
        `x="400" y="400">L + α`,
        `x="300" y="300">L + B</text><text class="label-main" x="450" y="300">A+B`,
      )
    const shared = parse_phase_diagram_svg(shared_svg)
    expect(shared.regions.map(({ phases }) => phases.toSorted())).toStrictEqual([
      [`A`, `B`],
      [`B`, `L`],
      [`A`, `B`],
    ])
  })

  // Ticks at 500/1500 K (px 500/100) sit inside a plot area reaching 1600 K (px 60); the L + c
  // field above the 1550 K boundary exists only between the last tick and the axes edge
  it.each([
    {
      format: `simple`,
      // a tinted page background also encloses every tick and boundary but is not the plot area
      svg: simple_svg(
        `${SIMPLE_BOUNDARIES}<line class="phase-boundary" x1="100" y1="80" x2="500" y2="80"/>`,
        `<text class="label-main" x="300" y="70">L + c</text>
        <rect x="100" y="60" width="400" height="440" fill="#dddddd"/>
        <rect width="600" height="600" fill="#eeeeee"/>`,
      ),
    },
    {
      format: `matplotlib`,
      svg: matplotlib_svg(
        [...MPL_BOUNDARIES, `M 100 80 L 500 80`],
        `<g id="text_9"><!-- L + c --><g transform="translate(300 70)"/></g>`,
      ).replace(`M 100 100 L 500 100`, `M 100 60 L 500 60`),
    },
  ])(
    `takes the axis range from the plot area, not the outermost ticks ($format)`,
    ({ svg }) => {
      const data = parse_phase_diagram_svg(svg)
      expect(data.temperature_range).toStrictEqual([
        expect.closeTo(500, 9),
        expect.closeTo(1600, 9),
      ])
      const top = data.regions.find(({ phases }) => phases.includes(`c`))
      expect(top?.vertices).toStrictEqual(rect(0, 1550, 1, 1600))
    },
  )

  it.each([
    [`vertical`, `x2="300" y2="300"`, `x2="300" y2="300.3"`],
    [`horizontal`, `y1="300" x2="300"`, `y1="300" x2="299.7"`],
  ])(`snaps sub-pixel gaps between boundaries (%s ends 0.3 px short)`, (_label, from, to) => {
    const data = parse_phase_diagram_svg(simple_svg(SIMPLE_BOUNDARIES.replace(from, to)))
    expect(data.regions.map(({ phases }) => phases.toSorted())).toStrictEqual([
      [`α`, `β`],
      [`L`, `α`],
    ])
  })

  it.each([
    { label: `relative l`, d_attr: `m 300 500 l 0 -200` },
    { label: `vertical V`, d_attr: `M 300 500 V 300` },
    { label: `compact commas`, d_attr: `M300,500L300,300` },
    { label: `implicit lineto after M`, d_attr: `M 300 500 300 300` },
    { label: `cubic curve endpoint`, d_attr: `M 300 500 C 300 450 300 350 300 300` },
    { label: `relative arc endpoint`, d_attr: `m 300 500 a 1 1 0 0 1 0 -200` },
    // minified arc flags run into the endpoint: flags 0, 1 then x = 0, y = -200
    { label: `compact arc flags`, d_attr: `m300 500a1 1 0 010-200` },
  ])(`parses boundary path variant: $label`, ({ d_attr }) => {
    const data = parse_phase_diagram_svg(matplotlib_svg([d_attr, MPL_BOUNDARIES[1]]))
    expect(data.boundaries[0].points).toStrictEqual(pts(0.5, 500, 0.5, 1000))
  })

  it.each([
    { d_attr: `M 100 100 L 300`, reason: /missing a coordinate/ },
    { d_attr: `M 100 100 A 1 1 0 2 1 300 300`, reason: /needs a 0\/1 arc flag/ },
    { d_attr: `M 100 100 a1 1 0 11e2 3`, reason: /invalid number "e2"/ },
    { d_attr: `M0 0L1 1Z5 5`, reason: /coordinates after Z/ }, // used to loop forever
    { d_attr: `M 100 100 L 300 foo`, reason: /unexpected characters "foo"/ },
    { d_attr: `M 100 100 X 300 300`, reason: /unexpected characters "X"/ },
    { d_attr: `100 100 300 300`, reason: /coordinates before any command/ },
    { d_attr: ``, reason: /no path commands/ },
  ])(`throws on malformed path data "$d_attr"`, ({ d_attr, reason }) => {
    const svg = matplotlib_svg([d_attr, MPL_BOUNDARIES[1]])
    expect(() => parse_phase_diagram_svg(svg)).toThrow(reason)
    expect(() => parse_phase_diagram_svg(svg)).toThrow(/Malformed SVG path data/)
  })

  // oxfmt-ignore
  it.each([
    {
      label: `phase-boundary line missing coordinates`,
      svg: simple_svg(`<line class="phase-boundary" x1="300" y1="500"/>`),
      reason: /missing numeric x1\/y1\/x2\/y2/,
    },
    { label: `no boundaries`, svg: simple_svg(``), reason: /No phase boundaries found/ },
    {
      label: `too few x ticks`,
      svg: simple_svg(SIMPLE_BOUNDARIES).replaceAll(`tick-text-x`, `other`),
      reason: /could not find x-axis tick marks in this SVG \(need at least 2, found 0\)/,
    },
    {
      label: `a single y tick`,
      svg: simple_svg(SIMPLE_BOUNDARIES).replace(`class="tick-text" x="90" y="100"`, ``),
      reason: /could not find y-axis tick marks in this SVG \(need at least 2, found 1\)/,
    },
    {
      // Neither matplotlib xtick_N groups nor class-based tick text (e.g. an MPDS export)
      label: `no tick marks at all`,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600">
        <text x="90" y="500">500</text><text x="90" y="100">1500</text>
        <line class="phase-boundary" x1="300" y1="500" x2="300" y2="300"/>
      </svg>`,
      reason: /could not find x-axis tick marks in this SVG/,
    },
    {
      label: `zero-range y ticks`,
      svg: simple_svg(SIMPLE_BOUNDARIES).replace(`>1500 K<`, `>500<`),
      reason: /y-axis ticks span a zero range/,
    },
    {
      // neither mole fraction nor at%: x ticks 0..2 would put the diagram past x = 1
      label: `x ticks outside [0, 1] and 0..100`,
      svg: simple_svg(SIMPLE_BOUNDARIES).replace(`>1.0<`, `>2<`),
      reason: /x-axis spans 0\.\.2: x ticks must be mole fractions in \[0, 1\] or at% spanning 0\.\.100/,
    },
    {
      // unlabelled ticks are read as K, so ticks in °C without the suffix go below 0 K
      label: `y ticks below 0 K`,
      svg: simple_svg(SIMPLE_BOUNDARIES).replace(`>500<`, `>-100<`),
      reason: /y-axis reaches -100 K: y tick labels must be in K or °C/,
    },
    {
      label: `malformed filled path`,
      svg: simple_svg(SIMPLE_BOUNDARIES, `<path d="M 1 2 L" fill="#123456"/>`),
      reason: /Malformed SVG path data "M 1 2 L"/,
    },
  ])(`throws with context: $label`, ({ svg, reason }) => {
    expect(() => parse_phase_diagram_svg(svg)).toThrow(reason)
  })
})

describe(`trace_region_outline`, () => {
  it.each([
    [`single cell`, [[0]], 1, rect(0, 0, 1, 1)],
    [`L of three cells`, pts(0, 0, 0, 1), 2, pts(0, 0, 2, 0, 2, 1, 1, 1, 1, 2, 0, 2)],
  ] as [string, number[][], number, Vec2[]][])(
    `traces a closed outline (%s)`,
    (_label, cells, size, expected) => {
      expect(trace_region_outline(cells, 0, size, size)).toStrictEqual(expected)
    },
  )

  it(`falls back to the bounding box with a warning when the outline cannot be closed`, () => {
    // Flood-filled regions always close, so break the invariant synthetically: cell (1, 0)
    // claims region 0 only on its first read (the neighbour check from cell (0, 0), which
    // therefore emits no right edge) and then denies it, so its own edges are never added
    // and the chain dead-ends at grid vertex (1, 0)
    let reads_of_cell_1_0 = 0
    const cell_ids = [
      [0],
      new Proxy([-1], {
        get: (_target, prop) => (prop === `0` && reads_of_cell_1_0++ === 0 ? 0 : -1),
      }),
    ]
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    const outline = trace_region_outline(cell_ids, 0, 2, 1, `α + β`)
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0][0]).toBe(
      `Phase region "α + β": outline is not closed at grid vertex (1,0); using its bounding box instead`,
    )
    // Bounding box of the cells seen in region 0 (cell (0, 0) only)
    expect(outline).toStrictEqual(rect(0, 0, 1, 1))
  })

  it(`throws when the region has no cells`, () => {
    expect(() => trace_region_outline([[1]], 0, 1, 1)).toThrow(/Region 0 has no cells/)
  })
})
