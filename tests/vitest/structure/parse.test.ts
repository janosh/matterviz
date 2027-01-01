import type { OptimadeStructure } from '#lib/api/optimade.ts'
import { type Matrix3x3, type Vec3, mul_3x3_vec3, transpose_3x3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import type { AnyStructure, Site } from '#lib/structure/index.ts'
import { explicit_only } from '#lib/structure/bonding.ts'
import { get_element_counts } from '#lib/structure/density.ts'
import { structure_json_data } from '#lib/structure/site.ts'
import { structure_to_cif_str } from '#lib/structure/export.ts'
import { order_disordered_structure } from '#lib/structure/order-disorder.ts'
import {
  cif_blocks,
  detect_structure_type,
  optimade_structure_from_raw,
  optimade_to_structure,
  parse_cif,
  parse_phonopy_yaml,
  parse_poscar,
  preview_cif,
  parse_structure_file,
  parse_xyz,
} from '#lib/structure/parse.ts'
import { normalize_fractional_coords } from '#lib/structure/pbc.ts'
import { is_structure_file } from '#lib/structure/format-detect.ts'
import { parse_vasp_header, text_cursor } from '#lib/structure/parsers/vasp-header.ts'
import { ase_json_frame } from '#lib/trajectory/parse/ase-json.ts'
import { EV_PER_A3_TO_GPA } from '#lib/constants.ts'
import {
  complete_lattice_matrix,
  count_elements,
  element_from_candidates,
  LineScanner,
  parse_coordinate,
  parse_float_token,
  split_cif_tokens,
} from '#lib/structure/parsers/shared.ts'
import benzene_mol2 from '#site/molecules/benzene.mol2?raw'
import benzene_sdf from '#site/molecules/benzene.sdf?raw'
import c2ho_scientific_notation_xyz from '#site/molecules/C2HO-scientific-notation.xyz?raw'
import c5_extra_data_xyz from '#site/molecules/C5-extra-data.xyz?raw'
import cyclohexane from '#site/molecules/cyclohexane.xyz?raw'
import ethanol_mol from '#site/molecules/ethanol.mol?raw'
import glycine_pdb from '#site/molecules/glycine.pdb?raw'
import al_fcc_dump from '#site/structures/Al-fcc.dump?raw'
import aviary_CuF3K_triolith from '#site/structures/aviary-CuF3K-triolith.poscar?raw'
import cu_fcc_lmp from '#site/structures/Cu-fcc.lmp?raw'
import nacl_rocksalt_pdb from '#site/structures/NaCl-rocksalt.pdb?raw'
import si_diamond_mmcif from '#site/structures/Si-diamond.mmcif?raw'
import water_dimer_data from '#site/structures/water-dimer.data?raw'
import ba_ti_o3_tetragonal from '#site/structures/BaTiO3-tetragonal.poscar?raw'
import li10gep2s12_cif from '#site/structures/Li10GeP2S12.cif?raw'
import mof_issue_127 from '#site/structures/mof-issue-127.cif?raw'
import na_cl_cubic from '#site/structures/NaCl-cubic.poscar?raw'
import ru_p_complex_cif from '#site/structures/P24Ru4H252C296S24N16.cif?raw'
import pf_sd_1601634_cif from '#site/structures/PF-sd-1601634.cif?raw'
import quartz_cif from '#site/structures/quartz-alpha.cif?raw'
import extended_xyz_quartz from '#site/structures/quartz.extxyz?raw'
import scientific_notation_poscar from '#site/structures/scientific-notation.poscar?raw'
import selective_dynamics from '#site/structures/selective-dynamics.poscar?raw'
import tio2_cif from '#site/structures/TiO2.cif?raw'
import vasp4_format from '#site/structures/vasp4-format.poscar?raw'
import { assert, describe, expect, it, test, vi } from 'vite-plus/test'
import { cubic_matrix, get_dummy_structure, read_maybe_gz } from '../test-fixtures.ts'

const spy_warnings = () => {
  const spy = vi.spyOn(console, `warn`).mockImplementation(() => {})
  return spy
}

const TOL = 8
const expect_vec3_close = (
  actual: readonly number[] | undefined,
  expected: readonly number[],
  tol: number = TOL,
) => expect(actual).toStrictEqual(expected.map((val) => expect.closeTo(val, tol)))
// tol admits the ~1e-16 round-off that cos(90°) leaves in a cart→frac conversion; it is
// many orders below the O(0.1) excursions a missed box-origin shift would produce
function expect_abc_in_unit_cell(site: { abc: number[] } | undefined, tol = 0) {
  for (const coord of site?.abc ?? [NaN]) {
    expect(coord).toBeGreaterThanOrEqual(-tol)
    expect(coord).toBeLessThan(1 + tol)
  }
}
// Verify xyz = transpose(lattice) * abc (i.e. abc and xyz are consistent)
function expect_xyz_matches_abc(
  site: { abc: number[]; xyz: number[] },
  lattice: number[][],
  tol: number = TOL,
) {
  const lattice_T = transpose_3x3(lattice as Matrix3x3)
  expect_vec3_close(mul_3x3_vec3(lattice_T, site.abc as Vec3), site.xyz, tol)
}
// Verify every site's xyz reconstructs from abc via the result's lattice matrix
function expect_sites_reconstruct(
  result: { sites: { abc: number[]; xyz: number[] }[]; lattice?: { matrix: Matrix3x3 } },
  tol = 12,
) {
  const latt_mat = result.lattice?.matrix
  assert(latt_mat, `Lattice matrix is undefined`)
  for (const site of result.sites) expect_xyz_matches_abc(site, latt_mat, tol)
}

// Fixture factories for pymatgen-style JSON structures
const make_json_site = (
  element: string,
  abc: number[],
  overrides: Record<string, unknown> = {},
) => ({
  species: [{ element, occu: 1 }],
  abc,
  xyz: [0, 0, 0],
  label: element,
  properties: {},
  ...overrides,
})
// oxfmt-ignore
const cubic_lattice_json = (len: number) => ({
  matrix: cubic_matrix(len), a: len, b: len, c: len, alpha: 90, beta: 90, gamma: 90, volume: len ** 3,
})
// a (possibly gzipped) fixture file from src/site/structures
const read_fixture = (filename: string) => read_maybe_gz(`./src/site/structures/${filename}`)

describe(`POSCAR Parser`, () => {
  // oxfmt-ignore
  it.each([
    { name: `basic direct coordinates`, content: ba_ti_o3_tetragonal, sites: 5, element: `Ba`, lattice_a: 4.001368 },
    { name: `Cartesian coordinates`, content: na_cl_cubic, sites: 8, element: `Na` },
    { name: `selective dynamics`, content: selective_dynamics, sites: 8, element: `Si` },
    { name: `scientific notation`, content: scientific_notation_poscar, sites: 2, element: `H` },
    { name: `VASP 4 format`, content: vasp4_format, sites: 3, element: `H` },
  ])(`should parse $name`, ({ content, sites, element, lattice_a }) => {
    const result = parse_poscar(content)
    expect(result.sites).toHaveLength(sites)
    expect(result.sites[0].species[0].element).toBe(element)
    if (lattice_a) expect(result.lattice.a).toBeCloseTo(lattice_a, 5)
  })

  // POSCAR body shared by the edge cases below: scale 1.0 and a cubic 3 Å cell
  const cube3 = `1.0\n3.0 0.0 0.0\n0.0 3.0 0.0\n0.0 0.0 3.0`
  type EdgeCase = {
    name: string
    content: string
    expected: { volume?: number; abc?: number[]; elements?: string[] }
    // false: no warning; a RegExp: a warning matching it; absent: unchecked
    warns?: RegExp | false
    // also read the header through CHGCAR's text cursor in lenient mode
    via_chgcar?: true
  }
  // oxfmt-ignore
  it.each<EdgeCase>([
    // negative scale factor is a target volume, not a multiplier
    { name: `negative scale factor`, content: `Test\n-27.0\n3.0 0.0 0.0\n0.0 3.0 0.0\n0.0 0.0 3.0\nH\n1\nDirect\n0.0 0.0 0.0`, expected: { volume: 27.0 } },
    // Negative coordinates are wrapped: -0.2 -> 0.8, -0.3 -> 0.7
    { name: `malformed coordinates`, content: `Test\n${cube3}\nH\n1\nDirect\n0.1-0.2-0.3`, expected: { abc: [0.1, 0.8, 0.7] } },
    { name: `element symbol cleaning`, content: `Test\n${cube3}\nH_pv O/12345abc\n1 1\nDirect\n0.0 0.0 0.0\n0.5 0.5 0.5`, expected: { elements: [`H`, `O`] } },
    // Scientific notation preserved: 1e-3 -2e-3 -3e-3, negative coordinates wrapped
    { name: `sci notation in malformed coords`, content: `Test\n${cube3}\nH\n1\nDirect\n1e-3-2e-3-3e-3`, expected: { abc: [0.001, 0.998, 0.997] } },
    // Fortran exponent on the SCALE line: parseFloat used to stop at the `D` and read 5.0,
    // inflating a 3 Å cube to 30 Å. 0.5 * 6 = 3 per axis, so volume 27.
    { name: `Fortran exponent scale factor`, content: `Test\n5.0D-01\n6.0 0.0 0.0\n0.0 6.0 0.0\n0.0 0.0 6.0\nH\n1\nDirect\n0.0 0.0 0.0`, expected: { volume: 27 } },
    // VASP 4 has no symbol line: placeholders by index (two groups, so H, He tells indexing
    // apart from a blanket "unknown element becomes hydrogen")
    { name: `VASP 4 indexed element fallback`, content: vasp4_format, expected: { elements: [`H`, `H`, `He`] } },
    // ...unless the comment line names one species per count, as VASP's own inputs do
    { name: `VASP 4 species from a formula comment`, content: `SiC\n4.35\n0.5 0.5 0\n0 0.5 0.5\n0.5 0 0.5\n1 1\ndirect\n0 0 0\n0.25 0.25 0.25`, expected: { elements: [`Si`, `C`] }, warns: /from the comment line/ },
    { name: `VASP 4 species among comment words`, content: `fcc Si\n${cube3}\n1\nDirect\n0 0 0`, expected: { elements: [`Si`] }, warns: /from the comment line/ },
    // a formula word plus other words, or a space-group token beside it
    { name: `VASP 4 species from a formula among words`, content: `Fe2O3 relaxed\n${cube3}\n2 3\nDirect\n0 0 0\n0.5 0 0\n0 0.5 0\n0 0 0.5\n0.5 0.5 0`, expected: { elements: [`Fe`, `Fe`, `O`, `O`, `O`] }, warns: /from the comment line/ },
    { name: `VASP 4 species beside a space group`, content: `HfO2 P21/c\n${cube3}\n1 2\nDirect\n0 0 0\n0.5 0 0\n0 0.5 0`, expected: { elements: [`Hf`, `O`, `O`] }, warns: /from the comment line/ },
    { name: `VASP 4 species beside a count`, content: `Si bulk 8 atoms\n${cube3}\n1\nDirect\n0 0 0`, expected: { elements: [`Si`] }, warns: /from the comment line/ },
    // labels after the coordinates (or the selective-dynamics flags), as pymatgen reads them,
    // were ignored for placeholders; they win over the comment line, minus a POTCAR suffix,
    // and a label naming no element (`Fe1`, `Fe2+`) keeps the fallback
    { name: `VASP 4 labels after coordinates`, content: `comment\n${cube3}\n1 2\nDirect\n0 0 0 Fe\n0.5 0.5 0.5 O\n0.25 0.25 0.25 O`, expected: { elements: [`Fe`, `O`, `O`] }, warns: false, via_chgcar: true },
    { name: `VASP 4 label after selective dynamics`, content: `comment\n${cube3}\n1\nSelective dynamics\nDirect\n0 0 0 T T T Fe`, expected: { elements: [`Fe`] }, warns: false, via_chgcar: true },
    { name: `VASP 4 labels over a comment formula`, content: `SiC\n${cube3}\n1 1\nDirect\n0 0 0 Fe\n0.5 0.5 0.5 O`, expected: { elements: [`Fe`, `O`] }, warns: false },
    { name: `VASP 4 POTCAR labels`, content: `comment\n${cube3}\n1 1\nDirect\n0 0 0 Fe_pv\n0.5 0.5 0.5 O`, expected: { elements: [`Fe`, `O`] }, warns: false },
    // T/F flags past the coordinates without a `Selective dynamics` line are no fluorine label
    { name: `VASP 4 flags without a selective dynamics line`, content: `comment\n${cube3}\n1 1\nDirect\n0 0 0 F F T\n0.5 0.5 0.5 F F F`, expected: { elements: [`H`, `He`] }, warns: /falling back to/, via_chgcar: true },
    { name: `VASP 4 numbered label`, content: `comment\n${cube3}\n1\nDirect\n0 0 0 Fe1`, expected: { elements: [`H`] }, warns: /falling back to/ },
    // labels only when every block resolves to one species: an unlabelled block, a zero count
    // (no first line to read) or a block whose last line names another species falls back
    { name: `VASP 4 partially labelled blocks`, content: `comment\n${cube3}\n1 1\nDirect\n0 0 0 Fe\n0.5 0.5 0.5`, expected: { elements: [`H`, `He`] }, warns: /falling back to/, via_chgcar: true },
    { name: `VASP 4 labels with a zero count`, content: `comment\n${cube3}\n1 0 1\nDirect\n0 0 0 Fe\n0.5 0.5 0.5 Fe`, expected: { elements: [`H`, `Li`] }, warns: /falling back to/ },
    { name: `VASP 4 block with mixed labels`, content: `comment\n${cube3}\n2\nDirect\n0 0 0 Fe\n0.5 0.5 0.5 O`, expected: { elements: [`H`, `H`] }, warns: /falling back to/, via_chgcar: true },
    // a lone symbol that is also an English word is a title, not a species: placeholders stay
    ...[`No title`, `I made this`, `As relaxed`, `Be careful`, `In this file`, `He said so`].map((comment) => (
      { name: `VASP 4 comment "${comment}"`, content: `${comment}\n${cube3}\n1\nDirect\n0 0 0`, expected: { elements: [`H`] } }
    )),
    // `POSCAR` spells P, O, S, C, Ar: five symbols for one count is no species list
    { name: `VASP 4 comment spelling elements`, content: `POSCAR\n${cube3}\n2\nDirect\n0 0 0\n0.5 0.5 0.5`, expected: { elements: [`H`, `H`] } },
    // `!` comments after the counts, as on the scale and lattice lines
    { name: `comments on header lines`, content: `O atom in a box\n1.0 ! scale\n8 0 0 ! a\n0 8 0\n0 0 8\n1 ! number of atoms\ncart ! positions\n0 0 0`, expected: { elements: [`O`], volume: 512 } },
    { name: `comment after VASP 5 symbols and counts`, content: `Test\n${cube3}\nSi O # species\n1 2 # counts\nDirect\n0 0 0\n0.5 0 0\n0 0.5 0`, expected: { elements: [`Si`, `O`, `O`] } },
    // VASP reads only the first 3 numbers of a lattice line, so a trailing comment is ignored
    { name: `lattice lines with trailing comments`, content: `Test\n1.0\n3.0 0.0 0.0 ! a\n0.0 3.0 0.0 ! b\n0.0 0.0 3.0 ! c\nH\n1\nDirect\n0.0 0.0 0.0`, expected: { volume: 27 } },
  ])(`should handle $name`, ({ content, expected, warns, via_chgcar }) => {
    const warn = spy_warnings()
    const result = parse_poscar(content)
    if (expected.volume) expect(result.lattice.volume).toBeCloseTo(expected.volume, 1)
    if (expected.abc) expect(result.sites[0].abc).toStrictEqual(expected.abc)
    if (expected.elements) {
      expect(result.sites.map((site) => site.species[0].element)).toStrictEqual(expected.elements)
    }
    if (warns === false) expect(warn).not.toHaveBeenCalled()
    else if (warns) expect(warn).toHaveBeenCalledWith(expect.stringMatching(warns))
    if (via_chgcar) {
      const parsed = parse_vasp_header(text_cursor(content), { format: `CHGCAR`, coord_mode: `lenient` })
      assert(parsed.ok, `CHGCAR header failed`)
      expect(parsed.header.elements).toStrictEqual([...new Set(expected.elements)])
    }
  })

  // Cartesian xyz is recomputed from wrapped abc; a blank comment line and per-axis scale
  // line are valid headers, and like VASP a blank coordinate-mode line means Direct
  const scale3 = `Test\n2 1 3\n1 0 0\n0 1 0\n0 0 1\nH\n1\n`
  const cubic5 = `5 0 0\n0 5 0\n0 0 5`
  test.each([
    // [content, element, lattice_abc, site_abc, site_xyz]
    [`Test\n1.0\n${cubic5}\nH\n1\nCartesian\n-1 0 0`, `H`, [5, 5, 5], [0.8, 0, 0], [4, 0, 0]],
    [`Test\n2\n${cubic5}\nH\n1\nCartesian\n6 0 0`, `H`, [10, 10, 10], [0.2, 0, 0], [2, 0, 0]],
    [`\n1.0\n${cubic5}\nSi\n1\nDirect\n0 0 0`, `Si`, [5, 5, 5], [0, 0, 0], [0, 0, 0]],
    [`${scale3}Direct\n0.5 0.5 0.5`, `H`, [2, 1, 3], [0.5, 0.5, 0.5], [1, 0.5, 1.5]],
    [`${scale3}Cartesian\n0.5 0.5 0.5`, `H`, [2, 1, 3], [0.5, 0.5, 0.5], [1, 0.5, 1.5]],
    [`${scale3}\n0.5 0.5 0.5`, `H`, [2, 1, 3], [0.5, 0.5, 0.5], [1, 0.5, 1.5]],
  ])(`should handle POSCAR edge case %#`, (content, element, lattice_abc, abc, xyz) => {
    const result = parse_poscar(content)
    expect(result.sites[0].species[0].element).toBe(element)
    expect([result.lattice.a, result.lattice.b, result.lattice.c]).toStrictEqual(lattice_abc)
    abc.forEach((val, idx) => expect(result.sites[0].abc[idx]).toBeCloseTo(val, TOL))
    xyz.forEach((val, idx) => expect(result.sites[0].xyz[idx]).toBeCloseTo(val, TOL))
  })

  // VASP reads only the first letter of the `Selective dynamics` line and the T/F flags
  // case-insensitively, so files written that way must not lose their constraints
  // oxfmt-ignore
  test.each([
    [`Selective dynamics`, `T T F`, [true, true, false]], [`Sel. dyn.`, `t f t`, [true, false, true]],
    [`selective`, `.TRUE. .FALSE. .TRUE.`, [true, false, true]],
  ])(`reads selective dynamics from '%s' with flags '%s'`, (sel_line, flags, expected) => {
    const result = parse_poscar(
      `Test\n1.0\n${cubic5}\nSi\n1\n${sel_line}\nDirect\n0 0 0 ${flags}`,
    )

    expect(result.sites[0].properties.selective_dynamics).toStrictEqual(expected)
  })

  it(`keeps singular Cartesian POSCAR fractional coordinates finite`, () => {
    // second lattice vector is all-zero, so the matrix cannot be inverted
    const result = parse_poscar(
      `Test\n1.0\n5.0 0.0 0.0\n0.0 0.0 0.0\n0.0 0.0 5.0\nH\n1\nCartesian\n1.0 1.0 1.0`,
    )

    expect_abc_in_unit_cell(result.sites[0])
    expect(result.sites[0].abc.every(Number.isFinite)).toBe(true)
  })

  it(`should keep all fractional coordinates within unit cell for aviary-CuF3K-triolith.poscar`, () => {
    const result = parse_poscar(aviary_CuF3K_triolith)
    assert(`lattice` in result, `Failed to parse aviary-CuF3K-triolith.poscar`)
    expect(result.sites).toHaveLength(10) // 2 Zr + 2 Zn + 6 N atoms
    const elements = [0, 2, 4].map((idx) => result.sites[idx].species[0].element)
    expect(elements).toStrictEqual([`Zr`, `Zn`, `N`])
    // First N atom's original z=1.00000000 must wrap to exactly 0
    expect(result.sites[4].abc[2]).toBe(0)
    const { a: lattice_a, b: lattice_b, c: lattice_c, matrix } = result.lattice
    for (const site of result.sites) {
      expect_abc_in_unit_cell(site)
      expect_xyz_matches_abc(site, matrix, 10)
      // xyz must stay within the cell bounds (small tolerance for wrapping)
      ;[lattice_a, lattice_b, lattice_c].forEach((len, axis) => {
        expect(site.xyz[axis]).toBeGreaterThanOrEqual(-0.1)
        expect(site.xyz[axis]).toBeLessThan(len + 0.1)
      })
    }
  })
})

describe(`XYZ Parser`, () => {
  // Single-atom extended-XYZ frame: one H at Cartesian `xyz` inside `lattice`
  const xyz_frame = (lattice: readonly number[][], xyz: readonly number[]) =>
    `1\nLattice="${lattice.flat().join(` `)}"\nH ${xyz.join(` `)}\n`

  // oxfmt-ignore
  it.each([
    { name: `basic format`, content: cyclohexane, sites: 18, element: `C` },
    { name: `extended with lattice`, content: extended_xyz_quartz, sites: 6, element: `Si`, lattice_a: 4.916 },
    { name: `with extra data`, content: c5_extra_data_xyz, sites: 5, element: `C` },
  ])(`should parse $name`, ({ content, sites, element, lattice_a }) => {
    const result = parse_xyz(content)
    expect(result.sites).toHaveLength(sites)
    expect(result.sites[0].species[0].element).toBe(element)
    if (!lattice_a) {
      expect(`lattice` in result).toBe(false)
      return
    }
    assert(`lattice` in result)
    expect(result.lattice.a).toBeCloseTo(lattice_a)
    // extended XYZ carries Cartesian coords, so every site's xyz must reconstruct
    // exactly from the abc the parser wrapped into [0, 1)
    for (const site of result.sites) expect_abc_in_unit_cell(site)
    expect_sites_reconstruct(result)
  })

  it(`should handle scientific notation variants`, () => {
    const result = parse_xyz(c2ho_scientific_notation_xyz)
    expect(result.sites[0].xyz[2]).toBeCloseTo(-7.22293142224e-6)
    expect(result.sites[2].xyz[2]).toBeCloseTo(0.00567890123456)
    expect(result.sites[3].xyz[0]).toBeCloseTo(-0.4440892098501)
  })

  // oxfmt-ignore
  it.each([
    [`orthorhombic`, [[5, 0, 0], [0, 6, 0], [0, 0, 7]]],
    [`hexagonal`, [[4.5, 0, 0], [4.5 / 2, (4.5 * Math.sqrt(3)) / 2, 0], [0, 0, 5.2]]],
    [`monoclinic`, [[5, 0, 0], [0.8, 4.7, 0], [0, 0.7, 6.2]]],
    [`triclinic`, [[5.0, 0.0, 0.0], [2.5, 4.33, 0.0], [1.0, 1.0, 4.0]]],
  ])(`handles non-orthogonal lattices (%s) with wrapping and reconstruction`, (_name, latt) => {
    const lattice = latt as Matrix3x3
    // fractional points including negatives and >1 to test wrapping
    for (const abc of [[-0.1, 0.2, 0.3], [0.4, 1.2, 0.6], [0.7, 0.8, -0.9]]) {
      const xyz = mul_3x3_vec3(transpose_3x3(lattice), abc as Vec3)
      const result = parse_xyz(xyz_frame(lattice, xyz))
      assert(`lattice` in result, `Failed to parse parametric lattice`)
      expect_abc_in_unit_cell(result.sites[0])
      expect_xyz_matches_abc(result.sites[0], result.lattice.matrix)
    }
  })

  // The last COMPLETE frame is parsed: a frame the writer was still appending (fewer atom
  // lines than its count) is dropped with a warning (a file with none is an error, see below)
  it.each([
    [`2\nframe-1\nH 0 0 0\nH 0 0 1\n1\nframe-2\nHe 1 2 3\n`, 1, `He`, [1, 2, 3]],
    [`2\nframe-1\nH 0 0 0\nH 0 0 1\n3\nframe-2\nHe 1 2 3\nHe 4 5 6\n`, 2, `H`, [0, 0, 0]],
  ])(`selects the last complete XYZ frame %#`, (content, n_sites, element, xyz) => {
    const result = parse_xyz(content)
    expect(result.sites).toHaveLength(n_sites)
    expect(result.sites[0].species[0].element).toBe(element)
    expect(result.sites[0].xyz).toStrictEqual(xyz)
  })

  it(`selects last frame lattice when lattices differ`, () => {
    const content = `1\nLattice="1 0 0 0 1 0 0 0 1"\nH 0 0 0\n1\nLattice="2 0 0 0 2 0 0 0 2"\nH 1 1 1`
    const result = parse_xyz(content)
    assert(`lattice` in result, `Failed to parse multi-frame with lattices`)
    expect_vec3_close([result.lattice.a, result.lattice.b, result.lattice.c], [2, 2, 2], 12)
    // abc should be 0.5 after wrapping from xyz [1,1,1] in a=2 cell
    expect_abc_in_unit_cell(result.sites[0])
    expect_xyz_matches_abc(result.sites[0], result.lattice.matrix)
  })

  // the last frame's stated comment keys land in properties (see the ASE JSON parity test)
  it(`keeps the last frame's energy, stress and info keys as properties`, () => {
    const header = `Lattice="2 0 0 0 2 0 0 0 2" Properties=species:S:1:pos:R:3:forces:R:3`
    const content = `1\n${header} energy=-1\nH 0 0 0 0 0 0\n1\n${header} energy=-1.5 config_type=bulk stress="0.01 0 0 0 0.02 0 0 0 0.03"\nH 0.5 0 0 0.3 0.4 0\n`
    expect(parse_xyz(content).properties).toStrictEqual({
      energy: -1.5,
      config_type: `bulk`,
      stress: expect.any(Array),
      pressure: expect.closeTo((-0.06 / 3) * EV_PER_A3_TO_GPA, 12),
    })
    expect(parse_xyz(`1\nplain\nH 0 0 0\n`).properties).toStrictEqual({})
  })

  // As in the trajectory reader: symbols are case-normalised, unknown ones (ASE's `X`) are
  // skipped with a warning, and a frame with no recognised atom is an error
  it(`case-normalises symbols and skips atoms with unknown ones`, () => {
    const result = parse_xyz(`3\nTest\nXx 0 0 0\nFE 1 1 1\nX 2 2 2\n`)
    expect(result.sites.map((site) => site.species[0].element)).toStrictEqual([`Fe`])
    // the last of two frames is read, and the error names it 1-based
    expect(() => parse_xyz(`1\nfirst\nH 0 0 0\n1\nsecond\nXx 0 0 0\n`)).toThrow(
      `XYZ frame 2 (line 4) has no atom with a recognised element symbol`,
    )
  })

  // ASE writes a bounding Lattice for isolated molecules marked pbc="F F F" (in any of its
  // quoting styles), which must not be folded into the cell; no pbc at all is fully periodic
  const no_pbc = [false, false, false]
  // oxfmt-ignore
  it.each<[string, boolean[], string?]>([
    [`pbc="F F F"`, no_pbc], [`pbc="FFF"`, no_pbc], [`pbc=F`, no_pbc],
    [`pbc="T T F"`, [true, true, false]], [``, [true, true, true]],
    // ASE's bracketed pbc and braced Lattice: the one wrapped z, the other lost the cell
    [`pbc=[T, T, F]`, [true, true, false]],
    [`pbc="T T T"`, [true, true, true], `Lattice={5 0 0 0 5 0 0 0 5}`],
  ])(`honors '%s' from the comment line`, (pbc_field, expected, lattice = `Lattice="5 0 0 0 5 0 0 0 5"`) => {
    const content = `1\n${lattice} ${pbc_field}\nH 6.0 6.0 6.0\n`
    const result = parse_xyz(content)
    assert(`lattice` in result, `Failed to parse pbc-annotated XYZ`)
    expect(result.lattice.pbc).toStrictEqual(expected)
    // aperiodic axes keep the atom where the file put it instead of wrapping it to 1.0
    for (const [axis, periodic] of expected.entries()) {
      if (periodic) expect(result.sites[0].abc[axis]).toBeCloseTo(0.2, 12)
      else expect(result.sites[0].abc[axis]).toBeCloseTo(1.2, 12)
    }
    expect_xyz_matches_abc(result.sites[0], result.lattice.matrix)
    if (expected.every((periodic) => !periodic)) {
      const read_sites = vi.fn(() => result.sites)
      const non_periodic = {
        ...result,
        get sites() {
          return read_sites()
        },
      }
      expect(normalize_fractional_coords(non_periodic)).toBe(non_periodic)
      expect(read_sites).not.toHaveBeenCalled()
    }
  })

  // ASE writes 2D sheets without vacuum with c = 0, a singular cell (1D chains: two zeros)
  test(`completes the zero vectors of a 2D sheet and a 1D chain`, () => {
    const graphene = `2
Lattice="2.46 0.0 0.0 -1.23 2.130422493309719 0.0 0.0 0.0 0.0" Properties=species:S:1:pos:R:3 pbc="T T F"
C 0.0 1.4202816622064793 0.0
C 1.23 0.7101408311032397 0.0`
    const sheet = parse_structure_file(graphene, `graphene.extxyz`)
    assert(`lattice` in sheet, `extxyz with Lattice should parse as a crystal`)
    expect(sheet.lattice.matrix[2]).toStrictEqual([0, 0, 1])
    const abcs = sheet.sites.map(({ abc }) => abc.map((coord) => Number(coord.toFixed(6))))
    // oxfmt-ignore
    expect(abcs).toStrictEqual([[0.333333, 0.666667, 0], [0.666667, 0.333333, 0]])
    // A chain keeps its axis and gains an orthonormal right-handed pair (both seed branches)
    // oxfmt-ignore
    for (const [axis, vec] of [[0, [3, 0, 0]], [1, [1, 2, 2]]] as const) {
      const chain: Matrix3x3 = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
      chain[axis] = [...vec]
      const completed = complete_lattice_matrix(chain)
      expect(completed[axis]).toStrictEqual(vec)
      expect(math.det_3x3(completed)).toBeCloseTo(3, 14)
      const gram = math.dot(completed, transpose_3x3(completed))
      for (const [row, gram_row] of gram.entries())
        for (const [col, value] of gram_row.entries())
          expect(value).toBeCloseTo(row !== col ? 0 : row === axis ? 9 : 1, 14)
    }
  })

  test(`wrapping sites keeps explicit bond lengths via cell_shift`, () => {
    const pdb = [
      `CRYST1   10.000   10.000   10.000  90.00  90.00  90.00 P 1           1`,
      `HETATM    1  C1  LIG A   1      -0.700   5.000   5.000  1.00  0.00           C`,
      `HETATM    2  C2  LIG A   1       0.700   5.000   5.000  1.00  0.00           C`,
      `CONECT    1    2`,
      `END`,
    ].join(`\n`)
    const wrapped = normalize_fractional_coords(parse_structure_file(pdb, `lig.pdb`))
    assert(`lattice` in wrapped, `PDB with CRYST1 should parse as a crystal`)
    expect(wrapped.sites.map(({ xyz }) => Number(xyz[0].toFixed(6)))).toStrictEqual([9.3, 0.7])
    const [bond] = wrapped.properties?.bonds ?? []
    expect(bond).toStrictEqual({
      site_idx_1: 0,
      site_idx_2: 1,
      order: 1,
      cell_shift: [1, 0, 0],
    })
    const to_cart = math.create_frac_to_cart(wrapped.lattice.matrix)
    const end = to_cart(math.add<Vec3>(wrapped.sites[1].abc, bond.cell_shift ?? [0, 0, 0]))
    expect(math.euclidean_dist(wrapped.sites[0].xyz, end)).toBeCloseTo(1.4, 12)
  })

  // The old parser hardcoded species at column 0 and positions at 1-3, so any file whose
  // Properties declared a different layout was mis-read as coordinates without a word.
  it(`reads species and positions from their declared columns`, () => {
    const content = `2\nProperties=id:I:1:species:S:1:pos:R:3\n7 Si 1.0 2.0 3.0\n8 O 4.0 5.0 6.0\n`
    const result = parse_xyz(content)
    expect(result.sites.map((site) => site.species[0].element)).toStrictEqual([`Si`, `O`])
    expect(result.sites[0].xyz).toStrictEqual([1, 2, 3])
    expect(result.sites[1].xyz).toStrictEqual([4, 5, 6])
  })

  it.each([
    [
      `selective_dynamics:L:3`,
      `T F T`,
      { selective_dynamics: [true, false, true], constraint_basis: `cartesian` },
    ],
    [
      `move_mask:L:1`,
      `F`,
      { selective_dynamics: [false, false, false], constraint_basis: `cartesian` },
    ],
    [`forces:R:3`, `-0.1 0.2 0.3`, { force: [-0.1, 0.2, 0.3] }],
    [``, ``, {}], // no extra columns declared
  ])(`carries extra column '%s' onto site properties`, (declaration, tokens, expected) => {
    const properties = declaration ? `:${declaration}` : ``
    const content = `1\nProperties=species:S:1:pos:R:3${properties}\nSi 0 0 0 ${tokens}\n`
    expect(parse_xyz(content).sites[0].properties).toStrictEqual(expected)
  })

  // A declared-but-unreadable cell is corrupt input; degrading to "molecule" would render a
  // crystal wrong without complaint.
  it.each([`Lattice="Infinity 0 0 0 1 0 0 0 1"`, `Lattice="1 0 0 0 1 0"`, `Lattice=""`])(
    `rejects a malformed %s`,
    (lattice_field) => {
      expect(() => parse_xyz(`1\n${lattice_field}\nH 0 0 0\n`)).toThrow(
        `Invalid EXTXYZ Lattice`,
      )
    },
  )

  // Fortran `D` and Mathematica `*^` exponents both mean e0 in extended-XYZ Lattice strings.
  // Padding inside the quotes splits into empty tokens that would push the count past 9.
  it.each([
    `4.0 0.0 0.0 0.0 4.0 0.0 0.0 0.0 4.0`,
    `4.0D0 0.0D0 0.0D0 0.0D0 4.0D0 0.0D0 0.0D0 0.0D0 4.0D0`,
    `4.0*^0 0.0*^0 0.0*^0 0.0*^0 4.0*^0 0.0*^0 0.0*^0 0.0*^0 4.0*^0`,
    ` \t4 0 0 0 4 0 0 0 4 `,
  ])(`parses an extended XYZ Lattice value %#`, (latt) => {
    const result = parse_xyz(`1\nLattice="${latt}"\nH 1 1 1\n`)
    assert(`lattice` in result, `Failed to parse scientific notation lattice`)
    expect(result.lattice.a).toBeCloseTo(4, 12)
    expect_abc_in_unit_cell(result.sites[0])
    expect_xyz_matches_abc(result.sites[0], result.lattice.matrix)
  })

  // oxfmt-ignore
  it.each([
    // second lattice vector duplicates the first, so the matrix is singular. The atom sits
    // at transpose(lattice) * [1/3, 2/3, 0.5], a point the fallback must still map into [0,1)
    [`duplicate lattice vector`, [[5, 0, 0], [5, 0, 0], [0, 0, 7]], [5, 0, 3.5]],
    // all-zero second vector, with the atom off the degenerate cell's span
    [`zero lattice vector`, [[5, 0, 0], [0, 0, 0], [0, 0, 5]], [1, 1, 1]],
  ])(`keeps abc finite and wrapped for a singular %s`, (_name, lattice, xyz) => {
    const result = parse_xyz(xyz_frame(lattice, xyz))
    expect_abc_in_unit_cell(result.sites[0])
    expect(result.sites[0].abc.every(Number.isFinite)).toBe(true)
  })
})

describe(`Auto-detection & Error Handling`, () => {
  // oxfmt-ignore
  it.each([
    { name: `XYZ by extension`, content: cyclohexane, filename: `test.xyz`, sites: 18 },
    { name: `POSCAR by filename`, content: vasp4_format, filename: `POSCAR`, sites: 3 },
    { name: `XYZ by content`, content: cyclohexane, sites: 18 },
    { name: `POSCAR by content`, content: ba_ti_o3_tetragonal, sites: 5 },
    { name: `POSCAR by content with per-axis scale factors`, content: `Test\n1.1 1.1 1.2\n5 0 0\n0 5 0\n0 0 5\nH O\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5`, sites: 2 },
    { name: `Tinker-style XYZ with title after atom count`, content: `2 water fragment\ncomment\nO 0.0 0.0 0.0\nH 0.0 0.0 1.0`, sites: 2 },
    // a UTF-8 byte order mark (Notepad, Python's utf-8 codec) is not part of the content
    { name: `JSON with a byte order mark`, content: `\uFEFF{"sites": [{"species": ["Fe"], "xyz": [0, 0, 0]}]}`, sites: 1 },
  ])(`should detect $name`, ({ content, filename, sites }) => {
    const result = parse_structure_file(content, filename)
    expect(result.sites).toHaveLength(sites)
  })

  // a BOM before a first-line record hid the PDB's CRYST1 cell: the crystal read as a molecule
  it(`keeps a PDB cell whose CRYST1 record follows a byte order mark`, () => {
    const pdb = nacl_rocksalt_pdb.slice(nacl_rocksalt_pdb.indexOf(`CRYST1`))
    expect(parse_structure_file(`\uFEFF${pdb}`, `NaCl.pdb`)).toHaveProperty(`lattice`)
    expect(detect_structure_type(`NaCl.pdb`, `\uFEFF${pdb}`)).toBe(`crystal`)
  })

  it(`should not misread a blank POSCAR element line as VASP 4 zero counts`, () => {
    // A blank line 6 must not become atom_counts=[0] via Number(``) === 0; it names no
    // species, so they are VASP 4 placeholders rather than one invalid empty symbol
    const warn = spy_warnings()
    const result = parse_poscar(`Test\n1.0\n5 0 0\n0 5 0\n0 0 5\n\n1\nDirect\n0 0 0`)
    expect(result.sites).toHaveLength(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`no element symbols`))
  })

  it(`should handle non-orthogonal lattices with matrix inversion`, () => {
    // Test triclinic lattice (non-orthogonal) - this would fail with simple division method
    const triclinic_poscar = `Triclinic test\n1.0\n5.0 0.0 0.0\n2.5 4.33 0.0\n1.0 1.0 4.0\nC N\n1 1\nCartesian\n1.0 1.0 1.0\n3.5 2.5 2.0`
    const triclinic_xyz = `2\nLattice="5.0 0.0 0.0 2.5 4.33 0.0 1.0 1.0 4.0"\nC 1.0 1.0 1.0\nN 3.5 2.5 2.0`
    const poscar_result = parse_poscar(triclinic_poscar)
    const xyz_result = parse_xyz(triclinic_xyz)
    expect([poscar_result.sites.length, xyz_result.sites.length]).toStrictEqual([2, 2])
    // Both parsers should give identical fractional coordinates for same input,
    // and each parser's xyz coordinates must reconstruct exactly from abc
    for (const [idx, site] of poscar_result.sites.entries())
      expect_vec3_close(site.abc, xyz_result.sites[idx].abc, 10)
    for (const result of [poscar_result, xyz_result]) expect_sites_reconstruct(result)
  })

  // oxfmt-ignore
  it.each([
    // Parser-specific errors
    { parser: parse_poscar, content: `Too short`, error: `POSCAR file too short` },
    // negative scale = target volume; singular (zero-volume) lattice -> infinite scale factor
    { parser: parse_poscar, content: `Test\n-27.0\n3 0 0\n3 0 0\n0 0 3\nH\n1\nDirect\n0 0 0`, error: `requires a non-singular lattice` },
    { parser: parse_xyz, content: ``, error: `XYZ file has no complete frame` },
    { parser: parse_poscar, content: `Test\n1.0\n3.0 0.0 0.0\n0.0 3.0 0.0\n0.0 0.0 3.0\nTi\n1\nSelective dynamics`, error: `ends after the selective dynamics line` },
    { parser: parse_poscar, content: `Test\n1.0\n3.0 0.0 0.0\n0.0 3.0 0.0\n0.0 0.0 3.0\nTi\n2\nDirect\n0.0 0.0 0.0`, error: `Not enough coordinate lines` },
    // VASP 4 count-only headers must reject malformed counts for non-strict callers too
    { parser: parse_poscar, content: `Test\n1.0\n3.0 0.0 0.0\n0.0 3.0 0.0\n0.0 0.0 3.0\n1.5\nDirect\n0.0 0.0 0.0`, error: `invalid atom counts` },
    { parser: parse_poscar, content: `Test\n1.0\n3.0 0.0 0.0\n0.0 3.0 0.0\n0.0 0.0 3.0\n-1\nDirect\n0.0 0.0 0.0`, error: `invalid atom counts` },
    // the error names the torn frame rather than returning a silently empty structure
    { parser: parse_xyz, content: `3\nonly\nHe 1 2 3\nHe 4 5 6\n`, error: /no complete frame \(Dropping truncated final XYZ frame 1\b/ },
    { parser: parse_xyz, content: `2\nTest\nC 0.0 0.0\nH 1.0 0.0 0.0`, error: `3 columns, expected at least 4` },
    { parser: parse_xyz, content: `invalid\nTest\nC 0.0 0.0 0.0`, error: `XYZ file has no complete frame` },
    { parser: parse_xyz, content: `1\nTest\nC Infinity 0.0 0.0`, error: `Non-finite XYZ coordinates` },
    { parser: parse_poscar, content: `Test\n1.0\n3.0 0.0 0.0\n0.0 3.0 0.0\n0.0 0.0 3.0\nTi\n1\nDirect\ninvalid 0.0 0.0`, error: `Invalid coordinate value: 'invalid'` },
    { parser: parse_xyz, content: `1\nTest\nC invalid 0.0 0.0`, error: `non-numeric coordinates` },
    { parser: parse_poscar, content: `Test\n1.0\n1.0 0.0 0.0\n0.0 1.0 0.0\n0.0 0.0 1.0\nH\n1\nFoo\n0.0 0.0 0.0`, error: `Unknown coordinate mode in POSCAR` },
    // non-finite lattice vector, then non-finite site coordinate
    { parser: parse_poscar, content: `Test\n1.0\n5.0 0.0 0.0\n0.0 Infinity 0.0\n0.0 0.0 5.0\nH\n1\nDirect\n0.0 0.0 0.0`, error: `Invalid coordinate value: 'Infinity'` },
    { parser: parse_poscar, content: `Test\n1.0\n5.0 0.0 0.0\n0.0 5.0 0.0\n0.0 0.0 5.0\nH\n1\nDirect\n0.0 Infinity 0.0`, error: `Invalid coordinate value: 'Infinity'` },
    // lattice vectors with too few, then too many coordinates
    { parser: parse_poscar, content: `Test\n1.0\n3.0 0.0\n0.0 3.0 0.0\n0.0 0.0 3.0\nH\n1\nDirect\n0.0 0.0 0.0`, error: `Invalid lattice vector on line 3: expected 3 coordinates, got 2` },
    { parser: parse_poscar, content: `Test\n1.0\n3.0 0.0 0.0\n0.0 3.0 0.0 5.0\n0.0 0.0 3.0\nH\n1\nDirect\n0.0 0.0 0.0`, error: `Invalid lattice vector on line 4: expected 3 coordinates, got 4` },
    // An unknown symbol used to be drawn as H, He, … by position: a wrong but plausible cell
    { parser: parse_poscar, content: `Test\n1.0\n5 0 0\n0 5 0\n0 0 5\nFe Xx\n1 1\nDirect\n0 0 0\n0.5 0.5 0.5`, error: `Invalid element symbol in POSCAR: Xx` },
    // Auto-detection errors
    { parser: parse_structure_file, content: `not a structure file`, error: `Unable to determine file format` },
    { parser: parse_structure_file, content: `2\nTest\n123 0.0 0.0 0.0\n456 1.0 1.0 1.0`, error: `Unable to determine file format` },
    { parser: parse_structure_file, content: `2\nTest\nC abc def ghi\nH 1.0 1.0 1.0`, error: `Unable to determine file format` },
  ])(`rejects invalid input through %o`, ({ parser, content, error }) => {
    expect(() => parser(content)).toThrow(error)
  })
})

// `_cell_*` tags for a cell with edges a, b, c (Å) and angles (°); cubic unless told otherwise
const cif_cell = (
  value_a: number | string,
  value_b = value_a,
  value_c = value_a,
  angles = [90, 90, 90],
): string =>
  [
    ...[value_a, value_b, value_c].map((len, idx) => `_cell_length_${`abc`[idx]}  ${len}`),
    ...angles.map((ang, idx) => `_cell_angle_${[`alpha`, `beta`, `gamma`][idx]}  ${ang}`),
  ].join(`\n`)
// `loop_` header of the given _atom_site_ columns
const atom_site_loop = (...columns: string[]): string =>
  [`loop_`, ...columns.map((column) => `_atom_site_${column}`)].join(`\n`)
// a symop loop listing quoted `ops` under `tag`
const symop_rows = (ops: string[], tag = `_symmetry_equiv_pos_as_xyz`): string =>
  [`loop_`, tag, ...ops.map((op) => `'${op}'`)].join(`\n`)
// Cubic 5 Å cell plus the standard label/symbol/fract_x/y/z atom-site loop header
const cell5 = cif_cell(`5.000`)
const fract_xyz = [`fract_x`, `fract_y`, `fract_z`]
const site_loop = atom_site_loop(`label`, `type_symbol`, ...fract_xyz)
// same loop without _atom_site_type_symbol, so the element has to come from the label
const label_loop = atom_site_loop(`label`, ...fract_xyz, `occupancy`)

// `_cell.*` tags for a cubic mmCIF cell of edge `len` Å
const mmcif_cell_tags = (len: number): string =>
  [
    ...[`a`, `b`, `c`].map((axis) => `_cell.length_${axis} ${len}`),
    ...[`alpha`, `beta`, `gamma`].map((angle) => `_cell.angle_${angle} 90.0`),
  ].join(`\n`)
// Cubic mmCIF cell of edge `len` whose atom-site loop uses the given coordinate kind
const mmcif_cell = (len: number, coord: `Cartn` | `fract`, rows: string[]) =>
  `data_x\n${mmcif_cell_tags(len)}\nloop_\n_atom_site.type_symbol\n_atom_site.${coord}_x\n_atom_site.${coord}_y\n_atom_site.${coord}_z\n${rows.join(
    `\n`,
  )}`

// Fractional coords rounded to 6 dp, the precision apply_symmetry_ops deduplicates on
const rounded_abc = (sites: { abc: number[] }[]): number[][] =>
  sites.map((site) => site.abc.map((coord) => Math.round(coord * 1e6) / 1e6))

// Exact composition of a parsed structure as element -> site count
const element_counts = (result: { sites: { species: { element: string }[] }[] }) =>
  count_elements(result.sites.map(({ species }) => species[0].element))

describe(`CIF Parser`, () => {
  // oxfmt-ignore
  it.each([
    { name: `quartz (hexagonal)`, cif: quartz_cif, expected_lattice: { a: 4.9137, b: 4.9137, c: 5.4047, alpha: 90, beta: 90, gamma: 120 },
      expected_sites: [
        [`Si`, [0.5303, 0, 1/3]], [`Si`, [0, 0.5303, 2/3]], [`Si`, [0.4697, 0.4697, 0]],
        [`O`, [0.5867, 0.7328, 0.2145333333333333]], [`O`, [0.2672, 0.8539, 0.5478666666666667]],
        [`O`, [0.7328, 0.5867, 0.7854666666666666]], [`O`, [0.1461, 0.4133, 0.8812]],
        [`O`, [0.4133, 0.1461, 0.1188]], [`O`, [0.8539, 0.2672, 0.4521333333333333]],
      ] },
    { name: `monoclinic (β ≠ 90°)`, expected_lattice: { beta: 95 },
      cif: `data_monoclinic_test\n${cif_cell(10, 5, 8, [90, 95, 90])}\n${site_loop}\n_atom_site_occupancy\nRu1  Ru  0.000  0.000  0.000  1.000\nP1   P   0.250  0.250  0.250  1.000\nS1   S   0.500  0.500  0.500  1.000`,
      expected_sites: [[`Ru`, [0, 0, 0]], [`P`, [0.25, 0.25, 0.25]], [`S`, [0.5, 0.5, 0.5]]] },
  ])(`should parse CIF format correctly: $name`, ({ cif, expected_lattice, expected_sites }) => {
    const warn_spy = spy_warnings()
    const result = parse_cif(cif)
    expect(warn_spy).not.toHaveBeenCalled()
    for (const [param, expected_val] of Object.entries(expected_lattice)) {
      expect(result.lattice[param as `a`], param).toBeCloseTo(expected_val, 6)
    }
    const to_12dp = (abc: number[]) => abc.map((coord) => expect.closeTo(coord, 12))
    expect(result.sites.map(({ species, abc }) => [species, abc])).toStrictEqual(
      expected_sites.map(([element, abc]) => [[{ element, occu: 1 }], to_12dp(abc as number[])]),
    )
    expect_sites_reconstruct(result)
  })

  const no_ops = quartz_cif.replace(/loop_\n_space_group_symop_operation_xyz[^]*?\n\n/, ``)
  const formula_only = no_ops.replace(/loop_\n_atom_type_symbol[^]*?\n\n/, ``)
  const no_counts = formula_only.replace(/_cell_formula_units_Z.*\n/, ``)
  test.each([
    [`atom counts`, no_ops.replace(/_chemical_formula_sum.*\n/, ``)],
    [
      `formula and Z`,
      formula_only.replaceAll(/_space_group_(?:IT_number|name_Hall).*\n/g, ``),
    ],
    [`Hall symbol`, no_ops.replaceAll(/_space_group_(?:IT_number|name_H-M_alt).*\n/g, ``)],
  ])(`infers the verified quartz cell from %s`, (_desc, cif) => {
    const inferred = parse_cif(cif)
    expect(inferred.properties?.cif_symmetry).toMatchObject({
      mode: `inferred`,
      settings: [{ hall_number: 441 }],
    })
    expect(inferred.sites).toStrictEqual(parse_cif(quartz_cif).sites)
  })

  // oxfmt-ignore
  test.each([
    [`missing or inconsistent cell counts`, no_counts],
    [`missing or inconsistent cell counts`, no_ops.replace(`O  6`, `O  5`)],
    [`missing or inconsistent cell counts`, no_ops.replace(`O  6`, `O  6(bad)`)],
    [`missing or inconsistent cell counts`, `${no_ops}\n_cell_formula_units_Z 2`],
    [`missing or inconsistent cell counts`, `${no_ops}\nloop_\n_atom_type_symbol\n_atom_type_number_in_cell\nO 5`],
    [`magnetic symmetry required`, `${no_ops}\n_space_group_magn.name_BNS 'P 31 2 1'`],
    [`unverified atom sites`, no_ops.replace(/1\s*$/, `?`)],
    [`unverified atom sites`, no_ops.replace(`_atom_site_occupancy`, `_atom_site_symmetry_multiplicity`)],
    [`unverified atom sites`, formula_only.replace(`O2 Si`, `O Si`).replace(/_cell_formula_units_Z.*/, `_cell_formula_units_Z 1`).replace(/1\s*$/, `0.5`)],
    [`incompatible lattice`, no_ops.replace(`120\n`, `90\n`)],
    [`unknown or conflicting setting`, no_ops.replace(`152\n`, `154\n`)],
    [`unverified atom sites`, formula_only.replace(`O2 Si`, `O Si2`)],
  ])(`keeps the two listed quartz sites for %s`, (reason, cif) => {
    const warn = spy_warnings()
    const result = parse_cif(cif)
    expect(element_counts(result)).toStrictEqual({ Si: 1, O: 1 })
    expect(result.properties?.cif_symmetry?.mode).toBe(`listed`)
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason))
  })

  test.each([
    [`_space_group_symop_operation_xyz 'x,y,z'`, 0],
    [`loop_\n_symmetry_equiv_pos_as_xyz\n'x,y,z'`, 0],
    [`loop_\n_space_group_symop_operation_xyz\n'x,y,z'\n?`, 1],
  ])(`explicit operations take precedence over inference (%s)`, (ops, warnings) => {
    const warn = spy_warnings()
    const result = parse_cif(`${no_ops}\n${ops}`)
    expect(result.sites).toHaveLength(2)
    expect(result.properties?.cif_symmetry).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(warnings)
  })

  test(`monoclinic short names must agree with the Hall centering`, () => {
    const warn = spy_warnings()
    const cif = `data_cell\n${cell5}\n_space_group_name_H-M_alt 'C 2'\n_space_group_name_Hall 'A 2y'\n_chemical_formula_sum Fe4\n_cell_formula_units_Z 1\n${site_loop}\nFe1 Fe 0.1 0.2 0.3`
    expect(parse_cif(cif).sites).toHaveLength(1)
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`conflicting setting`),
    )
    expect(parse_cif(cif.replace(`C 2`, `A 2`)).sites).toHaveLength(4)
  })

  // Bi2Se3 without symmetry operations: `R -3 m` alone fits both R-centred settings (the cell
  // metric picks one), an ICSD-style trailing H or R names it outright
  const bi2se3_hex = `${cif_cell(4.14, 4.14, 28.6, [90, 90, 120])}\n_cell_formula_units_Z 3\n${site_loop}\nBi1 Bi 0 0 0.4\nSe1 Se 0 0 0\nSe2 Se 0 0 0.21`
  const bi2se3_rhomb = `${cif_cell(9.8284, 9.8284, 9.8284, [24.35, 24.35, 24.35])}\n_cell_formula_units_Z 1\n${site_loop}\nBi1 Bi 0.4 0.4 0.4\nSe1 Se 0 0 0\nSe2 Se 0.21 0.21 0.21`
  // oxfmt-ignore
  test.each([
    [`R -3 m`, `hexagonal`, bi2se3_hex, 458, { Bi: 6, Se: 9 }],
    [`R -3 m H`, `hexagonal`, bi2se3_hex, 458, { Bi: 6, Se: 9 }],
    [`R -3 2/m:H`, `hexagonal`, bi2se3_hex, 458, { Bi: 6, Se: 9 }],
    [`R -3 m`, `rhombohedral`, bi2se3_rhomb, 459, { Bi: 2, Se: 3 }],
    [`R -3 m R`, `rhombohedral`, bi2se3_rhomb, 459, { Bi: 2, Se: 3 }],
  ])(`infers %s Bi2Se3 sites in a %s cell`, (hm, _axes, cell, hall_number, counts) => {
    const warn = spy_warnings()
    const structure = parse_cif(`data_Bi2Se3\n_symmetry_space_group_name_H-M '${hm}'\n_chemical_formula_sum 'Bi2 Se3'\n${cell}`)
    expect(warn).not.toHaveBeenCalled()
    expect(structure.properties?.cif_symmetry).toMatchObject({ mode: `inferred`, settings: [{ hall_number }] })
    expect(element_counts(structure)).toStrictEqual(counts)
  })

  test(`only previews declared settings when origin choice is ambiguous`, () => {
    const warn = spy_warnings()
    const cif = `data_cell\n${cell5}\n_space_group_IT_number 48\n_chemical_formula_sum Fe8\n_cell_formula_units_Z 1\n${site_loop}\nFe1 Fe 0.1 0.2 0.3`
    const listed = parse_cif(cif)
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`ambiguous setting`))
    expect(
      listed.properties?.cif_symmetry?.settings.map(({ hall_number }) => hall_number),
    ).toStrictEqual([228, 229])
    for (const [hall, height] of [
      [228, 0.3],
      [229, 0.7],
    ]) {
      const { sites } = preview_cif(cif, hall)
      expect(sites).toHaveLength(8)
      expect(sites[1].abc).toStrictEqual([0.9, 0.8, height])
    }
    expect(() => preview_cif(cif, 441)).toThrow(`No matching CIF setting`)
    expect(listed.sites).toHaveLength(1)
  })

  // the missing-symops warning is only for a cell left incomplete: a trailing comment is not
  // part of the symbol, and centering that reconciles the atom-type counts fills the cell
  // oxfmt-ignore
  test.each([
    [`P1 with a trailing comment`, `_symmetry_space_group_name_H-M 'P 1' # triclinic`, 1],
    [`centering fills the cell`, `_symmetry_space_group_name_H-M 'F m -3 m'\nloop_\n_atom_type_symbol\n_atom_type_number_in_cell\nFe 4`, 4],
  ])(`no missing-symops warning: %s`, (_desc, header, n_sites) => {
    const warn_spy = spy_warnings()
    const cif = `data_test\n${cif_cell(5, 5, 5, [90, 90, 90])}\n${header}\n${site_loop}\nFe1 Fe 0 0 0`
    expect(parse_cif(cif).sites).toHaveLength(n_sites)
    expect(warn_spy.mock.calls).toStrictEqual([])
  })

  // Cell tags are matched exactly on the first token in any order, so all these read one cell
  // oxfmt-ignore
  test.each([
    [`trailing comment`, `_cell_length_a 5.4309 # angstrom\n_cell_length_b 4\n_cell_length_c 3`],
    [`uncertainty`, `_cell_length_a 5.4309(5)\n_cell_length_b 4\n_cell_length_c 3`],
    [`uncertainty and comment`, `_cell_length_a 5.4309(5) # angstrom\n_cell_length_b 4\n_cell_length_c 3`],
    [`_su tag listed first`, `_cell_length_a_su 0.0005\n_cell_length_a 5.4309\n_cell_length_b 4\n_cell_length_c 3`],
    [`c listed before a`, `_cell_length_c 3\n_cell_length_b 4\n_cell_length_a 5.4309`],
    [`leading whitespace`, `  _cell_length_a 5.4309\n\t_cell_length_b 4\n _cell_length_c 3`],
    [`uppercase tags`, `_CELL_LENGTH_A 5.4309\n_Cell_Length_B 4\n_cell_length_c 3`],
    // CIF lets a value follow its tag on the next (non-comment) line
    [`values on the next line`, `_cell_length_a\n5.4309\n_cell_length_b 4\n_cell_length_c\n# edge c\n3`],
  ])(`should read the cell with %s`, (_name, lengths) => {
    const result = parse_cif(
      `data_test\n${lengths}\n_cell_angle_alpha 90\n_cell_angle_beta 90\n_cell_angle_gamma 90\nloop_\n_atom_site_label\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\nSi1 0 0 0`,
    )

    expect([result.lattice.a, result.lattice.b, result.lattice.c]).toStrictEqual([5.4309, 4, 3])
  })

  // Centering from the H-M symbol, applied only when it reconciles _atom_type_number_in_cell
  // exactly, so atom lists already embedding centering (COD 7008984) are never doubled
  describe(`CIF centering from space-group symbol`, () => {
    // Minimal CIF with an identity-only symop loop, optional `<symbol> <count>`
    // _atom_type rows and atom-site rows (defaults to a single Fe at the origin).
    type CifOpts = { angles?: string; atom_types?: string[]; atom_sites?: string[] }
    const make_cif = (symbol: string, opts: CifOpts = {}): string => {
      const { angles = `90 90 90`, atom_types = [], atom_sites = [`Fe1 Fe 0 0 0`] } = opts
      return [
        `data_test`,
        cif_cell(5, 5, 5, angles.split(` `).map(Number)),
        `_symmetry_space_group_name_H-M '${symbol}'`,
        `loop_`,
        `_space_group_symop_operation_xyz`,
        `'x, y, z'`,
        ...(atom_types.length
          ? [`loop_`, `_atom_type_symbol`, `_atom_type_number_in_cell`, ...atom_types]
          : []),
        site_loop,
        ...atom_sites,
      ].join(`\n`)
    }

    test(`never supplements a rejected operation with centering`, () => {
      const warn = spy_warnings()
      const cif = make_cif(`F m -3 m`, { atom_types: [`Fe 4`] }).replace(`'x, y, z'`, `?`)
      expect(parse_cif(cif).sites).toHaveLength(1)
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining(`invalid symmetry operation`),
      )
    })

    // round + sort coords so float error (e.g. R's 1/3) and order don't matter
    const sorted_coords = (sites: { abc: number[] }[]): number[][] =>
      rounded_abc(sites).toSorted(
        (corner_a, bounds) =>
          corner_a[0] - bounds[0] || corner_a[1] - bounds[1] || corner_a[2] - bounds[2],
      )

    // expand a single origin atom to the full centered cell, checking the exact
    // images so a swapped/missing centering vector can't pass on count alone
    // oxfmt-ignore
    test.each([
      [`P m -3 m`, `90 90 90`, [[0, 0, 0]]],
      [`I m -3 m`, `90 90 90`, [[0, 0, 0], [0.5, 0.5, 0.5]]],
      [`F m -3 m`, `90 90 90`, [[0, 0, 0], [0, 0.5, 0.5], [0.5, 0, 0.5], [0.5, 0.5, 0]]],
      [`C m m m`, `90 90 90`, [[0, 0, 0], [0.5, 0.5, 0]]],
      [`A m m 2`, `90 90 90`, [[0, 0, 0], [0, 0.5, 0.5]]],
      [`B 1 1 2/m`, `90 90 90`, [[0, 0, 0], [0.5, 0, 0.5]]],
      [`R -3`, `90 90 120`, [[0, 0, 0], [0.333333, 0.666667, 0.666667], [0.666667, 0.333333, 0.333333]]],
    ])(`%s expands origin atom to the centered cell`, (symbol, angles, expected) => {
      const result = parse_cif(make_cif(symbol, { angles, atom_types: [`Fe ${expected.length}`] }))
      expect(sorted_coords(result.sites)).toStrictEqual(expected)
    })

    // CIF lets a value sit on the line after its tag; a following data name means it is missing
    test.each([
      [`on the next line`, `_symmetry_space_group_name_H-M\n# comment\n'I m -3 m'`, 2],
      [`missing before another tag`, `_symmetry_space_group_name_H-M\n_cell_volume 125`, 1],
    ])(`reads a space-group symbol %s`, (_name, tag_lines, n_sites) => {
      const content = make_cif(`P 1`, { atom_types: [`Fe 2`] }).replace(
        `_symmetry_space_group_name_H-M 'P 1'`,
        tag_lines,
      )
      expect(parse_cif(content).sites).toHaveLength(n_sites)
    })

    // oxfmt-ignore
    test.each([
      [`hexagonal axes apply R centering`, `R -3`, `90 90 120`, [`Fe 3`], 3],
      [`rhombohedral axes skip R centering`, `R -3`, `70 70 70`, [`Fe 3`], 1],
      [`tilted alpha skips R centering`, `R -3`, `80 90 120`, [`Fe 3`], 1],
      [`count already satisfied (atoms embed centering) skips it`, `I m -3 m`, `90 90 90`, [`Fe 1`], 1],
      [`no _atom_type_number_in_cell to reconcile against skips it`, `F m -3 m`, `90 90 90`, [], 1],
      // both rows normalize to Fe, so I-centering expands the one Fe to the summed total of 2
      [`_atom_type rows Fe2+/Fe3+ sum per element`, `I m -3 m`, `90 90 90`, [`Fe2+ 1`, `Fe3+ 1`], 2],
      // a second _atom_type loop restating the counts must not double them (Fe 4 rejected I)
      [`a second count loop is ignored`, `I m -3 m`, `90 90 90`, [`Fe 2`, `loop_\n_atom_type_symbol\n_atom_type_number_in_cell\nFe 2`], 2],
    ])(`centering: %s`, (_desc, symbol, angles, atom_types, expected) => {
      expect(parse_cif(make_cif(symbol, { angles, atom_types })).sites).toHaveLength(expected)
    })

    // Fe2+ and Fe3+ rows on one site stay two species, and as _atom_type rows sum per element
    // they count as one Fe per centering image (counting species gave 4, rejecting centering)
    test(`centering counts mixed-valence species on one site as one atom`, () => {
      const atom_sites = [`_atom_site_occupancy`, `Fe1 Fe2+ 0 0 0 0.5`, `Fe2 Fe3+ 0 0 0 0.5`]
      const cif = make_cif(`I m -3 m`, { atom_types: [`Fe2+ 1`, `Fe3+ 1`], atom_sites })
      const { sites } = parse_cif(cif)
      // oxfmt-ignore
      expect(sorted_coords(sites)).toStrictEqual([[0, 0, 0], [0.5, 0.5, 0.5]])
      const fe = (oxidation_state: number) => ({ element: `Fe`, occu: 0.5, oxidation_state })
      for (const { species } of sites) expect(species).toStrictEqual([fe(2), fe(3)])
    })

    test(`rejects centering when only the total reconciles, not per-element counts`, () => {
      // I-centering the shared Fe/O origin site gives Fe 2 / O 2: the total 4 matches the
      // expected Fe 1 / O 3 but the composition doesn't, so the single base site is kept
      const cif = make_cif(`I m -3 m`, {
        atom_types: [`Fe 1`, `O 3`],
        atom_sites: [`Fe1 Fe 0 0 0`, `O1 O 0 0 0`],
      })
      const result = parse_cif(cif)
      expect(
        result.sites.map(({ species }) => species.map(({ element }) => element)),
      ).toStrictEqual([[`Fe`, `O`]])
    })

    // C-centering reaches 4 Fe only together with the mcif (0,0,1/2)' and their sum
    test(`letter centering combines with an mcif centering loop`, () => {
      const magn_loop = `loop_\n_space_group_symop_magn_centering.xyz\nx,y,z,+1\nx,y,z+1/2,-1`
      const cif = `${make_cif(`C m m m`, { atom_types: [`Fe 4`] })}\n${magn_loop}`
      // oxfmt-ignore
      expect(sorted_coords(parse_cif(cif).sites)).toStrictEqual([[0, 0, 0], [0, 0, 0.5], [0.5, 0.5, 0], [0.5, 0.5, 0.5]])
    })
  })

  it(`should parse CIF with only _atom_site_label (no _atom_site_type_symbol)`, () => {
    const rows = `Ru(1)  0.000  0.000  0.000  1.000\nP(1)   0.250  0.250  0.250  1.000\nS(2)   0.500  0.500  0.500  1.000\nN(1)   0.750  0.750  0.750  1.000`
    const result = parse_cif(`data_test_structure\n${cell5}\n${label_loop}\n${rows}`)
    // element must be inferred from the label, whose parenthesized index is kept verbatim
    // oxfmt-ignore
    const expected_sites = [
      [`Ru`, `Ru(1)`, [0, 0, 0]], [`P`, `P(1)`, [0.25, 0.25, 0.25]],
      [`S`, `S(2)`, [0.5, 0.5, 0.5]], [`N`, `N(1)`, [0.75, 0.75, 0.75]],
    ]
    const actual = result.sites.map((site) => [site.species[0].element, site.label, site.abc])
    expect(actual).toStrictEqual(expected_sites)
    for (const site of result.sites) expect(site.species[0].occu).toBe(1.0)
    expect_sites_reconstruct(result)
  })

  it(`should wrap fractional coordinates outside [0,1) into the cell`, () => {
    const rows = `C1 C 1.25 0.75 0.5\nO1 O -0.25 1.75 0.5\nH1 H 2.1 0.9 0.5`
    const result = parse_cif(`data_test_wrapping\n${cell5}\n${site_loop}\n${rows}`)
    // oxfmt-ignore
    expect(rounded_abc(result.sites)).toStrictEqual([[0.25, 0.75, 0.5], [0.75, 0.75, 0.5], [0.1, 0.9, 0.5]])
    // xyz must stay consistent with the wrapped abc
    expect_sites_reconstruct(result)
  })

  // The type symbol (case-normalised, `FE2+` -> Fe) wins over the label. Labels read first
  // capital + trailing lowercase, all-caps two letters first like pymatgen (`FE1` -> Fe),
  // warning once per file when both readings are elements (`CA`). Water, deuterium and group
  // labels name their atom without ambiguity (`NO3` -> N, not nobelium)
  // oxfmt-ignore
  test.each([
    [`FE1 FE2+`, `Fe`, false], [`CL1 CL`, `Cl`, false], [`Na1 NA`, `Na`, false],
    [`O1 O2-`, `O`, false], [`Si1 Xx`, `Si`, false], [`CA Ca`, `Ca`, false],
    [`Fe1 .`, `Fe`, false], [`Ru(1) .`, `Ru`, false], [`O1a .`, `O`, false],
    [`site1_Fe_center .`, `Fe`, false], [`OH2 .`, `O`, false], [`ZR1 .`, `Zr`, false],
    [`CA .`, `Ca`, true], [`HO1 ?`, `Ho`, true], [`FE1 ?`, `Fe`, true], [`CL1 .`, `Cl`, true],
    [`CD .`, `Cd`, true], [`ND1 .`, `Nd`, true], [`HG .`, `Hg`, true],
    [`NO3 .`, `N`, false], [`CO3 .`, `C`, false], [`PO4 .`, `P`, false], [`SO4 .`, `S`, false],
    [`NH4 .`, `N`, false], [`CN .`, `C`, false], [`OH .`, `O`, false], [`OH2 ?`, `O`, false],
    [`Ow1 .`, `O`, false], [`Hw1 .`, `H`, false], [`Wat1 .`, `O`, false], [`wat .`, `O`, false],
    [`D1 .`, `H`, false], [`D2 D`, `H`, false], [`Dy1 .`, `Dy`, false], [`CO1 .`, `Co`, true],
    [`CO3 Co`, `Co`, false], [`Ow1 Ow`, `O`, false], [`Wat1 Wat`, `O`, false],
  ])(`reads the element of CIF rows '%s' as %s`, (label_and_symbol, expected, ambiguous) => {
    const warn_spy = spy_warnings()
    // the same label twice: an ambiguous reading must still warn only once per file
    const rows = `${label_and_symbol} 0 0 0\n${label_and_symbol} 0.5 0.5 0.5`
    const result = parse_cif(`data_test\n${cell5}\n${site_loop}\n${rows}`)
    expect(result.sites.map((site) => site.species[0].element)).toStrictEqual([expected, expected])
    // group/water rows must neither warn as ambiguous nor fall back to a default element
    expect(warn_spy.mock.calls.filter(([msg]) => String(msg).includes(`fallback`))).toStrictEqual([])
    const ambiguity_warnings = warn_spy.mock.calls.filter(([msg]) =>
      String(msg).includes(`ambiguous all-caps atom-site labels (no usable _atom_site_type_symbol)`),
    )
    expect(ambiguity_warnings).toHaveLength(ambiguous ? 1 : 0)
    if (ambiguous) {
      const label = label_and_symbol.split(` `)[0]
      expect(ambiguity_warnings[0][0]).toContain(`'${label}' read as ${expected} (not `)
    }
  })

  // A residue / record-type column marks labels as PDB atom names (`CD` carbon, `HG11`
  // hydrogen): first letter first, like parse_mmcif. Without it all-caps labels read two
  // letters first (Cd, Hg) with the per-file ambiguity warning
  // oxfmt-ignore
  test.each([
    [`CD`, `C`, `Cd`], [`NE2`, `N`, `Ne`], [`ND1`, `N`, `Nd`], [`CE1`, `C`, `Ce`],
    [`OG`, `O`, `Og`], [`HG11`, `H`, `Hg`], [`CA`, `C`, `Ca`], [`HO1`, `H`, `Ho`],
    [`ZN`, `Zn`, `Zn`], [`MG`, `Mg`, `Mg`], [`N`, `N`, `N`], [`O1`, `O`, `O`], [`OH`, `O`, `O`],
  ])(`reads PDB-style CIF label '%s' as %s with a residue column and %s without`, (label, with_residue, without_residue) => {
    const warn_spy = spy_warnings()
    const parse_with_loop = (loop: string, row: string) => {
      const result = parse_cif(`data_test\n${cell5}\n${loop}\n${row}`)
      return result.sites.map((site) => site.species[0].element)
    }
    const ambiguity_warnings = () =>
      warn_spy.mock.calls.filter(([msg]) =>
        String(msg).includes(`ambiguous all-caps atom-site labels`),
      )
    const residue_cases = [
      [`${label_loop}\n_atom_site_label_comp_id`, `${label} 0 0 0 1 HIS`],
      [label_loop.replace(`loop_\n`, `loop_\n_atom_site_group_PDB\n`), `ATOM ${label} 0 0 0 1`],
    ]
    for (const [loop, row] of residue_cases) {
      expect(parse_with_loop(loop, row), loop).toStrictEqual([with_residue])
    }
    expect(ambiguity_warnings()).toStrictEqual([])
    expect(parse_with_loop(label_loop, `${label} 0 0 0 1`)).toStrictEqual([without_residue])
    expect(ambiguity_warnings()).toHaveLength(with_residue === without_residue ? 0 : 1)
  })

  // pymatgen maps the water/hydroxyl labels `OH`/`OH2` to '' and drops the row; here each is
  // one O site that keeps its occupancy, and an OH2/OH pair sharing a position merges
  test(`OH2 / OH labels are oxygen sites with their occupancy, not dropped`, () => {
    const rows = `OH2 0.5 0.5 0.5 0.655\nOH2 0.25 0.25 0.25 0.655\nOH 0.25 0.25 0.25 0.345`
    const result = parse_cif(`data_test\n${cell5}\n${label_loop}\n${rows}`)
    expect(result.sites.map((site) => [site.label, site.species])).toStrictEqual([
      [`OH2`, [{ element: `O`, occu: 0.655 }]],
      [`OH2`, [{ element: `O`, occu: 1 }]],
    ])
  })

  // Symops may be unquoted next to a site id (`1 x, y, z`) or several rows to a line; joining
  // the whole row read `1x,y,z` as an op, generating phantom atoms
  // oxfmt-ignore
  test.each([
    [`quoted`, [`1 'x, y, z'`, `2 '-x, -y, -z'`]],
    [`unquoted`, [`1 x,y,z`, `2 -x,-y,-z`]],
    [`unquoted with spaces`, [`1 x, y, z`, `2 -x, -y, -z`]],
    [`unquoted op column first`, [`x,y,z 1`, `-x,-y,-z 2`]],
    // loop values are a token stream: several rows may share one line
    [`quoted rows sharing a line`, [`1 'x, y, z' 2 '-x, -y, -z'`]],
    [`unquoted rows sharing a line`, [`1 x,y,z 2 -x,-y,-z`]],
  ])(`expands %s two-column symop rows without phantom atoms`, (_name, rows) => {
    const op_first = rows[0].startsWith(`x`)
    const headers = op_first
      ? `_symmetry_equiv_pos_as_xyz\n_symmetry_equiv_pos_site_id`
      : `_symmetry_equiv_pos_site_id\n_symmetry_equiv_pos_as_xyz`
    const cif = `data_test\n${cell5}\nloop_\n${headers}\n${rows.join(`\n`)}\n${site_loop}\nNa1 Na 0.1 0.2 0.3`
    const result = parse_cif(cif)
    expect(rounded_abc(result.sites)).toStrictEqual([[0.1, 0.2, 0.3], [0.9, 0.8, 0.7]])
    // the row keeps its label, symmetry-generated images get a unique `_k` suffix
    expect(result.sites.map((site) => site.label)).toStrictEqual([`Na1`, `Na1_1`])
  })

  // CIF tags and ops are case-insensitive (real files ship `'X, Y, Z'`): a case-sensitive
  // x/y/z lookup collapsed every image onto the origin
  test.each([`lower`, `upper`])(`reads %scase tags and symmetry ops alike`, (which) => {
    const ops = [`x, y, z`, `-x, -y, z`, `-x, y, -z`, `x, -y, -z`]
    const cif = `data_t\n${cell5}\n${symop_rows(ops)}\n${site_loop}\nSi1 Si 0.25 0.1 0.3`
    const result = parse_cif(which === `upper` ? cif.toUpperCase() : cif)
    // oxfmt-ignore
    expect(rounded_abc(result.sites)).toStrictEqual([
      [0.25, 0.1, 0.3], [0.75, 0.9, 0.3], [0.75, 0.1, 0.7], [0.25, 0.9, 0.7],
    ])
  })

  // A term that cannot be resolved leaves its dimension at 0, so degrading the op in place put
  // an atom on the origin. The op is dropped instead, leaving the asymmetric unit untouched.
  test(`drops a symmetry op carrying an unresolvable term`, () => {
    const cif = `data_t\n${cell5}\nloop_\n_symmetry_equiv_pos_as_xyz\n'x, y, z'\n'q, y, z'\n${site_loop}\nSi1 Si 0.25 0.1 0.3`
    const result = parse_cif(cif)
    expect(rounded_abc(result.sites)).toStrictEqual([[0.25, 0.1, 0.3]])
  })

  // The character-scanning tokenizer must treat `\r` as whitespace like a `\s` regex, or a
  // CRLF line's last token keeps it and a final quoted value stays unterminated
  test.each([
    [`a bare row`, `Na1 Na 0.1 0.2 0.3`, [`Na1`, `Na`, `0.1`, `0.2`, `0.3`]],
    [`a quoted value`, `'two words' x`, [`two words`, `x`]],
    [`a symop`, `'x, y, z'`, [`x, y, z`]],
    [`a primed label`, `C1' C 0.1`, [`C1'`, `C`, `0.1`]],
    [`an unclosed quote`, `'oops x`, [`'oops`, `x`]], // read literally, never eats the line
    [`a trailing comment`, `'x, y, z' # identity`, [`x, y, z`]], // used to add `#`, `identity`
  ])(`tokenizes %s the same with and without a trailing CR`, (_case, line, expected) => {
    expect(split_cif_tokens(line)).toStrictEqual(expected)
    expect(split_cif_tokens(`${line}\r`)).toStrictEqual(expected)
  })

  // Loop values are a token stream: rows may share a line or wrap across lines anywhere (all
  // valid CIF). A heuristic row splitter dropped Cl1 from the row-boundary-mid-line cases.
  test.each([
    [`two rows on one line`, `Fe1 Fe 0.1 0.2 0.3 O1 O 0.5 0.5 0.5`],
    [`row wrapped onto the next line`, `Fe1 Fe 0.1 0.2\n 0.3\nO1 O 0.5 0.5 0.5`],
    [`continuation line carrying the next row`, `Fe1 Fe\n0.1 0.2 0.3 O1 O 0.5 0.5 0.5`],
    [`row boundary inside a continuation line`, `Fe1 Fe 0.1\n0.2 0.3 O1 O\n0.5 0.5 0.5`],
    [`over-full line then a short one`, `Fe1 Fe 0.1 0.2 0.3 O1 O\n0.5 0.5 0.5`],
    [`rows split mid-line twice`, `Fe1 Fe 0.1 0.2 0.3 O1 O 0.5 0.5\n0.5`],
  ])(`reads atom-site loop rows as a token stream: %s`, (_desc, rows) => {
    const result = parse_cif(`data_t\n${cell5}\n${site_loop}\n${rows}`)
    // oxfmt-ignore
    expect(result.sites.map((site) => [site.label, site.abc])).toStrictEqual([
      [`Fe1`, [0.1, 0.2, 0.3]], [`O1`, [0.5, 0.5, 0.5]],
    ])
  })

  // A value count off a multiple of the columns has no unambiguous row split
  test.each([
    [`short row before a full row`, `Fe1 Fe 0.1\nO1 O 0.5 0.5 0.5`, 8],
    [`over-long row before a full row`, `Fe1 Fe 0.1 0.2 0.3 junk\nO1 O 0.5 0.5 0.5`, 11],
  ])(`rejects an atom-site loop with a ragged row: %s`, (_desc, rows, n_values) => {
    expect(() => parse_cif(`data_t\n${cell5}\n${site_loop}\n${rows}`)).toThrow(
      `has ${n_values} values, not a multiple of its 5 columns`,
    )
  })

  // A quote closes a CIF value only when whitespace or the line end follows it, so an
  // apostrophe inside a label is content (`H2'` and `H2''` are different atoms)
  test(`keeps primed atom labels and the rows that carry them`, () => {
    const cif = `data_t\n${cell5}\n${site_loop}\nC1' C 0.1 0.2 0.3\n"O2'" O 0.4 0.5 0.6\nH3 H 0.7 0.8 0.9`
    const result = parse_cif(cif)
    expect(result.sites.map((site) => site.label)).toStrictEqual([`C1'`, `O2'`, `H3`])
  })

  test(`multi-phase CIFs scope dialect detection and preserve raw blocks in file order`, () => {
    const first = `DATA_low # note\n${cell5}\n${site_loop}\nNa1 Na 0.5 0 0\n`
    const second = mmcif_cell(8, `Cartn`, [`Fe 0 4 0`]).replace(
      `loop_`,
      `loop_\n_atom_site_anisotrop.id\n_atom_site_anisotrop.type_symbol\n1 Fe\nloop_`,
    )
    const content = `data_meta\n_audit_note\n;text\ndata_ignored\n;\n${first}${second}`
    const blocks = cif_blocks(content)
    expect(cif_blocks(`data_meta\n_audit_note 3`)).toStrictEqual([])
    expect(cif_blocks(`\uFEFF${first}${second}`)).toStrictEqual(blocks)
    expect(parse_cif(`global_\n${cif_cell(11)}\n${first}`).lattice.a).toBe(5)
    expect(blocks).toStrictEqual([
      { name: `low`, content: first },
      { name: `x`, content: second },
    ])
    expect(parse_structure_file(content).sites[0].xyz).toStrictEqual([2.5, 0, 0])
    expect(parse_structure_file(blocks[1].content).sites[0].abc).toStrictEqual([0, 0.5, 0])
  })

  // Cell and symops come from the atom loop's own `data_` block (mmCIF too): file-wide
  // reading took the global block's 20 Å cell and inversion op for the 5 Å phase. Reserved
  // words are case-insensitive, so `DATA_phase_1` opens a block too
  // oxfmt-ignore
  const multi_block_cif = (data: string, loop: string) =>
    [`${data}_global`, cif_cell(20), loop, `_symmetry_equiv_pos_as_xyz`, `'x, y, z'`, `'-x, -y, -z'`, `${data}_phase_1`, cell5, site_loop, `Na1 Na 0.5 0.5 0.5`].join(`\n`)
  // oxfmt-ignore
  test.each([
    [`CIF`, multi_block_cif(`data`, `loop_`), `multi-block.cif`, [[0.5, 0.5, 0.5]]],
    [`CIF with uppercase reserved words`, multi_block_cif(`DATA`, `LOOP_`), `multi-block-upper.cif`, [[0.5, 0.5, 0.5]]],
    // a block whose atom loop holds only unset placeholder rows yields no atoms, so the next
    // block's loop is read (pymatgen returns that block's structure too)
    [`CIF whose first block has only placeholder atom rows`, [`data_a`, cif_cell(20), site_loop, `? ? ? ? ?`, `data_b`, cell5, site_loop, `Na1 Na 0.5 0.5 0.5`].join(`\n`), `placeholder-block.cif`, [[0.5, 0.5, 0.5]]],
    [`mmCIF`, `data_global\n${mmcif_cell_tags(20)}\n#\n${mmcif_cell(5, `Cartn`, [`Si 0 0 0`, `Si 2.5 2.5 2.5`])}`, `multi-block.mmcif`, [[0, 0, 0], [0.5, 0.5, 0.5]]],
  ])(
    `%s reads cell and symops from the atom loop's own data_ block`,
    (format, content, filename, expected_abc) => {
      const result = parse_structure_file(content, filename)
      assert(`lattice` in result, `Failed to parse multi-block ${format}`)
      expect([result.lattice.a, result.lattice.b, result.lattice.c]).toStrictEqual([5, 5, 5])
      expect(rounded_abc(result.sites)).toStrictEqual(expected_abc)
      // 20 Å from the global block would put the last site at [10, 10, 10]
      expect(result.sites.at(-1)?.xyz).toStrictEqual([2.5, 2.5, 2.5])
    },
  )

  // A symop loop declaring the identity, plus one more line: a second op, or the data item
  // that ends the loop. `atom_loop` holds a single Na the inversion op maps to 0.9 0.8 0.7.
  const symop_loop = (next: string, tag = `_symmetry_equiv_pos_as_xyz`) =>
    `loop_\n${tag}\n'x, y, z'\n${next}`
  const atom_loop = `${site_loop}\nNa1 Na 0.1 0.2 0.3`

  // A symop loop may come before or after the atom-site loop, and neither a key-value item
  // nor a semicolon text field after it is a loop row (they generated phantom atoms)
  // oxfmt-ignore
  test.each([
    [`a symop loop written before the atom loop`, `${symop_loop(`'-x, -y, -z'`)}\n${atom_loop}`, [[0.1, 0.2, 0.3], [0.9, 0.8, 0.7]]],
    [`a symop loop written after the atom loop`, `${atom_loop}\n${symop_loop(`'-x, -y, -z'`)}`, [[0.1, 0.2, 0.3], [0.9, 0.8, 0.7]]],
    // dotted mcif tags; ops end in a time-reversal flag and the centering composes with every op
    [`dotted mcif op and centering loops`, `${symop_loop(`'-x, -y, -z, +1'`, `_space_group_symop.magn_operation_xyz`)}\n${symop_loop(`'x+1/2, y+1/2, z, -1'`, `_space_group_symop.magn_centering_xyz`)}\n${atom_loop}`, [[0.1, 0.2, 0.3], [0.6, 0.7, 0.3], [0.9, 0.8, 0.7], [0.4, 0.3, 0.7]]],
    // the remaining cases place a trailing data item between the two loops: its `-x, -y, -z`
    // is a value, not a symop row, so the atom must not be duplicated
    [`a key-value item after the loop`, `${symop_loop(`_audit_creation_method 'Generated by Tool, version 1.0, on 2024-01-01'`)}\n${atom_loop}`, [[0.1, 0.2, 0.3]]],
    [`a semicolon text field after the loop`, `${symop_loop(`_audit_creation_method\n;Generated by Tool\n-x, -y, -z\n;`)}\n${atom_loop}`, [[0.1, 0.2, 0.3]]],
    // a text field opens/closes only on `;` in COLUMN 1, so an indented one is still content
    [`a text field holding an indented semicolon`, `${symop_loop(`_audit_note\n;\n  ; still inside the field\n  -x, -y, -z\n;`)}\n${atom_loop}`, [[0.1, 0.2, 0.3]]],
    [`a quoted example loop inside a text field`, `_audit_note\n;Example\n${symop_loop(`'-x,-y,-z'`)}\n;\n${atom_loop}`, [[0.1, 0.2, 0.3]]],
    // CIF lets a data item put its value on the following line; that value is not a loop row
    [`a data item whose value is on the next line`, `${symop_loop(`_audit_creation_method\n'-x,-y,-z'`)}\n${atom_loop}`, [[0.1, 0.2, 0.3]]],
    // comments and blank lines may sit between `loop_` and its tags (pymatgen: 3 sites); header
    // collection used to stop there, dropping the symops or rejecting the atom-site loop
    [`a comment and blank line before the symop tag`, `loop_\n# symmetry operations\n\n_symmetry_equiv_pos_as_xyz\n'x, y, z'\n'-x, -y, -z'\n${atom_loop}\nCl1 Cl 0.5 0.5 0.5`, [[0.1, 0.2, 0.3], [0.9, 0.8, 0.7], [0.5, 0.5, 0.5]]],
    [`a comment and blank line before the atom-site tags`, `${symop_loop(`'-x, -y, -z'`)}\n${atom_loop.replace(`loop_\n`, `loop_\n# atoms\n\n`)}\nCl1 Cl 0.5 0.5 0.5`, [[0.1, 0.2, 0.3], [0.9, 0.8, 0.7], [0.5, 0.5, 0.5]]],
    // a comment after a tag is no part of it (the atom-site loop used to be rejected)
    [`comments after the atom-site tags`, `${symop_loop(`'-x, -y, -z'`)}\n${atom_loop.replaceAll(/^(?<tag>_atom_site_\w+)$/gm, `$<tag> # column`)}`, [[0.1, 0.2, 0.3], [0.9, 0.8, 0.7]]],
  ])(`expands only real symop rows, with %s`, (_case, body, expected_abc) => {
    const result = parse_cif(`data_test\n${cell5}\n${body}`)
    expect(rounded_abc(result.sites)).toStrictEqual(expected_abc)
  })

  // Only the lowest-numbered disorder group per assembly survives (groups 2 AND 3 used to stay
  // alongside 1, and assembly B's groups all lost to A's group 1); ungrouped rows always stay
  // oxfmt-ignore
  test.each([
    [`without an assembly column`, ``, [`Na1 Na 0 0 0 .`, `Cl1 Cl 0.5 0.5 0.5 1`, `Br1 Br 0.6 0.5 0.5 2`, `I1 I 0.7 0.5 0.5 3`, `K1 K 0.25 0.25 0.25 -1`], [`Na1`, `Cl1`, `K1`]],
    [`per assembly`, `\n_atom_site_disorder_assembly`, [`C2A C 0.1 0 0 1 A`, `C2B C 0.2 0 0 2 A`, `C3A C 0.5 0.5 0 3 B`, `C4 C 0.3 0.3 0.3 5 .`, `C5 C 0.4 0.4 0.4 6 ?`], [`C2A`, `C3A`, `C4`]],
    // a dropped group's rows on a kept row's position are the rest of a mixed site
    [`with coinciding groups`, `\n_atom_site_disorder_assembly`, [`Fe1 Fe 0 0 0 1 A`, `Mn1 Mn 0 0 0 2 A`, `O1 O 0.5 0.5 0.25 . .`, `F1 F 0.5 0.5 0.250(3) 2 A`, `N1 N 0.5 0.5 0.3 2 A`], [`Fe1 Mn`, `O1 F`]],
  ])(`keeps one disorder group %s and drops the others`, (_case, assembly_tag, rows, expected) => {
    const loop = `${site_loop}\n_atom_site_disorder_group${assembly_tag}`
    const result = parse_cif(`data_test\n${cell5}\n${loop}\n${rows.join(`\n`)}`)
    expect(
      result.sites.map(({ label, species }) =>
        [label, ...species.slice(1).map(({ element }) => element)].join(` `),
      ),
    ).toStrictEqual(expected)
  })

  describe(`CIF magnetic moments and anisotropic displacement parameters`, () => {
    // Sites as `abc -> property values`, both rounded to 1e-12 (the transforms add a few f64
    // eps relative error, ~1e-18 on these values) and -0 folded into 0, so order can't matter
    const by_position = (sites: AnyStructure[`sites`], key: string) =>
      Object.fromEntries(
        sites.map((site) => [
          rounded_abc([site])[0].join(`;`),
          (site.properties[key] as number[] | number[][])
            .flat()
            .map((val) => Math.round(val * 1e12) / 1e12 + 0),
        ]),
      )
    const moment_tags = (separator: string): string[] =>
      [`label`, `crystalaxis_x`, `crystalaxis_y`, `crystalaxis_z`].map(
        (key) => `_atom_site_moment${separator}${key}`,
      )
    const magnetic_cif = (tags: string[]): string =>
      [
        `data_test`,
        cif_cell(4, 5, 6),
        symop_rows(
          [`x,y,z,+1`, `-x,-y,z,+1`, `-x,-y,-z,-1`],
          `_space_group_symop.magn_operation_xyz`,
        ),
        symop_rows([`x,y,z,+1`, `x+1/2,y+1/2,z,-1`], `_space_group_symop.magn_centering_xyz`),
        site_loop,
        `Fe1 Fe 0.1 0.2 0.3`,
        `O1 O 0 0 0.5`,
        `loop_`,
        ...tags,
        `Fe1 1 2 3`,
      ].join(`\n`)

    // 2z keeps an axial moment's z, -1' (inversion x time reversal) flips it all, and the
    // (1/2,1/2,0)' anti-centering flips each image again; O has no moment (zero, like pymatgen)
    test.each([
      [`CIF2 dotted`, `.`],
      [`CIF1 underscore`, `_`],
    ])(`mCIF moments with %s tags transform under magnetic ops`, (_name, separator) => {
      const { sites, lattice } = parse_cif(magnetic_cif(moment_tags(separator)))
      // orthorhombic: axes along x, y, z, so crystal-axis components are Cartesian
      // oxfmt-ignore
      expect(lattice.matrix).toStrictEqual([[4, 0, 0], [0, 5, 0], [0, 0, 6]])
      // oxfmt-ignore
      expect(by_position(sites, `magmom`)).toStrictEqual({
        [`0.1;0.2;0.3`]: [1, 2, 3], [`0.9;0.8;0.3`]: [-1, -2, 3], [`0.9;0.8;0.7`]: [-1, -2, -3],
        [`0.6;0.7;0.3`]: [-1, -2, -3], [`0.4;0.3;0.3`]: [1, 2, -3], [`0.4;0.3;0.7`]: [1, 2, 3],
        [`0;0;0.5`]: [0, 0, 0], [`0.5;0.5;0.5`]: [0, 0, 0],
      })
    })

    // crystal-axis components are μB along the UNIT cell axes: in a hexagonal cell â + b̂ has
    // length 1 (120° apart), so (1, 1, 0) is a 1 μB moment bisecting a and b
    test(`mCIF crystal-axis moments use unit axis vectors`, () => {
      const cif = [
        `data_test`,
        cif_cell(3, 3, 7, [90, 90, 120]),
        site_loop,
        `Co1 Co 0 0 0`,
        `loop_`,
        ...moment_tags(`.`),
        `Co1 1 1 2`,
      ].join(`\n`)
      const { sites, lattice } = parse_cif(cif)
      const magmom = sites[0].properties.magmom as Vec3
      const [unit_a, unit_b, unit_c] = lattice.matrix.map((row) => math.normalize_vec(row))
      const expected = math.add(unit_a, unit_b, math.scale(unit_c, 2))
      expect(
        Math.max(...magmom.map((val, axis) => Math.abs(val - expected[axis]))),
      ).toBeLessThan(1e-15)
      expect(Math.hypot(...magmom)).toBeCloseTo(Math.sqrt(5), 14)
    })

    // O1 gets an isotropic ADP only from an `o_u_iso` U_iso_or_equiv value
    const adp_cif = (cell: string, aniso_loop: string, ops = [`x,y,z`], o_u_iso = `.`) =>
      [
        `data_test`,
        cell,
        symop_rows(ops),
        `${site_loop}\n_atom_site_U_iso_or_equiv`,
        `Fe1 Fe 0.1 0.2 0.3 .`,
        `O1 O 0.6 0.7 0.8 ${o_u_iso}`,
        aniso_loop,
      ].join(`\n`)
    const aniso_loop = (kind: string, row: string): string =>
      [`loop_`, `_atom_site_aniso_label`, ...aniso_tags(kind), row].join(`\n`)
    const aniso_tags = (kind: string): string[] =>
      [`11`, `22`, `33`, `12`, `13`, `23`].map((ij) => `_atom_site_aniso_${kind}_${ij}`)
    const max_abs_diff = (mat_a: Matrix3x3, mat_b: Matrix3x3): number =>
      Math.max(...mat_a.flat().map((val, idx) => Math.abs(val - mat_b.flat()[idx])))

    // orthogonal axes: N A = identity, so U_cart is the CIF U_ij; a 2-fold along b (-x,y,-z)
    // flips U12 and U23 of its image and keeps U13. O has no aniso row, so no tensor.
    test(`ADPs convert to Cartesian and transform under symmetry ops`, () => {
      const loop = aniso_loop(`U`, `Fe1 0.01 0.02 0.03 0.004 0.005 0.006`)
      const { sites } = parse_cif(adp_cif(cif_cell(4, 5, 6), loop, [`x,y,z`, `-x,y,-z`]))
      const is_oxygen = (site: Site): boolean => site.species[0].element === `O`
      // oxfmt-ignore
      expect(by_position(sites.filter((site) => !is_oxygen(site)), `adp_U_cart`)).toStrictEqual({
        [`0.1;0.2;0.3`]: [0.01, 0.004, 0.005, 0.004, 0.02, 0.006, 0.005, 0.006, 0.03],
        [`0.9;0.2;0.7`]: [0.01, -0.004, 0.005, -0.004, 0.02, -0.006, 0.005, -0.006, 0.03],
      })
      expect(sites.filter(is_oxygen).map(({ properties }) => properties)).toStrictEqual([
        {},
        {},
      ])
    })

    // B = 8π² U and β_ij = 2π² a*_i a*_j U_ij describe the same tensor in an oblique cell
    test(`U, B and beta ADP loops give the same Cartesian tensor`, () => {
      const cell = cif_cell(5, 6, 7, [80, 100, 110])
      const u_cif = [0.011, 0.022, 0.033, 0.004, -0.005, 0.006]
      const read = (kind: string, values: number[]): Matrix3x3 => {
        const loop = aniso_loop(kind, `Fe1 ${values.join(` `)}`)
        return parse_cif(adp_cif(cell, loop)).sites[0].properties.adp_U_cart as Matrix3x3
      }
      const lattice = parse_cif(adp_cif(cell, ``)).lattice.matrix
      const recip = math.reciprocal_lattice(lattice).map((row) => Math.hypot(...row))
      // (i, j) axis pairs of the U11 U22 U33 U12 U13 U23 components
      // oxfmt-ignore
      const pairs = [[0, 0], [1, 1], [2, 2], [0, 1], [0, 2], [1, 2]]
      const beta = pairs.map(
        ([row, col], idx) => 2 * Math.PI ** 2 * recip[row] * recip[col] * u_cif[idx],
      )
      const from_u = read(`U`, u_cif)
      // Cartesian U = A N U N A^T (A: lattice vectors as columns, N = diag(a*, b*, c*))
      const [u11, u22, u33, u12, u13, u23] = u_cif
      // oxfmt-ignore
      const u_mat: Matrix3x3 = [[u11, u12, u13], [u12, u22, u23], [u13, u23, u33]]
      const scale_columns = (row: Vec3): Vec3 =>
        row.map((val, col) => val * recip[col]) as Vec3
      const a_n = transpose_3x3(lattice).map(scale_columns) as Matrix3x3
      const expected = math.dot(math.dot(a_n, u_mat), transpose_3x3(a_n))
      // ~1e-17 Å² of f64 rounding on values ~0.03 (a few eps), bounded at 1e-16
      expect(max_abs_diff(from_u, expected)).toBeLessThan(1e-16)
      const b_cif = u_cif.map((val) => 8 * Math.PI ** 2 * val)
      expect(max_abs_diff(read(`B`, b_cif), from_u)).toBeLessThan(1e-16)
      expect(max_abs_diff(read(`beta`, beta), from_u)).toBeLessThan(1e-16)
      // a Uiso-only row is the isotropic Uiso·I (B_iso = 8π² Uiso likewise) in any cell
      const iso = math.IDENTITY_3X3.map((row) => math.scale([...row], 0.02)) as Matrix3x3
      for (const [kind, value] of Object.entries({ U: 0.02, B: 0.16 * Math.PI ** 2 })) {
        const loop = `${site_loop}\n_atom_site_${kind}_iso_or_equiv\nFe1 Fe 0.1 0.2 0.3 ${value}`
        const { sites } = parse_cif(`data_test\n${cell}\n${loop}`)
        expect(max_abs_diff(sites[0].properties.adp_U_cart as Matrix3x3, iso)).toBeLessThan(
          1e-16,
        )
      }
    })

    // a needle-sheared cell whose Gram matrix is too ill-conditioned to invert still parses
    // (Uiso uses G⁻¹ = L⁻ᵀ L⁻¹ from the accepted lattice inverse)
    test(`Uiso in a needle-sheared cell`, () => {
      const cell = cif_cell(1, `10000.00005`, 1, [90, 90, 0.005729577932])
      const loop = `${site_loop}\n_atom_site_U_iso_or_equiv\nFe1 Fe 0.1 0.2 0.3 0.02`
      const { sites } = parse_cif(`data_test\n${cell}\n${loop}`)
      expect(sites[0].properties.adp_U_cart).toBeDefined()
    })

    // export writes both back (the inverse transforms), so parse -> export -> parse keeps
    // every symmetry image's Cartesian moment and U in an oblique cell. Uiso O1 stays Uiso
    // (no aniso row, whose oblique-cell U_ij would all be nonzero); aniso Fe stays aniso, as
    // does O1's -x,y,-z image (not a symmetry of this triclinic cell, so not u·I).
    test(`moments and ADPs round-trip through CIF export`, () => {
      const aniso = aniso_loop(`U`, `Fe1 0.011 0.022 0.033 0.004 -0.005 0.006`)
      const loops = [aniso, `loop_`, ...moment_tags(`_`), `Fe1 1 -2 3`, `O1 0.5 0 0.25`]
      const cell = cif_cell(5, 6, 7, [80, 100, 110])
      const ops = [`x,y,z`, `-x,y,-z`]
      const original = parse_cif(adp_cif(cell, loops.join(`\n`), ops, `0.02`))
      const exported = structure_to_cif_str(original)
      const reparsed = parse_cif(exported)
      const aniso_rows = exported.split(`_atom_site_aniso_U_23\n`)[1].split(`\n\n`)[0]
      expect(aniso_rows.split(`\n`).map((row) => row.split(` `)[0])).toStrictEqual([
        `Fe1`,
        `Fe1_1`,
        `O1_1`,
      ])
      expect(exported).toMatch(/^O1 O .* 0\.02\d* Uiso$/m)
      for (const key of [`magmom`, `adp_U_cart`]) {
        const [before, after] = [original, reparsed].map(({ sites }) =>
          sites.flatMap((site) => [site.properties[key] ?? []].flat(2) as number[]),
        )
        expect(after).toHaveLength(before.length)
        const max_diff = Math.max(...after.map((val, idx) => Math.abs(val - before[idx])))
        expect(max_diff).toBeLessThan(1e-10) // measured ~1e-17
      }
    })

    test(`an explicit zero ADP tensor round-trips through CIF export`, () => {
      const loop = aniso_loop(`U`, `Fe1 0 0 0 0 0 0`)
      const original = parse_cif(adp_cif(cif_cell(4), loop))
      expect(original.sites[0].properties.adp_U_cart).toStrictEqual([
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
      ])
      const reparsed = parse_cif(structure_to_cif_str(original))
      expect(reparsed.sites[0].properties.adp_U_cart).toStrictEqual(
        original.sites[0].properties.adp_U_cart,
      )
    })

    // riding hydrogens often carry `?` aniso values: that row is skipped, the rest still read
    test(`skips ADP rows with unset values`, () => {
      const warn = spy_warnings()
      const loop = `${aniso_loop(`U`, `Fe1 0.01 0.01 0.01 0 0 0`)}\nO1 ? ? ? ? ? ?`
      const { sites } = parse_cif(adp_cif(cif_cell(4), loop))
      expect(sites.map((site) => `adp_U_cart` in site.properties)).toStrictEqual([true, false])
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`skipped 1 anisotropic ADP row`),
      )
    })
  })

  describe(`CIF Error Handling`, () => {
    // oxfmt-ignore
    it.each([
      [`empty file`, ``, `CIF file is empty`],
      [`single line`, `data_test`, `No valid atom site loop found in CIF file`],
      [`no atom sites`, `data_test\n${cell5}`, `No valid atom site loop found in CIF file`],
      [`missing cell params`, `data_test\n${site_loop}\nSi1  Si  0.000  0.000  0.000`, `Insufficient cell parameters in CIF file`],
      // `?` is CIF's unknown-value token, so neither the label nor the symbol names an element
      [`only question-mark atoms`, `data_test\n${cell5}\n${site_loop}\n? ? 0.000 0.000 0.000`, `No valid atoms found in CIF file`],
      [`an unreadable _cell_length_a`, `data_test\n${cell5.replace(`5.000`, `invalid`)}\n${site_loop}\nC1 C 0 0 0`, `Invalid CIF cell parameter in line: _cell_length_a  invalid`],
      [`a zero _cell_length_a`, `data_test\n${cell5.replace(`5.000`, `0`)}\n${site_loop}\nC1 C 0 0 0`, `CIF cell has non-positive edge lengths: [0, 5, 5, 90, 90, 90]`],
      // `.` / `?` mean unset, so the cell is missing rather than corrupt
      [`an unset _cell_length_a`, `data_test\n${cell5.replace(`5.000`, `?`)}\n${site_loop}\nC1 C 0 0 0`, `Insufficient cell parameters in CIF file`],
      // no label or type-symbol column names an element (pymatgen rejects the file too); column 0
      // was read as the label, inventing a sulfur atom from refinement flag `S`
      [`neither _atom_site_label nor _atom_site_type_symbol`, `data_test\n${cell5}\nloop_\n_atom_site_refinement_flags\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z\nS 0 0 0`, `CIF atom-site loop has neither _atom_site_type_symbol nor _atom_site_label`],
    ])(`should reject a CIF with %s`, (_test_name, content, expected_error) => {
      expect(() => parse_cif(content)).toThrow(expected_error)
    })

    // A row with a non-numeric coordinate is dropped; `#` comments and unknown tags between
    // rows are skipped rather than ending the loop
    // oxfmt-ignore
    test.each([
      [`a non-numeric coordinate`, `Si1  Si  abc  0.000  0.000\nO1   O   0.250  0.250  0.250`, [`O`]],
      [`comments and unknown tags`, `Si1  Si  0.000  0.000  0.000\n# Comment in loop\nO1   O   0.250  0.250  0.250\n_unknown_tag  value\nH1   H   0.500  0.500  0.500`, [`Si`, `O`, `H`]],
    ])(`keeps parsing a CIF with %s`, (_name, rows, expected) => {
      const result = parse_cif(`data_test\n# Comment\n${cell5}\n${site_loop}\n${rows}`)
      expect(result.sites.map((site) => site.species[0].element)).toStrictEqual(expected)
    })

    // `.` and `?` are CIF's "inapplicable"/"unknown" placeholders, both meaning occu 1
    // oxfmt-ignore
    test.each([[`0`, 0], [`0.25`, 0.25], [`.`, 1], [`?`, 1], [undefined, 1]])(
      `preserves occupancy token %p as %p`,
      (token, expected) => {
        const loop = atom_site_loop(`label`, ...fract_xyz, ...(token ? [`occupancy`] : []))
        const cif = `data_occupancy\n${cell5}\n${loop}\nH1 0 0 0 ${token ?? ``}`
        expect(parse_cif(cif).sites[0]?.species[0]?.occu).toBe(expected)
      },
    )
  })

  describe(`TiO2 CIF Oxidation State Tests`, () => {
    // oxfmt-ignore
    const expected_coords = [
      [0.5, 0.5, 0.0], [0.0, 0.0, 0.5], [0.69567869, 0.69567869, 0.5],
      [0.19567869, 0.80432131, 0.0], [0.80432131, 0.19567869, 0.0], [0.30432131, 0.30432131, 0.5],
    ]

    test(`parses TiO2 CIF`, () => {
      const result = parse_cif(tio2_cif)
      const { a, b, c, alpha, beta, gamma, volume } = result.lattice
      const [len_a, len_c] = [4.59983732, 2.95921356]
      expect_vec3_close([a, b, c, alpha, beta, gamma], [len_a, len_a, len_c, 90, 90, 90], 8)
      expect(volume).toBeCloseTo(len_a ** 2 * len_c, 6)
      // labels kept verbatim (the file numbers from 0), oxidation states read from the
      // charged type symbols (Ti4+, O2-)
      const ti = { element: `Ti`, occu: 1, oxidation_state: 4 }
      const oxygen = { element: `O`, occu: 1, oxidation_state: -2 }
      expect(result.sites.map(({ label, species }) => [label, species])).toStrictEqual([
        ...[`Ti0`, `Ti1`].map((label) => [label, [ti]]),
        ...[`O2`, `O3`, `O4`, `O5`].map((label) => [label, [oxygen]]),
      ])
      result.sites.forEach((site, idx) => expect_vec3_close(site.abc, expected_coords[idx]))
      expect_sites_reconstruct(result)
    })

    test(`should normalize decorated _atom_type_symbol in _atom_type_number_in_cell loop`, () => {
      const cif_with_decorated_symbols = `data_test_decorated_symbols
${cell5}
loop_
_atom_type_symbol
_atom_type_oxidation_number
_atom_type_number_in_cell
_atom_type_scat_dispersion_real
_atom_type_scat_dispersion_imag
Sn2+ 2 2 0.0 0.0
Fe3+ 3 1 0.0 0.0
O2- -2 3 0.0 0.0
${site_loop}
Sn1 Sn2+ 0.0 0.0 0.0
Sn2 Sn2+ 0.5 0.5 0.5
Fe1 Fe3+ 0.25 0.25 0.25
O1 O2- 0.75 0.75 0.25
O2 O2- 0.25 0.75 0.75
O3 O2- 0.75 0.25 0.75`

      const result = parse_cif(cif_with_decorated_symbols)
      // decorated symbols must normalize to match the _atom_type_number_in_cell counts
      expect(element_counts(result)).toStrictEqual({ Sn: 2, Fe: 1, O: 3 })
    })

    // A charged type symbol decorates the species (pymatgen's CifWriter writes `Ag+`, `O2-`,
    // `Fe2.5+`); a group symbol's charge (`NO3-`, `NH4+`) belongs to no single element
    // `Fe0+` is a decorated zero charge, as pymatgen's CifWriter writes it
    // oxfmt-ignore
    test.each([
      [`Ag+`, `Ag`, 1], [`O2-`, `O`, -2], [`FE3+`, `Fe`, 3], [`Fe2.5+`, `Fe`, 2.5], [`Fe0+`, `Fe`, 0],
      [`Zr`, `Zr`, undefined], [`NO3-`, `N`, undefined], [`NH4+`, `N`, undefined],
      [`ND4+`, `N`, undefined], [`NO+`, `N`, undefined], [`NO2+`, `N`, undefined],
      [`NO2-`, `N`, undefined], [`HO-`, `O`, undefined], [`OD-`, `O`, undefined],
      [`H2O`, `O`, undefined], [`D2O`, `O`, undefined],
      // anion groups carry no positive charge, so these are the Co3+, Po4+ and Ho3+ ions, but
      // hydroxide carries a charge
      [`CO3+`, `Co`, 3], [`PO4+`, `Po`, 4], [`HO3+`, `Ho`, 3], [`HO`, `Ho`, undefined],
      // unless the two letters spell an element that forms no ions (copernicium, nobelium)
      [`CN+`, `C`, undefined], [`NO3+`, `N`, undefined],
      // sign-first symbols are not the CIF convention: undecorated without a loop, as in pymatgen
      [`O-2`, `O`, undefined], [`Fe+2`, `Fe`, undefined],
    ])(`reads type symbol %s as %s with oxidation state %s`, (symbol, element, ox) => {
      const result = parse_cif(`data_t\n${cell5}\n${site_loop}\nX1 ${symbol} 0 0 0`)
      const expected =
        ox === undefined ? { element, occu: 1 } : { element, occu: 1, oxidation_state: ox }
      expect(result.sites[0].species).toStrictEqual([expected])
    })

    // _atom_type_oxidation_number decorates by the row's exact type symbol (else element), as
    // in pymatgen, winning over a charged symbol's rounded value
    test.each([
      [`bare symbol`, `${site_loop}\nFe1 Fe 0 0 0`, `Fe 3`, 3],
      [`label-only row`, `${label_loop}\nFe1 0 0 0 1`, `Fe 3`, 3],
      [`charged symbol`, `${site_loop}\nFe1 Fe2+ 0 0 0`, `Fe2+ 3`, 3],
      [
        `rounded charged symbol`,
        `${site_loop}\nFe1 Fe2.67+ 0 0 0`,
        `Fe2.67+ 2.6666666666666665`,
        2.6666666666666665,
      ],
      [`sign-first symbol`, `${site_loop}\nFe1 Fe+2 0 0 0`, `Fe+2 2`, 2],
      // an unset type symbol (`?`) leaves the label's element to key the lookup
      [`unset type symbol`, `${site_loop}\nFe1 ? 0 0 0`, `Fe 3`, 3],
      // pymatgen also strips loop keys to `Fe`, reading a plain Fe next to Fe3+ as Fe3+
      [
        `bare symbol with only a charged key`,
        `${site_loop}\nFe1 Fe 0 0 0`,
        `Fe3+ 3`,
        undefined,
      ],
    ])(`_atom_type_oxidation_number decorates a %s`, (_desc, atoms, atom_type, ox) => {
      const types = `loop_\n_atom_type_symbol\n_atom_type_oxidation_number\n${atom_type}`
      const result = parse_cif(`data_t\n${cell5}\n${types}\n${atoms}`)
      expect(result.sites[0].species).toStrictEqual([
        { element: `Fe`, occu: 1, ...(ox && { oxidation_state: ox }) },
      ])
    })
  })

  describe(`CIF Parser Edge Cases`, () => {
    // 4 Å cubic cell with a label-only atom-site loop
    const cell4 = cif_cell(4)
    const label_cif = (...rows: string[]) =>
      `\ndata_test\n${cell4}\n${label_loop}\n${rows.join(`\n`)}\n`

    // oxfmt-ignore
    test.each([
      [`complex labels`, [`site1_Fe_center 0.0 0.0 0.0 1.0`, `site2_Cu_surface 0.5 0.5 0.5 1.0`], [`Fe`, `Cu`], [`site1_Fe_center`, `site2_Cu_surface`]],
      // Xx1 names no element: skipped with a warning rather than drawn as He
      [`an invalid element symbol`, [`Fe1 0.0 0.0 0.0 1.0`, `Xx1 0.5 0.5 0.5 1.0`], [`Fe`], [`Fe1`]],
    ])(`should infer elements from labels with %s`, (_name, rows, elements, labels) => {
      const result = parse_cif(label_cif(...rows))
      expect(result.sites.map((site) => site.species[0].element)).toStrictEqual(elements)
      expect(result.sites.map((site) => site.label)).toStrictEqual(labels)
      expect(result.lattice.volume).toBe(64.0)
    })

    // Without a label column sites are named `${element}${idx + 1}` like every other parser
    test(`names sites by element and index when the loop has no _atom_site_label`, () => {
      const loop = `loop_\n_atom_site_type_symbol\n_atom_site_fract_x\n_atom_site_fract_y\n_atom_site_fract_z`
      const result = parse_cif(`data_test\n${cell4}\n${loop}\nFe 0 0 0\nO 0.5 0.5 0.5`)
      expect(result.sites.map((site) => site.label)).toStrictEqual([`Fe1`, `O2`])
    })
  })

  // Rows sharing a position are ONE disordered site (as in pymatgen): same-element rows sum,
  // and an image landing on the same row's earlier image is dropped, not doubled
  test(`merges CIF rows at one position into a disordered site and expands them by symmetry`, () => {
    const ops = [`x, y, z`, `-x, -y, -z`, `x+1/2, y+1/2, z+1/2`]
    const mixed_occupancy_cif = `data_mixed_occupancy
${cif_cell(5.5)}
${symop_rows(ops, `_space_group_symop_operation_xyz`)}
${atom_site_loop(`label`, `occupancy`, ...fract_xyz, `type_symbol`)}
   Na1        0.7500  0.000000      0.000000      0.000000     Na
   K1         0.2500  0.000000      0.000000      0.000000     K
   Cl1        0.3000  0.250000      0.250000      0.250000     Cl
   I1         0.5000  0.250000      0.250000      0.250000     I
   Fe1        0.4000  0.500000      0.000000      0.000000     Fe
   Fe2        0.6000  0.500000      0.000000      0.000000     Fe`

    const result = parse_cif(mixed_occupancy_cif)
    expect(result.lattice.a).toBeCloseTo(5.5, 8)
    const species_at = (abc: number[]) =>
      result.sites
        .find((site) => site.abc.every((coord, axis) => Math.abs(coord - abc[axis]) < 1e-9))
        ?.species.map(({ element, occu }) => `${element}:${occu}`)
    // Na/K: (0,0,0) is its own inversion image; the translation adds (1/2,1/2,1/2). Cl/I:
    // inversion gives (3/4,3/4,3/4), the translation lands on both again. Two Fe rows (e.g.
    // Fe2+/Fe3+) sum into one fully occupied Fe species
    // oxfmt-ignore
    const positions = [[0, 0, 0], [0.5, 0.5, 0.5], [0.25, 0.25, 0.25], [0.75, 0.75, 0.75], [0.5, 0, 0], [0, 0.5, 0.5]]
    expect(positions.map(species_at)).toStrictEqual([
      ...[1, 2].map(() => [`Na:0.75`, `K:0.25`]),
      ...[1, 2].map(() => [`Cl:0.3`, `I:0.5`]),
      ...[1, 2].map(() => [`Fe:1`]),
    ])
    expect(result.sites).toHaveLength(6)
  })

  // Same-element rows overlapping past full occupancy list one atom twice (summing gave
  // Na:2): the larger occupancy is kept with a warning. A differently charged later row (Na
  // after Na+) is dropped even when its occupancy is larger (Na+ 0.6 then Na 0.9 keeps 0.6)
  const na = (occu: number, oxidation_state?: number) => [
    oxidation_state === undefined
      ? { element: `Na`, occu }
      : { element: `Na`, occu, oxidation_state },
  ]
  const symops = `loop_\n_symmetry_equiv_pos_as_xyz\n'x,y,z'\n'x+1/2,y+1/2,z'`
  // oxfmt-ignore
  test.each([
    [`${symops}\n${label_loop}\nNa1 0 0 0 1\nNa2 0.5 0.5 0 0.9`, [[[0, 0, 0], na(1)], [[0.5, 0.5, 0], na(1)]]],
    [`${site_loop}\n_atom_site_occupancy\nNa1 Na+ 0 0 0 1\nNa2 Na 0 0 0 1`, [[[0, 0, 0], na(1, 1)]]],
    [`${site_loop}\n_atom_site_occupancy\nNa1 Na+ 0 0 0 0.6\nNa2 Na 0 0 0 0.9`, [[[0, 0, 0], na(0.6, 1)]]],
  ])(
    `keeps one full occupancy when same-element rows overlap past it %#`,
    (loops, expected) => {
      const warn_spy = spy_warnings()
      const result = parse_cif(`data_t\n${cell5}\n${loops}`)
      expect(result.sites.map((site) => [site.abc, site.species])).toStrictEqual(expected)
      const overlap_warnings = warn_spy.mock.calls.filter(([msg]) =>
        String(msg).includes(`same-element rows overlap`),
      )
      expect(overlap_warnings).toHaveLength(1)
      expect(overlap_warnings[0][0]).toContain(`kept the first row's species`)
    },
  )

  test(`parses ICSD-like CIF with specific symmetry format`, () => {
    const icsd_cif = `data_global
_cell_length_a 9.378(5)
_cell_length_b 7.488(5)
_cell_length_c 6.513(5)
_cell_angle_alpha 90.
_cell_angle_beta 91.15(5)
_cell_angle_gamma 90.
_cell_volume 457.27
_cell_formula_units_Z 2
_symmetry_space_group_name_H-M 'P 1 n 1'
_symmetry_Int_Tables_number 7
_refine_ls_R_factor_all 0.071
loop_
_symmetry_equiv_pos_site_id
_symmetry_equiv_pos_as_xyz
1 'x+1/2, -y, z+1/2'
2 'x, y, z'
loop_
_atom_type_symbol
_atom_type_oxidation_number
Sn2+ 2
As4+ 4
Se2- -2
${atom_site_loop(`label`, `type_symbol`, `symmetry_multiplicity`, `Wyckoff_symbol`, ...fract_xyz, `B_iso_or_equiv`, `occupancy`, `attached_hydrogens`)}
Sn1 Sn2+ 2 a 0.5270(2) 0.3856(2) 0.7224(3) 0.0266(4) 1. 0
As1 As4+ 2 a 0.6836(4) 0.1608(5) 0.8108(6) 0.0067(7) 1. 0
Se1 Se2- 2 a 0.4898(4) 0.7511(6) 0.8491(6) 0.0110(6) 1. 0`
    const result = parse_cif(icsd_cif)
    // 3 unique sites × 2 symmetry operations
    expect(element_counts(result)).toStrictEqual({ Sn: 2, As: 2, Se: 2 })
    expect(result.lattice.a).toBeCloseTo(9.378, 3)
    expect(result.lattice.beta).toBeCloseTo(91.15, 2)
    // Sn1's image under the translation-carrying op 'x+1/2, -y, z+1/2', wrapped into the cell
    expect(rounded_abc(result.sites)).toContainEqual([0.027, 0.6144, 0.2224])
  })

  // GitHub issue #226: compound symmetry operations like x-y, -x+y
  test(`parses CIF with compound symmetry operations (x-y, -x+y) correctly`, () => {
    // P-3 space group has compound expressions: '-y, x-y, z', 'y, -x+y, -z', etc.
    // oxfmt-ignore
    const ops = [`x, y, z`, `-x, -y, -z`, `-y, x-y, z`, `y, -x+y, -z`, `-x+y, -x, z`, `x-y, x, -z`]
    const cif = `data_CsKB8
${cif_cell(6.6611, 6.6611, 8.184, [90, 90, 120])}
loop_
 _symmetry_equiv_pos_site_id
 _symmetry_equiv_pos_as_xyz
${ops.map((op, idx) => `  ${idx + 1} '${op}'`).join(`\n`)}
${atom_site_loop(`type_symbol`, `label`, `symmetry_multiplicity`, ...fract_xyz, `occupancy`)}
  Cs Cs0 1 0.0 0.0 0.0 1.0
  K K1 1 0.0 0.0 0.5 1.0
  B B2 6 0.09755 0.50299 0.28944 1.0
  B B3 2 0.33333333 0.66666667 0.76943 1.0
  O O4 6 0.1244 0.66629 0.7146 1.0
  O O5 6 0.17015 0.73729 0.29321 1.0
  F F6 2 0.33333333 0.66666667 0.94541 1.0`
    const result = parse_cif(cif)
    // Formula: Cs1 K1 B8 O12 F2 = 24 sites
    expect(element_counts(result)).toStrictEqual({ Cs: 1, K: 1, B: 8, O: 12, F: 2 })
    expect(result.lattice.gamma).toBeCloseTo(120, 1)
  })

  // Published coordinates are rounded, so the images of an atom on a 3-fold axis land a few
  // 1e-4 apart
  test.each([`0.33333333`, `0.33333`, `0.3333`, `0.333`])(
    `merges symmetry images of hcp Mg at x = %s into 2 sites`,
    (third) => {
      const two_thirds = (1 - Number(third)).toFixed(third.length - 2)
      const ops = `x,y,z -y,x-y,z -x+y,-x,z -x,-y,z+1/2 y,-x+y,z+1/2 x-y,x,z+1/2`.split(` `)
      const cif = `data_Mg
${cif_cell(3.2094, 3.2094, 5.2108, [90, 90, 120])}
${symop_rows(ops)}
${site_loop}
Mg1 Mg ${third} ${two_thirds} 0.25`
      const result = parse_cif(cif)
      expect(result.sites.map((site) => site.label)).toStrictEqual([`Mg1`, `Mg1_1`])
      const abcs = result.sites.map(({ abc }) => abc.map((coord) => Number(coord.toFixed(2))))
      // oxfmt-ignore
      expect(abcs).toStrictEqual([[0.33, 0.67, 0.25], [0.67, 0.33, 0.75]])
    },
  )

  // Rows straddling the boundary merge exactly below the 0.05 Å minimum-image tolerance for
  // 2 and 3 buckets per axis, a normal cell and a 3e5 Å cell with coarsened buckets
  test.each(
    [0.12, 0.16, 5, 3e5].flatMap((len) => [
      [len, 0.049, 1],
      [len, 0.051, 2],
    ]),
  )(`cell %s A: rows %s A apart across the boundary give %i site(s)`, (len, sep, n_sites) => {
    for (const axis of [0, 1, 2]) {
      const row = (label: string, frac: number) =>
        `${label}1 ${label} ${[0.5, 0.5, 0.5].with(axis, frac).join(` `)}`
      const rows = `${row(`Fe`, 1 - sep / (2 * len))}\n${row(`Co`, sep / (2 * len))}`
      const { sites } = parse_cif(`data_x\n${cif_cell(len)}\n${site_loop}\n${rows}`)
      expect(sites.map((site) => site.species.map((spec) => spec.element))).toStrictEqual(
        n_sites === 1 ? [[`Fe`, `Co`]] : [[`Fe`], [`Co`]],
      )
    }
  })

  // Half an S atom beside the mirror at z = 1/4 of a 4 Å cell, 8 |z - 1/4| Å from its image:
  // the two merge into one site, which then holds both halves
  // oxfmt-ignore
  test.each([
    // multiplicity column, z, occupancies of the resulting sites
    [`2`, 0.2475, [1]], [`2`, 0.2495, [1]], [`2`, 0.24, [0.5, 0.5]], [`1`, 0.25, [0.5]],
    [`2`, 0.25, [0.5]], // the site symmetry order, which SHELXL-97 wrote under that tag
    // unlisted: rounding and split positions are told apart at 0.02 Å
    [``, 0.2475, [1]], [``, 0.2495, [0.5]], [``, 0.25, [0.5]],
  ])(`a half-occupied atom of multiplicity '%s' at z = %s beside a mirror gives sites %j`, (multiplicity, coord_z, expected) => {
    const columns = [`label`, `type_symbol`, ...fract_xyz, `occupancy`, ...(multiplicity ? [`symmetry_multiplicity`] : [])]
    const cif = `data_x\n${cif_cell(6, 7, 4)}\n${symop_rows([`x,y,z`, `x,y,1/2-z`])}\n${atom_site_loop(...columns)}\nS1 S 0.4 0.4 ${coord_z} 0.5 ${multiplicity}`
    expect(parse_cif(cif).sites.map(({ species }) => species[0].occu)).toStrictEqual(expected)
  })

  // P1 CIF with a 5 Å cubic cell whose symop loop and single atom-site row are supplied
  const p1_cif = (ops: string[], atom_row: string) =>
    `data_test\n${cell5}\n_space_group_name_H-M_alt 'P 1'\n_space_group_IT_number 1\n\n${symop_rows(ops, `_space_group_symop_operation_xyz`)}\n\n${site_loop}\n${atom_row}`

  test(`handles symmetry operations with dangling operators correctly`, () => {
    // oxfmt-ignore
    const dangling_ops = [
      `x, y, z`, `x+1/2, y+1/2, z+1/2`, `x+1/2+, y+1/2, z+1/2`, `x+1/2, y+1/2+, z+1/2`,
      `x+1/2, y+1/2, z+1/2+`, `x+1/2-, y+1/2, z+1/2`, `x+1/2, y+1/2-, z+1/2`, `x+1/2, y+1/2, z+1/2-`,
    ]
    // Dangling operators contribute 0, so every op is either the identity or the body-center
    // translation: exactly the original site plus one translated copy, no NaN sites
    const result = parse_cif(p1_cif(dangling_ops, `Na Na 0.000 0.000 0.000`))
    const abcs = result.sites
      .map((site) => site.abc)
      .toSorted((abc_1, abc_2) => abc_1[0] - abc_2[0])
    // oxfmt-ignore
    expect(abcs).toStrictEqual([[0, 0, 0], [0.5, 0.5, 0.5]])
  })

  test(`parses PF-sd-1601634 CIF with correct oxygen count`, () => {
    const result = parse_cif(pf_sd_1601634_cif)
    // 4 oxygen sites (no symmetry ops, so no expansion): the OH2 (0.655) and OH (0.345)
    // rows share one position and merge into a single fully occupied O site
    const oxygen_sites = result.sites.filter((site) => site.species[0].element === `O`)
    const oxygen_labels = oxygen_sites.map((site) => site.label)
    expect(oxygen_labels.toSorted()).toStrictEqual([`O1`, `O2`, `O3`, `OH2`])
    for (const site of oxygen_sites) {
      expect(site.species).toStrictEqual([{ element: `O`, occu: 1 }])
    }

    // 4 O + 1 As + 1 disordered Zn/Fe/Pb + 1 Pb
    expect(result.sites).toHaveLength(7)
    const mixed = result.sites.find((site) => site.species.length === 3)
    // oxfmt-ignore
    expect(mixed?.species.map(({ element, occu }) => [element, occu])).toStrictEqual([
      [`Zn`, 0.645], [`Fe`, 0.345], [`Pb`, 0.01],
    ])
    expect(result.lattice.a).toBeCloseTo(9.143, 3)
    expect(result.lattice.b).toBeCloseTo(6.335, 3)
    expect(result.lattice.c).toBeCloseTo(7.598, 3)
    expect(result.lattice.beta).toBeCloseTo(115.07, 2)
  })

  // Per-element counts match _atom_type_number_in_cell or pymatgen (Li10GeP2S12: 16 ops, 4
  // disordered Ge/P sites; IRMOF-1: 192 ops, 7 unique sites)
  // oxfmt-ignore
  test.each([
    [`P24Ru4H252C296S24N16`, ru_p_complex_cif, { C: 296, H: 252, N: 16, P: 24, Ru: 4, S: 24 }, {}, 0, 0],
    [`Li10GeP2S12`, li10gep2s12_cif, { Li: 28, Ge: 4, P: 2, S: 24 }, { a: 8.694, c: 12.599, alpha: 90 }, 2, 4],
    [`IRMOF-1`, mof_issue_127, { Zn: 32, O: 104, C: 192, H: 96 }, { a: 25.832, alpha: 90, volume: 17237.492730368 }, 8, 0],
  ])(`expands %s CIF to its full composition`, (_name, cif, counts, lattice, digits, n_mixed) => {
    const result = parse_cif(cif)
    expect(element_counts(result)).toStrictEqual(counts)
    for (const [param, value] of Object.entries(lattice)) {
      expect(result.lattice[param as `a`], param).toBeCloseTo(value, digits)
    }
    expect(result.sites.every((site) => site.xyz.every(Number.isFinite))).toBe(true)
    const mixed = result.sites.filter((site) => site.species.length === 2)
    expect(mixed.map(({ species }) => species.map(({ element, occu }) => `${element}:${occu}`)))
      .toStrictEqual(Array.from({ length: n_mixed }, () => [`Ge:0.515`, `P:0.485`]))
  })
})

describe(`Phonopy YAML Parser`, () => {
  // AgI cell under `key`; the unit cell's points also carry reduced_to lines
  const agi_cell = (key: string, ag_extra = ``, i_extra = ``) => `${key}:
  lattice:
  - [     4.556340561269590,     0.000000000000000,     0.000000000000000 ]
  - [    -2.278170280634795,     3.945906674352911,     0.000000000000000 ]
  - [     0.000000000000000,     0.000000000000000,     7.446308720723541 ]
  points:
  - symbol: Ag
    coordinates: [  0.333333333333333,  0.666666666666667,  0.001734192635380 ]
    mass: 107.868200${ag_extra}
  - symbol: I
    coordinates: [  0.333333333333333,  0.666666666666667,  0.376708787364615 ]
    mass: 126.904470${i_extra}
`
  const simple_phonopy_yaml = `
phono3py:
  version: 2.3.0
  frequency_unit_conversion_factor: 15.633302

space_group:
  type: "P6_3mc"
  number: 186
  Hall_symbol: "P 6c -2c"

${agi_cell(`primitive_cell`)}
${agi_cell(`unit_cell`, `\n    reduced_to: 1`, `\n    reduced_to: 3`)}`

  // oxfmt-ignore
  it.each([
    // phonon_displacements is a huge block that must be skipped, not parsed, for performance
    [`with phonon_displacements`, `${simple_phonopy_yaml}\nphonon_displacements:\n- # ignored\n  - 0.1\n  - 0.2\n  - 0.3`, 2],
    [`invalid phonopy YAML`, `invalid: yaml: content:`, null],
    [`phonopy YAML without any cells`, `\nphono3py:\n  version: 2.3.0\nspace_group:\n  type: "P6_3mc"\n`, null],
  ])(`should handle %s`, (_name, content, expected_sites) => {
    if (expected_sites === null) expect(() => parse_phonopy_yaml(content)).toThrow(/bad indentation|No valid cells/)
    else expect(parse_phonopy_yaml(content).sites).toHaveLength(expected_sites)
  })

  it(`reads elements, fractional coordinates and masses off the primitive cell`, () => {
    const structure = parse_phonopy_yaml(simple_phonopy_yaml)
    assert(`lattice` in structure, `Failed to parse phonopy YAML`)
    expect(structure.lattice.a).toBeCloseTo(4.55634056126959, 6)
    expect(structure.lattice.volume).toBeGreaterThan(120)
    expect(structure.sites.map((site) => site.species[0].element)).toStrictEqual([`Ag`, `I`])
    expect(structure.sites.map((site) => site.abc)).toStrictEqual([
      [0.333333333333333, 0.666666666666667, 0.00173419263538],
      [0.333333333333333, 0.666666666666667, 0.376708787364615],
    ])
    expect(structure.sites.map((site) => site.properties.mass)).toStrictEqual([
      107.8682, 126.90447,
    ])
    // labelled like every other parser
    expect(structure.sites.map((site) => site.label)).toStrictEqual([`Ag1`, `I2`])
  })

  // Si as phonopy 3.5.1 writes it (a_cubic = 10.26): lengths in physical_unit.length, else in
  // the calculator's unit (QE: Bohr; VASP, also when none is named: Å), as phonopy.load reads it
  const si_yaml = (calculator: string, unit_line: string) => `
phonopy:
  version: "3.5.1"
${calculator && `  calculator: ${calculator}`}
${unit_line}
primitive_cell:
  lattice:
  - [ 0.0, 5.13, 5.13 ] # a
  - [ 5.13, 0.0, 5.13 ] # b
  - [ 5.13, 5.13, 0.0 ] # c
  points:
  - symbol: Si # 1
    coordinates: [ 0.0, 0.0, 0.0 ]
    mass: 28.085500
  - symbol: Si # 2
    coordinates: [ 0.25, 0.25, 0.25 ]
    mass: 28.085500
`
  // oxfmt-ignore
  it.each([
    [`qe`, `physical_unit:\n  atomic_mass: "AMU"\n  length: "au"`, 3.83914, 40.0116, 2.35098],
    [`qe`, ``, 3.83914, 40.0116, 2.35098],
    [`vasp`, `physical_unit:\n  length: "angstrom"`, 7.25492, 270.0114, 4.44271],
    [`vasp`, ``, 7.25492, 270.0114, 4.44271],
    [``, ``, 7.25492, 270.0114, 4.44271],
  ])(`reads phonopy calculator %o, unit %o lengths as Angstrom`, (calculator, unit_line, a, volume, bond) => {
    const { lattice, sites } = parse_phonopy_yaml(si_yaml(calculator, unit_line))
    expect(lattice.a).toBeCloseTo(a, 4)
    expect(lattice.volume).toBeCloseTo(volume, 3)
    expect(Math.hypot(...math.subtract(sites[1].xyz, sites[0].xyz))).toBeCloseTo(bond, 4)
  })

  it(`rejects an unknown phonopy physical_unit.length`, () => {
    expect(() =>
      parse_phonopy_yaml(si_yaml(`vasp`, `physical_unit:\n  length: "nm"`)),
    ).toThrow(`phonopy YAML physical_unit.length "nm" is not au or angstrom`)
  })

  // oxfmt-ignore
  it.each([
    [`AgI phonopy file`, `AgI-fq978185p-phono3py.yaml.gz`, 72],
    [`BeO phonopy file`, `BeO-zw12zc18p-phono3py.yaml.gz`, 64],
    [`simple phonopy YAML`, `phono3py_params.yaml`, 2, simple_phonopy_yaml],
    // no phonopy header and a cell key the old sniffing pattern missed
    [`headerless unit_cell`, `cell.yaml`, 1, `unit_cell:\n  lattice:\n  - [5, 0, 0]\n  - [0, 5, 0]\n  - [0, 0, 5]\n  points:\n  - symbol: Si\n    coordinates: [0, 0, 0]\n    mass: 28.0855\n`],
  ])(`should parse and detect %s`, (_name, filename, expected_sites, content = read_fixture(filename)) => {
    const direct_result = parse_phonopy_yaml(content)
    expect(direct_result.sites).toHaveLength(expected_sites)
    expect(direct_result.lattice.volume).toBeGreaterThan(120)
    // auto-detection must reach the same parser by extension and by content sniffing
    expect(parse_structure_file(content, filename).sites).toHaveLength(expected_sites)
    expect(parse_structure_file(content).sites).toHaveLength(expected_sites)
  })
})

describe(`parse_structure_file`, () => {
  // blob: object URL filenames are extensionless UUIDs, so detection sniffs the content
  // (same bug class as https://github.com/janosh/matterviz/issues/353 for trajectories)
  // oxfmt-ignore
  test.each([
    [`CIF`, `Li10GeP2S12.cif`], [`POSCAR`, `BaTiO3-tetragonal.poscar`], [`pymatgen JSON`, `mp-1.json`],
    [`extxyz`, `quartz.extxyz`], [`phonopy YAML`, `BeO-zw12zc18p-phono3py.yaml.gz`],
  ])(`detects %s content with blob-URL UUID filename`, (_label, fixture) => {
    const content = read_fixture(fixture)
    const result = parse_structure_file(content, `8a3bf2c4-d1e2-4f5a-9b8c-7d6e5f4a3b2c`)
    // content sniffing must land on the same parser the real extension selects
    expect(result).toStrictEqual(parse_structure_file(content, fixture))
    expect(result.sites.length).toBeGreaterThan(0)
  })

  test(`still trusts conflicting extension over content`, () => {
    // CIF content explicitly named .json must not be sniffed as CIF
    const content = read_fixture(`Li10GeP2S12.cif`)
    expect(() => parse_structure_file(content, `data.json`)).toThrow(
      expect.objectContaining({
        message: expect.stringContaining(`Failed to parse structure from 'data.json'`),
        cause: expect.any(SyntaxError),
      }),
    )
  })

  test(`parses nested JSON structure correctly`, () => {
    const filename = `nested-Hf36Mo36Nb36Ta36W36-hcp-mace-omat.json.gz`
    const result = parse_structure_file(read_fixture(filename), filename)
    assert(`lattice` in result)
    expect(result.sites).toHaveLength(180)
    expect(result.sites[0].species[0].element).toBe(`Ta`)
    expect(result.lattice.matrix.every((row) => row.length === 3)).toBe(true)
    expect(result.lattice.volume).toBeCloseTo(3218.0139605153627, 5)
  })

  describe(`comprehensive nested structure parsing`, () => {
    const fe_struct = () => get_dummy_structure(`Fe`, 1, true)
    // oxfmt-ignore
    test.each([
      [`simple object wrapper`, { data: fe_struct() }],
      [`nested object`, { results: { structure: fe_struct() } }],
      [`array wrapper`, [{ structure: fe_struct() }]],
      [`mixed nesting`, { data: [{ item: { structure: fe_struct() } }] }],
      [`deep nesting`, { a: { b: { c: { d: fe_struct() } } } }],
      [`structure array`, { structures: [fe_struct()] }],
      [`multiple items with structure`, [{ id: 1 }, { structure: fe_struct() }]],
      // the first valid structure wins over invalid items before it and valid ones after it
      [`mixed valid/invalid array`, [{ invalid: `data` }, { sites: `not_array` }, fe_struct(), get_dummy_structure(`Cu`, 1, true)]],
    ])(`finds structure in %s`, (_description, wrapper) => {
      const content = JSON.stringify(wrapper)
      const result = parse_structure_file(content, `test.json`)
      expect(detect_structure_type(`test.json`, content)).toBe(`crystal`)
      assert(`lattice` in result)
      expect(result.sites).toHaveLength(1)
      expect(result.sites[0].species[0].element).toBe(`Fe`)
      expect(result.lattice.volume).toBe(125)
    })

    // oxfmt-ignore
    test.each([
      [`empty object`, {}], [`null structure`, { structure: null }], [`invalid sites`, { sites: `not_an_array` }],
      [`empty sites array`, { sites: [] }], [`missing species`, { sites: [{ abc: [0, 0, 0] }] }],
      [`malformed species`, { sites: [{ species: `not_array`, abc: [0, 0, 0] }] }],
      [`missing coordinates`, { sites: [{ species: [{ element: `H` }] }] }],
      [`array of invalid objects`, [{ no_structure: true }, { also_invalid: true }]],
    ])(`throws for %s`, (_description, invalid_data) => {
      expect(() => parse_structure_file(JSON.stringify(invalid_data), `invalid.json`)).toThrow(
        /JSON content does not contain a valid structure format/,
      )
    })

    // depth 100 guards the recursive search against a stack overflow
    test.each([100, 10, 5, 2])(`handles nesting depth %d`, (depth) => {
      let nested_obj: object = fe_struct()
      for (let idx = 0; idx < depth; idx++) nested_obj = { [`level_${idx}`]: nested_obj }
      const result = parse_structure_file(JSON.stringify(nested_obj), `deep.json`)
      expect(result.sites[0].species[0].element).toBe(`Fe`)
    })

    test(`turns raw string species like ['H'] into Species`, () => {
      const raw = { data: { sites: [{ species: [`H`], xyz: [0, 0, 0] }] } }
      const result = parse_structure_file(JSON.stringify(raw), `test.json`)
      expect(result.sites[0].species).toStrictEqual([{ element: `H`, occu: 1 }])
    })
  })

  describe(`JSON structure promotion`, () => {
    const bare_site = (element: string) => ({ species: [{ element }], xyz: [1, 2, 3] })
    const molecule = { sites: [bare_site(`H`)] }
    const data = {
      type: `structures`,
      id: `silicon`,
      attributes: {
        lattice_vectors: cubic_lattice_json(3).matrix,
        cartesian_site_positions: [[0, 0, 0]],
        species_at_sites: [`Si`],
      },
    }
    const empty_data = {
      ...data,
      attributes: { ...data.attributes, cartesian_site_positions: [], species_at_sites: [] },
    }
    test.each([
      [`sibling`, { result: { structure: molecule, data } }, `H`, `molecule`],
      [`own sites`, { result: { ...molecule, data } }, `H`, `molecule`],
      [`root envelope`, { structure: molecule, data }, `Si`, `crystal`],
      [`empty root`, { ...empty_data, structure: molecule }, undefined, `crystal`],
      [`empty root envelope`, { structure: molecule, data: empty_data }, undefined, `crystal`],
    ])(
      `preserves structure precedence with OPTIMADE data in %s`,
      (_placement, input, element, kind) => {
        const content = JSON.stringify(input)
        const structure = parse_structure_file(content, `mixed.json`)
        expect(structure.sites).toHaveLength(element ? 1 : 0)
        expect(structure.sites[0]?.species[0].element).toBe(element)
        expect(detect_structure_type(`mixed.json`, content)).toBe(kind)
      },
    )

    // oxfmt-ignore
    test.each([
      [`simple direct structure`, { sites: [bare_site(`H`)] }],
      [`nested in object`, { structure: { sites: [bare_site(`He`)] } }],
      [`nested in array`, [{ structure: { sites: [bare_site(`Li`)] } }]],
      [`after unrelated lattice metadata`, { metadata: { lattice: cubic_lattice_json(5) }, structure: { sites: [bare_site(`He`)] } }],
      [`before a periodic structure`, [{ sites: [bare_site(`He`)] }, get_dummy_structure(`Fe`, 1, true)]],
      [`after partial OPTIMADE metadata`, { metadata: { type: `structures`, id: `reference`, attributes: { dimension_types: [1, 1, 1] } }, structure: { sites: [bare_site(`H`)] } }],
      [`after empty OPTIMADE metadata`, { metadata: empty_data, structure: molecule }],
    ])(`finds a lattice-free structure %s`, (_description, input) => {
      const content = JSON.stringify(input)
      const result = parse_structure_file(content, `test.json`)
      expect(detect_structure_type(`test.json`, content)).toBe(`molecule`)
      expect(result.sites).toHaveLength(1)
      expect(`lattice` in result).toBe(false)
      // molecules get a placeholder abc so every Site carries both coordinate kinds
      expect(result.sites[0].abc).toStrictEqual([0, 0, 0])
      // and an unlabelled site (old pymatgen Molecule JSON writes only `name`) a label
      expect(result.sites[0].label).toBe(`${result.sites[0].species[0].element}1`)
    })

    test(`derives abc from xyz (and vice versa) when a JSON site carries only one`, () => {
      const lattice = cubic_lattice_json(2)
      const sites = [
        { species: [{ element: `C` }], xyz: [1, 0.5, 3] },
        { species: [{ element: `C` }], abc: [0.25, 0.5, 0.75] },
        // pymatgen's null oxidation state, a disordered site and a bare element symbol
        {
          species: [{ element: `Fe`, occu: 0.5, oxidation_state: null }, `Ni`],
          abc: [0, 0, 0],
        },
      ]
      const result = parse_structure_file(JSON.stringify({ sites, lattice }), `test.json`)
      // xyz outside the cell wraps: abc 1.5 -> 0.5 and xyz is recomputed to match
      expect_vec3_close(result.sites[0].abc, [0.5, 0.25, 0.5], 12)
      expect_vec3_close(result.sites[0].xyz, [1, 0.5, 1], 12)
      expect_vec3_close(result.sites[1].xyz, [0.5, 1, 1.5], 12)
      // Undecorated species (Materials Project dicts carry no oxidation_state, pymatgen may
      // write null) stay undecorated: no oxidation_state key
      const plain = (element: string, occu = 1) => ({ element, occu })
      expect(result.sites.map(({ species }) => species)).toStrictEqual([
        [plain(`C`)],
        [plain(`C`)],
        [plain(`Fe`, 0.5), plain(`Ni`)],
      ])
      // unlabelled sites are named like every other parser's, never left undefined
      expect(result.sites.map(({ label }) => label)).toStrictEqual([`C1`, `C2`, `Fe3`])
    })

    // oxfmt-ignore
    test.each([
      [`no xyz and no lattice`, { sites: [{ species: [{ element: `H` }], abc: [0, 0, 0] }] }, `JSON site 1 has no xyz and the structure has no lattice`],
      [`a site without coordinates`, { sites: [bare_site(`H`), { species: [{ element: `H` }] }], lattice: cubic_lattice_json(2) }, `JSON site 2 has neither abc nor xyz coordinates`],
      [`a molecule with a missing Cartesian component`, { sites: [{ species: [`H`], xyz: [1, 2] }] }, `JSON site 1 xyz must contain 3 finite numbers`],
      [`a crystal with a null fractional component`, { sites: [{ species: [`H`], abc: [0, null, 0] }], lattice: cubic_lattice_json(2) }, `JSON site 1 abc must contain 3 finite numbers`],
      [`a crystal with a string among its redundant Cartesian coordinates`, { sites: [{ ...bare_site(`H`), xyz: [0, `1`, 0] }], lattice: cubic_lattice_json(2) }, `JSON site 1 xyz must contain 3 finite numbers`],
      [`a site without species`, { sites: [bare_site(`H`), { abc: [0, 0, 0] }], lattice: cubic_lattice_json(2) }, `JSON site 2 has no species`],
      [`an unknown element symbol`, { sites: [{ species: [`Xx`], abc: [0, 0, 0] }], lattice: cubic_lattice_json(2) }, `JSON site 1 has an invalid species: "Xx"`],
      [`an empty species array`, { sites: [bare_site(`H`), { species: [], abc: [0, 0, 0] }], lattice: cubic_lattice_json(2) }, `JSON site 2 has no species`],
      [`an unknown element in a species object`, { sites: [{ species: [{ element: `Xx`, occu: 1 }], abc: [0, 0, 0] }], lattice: cubic_lattice_json(2) }, `JSON site 1 has an invalid species: {"element":"Xx","occu":1}`],
      [`a species object without element`, { sites: [{ species: [{ occu: 1 }], abc: [0, 0, 0] }], lattice: cubic_lattice_json(2) }, `JSON site 1 has an invalid species: {"occu":1}`],
      // pymatgen writes a DummySpecies as {"element": "X", "oxidation_state": 0.0, ...}
      [`a pymatgen DummySpecies`, { sites: [{ species: [{ element: `X`, oxidation_state: 0, spin: null, occu: 1 }], abc: [0, 0, 0] }], lattice: cubic_lattice_json(2) }, `(X is not an element (pymatgen DummySpecies are not supported))`],
      // string values used to pass and crash CIF export (toFixed) or write `FeNaN-`
      [`a string occu`, { sites: [{ species: [{ element: `Fe`, occu: `0.5` }], abc: [0, 0, 0] }], lattice: cubic_lattice_json(2) }, `JSON site 1 has an invalid species: {"element":"Fe","occu":"0.5"} (occu must be a finite number >= 0)`],
      [`a negative occu`, { sites: [bare_site(`H`), { species: [{ element: `Fe`, occu: -0.5 }], abc: [0, 0, 0] }], lattice: cubic_lattice_json(2) }, `JSON site 2 has an invalid species: {"element":"Fe","occu":-0.5} (occu must be a finite number >= 0)`],
      [`a string oxidation_state`, { sites: [{ species: [{ element: `Fe`, occu: 1, oxidation_state: `2+` }], abc: [0, 0, 0] }], lattice: cubic_lattice_json(2) }, `(oxidation_state must be a finite number or null)`],
      [`2-row lattice matrix`, { sites: [bare_site(`H`)], lattice: { matrix: [[1, 0, 0], [0, 1, 0]] } }, /Expected 3x3 matrix for JSON lattice matrix, got 2 rows/],
    ])(`fails fast on %s`, (_description, input, message) => {
      expect(() => parse_structure_file(JSON.stringify(input), `test.json`)).toThrow(message)
    })

    // A slab's pbc is what tells the viewer not to draw periodic images through the vacuum,
    // and a charged cell's charge is data: neither is overridden by defaults.
    test(`keeps declared pbc, charge, id and properties`, () => {
      const site = {
        species: [{ element: `Au`, occu: 0.8, oxidation_state: 1 }],
        abc: [0.5, 0.5, 0.5],
        xyz: [1, 1, 1],
        label: `Au1_site`,
        properties: { magnetic_moment: 2.5, custom_data: `test` },
      }
      const structure = {
        sites: [site],
        lattice: { ...cubic_lattice_json(3), pbc: [true, false, true] },
        properties: { formula: `Au`, energy: -5.2 },
        charge: 2,
        id: `mp-1`,
      }
      const result = parse_structure_file(
        JSON.stringify({ result: { structure } }),
        `test.json`,
      )
      assert(`lattice` in result)
      expect(result.lattice.pbc).toStrictEqual([true, false, true])
      expect(result.lattice.volume).toBe(27)
      expect(result.charge).toBe(2)
      expect(result.id).toBe(`mp-1`)
      expect(result.properties).toStrictEqual({ formula: `Au`, energy: -5.2 })
      expect(result.sites[0]).toStrictEqual(site)
    })

    // oxfmt-ignore
    test.each([
      [`malformed JSON`, `{invalid json`], [`completely invalid structure`, `{ "no_structure": true }`],
      [`empty string`, ``], [`only whitespace`, `   \n\t   `],
    ])(`handles invalid input gracefully: %s`, (_description, invalid_content) => {
      expect(() => parse_structure_file(invalid_content, `test.json`)).toThrow(
        `Failed to parse structure from 'test.json'`,
      )
    })
  })
})

const optimade = (
  identifier: string,
  attributes: OptimadeStructure[`attributes`],
): OptimadeStructure => ({ id: identifier, type: `structures`, attributes })

// Minimal OPTIMADE structure (all-Fe sites) from lattice + positions
const optimade_structure_from = (lattice_vectors: number[][], positions: number[][]) =>
  optimade(`test`, {
    lattice_vectors,
    cartesian_site_positions: positions,
    species_at_sites: positions.map(() => `Fe`),
  })

// Cartesian→fractional conversion cases for optimade_to_structure
// oxfmt-ignore
const OPTIMADE_COORD_CASES = [
  { name: `fractional coordinates calculation`, lattice_vectors: [[4.91, 0, 0], [0, 4.91, 0], [0, 0, 5.43]], positions: [[0, 0, 0], [2.455, 2.455, 1.3575]], expected_abc: [[0, 0, 0], [0.5, 0.5, 0.25]] },
  { name: `singular lattice matrix`, lattice_vectors: [[0, 0, 0], [0, 0, 0], [0, 0, 0]], positions: [[0, 0, 0]], expected_abc: [[0, 0, 0]] },
  { name: `dependent lattice vectors fall back to axis lengths`, lattice_vectors: [[5, 0, 0], [5, 0, 0], [0, 0, 7]], positions: [[2.5, 0, 3.5]], expected_abc: [[0.5, 0, 0.5]] },
  { name: `non-orthogonal lattice matrix`, lattice_vectors: [[5, 0, 0], [2.5, 4.33, 0], [1, 1, 4]], positions: [[0, 0, 0], [2.5, 2.165, 2]], expected_abc: [[0, 0, 0], [0.2077367205542725, 0.38452655889145493, 0.5]] },
]

describe(`optimade_to_structure`, () => {
  // oxfmt-ignore
  it.each([
    { name: `crystalline structure with lattice`, first_element: `Si`, attributes: {
      elements: [`Si`, `O`], lattice_vectors: [[4.91, 0, 0], [0, 4.91, 0], [0, 0, 5.43]], species_at_sites: [`Si`, `O`, `O`, `O`],
      cartesian_site_positions: [[0, 0, 0], [2.455, 2.455, 1.3575], [2.455, 0, 2.715], [0, 2.455, 4.0725]],
    } },
    { name: `molecular structure without lattice`, first_element: `O`, attributes: {
      elements: [`H`, `O`], cartesian_site_positions: [[0, 0, 0], [0.957, 0, 0], [0.24, 0.927, 0]], species_at_sites: [`O`, `H`, `H`],
    } },
    // wrappers: OPTIMADE responses nest the structure under `data`, as an object or an array
    { name: `wrapped in a data object`, first_element: `Si`, wrap: (obj: object) => ({ data: obj }), attributes: {
      lattice_vectors: cubic_matrix(4), cartesian_site_positions: [[0, 0, 0], [2, 2, 2]], species_at_sites: [`Si`, `Si`],
    } },
    { name: `wrapped in a data array`, first_element: `C`, wrap: (obj: object) => ({ data: [obj] }), attributes: {
      cartesian_site_positions: [[0, 0, 0]], species_at_sites: [`C`],
    } },
    { name: `periodic data array`, first_element: `Si`, wrap: (obj: object) => ({ data: [obj] }), attributes: {
      lattice_vectors: cubic_matrix(4), cartesian_site_positions: [[0, 0, 0]], species_at_sites: [`Si`],
    } },
    { name: `nested OPTIMADE entry`, first_element: `C`, wrap: (obj: object) => ({ metadata: { lattice: {} }, result: obj }), attributes: {
      cartesian_site_positions: [[0, 0, 0]], species_at_sites: [`C`],
    } },
  ])(`parses $name from JSON`, ({ name, attributes, first_element, wrap = (obj: object) => obj }) => {
    const json = JSON.stringify(wrap({ id: name, type: `structures`, attributes }))
    const result = parse_structure_file(json, `${name}.json`)
    const { lattice_vectors, cartesian_site_positions } = attributes as {
      lattice_vectors?: number[][]
      cartesian_site_positions: number[][]
    }
    expect(result.sites).toHaveLength(cartesian_site_positions.length)
    expect(result.sites[0].species[0].element).toBe(first_element)
    expect(result.id).toBe(name)
    expect(detect_structure_type(`${name}.json`, json)).toBe(lattice_vectors ? `crystal` : `molecule`)
    if (!lattice_vectors) {
      expect(`lattice` in result).toBe(false)
      return
    }
    assert(`lattice` in result)
    expect(result.lattice.matrix).toStrictEqual(lattice_vectors)
    expect(result.lattice.pbc).toStrictEqual([true, true, true])
    expect_sites_reconstruct(result)
  })

  const site_attributes = (...species_at_sites: string[]) => ({
    species_at_sites,
    cartesian_site_positions: species_at_sites.map((_, idx) => [idx, 0, 0]),
  })
  const skipped = `OPTIMADE: skipped 1 site with no chemical element (only vacancy, 'X' or zero probability)`
  const marginal = `OPTIMADE assemblies: each grouped site shows its marginal occupancy (concentration × group probability); which sites occur together is not shown`
  const fe_co = { name: `FeCo`, chemical_symbols: [`Fe`, `Co`], concentration: [0.5, 0.5] }
  // oxfmt-ignore
  it.each([
    { name: `ordered named species`, species: [{ name: `Si1`, chemical_symbols: [`Si`], concentration: [1] }], at_sites: [`Si1`, `Si1`], expected: [[[`Si`, 1]], [[`Si`, 1]]] },
    { name: `names without species list`, at_sites: [`Fe`, `O2`], expected: [[[`Fe`, 1]], [[`O`, 1]]] },
    { name: `one symbol without concentration`, species: [{ name: `C`, chemical_symbols: [`Ti`] }], at_sites: [`C`], expected: [[[`Ti`, 1]]] },
    { name: `mixed Fe/Co`, species: [fe_co], at_sites: [`FeCo`], expected: [[[`Fe`, 0.5], [`Co`, 0.5]]] },
    { name: `element + vacancy`, species: [{ name: `Fe`, chemical_symbols: [`Fe`, `vacancy`], concentration: [0.75, 0.25] }], at_sites: [`Fe`], expected: [[[`Fe`, 0.75]]] },
    { name: `three elements + vacancy, dominant first`, species: [{ name: `BaCaSr`, chemical_symbols: [`vacancy`, `Ba`, `Ca`, `Sr`], concentration: [0.0625, 0.1875, 0.5, 0.25] }],
      at_sites: [`BaCaSr`], expected: [[[`Ca`, 0.5], [`Sr`, 0.25], [`Ba`, 0.1875]]] },
    { name: `repeated symbol merged`, species: [{ name: `A`, chemical_symbols: [`Fe`, `Ni`, `Fe`], concentration: [0.25, 0.25, 0.5] }], at_sites: [`A`], expected: [[[`Fe`, 0.75], [`Ni`, 0.25]]] },
    { name: `X dummy share`, species: [{ name: `FeX`, chemical_symbols: [`Fe`, `X`], concentration: [0.75, 0.25] }], at_sites: [`FeX`], expected: [[[`Fe`, 0.75]]],
      warning: `OPTIMADE: non-chemical 'X' species are not drawn; their share shows as unoccupied` },
    { name: `vacancy-only site`, species: [{ name: `v`, chemical_symbols: [`vacancy`], concentration: [1] }], at_sites: [`Fe`, `v`], expected: [[[`Fe`, 1]]],
      warning: skipped },
    { name: `concentrations past 1`, species: [{ name: `A`, chemical_symbols: [`Fe`, `Co`], concentration: [0.75, 0.5] }], at_sites: [`A`], expected: [[[`Fe`, 0.75], [`Co`, 0.5]]],
      warning: `OPTIMADE: 1 site with species concentrations summing past 1; kept as written` },
    { name: `assemblies scale occupancy`, species: [fe_co], at_sites: [`Fe`, `FeCo`, `O`],
      assemblies: [{ sites_in_groups: [[0], [1, 2]], group_probabilities: [0.25, 0.75] }],
      expected: [[[`Fe`, 0.25]], [[`Fe`, 0.375], [`Co`, 0.375]], [[`O`, 0.75]]],
      warning: marginal },
    // every group certain: nothing is scaled, so nothing to warn about
    { name: `assemblies of certain groups`, at_sites: [`Fe`, `O`], assemblies: [{ sites_in_groups: [[0, 1]], group_probabilities: [1] }],
      expected: [[[`Fe`, 1]], [[`O`, 1]]] },
    { name: `a zero-probability group skipped`, at_sites: [`Fe`, `O`], assemblies: [{ sites_in_groups: [[0], [1]], group_probabilities: [1, 0] }],
      expected: [[[`Fe`, 1]]], warning: [marginal, skipped] },
  ])(`resolves species_at_sites: $name`, ({ species, at_sites, expected, assemblies, warning }) => {
    const warn_spy = spy_warnings()
    const result = optimade_to_structure(
      optimade(`test-species`, { ...site_attributes(...at_sites), species, assemblies }),
    )
    const site_species = result.sites.map((site) => site.species.map(({ element, occu }) => [element, occu]))
    expect(site_species).toStrictEqual(expected)
    expect(warn_spy.mock.calls).toStrictEqual([warning ?? []].flat().map((text) => [text]))
    expect(result.properties).not.toHaveProperty(`assemblies`)
  })

  // oxfmt-ignore
  it.each([
    { sites_in_groups: [[0], [1]], group_probabilities: [0.5, 0.5], ordered_count: null },
    { sites_in_groups: [[0, 1]], group_probabilities: [0.5], ordered_count: null },
    { sites_in_groups: [[0]], group_probabilities: [0.5], ordered_count: 12 },
    { sites_in_groups: [[0], [1]], group_probabilities: [1, 0], ordered_count: 8 },
  ])(`orders assembly $sites_in_groups with probabilities $group_probabilities only when independent`, ({ ordered_count, ...assembly }) => {
    const entry = optimade_structure_from(cubic_matrix(4), [[1, 0, 0], [2, 0, 0]])
    entry.attributes.assemblies = [assembly]
    const structure = optimade_to_structure(entry)
    assert(`lattice` in structure)
    expect(structure.properties?.optimade_correlated_assemblies).toBe(ordered_count === null || undefined)
    const order = () => order_disordered_structure(structure, `8x1x1`, 7)
    if (ordered_count === null) expect(order).toThrow(/correlated OPTIMADE assemblies/)
    else expect(order().structure.sites).toHaveLength(ordered_count)
  })

  const named_species = (
    chemical_symbols: unknown,
    concentration?: number[],
    mass?: number[],
  ) => ({
    ...site_attributes(`A`),
    species: [{ name: `A`, chemical_symbols, concentration, mass }],
  })
  // oxfmt-ignore
  it.each([
    [`missing positions and species`, { elements: [`Fe`] }, /missing cartesian_site_positions or species_at_sites/],
    [`missing species_at_sites`, { cartesian_site_positions: [[0, 0, 0]] }, /missing cartesian_site_positions or species_at_sites/],
    [`mismatched positions and species count`, { cartesian_site_positions: [[0, 0, 0], [1, 1, 1]], species_at_sites: [`Fe`] }, /2 positions but 1 species_at_sites/],
    [`a null species entry`, { cartesian_site_positions: [[0, 0, 0], [1, 0, 0]], species_at_sites: [`Fe`, null] }, /site 2 has no species name/],
    [`a position with too few components`, { cartesian_site_positions: [[0, 0]], species_at_sites: [`Fe`] }, /position 1: expected 3 coordinates, got 2/],
    [`a non-numeric position`, { cartesian_site_positions: [[0, `bad`, 0]], species_at_sites: [`Fe`] }, /position 1: expected 3 finite coordinates/],
    [`a non-finite position`, { cartesian_site_positions: [[Infinity, 0, 0]], species_at_sites: [`Fe`] }, /position 1: expected 3 finite coordinates/],
    [`a 2-row lattice`, { lattice_vectors: [[1, 0, 0], [0, 1, 0]], ...site_attributes(`Fe`) }, /Expected 3x3 matrix for OPTIMADE lattice_vectors, got 2 rows/],
    [`a null lattice row along a periodic direction`, { dimension_types: [1, 1, 1], lattice_vectors: [[1, 0, 0], [0, 1, 0], [null, null, null]], ...site_attributes(`Fe`) }, /lattice_vectors row 3: expected 3 finite coordinates/],
    // malformed species and assemblies: corrupt data throws instead of a guessed site
    [`several symbols without concentration`, named_species([`Fe`, `Co`]), /species 'A' lists 2 chemical_symbols but no concentration/],
    [`concentration length mismatch`, named_species([`Fe`, `Co`], [1]), /species 'A' concentration \[1\] does not match its 2 chemical_symbols/],
    [`mass length mismatch`, named_species([`Fe`], [1], [1, 2]), /species 'A' mass \[1,2\] does not match its 1 chemical_symbols/],
    [`a negative concentration`, named_species([`Fe`, `Co`], [1.5, -0.5]), /species 'A' has invalid concentration -0.5 for 'Co'/],
    [`an unknown chemical symbol`, named_species([`Qq`], [1]), /site 1: 'Qq' is not an element symbol/],
    [`an assembly site out of range`, { ...site_attributes(`Fe`, `Fe`), assemblies: [{ sites_in_groups: [[0], [3]], group_probabilities: [0.5, 0.5] }] }, /assembly 1 lists site index 3 outside 0..1/],
    [`a site in two assembly groups`, { ...site_attributes(`Fe`, `Fe`), assemblies: [{ sites_in_groups: [[0]], group_probabilities: [1] }, { sites_in_groups: [[0, 1]], group_probabilities: [1] }] }, /assembly 2: site index 0 is in more than one group/],
    [`chemical_symbols not a list`, named_species(`Fe`, [1]), /species 'A' chemical_symbols must be a non-empty list, got "Fe"/],
    [`empty chemical_symbols`, named_species([], []), /species 'A' chemical_symbols must be a non-empty list, got \[\]/],
    [`a null assembly`, { ...site_attributes(`Fe`), assemblies: [null] }, /assembly 1 needs sites_in_groups and group_probabilities of equal length/],
    [`assembly length mismatch`, { ...site_attributes(`Fe`, `Fe`), assemblies: [{ sites_in_groups: [[0], [1]], group_probabilities: [1] }] }, /assembly 1 needs sites_in_groups and group_probabilities of equal length/],
    [`2 dimension_types`,
      { dimension_types: [1, 1], lattice_vectors: cubic_matrix(1), ...site_attributes(`Fe`) },
      /dimension_types must list 3 directions, got \[1,1\]/],
  ])(`throws on %s`, (_name, attributes, expected_error) => {
    const entry = optimade(`x`, attributes as OptimadeStructure[`attributes`])
    expect(() => optimade_to_structure(entry)).toThrow(expected_error)
    // Root OPTIMADE errors remain authoritative even if another structure is nested later.
    expect(() => parse_structure_file(JSON.stringify(entry), `x.json`)).toThrow(expected_error)
    expect(() => parse_structure_file(JSON.stringify({ ...entry, structure: get_dummy_structure() }), `x.json`)).toThrow(expected_error)
  })

  // dimension_types sets pbc (it was ignored); a null non-periodic row (which threw) is completed
  const null_row = [null, null, null]
  // oxfmt-ignore
  test.each([
    [`a sheet with a null c row`, [1, 1, 0], [[3, 0, 0], [0, 3, 0], null_row], [true, true, false], [[3, 0, 0], [0, 3, 0], [0, 0, 1]]],
    [`a cluster with all-null rows`, [0, 0, 0], [null_row, null_row, null_row], null, null],
  ])(`reads the periodicity of %s`, (_name, dimension_types, lattice_vectors, pbc, matrix) => {
    const entry = optimade(`dims`, { dimension_types, lattice_vectors, cartesian_site_positions: [[1.5, 1.5, 1.25]], species_at_sites: [`C`] })
    const result = optimade_to_structure(entry)
    expect(detect_structure_type(`dims.json`, JSON.stringify(entry))).toBe(pbc ? `crystal` : `molecule`)
    expect(`lattice` in result && [result.lattice.pbc, result.lattice.matrix]).toStrictEqual(pbc ? [pbc, matrix] : false)
    if (pbc) expect_sites_reconstruct(result)
  })

  it.each(OPTIMADE_COORD_CASES)(
    `should handle $name`,
    ({ lattice_vectors, positions, expected_abc }) => {
      const result = optimade_to_structure(optimade_structure_from(lattice_vectors, positions))
      assert(`lattice` in result, `expected OPTIMADE lattice`)
      expect(result.sites).toHaveLength(positions.length)
      expect(result.lattice.matrix).toStrictEqual(lattice_vectors)
      result.sites.forEach((site, idx) => expect_vec3_close(site.abc, expected_abc[idx], 12))
      expect_sites_reconstruct(result)
    },
  )

  it(`should extract metadata properties from attributes`, () => {
    // Metadata fields that should be preserved in properties
    const metadata = {
      chemical_formula_descriptive: `SiO2`,
      nelements: 2,
      last_modified: `2023-03-11`,
      _mp_stability: { energy_above_hull: 0.0 },
    }
    const result = optimade_to_structure(
      optimade(`mp-7000`, {
        lattice_vectors: cubic_matrix(4.91),
        cartesian_site_positions: [[0, 0, 0]],
        species_at_sites: [`Si`],
        species: [{ name: `Si`, mass: [28.085], concentration: [1.0] }],
        ...metadata,
      }),
    )
    expect(result.id).toBe(`mp-7000`)
    expect(result.properties).toStrictEqual(metadata)
  })

  // a site's mass is its elements' occupancy-weighted mean (vacancy mass 0 ignored), and the
  // concentration lives in each species' occu rather than a site property
  it(`extracts species mass and resolves named species`, () => {
    // oxfmt-ignore
    const result = optimade_to_structure(
      optimade(`test`, {
        lattice_vectors: cubic_matrix(5),
        cartesian_site_positions: [[0, 0, 0], [2.5, 2.5, 2.5], [1, 1, 1]],
        species_at_sites: [`Fe`, `O1`, `D`],
        species: [
          { name: `Fe`, mass: [55.845], concentration: [1.0] },
          { name: `O1`, chemical_symbols: [`O`, `vacancy`], mass: [15.999, 0], concentration: [0.5, 0.5] },
          { name: `D`, chemical_symbols: [`Fe`, `Ni`], mass: [55.845, 58.693], concentration: [0.25, 0.75] },
        ],
      }),
    )
    const summary = result.sites.map(({ species, properties }) => [
      species.map(({ element, occu }) => [element, occu]),
      properties,
    ])
    // oxfmt-ignore
    expect(summary).toStrictEqual([
      [[[`Fe`, 1]], { mass: 55.845 }],
      [[[`O`, 0.5]], { mass: expect.closeTo(15.999, 12) }],
      [[[`Ni`, 0.75], [`Fe`, 0.25]], { mass: expect.closeTo(0.25 * 55.845 + 0.75 * 58.693, 12) }],
    ])
  })
})

describe(`OPTIMADE JSON Detection`, () => {
  const attributes = { cartesian_site_positions: [[0, 0, 0]], species_at_sites: [`Fe`] }
  it.each([
    [`valid OPTIMADE structure`, { id: `test`, type: `structures`, attributes }, true],
    [`OPTIMADE structure array`, [{ id: `test`, type: `structures`, attributes }], true],
    [`missing type field`, { id: `test`, attributes }, false],
    [`wrong type field`, { id: `test`, type: `links`, attributes }, false],
    [`missing id field`, { type: `structures`, attributes }, false],
    [`missing attributes field`, { id: `test`, type: `structures` }, false],
    [`wrapped response with empty data array`, { data: [] }, false],
    [`null value`, null, false],
    [`non-structure JSON`, { name: `test`, value: 123 }, false],
  ])(`should detect %s correctly`, (_name, data, expected) => {
    expect(optimade_structure_from_raw(data) !== null).toBe(expected)
  })
})

describe(`Structure File Detection`, () => {
  // filename recognition only: a YAML/XML/JSON name needs a structure keyword, never a
  // trajectory one
  // oxfmt-ignore
  test.each([
    // structure extensions (any case, optionally compressed) and bare VASP structure files
    [`test.cif`, true], [`test.poscar`, true], [`test.xyz`, true], [`test.extxyz`, true],
    [`test.data`, true], [`test.mmcif`, true], [`structure.cif.gz`, true], [`STRUCTURE.CIF`, true],
    [`POSCAR`, true], [`CONTCAR`, true], [`BaTiO3-tetragonal.poscar`, true], [`日本語.xyz`, true],
    [`${`a`.repeat(1000)}.cif`, true],
    // unsupported VASP run files
    [`INCAR`, false],
    // trajectory extensions, keywords and VASP run outputs never count, even with a structure
    // extension or keyword (vasprun.xml carries `vasp` + .xml)
    [`test.traj`, false], [`test.h5`, false], [`XDATCAR`, false], [`OUTCAR`, false],
    [`vasprun.xml`, false], [`vasprun_relax.xml.gz`, false], [`md.xyz.gz`, false],
    [`relax.extxyz`, false],
    // YAML/XML: structure keyword required
    [`structure.yaml`, true], [`phonopy.yml`, true], [`structure.xml.gz`, true],
    [`AgI-fq978185p-phono3py.yaml.gz`, true],
    [`test.yaml`, false], [`config.yaml.gz`, false], [`test.xml`, false],
    // JSON: strict structure keyword required (so no generic `data`)
    [`structure.json`, true], [`crystal.json.gz`, true], [`phonopy.json`, true],
    [`test.json`, false], [`data.json.gz`, false], [`mp-756175.json`, false],
    // Quantum ESPRESSO and FHI-aims inputs; a generic .in file is not a structure
    [`si.pwi`, true], [`geometry.in`, true], [`Si_geometry.in.next_step`, true],
    [`runs/geometry.in.gz`, true], [`control.in`, false], [`mygeometry.in`, false],
    // no or unknown extension
    [`random.txt`, false], [`test.xyz.backup`, false], [``, false], [`no.extension`, false],
    [`file.xyz.`, false],
  ])(`structure detection: "%s" → %s`, (filename, expected) => {
    expect(is_structure_file(filename)).toBe(expected)
  })
})

describe(`shared numeric coercion`, () => {
  // A blank token is NaN (Number(``) would be 0); parse_coordinate rejects what
  // parse_float_token cannot read as a finite number
  // oxfmt-ignore
  test.each([[`1.5`, 1.5], [`1.0D-3`, 0.001], [`   `, NaN], [``, NaN], [`1.0abc`, NaN]])(
    `parse_float_token(%j) is %d`, (token, expected) => {
    expect(parse_float_token(token)).toBe(expected)
  })

  test.each([`   `, ``, `abc`, `Infinity`, `NaN`])(`parse_coordinate(%j) throws`, (token) => {
    expect(() => parse_coordinate(token)).toThrow(`Invalid coordinate value: '${token}'`)
  })

  // The char-code fast path must round exactly like Number(), compared bit for bit, also on
  // slow-path tokens (mantissas past 2^53, exponents past ±22, Fortran/unicode/hex spellings)
  test(`LineScanner tokenizes like split(/\\s+/) and decodes like parse_float_token`, () => {
    // oxfmt-ignore
    const tokens = [
      `0`, `-0`, `+5`, `1.`, `.5`, `-.5`, `+.5`, `.`, `-`, `+`, `1e3`, `1E-3`, `-2.5e+2`, `1.0D-3`,
      `1.0d+3`, `0x10`, `0b101`, `Infinity`, `-Infinity`, `infinity`, `NaN`, `abc`, `1,5`, `1.0abc`,
      `0.000123`, `123456789012345`, `1234567890123456`, `0.1234567890123456789`, `1e400`, `1e-400`,
      `0e400`, `-0e5`, `9.87654321e-300`, `Fe`, `T`, `In`, `00012`, `1e`, `1e+`, `1e-`, `.e5`, `e5`,
      `--1`, `+-1`, `1.2.3`, `1e5.5`, `1e+0005`, `1e22`, `1e23`, `3e23`, `1e-22`, `1e-23`, `123e-24`,
      `9007199254740991`, `9007199254740992`, `9007199254740993`, `-900719925474099.3e7`,
      `0.30000000000000004`, `-0.0000000000000000000001`, `\u22121.5`, `1.5e\u22123`, `1*^5`,
      `1\u00A0`, `\uFEFF5`,
    ]
    const rng = (seed: number) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
    const random = rng(3)
    for (let idx = 0; idx < 2000; idx++) {
      const digits = Math.floor(random() * 20)
      const magnitude = (random() - 0.5) * 10 ** Math.floor(random() * 50 - 25)
      tokens.push(
        magnitude.toFixed(digits),
        magnitude.toExponential(digits),
        String(magnitude),
      )
    }
    const scanner = new LineScanner()
    const expect_tokens = (chunk: string[]) => {
      for (const [token_idx, token] of chunk.entries()) {
        expect(scanner.str(token_idx)).toBe(token)
        expect(scanner.token_length(token_idx)).toBe(token.length)
        expect(scanner.num(token_idx)).toBe(parse_float_token(token))
      }
      expect(scanner.num(chunk.length)).toBeNaN()
    }
    for (let start = 0; start < tokens.length; start += 7) {
      const chunk = tokens.slice(start, start + 7)
      expect(scanner.scan(`  ${chunk.join(`\t `)}\r`)).toBe(chunk.length)
      expect_tokens(chunk)
    }
    // all of them as one window of a larger text, as TextLines scans its lines
    const text = `1 2\r\n${tokens.join(` `)}\r\n3 4`
    expect(scanner.scan(text, 5, text.length - 5)).toBe(tokens.length)
    expect_tokens(tokens)
    expect(scanner.scan(``)).toBe(0)
    expect(scanner.scan(` \t\r`)).toBe(0)
  })
})

// === ASE JSON database (ase.io.write('x.json', atoms), ASE 3.30 minus user/unique_id/ctime/mtime) ===

const nd = (shape: number[], dtype: string, flat: unknown[]) => ({
  __ndarray__: [shape, dtype, flat],
})
const ase_db = (...rows: Record<string, unknown>[]) => ({
  ...Object.fromEntries(rows.map((row, idx) => [idx + 1, row])),
  ids: rows.map((_row, row_idx) => row_idx + 1),
  nextid: rows.length + 1,
})
const fcc_cell = (half: number) => ({
  array: nd([3, 3], `float64`, [0, half, half, half, 0, half, half, half, 0]),
  __ase_objtype__: `cell`,
})
const pbc_ttt = nd([3], `bool`, [true, true, true])
const complex_dipole = nd([3], `complex128`, [0.1, 0, 0.2, 0, 0.3, 0])
const nacl_row = {
  cell: fcc_cell(2.82),
  numbers: nd([2], `int64`, [11, 17]),
  pbc: pbc_ttt,
  positions: nd([2, 3], `float64`, [0, 0, 0, 2.82, 0, 0]),
}
const nacl_forces = nd([2, 3], `float64`, [0.1, 0, -0.1, -0.1, 0, 0.1])
// oxfmt-ignore
const ase_cu_rows = ase_db(...[0, 1, 2].map((idx) => ({ calculator: `unknown`, calculator_parameters: {}, cell: fcc_cell(1.8 + 0.005 * idx), energy: -3 - idx, numbers: nd([1], `int64`, [29]), pbc: pbc_ttt, positions: nd([1, 3], `float64`, [0, 0, 0]), stress: nd([6], `float64`, [0.01 * (idx + 1), 0.02, 0.03, 0, 0, 0]), ...(idx === 2 && { key_value_pairs: { step: 99 }, dipole: complex_dipole }) })))

describe(`ASE JSON database`, () => {
  type AseCase = [
    string,
    object,
    {
      elements: string[]
      molecule?: true
      pbc?: boolean[]
      matrix_row?: number[]
      site_props?: Record<string, unknown>
    },
  ]
  // oxfmt-ignore
  it.each<AseCase>([
    [`NaCl with forces`, ase_db({ calculator: `unknown`, calculator_parameters: {}, ...nacl_row, energy: -6.5, forces: nacl_forces }), { elements: [`Na`, `Cl`], pbc: [true, true, true], site_props: { force: [0.1, 0, -0.1] } }],
    [`H2O with a zero cell`, ase_db({ cell: nd([3, 3], `float64`, [0, 0, 0, 0, 0, 0, 0, 0, 0]), numbers: nd([3], `int64`, [8, 1, 1]), pbc: nd([3], `bool`, [false, false, false]), positions: nd([3, 3], `float64`, [0, 0, 0.119262, 0, 0.763239, -0.477047, 0, -0.763239, -0.477047]) }), { elements: [`O`, `H`, `H`], molecule: true }],
    [`a Cu slab`, ase_db({ cell: fcc_cell(1.8), numbers: nd([2], `int64`, [29, 29]), pbc: nd([3], `bool`, [true, true, false]), positions: nd([2, 3], `float64`, [0, 0, 5, 0, 0, 7]), tags: nd([2], `int64`, [2, 1]) }), { elements: [`Cu`, `Cu`], pbc: [true, true, false] }],
    [`3 rows (the last is read)`, ase_cu_rows, { elements: [`Cu`], matrix_row: [0, 1.81, 1.81] }],
    [`plain lists`, ase_db({ cell: [[0, 2.82, 2.82], [2.82, 0, 2.82], [2.82, 2.82, 0]], numbers: [11, 17], pbc: [true, false, true], positions: [[0, 0, 0], [2.82, 0, 0]] }),
      { elements: [`Na`, `Cl`], pbc: [true, false, true], matrix_row: [0, 2.82, 2.82] }],
  ])(`reads %s`, (_label, db, { elements, molecule, pbc, matrix_row, site_props }) => {
    const content = JSON.stringify(db)
    const warn = spy_warnings()
    const structure = parse_structure_file(content, `ase.json`)
    expect(warn).not.toHaveBeenCalled()
    expect(structure.sites.map(({ species }) => species[0].element)).toStrictEqual(elements)
    expect(`lattice` in structure).toBe(!molecule)
    expect(detect_structure_type(`ase.json`, content)).toBe(molecule ? `molecule` : `crystal`)
    if (`lattice` in structure) {
      if (pbc) expect(structure.lattice.pbc).toStrictEqual(pbc)
      if (matrix_row) expect(structure.lattice.matrix[0]).toStrictEqual(matrix_row)
    }
    if (site_props) expect(structure.sites[0].properties).toStrictEqual(site_props)
  })

  // a wrong-length forces array is dropped with one warning, from the parse, not detection
  it(`drops forces of the wrong length with a warning`, () => {
    const content = JSON.stringify(
      ase_db({ ...nacl_row, forces: nd([1, 3], `float64`, [0.1, 0, -0.1]) }),
    )
    const warn = spy_warnings()
    expect(detect_structure_type(`ase.json`, content)).toBe(`crystal`)
    expect(warn).not.toHaveBeenCalled()
    const structure = parse_structure_file(content, `ase.json`)
    expect(structure.sites[0].properties).not.toHaveProperty(`force`)
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/Ignoring ASE JSON row 1 forces/),
    )
  })

  // oxfmt-ignore
  it.each([
    [`Z = 0`, ase_db({ ...nacl_row, numbers: nd([2], `int64`, [0, 17]) }), /Unknown atomic number in trajectory data: 0/],
    [`no numbers`, ase_db({ ...nacl_row, numbers: undefined }), /ASE JSON row 1 has no valid numbers/],
    [`a positions length mismatch`, ase_db({ ...nacl_row, positions: nd([1, 3], `float64`, [0, 0, 0]) }), /ASE JSON row 1 has 1 positions for 2 atoms/],
    [`a mixed number/boolean pbc`, ase_db({ ...nacl_row, pbc: nd([3], `bool`, [true, 1, true]) }), /ASE PBC must contain three booleans/],
  ])(`rejects %s`, (_label, db, error) => {
    expect(() => parse_structure_file(JSON.stringify(db), `ase.json`)).toThrow(error)
  })

  // a `step` key-value pair stays metadata like any other key; stress gives the pressure
  // (GPa); an ndarray whose flat data does not fill its shape (complex: real and imaginary
  // parts interleaved) stays encoded rather than reshaped wrong. A single structure keeps it
  // all but the stress magnitudes.
  it(`keeps key-value pairs and derives the pressure`, () => {
    const { metadata } = ase_json_frame(ase_cu_rows, 2, () => {})
    expect(metadata).toMatchObject({ step: 99, energy: -5, dipole: complex_dipole })
    expect(metadata.pressure).toBeCloseTo((-(0.03 + 0.02 + 0.03) / 3) * EV_PER_A3_TO_GPA, 12)
    const { stress_max: _max, stress_frobenius: _frobenius, ...stated } = metadata
    const { properties } = parse_structure_file(JSON.stringify(ase_cu_rows), `ase.json`)
    expect(properties).toStrictEqual(stated)
  })

  // One structure as extXYZ and as an ASE JSON row has one property set: what the file states
  // plus the stress's pressure, no derived series (force_max) and no keys the structure model
  // reads (an extXYZ `bonds=3` crashed the bond wrap)
  // oxfmt-ignore
  it.each([
    [`energy=-6.5`, {}, { energy: -6.5 }],
    [`energy=-6.5 bonds=3 volume=1 cif_symmetry=2 config_type=bulk`, { key_value_pairs: { bonds: 3, volume: 1, cif_symmetry: 2, config_type: `bulk` } }, { energy: -6.5, config_type: `bulk` }],
    [`energy=-6.5 stress="0.03 0 0 0 0.03 0 0 0 0.03"`, { stress: nd([6], `float64`, [0.03, 0.03, 0.03, 0, 0, 0]) }, { energy: -6.5, stress: expect.any(Array), pressure: expect.closeTo(-0.03 * EV_PER_A3_TO_GPA, 12) }],
  ])(`extXYZ %s and its ASE JSON row give one property set`, (info, row, expected) => {
    const xyz = parse_xyz(`2\nLattice="0 2.82 2.82 2.82 0 2.82 2.82 2.82 0" Properties=species:S:1:pos:R:3:forces:R:3 ${info}\nNa 0 0 0 0.1 0 -0.1\nCl 2.82 0 0 -0.1 0 0.1\n`)
    const db = ase_db({ ...nacl_row, energy: -6.5, forces: nacl_forces, ...row })
    const json = parse_structure_file(JSON.stringify(db), `ase.json`)
    expect(xyz.properties).toStrictEqual(expected)
    expect(json.properties).toStrictEqual(xyz.properties)
  })
})

describe(`detect_structure_type`, () => {
  // oxfmt-ignore
  test.each([
    [`structure.json`, `{"lattice": {"a": 5.0}}`, `crystal`],
    [`molecule.json`, `{"sites": []}`, `molecule`],
    [`invalid.json`, `invalid`, `unknown`], [`null.json`, `null`, `unknown`], [`number.json`, `3`, `unknown`],
    ...[`file.cif`, `POSCAR`, `file.poscar`, `Si.vasp`, `STRUCTURE.CIF`, `data.CIF`].map((name) => [name, `any`, `crystal`]),
    ...[`file.ext`, `PHONOPY.YAML`, `test.YML`].map((name) => [name, `content`, `unknown`]),
    // detection shares parse_phonopy_yaml's cell keys: a header without a cell is no structure,
    // a cell without the header is one
    [`file.yaml`, `phonopy:\n  version: 2.0`, `unknown`],
    [`file.yml`, `phono3py:\n  version: 2.0`, `unknown`],
    [`file.yaml`, `unit_cell:\n  lattice: []`, `crystal`],
    [`file.yml`, `phonopy:\n  version: 2.0\nphonon_primitive_cell:\n  lattice: []`, `crystal`],
    [`file.yaml`, `notes:\n  supercell: 2x2x2`, `unknown`],
    [`file.yaml`, `other: content`, `unknown`],
    [`file.xyz`, `3\nLattice="5.0 0.0 0.0"\nH 0.0 0.0 0.0`, `crystal`],
    [`file.xyz`, `3\nwater\nH 0.0 0.0 0.0`, `molecule`],
    [`file.extxyz`, `1\nconfig_type="reference Lattice='8 0 0 0 8 0 0 0 8'"\nH 0 0 0`, `molecule`],
    [`optimade.json`, `{"data":{"attributes":{"lattice_vectors":[[1,0,0],[0,1,0],[0,0,1]]}}}`, `crystal`],
    [`optimade.json`, `{"data": {"attributes": {"dimension_types": [0,0,0]}}}`, `molecule`],
    [`optimade.json`, `{"data": {"attributes": {"dimension_types": [1,1,1]}}}`, `crystal`],
    [`optimade.json`, `{"data": {"attributes": {"nperiodic_dimensions": 0}}}`, `molecule`],
    [`optimade.json`, `{"data": {"attributes": {"nperiodic_dimensions": 3}}}`, `crystal`],
    [`optimade.json`, `{"data":{"type":"structures","id":"partial","attributes":{"dimension_types":[1,1,1]}}}`, `crystal`],
    [`optimade.json`, `{"data":{"type":"structures","id":"partial","attributes":{"dimension_types":[0,0,0]}}}`, `molecule`],
    [`optimade.json`, `{"data":{"type":"structures","id":"partial","attributes":{"nperiodic_dimensions":3}}}`, `crystal`],
    [`molecule.json`, `{"data": {"attributes": {"species": []}}}`, `molecule`],
    // Formats added alongside their parsers; without these every new fixture would
    // show the unknown-file icon in the demo picker
    [`ethanol.mol`, ethanol_mol, `molecule`], [`benzene.sdf`, benzene_sdf, `molecule`],
    [`benzene.mol2`, benzene_mol2, `molecule`],
    [`crystal.mol2`, `@<TRIPOS>MOLECULE\nx\n@<TRIPOS>CRYSIN\n 4 4 4 90 90 90 1 1`, `crystal`],
    [`glycine.pdb`, glycine_pdb, `molecule`], [`NaCl-rocksalt.pdb`, nacl_rocksalt_pdb, `crystal`],
    [`glycine-then-salt.pdb`, `${glycine_pdb.trimEnd()}\n${nacl_rocksalt_pdb}`, `molecule`],
    [`Si-diamond.mmcif`, si_diamond_mmcif, `crystal`],
    [`magnetic.mcif`, `data_x\n_atom_site_fract_x`, `crystal`],
    [`Cu-fcc.lmp`, cu_fcc_lmp, `crystal`], [`water-dimer.data`, water_dimer_data, `crystal`],
    [`Al-fcc.dump`, al_fcc_dump, `crystal`],
    [`not-lammps.data`, `some,csv,file\n1,2,3`, `unknown`],
  ])(`%s -> %s`, (filename, content, expected) => {
    expect(detect_structure_type(filename, content)).toBe(expected)
  })
})

describe(`Coordinate Normalization`, () => {
  // Raw structure JSON with given abc coords for testing normalization;
  // xyz is a placeholder [0,0,0] since it will be recomputed from wrapped abc
  const make_raw_structure = (abc: number[]) => ({
    sites: [make_json_site(`H`, abc)],
    lattice: cubic_lattice_json(5),
  })

  test.each([
    { abc: [-0.3, -0.7, -0.1], expected: [0.7, 0.3, 0.9], name: `negative coords` },
    { abc: [1.2, 1.5, 1.0], expected: [0.2, 0.5, 0.0], name: `coords >= 1` },
    { abc: [-0.5, 1.25, 0.75], expected: [0.5, 0.25, 0.75], name: `mixed out-of-range` },
    { abc: [-2.3, -1.7, -0.9], expected: [0.7, 0.3, 0.1], name: `large negative` },
    { abc: [2.3, 3.7, 1.1], expected: [0.3, 0.7, 0.1], name: `large positive` },
    { abc: [0.25, 0.5, 0.75], expected: [0.25, 0.5, 0.75], name: `already in range` },
    { abc: [1.0, 0.0, 0.5], expected: [0.0, 0.0, 0.5], name: `exactly 1.0 → 0` },
    { abc: [-1.0, 0.5, 0.25], expected: [0.0, 0.5, 0.25], name: `exactly -1.0 → 0` },
  ])(`wraps $name: $abc → $expected`, ({ abc, expected }) => {
    const result = parse_structure_file(JSON.stringify(make_raw_structure(abc)), `test.json`)
    expected.forEach((val, idx) => expect(result.sites[0].abc[idx]).toBeCloseTo(val, 10))
    expect_abc_in_unit_cell(result.sites[0])
  })

  // Test nested pymatgen structures from Materials Project API format.
  // xyz = abc * lattice, e.g. [0.5, 0.5, 0.75] * [[5,0,0],[0,5,0],[0,0,5]] = [2.5, 2.5, 3.75]
  // oxfmt-ignore
  test.each([
    [`output.structure format (MP API)`, (struct: object) => ({ _id: { $oid: `id` }, output: { structure: struct } }), [-0.5, 0.5, -0.25], [0.5, 0.5, 0.75], [2.5, 2.5, 3.75]],
    [`data.materials[].structure format`, (struct: object) => ({ data: { materials: [{ structure: struct }] } }), [1.5, -0.3, 0.8], [0.5, 0.7, 0.8], [2.5, 3.5, 4]],
  ])(`normalizes nested %s`, (_name, wrapper, abc, expected_abc, expected_xyz) => {
    const inner = { charge: 0, lattice: cubic_lattice_json(5), sites: [make_json_site(`Li`, abc)] }
    const result = parse_structure_file(JSON.stringify(wrapper(inner)), `test.json`)
    expect(result.sites).toHaveLength(1)
    expect_vec3_close(result.sites[0].abc, expected_abc, 10)
    expect_vec3_close(result.sites[0].xyz, expected_xyz, 10)
  })

  // hexagonal lattice: a negative b coordinate must wrap without shearing xyz, which a
  // per-axis-length (instead of matrix) conversion would get wrong
  // oxfmt-ignore
  const hex_lattice = (len_a: number, volume: number) => ({
    matrix: [[len_a, 0, 0], [-len_a / 2, (len_a * Math.sqrt(3)) / 2, 0], [0, 0, 6.7]],
    a: len_a, b: len_a, c: 6.7, alpha: 90, beta: 90, gamma: 120, volume,
  })

  const hex_negative_sites = [
    make_json_site(`Y`, [0, -1, 0]),
    make_json_site(`Nb`, [0, -1, -0.5]),
    make_json_site(`B`, [0.5, -0.5, -0.25]),
  ]

  // oxfmt-ignore
  test.each([
    [`single site`, hex_lattice(2.46, 35.13), [make_json_site(`C`, [-0.333333, -0.666667, 0.5])]],
    [`multiple negative-coord sites`, hex_lattice(6.22, 224), hex_negative_sites],
  ])(`wraps and reconstructs xyz for a hexagonal cell with %s`, (_name, lattice, sites) => {
    const result = parse_structure_file(JSON.stringify({ lattice, sites }), `hex.json`)
    assert(`lattice` in result, `expected hexagonal lattice`)
    expect(result.sites).toHaveLength(sites.length)
    for (const site of result.sites) {
      expect_abc_in_unit_cell(site)
      expect_xyz_matches_abc(site, result.lattice.matrix)
    }
  })

  test(`wraps whole and half negative fractional coordinates exactly`, () => {
    const lattice = hex_lattice(6.22, 224)
    const struct = { output: { structure: { lattice, sites: hex_negative_sites } } }
    const result = parse_structure_file(JSON.stringify(struct), `test.json`)
    // [0, -1, 0] → [0, 0, 0], [0, -1, -0.5] → [0, 0, 0.5], [0.5, -0.5, -0.25] → [0.5, 0.5, 0.75]
    expect(result.sites[0].abc).toStrictEqual([0, 0, 0])
    expect(result.sites[1].abc[2]).toBeCloseTo(0.5, 10)
    expect(result.sites[2].abc).toStrictEqual([0.5, 0.5, 0.75])
  })
})

describe(`lattice params derived from matrix-only lattices`, () => {
  // pymatgen's default as_dict() writes the lattice as matrix+pbc only; missing a/b/c etc.
  // flowed NaN into camera auto-fit
  const matrix_only_structure = (extra_lattice: object = {}) => ({
    '@class': `Structure`,
    '@module': `pymatgen.core.structure`,
    lattice: {
      // oxfmt-ignore
      matrix: [[3.887614, 0, 2e-16], [2e-16, -3.887614, -2e-16], [2.5e-15, 2.5e-15, -49.0954]],
      pbc: [true, true, true],
      ...extra_lattice,
    },
    sites: [make_json_site(`O`, [0.5, 0.5, 0.2], { xyz: [1.943807, -1.943807, -9.81908] })],
  })

  // parse_structure_file throws on failure, so only the lattice presence needs guarding
  const parsed_lattice = (input: object) => {
    const result = parse_structure_file(JSON.stringify(input), `test.json`)
    if (!(`lattice` in result)) throw new Error(`expected lattice`)
    return result.lattice
  }

  const identity = (struct: object) => struct
  const wrap_output = (struct: object) => ({ output: { structure: struct } })
  // oxfmt-ignore
  test.each([
    [`direct pymatgen dict (fast path)`, identity, {}],
    [`nested under output.structure`, wrap_output, {}],
    // Deliberately wrong/junk partial params prove the matrix wins over them
    [`partial numeric params`, identity, { a: 1, b: 2 }],
    [`non-numeric params`, identity, { a: `3.9`, b: null, volume: NaN }],
    // fully specified but inconsistent with the matrix: the matrix still wins
    [`inconsistent full params`, identity, { a: 1, b: 2, c: 3, alpha: 90, beta: 90, gamma: 90, volume: 6 }],
  ])(`computes a/b/c/angles/volume for %s`, (_name, wrap, extra_lattice) => {
    const lattice = parsed_lattice(wrap(matrix_only_structure(extra_lattice)))
    expect_vec3_close([lattice.a, lattice.b, lattice.c], [3.887614, 3.887614, 49.0954], 5)
    expect_vec3_close([lattice.alpha, lattice.beta, lattice.gamma], [90, 90, 90], 5)
    expect(lattice.volume).toBeCloseTo(3.887614 * 3.887614 * 49.0954, 2)
  })
})

// === PDB / MOL / SDF / MOL2 / mmCIF / LAMMPS ===

// Bonds as [site_idx_1, site_idx_2, order] triples, sorted for order-independent compare
const bond_tuples = (structure: AnyStructure) =>
  (structure.properties?.bonds ?? [])
    .map((bond) => [bond.site_idx_1, bond.site_idx_2, bond.order] as const)
    .toSorted((bond_a, bond_b) => bond_a[0] - bond_b[0] || bond_a[1] - bond_b[1])

// Fixed-column ATOM record; omitting `element` exercises the atom-name element fallback
const pdb_atom_line = (serial: number, name: string, xyz: readonly number[], element = ``) =>
  `ATOM  ${String(serial).padStart(5)} ${name.padEnd(4)} MOL A   1    ${xyz
    .map((coord) => coord.toFixed(3).padStart(8))
    .join(``)}  1.00  0.00${element ? `          ${element.padStart(2)}` : ``}`

const lammps_dump = (
  box_flags: string,
  columns: string,
  rows: string[],
  bounds: string[] = [`0.0 4.0`, `0.0 4.0`, `0.0 4.0`],
) =>
  // oxfmt-ignore
  [
    `ITEM: TIMESTEP`, `0`, `ITEM: NUMBER OF ATOMS`, `${rows.length}`,
    `ITEM: BOX BOUNDS ${box_flags}`, ...bounds, `ITEM: ATOMS ${columns}`, ...rows,
  ].join(`\n`)

describe(`molecular and LAMMPS structure formats`, () => {
  // oxfmt-ignore
  test.each([
    { file: `ethanol.mol`, text: ethanol_mol, n_sites: 9, elements: [`C`, `C`, `O`] },
    { file: `benzene.sdf`, text: benzene_sdf, n_sites: 12, elements: [`C`, `C`, `C`] },
    { file: `benzene.mol2`, text: benzene_mol2, n_sites: 12, elements: [`C`, `C`, `C`] },
    { file: `glycine.pdb`, text: glycine_pdb, n_sites: 5, elements: [`N`, `C`, `C`] },
    { file: `NaCl-rocksalt.pdb`, text: nacl_rocksalt_pdb, n_sites: 8, elements: [`Na`, `Na`, `Na`], periodic: true },
    { file: `Si-diamond.mmcif`, text: si_diamond_mmcif, n_sites: 8, elements: [`Si`, `Si`, `Si`], periodic: true },
    { file: `Cu-fcc.lmp`, text: cu_fcc_lmp, n_sites: 4, elements: [`Cu`, `Cu`, `Cu`], periodic: true },
    { file: `water-dimer.data`, text: water_dimer_data, n_sites: 6, elements: [`O`, `H`, `H`], periodic: true },
    { file: `Al-fcc.dump`, text: al_fcc_dump, n_sites: 4, elements: [`Al`, `Al`, `Al`], periodic: true },
  ])(`$file parses to $n_sites sites`, ({ text, file, n_sites, elements, periodic = false }) => {
    const result = parse_structure_file(text, file)
    expect(result.sites).toHaveLength(n_sites)
    expect(result.sites.slice(0, 3).map((site) => site.species[0].element)).toStrictEqual(elements)
    expect(`lattice` in result).toBe(periodic)
    if (`lattice` in result) {
      expect_sites_reconstruct(result)
      // Every fixture sits inside its cell, so fractional coordinates must too —
      // negative abc means the parser ignored the box origin and breaks PBC images
      for (const site of result.sites) expect_abc_in_unit_cell(site, 1e-12)
    }
    // Explicit bonds must stay inside the site array (0-based, no off-by-one)
    for (const [idx_1, idx_2] of bond_tuples(result)) {
      expect(Math.min(idx_1, idx_2)).toBeGreaterThanOrEqual(0)
      expect(Math.max(idx_1, idx_2)).toBeLessThan(n_sites)
    }
  })

  // oxfmt-ignore
  test.each([
    // MOL atom numbers are 1-based, site indices 0-based: bond `3 9` becomes [2, 8]
    { file: `ethanol.mol`, text: ethanol_mol, n_bonds: 8, expected: [[0, 1, 1], [2, 8, 1]] },
    // Kekulé benzene: ring bonds alternate double/single, C-H bonds are single
    { file: `benzene.sdf`, text: benzene_sdf, n_bonds: 12, expected: [[0, 1, 2], [1, 2, 1], [5, 11, 1]] },
    // SYBYL `ar` bonds map to the aromatic bond order
    { file: `benzene.mol2`, text: benzene_mol2, n_bonds: 12, expected: [[0, 1, `aromatic`], [0, 5, `aromatic`], [0, 6, 1]] },
    // CONECT lists every bond from both ends; serials 3+5 (C, OXT) become sites 2+4
    { file: `glycine.pdb`, text: glycine_pdb, n_bonds: 4, expected: [[0, 1, 1], [1, 2, 1], [2, 3, 1], [2, 4, 1]] },
    // LAMMPS bond types are force-field types, so every bond is recorded single
    { file: `water-dimer.data`, text: water_dimer_data, n_bonds: 4, expected: [[0, 1, 1], [0, 2, 1], [3, 4, 1], [3, 5, 1]] },
  ])(`$file bond block round-trips to $n_bonds bonds`, ({ file, text, n_bonds, expected }) => {
    const bonds = bond_tuples(parse_structure_file(text, file))
    expect(bonds).toHaveLength(n_bonds)
    for (const bond of expected) expect(bonds).toContainEqual(bond)
  })

  // oxfmt-ignore
  test.each([
    { file: `ethanol.mol`, text: ethanol_mol, site_idx: 0, xyz: [1.1879, -0.3829, 0] },
    { file: `ethanol.mol`, text: ethanol_mol, site_idx: 8, xyz: [-1.9237, 0.3751, 0] },
    { file: `benzene.mol2`, text: benzene_mol2, site_idx: 6, xyz: [2.481, 0, 0] },
    { file: `glycine.pdb`, text: glycine_pdb, site_idx: 4, xyz: [2.089, 1.216, 0] },
    { file: `NaCl-rocksalt.pdb`, text: nacl_rocksalt_pdb, site_idx: 4, xyz: [2.82, 2.82, 2.82] },
    { file: `Si-diamond.mmcif`, text: si_diamond_mmcif, site_idx: 1, xyz: [1.3578, 1.3578, 1.3578] },
    { file: `Cu-fcc.lmp`, text: cu_fcc_lmp, site_idx: 1, xyz: [1.8075, 1.8075, 0] },
    { file: `Al-fcc.dump`, text: al_fcc_dump, site_idx: 3, xyz: [0, 2.025, 2.025] },
  ])(`$file site $site_idx has the file's coordinates`, ({ file, text, site_idx, xyz }) => {
    const site = parse_structure_file(text, file).sites[site_idx]
    const to_4dp = (coords: readonly number[]) => coords.map((coord) => coord.toFixed(4))
    expect(to_4dp(site.xyz)).toStrictEqual(to_4dp(xyz))
  })

  test(`PDB CRYST1 builds the lattice and fractional coordinates`, () => {
    const result = parse_structure_file(nacl_rocksalt_pdb, `NaCl-rocksalt.pdb`)
    assert(`lattice` in result, `expected CRYST1 lattice`)
    expect(result.lattice.a).toBeCloseTo(5.64, 6)
    expect(result.lattice.alpha).toBeCloseTo(90, 6)
    expect_vec3_close(result.sites[4].abc, [0.5, 0.5, 0.5], 3)
  })

  test(`PDB CONECT with a blank central serial is skipped, not shifted`, () => {
    // Columns 7-11 empty: filtering a combined serial list would promote serial 2 into the
    // central slot and bond 2-3, an atom pair the file never connects
    const atoms = [1, 2, 3].map((serial) => pdb_atom_line(serial, ` C  `, [serial, 0, 0], `C`))
    const content = [...atoms, `CONECT         2    3`, `CONECT    1    2`].join(`\n`)
    expect(bond_tuples(parse_structure_file(content, `conect.pdb`))).toStrictEqual([[0, 1, 1]])
  })

  test(`explicit MOL bonds feed the explicit_only bonding strategy`, () => {
    const structure = parse_structure_file(ethanol_mol, `ethanol.mol`)
    const bond_pairs = explicit_only(structure)
    expect(bond_pairs).toHaveLength(8)
    const carbon_bond = bond_pairs.find(
      (bond) => bond.site_idx_1 === 0 && bond.site_idx_2 === 1,
    )
    expect(carbon_bond?.bond_length).toBeCloseTo(1.5121, 3)
  })

  // The occupancy column is refinement metadata, kept as a site property: as species occu
  // it marked PDB atoms partially occupied and made XYZ/POSCAR export refuse them
  // oxfmt-ignore
  test.each([
    [`PDB`, `0.61`, 0.61], [`PDB`, `0.00`, 0], [`mmCIF`, `1.00`, 1], [`mmCIF`, `0.61`, 0.61], [`mmCIF`, `0.00`, 0],
  ])(`%s occupancy %s is site property %s, species stay whole`, (format, token, occupancy) => {
    const content =
      format === `PDB`
        ? glycine_pdb.replace(/ 1\.00 /, ` ${token.padStart(4)} `)
        : `data_x\nloop_\n_atom_site.type_symbol\n_atom_site.Cartn_x\n_atom_site.Cartn_y\n_atom_site.Cartn_z\n_atom_site.occupancy\nN 0.0 0.0 0.0 ${token}`
    const site = parse_structure_file(content, format === `PDB` ? `gly.pdb` : `gly.mmcif`)
      .sites[0]
    expect(site.species).toStrictEqual([{ element: `N`, occu: 1 }])
    expect(site.properties.occupancy).toBe(occupancy)
  })

  test(`PDB keeps residue, chain, occupancy and B-factor per site`, () => {
    const site = parse_structure_file(glycine_pdb, `glycine.pdb`).sites[0]
    const expected = { residue: `GLY`, chain: `A`, occupancy: 1, b_factor: 24.31 }
    expect(site.properties).toStrictEqual(expected)
  })

  test.each([
    [`element column wins`, ` CA `, `FE`, `Fe`],
    [`2-char symbol starting in column 13`, `FE  `, ``, `Fe`],
    [`1-char symbol right-justified into column 14`, ` CA `, ``, `C`],
    [`digit-prefixed hydrogen name`, `1HB `, ``, `H`],
    // A 4-column name starts in column 13 whatever its symbol length, so HG12 is a
    // hydrogen, not mercury
    [`4-character hydrogen name`, `HG12`, ``, `H`],
    [`plain oxygen name`, ` O  `, ``, `O`],
  ])(`PDB element from %s`, (_name, atom_name, element_field, expected) => {
    const content = pdb_atom_line(1, atom_name, [0, 0, 0], element_field)
    const result = parse_structure_file(content, `test.pdb`)
    expect(result.sites[0].species[0].element).toBe(expected)
  })

  // PDB, mmCIF and MOL name hydrogen isotopes D/T, which fell through to the per-index fallback
  test(`element_from_candidates reads D/T as hydrogen and names bad atoms 1-based`, () => {
    const elements = [`D`, `t`].map((symbol) => element_from_candidates([symbol], 1))
    expect(elements).toStrictEqual([`H`, `H`])
    expect(() => element_from_candidates([undefined, `Qq`], 1)).toThrow(
      `Atom 2: 'Qq' is not an element symbol`,
    )
  })

  test(`MOL bond type 4 is aromatic and unsupported query types fall back to single`, () => {
    // bond type 4 is aromatic; 8 ("any") is a query type with no definite order
    const content = `query bonds\n\n\n  3  2  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0\n    1.4000    0.0000    0.0000 C   0  0\n    2.8000    0.0000    0.0000 N   0  0\n  1  2  4  0\n  2  3  8  0\nM  END`
    // oxfmt-ignore
    expect(bond_tuples(parse_structure_file(content, `query.mol`))).toStrictEqual([[0, 1, `aromatic`], [1, 2, 1]])
  })

  test(`MOL V3000 atom and bond blocks parse with non-sequential atom ids`, () => {
    // atom ids 11-13 must map onto site indices 0-2 rather than being used directly
    const content = `water\n  MatterViz          3D\n\n  0  0  0     0  0            999 V3000\nM  V30 BEGIN CTAB\nM  V30 COUNTS 3 2 0 0 0\nM  V30 BEGIN ATOM\nM  V30 11 O 0.0 0.0 0.0 0\nM  V30 12 H 0.9584 0.0 0.0 0\nM  V30 13 H -0.2396 0.9268 0.0 0\nM  V30 END ATOM\nM  V30 BEGIN BOND\nM  V30 1 1 11 12\nM  V30 2 1 11 13\nM  V30 END BOND\nM  V30 END CTAB\nM  END`
    const result = parse_structure_file(content, `water.mol`)
    expect(result.sites.map((site) => site.species[0].element)).toStrictEqual([`O`, `H`, `H`])
    expect_vec3_close(result.sites[1].xyz, [0.9584, 0, 0], 6)
    // oxfmt-ignore
    expect(bond_tuples(result)).toStrictEqual([[0, 1, 1], [0, 2, 1]])
  })

  // Detection and the parser must agree even when a comment or blank line sits between the
  // CRYSIN header and its row (the parser skips those; detection used to regex the next line)
  test.each([
    [`bare`, ``],
    [`commented`, `# a b c alpha beta gamma spgr setting\n\n`],
  ])(`MOL2 CRYSIN section yields a lattice (%s)`, (_kind, preamble) => {
    const content = `@<TRIPOS>MOLECULE\ncrystal\n 1 0 1 0 0\nSMALL\nNO_CHARGES\n\n@<TRIPOS>ATOM\n      1 C1     1.0000 2.0000 3.0000 C.3    1 RES1  0.0000\n@<TRIPOS>CRYSIN\n${preamble} 4.0000 5.0000 6.0000 90.0000 90.0000 90.0000 1 1`
    expect(detect_structure_type(`crystal.mol2`, content)).toBe(`crystal`)
    const result = parse_structure_file(content, `crystal.mol2`)
    assert(`lattice` in result, `expected CRYSIN lattice`)
    expect([result.lattice.a, result.lattice.b, result.lattice.c]).toStrictEqual([4, 5, 6])
    expect_vec3_close(result.sites[0].abc, [0.25, 0.4, 0.5], 6)
    expect_sites_reconstruct(result)
  })

  // MD and docking tools write a 1 1 1 90 90 90 cell for aperiodic systems (VMD an all-zero
  // one), so those parse as molecules; any other cell with a non-positive edge is rejected
  const cell_files: Record<string, (edges: number[]) => string> = {
    pdb: (edges) =>
      `CRYST1${edges.map((len) => len.toFixed(3).padStart(9)).join(``)}  90.00  90.00  90.00 P 1           1\n${pdb_atom_line(1, ` C  `, [1, 2, 3], `C`)}`,
    mol2: (edges) =>
      `@<TRIPOS>MOLECULE\ncrystal\n 1 0 1 0 0\nSMALL\nNO_CHARGES\n\n@<TRIPOS>ATOM\n      1 C1     1.0000 2.0000 3.0000 C.3    1 RES1  0.0000\n@<TRIPOS>CRYSIN\n ${edges.join(` `)} 90 90 90 1 1`,
    mmcif: (edges) =>
      mmcif_cell(1, `Cartn`, [`C 1.0 2.0 3.0`]).replace(
        `_cell.length_a 1\n_cell.length_b 1\n_cell.length_c 1`,
        [`a`, `b`, `c`].map((axis, idx) => `_cell.length_${axis} ${edges[idx]}`).join(`\n`),
      ),
  }
  test.each(
    Object.keys(cell_files).flatMap((format) =>
      [`1 1 1`, `0 0 0`, `0 5 5`].map((edges) => [format, edges] as const),
    ),
  )(`%s cell %s parses as a molecule or throws`, (format, edges) => {
    const filename = `cell.${format}`
    const content = cell_files[format](edges.split(` `).map(Number))
    // detection classes every .mmcif as a crystal by extension alone
    if (format !== `mmcif`) expect(detect_structure_type(filename, content)).toBe(`molecule`)
    if (edges === `0 5 5`) {
      expect(() => parse_structure_file(content, filename)).toThrow(
        `non-positive edge lengths`,
      )
      return
    }
    const result = parse_structure_file(content, filename)
    expect(`lattice` in result).toBe(false)
    expect(result.sites[0].abc).toStrictEqual([0, 0, 0])
  })

  test(`mmCIF dot-notation tags are not swallowed by the CIF parser`, () => {
    // Content sniffing and a .cif extension must both reach parse_mmcif, otherwise the
    // underscore-tag matching in parse_cif fails with "missing coordinates"
    for (const filename of [`Si-diamond.mmcif`, `Si-diamond.cif`, undefined]) {
      const result = parse_structure_file(si_diamond_mmcif, filename)
      expect(result.sites, `filename=${filename}`).toHaveLength(8)
      expect(result.sites[0].properties?.b_factor).toBe(0.35)
    }
  })

  test.each([
    // type_symbol is an element symbol, so `CA` there is calcium and `FE` iron
    [`type_symbol`, `_atom_site.type_symbol`, [`Ca`, `C`, `N`, `Fe`]],
    // label_atom_id is a PDB atom name: `CA` is the alpha carbon, `CB` the beta carbon, and
    // without the PDB's column alignment `FE` can only be read one letter at a time
    [`label_atom_id`, `_atom_site.label_atom_id`, [`C`, `C`, `N`, `F`]],
  ])(`mmCIF reads elements from %s by its own naming rule`, (_name, tag, expected) => {
    const content = `data_x\nloop_\n${tag}\n_atom_site.Cartn_x\n_atom_site.Cartn_y\n_atom_site.Cartn_z\nCA 0.0 0.0 0.0\nCB 1.0 0.0 0.0\nN 2.0 0.0 0.0\nFE 3.0 0.0 0.0`
    const result = parse_structure_file(content, `atoms.mmcif`)
    expect(result.sites.map((site) => site.species[0].element)).toStrictEqual(expected)
  })

  test(`mmCIF cell tags match exactly, so an _esd uncertainty cannot win`, () => {
    // some writers emit the uncertainty before the value it belongs to
    const content = mmcif_cell(5.0, `Cartn`, [`Si 1.0 0.0 0.0`]).replace(
      `_cell.length_a 5`,
      `_cell.length_a_esd 0.001\n_cell.length_a 5`,
    )
    const result = parse_structure_file(content, `esd.mmcif`)
    assert(`lattice` in result)
    expect(result.lattice.a).toBeCloseTo(5, 8)
    expect_vec3_close(result.sites[0].abc, [0.2, 0, 0], 8)
  })

  // A row cut short of the coordinate columns is skipped, not fatal; one only missing
  // trailing columns (here occupancy) still has aligned coordinates and stays
  const occupancy_tags = [`type_symbol`, `Cartn_x`, `Cartn_y`, `Cartn_z`, `occupancy`]
    .map((tag) => `_atom_site.${tag}`)
    .join(`\n`)
  // oxfmt-ignore
  test.each([
    [`a wrapped row`, mmcif_cell(5.0, `Cartn`, [`Si 1.0 0.0 0.0`, `Si 2.0`, `Si 3.0 0.0 0.0`])],
    [`a missing trailing column`, `data_x\nloop_\n${occupancy_tags}\nSi 1.0 0.0 0.0 1.0\nSi 3.0 0.0 0.0`],
    // CIF whitespace is free-form: a blank line inside the loop must not end it
    [`a blank line inside the loop`, mmcif_cell(5.0, `Cartn`, [`Si 1.0 0.0 0.0`, ``, `Si 3.0 0.0 0.0`, `#`])],
    // loop values are a token stream: one line may hold several whole rows
    [`two rows on one line`, mmcif_cell(5.0, `Cartn`, [`Si 1.0 0.0 0.0 Si 3.0 0.0 0.0`])],
    // Both empty and named comments between atom rows belong to the same loop.
    [`a comment inside the loop`, mmcif_cell(5.0, `Cartn`, [`Si 1.0 0.0 0.0`, `# chain B`, `Si 3.0 0.0 0.0`, `#`])],
    [`an empty comment inside the loop`, mmcif_cell(5.0, `Cartn`, [`Si 1.0 0.0 0.0`, `#`, `Si 3.0 0.0 0.0`])],
  ])(`mmCIF keeps only rows reaching the coordinate columns with %s`, (_name, content) => {
    const result = parse_structure_file(content, `rows.mmcif`)
    expect(result.sites.map((site) => site.xyz[0])).toStrictEqual([1, 3])
  })

  // Small-molecule CIF2 spells tags with dots too, but stores fractional coordinates and
  // symops that only the CIF path expands (mmCIF shows deposited coordinates as is)
  test(`dotted small-molecule CIF expands its symops`, () => {
    const content = `${mmcif_cell(5.0, `fract`, [`Fe 0.1 0.2 0.3`])}\nloop_\n_space_group_symop.operation_xyz\n'x,y,z'\n'-x,-y,-z'`
    const result = parse_structure_file(content, `cif2.cif`)
    // oxfmt-ignore
    expect(rounded_abc(result.sites)).toStrictEqual([[0.1, 0.2, 0.3], [0.9, 0.8, 0.7]])
  })

  // A .mmcif name with fractional-only sites is small-molecule CIF2, wrapped like any CIF
  test(`dotted fractional sites in an .mmcif file wrap into the unit cell`, () => {
    const content = mmcif_cell(4.0, `fract`, [`Na 1.25 0.0 0.0`, `Cl 0.5 0.5 0.5`])
    const result = parse_structure_file(content, `test.mmcif`)
    expect(result.sites.map((site) => site.species[0].element)).toStrictEqual([`Na`, `Cl`])
    expect_abc_in_unit_cell(result.sites[0])
    expect_vec3_close(result.sites[0].abc, [0.25, 0, 0], 8)
    expect_vec3_close(result.sites[0].xyz, [1, 0, 0], 8)
    expect_sites_reconstruct(result)
  })

  // Single-type `atomic` LAMMPS data file with the given box lines, mass line and atom rows
  const lammps_data = (box: string[], mass: string, atoms: string[]) =>
    // oxfmt-ignore
    [`# test`, ``, `${atoms.length} atoms`, `1 atom types`, ...box, ``, `Masses`, ``, mass, ``, `Atoms # atomic`, ``, ...atoms].join(`\n`)

  // Elements come from the Masses comment (`# C`), else by mass (26.9815 is Al). The box is
  // restricted triclinic (`xy xz yz` adds a 1 Å tilt on b), shifted by its -2..2 origin, or
  // general triclinic (avec/bvec/cvec + origin), and coordinates move by the box origin
  // oxfmt-ignore
  test.each([
    [`restricted triclinic tilts`, [`0.0 4.0 xlo xhi`, `0.0 4.0 ylo yhi`, `0.0 4.0 zlo zhi`, `1.0 0.0 0.0 xy xz yz`], `1 26.9815`, `1 1 2.0 2.0 2.0`, `Al`, [[4, 0, 0], [1, 4, 0], [0, 0, 4]], [2, 2, 2], [0.375, 0.5, 0.5]],
    [`a shifted box origin`, [`-2.0 2.0 xlo xhi`, `-2.0 2.0 ylo yhi`, `-2.0 2.0 zlo zhi`], `1 12.011  # C`, `1 1 -1.0 0.0 1.0`, `C`, [[4, 0, 0], [0, 4, 0], [0, 0, 4]], [1, 2, 3], [0.25, 0.5, 0.75]],
    [`a general triclinic box origin`, [`4 0 0 avec`, `1 5 0 bvec`, `0.5 0.25 6 cvec`, `-2 -3 -4 abc   origin`], `1 12.011 # C`, `1 1 0.75 -0.375 -1.0`, `C`, [[4, 0, 0], [1, 5, 0], [0.5, 0.25, 6]], [2.75, 2.625, 3], [0.5, 0.5, 0.5]],
    // force-field type names in the comment are not elements: the mass decides
    [`a force-field type CA (aromatic C, not Ca)`, [`0.0 4.0 xlo xhi`, `0.0 4.0 ylo yhi`, `0.0 4.0 zlo zhi`], `1 12.011 # CA`, `1 1 1.0 2.0 3.0`, `C`, [[4, 0, 0], [0, 4, 0], [0, 0, 4]], [1, 2, 3], [0.25, 0.5, 0.75]],
    [`a force-field type os (ether O, not Os)`, [`0.0 4.0 xlo xhi`, `0.0 4.0 ylo yhi`, `0.0 4.0 zlo zhi`], `1 15.999 # os`, `1 1 1.0 2.0 3.0`, `O`, [[4, 0, 0], [0, 4, 0], [0, 0, 4]], [1, 2, 3], [0.25, 0.5, 0.75]],
    // an exactly cased symbol still wins over a reduced-unit mass
    [`an Ar comment over reduced-unit mass 1`, [`0.0 4.0 xlo xhi`, `0.0 4.0 ylo yhi`, `0.0 4.0 zlo zhi`], `1 1.0 # Ar`, `1 1 1.0 2.0 3.0`, `Ar`, [[4, 0, 0], [0, 4, 0], [0, 0, 4]], [1, 2, 3], [0.25, 0.5, 0.75]],
  ])(`LAMMPS data reads %s`, (_name, box, mass, atom, element, matrix, xyz, abc) => {
    const result = parse_structure_file(lammps_data(box, mass, [atom]), `box.lmp`)
    assert(`lattice` in result)
    expect(result.sites[0].species[0].element).toBe(element)
    expect(result.lattice.matrix).toStrictEqual(matrix)
    expect_vec3_close(result.sites[0].xyz, xyz, 8)
    expect_vec3_close(result.sites[0].abc, abc, 8)
    expect_sites_reconstruct(result)
  })

  // Absolute columns need the -2..2 box origin shifted off; scaled ones are cell fractions
  // already relative to it (shifting again would give [3, 4, 5])
  // oxfmt-ignore
  test.each([
    [`x y z`, `-1.0 0.0 1.0`], [`xu yu zu`, `-1.0 0.0 1.0`],
    [`xs ys zs`, `0.25 0.5 0.75`], [`xsu ysu zsu`, `0.25 0.5 0.75`],
    // both present: xsu wins over the absolute triple, so x y z is ignored entirely
    [`x y z xsu ysu zsu`, `-1.0 0.0 1.0 0.25 0.5 0.75`],
    // a lone `xs` is not a scaled triple, so the parser falls back to x/y/z and the
    // origin shift is still required — the old literal `xs` test wrongly skipped it
    [`x y z xs`, `-1.0 0.0 1.0 0.25`],
  ])(`LAMMPS dump %s columns land at the same cell position`, (columns, coords) => {
    const box = Array.from({ length: 3 }, () => `-2.0 2.0`)
    const content = lammps_dump(`pp pp pp`, `id element ${columns}`, [`1 Cu ${coords}`], box)
    const result = parse_structure_file(content, `offset.dump`)
    expect(result.sites).toHaveLength(1)
    expect_vec3_close(result.sites[0].xyz, [1, 2, 3], 8)
    expect_vec3_close(result.sites[0].abc, [0.25, 0.5, 0.75], 8)
    expect_abc_in_unit_cell(result.sites[0])
  })

  // Triclinic dumps write the axis-aligned bounding box, so the origin subtracts the tilt
  // overhang, which only negative tilts make non-zero
  test.each([
    [`positive tilts`, [`-2.0 3.0 1.0`, `-2.0 2.0 0.5`, `-2.0 2.0 0.25`], [2, 2, 2]],
    [`negative tilts`, [`-2.0 3.0 -1.0`, `-2.0 2.0 -0.5`, `-2.0 2.0 -0.25`], [0.5, 1.75, 2]],
  ])(`triclinic LAMMPS dump origin with %s`, (_label, bounds, expected) => {
    const rows = [`1 Cu 0.0 0.0 0.0`]
    const content = lammps_dump(`xy xz yz pp pp pp`, `id element x y z`, rows, bounds)
    const result = parse_structure_file(content, `tri.dump`)
    expect(result.sites).toHaveLength(1)
    expect_vec3_close(result.sites[0].xyz, expected, 8)
    expect_vec3_close(result.sites[0].abc, [0.357142857142857, 0.5, 0.5], 8)
  })

  // Undeclared atom styles are inferred from the column count; a count shared by two styles
  // (6: charge/molecular, 7: full/sphere) by which reading finds a declared type on every row
  const lammps_no_style = (num_atom_types: number, rows: string[], style = ``) =>
    `# no style comment\n\n${rows.length} atoms\n${num_atom_types} atom types\n0.0 4.0 xlo xhi\n0.0 4.0 ylo yhi\n0.0 4.0 zlo zhi\n\nMasses\n\n1 63.546  # Cu\n2 26.9815 # Al\n\nAtoms${style}\n\n${rows.join(
      `\n`,
    )}`

  test.each([
    // id type x y z
    [`atomic from 5 columns`, 1, [`1 1 1.0 1.0 1.0`], [`Cu`]],
    // id type q x y z — a charge of 0 is no atom type, so `molecular` is ruled out
    [`charge from 6 columns`, 2, [`1 2 0.0 1.0 1.0 1.0`], [`Al`]],
    // id mol type x y z — the charge reading would put molecule id 7 in the type column
    [`molecular from 6 columns`, 2, [`1 7 2 1.0 1.0 1.0`], [`Al`]],
    // id type diameter density x y z — the `full` reading finds diameter 1.5, not a type
    [`sphere from 7 columns`, 1, [`1 1 1.5 2.7 1.0 1.0 1.0`], [`Cu`]],
    // id mol type q x y z
    [`full from 7 columns`, 2, [`1 9 2 0.0 1.0 1.0 1.0`], [`Al`]],
  ])(`LAMMPS data infers %s`, (_name, num_atom_types, rows, elements) => {
    const result = parse_structure_file(lammps_no_style(num_atom_types, rows), `test.lmp`)
    expect(result.sites.map((site) => site.species[0].element)).toStrictEqual(elements)
    expect_vec3_close(result.sites[0].xyz, [1, 1, 1], 8)
  })

  // oxfmt-ignore
  test.each([
    // Both readings find a valid type: molecule id 1 is indistinguishable from a charge
    // of 1, and guessing would silently label the atoms from the wrong column
    [`an ambiguous`, 2, [`1 1 1 1.0 1.0 1.0`, `2 1 2 2.0 2.0 2.0`], /both charge and molecular put a valid atom type/],
    // Neither column 2 nor column 3 holds a declared type
    [`an unreadable`, 2, [`1 5 9 1.0 1.0 1.0`], /none of \[charge, molecular\] puts an integer atom type in 1\.\.2/],
    // `sphere` columns declared as `full`: the type column then holds the diameter, which
    // must not be rounded into an invented element
    [`a mis-declared`, 1, [`1 1 1.5 2.7 1.0 1.0 1.0`], /non-integer atom type '1.5' in column 3/, ` # full`],
  ])(`LAMMPS data rejects %s atom style`, (_name, types, rows, expected, style = ``) => {
    expect(() => parse_structure_file(lammps_no_style(types, rows, style), `test.lmp`)).toThrow(expected)
  })

  // write_data writes wrapped coordinates plus `ix iy iz` image flags, added as ix·a + iy·b +
  // iz·c like ASE: ignoring them stretched this 0.7 Å O-H bond to 9.3 Å
  const lammps_images = (flags: string) =>
    `# images\n\n2 atoms\n1 bonds\n2 atom types\n1 bond types\n\n0 10 xlo xhi\n0 10 ylo yhi\n0 10 zlo zhi\n\nMasses\n\n1 15.999\n2 1.008\n\nAtoms # full\n\n1 1 1 -0.8 9.9 5 5 0 0 0\n2 1 2 0.4 0.6 5 5 ${flags}\n\nBonds\n\n1 1 1 2\n`
  test(`LAMMPS data applies image flags so bonds stay intact across the box`, () => {
    const result = parse_structure_file(lammps_images(`1 0 0`), `images.data`)
    assert(`lattice` in result)
    expect(bond_tuples(result)).toStrictEqual([[0, 1, 1]])
    const [oxygen, hydrogen] = result.sites
    // max |a - b| vs ASE positions is 1.8e-15 Å (ASE's 10.600000000000001)
    expect_vec3_close(oxygen.xyz, [9.9, 5, 5], 12)
    expect_vec3_close(hydrogen.xyz, [10.6, 5, 5], 12)
    expect(math.euclidean_dist(oxygen.xyz, hydrogen.xyz)).toBeCloseTo(0.7, 12)
    expect_sites_reconstruct(result)
    expect(() => parse_structure_file(lammps_images(`0.5 0 0`), `images.data`)).toThrow(
      /non-integer image flags '0.5 0 0'/,
    )
  })

  // oxfmt-ignore
  test.each([
    [`pp pp pp`, [true, true, true]], [`pp pp ff`, [true, true, false]], [`ff ff ff`, [false, false, false]],
  ])(`LAMMPS dump box flags %s survive as pbc %j`, (box_flags, expected_pbc) => {
    const content = lammps_dump(box_flags, `id element x y z`, [`1 Cu 1.0 1.0 1.0`])
    const structure = parse_structure_file(content, `test.dump`)
    assert(`lattice` in structure, `expected dump lattice`)
    expect(structure.lattice.pbc).toStrictEqual(expected_pbc)
  })

  test.each([
    [`element column`, `id element xs ys zs`, [`1 H 0.0 0.0 0.0`, `2 He 0.5 0.5 0.5`]],
    // No element column: types read as atomic numbers (ASE's default)
    [`bare numeric types`, `id type xs ys zs`, [`1 1 0.0 0.0 0.0`, `2 2 0.5 0.5 0.5`]],
  ])(`LAMMPS dump reads elements from the %s`, (_label, columns, rows) => {
    const result = parse_structure_file(lammps_dump(`pp pp pp`, columns, rows), `types.dump`)
    expect(result.sites.map((site) => site.species[0].element)).toStrictEqual([`H`, `He`])
    expect_vec3_close(result.sites[1].xyz, [2, 2, 2], 8)
  })
})

describe(`multi-model / multi-record structure files`, () => {
  const pdb_model = (serial: number, xyz: number[]) =>
    `MODEL        ${serial}\n${pdb_atom_line(1, ` C  `, xyz, `C`)}\nENDMDL`
  // res_id is columns 22-27: chain, resSeq and insertion code
  const pdb_conformer = (
    alt_loc: string,
    xyz: number[],
    res_name = `MOL`,
    atom_name = ` CB `,
    res_id = `A   1 `,
  ) => {
    const line = pdb_atom_line(1, atom_name, xyz, `C`)
    return `${line.slice(0, 16)}${alt_loc}${res_name} ${res_id}${line.slice(27)}`
  }
  const pdb_lines = (...lines: Parameters<typeof pdb_conformer>[]) =>
    lines.map((args) => pdb_conformer(...args)).join(`\n`)
  const mmcif_loop = (tags: string[], rows: string[]) =>
    [`data_test`, `loop_`, ...tags.map((tag) => `_atom_site.${tag}`), ...rows].join(`\n`)
  const xyz_tags = [`Cartn_x`, `Cartn_y`, `Cartn_z`]
  // oxfmt-ignore
  const alt_tags = [
    `type_symbol`, `label_atom_id`, `label_alt_id`, `auth_asym_id`, `label_asym_id`, `auth_seq_id`,
    `pdbx_PDB_ins_code`, ...xyz_tags,
  ]
  // frames differ in coordinates as well as count so leakage of frame 2 is visible
  const dump_frame = (num_atoms: number, coord: number) =>
    lammps_dump(
      `pp pp pp`,
      `id element x y z`,
      Array.from(
        { length: num_atoms },
        (_, idx) => `${idx + 1} Cu ${coord} ${coord} ${coord}`,
      ),
    )
  const timed_frame = (num_atoms: number, coord: number) =>
    `ITEM: TIME\n0.5\n${dump_frame(num_atoms, coord)}`
  const mol2_molecule = (element: string) =>
    `@<TRIPOS>MOLECULE\nx\n 1 0 1 0 0\nSMALL\nNO_CHARGES\n@<TRIPOS>ATOM\n      1 ${element}1     1.0000 2.0000 3.0000 ${element}.3    1 RES1  0.0000`
  // oxfmt-ignore
  const sdf_record = (symbol: string, num_atoms: number) => [
    symbol, ``, ``, `  ${num_atoms}  0  0  0  0  0  0  0  0  0999 V2000`,
    ...Array.from({ length: num_atoms }, (_, idx) => `    ${idx}.0000    0.0000    0.0000 ${symbol}   0  0`),
    `M  END`,
  ].join(`\n`)
  const sdf_warning = `SDF contains 2 records; parsed the first and skipped 1`

  // Only the first model / record / frame / conformer of each atom is read
  // oxfmt-ignore
  test.each([
    [`PDB keeps only the first MODEL`, `models.pdb`, `${pdb_model(1, [1, 2, 3])}\n${pdb_model(2, [9, 9, 9])}`, [[`C`, [1, 2, 3]]]],
    [`PDB keeps only alternate location A`, `alt.pdb`, `${pdb_conformer(`A`, [1, 2, 3])}\n${pdb_conformer(`B`, [4, 5, 6])}`, [[`C`, [1, 2, 3]]]],
    // an atom listed only under B/C keeps its first conformer rather than vanishing
    [`PDB keeps the first listed alternate location`, `alt.pdb`, `${pdb_conformer(`B`, [1, 2, 3])}\n${pdb_conformer(`C`, [4, 5, 6])}`, [[`C`, [1, 2, 3]]]],
    // one residue (label_seq_id 1, no auth_seq_id) lists C as B/C and N as A/B: its first
    // listed conformer is B, so N is read from B too rather than mixing conformers per atom
    [`mmCIF keeps each residue's first alternate conformer`, `alt.mmcif`, mmcif_loop([`type_symbol`, `label_atom_id`, `label_alt_id`, `label_seq_id`, ...xyz_tags], [`C C B 1 0.0 0.0 0.0`, `C C C 1 0.5 0.0 0.0`, `N N A 1 1.0 0.0 0.0`, `N N B 1 1.5 0.0 0.0`, `O O . 1 2.0 0.0 0.0`]), [[`C`, [0, 0, 0]], [`N`, [1.5, 0, 0]], [`O`, [2, 0, 0]]]],
    // without auth_seq_id, label_seq_id tells residues 1 and 2 apart
    [`mmCIF falls back to label_seq_id for the residue`, `alt.mmcif`, mmcif_loop([`type_symbol`, `label_atom_id`, `label_alt_id`, `label_seq_id`, ...xyz_tags], [`C C A 1 0.0 0.0 0.0`, `C C B 2 1.0 0.0 0.0`]), [[`C`, [0, 0, 0]], [`C`, [1, 0, 0]]]],
    // microheterogeneity: conformers A/B are different residues at the same resSeq, and
    // ALA's B-only CB must not graft onto GLY
    [`PDB keeps the first residue of a microheterogeneous site`, `micro.pdb`, pdb_lines([`A`, [1, 0, 0], `GLY`, ` N  `], [`A`, [2, 0, 0], `GLY`, ` CA `], [`B`, [4, 0, 0], `ALA`, ` N  `], [`B`, [5, 0, 0], `ALA`, ` CA `], [`B`, [6, 0, 0], `ALA`, ` CB `]), [[`C`, [1, 0, 0]], [`C`, [2, 0, 0]]]],
    // a blank-altLoc OG is the atom; its B row would be a ghost, while B-only CB stays
    [`PDB drops alt locs of an atom that has a blank-altLoc row`, `blank.pdb`, pdb_lines([` `, [0, 0, 0], `SER`, ` OG `], [`B`, [0.6, 0, 0], `SER`, ` OG `], [`B`, [2, 0, 0], `SER`, ` CB `]), [[`C`, [0, 0, 0]], [`C`, [2, 0, 0]]]],
    [`PDB keys alt locs per chain`, `chains.pdb`, pdb_lines([`A`, [1, 0, 0], `MOL`, ` CB `, `A   1 `], [`B`, [2, 0, 0], `MOL`, ` CB `, `B   1 `]), [[`C`, [1, 0, 0]], [`C`, [2, 0, 0]]]],
    [`PDB keys alt locs per insertion code`, `icode.pdb`, pdb_lines([`A`, [1, 0, 0], `MOL`, ` CB `, `A  52 `], [`B`, [2, 0, 0], `MOL`, ` CB `, `A  52A`]), [[`C`, [1, 0, 0]], [`C`, [2, 0, 0]]]],
    [`mmCIF keys alt locs per auth chain`, `chains.mmcif`, mmcif_loop(alt_tags, [`C C A A A 1 ? 0.0 0.0 0.0`, `C C B B A 1 ? 1.0 0.0 0.0`]), [[`C`, [0, 0, 0]], [`C`, [1, 0, 0]]]],
    [`mmCIF keys alt locs per label_asym_id`, `asym.mmcif`, mmcif_loop(alt_tags, [`C C A A A 1 ? 0.0 0.0 0.0`, `C C B A B 1 ? 1.0 0.0 0.0`]), [[`C`, [0, 0, 0]], [`C`, [1, 0, 0]]]],
    [`mmCIF keys alt locs per insertion code`, `icode.mmcif`, mmcif_loop(alt_tags, [`C C A A A 52 ? 0.0 0.0 0.0`, `C C B A A 52 A 1.0 0.0 0.0`]), [[`C`, [0, 0, 0]], [`C`, [1, 0, 0]]]],
    // waters have label_seq_id `.`, so only auth_seq_id tells HOH 101/102/103 apart
    [`mmCIF keeps each water's first alternate conformer`, `water.mmcif`, mmcif_loop([`type_symbol`, `label_atom_id`, `label_alt_id`, `label_comp_id`, `label_seq_id`, `auth_seq_id`, `label_asym_id`, ...xyz_tags], [`O O B HOH . 101 A 0.0 0.0 0.0`, `O O A HOH . 102 A 5.0 0.0 0.0`, `O O B HOH . 102 A 5.5 0.0 0.0`, `O O A HOH . 103 A 9.0 0.0 0.0`]), [[`O`, [0, 0, 0]], [`O`, [5, 0, 0]], [`O`, [9, 0, 0]]]],
    [`mmCIF keeps only the first pdbx_PDB_model_num`, `models.mmcif`, mmcif_loop([`type_symbol`, ...xyz_tags, `pdbx_PDB_model_num`], [`C 0.0 0.0 0.0 1`, `N 1.0 0.0 0.0 1`, `C 5.0 5.0 5.0 2`]), [[`C`, [0, 0, 0]], [`N`, [1, 0, 0]]]],
    [`LAMMPS dump keeps only the first frame`, `traj.dump`, `${dump_frame(2, 1)}\n${dump_frame(3, 3)}`, [[`Cu`, [1, 1, 1]], [`Cu`, [1, 1, 1]]]],
    // frames opening with `ITEM: TIME` split there, not at the TIMESTEP that follows it
    [`LAMMPS dump splits frames at ITEM: TIME`, `timed.dump`, `${timed_frame(2, 1)}\n${timed_frame(3, 3)}`, [[`Cu`, [1, 1, 1]], [`Cu`, [1, 1, 1]]]],
    [`MOL2 keeps the first molecule when a later header is indented`, `two.mol2`, `${mol2_molecule(`C`)}\n  ${mol2_molecule(`N`)}`, [[`C`, [1, 2, 3]]]],
    // writers routinely omit the last `$$$$`, and the record count must not be off by one
    [`SDF keeps the first record of a terminated file`, `multi.sdf`, `${sdf_record(`C`, 1)}\n$$$$\n${sdf_record(`N`, 2)}\n$$$$`, [[`C`, [0, 0, 0]]], sdf_warning],
    [`SDF keeps the first record of an unterminated file`, `multi.sdf`, `${sdf_record(`C`, 1)}\n$$$$\n${sdf_record(`N`, 2)}`, [[`C`, [0, 0, 0]]], sdf_warning],
  ])(`%s`, (_name, filename, content, expected, warning = ``) => {
    const warn_spy = spy_warnings()
    const result = parse_structure_file(content, filename)
    expect(result.sites.map((site) => [site.species[0].element, site.xyz])).toStrictEqual(expected)
    expect(warn_spy.mock.calls.flat().join(` `)).not.toMatch(/truncated/)
    if (warning) expect(warn_spy).toHaveBeenCalledWith(warning)
  })

  // D and T stay H, with the isotope beside it. Labels speak only without a type symbol.
  // oxfmt-ignore
  test.each([
    [`d.pdb`, pdb_atom_line(1, ` D1 `, [0, 0, 0], `D`), `D`],
    [`d.mmcif`, mmcif_loop([`type_symbol`, ...xyz_tags], [`D 0.0 0.0 0.0`]), `D`],
    [`d.sdf`, sdf_record(`D`, 1), `D`],
    [`d.mol2`, mol2_molecule(`T`), `T`],
    [`d.cif`, `data_x\n${cell5}\n${site_loop}\nH1 D1+ 0 0 0`, `D`],
    [`d.cif`, `data_x\n${cell5}\n${site_loop}\nD1 . 0 0 0`, `D`],
    [`h.cif`, `data_x\n${cell5}\n${site_loop}\nD1 H 0 0 0`, undefined],
    [`o.cif`, `data_x\n${cell5}\n${site_loop}\nD1 D2O 0 0 0`, undefined],
  ])(`%s keeps the hydrogen isotope %#`, (filename, content, isotope) => {
    const structure = parse_structure_file(content, filename)
    expect(structure.sites[0].species[0].isotope).toBe(isotope)
    expect(get_element_counts(structure)).toStrictEqual({ [filename === `o.cif` ? `O` : `H`]: 1 })
    const json = JSON.stringify(structure_json_data(structure))
    const [{ species }] = parse_structure_file(json, `d.json`).sites
    expect(species).toStrictEqual(structure.sites[0].species)
  })

  test(`partial deuteration keeps H and D apart on one site`, () => {
    const loop = atom_site_loop(`label`, `type_symbol`, ...fract_xyz, `occupancy`)
    const cif = `data_x\n${cell5}\n${loop}\nH1 H 0 0 0 0.25\nD1 D 0 0 0 0.75`
    const structure = parse_cif(cif)
    // also once exported and read again
    for (const { sites } of [structure, parse_cif(structure_to_cif_str(structure))]) {
      expect(sites.map(({ species }) => species)).toStrictEqual([
        [
          { element: `H`, occu: 0.25 },
          { element: `H`, occu: 0.75, isotope: `D` },
        ],
      ])
      expect(get_element_counts({ sites })).toStrictEqual({ H: 1 })
    }
  })

  // `END` terminates a PDB *entry* and files get concatenated (`cat a.pdb b.pdb`): only the
  // first entry is read, while a lone trailing END is the normal single-entry case
  test.each([
    [`a lone trailing END`, false],
    [`concatenated END-terminated entries`, true],
  ])(`PDB parses only the first entry with %s`, (_name, has_second_entry) => {
    const warn_spy = spy_warnings()
    const entry = (len: number, symbol: string) => [
      `CRYST1${len.toFixed(3).padStart(9).repeat(3)}  90.00  90.00  90.00 P 1           1`,
      pdb_atom_line(1, ` ${symbol}  `, [1, 1, 1], symbol),
      `END`,
    ]
    const content = [...entry(20, `C`), ...(has_second_entry ? entry(5, `O`) : [])].join(`\n`)
    const result = parse_structure_file(content, `entries.pdb`)
    // the O of the second entry must not merge in, nor its 5 Å cell replace the 20 Å one
    expect(result.sites.map((site) => site.species[0].element)).toStrictEqual([`C`])
    assert(`lattice` in result, `Failed to read the first entry's CRYST1 cell`)
    expect(result.lattice.a).toBeCloseTo(20, 6)
    const warning = `PDB contains multiple END-terminated entries; parsed the first`
    expect(warn_spy.mock.calls.flat()).toStrictEqual(has_second_entry ? [warning] : [])
  })
})

// SYBYL dummy (`Du`, not deuterium) and lone-pair (`LP`) rows are no atoms; bonds keep their
// atoms by id, and a lone pair's bond goes with it
test(`MOL2 skips dummy and lone-pair rows`, () => {
  const warn_spy = spy_warnings()
  // oxfmt-ignore
  const content = [
    `@<TRIPOS>MOLECULE`, `x`, ` 5 2 1 0 0`, `SMALL`, `NO_CHARGES`, `@<TRIPOS>ATOM`,
    `1 C1 1.0 2.0 3.0 C.3 1 RES1 0.0`, `2 DU1 0.5 0.0 0.0 Du 1 RES1 0.0`,
    `3 LP1 0.0 0.5 0.0 LP 1 RES1 0.0`, `4 N1 1.0 2.0 4.5 N.3 1 RES1 0.0`,
    // a lone pair reusing N's id must not take the C-N bond with it
    `4 LP2 0.0 0.0 0.5 LP 1 RES1 0.0`,
    `@<TRIPOS>BOND`, `1 1 4 1`, `2 4 3 1`,
  ].join(`\n`)
  const result = parse_structure_file(content, `dummy.mol2`)
  expect(result.sites.map((site) => [site.species[0].element, site.xyz])).toStrictEqual([
    [`C`, [1, 2, 3]],
    [`N`, [1, 2, 4.5]],
  ])
  expect(result.properties?.bonds).toStrictEqual([{ site_idx_1: 0, site_idx_2: 1, order: 1 }])
  // the lone pair's bond goes with it, without a warning about bonds to unknown atoms
  expect(warn_spy.mock.calls).toStrictEqual([
    [`MOL2: skipped non-atom rows of SYBYL type Du, LP`],
  ])
})

describe(`malformed molecular / LAMMPS input records a failure reason`, () => {
  // oxfmt-ignore
  test.each([
    [`PDB without atoms`, `empty.pdb`, `HEADER    NOTHING\nEND\n`, /No ATOM or HETATM records/],
    [`PDB with a truncated coordinate line`, `short.pdb`, `ATOM      1  N   MOL A   1      -1.472\n`, /too short for fixed-column coordinates/],
    [`PDB with an unparsable CRYST1`, `bad-cell.pdb`, `CRYST1    abc    5.640    5.640  90.00  90.00  90.00 P 1\nATOM      1  N   MOL A   1       0.000   0.000   0.000  1.00  0.00           N\n`, /CRYST1 record has invalid cell parameters/],
    [`MOL declaring more atoms than it has`, `short.mol`, `x\n\n\n  5  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0\n`, /atom block truncated/],
    [`MOL with a truncated bond block`, `bonds.mol`, `x\n\n\n  2  3  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0\n    1.0000    0.0000    0.0000 C   0  0\n  1  2  1  0\nM  END\n`, /bond block invalid or truncated/],
    // bond line cut off after its two atom ids: the blank type field must not read as 0
    [`MOL with a bond line missing its type`, `notype.mol`, `x\n\n\n  2  1  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0\n    1.0000    0.0000    0.0000 C   0  0\n  1  2\nM  END\n`, /bond block invalid or truncated/],
    // `bbb` is mandatory in an MDL counts line, so a bare atom count is not "0 bonds"
    [`MOL whose counts line omits the bond count`, `nobonds.mol`, `x\n\n\n  2\n    0.0000    0.0000    0.0000 C   0  0\n    1.0000    0.0000    0.0000 C   0  0\nM  END\n`, /Invalid atom\/bond counts in MOL counts line/],
    [`MOL2 without an ATOM section`, `empty.mol2`, `@<TRIPOS>MOLECULE\nx\n 0 0 0 0 0\nSMALL\nNO_CHARGES\n`, /no @<TRIPOS>ATOM section/],
    [`dotted CIF without coordinate columns`, `no-coords.mmcif`, `data_x\nloop_\n_atom_site.type_symbol\n_atom_site.label_atom_id\nC C1\n`, /No valid atom site loop/],
    [`mmCIF with only some Cartesian columns`, `partial.mmcif`, `data_x\nloop_\n_atom_site.type_symbol\n_atom_site.Cartn_x\nC 1.0\n`, /missing Cartn_x\/y\/z coordinates/],
    [`LAMMPS data without an Atoms section`, `empty.lmp`, `# header only\n\n2 atoms\n1 atom types\n0.0 4.0 xlo xhi\n0.0 4.0 ylo yhi\n0.0 4.0 zlo zhi\n`, /no Atoms section/],
    [`LAMMPS data whose atom count disagrees with its Atoms section`, `count.lmp`, `# mismatch\n\n3 atoms\n1 atom types\n0.0 4.0 xlo xhi\n0.0 4.0 ylo yhi\n0.0 4.0 zlo zhi\n\nAtoms # atomic\n\n1 1 0.0 0.0 0.0\n`, /declares 3 atoms but its Atoms section has 1 rows/],
    [`LAMMPS data with an unknown atom style`, `style.lmp`, `# style\n\n1 atoms\n1 atom types\n0 4 xlo xhi\n0 4 ylo yhi\n0 4 zlo zhi\n\nAtoms # constructor\n\n1 1 0.0 0.0 0.0\n`, /Unsupported LAMMPS atom style 'constructor'/],
    [`LAMMPS data without box bounds`, `nobox.lmp`, `# no box\n\n1 atoms\n1 atom types\n\nAtoms # atomic\n\n1 1 0.0 0.0 0.0\n`, /box bounds/],
    [`LAMMPS data with unreadable tilt factors`, `tilt.lmp`, `# bad tilt\n\n1 atoms\n1 atom types\n0 4 xlo xhi\n0 4 ylo yhi\n0 4 zlo zhi\nabc 0 0 xy xz yz\n\nAtoms # atomic\n\n1 1 0.0 0.0 0.0\n`, /invalid xy xz yz tilt factors: 'abc 0 0'/],
    [`LAMMPS data with a general triclinic box missing its origin`, `general.lmp`, `# no origin\n\n1 atoms\n1 atom types\n4 0 0 avec\n0 4 0 bvec\n0 0 4 cvec\n\nAtoms # atomic\n\n1 1 0.0 0.0 0.0\n`, /requires finite avec, bvec, cvec, and abc origin rows/],
    [`LAMMPS dump without ITEM sections`, `binary.dump`, `\u0000not a text dump\nat all\n`, /no 'ITEM: TIMESTEP' section/],
  ])(`%s`, (_name, filename, content, expected_reason) => {
    expect(() => parse_structure_file(content, filename)).toThrow(expected_reason)
    // The thrown message must name the file so the UI can point at it
    expect(() => parse_structure_file(content, filename)).toThrow(filename)
  })
})
