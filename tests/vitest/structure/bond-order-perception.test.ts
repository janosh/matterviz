import { describe, expect, test, vi } from 'vite-plus/test'
import {
  compose_perceived_bonds,
  perceive_bond_orders,
  perceive_drawn_bonds,
} from '#lib/structure/bond-order-perception.ts'
import type { BondPair, Site, StructureBond } from '#lib/structure/index.ts'
import type { PerceivedBond } from '#lib/structure/bond-order-perception.ts'
import type { ElementSymbol } from '#lib/element/index.ts'
import {
  create_cart_to_frac,
  euclidean_dist,
  type Matrix3x3,
  type Vec2,
  type Vec3,
} from '#lib/math.ts'
import { compute_bonds } from '#lib/structure/bonding.ts'
import { get_pbc_image_sites, wrap_to_unit_cell } from '#lib/structure/pbc.ts'
import { make_rng } from '../numeric-helpers.ts'
import { make_crystal } from '../test-fixtures.ts'
// per-test spies: a trailing `warn.mockRestore()` is skipped by the first failing assertion
// `count` points on a planar circle
const circle = (count: number, radius: number, z = 0): Vec3[] =>
  Array.from({ length: count }, (_, idx) => {
    const angle = (2 * Math.PI * idx) / count
    return [Math.cos(angle) * radius, Math.sin(angle) * radius, z]
  })

function make_input(elements: ElementSymbol[], coords: Vec3[], edges: Vec2[]) {
  const sites = elements.map((element, idx) => ({
    species: [{ element, occu: 1 }],
    xyz: coords[idx],
    abc: [0, 0, 0],
    label: `${element}${idx}`,
  })) as unknown as Site[]
  const bonds: BondPair[] = edges.map(([idx_1, idx_2]) => ({
    pos_1: coords[idx_1],
    pos_2: coords[idx_2],
    site_idx_1: idx_1,
    site_idx_2: idx_2,
    bond_length: euclidean_dist(coords[idx_1], coords[idx_2]),
  }))
  return { sites, bonds }
}

// `expected` is compared as a sorted multiset (symmetric molecules like CO3^2- place the
// double bond on any O); `perceived` false means the fallback (all single) ran
describe(`perceive_bond_orders on small molecules`, () => {
  const h_fan = (count: number) => Array.from({ length: count }, (): ElementSymbol => `H`)
  // oxfmt-ignore
  test.each<{
    name: string
    elements: ElementSymbol[]
    coords: Vec3[]
    edges: Vec2[]
    charge?: number
    expected: PerceivedBond[`bond_order`][]
    perceived: boolean
    warns?: string
    self_image?: Vec3 // last edge bonds its origin site to its own image here, one cell along a
  }>([
    { name: `no bonds -> empty result`, elements: [`Na`, `Cl`], coords: [[0, 0, 0], [2.8, 0, 0]],
      edges: [], expected: [], perceived: true },
    { name: `H2`, elements: [`H`, `H`], coords: [[0, 0, 0], [0.74, 0, 0]], edges: [[0, 1]],
      expected: [1], perceived: true },
    // stale out-of-range bond (2.4 A C-O) stays single without throwing
    { name: `C..O far apart`, elements: [`C`, `O`], coords: [[0, 0, 0], [1.2, 0, 0], [2.4, 0, 0]],
      edges: [[0, 2]], expected: [1], perceived: false },
    { name: `CO2: two double bonds`, elements: [`C`, `O`, `O`],
      coords: [[0, 0, 0], [1.16, 0, 0], [-1.16, 0, 0]], edges: [[0, 1], [0, 2]],
      expected: [2, 2], perceived: true },
    { name: `HCN: single + triple`, elements: [`H`, `C`, `N`],
      coords: [[0, 0, 0], [1.07, 0, 0], [2.22, 0, 0]], edges: [[0, 1], [1, 2]],
      expected: [1, 3], perceived: true },
    { name: `methane: all single`, elements: [`C`, ...h_fan(4)],
      coords: [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]],
      edges: [[0, 1], [0, 2], [0, 3], [0, 4]], expected: [1, 1, 1, 1], perceived: true },
    { name: `water: all single`, elements: [`O`, `H`, `H`],
      coords: [[0, 0, 0], [0.96, 0, 0], [-0.24, 0.93, 0]], edges: [[0, 1], [0, 2]],
      expected: [1, 1], perceived: true },
    // a greedy raise of the central bond, listed first, would strand both terminal carbons
    { name: `butadiene with its central bond first`, elements: [`C`, `C`, `C`, `C`, ...h_fan(6)],
      coords: circle(10, 3), edges: [[1, 2], [0, 1], [2, 3], [0, 4], [0, 5], [1, 6], [2, 7], [3, 8],
        [3, 9]], expected: [1, 2, 2, 1, 1, 1, 1, 1, 1], perceived: true },
    { name: `carbonate CO3^2-: one C=O double, two C-O single`, elements: [`C`, `O`, `O`, `O`],
      coords: [[0, 0, 0], [1.28, 0, 0], [-0.64, 1.11, 0], [-0.64, -1.11, 0]],
      edges: [[0, 1], [0, 2], [0, 3]], charge: -2, expected: [2, 1, 1], perceived: true },
    // total_charge belongs to the structure, not to each fragment: CO2 is neutral beside the
    // dianion, and two carbonates share -4
    { name: `carbonate + CO2 at total charge -2`, elements: [`C`, `O`, `O`, `O`, `C`, `O`, `O`],
      coords: [[0, 0, 0], [1.28, 0, 0], [-0.64, 1.11, 0], [-0.64, -1.11, 0], [5, 0, 0],
        [6.16, 0, 0], [3.84, 0, 0]],
      edges: [[0, 1], [0, 2], [0, 3], [4, 5], [4, 6]], charge: -2,
      expected: [2, 1, 1, 2, 2], perceived: true },
    { name: `two carbonates at total charge -4`,
      elements: [`C`, `O`, `O`, `O`, `C`, `O`, `O`, `O`],
      coords: [[0, 0, 0], [1.28, 0, 0], [-0.64, 1.11, 0], [-0.64, -1.11, 0], [5, 0, 0],
        [6.28, 0, 0], [4.36, 1.11, 0], [4.36, -1.11, 0]],
      edges: [[0, 1], [0, 2], [0, 3], [4, 5], [4, 6], [4, 7]], charge: -4,
      expected: [2, 1, 1, 2, 1, 1], perceived: true },
    ...([`S`, `Se`, `Te`] as const).map((center) => ({
      name: `${center}O4^2-: two double, two single`,
      elements: [center, `O`, `O`, `O`, `O`] satisfies ElementSymbol[],
      coords: [[0, 0, 0], [1, 1, 1], [-1, -1, 1], [-1, 1, -1], [1, -1, -1]] satisfies Vec3[],
      edges: [[0, 1], [0, 2], [0, 3], [0, 4]] satisfies Vec2[], charge: -2,
      expected: [1, 1, 2, 2] satisfies PerceivedBond[`bond_order`][], perceived: true })),
    // transition metal: graceful fallback to single bonds
    { name: `ferrocene-ish (contains Fe)`, elements: [`Fe`, `C`, `C`, `C`, `C`, `C`],
      coords: [[0, 0, 0], [1, 0, 1], [0.3, 0.95, 1], [-0.8, 0.6, 1], [-0.8, -0.6, 1], [0.3, -0.95, 1]],
      edges: [[0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [1, 2], [2, 3], [3, 4], [4, 5], [5, 1]],
      expected: Array(10).fill(1), perceived: false },
    // work bound: degrades to single bonds without enumerating 3^20, and says so —
    // all-single bonds on a real molecule is wrong data, not a missing feature
    { name: `catenated S20 chain`, elements: Array.from({ length: 20 }, (): ElementSymbol => `S`),
      coords: Array.from({ length: 20 }, (_, idx) => [idx * 2, 0, 0] as Vec3),
      edges: Array.from({ length: 19 }, (_, idx) => [idx, idx + 1] as Vec2),
      expected: Array(19).fill(1), perceived: false,
      warns: `skipped fragment 0 (20 atoms, 19 bonds)` },
    // 3^8 = 6561 combinations put S8, the standard form of elemental sulfur, outside the old
    // COMBINATION cap, so it fell back to single bonds instead of solving to them. `perceived`
    // is the only thing that differs, so tightening the budget breaks this row and nothing else.
    // Radius 2.7 gives a 2*2.7*sin(pi/8) = 2.07 A bond against a real 2.05.
    { name: `cyclooctasulfur S8`, elements: Array.from({ length: 8 }, (): ElementSymbol => `S`),
      coords: Array.from({ length: 8 }, (_, idx): Vec3 =>
        [Math.cos(idx * Math.PI / 4) * 2.7, Math.sin(idx * Math.PI / 4) * 2.7, 0]),
      edges: Array.from({ length: 8 }, (_, idx) => [idx, (idx + 1) % 8] as Vec2),
      expected: Array(8).fill(1), perceived: true },
    // The work is combinations x fragment size: 12 N give 2^12 = 4096 combinations at any
    // chain length, so only a work cap (not a combination cap) refuses this chain
    { name: `12-nitrogen 3000-atom chain is refused, not ground through`,
      elements: Array.from({ length: 3000 }, (_un, idx): ElementSymbol => idx < 12 ? `N` : `C`),
      coords: Array.from({ length: 3000 }, (_un, idx): Vec3 => [idx * 1.4, 0, 0]),
      edges: Array.from({ length: 2999 }, (_un, idx): Vec2 => [idx, idx + 1]),
      expected: Array(2999).fill(1), perceived: false,
      warns: `skipped fragment 0 (3000 atoms, 2999 bonds): 4096 valence combinations x 5999` },
    // formate-like chain with one C per cell: C-H, C-O and C-C(+a) leave C one unit for O, so
    // a -1 charge sits on O instead of a fifth C bond (C=O)
    { name: `a bond to the atom's own periodic image spends two valence units`,
      elements: [`C`, `H`, `O`], coords: [[0, 0, 0], [0, 1.09, 0], [0, -1.3, 0]],
      edges: [[0, 1], [0, 2], [0, 0]], charge: -1, expected: [1, 1, 1], perceived: true,
      self_image: [1.5, 0, 0] },
  ])(`$name`, ({ elements, coords, edges, charge = 0, expected, perceived, warns, self_image }) => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    const { sites, bonds } = make_input(elements, coords, edges)
    const last = bonds.at(-1)
    if (self_image && last) {
      const bond_length = Math.hypot(...self_image)
      bonds[bonds.length - 1] = { ...last, pos_2: self_image, bond_length, cell_shift: [1, 0, 0] }
    }
    const result = perceive_bond_orders(sites, bonds, { total_charge: charge })
    expect(warn.mock.calls.map(([msg]) => msg)).toStrictEqual(
      warns ? [expect.stringContaining(warns)] : [],
    )
    expect(result.map((bond) => [bond.site_idx_1, bond.site_idx_2])).toStrictEqual(edges)
    const by_order = (left: PerceivedBond[`bond_order`], right: PerceivedBond[`bond_order`]) =>
      String(left).localeCompare(String(right))
    expect(result.map((bond) => bond.bond_order).toSorted(by_order)).toStrictEqual(
      expected.toSorted(by_order),
    )
    expect(result.every((bond) => bond.perceived === perceived)).toBe(true)
  })
})

describe(`aromaticity`, () => {
  // h_counts[idx] hydrogens on heavy atom idx, appended after the heavy atoms
  const with_hydrogens = (heavy: ElementSymbol[], heavy_edges: Vec2[], h_counts: number[]) => {
    const elements = [...heavy]
    const edges = [...heavy_edges]
    for (const [atom_idx, count] of h_counts.entries()) {
      for (let h_idx = 0; h_idx < count; h_idx++) {
        edges.push([atom_idx, elements.length])
        elements.push(`H`)
      }
    }
    return { elements, edges }
  }
  const ring = (start: number, size: number): Vec2[] =>
    Array.from({ length: size }, (_, idx) => [start + idx, start + ((idx + 1) % size)])
  const carbons = (count: number) => Array.from({ length: count }, (): ElementSymbol => `C`)
  // naphthalene: rings 0-5 and 0,6-9,1 fused on 0-1; indane: benzene 0-5 fused to CH2 6-8;
  // fluorene: benzenes 0-5 and 6-11 joined by the 5-11 bond and CH2 12
  const naphthalene = with_hydrogens(
    carbons(10),
    [...ring(0, 6), [0, 6], [6, 7], [7, 8], [8, 9], [9, 1]],
    [0, 0, 1, 1, 1, 1, 1, 1, 1, 1],
  )
  const indane = with_hydrogens(
    carbons(9),
    [...ring(0, 6), [0, 6], [6, 7], [7, 8], [8, 5]],
    [0, 1, 1, 1, 1, 0, 2, 2, 2],
  )
  const fluorene = with_hydrogens(
    carbons(13),
    [...ring(0, 6), ...ring(6, 6), [5, 11], [0, 12], [6, 12]],
    [0, 1, 1, 1, 1, 0, 0, 1, 1, 1, 1, 0, 2],
  )

  // p-benzoquinone: ring 0-5 with C0=O6 and C3=O7, cross-conjugated so not aromatic (the
  // exocyclic C=O once counted as a ring pi electron, flagging all six ring bonds)
  const benzoquinone = with_hydrogens(
    [...carbons(6), `O`, `O`],
    [...ring(0, 6), [0, 6], [3, 7]],
    [0, 1, 1, 0, 1, 1, 0, 0],
  )

  // thiophene and its S,S-dioxide: ring 0-4 with S0. Sulfone S has no lone pair left to share
  const thiophene = with_hydrogens([`S`, ...carbons(4)], ring(0, 5), [0, 1, 1, 1, 1])
  const thiophene_dioxide = with_hydrogens(
    [`S`, ...carbons(4), `O`, `O`],
    [...ring(0, 5), [0, 5], [0, 6]],
    [0, 1, 1, 1, 1],
  )

  // Kekulé orders of shared fused-ring bonds must saturate every atom, whatever the atom order
  test.each([
    { name: `naphthalene`, molecule: naphthalene, n_aromatic: 11 },
    { name: `indane`, molecule: indane, n_aromatic: 6 },
    { name: `fluorene`, molecule: fluorene, n_aromatic: 12 },
    { name: `p-benzoquinone`, molecule: benzoquinone, n_aromatic: 0 },
    { name: `thiophene`, molecule: thiophene, n_aromatic: 5 },
    { name: `thiophene 1,1-dioxide`, molecule: thiophene_dioxide, n_aromatic: 0, sulfur: 6 },
  ])(`$name is perceived alike in any order`, ({ molecule, n_aromatic, sulfur = 2 }) => {
    const rng = make_rng(7)
    const n_atoms = molecule.elements.length
    for (let shuffle_idx = 0; shuffle_idx < 40; shuffle_idx++) {
      const new_idx = [...Array(n_atoms).keys()].toSorted(() => rng() - 0.5)
      const elements: ElementSymbol[] = Array(n_atoms)
      for (const [old_idx, element] of molecule.elements.entries())
        elements[new_idx[old_idx]] = element
      const edges = molecule.edges
        .map(([idx_1, idx_2]): Vec2 => [new_idx[idx_1], new_idx[idx_2]])
        .toSorted(() => rng() - 0.5)
      const { sites, bonds } = make_input(elements, circle(n_atoms, 5), edges)
      const result = perceive_bond_orders(sites, bonds, { total_charge: 0 })
      expect(result.every((bond) => bond.perceived)).toBe(true)
      expect(result.filter((bond) => bond.bond_order === `aromatic`)).toHaveLength(n_aromatic)
      const valence = elements.map(() => 0)
      for (const { site_idx_1, site_idx_2, kekule_order, bond_order } of result) {
        valence[site_idx_1] += Number(kekule_order ?? bond_order)
        valence[site_idx_2] += Number(kekule_order ?? bond_order)
      }
      const valences: Partial<Record<ElementSymbol, number>> = { C: 4, O: 2, H: 1, S: sulfur }
      expect(valence).toStrictEqual(elements.map((element) => valences[element]))
    }
  })

  // max_atoms bounds each fragment, not the whole structure
  test(`perceives every molecule of a molecular crystal larger than max_atoms`, () => {
    const benzene = with_hydrogens(carbons(6), ring(0, 6), Array(6).fill(1))
    const molecules = [0, 1, 2]
    const { sites, bonds } = make_input(
      molecules.flatMap(() => benzene.elements),
      molecules.flatMap((mol_idx) => circle(12, 2, mol_idx * 4)),
      molecules.flatMap((mol_idx) =>
        benzene.edges.map((edge) => edge.map((idx) => idx + mol_idx * 12) as Vec2),
      ),
    )
    const result = perceive_bond_orders(sites, bonds, { max_atoms: 12 })
    expect(result.filter((bond) => bond.bond_order === `aromatic`)).toHaveLength(18)
  })

  // 6-ring of `ring_elements` (1.54 A bonds) with substituent_counts[idx] substituents on ring
  // atom idx, placed 1 A radially outward and 0.9 A above (first) or below (second) the plane
  type SixRing = {
    ring_elements: ElementSymbol[]
    substituent: ElementSymbol
    substituent_counts: number[]
  }
  const make_saturated_six_ring = ({
    ring_elements,
    substituent,
    substituent_counts,
  }: SixRing) => {
    const ring_coords = circle(6, 1.54)
    const substituent_coords = ring_coords.flatMap(([coord_x, coord_y], ring_idx) =>
      Array.from({ length: substituent_counts[ring_idx] }, (_, sub_idx): Vec3 => [
        coord_x * (1 + 1 / 1.54),
        coord_y * (1 + 1 / 1.54),
        sub_idx === 0 ? 0.9 : -0.9,
      ]),
    )
    let next_idx = 6
    const substituent_edges = substituent_counts.flatMap((count, ring_idx) =>
      Array.from({ length: count }, (): Vec2 => [ring_idx, next_idx++]),
    )
    return make_input(
      [...ring_elements, ...substituent_coords.map(() => substituent)],
      [...ring_coords, ...substituent_coords],
      [...ring(0, 6), ...substituent_edges],
    )
  }

  const c5 = carbons(5)
  // oxfmt-ignore
  test.each<SixRing & { description: string; has_double_bond: boolean }>([
    { description: `planar saturated cyclohexane with explicit H substituents`, ring_elements: carbons(6), substituent: `H`, substituent_counts: [2, 2, 2, 2, 2, 2], has_double_bond: false },
    { description: `planar saturated cyclohexane with explicit Cl substituents`, ring_elements: carbons(6), substituent: `Cl`, substituent_counts: [2, 2, 2, 2, 2, 2], has_double_bond: false },
    { description: `planar saturated piperidine`, ring_elements: [`N`, ...c5], substituent: `H`, substituent_counts: [1, 2, 2, 2, 2, 2], has_double_bond: false },
    { description: `partially conjugated six-membered heterocycle`, ring_elements: [`N`, ...c5], substituent: `H`, substituent_counts: [1, 1, 1, 1, 1, 2], has_double_bond: true },
  ])(`$description is not aromatic`, (six_ring) => {
    const { sites, bonds } = make_saturated_six_ring(six_ring)
    const ring_bonds = perceive_bond_orders(sites, bonds, { total_charge: 0 }).filter(
      ({ site_idx_1, site_idx_2 }) => site_idx_1 < 6 && site_idx_2 < 6,
    )
    if (six_ring.has_double_bond) expect(ring_bonds.some((bond) => bond.bond_order === 2)).toBe(true)
    else expect(ring_bonds.every((bond) => bond.bond_order === 1)).toBe(true)
    expect(ring_bonds.every((bond) => bond.aromatic_ring === undefined)).toBe(true)
  })

  // Hückel 4n+2: only benzene's ring bonds are flagged aromatic
  test.each([
    { n_atoms: 4, radius: 1.45, name: `cyclobutadiene`, aromatic: false },
    { n_atoms: 6, radius: 1.39, name: `benzene`, aromatic: true },
    // atoms alternately above and below the mean plane: as far as benzene bends at 300 K, and
    // cyclohexane's chair
    { n_atoms: 6, radius: 1.39, name: `thermally bent benzene`, aromatic: true, pucker: 0.1 },
    { n_atoms: 6, radius: 1.39, name: `chair`, aromatic: false, pucker: 0.25 },
    { n_atoms: 8, radius: 1.8, name: `cyclooctatetraene`, aromatic: false },
  ])(`$name aromatic: $aromatic`, ({ n_atoms, radius, aromatic, pucker = 0 }) => {
    const coords = circle(n_atoms, radius).map(([coord_x, coord_y], idx): Vec3 => [
      coord_x,
      coord_y,
      idx % 2 ? -pucker : pucker,
    ])
    const input = make_input(carbons(n_atoms), coords, ring(0, n_atoms))
    const result = perceive_bond_orders(input.sites, input.bonds, { total_charge: 0 })
    expect(result.every((bond) => (bond.bond_order === `aromatic`) === aromatic)).toBe(true)
    expect(result.every((bond) => (bond.aromatic_ring !== undefined) === aromatic)).toBe(true)
  })
})

// benzene in the xy plane, cut by the faces of a cell whose a and b vectors leave that plane: its
// ring is only planar along the bonds, and the drawn bonds are those of its pieces
test.each([
  [0, 2],
  [0.3, 2],
  [0.6, 6],
])(
  `perceives benzene torn across cell faces, shifted by %f Å (%i ring bonds drawn)`,
  (shift, expected_ring_bonds) => {
    const lattice: Matrix3x3 = [
      [12, 0, 3],
      [1, 12, 2],
      [0, 0, 12],
    ]
    const to_frac = create_cart_to_frac(lattice)
    const atoms = [...circle(6, 1.39), ...circle(6, 2.48)].map(
      ([coord_x, coord_y], idx): [ElementSymbol, Vec3] => [
        idx < 6 ? `C` : `H`,
        wrap_to_unit_cell(to_frac([coord_x + shift, coord_y + 0.3, 6])),
      ],
    )
    const options = { bonding_strategy: `electroneg_ratio`, bonding_options: {} } as const
    const drawn = get_pbc_image_sites(make_crystal(lattice, atoms), {
      completion: `boundary`,
      ...options,
    })
    const bonds = compute_bonds(drawn, `electroneg_ratio`)
    expect(bonds.length).toBeGreaterThan(5)
    const result = perceive_drawn_bonds(drawn, bonds, `electroneg_ratio`, {})
    // the periodic bonds' shifts must not leak in: image sites already hold them
    const shifts = (pairs: BondPair[]) => pairs.map(({ cell_shift }) => cell_shift)
    expect(shifts(result)).toStrictEqual(shifts(bonds))
    const elements = drawn.sites.map(({ species }) => species[0].element)
    let n_ring_bonds = 0
    for (const { site_idx_1, site_idx_2, bond_order, perceived } of result) {
      const in_ring = elements[site_idx_1] === `C` && elements[site_idx_2] === `C`
      n_ring_bonds += Number(in_ring)
      expect([bond_order, perceived]).toStrictEqual([in_ring ? `aromatic` : 1, true])
    }
    expect(n_ring_bonds).toBe(expected_ring_bonds)
  },
)

describe(`compose_perceived_bonds (explicit precedence + kekulé display)`, () => {
  const perceived_bond = (
    idx_1: number,
    idx_2: number,
    order: PerceivedBond[`bond_order`],
    kekule?: PerceivedBond[`kekule_order`],
    cell_shift?: PerceivedBond[`cell_shift`],
  ): PerceivedBond => ({
    pos_1: [0, 0, 0],
    pos_2: [1, 0, 0],
    site_idx_1: idx_1,
    site_idx_2: idx_2,
    bond_length: 1,
    bond_order: order,
    perceived: true,
    ...(kekule === undefined ? {} : { kekule_order: kekule }),
    ...(cell_shift === undefined ? {} : { cell_shift }),
  })
  const expl = (
    idx_1: number,
    idx_2: number,
    order: StructureBond[`order`],
    cell_shift?: StructureBond[`cell_shift`],
  ): StructureBond => ({
    site_idx_1: idx_1,
    site_idx_2: idx_2,
    order,
    ...(cell_shift === undefined ? {} : { cell_shift }),
  })

  // sites 2 and 3 copy sites 0 and 1 one cell over along a
  const site = (image_of?: number, abc: Vec3 = [0, 0, 0]) =>
    ({ abc, ...(image_of === undefined ? {} : { provenance: { image_of } }) }) as Site
  const image_sites = [site(), site(), site(0, [1.1, 0, 0]), site(1, [1.2, 0, 0])]

  // oxfmt-ignore
  test.each<{
    name: string
    perceived: PerceivedBond[]
    explicit: StructureBond[]
    mode: `aromatic` | `kekule`
    expected: PerceivedBond[`bond_order`][]
    sites?: Site[]
  }>([
    { name: `explicit order wins over perceived`, perceived: [perceived_bond(0, 1, 1)], explicit: [expl(0, 1, 2)], mode: `aromatic`, expected: [2] },
    { name: `explicit aromatic preserved over perceived single`, perceived: [perceived_bond(0, 1, 1)], explicit: [expl(0, 1, `aromatic`)], mode: `aromatic`, expected: [`aromatic`] },
    { name: `explicit key is order-insensitive`, perceived: [perceived_bond(0, 1, 1)], explicit: [expl(1, 0, 3)], mode: `aromatic`, expected: [3] },
    { name: `explicit periodic bonds only override matching cell shifts`, perceived: [perceived_bond(0, 1, 1, undefined, [1, 0, 0]), perceived_bond(0, 1, 1, undefined, [-1, 0, 0])], explicit: [expl(0, 1, 3, [1, 0, 0])], mode: `aromatic`, expected: [3, 1] },
    { name: `non-explicit aromatic stays aromatic in aromatic mode`, perceived: [perceived_bond(0, 1, `aromatic`, 2)], explicit: [], mode: `aromatic`, expected: [`aromatic`] },
    { name: `non-explicit aromatic remapped to kekule_order in kekule mode`, perceived: [perceived_bond(0, 1, `aromatic`, 2)], explicit: [], mode: `kekule`, expected: [2] },
    { name: `explicit aromatic not remapped in kekule mode`, perceived: [perceived_bond(0, 1, `aromatic`, 1)], explicit: [expl(0, 1, `aromatic`)], mode: `kekule`, expected: [`aromatic`] },
    { name: `non-explicit non-aromatic perceived order passes through`, perceived: [perceived_bond(0, 1, 3)], explicit: [expl(2, 3, 2)], mode: `kekule`, expected: [3] },
    { name: `aromatic without kekule_order falls back to aromatic`, perceived: [perceived_bond(0, 1, `aromatic`)], explicit: [], mode: `kekule`, expected: [`aromatic`] },
    { name: `explicit orders reach bonds between PBC image copies of their sites`, perceived: [perceived_bond(0, 1, 1), perceived_bond(2, 3, 1)], explicit: [expl(0, 1, 2)], mode: `aromatic`, expected: [2, 2], sites: image_sites },
  ])(`$name`, ({ perceived, explicit, mode, expected, sites }) => {
    const out = compose_perceived_bonds(perceived, explicit, mode, sites)
    expect(out.map((bond) => bond.bond_order)).toStrictEqual(expected)
  })
})
