// Tests for isosurface volumetric file parsers (CHGCAR, .cube)
import { BOHR_TO_ANGSTROM } from '#lib/constants.ts'
import {
  parse_chgcar,
  parse_cube,
  parse_float_block,
  parse_volumetric_file,
} from '#lib/isosurface/parse.ts'
import type { VolumetricFileData } from '#lib/isosurface/types.ts'
import type { Vec3 } from '#lib/math.ts'
import { describe, expect, test, vi } from 'vite-plus/test'
import { normalize_scientific_notation } from '#lib/utils.ts'
import { grid_value, make_grid, read_maybe_gz } from '../test-fixtures.ts'
import { create_volume_sampler } from '#lib/isosurface/sampling.ts'
// spies are per-test: a bare `warn.mockRestore()` at a test's end is skipped by the first
// failing assertion above it, silencing console.warn for the rest of the file
// Value accessor for the first volume of a parse result: at(ix, iy, iz)
const grid_at = (result: VolumetricFileData | null, vol_idx = 0) => {
  if (!result) throw new Error(`parse returned null`)
  return (idx_x: number, idx_y: number, idx_z: number) =>
    grid_value(result.volumes[vol_idx], idx_x, idx_y, idx_z)
}
const elements_of = (result: VolumetricFileData) =>
  result.structure.sites.map((site) => site.species[0].element)

// === Helper to build minimal CHGCAR content ===
function make_chgcar({
  comment = `test`,
  scale = `1.0`,
  lattice = [`5.43  0.00  0.00`, `0.00  5.43  0.00`, `0.00  0.00  5.43`],
  elements = `Si`,
  counts = `2`,
  selective_dynamics = false,
  coord_mode = `Direct`,
  positions = [`0.0  0.0  0.0`, `0.5  0.5  0.5`],
  grid_dims = `2   2   2`,
  data = `1.0  2.0  3.0  4.0  5.0  6.0  7.0  8.0`,
  augmentation = ``,
  second_volume = ``,
}: Record<string, string | string[] | boolean> = {}): string {
  const lines = [
    comment,
    `   ${scale}`,
    ...(lattice as string[]).map((line) => `     ${line}`),
    `   ${elements}`,
    `   ${counts}`,
  ]
  if (selective_dynamics) lines.push(`Selective dynamics`)
  lines.push(
    coord_mode,
    ...(positions as string[]).map((pos) => `  ${pos}`),
    ``,
    `   ${grid_dims}`,
    data,
  )
  if (augmentation) lines.push(augmentation)
  if (second_volume) lines.push(``, second_volume)
  lines.push(``)
  return lines.join(`\n`)
}

// === Token parsing ===

describe(`decimal tokens in parse_float_block`, () => {
  // Fast path (integer mantissa < 2^53, |exp10| <= 22) and every fallback trigger must
  // agree with Number(normalize_scientific_notation(token)) bit for bit (Object.is, so
  // -0 and NaN are distinguished)
  // oxfmt-ignore
  const fast_path = [
    `0`, `-0`, `1`, `+1`, `.5`, `5.`, `1.e2`, `+.5e-1`, `0.1`, `0.7`, `3.14159265358979`,
    // 9-place int32 mantissa chunks: edges, a `.` inside, leading zeros, VASP `-.`, 2^53 bound
    `123456789`, `1234567890`, `12345.6789012`, `0.000000000123456789`, `-.12345678901E-01`,
    `999999999999999.9`, `9007199254740991`, `9007199254740992`, `900719925474099.1E-7`,
  ]
  const fortran = [`0.12345678901E+02`, `-1.5D+02`, `1d5`, `1D-05`, `1.0D-04`]
  // mantissas past 2^53, |exp10| past 22 and the ends of the float range
  // oxfmt-ignore
  const fallback = [
    `9.42600000000E-125`, `123456789012345678`, `9007199254740993`, `1e23`, `1e-23`, `1e22`,
    `1e-22`, `0.0000000000000000000001`, `1.7976931348623157e308`, `5e-324`,
  ]
  const invalid = [`abc`, `1.2.3`, `1e`, `e5`, `.e2`, `1e+`, `--1`, `1-2`, `−1.5`, `1*^5`]
  // parse_float_block reads the same value (2 tokens, so the first one ends at whitespace) or
  // throws on NaN rather than splitting the token
  const block_values = (token: string): number[] => {
    const data = new Float64Array(2)
    parse_float_block(`  ${token} 7\n`, 0, 2, data)
    return Array.from(data)
  }
  test.each([...fast_path, ...fortran, ...fallback, ...invalid])(`%s = Number()`, (token) => {
    const reference = Number(normalize_scientific_notation(token))
    if (Number.isNaN(reference)) expect(() => block_values(token)).toThrow(`Unreadable`)
    else expect(block_values(token)).toStrictEqual([reference, 7])
  })

  // Fortran drops the exponent letter for 3-digit exponents; two digits still need a letter
  test.each([
    [`0.80000-100`, 0.8e-100],
    [`-1.5+123`, -1.5e123],
    [`.25-101`, 0.25e-101],
  ])(`%s parses as %d`, (token, expected) => {
    expect(block_values(token)).toStrictEqual([expected, 7])
  })
})

describe(`parse_float_block`, () => {
  const text = `1 2 3\n\n  4 5\n6 7\naugmentation 8\n`
  test(`reads every token and stops at a letter-led line`, () => {
    const data = new Float64Array(10)
    const { count, end_pos } = parse_float_block(text, 0, 10, data)
    expect(Array.from(data.subarray(0, count))).toStrictEqual([1, 2, 3, 4, 5, 6, 7])
    expect(text.slice(end_pos)).toBe(`\naugmentation 8\n`)
  })

  test(`throws on an unreadable token instead of shifting the grid`, () => {
    expect(() => parse_float_block(`1 2 *** 4`, 0, 4, new Float64Array(4))).toThrow(
      /Unreadable number '\*\*\*' at character 4 \(value 3 of 4\)/,
    )
  })
})

// === CHGCAR Tests ===

describe(`parse_chgcar`, () => {
  // An unknown symbol used to be drawn as He (the index-1 fallback): a wrong, plausible cell
  test(`strips potential suffixes and rejects a symbol naming no element`, () => {
    const result = parse_chgcar(make_chgcar({ elements: `Fe_pv O/abc123`, counts: `1 1` }))
    expect(elements_of(result)).toStrictEqual([`Fe`, `O`])
    expect(() => parse_chgcar(make_chgcar({ elements: `Fe_pv Xx`, counts: `1 1` }))).toThrow(
      `Invalid element symbol in CHGCAR: Xx`,
    )
  })

  test(`parses valid CHGCAR with Fortran exponents, grid, and volume normalization`, () => {
    const result = parse_chgcar(
      make_chgcar({
        lattice: [`5.43D+00 0.0 0.0`, `0.0 5.43D+00 0.0`, `0.0 0.0 5.43D+00`],
        positions: [`0.0 0.0 0.0`, `5.0D-01 5.0D-01 5.0D-01`],
        // values wrap across lines, as VASP writes them
        data: `1.0D+00 2.0D+00 3.0D+00\n  4.0D+00 5.0D+00\n  6.0D+00 7.0D+00 8.0D+00`,
      }),
    )
    expect(elements_of(result)).toStrictEqual([`Si`, `Si`])
    expect(result.structure.sites[1].abc).toStrictEqual([0.5, 0.5, 0.5])
    expect(result.structure.lattice.a).toBeCloseTo(5.43, 2)
    expect(result.volumes).toHaveLength(1)
    expect(result.volumes[0]).toMatchObject({
      dims: [2, 2, 2],
      label: `charge density`,
      origin: [0, 0, 0],
      periodic: true, // VASP grids are periodic
      order: `z_fastest`,
    })
    expect(result.volumes[0].lattice[0][0]).toBeCloseTo(5.43)
    expect(result.volumes[0].values).toHaveLength(8)
    // values divided by cell volume (per-voxel order is pinned by the x-fastest test below)
    const cell_volume = result.structure.lattice.volume
    const scaled = (value: number) => expect.closeTo(value / cell_volume, 5)
    expect(result.volumes[0].data_range).toStrictEqual({
      min: scaled(1),
      max: scaled(8),
      abs_max: scaled(8),
      mean: scaled(4.5),
    })
  })

  test(`maps CHGCAR flattened data using x-fastest order`, () => {
    const result = parse_chgcar(
      make_chgcar({ grid_dims: `2   3   2`, data: `1 2 3 4 5 6 7 8 9 10 11 12` }),
    )
    // the file runs x fastest (value = 1 + ix + 2·iy + 6·iz), storage z fastest
    const cell_volume = result.structure.lattice.volume
    expect(Array.from(result.volumes[0].values, (value) => value * cell_volume)).toStrictEqual(
      [1, 7, 3, 9, 5, 11, 2, 8, 4, 10, 6, 12].map((value) => expect.closeTo(value, 8)),
    )
  })

  // Both forms come from the header grammar parse_poscar has always implemented and
  // parse_chgcar used to ignore: three per-axis Cartesian factors, and a negative single
  // factor that is a TARGET CELL VOLUME rather than a multiplier
  const unit_cube = [`1.0  0.0  0.0`, `0.0  1.0  0.0`, `0.0  0.0  1.0`]
  // rows read as lattice vectors, not columns: a transposed matrix gives a = 2.795
  const hexagonal = [`2.5  0.0  0.0`, `1.25  2.1651  0.0`, `0.0  0.0  6.66`]
  test.each([
    [`three per-axis factors`, `2 1 3`, unit_cube, [2, 1, 3], 6],
    [`negative factor = target volume`, `-27.0`, unit_cube, [3, 3, 3], 27],
    // 0.5 * 6 = 3 per axis; parseFloat used to stop at the `D` and read this as 5.0
    [`Fortran exponent factor`, `5.0D-01`, [`6 0 0`, `0 6 0`, `0 0 6`], [3, 3, 3], 27],
    // a trailing comment is ignored, as parseFloat did
    [`commented factor`, `2.0 ! scale`, unit_cube, [2, 2, 2], 8],
    [
      `unit factor`,
      `1.0`,
      hexagonal,
      [2.5, Math.hypot(1.25, 2.1651), 6.66],
      2.5 * 2.1651 * 6.66,
    ],
  ])(`applies %s to the lattice`, (_label, scale, lattice, abc, volume) => {
    const result = parse_chgcar(
      make_chgcar({ scale, lattice, elements: `Si`, counts: `1`, positions: [`0.0 0.0 0.0`] }),
    )
    const { a: len_a, b: len_b, c: len_c, volume: cell_volume } = result.structure.lattice
    expect([len_a, len_b, len_c]).toStrictEqual(abc.map((len) => expect.closeTo(len, 12)))
    expect(cell_volume).toBeCloseTo(volume, 10)
  })

  test(`scales Cartesian coordinates per axis`, () => {
    const result = parse_chgcar(
      make_chgcar({
        scale: `2 1 3`,
        lattice: unit_cube,
        elements: `Si`,
        counts: `1`,
        coord_mode: `Cartesian`,
        positions: [`0.5 0.5 0.5`],
      }),
    )
    expect(result?.structure.sites[0].xyz).toStrictEqual([1, 0.5, 1.5])
    expect(result?.structure.sites[0].abc).toStrictEqual([0.5, 0.5, 0.5])
  })

  test(`reads selective-dynamics site lines and wraps fractional coords to [0, 1)`, () => {
    const result = parse_chgcar(
      make_chgcar({
        selective_dynamics: true,
        positions: [`-0.1  1.2  0.8  T T T`, `0.5  0.5  0.5  F F F`],
      }),
    )
    expect(result?.structure.sites.map(({ abc }) => abc)).toStrictEqual(
      [
        [0.9, 0.2, 0.8],
        [0.5, 0.5, 0.5],
      ].map((abc) => abc.map((frac) => expect.closeTo(frac, 5))),
    )
    // CHGCAR only skips the line: unlike parse_poscar it keeps no per-site move flags
    expect(result?.structure.sites[0].properties).toStrictEqual({})
  })

  test(`reads element symbols wrapped across several lines`, () => {
    const result = parse_chgcar(
      make_chgcar({
        elements: `Na Cl\n   K Br`,
        counts: `1 1\n   1 1`,
        positions: [`0 0 0`, `0.25 0.25 0.25`, `0.5 0.5 0.5`, `0.75 0.75 0.75`],
      }),
    )
    expect(elements_of(result)).toStrictEqual([`Na`, `Cl`, `K`, `Br`])
  })

  // `S...` lines are Selective dynamics by VASP's first-letter rule, so the bogus modes here
  // start with other letters
  // parse_poscar rejects these; CHGCAR reads them the way VASP does, where only a line
  // starting with C or K means Cartesian (an inverted rule placed this site at 0.1, 0.1, 0.1)
  test.each([`Foo`, `Bogus`, `Fractional`])(
    `reads unrecognized coordinate mode %s as Direct without consuming it as selective dynamics`,
    (coord_mode) => {
      const result = parse_chgcar(
        make_chgcar({
          coord_mode,
          lattice: [`5 0 0`, `0 5 0`, `0 0 5`],
          elements: `Si`,
          counts: `1`,
          positions: [`0.5 0.5 0.5`],
        }),
      )
      expect(result?.structure.sites[0].abc).toStrictEqual([0.5, 0.5, 0.5])
      expect(result?.structure.sites[0].xyz).toStrictEqual([2.5, 2.5, 2.5])
    },
  )

  test(`handles VASP 4 format (no element symbols)`, () => {
    // VASP 4 has no element symbols line - just goes straight to atom counts. Two groups,
    // so the index-1 fallback (He) is exercised: FALLBACK_ELEMENTS[0] is H, which alone
    // would be indistinguishable from a blanket "unknown element becomes hydrogen".
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    const positions = [`0 0 0`, `0.5 0.5 0.5`, `0.25 0.25 0.25`]
    const vasp4 = make_chgcar({ counts: `2 1`, positions }).replace(`   Si\n`, ``)
    expect(elements_of(parse_chgcar(vasp4))).toStrictEqual([`H`, `H`, `He`])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`VASP 4`))
  })

  // Real VASP CHGCARs follow each block with augmentation occupancies (and a spin-polarized
  // one may carry a per-atom moment line); the parser used to stop there and silently drop
  // the magnetization block
  const aug = `augmentation occupancies   1   8\n  0.1234E+00  0.2345E+00 -0.3456E-01`
  test.each([
    [`no augmentation`, ``],
    [`augmentation only`, aug],
    [`augmentation and a moment line`, `${aug}\n 2.0 2.0`],
  ])(`keeps every block across %s`, (_desc, augmentation) => {
    const result = parse_chgcar(
      make_chgcar({
        augmentation,
        second_volume: `   2   2   2\n-1 -2 -3 -4 -5 -6 -7 -8\n${aug}`,
      }),
    )
    expect(result.volumes.map((vol) => vol.label)).toStrictEqual([
      `charge density`,
      `magnetization density`,
    ])
    expect(result.volumes[1].dims).toStrictEqual([2, 2, 2])
    const volume = result.structure.lattice.volume
    expect(grid_at(result, 1)(1, 1, 1)).toBeCloseTo(-8 / volume, 12)
    expect(grid_at(result, 1)(0, 0, 0)).toBeCloseTo(-1 / volume, 12)
  })

  // oxfmt-ignore
  test.each([
    [`too-short file`, `Si\n1.0\n`, /CHGCAR/],
    [`empty content`, ``, /CHGCAR/],
    [`invalid scale factor`, make_chgcar({ scale: `not_a_number` }), /CHGCAR/],
    // blank scale line must error, not silently become scale 0 (Number(``) is 0)
    [`blank scale factor line`, make_chgcar({ scale: `` }), /CHGCAR/],
    [`whitespace-only scale factor line`, make_chgcar({ scale: `   ` }), /CHGCAR/],
    // VASP accepts one factor or exactly three positive per-axis factors
    [`two scale factors`, make_chgcar({ scale: `1 2` }), /CHGCAR/],
    [`four scale factors`, make_chgcar({ scale: `1 2 3 4` }), /CHGCAR/],
    [`zero per-axis scale factor`, make_chgcar({ scale: `0 1 1` }), /CHGCAR/],
    [`negative per-axis scale factor`, make_chgcar({ scale: `-1 1 1` }), /CHGCAR/],
    [`non-finite atom count`, make_chgcar({ counts: `nan` }), /CHGCAR/],
    [`fractional atom count`, make_chgcar({ counts: `1.5` }), /CHGCAR/],
    [`negative atom count`, make_chgcar({ counts: `-1` }), /CHGCAR/],
    // used to parse two sites and silently drop the third symbol, leaving the volumetric
    // block to be read from the wrong offset
    [`symbol and count lines of different length`, make_chgcar({ elements: `H O Na`, counts: `1 1`, positions: [`0 0 0`, `0.5 0.5 0.5`] }), /CHGCAR/],
    [`singular lattice`, make_chgcar({ lattice: [`5.0  0.0  0.0`, `0.0  0.0  0.0`, `0.0  0.0  5.0`], coord_mode: `Cartesian`, positions: [`0.0  0.0  0.0`, `1.0  0.0  1.0`] }), /singular/],
    // a truncated first block throws instead of zero-padding the grid
    [`truncated first block`, make_chgcar({ data: `1.0  2.0  3.0` }), /block 1 .*expected 8 values, got 3/],
    // used to yield a site at NaN coordinates
    [`short atom line`, make_chgcar({ counts: `1`, positions: [`0.0 0.5`] }), /CHGCAR atom 1 coordinates: expected 3 coordinates, got 2/],
    [`non-numeric atom line`, make_chgcar({ counts: `1`, positions: [`0.0 0.5 abc`] }), /expected 3 finite coordinates, got \[0, 0.5, NaN\]/],
    // a charge file holds 1, 2 (collinear spin) or 4 (noncollinear) blocks
    [`three data blocks`, make_chgcar({ second_volume: `   2   2   2\n${`0.1 `.repeat(8)}\n\n   2   2   2\n${`0.2 `.repeat(8)}` }), /3 data blocks; expected 1 or 2 or 4/],
  ])(`throws for %s`, (_label, content, pattern) => {
    expect(() => parse_chgcar(content)).toThrow(pattern)
  })

  // A spin-polarised run cut short mid-write truncates the magnetization block only; the
  // intact charge density must survive with a warning rather than be discarded by a throw
  test(`truncated magnetization block keeps the charge density and warns`, () => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    const result = parse_chgcar(
      make_chgcar({ second_volume: `   2   2   2\n1.0  2.0` }),
      `CHGCAR`,
    )
    expect(result.volumes.map((vol) => vol.label)).toStrictEqual([`charge density`])
    expect(result.volumes[0].values).toHaveLength(8)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toMatch(
      /CHGCAR block 2 \(2×2×2\): expected 8 values, got 2 — file truncated\? Keeping the intact first block only/,
    )
  })
})

// === Gaussian .cube Tests ===

const cubic_voxels = (voxel: number): Vec3[] => [
  [voxel, 0, 0],
  [0, voxel, 0],
  [0, 0, voxel],
]
function make_cube({
  titles = [`title`, `comment`],
  n_atoms = 2,
  origin = [0, 0, 0] as Vec3,
  grid_n = [2, 2, 2] as Vec3,
  voxels = cubic_voxels(1.889726),
  atoms = [
    [1, 0, 0, 0, 0],
    [1, 0, 0, 0, 1.4],
  ] as number[][],
  orbital_header = ``,
  data = `0.001  0.002  0.003  0.004\n  0.005  0.006  0.007  0.008`,
}: Record<string, unknown> = {}): string {
  const lines = [
    ...(titles as string[]),
    `    ${n_atoms}   ${(origin as number[]).map((val) => val.toFixed(6)).join(`   `)}`,
  ]
  for (let idx = 0; idx < 3; idx++) {
    const vox = (voxels as number[][])[idx]
    lines.push(
      `   ${(grid_n as number[])[idx]}   ${vox.map((val) => val.toFixed(6)).join(`   `)}`,
    )
  }
  for (const atom of atoms as number[][]) {
    lines.push(
      `    ${atom[0]}   ${atom
        .slice(1)
        .map((val) => val.toFixed(6))
        .join(`   `)}`,
    )
  }
  if (orbital_header) lines.push(orbital_header as string)
  lines.push(data as string)
  return `${lines.join(`\n`)}\n`
}

describe(`parse_cube`, () => {
  // A .cube header declares its atom count and grid size, and both used to be trusted before
  // any data was read. At EOF `read_text_line` returns an empty line without advancing, so an
  // inflated atom count just span (4e6 took 847 ms, 1e9 would never return), and the grid size
  // sized a Float64Array outright: a 110-byte file claiming 600x600x600 allocated 1.7 GB.
  const tiny_header = (n_atoms: number, dims: [number, number, number]) =>
    [
      `comment`,
      `comment2`,
      `  ${n_atoms} 0.0 0.0 0.0`,
      `  ${dims[0]} 0.1 0.0 0.0`,
      `  ${dims[1]} 0.0 0.1 0.0`,
      `  ${dims[2]} 0.0 0.0 0.1`,
      `1 0.0 0.0 0.0 0.0`,
      `0.5 0.5 0.5`,
    ].join(`\n`)

  test.each([
    [
      `an atom count the file cannot supply`,
      tiny_header(4_000_000, [2, 2, 2]),
      /declares 4000000 atoms but the file ends/,
    ],
    [
      `a grid the file cannot supply`,
      tiny_header(0, [600, 600, 600]),
      /600×600×600 grid needing 216000000 values but only/,
    ],
  ])(`rejects %s without allocating for it`, (_case, content, message) => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    const alloc = vi.spyOn(globalThis, `Float64Array`)
    expect(() => parse_cube(content)).toThrow(message)
    // the atom loop used to spin once per declared atom, warning each time (847 ms)
    expect(warn.mock.calls.length).toBeLessThanOrEqual(1)
    expect(alloc).not.toHaveBeenCalled()
  })

  test(`parses valid .cube with correct structure, z-fastest values, and volume`, () => {
    // blank lines inside the data block are skipped
    const data = `0.001  0.002\n\n  0.003  0.004\n\n  0.005  0.006\n  0.007  0.008`
    const result = parse_cube(make_cube({ data }))
    expect(result?.structure.sites).toHaveLength(2)
    expect(result?.volumes).toHaveLength(1)
    expect(result?.volumes[0].label).toBe(`volumetric data`)
    expect(result?.volumes[0].dims).toStrictEqual([2, 2, 2])
    // .cube data is z fastest like the flat storage: (0,0,1) = 0.002, (0,1,0) = 0.003, ...
    expect(Array.from(result?.volumes[0].values ?? [])).toStrictEqual([
      0.001, 0.002, 0.003, 0.004, 0.005, 0.006, 0.007, 0.008,
    ])
    expect(grid_at(result)(1, 0, 0)).toBe(0.005)
    // the header names no quantity, so the values keep (and are labelled with) atomic units
    expect(result?.volumes[0].units).toBe(`a.u.`)
    // Pin CODATA 2022 through parser output so conversion changes must be deliberate.
    expect(result?.structure.lattice?.a).toBeCloseTo(2 * 1.889726 * 0.529177210544, 10)
  })

  // A caller that knows the cube holds a density gets CHGCAR's e/A^3: 1 e/Bohr^3 is
  // 1 / 0.529177210544^3 = 6.7483345 e/A^3 (CODATA 2022 Bohr radius)
  test(`density: true converts e/Bohr^3 to e/A^3`, () => {
    const data = `1 0 0 0 0 0 0 0.5`
    const [converted] = parse_cube(make_cube({ data }), { density: true }).volumes
    expect(converted.units).toBe(`e/A^3`)
    expect(converted.values[0]).toBeCloseTo(6.7483345, 6)
    expect(converted.values[7]).toBeCloseTo(0.5 * 6.7483345, 6)
    expect(converted.data_range.max).toBeCloseTo(6.7483345, 6)
  })

  // oxfmt-ignore
  const elements: [number, string][] = [[1, `H`], [6, `C`], [26, `Fe`], [79, `Au`], [118, `Og`]]
  test.each(elements)(`maps atomic number %i to %s`, (z_num, expected) => {
    const result = parse_cube(make_cube({ n_atoms: 1, atoms: [[z_num, 0, 0, 0, 0]] }))
    expect(result.structure.sites[0].species[0].element).toBe(expected)
  })

  // 119 is off the table and -1 is not an element at all; both used to render as hydrogen,
  // with real radii and real bonds
  test.each([119, -1])(`rejects atomic number %i`, (z_num) => {
    expect(() => parse_cube(make_cube({ n_atoms: 1, atoms: [[z_num, 0, 0, 0, 0]] }))).toThrow(
      `Cube file has atomic number ${z_num}, which is not a chemical element`,
    )
  })

  // Z = 0 is the documented ghost/BSSE encoding, so a counterpoise cube must still open, minus
  // the ghost. It comes FIRST so a mis-skip would slide an atom line into the volume data.
  test(`skips a Z = 0 ghost/BSSE center`, () => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    // oxfmt-ignore
    const result = parse_cube(make_cube({ n_atoms: 2, atoms: [[0, 0, 0, 0, 0], [6, 0, 1, 1, 1]] }))
    expect(elements_of(result)).toStrictEqual([`C`])
    expect(warn).toHaveBeenCalledWith(`.cube atom 1: skipping Z = 0 ghost/BSSE center`)
    const clean = parse_cube(make_cube({ n_atoms: 1, atoms: [[6, 0, 1, 1, 1]] }))
    expect(result?.volumes).toStrictEqual(clean?.volumes)
  })

  test(`handles orbital header (negative n_atoms)`, () => {
    const cube = make_cube({ n_atoms: -1, atoms: [[1, 0, 0, 0, 0]], orbital_header: `1 1` })
    const result = parse_cube(cube)
    expect(result?.structure.sites).toHaveLength(1)
    expect(result?.volumes[0].dims).toStrictEqual([2, 2, 2])
    expect(result?.volumes[0].units).toBe(`Bohr^-3/2`) // orbital amplitudes
    // amplitudes are no density to convert
    expect(() => parse_cube(cube, { density: true })).toThrow(/declares orbital data/)
  })

  // A cube with N values per grid point interleaves N fields in one data block (as ASE reads
  // them): one volume per field. Reading nx·ny·nz values off the front returned one volume
  // alternating MO1/MO2 over half the grid; Gaussian wraps the orbital header at 10 integers.
  test.each([
    [
      `orbital header`,
      { n_atoms: -1, atoms: [[1, 0, 0, 0, 0]], orbital_header: `  2  7  9` },
      [`MO 7`, `MO 9`],
    ],
    [
      `orbital header wrapped onto a second line`,
      { n_atoms: -1, atoms: [[1, 0, 0, 0, 0]], orbital_header: `  2  7\n  9` },
      [`MO 7`, `MO 9`],
    ],
    [
      `repeated orbital numbers (alpha + beta)`,
      { n_atoms: -1, atoms: [[1, 0, 0, 0, 0]], orbital_header: `  2  7  7` },
      [`field 1`, `field 2`],
    ],
    [`line-3 NVAL field`, { origin: [0, 0, 0, 2] }, [`field 1`, `field 2`]],
  ])(`.cube with 2 values per grid point splits via the %s`, (_label, overrides, labels) => {
    // 8 grid points x 2 interleaved values: first field 1..8, second its negation
    const data = Array.from({ length: 8 }, (_, idx) => `${idx + 1}.0  ${-(idx + 1)}.0`).join(
      `\n`,
    )
    const { volumes } = parse_cube(make_cube({ ...overrides, data }))
    expect(volumes.map(({ id, label }) => [id, label])).toStrictEqual(
      labels.map((label) => [label, label]),
    )
    expect(volumes.map(({ values }) => Array.from(values))).toStrictEqual([
      [1, 2, 3, 4, 5, 6, 7, 8],
      [-1, -2, -3, -4, -5, -6, -7, -8],
    ])
    expect(volumes[1].data_range).toMatchObject({ min: -8, max: -1 })
  })

  test.each([
    [
      `a truncated interleaved block`,
      `  2  7  9`,
      `1 2 3 4 5 6 7 8`,
      /expected 16 data values, got 8/,
    ],
    [`an orbital header past EOF`, `  3  7  9`, ``, /ends inside its orbital header/],
  ])(`multi-orbital .cube rejects %s`, (_label, orbital_header, data, message) => {
    const overrides = { n_atoms: -1, atoms: [[1, 0, 0, 0, 0]], orbital_header, data }
    expect(() => parse_cube(make_cube(overrides))).toThrow(message)
  })

  // oxfmt-ignore
  test.each([
    [`too-short file`, `title\ncomment\n`, /too short/],
    [`malformed header (NaN n_atoms)`, make_cube({ n_atoms: `abc` }), /header line 3 malformed/],
    [`truncated data block (no zero-padding)`, make_cube({ data: `1.0  2.0  3.0  4.0` }), /expected 8 data values, got 4/],
    // coplanar voxel vectors used to fall back to an identity cell for atom placement
    [`coplanar voxel vectors`, make_cube({ voxels: [[1, 0, 0], [0, 1, 0], [1, 1, 0]] }), /singular/],
  ])(`throws for %s`, (_label, content, pattern) => {
    expect(() => parse_cube(content)).toThrow(pattern)
  })

  // the grid origin is normalized into the structure frame either way
  test.each([
    [`origin at 0`, [0, 0, 0], undefined, true],
    [`molecular origin`, [-5, -5, -5], undefined, false],
    [`explicit periodic option`, [1, 2, 3], true, true],
  ] as const)(`%s sets pbc=%s`, (_label, origin, periodic, pbc) => {
    const result = parse_cube(make_cube({ origin }), { periodic })
    expect(result?.structure.lattice?.pbc).toStrictEqual([pbc, pbc, pbc])
    expect(result?.volumes[0].periodic).toBe(pbc)
    expect(result?.volumes[0].origin).toStrictEqual([0, 0, 0])
  })

  test(`skips malformed atom lines and parses valid ones`, () => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    // the middle atom line has only 2 tokens
    const result = parse_cube(
      make_cube({
        n_atoms: 3,
        atoms: [
          [6, 0, 0, 0, 0],
          [0, 0],
          [8, 0, 0, 0, 1.5],
        ],
      }),
    )
    expect(elements_of(result)).toStrictEqual([`C`, `O`])
    // atoms are numbered from 1
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\.cube atom 2: malformed line /))
  })
})

describe(`parse_cube geometry`, () => {
  const bohr = BOHR_TO_ANGSTROM

  // a positive N gives Bohr voxels, a negative N Angstrom ones (no unit conversion)
  test.each([
    { origin: [0, 0, 0] as Vec3, n_pts: 5, extent_pts: 5, label: `periodic: N voxels` },
    { origin: [-2, -2, -2] as Vec3, n_pts: 5, extent_pts: 4, label: `finite: N-1 voxels` },
    { origin: [0, 0, 0] as Vec3, n_pts: -5, extent_pts: 5, label: `Angstrom: N voxels` },
  ])(`$label span the data box`, ({ origin, n_pts, extent_pts }) => {
    const voxel = 0.8
    const data = `1.0  `.repeat(Math.abs(n_pts) ** 3)
    const grid_n: Vec3 = [n_pts, n_pts, n_pts]
    const voxels = cubic_voxels(voxel)
    const atoms = [[6, 0, 0, 0, 0]]
    const result = parse_cube(make_cube({ origin, grid_n, voxels, n_atoms: 1, atoms, data }))
    const extent = extent_pts * voxel * (n_pts > 0 ? bohr : 1)
    expect(result.structure.lattice.a).toBeCloseTo(extent, 12)
    expect(result.volumes[0].lattice[0][0]).toBeCloseTo(extent, 12)
    expect(result.volumes[0].lattice[2][2]).toBeCloseTo(extent, 12)
  })

  test(`finite grid geometry: sampling at an atom position returns the field there`, () => {
    // Field f(x, y, z) = x + 2y + 3z in Bohr at each grid point origin + i*voxel. With the
    // (N-1)*voxel extent the sampler maps Cartesian atom positions onto the right voxels;
    // the old N*voxel extent shifted samples by up to one voxel at the far corner.
    const n_pts = 6
    const voxel = 0.5
    const origin: Vec3 = [-1.25, -1.25, -1.25]
    const field = (coord_x: number, coord_y: number, coord_z: number) =>
      coord_x + 2 * coord_y + 3 * coord_z
    // z-fastest, like the .cube data block
    const values = make_grid(n_pts, n_pts, n_pts, (...grid_idx) => {
      const [coord_x, coord_y, coord_z] = grid_idx.map(
        (val, axis) => origin[axis] + val * voxel,
      )
      return field(coord_x, coord_y, coord_z)
    }).flat(2)
    const atoms = [
      [6, 0, 0.75, -0.25, 1.25], // on grid points
      [1, 0, -1.25, -1.25, -1.25], // first corner
      [1, 0, 1.25, 1.25, 1.25], // last corner
      [1, 0, 0.1, -0.3, 0.6], // off-grid: trilinear on a linear field is exact
    ]
    const result = parse_cube(
      make_cube({
        origin,
        grid_n: [n_pts, n_pts, n_pts],
        voxels: cubic_voxels(voxel),
        n_atoms: atoms.length,
        atoms,
        data: values.map((val) => val.toFixed(6)).join(`  `),
      }),
    )
    const [volume] = result.volumes
    expect(volume.periodic).toBe(false)
    const sample = create_volume_sampler(volume, { out_of_bounds: `fallback` })
    for (const [site_idx, [, , coord_x, coord_y, coord_z]] of atoms.entries()) {
      const site = result.structure.sites[site_idx]
      expect(site.xyz.map((val) => val / bohr)).toStrictEqual(
        [coord_x, coord_y, coord_z].map((val, axis) => expect.closeTo(val - origin[axis], 10)),
      )
      expect(sample(site.xyz)).toBeCloseTo(field(coord_x, coord_y, coord_z), 6)
    }
  })
})

// === Real fixtures ===

describe(`site fixtures`, () => {
  const load = (name: string) => {
    const parsed = parse_volumetric_file(
      read_maybe_gz(`src/site/isosurfaces/${name}.gz`),
      name,
    )
    if (!parsed) throw new Error(`failed to parse ${name}`)
    return parsed
  }
  // Integral of rho over the cell: mean density times cell volume
  const electron_count = (parsed: VolumetricFileData) =>
    parsed.volumes[0].data_range.mean * Math.abs(parsed.structure.lattice.volume)

  // VASP PAW valence: Fe 8e, O 6e (Fe6O8 = 96), Ni_pv 16e, O 6e (Ni2O2 = 44)
  test.each([
    { name: `pymatgen-CHGCAR.Fe3O4`, dims: [36, 36, 36], n_sites: 14, n_electrons: 96 },
    { name: `pymatgen-CHGCAR.NiO_SOC`, dims: [28, 28, 28], n_sites: 4, n_electrons: 44 },
  ])(`$name integrates to $n_electrons electrons`, ({ name, dims, n_sites, n_electrons }) => {
    const parsed = load(name)
    expect(parsed.structure.sites).toHaveLength(n_sites)
    // collinear spin adds one magnetization block, SOC three (m_x, m_y, m_z)
    expect(parsed.volumes).toHaveLength(name.endsWith(`_SOC`) ? 4 : 2)
    for (const volume of parsed.volumes) expect(volume.dims).toStrictEqual(dims)
    expect(parsed.volumes[0].values).toHaveLength(dims[0] * dims[1] * dims[2])
    // rho*V on the VASP grid sums to the electron count; divided by V and averaged it
    // reproduces N to the 5-digit precision of the file
    expect(electron_count(parsed)).toBeCloseTo(n_electrons, 3)
  })

  test(`Fe3O4 axis order: every nucleus sits in the densest tenth of the grid`, () => {
    const parsed = load(`pymatgen-CHGCAR.Fe3O4`)
    const [volume] = parsed.volumes
    const [size_x, size_y, size_z] = volume.dims
    const sorted = volume.values.toSorted()
    const top_decile = sorted[Math.floor(0.9 * sorted.length)]
    for (const site of parsed.structure.sites) {
      const [frac_x, frac_y, frac_z] = site.abc
      const density = grid_value(
        volume,
        Math.round(frac_x * size_x) % size_x,
        Math.round(frac_y * size_y) % size_y,
        Math.round(frac_z * size_z) % size_z,
      )
      expect(density, `${site.species[0].element} at ${site.abc}`).toBeGreaterThanOrEqual(
        top_decile,
      )
    }
  })

  test(`spin-polarized CHGCAR yields a magnetization block with far less integrated charge`, () => {
    const parsed = load(`pymatgen-CHGCAR.Fe3O4`)
    expect(parsed.volumes.map((vol) => vol.label)).toStrictEqual([
      `charge density`,
      `magnetization density`,
    ])
    const [charge, magnetization] = parsed.volumes
    const cell_volume = Math.abs(parsed.structure.lattice.volume)
    // net moment of the ferrimagnetic Fe6O8 cell in the file
    expect(magnetization.data_range.mean * cell_volume).toBeCloseTo(14.07, 2)
    expect(magnetization.data_range.min).toBeLessThan(0)
    expect(charge.data_range.min).toBeGreaterThan(0)
  })

  // A renamed ELFCAR (issue #477) is recognised by its [0, 1] values, not divided by V_cell
  test.each([`pymatgen-ELFCAR`, `C_spin.vasp`, `runs/graphite/elf_up_down`])(
    `real spin-polarized ELFCAR read as %s keeps its stored ELF values`,
    (filename) => {
      const content = read_maybe_gz(`src/site/isosurfaces/pymatgen-ELFCAR.gz`)
      const volumes = parse_volumetric_file(content, filename)?.volumes ?? []
      expect(volumes.map((vol) => vol.label)).toStrictEqual([
        `ELF (spin up)`,
        `ELF (spin down)`,
      ])
      // largest value of each block as written in the file (8.6848E-01)
      expect(volumes.map(({ data_range }) => data_range.max)).toStrictEqual([0.86848, 0.86848])
    },
  )

  test(`molecular .cube keeps the (N-1)*voxel box and atoms inside it`, () => {
    const parsed = load(`glycine-density.cube`)
    const [volume] = parsed.volumes
    expect(volume.periodic).toBe(false)
    expect(volume.dims).toStrictEqual([50, 50, 50])
    // generator: 10 A box, 50 points => voxel 0.2 A => 49 * 0.2 = 9.8 A extent
    // (voxel written with 6 decimals in Bohr, hence ~1e-5 A slack)
    expect(volume.lattice[0][0]).toBeCloseTo(9.8, 4)
    expect(volume.origin).toStrictEqual([0, 0, 0])
    const fracs = parsed.structure.sites.flatMap((site) => site.abc)
    expect(Math.min(...fracs)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...fracs)).toBeLessThanOrEqual(1)
  })
})

// === Auto-detection Tests ===

describe(`parse_volumetric_file`, () => {
  const minimal_cube = make_cube()
  const minimal_chgcar = make_chgcar()

  // filename, content sniffing when the name says nothing, and compression suffix stripping
  test.each([
    `path/to/data.cube`,
    `ORBITAL.CUBE`,
    `unknown_file`,
    `molecule.cube.gz`,
    `orbital.cube.xz`,
    undefined,
  ])(`detects .cube for %s`, (filename) => {
    expect(parse_volumetric_file(minimal_cube, filename)?.volumes.length).toBe(1)
  })

  // Only CHGCAR-family densities store rho·V_cell; ELFCAR and LOCPOT values are stored as is
  test.each([
    [`CHGCAR`, `charge density`, true],
    [`CHGCAR.gz`, `charge density`, true],
    [`AECCAR0`, `charge density`, true],
    [`AECCAR2`, `charge density`, true],
    [`ELFCAR`, `ELF`, false],
    [`mp-149_ELFCAR.gz`, `ELF`, false],
    [`LOCPOT`, `local potential`, false],
    [`PARCHG`, `charge density`, true],
    [`PARCHG.BAND_1`, `charge density`, true],
    [`path/to/CHGCAR`, `charge density`, true],
    [`run_PARCHG_001`, `charge density`, true],
    // only the basename names the kind, never a directory
    [`CHG`, `charge density`, true],
    [`elfcar_runs/CHGCAR`, `charge density`, true],
    [`locpot-study/PARCHG`, `charge density`, true],
    [`chgcar_runs/ELFCAR`, `ELF`, false],
    // `data.dat` says nothing: content sniffing on the POSCAR-like header with scale factor
    [`data.dat`, `charge density`, true],
  ])(`detects VASP volumetric from %s as %s`, (filename, label, divided_by_volume) => {
    const result = parse_volumetric_file(minimal_chgcar, filename)
    expect(result?.volumes.map((volume) => volume.label)).toStrictEqual([label])
    const units = { 'charge density': `e/A^3`, ELF: ``, 'local potential': `eV` }[label]
    expect(result?.volumes.map((volume) => volume.units)).toStrictEqual([units])
    const cell_volume = result?.structure.lattice.volume ?? NaN
    expect(grid_at(result)(1, 1, 1)).toBeCloseTo(divided_by_volume ? 8 / cell_volume : 8, 10)
  })

  test(`a noncollinear LOCPOT reads its scalar potential and three B-field blocks`, () => {
    const block = (value: number) => `   2   2   2\n${`${value} `.repeat(8)}`
    const content = make_chgcar({ second_volume: [2, 3, 4].map(block).join(`\n\n`) })
    expect(
      parse_volumetric_file(content, `LOCPOT`)?.volumes.map(({ label }) => label),
    ).toStrictEqual([
      `local potential`,
      `magnetic potential (B1)`,
      `magnetic potential (B2)`,
      `magnetic potential (B3)`,
    ])
  })

  // Read without a LOCPOT name, a potential used to count as a density and shrink by V_cell
  // (-15 eV read as -0.085)
  test(`an unnamed LOCPOT is a local potential, not a density`, () => {
    const content = read_maybe_gz(`src/site/isosurfaces/Al-slab-LOCPOT.gz`)
    const named = parse_volumetric_file(content, `LOCPOT`)?.volumes[0]
    const unnamed = parse_volumetric_file(content, `Al_pot.vasp`)?.volumes[0]
    expect(unnamed?.label).toBe(`local potential`)
    expect(unnamed?.data_range).toStrictEqual(named?.data_range)
  })

  // A signed density written by pymatgen's Chgcar.write_file under a name that says nothing
  // (an AFM magnetization block saved alone) stays a density divided by V_cell. Its min/max is
  // ~ -1, so it used to read as a local potential, 36x too large (m_z max 153.92, not 4.245).
  test.each([
    [`m_x`, 1],
    [`m_z`, 3],
  ])(`a lone NiO %s block read as NiO_m.vasp is a density`, (_label, block_idx) => {
    const content = read_maybe_gz(`src/site/isosurfaces/pymatgen-CHGCAR.NiO_SOC.gz`)
    const named = parse_volumetric_file(content, `CHGCAR`)?.volumes[block_idx]
    const lines = content.split(`\n`)
    const grid_line_idx = lines.flatMap((line, idx) =>
      line.trim() === `28   28   28` ? [idx] : [],
    )
    expect(grid_line_idx).toHaveLength(4)
    const lone_block = [
      ...lines.slice(0, grid_line_idx[0]),
      ...lines.slice(grid_line_idx[block_idx], grid_line_idx[block_idx + 1]),
    ].join(`\n`)
    const [volume] = parse_volumetric_file(lone_block, `NiO_m.vasp`)?.volumes ?? []
    expect(volume?.label).toBe(`charge density`)
    expect(volume?.data_range).toStrictEqual(named?.data_range)
  })

  // A name that says nothing makes it an ELF only when every value of every block is in [0, 1]
  const elf_values = `0.0  0.1  0.2  0.3  0.4  0.5  0.6  1.0`
  test.each([
    [elf_values, ``, [`ELF`]],
    [elf_values, `   2   2   2\n${elf_values}`, [`ELF (spin up)`, `ELF (spin down)`]],
    [elf_values.replace(`1.0`, `1.01`), ``, [`charge density`]],
    [elf_values.replace(`0.0`, `-0.01`), ``, [`charge density`]],
    [
      elf_values,
      `   2   2   2\n${elf_values.replace(`0.5`, `-0.5`)}`,
      [`charge density`, `magnetization density`],
    ],
    // signed first block: a potential only when its minimum is deeper than twice its maximum
    [`-0.9  -0.5  -0.2  0.0  0.2  0.4  0.6  1.0`, ``, [`charge density`]], // a difference field
    [`-30.0  -20.0  -10.0  -5.0  -1.0  0.0  0.5  1.0`, ``, [`local potential`]],
    [`-8.0  -7.0  -6.0  -5.0  -4.0  -3.0  -2.0  -1.0`, ``, [`local potential`]],
  ])(`unnamed grid %s / %s reads as %s`, (data, second_volume, labels) => {
    const result = parse_volumetric_file(make_chgcar({ data, second_volume }), `grid.dat`)
    expect(result?.volumes.map((volume) => volume.label)).toStrictEqual(labels)
    const divisor =
      labels[0] === `charge density` ? (result?.structure.lattice.volume ?? NaN) : 1
    expect(grid_at(result)(1, 1, 1)).toBe(Number(data.split(/\s+/).at(-1)) / divisor)
  })

  // A hole density is as one-sided as a potential, so the values alone cannot tell them apart: a
  // density name settles it, any other name gets the guess and a warning
  test.each([
    [`CHGCAR_diff.vasp`, `charge density`, false],
    [`CHGDIFF.vasp`, `charge density`, false],
    [`hole_density.vasp`, `charge density`, false],
    [`LOCPOT`, `local potential`, false],
    [`fukui.vasp`, `local potential`, true],
  ])(`one-sided negative grid in %s reads as %s (warns: %s)`, (filename, label, warns) => {
    const warn = vi.spyOn(console, `warn`).mockImplementation(() => {})
    const data = `-8.0  -7.0  -6.0  -5.0  -4.0  -3.0  -2.0  -1.0`
    const result = parse_volumetric_file(make_chgcar({ data }), filename)
    expect(result?.volumes[0].label).toBe(label)
    const divisor = label === `charge density` ? 5.43 ** 3 : 1
    expect(result?.volumes[0].data_range.min).toBeCloseTo(-8 / divisor, 12)
    expect(warn.mock.calls.flat()).toStrictEqual(
      warns ? [expect.stringContaining(`"${filename}" read as ${label}, a guess`)] : [],
    )
  })

  // A VASP name needs a VASP grid in the content: POSCAR_from_CHGCAR is a structure, and
  // callers fall back to structure parsing on null. A real but broken CHGCAR still throws.
  // POSCAR shares CHGCAR's header; only a blank line then grid-dimension integers marks a
  // CHGCAR, so integer coordinates (`0 0 0`) alone must not be mistaken for one.
  const poscar = (...coords: string[]) =>
    `Si2\n1.0\n5.43 0 0\n0 5.43 0\n0 0 5.43\nSi\n2\nDirect\n${coords.join(`\n`)}`
  test.each([
    [`random text`, `random.txt`, `random text`],
    [`unknown`, `unknown`, `a\nb\nc`],
    [`a VASP name over a cube`, `CHGCAR`, minimal_cube],
    [`a VASP name over a POSCAR`, `POSCAR_from_CHGCAR`, `${poscar(`0 0 0`, `1 1 1`)}\n`],
    [`a fractional-coord POSCAR`, `unknown.dat`, poscar(`  0.0  0.0  0.0`, `  0.5  0.5  0.5`)],
    [`an integer-coord POSCAR`, `unknown.dat`, poscar(`0 0 0`, `1 1 1`)],
    [`a POSCAR with a trailing blank line`, `unknown.dat`, poscar(`0 0 0`, `1 1 1`, ``)],
  ])(`returns null for %s (%s)`, (_label, filename, content) => {
    expect(parse_volumetric_file(content, filename)).toBeNull()
  })

  test(`a VASP-named file with a grid but truncated data still throws`, () => {
    const truncated = make_chgcar({ data: `1.0 2.0 3.0` })
    expect(() => parse_volumetric_file(truncated, `CHGCAR`)).toThrow(
      /Failed to parse VASP volumetric \(CHGCAR-like\) file 'CHGCAR'.*truncated/,
    )
  })
})
