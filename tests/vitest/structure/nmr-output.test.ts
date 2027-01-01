import { parse_file_content } from '#lib/file-viewer/parse.ts'
import { is_orca_output, parse_orca } from '#lib/structure/parsers/nmr-output.ts'
import {
  is_vasp_nmr_output,
  parse_vasp_outcar,
  parse_vasp_outcar_structure,
} from '#lib/trajectory/parse/outcar.ts'
import { describe, expect, it } from 'vite-plus/test'
import { read_maybe_gz } from '../test-fixtures.ts'

const aluminosilicate = read_maybe_gz(`src/site/tensors/aluminosilicate.OUTCAR.gz`)
const amidogen = read_maybe_gz(`src/site/tensors/NH2.out.gz`)

const coordinates = `CARTESIAN COORDINATES (ANGSTROEM)
---------------------------------
  C  0 0 0
  N  1.2 0 0

`
const shielding = ` Nucleus   1N :
 Diamagnetic contribution to the shielding tensor (ppm):
 10 0 0
 0 9 0
 0 0 8
 Total shielding tensor (ppm):
 1 2 3
 4 5 6
 7 8 9
`

describe(`ORCA`, () => {
  it(`reads both tensors for each amidogen nucleus, preserving off-diagonal terms`, () => {
    const { sites } = parse_orca(amidogen)
    expect(sites.map(({ label }) => label)).toStrictEqual([`0N`, `1H`, `2H`])
    for (const site of sites)
      expect(Object.keys(site.properties).toSorted()).toStrictEqual([
        `electric_field_gradient`,
        `hyperfine`,
      ])
    // oxfmt-ignore
    expect(sites[1].properties.hyperfine).toStrictEqual([
      [-0.8895, 0.1728, 0], [0.085, -114.3385, -0], [0, -0, -69.6123],
    ])
    expect(sites[2].properties.electric_field_gradient).toContainEqual([
      -0.1469618, -0.1151086, -0,
    ])
  })

  it.each([`Total`, `Raw`])(
    `reads selected nuclei and %s hyperfine couplings in the final geometry`,
    (prefix) => {
      const output = `${coordinates.replace(`1.2`, `2.5`)}${shielding}
${coordinates}${shielding}
 Nucleus   0C : A:ISTP= 13
 ${prefix} HFC matrix (all values in MHz):
 ------------------------------
  2D1 0 0
  0 0 0
  0 0 -2
 Raw EFG matrix (all values in a.u.**-3):
 ------------------------------
 -3 -1 0
 -1  1 0
  0  0 2
 V(Tot) 1 2 -3`.replaceAll(`\n`, `\r\n`)
      expect(is_orca_output(output)).toBe(true)
      const { sites, properties } = parse_orca(output)
      expect(sites.map(({ label, xyz }) => [label, xyz])).toStrictEqual([
        [`0C`, [0, 0, 0]],
        [`1N`, [1.2, 0, 0]],
      ])
      // oxfmt-ignore
      expect(sites.map((site) => site.properties)).toStrictEqual([
        {
          hyperfine: [[20, 0, 0], [0, 0, 0], [0, 0, -2]],
          electric_field_gradient: [[-3, -1, 0], [-1, 1, 0], [0, 0, 2]],
        },
        { shielding: [[1, 2, 3], [4, 5, 6], [7, 8, 9]] },
      ])
      expect(properties?.tensor_units).toStrictEqual({
        shielding: `ppm`,
        hyperfine: `MHz`,
        electric_field_gradient: `au`,
      })
    },
  )

  it(`recognizes the banner and never infers a tensor from an isotropic summary`, () => {
    expect(is_orca_output(coordinates)).toBe(false)
    const output = ` * O   R   C   A *\n${coordinates}Nucleus  Element  Isotropic\n 0 C 145.7`
    expect(is_orca_output(output)).toBe(true)
    expect(parse_orca(output).sites[0].properties).toStrictEqual({})
  })

  it.each([
    [shielding.replace(`1N`, `0N`), /nucleus does not match/],
    [shielding.replace(`1N`, `2N`), /nucleus does not match/],
    [shielding.replace(`Nucleus`, `Missing`), /Missing ORCA nucleus/],
    [shielding.replace(`7 8 9`, `7 8 NaN`), /3 finite/],
    [shielding.replace(`7 8 9`, ``), /3x3 matrix/],
    [shielding.replaceAll(`ppm`, `ppb`), /units/],
    [shielding + shielding, /Duplicate/],
  ] as const)(`rejects unassignable or damaged ORCA tensor %#`, (body, error) => {
    expect(() => parse_orca(coordinates + body)).toThrow(error)
  })
})

const outcar = ` vasp.6.4.2
 VRHFIN =O: s2p4
 ions per type = 1
 direct lattice vectors         reciprocal lattice vectors
 2 0 0   0.5 0 0
 0 2 0   0 0.5 0
 0 0 2   0 0 0.5
`
const force_table = ` POSITION                 TOTAL-FORCE (eV/Angst)
 --------------------------------------------
 0 1 0 1 2 3
`
const efg = ` Electric field gradients (V/A^2)
-----------------------------------------------------
 ion  V_xx  V_yy  V_zz  V_xy  V_xz  V_yz
-----------------------------------------------------
  1    -3    1     2     4     5     6
 Electric field gradients after diagonalization (V/A^2)
 ion  V_xx V_yy V_zz asymmetry
  1    2    1   -3   0.33
`
const shifts = ` -- Iteration   3(   5) --
 Absolute Chemical Shift tensors
 UNSYMMETRIZED TENSORS
 ion 1
 0 0 0
 0 0 0
 0 0 0
 SYMMETRIZED TENSORS
 ion 1
 -1 2 3
 4 -5 6
 7 8 -9
`

describe(`NMR OUTCAR`, () => {
  it(`reads all 42 aluminosilicate gradients and the touching lattice fields`, () => {
    const structure = parse_vasp_outcar_structure(aluminosilicate)
    if (!(`lattice` in structure)) throw new Error(`Expected a crystal`)
    expect(structure.lattice.matrix[2]).toStrictEqual([-0.176296253, 0, -19.396266833])
    expect(structure.sites).toHaveLength(42)
    expect(structure.sites[0].species[0].element).toBe(`Ca`)
    expect(structure.sites.at(-1)?.properties.electric_field_gradient).toStrictEqual([
      [21.142, 31.713, -2.704],
      [31.713, 12.366, -27.994],
      [-2.704, -27.994, -33.508],
    ])
  })

  it.each([
    [false, {}, `structure`],
    [false, { single_frame_trajectories: true }, `trajectory`],
    [true, {}, `trajectory`],
    [true, { prefer_structure: true }, `structure`],
  ] as const)(`routes multi-step=%s with %j to %s`, async (multi, options, expected) => {
    const content = outcar + force_table + efg + (multi ? force_table + shifts : ``)
    const result = await parse_file_content(content, `OUTCAR`, false, options)
    expect(result.type).toBe(expected)
    if (result.type === `trajectory`) {
      expect(result.data.frame_count).toBe(multi ? 2 : 1)
      result.data.dispose()
    } else if (result.type === `structure`) {
      const key = multi ? `chemical_shift_valence` : `electric_field_gradient`
      expect(result.data.sites[0].properties).toHaveProperty(key)
    }
  })

  it(`associates tensors with the last geometry across response SCF cycles, preserving forces`, () => {
    const text = outcar + force_table + efg + force_table + shifts
    expect(is_vasp_nmr_output(text)).toBe(true)
    expect(is_vasp_nmr_output(outcar + force_table, `OUTCAR`)).toBe(false)
    const { frames } = parse_vasp_outcar(text, (warning) => {
      throw new Error(warning)
    })
    expect(frames).toHaveLength(2)
    // oxfmt-ignore
    expect(frames.map(({ structure }) => structure.sites[0].properties)).toStrictEqual([
      { force: [1, 2, 3], electric_field_gradient: [[-3, 4, 5], [4, 1, 6], [5, 6, 2]] },
      { force: [1, 2, 3], chemical_shift_valence: [[-1, 2, 3], [4, -5, 6], [7, 8, -9]] },
    ])
    expect(parse_vasp_outcar_structure(text)).toStrictEqual(frames[1].structure)
  })

  it.each([
    [`cartesian`, `0.00000000-14.00000000 2`, [0, -14, 2]],
    [`fractional`, `0.5 0.25 0`, [1, 0.5, 0]],
  ] as const)(
    `reads %s positions in static NMR output without a force table`,
    async (basis, row, xyz) => {
      const header = outcar.slice(outcar.indexOf(`\n`))
      const text = `${header} position of ions in ${basis} coordinates\n ${row}\n${efg}${shifts}`
      expect(is_vasp_nmr_output(text)).toBe(false)
      expect(is_vasp_nmr_output(text, `run/OUTCAR_nmr.gz`)).toBe(true)
      expect(is_vasp_nmr_output(text, `foo.OUTCAR`)).toBe(true)
      expect(is_vasp_nmr_output(text, `OUTCAR.json`)).toBe(false)
      const structure = parse_vasp_outcar_structure(text)
      expect(structure.sites[0].xyz).toStrictEqual(xyz)
      expect(structure.properties?.tensor_units).toStrictEqual({
        electric_field_gradient: `V/A^2`,
        chemical_shift_valence: `ppm`,
      })
      const run = await parse_file_content(` vasp.6.4.2${text}`, `run.out`, false, {
        single_frame_trajectories: true,
      })
      if (run.type !== `trajectory`) throw new Error(`Expected a trajectory`)
      expect(run.data.frame_count).toBe(1)
      expect(run.data.preview.structure.sites[0].properties).toStrictEqual(
        structure.sites[0].properties,
      )
      run.data.dispose()
    },
  )

  it.each([
    [efg.replace(`V_xz`, `V_yz`), /columns/],
    [efg.replace(`V/A^2`, `au`), /units/],
    [efg.replace(`-3`, `***`), /electric_field_gradient for ion 1/],
    [shifts.replaceAll(`ion 1`, `ion 2`), /chemical_shift_valence for ion 1/],
    [shifts.replace(`7 8 -9`, `7 8`), /expected 3 coordinates/],
    [shifts.split(`UNSYMMETRIZED`)[0], /no SYMMETRIZED/],
    [shifts.split(`UNSYMMETRIZED`)[0] + efg, /no SYMMETRIZED/],
    [shifts.split(`UNSYMMETRIZED`)[0] + force_table + shifts, /no SYMMETRIZED/],
    [efg + efg, /Duplicate/],
    [efg.replace(`  1    -3`, `  1 -3 1 2 4 5 6\n  1    -3`), /extra OUTCAR/],
    [`${shifts} ion 2\n 1 2 3\n 4 5 6\n 7 8 9`, /extra OUTCAR/],
    [force_table.replace(`0 1 0`, `NaN 1 0`) + efg, /without a valid geometry/],
  ] as const)(`rejects malformed or misassigned OUTCAR tensors %#`, (body, error) => {
    expect(() => parse_vasp_outcar_structure(outcar + force_table + body)).toThrow(error)
  })
})
