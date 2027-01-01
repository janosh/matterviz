import type { ElementSymbol } from '#lib/element/index.ts'
import type { Matrix3x3 } from '#lib/math.ts'
import { columns_to_csv } from '#lib/trajectory/analysis.ts'
import { LineScanner, parse_float_token } from '#lib/structure/parsers/shared.ts'
import {
  convert_atomic_numbers,
  create_sampled_frame,
  create_structure,
  element_from_species_label,
  holds_numbers,
  split_lines,
  TextLines,
} from '#lib/trajectory/helpers.ts'
import { read_ndarray_from_view } from '#lib/trajectory/parse/ase.ts'
import { describe, expect, it } from 'vite-plus/test'
import { make_rng } from '../numeric-helpers.ts'

describe(`trajectory helpers`, () => {
  it.each([
    [`0.1 nan inf`, true],
    [`0.1 2 3`, true],
    [`nan 1e309 0`, true], // overflows to Infinity
    [`0.1 x 3`, false],
    // a short line must not reuse token offsets left over from the longer line before it
    [`0.12345 nan`, false],
  ])(`holds_numbers(%j, [0, 1, 2]) is %s`, (line, expected) => {
    const scanner = new LineScanner()
    scanner.scan(`nan nan nan nan`)
    scanner.scan(line)
    expect(holds_numbers(scanner, [0, 1, 2])).toBe(expected)
  })

  it(`columns_to_csv writes one row per index, quotes delimiter/quote/newline keys and pads short columns`, () => {
    const csv = columns_to_csv({
      lag: [1, 2, 3],
      'msd, total': Float64Array.of(0.5, 1),
      'g "Na-Cl"\n': [7],
    })
    expect(csv).toBe(`lag,"msd, total","g ""Na-Cl""\n"\n1,0.5,7\n2,1,\n3,,`)
    expect(columns_to_csv({})).toBe(``)
  })

  it(`create_structure keeps positions and species, fractionalizes skew cells, rejects non-3D positions`, () => {
    const elements: ElementSymbol[] = [`H`, `He`]
    const structure = create_structure(
      // oxfmt-ignore
      [[0, 0, 0], [1, 1, 1]],
      elements,
    )
    // oxfmt-ignore
    expect(structure.sites.map((site) => site.xyz)).toStrictEqual([[0, 0, 0], [1, 1, 1]])
    expect(structure.sites.map((site) => site.species[0].element)).toStrictEqual(elements)
    expect(
      create_sampled_frame(
        new Float64Array([0, 0, 0, 1, 1, 1]),
        [`H`, `Li`, `He`],
        2,
        undefined,
        undefined,
        42,
      ),
    ).toStrictEqual({
      structure,
      step: 42,
      metadata: { total_atoms: 3, render_sample: true, source_atom_indices: [0, 2] },
    })
    expect(() =>
      create_structure(
        // oxfmt-ignore
        [[0, 0], [1, 2, 3]],
        elements,
      ),
    ).toThrow(/Invalid position at site 1/)
    // fractional coordinates follow a non-orthogonal lattice
    const sheared = create_structure(
      [[2, 1, 0]],
      [`H`],
      // oxfmt-ignore
      [[2, 1, 0], [0, 2, 0], [0, 0, 2]],
    )
    expect(`lattice` in sheared && sheared.sites[0].abc).toStrictEqual([1, 0, 0])
  })

  // Number(``) is 0 and parseFloat(`1.0abc`) is 1: both would turn corruption into a coordinate
  it.each([
    [`1.5`, 1.5],
    [`-2e-3`, -0.002],
    [`1.0D-3`, 0.001],
    [`2.5d2`, 250],
    [`1.0abc`, NaN],
    [`1,5`, NaN],
    [``, NaN],
    [undefined, NaN],
  ])(`parse_float_token(%j) is %d`, (token, expected) => {
    expect(parse_float_token(token)).toBe(expected)
  })

  it(`falls back to axis lengths for a singular lattice and warns once per structure`, () => {
    const warnings: string[] = []
    // a zero vector is completed (see complete_lattice_matrix); parallel a and b are not
    const slab: Matrix3x3 = [
      [4, 0, 0],
      [8, 0, 0],
      [0, 0, 4],
    ]
    const structure = create_structure(
      // oxfmt-ignore
      [[1, 2, 0], [3, 1, 0]],
      [`H`, `H`],
      slab,
      undefined,
      undefined,
      (message) => warnings.push(message),
    )
    // oxfmt-ignore
    expect(structure.sites.map((site) => site.abc)).toStrictEqual([[0.25, 0.25, 0], [0.75, 0.125, 0]])
    expect(warnings).toStrictEqual([
      `Singular lattice [[4,0,0],[8,0,0],[0,0,4]], using axis-length fallback for cart→frac`,
    ])
  })

  // oxfmt-ignore
  it.each<[string, number, (view: DataView, offset: number, value: number) => void]>([
    [`float64`, 8, (view, offset, value) => view.setFloat64(offset, value, true)],
    [`float32`, 4, (view, offset, value) => view.setFloat32(offset, value, true)],
    [`int64`, 8, (view, offset, value) => view.setBigInt64(offset, BigInt(value), true)],
    [`int32`, 4, (view, offset, value) => view.setInt32(offset, value, true)],
  ])(`reads 1D and 2D %s arrays with absolute and rebased offsets`, (dtype, bytes_per_element, set_value) => {
    const view = new DataView(new ArrayBuffer(4 * bytes_per_element))
    for (const idx of [0, 1, 2, 3]) set_value(view, idx * bytes_per_element, idx + 1)
    expect(read_ndarray_from_view(view, { ndarray: [[2, 2], dtype, 0] })).toStrictEqual([[1, 2], [3, 4]])
    expect(read_ndarray_from_view(view, { ndarray: [[4], dtype, 0] })).toStrictEqual([[1, 2, 3, 4]])
    expect(read_ndarray_from_view(view, { ndarray: [[2, 2], dtype, 48] }, 48)).toStrictEqual([[1, 2], [3, 4]])
    expect(() => read_ndarray_from_view(view, { ndarray: [[1, 2, 2], dtype, 0] })).toThrow(`Unsupported shape`)
    expect(() => read_ndarray_from_view(view, { ndarray: [[2, 3], dtype, 0] })).toThrow(
      /Out-of-bounds read/,
    )
  })

  it.each([
    { atomic_numbers: [1, 2, 8], expected_symbols: [`H`, `He`, `O`] },
    { atomic_numbers: [26], expected_symbols: [`Fe`] },
    { atomic_numbers: new Float64Array([1, 2, 8]), expected_symbols: [`H`, `He`, `O`] },
    { atomic_numbers: new Float64Array(), expected_symbols: [] },
  ])(`converts known atomic numbers to symbols`, ({ atomic_numbers, expected_symbols }) => {
    expect(convert_atomic_numbers(atomic_numbers)).toStrictEqual(expected_symbols)
  })

  // CIF, CP2K kind and GROMACS species labels name their leading element; two letters win when
  // they spell one (Co, Sn, Cl), and a third letter means the label names none
  // oxfmt-ignore
  it.each([
    [`O1`, `O`], [`Fe1`, `Fe`], [`Sn1`, `Sn`], [`Cl2`, `Cl`], [`Co1`, `Co`], [`C12`, `C`],
    [`O_a`, `O`], [`Fe_hs`, `Fe`], [`Fe2+`, `Fe`], [`OW1`, `O`], [`Hw`, `H`], [`ca1`, `Ca`],
    [`D1`, `H`], [`D+`, `H`], [`Dy1`, `Dy`], [`T1`, undefined],
    [`Water`, undefined], [`Type1`, undefined], [`X`, undefined], [`X1`, undefined],
    [`13C`, undefined], [`_O`, undefined], [``, undefined],
  ])(`element_from_species_label(%j) is %j`, (label, element) => {
    expect(element_from_species_label(label)).toBe(element)
  })

  it.each([999, 0, -1, 1.5, NaN])(`throws for atomic number %s`, (atomic_number) => {
    expect(() => convert_atomic_numbers([atomic_number])).toThrow(
      `Unknown atomic number in trajectory data: ${atomic_number}`,
    )
  })

  // Line-offset index behind the XYZ/XDATCAR/LAMMPS readers: must split exactly like
  // split_lines (trimEnd, `\r\n` or `\n`, a lone `\r` kept) and tokenize each line like the
  // sliced string, whether it holds one string or chunks cut after any of its newlines
  it(`TextLines splits edge cases and random line soup like split_lines, in chunks too`, () => {
    const rng = make_rng(3)
    const alphabet = [`a`, ` `, `\n`, `\r`, `\r\n`, `\t`, `1`]
    const soup = Array.from({ length: 300 }, () =>
      Array.from(
        { length: Math.floor(rng() * 40) },
        () => alphabet[Math.floor(rng() * alphabet.length)],
      ).join(``),
    )
    const edges = [
      ``,
      `a`,
      `  \n a \n\n b \r\n\r\nc\r \n `,
      `x\r\r\ny\rz\n`,
      `\n\n\n`,
      `a\r\nb\r\n`,
      // one long line fills the density sample, so the line buffer starts small and grows
      `${`x`.repeat(2 ** 16)}\n${`a b\n`.repeat(3000)}`,
      // a short-lined head over a long-lined rest must not keep a head-density buffer
      `${`a\n`.repeat(2 ** 15)}${`${`x`.repeat(200)}\n`.repeat(4000)}`,
    ]
    const [scanner, reference] = [new LineScanner(), new LineScanner()]
    const tokens = (line_scanner: LineScanner, count: number): string[] =>
      Array.from({ length: count }, (_, idx) => line_scanner.str(idx))
    for (const text of [...edges, ...soup]) {
      const expected = split_lines(text)
      const newline_ends = [...text.matchAll(/\n/g)].map(({ index }) => index + 1)
      const random_ends = newline_ends.filter(() => rng() < 0.5)
      for (const ends of [null, newline_ends, random_ends]) {
        const chunks = ends
          ? [0, ...ends].map((from, idx) => text.slice(from, ends[idx])).filter(Boolean)
          : text
        const lines = new TextLines(chunks)
        // the retained offset buffer holds at most 1/8 slack past the line count
        const { starts } = lines as unknown as { starts: Uint32Array }
        expect(starts.length).toBeLessThanOrEqual(lines.count + (lines.count >> 3) + 16)
        const indices = Array.from({ length: lines.count }, (_, idx) => idx)
        expect(indices.map((idx) => lines.line(idx))).toStrictEqual(expected)
        // read back to front and in random order too, so chunk lookups also seek backward
        for (const order of [indices.toReversed(), indices.toSorted(() => rng() - 0.5)])
          expect(order.map((idx) => lines.line(idx))).toStrictEqual(
            order.map((idx) => expected[idx]),
          )
        expect(indices.map((idx) => tokens(scanner, lines.scan(scanner, idx)))).toStrictEqual(
          expected.map((line) => tokens(reference, reference.scan(line))),
        )
        expect([lines.line(-1), lines.line(lines.count)]).toStrictEqual([undefined, undefined])
        expect(lines.scan(scanner, lines.count)).toBe(0)
        expect(lines.head(7)).toBe(text.slice(0, 7))
      }
    }
  })
})
