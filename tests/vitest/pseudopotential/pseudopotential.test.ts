import { BOHR_TO_ANGSTROM, HARTREE_TO_EV } from '#lib/constants.ts'
import {
  amplitude_radius,
  core_sphere_volume,
  find_pseudopotentials,
  integrate_radial,
  missed_kinetic_energy,
  orbital_volume,
  parse_upf,
  radial_norm,
  read_pseudopotentials,
  REAL_HARMONICS,
  resample_radial,
  spherical_bessel,
} from '#lib/pseudopotential/index.ts'
import { marked_lines, radial_series } from '#lib/pseudopotential/curves.ts'
import { describe, expect, test } from 'vite-plus/test'
import { EXTENT, potcar, POTCAR_Z, SMEARING } from './potcar-fixture.ts'

// Hydrogen's 1s and 2p on a logarithmic mesh like that of real files
const radii = Float64Array.from({ length: 1201 }, (_, idx) => Math.exp(-8 + idx * 0.01))
const weights = radii.map((radius) => radius * 0.01)
const wave_1s = radii.map((radius) => 2 * radius * Math.exp(-radius))
const wave_2p = radii.map((radius) => (radius ** 2 * Math.exp(-radius / 2)) / Math.sqrt(24))
const density = wave_1s.map((value) => value ** 2)
const local = radii.map((radius) => -2 / radius)

const numbers = (values: ArrayLike<number>) =>
  Array.from(values, (value) => value.toExponential(14)).join(` `)

const upf_v2 = ({ attrs = ``, chi = numbers(wave_2p), extra = `` } = {}) => `
<UPF version="2.0.1">
<PP_INFO> free text that is no XML: r < 2 & "quotes" </PP_INFO>
<PP_HEADER generated='by "atomic" code' element="H " pseudo_type="USPP"
  has_so="T" core_correction="T" functional=" SLA  PW" z_valence="1.0D0" wfc_cutoff="4.0D+01"
  rho_cutoff="0.0" mesh_size="1000" number_of_wfc="1" number_of_proj="1" ${attrs}/>
<PP_MESH><PP_R type="real">${numbers(radii)}</PP_R><PP_RAB>${numbers(weights)}</PP_RAB></PP_MESH>
<PP_NLCC>${numbers(density)}</PP_NLCC>
<PP_LOCAL>${numbers(local)}</PP_LOCAL>
<PP_NONLOCAL><PP_BETA.1 label="2P" angular_momentum="1" cutoff_radius="1.5"
  ultrasoft_cutoff_radius="1.8">${numbers(wave_2p)}</PP_BETA.1></PP_NONLOCAL>
${extra}
<PP_PSWFC><PP_CHI.1 label="2P" l="1" occupation="0.5">${chi}</PP_CHI.1></PP_PSWFC>
<PP_RHOATOM>${numbers(density)}</PP_RHOATOM>
<PP_SPIN_ORB><PP_RELWFC.1 jchi="1.5"/><PP_RELBETA.1 jjj="0.5"/></PP_SPIN_ORB>
</UPF>`

const upf_v1 = `
<PP_INFO>
</PP_INFO>
<PP_HEADER>
   0                   Version Number
  H                    Element
   NC                  Norm - Conserving pseudopotential
    F                  Nonlinear Core Correction
 SLA  PZ   NOGX NOGC   PZ   Exchange-Correlation functional
    1.00000000000      Z valence
   -5.34834            Total energy
  0.0000000  0.0000000 Suggested cutoff for wfc and rho
    1                  Max angular momentum component
 1201                  Number of points in mesh
    2    1             Number of Wavefunctions, Number of Projectors
 Wavefunctions         nl  l   occ
                       1s  0  1.00
                       2p  1  0.00
</PP_HEADER>
<PP_MESH>
  <PP_R>
${numbers(radii)}
  </PP_R>
  <PP_RAB>
${numbers(weights)}
  </PP_RAB>
</PP_MESH>
<PP_LOCAL>
${numbers(local)}
</PP_LOCAL>
<PP_NONLOCAL>
  <PP_BETA>
    1    1             Beta    L
   3
  1.0D0  2.5-103  3.0
    1.50000   1.80000
  </PP_BETA>
</PP_NONLOCAL>
<PP_PSWFC>
1s    0  1.00          Wavefunction
${numbers(wave_1s)}
2p    1  0.00          Wavefunction
${numbers(wave_2p)}
</PP_PSWFC>
<PP_RHOATOM>
${numbers(density)}
</PP_RHOATOM>`

describe(`parse_upf`, () => {
  test(`reads version 2 with spin-orbit channels and free text that is no XML`, () => {
    // PAW files repeat PP_CHI-like tags in PP_FULL_WFC, whose PP_PSWFC.1 is not PP_PSWFC
    const extra = `<PP_FULL_WFC><PP_PSWFC.1 l="1">9 9 9</PP_PSWFC.1></PP_FULL_WFC>`
    const pseudo = parse_upf(upf_v2({ extra }))
    expect(pseudo).toMatchObject({
      element: `H`,
      type: `US`,
      z_valence: 1,
      wfc_cutoff: 40,
      // orbitals take the radius of the projectors with their l
      orbitals: [{ label: `2P j=3/2`, l: 1, occupation: 0.5, cutoff_radius: 1.8 }],
      projectors: [{ label: `2P j=1/2`, l: 1, cutoff_radius: 1.8 }], // the ultrasoft one
    })
    expect(pseudo.functional.trim()).toBe(`SLA PW`)
    expect(pseudo.rho_cutoff).toBeUndefined()
    expect(pseudo.core_density).toHaveLength(1201)
    expect(pseudo.orbitals[0].values[600]).toBeCloseTo(wave_2p[600], 13)
  })

  test(`works around what ONCVPSP and ATOMPAW write`, () => {
    // the mesh radius as density cutoff, without or beside a cutoff of the wavefunctions
    const rho_cutoffs = [
      [`0`, `12.47`],
      [`40`, `12.47`],
      [`40`, `160`],
    ].map(([wfc, rho]) => {
      const text = upf_v2().replace(`4.0D+01`, wfc)
      return parse_upf(text.replace(`rho_cutoff="0.0"`, `rho_cutoff="${rho}"`)).rho_cutoff
    })
    expect(rho_cutoffs).toStrictEqual([undefined, undefined, 160])
    // a negative outermost lobe, which is flipped for comparisons
    const node = radii.map((radius) => radius * (1 - radius) * Math.exp(-radius))
    const [flipped] = parse_upf(upf_v2({ chi: numbers(node) })).orbitals
    expect(flipped.values[600]).toBeCloseTo(-node[600], 13)
    // ONCVPSP gives the real radius of each l only in its input
    const input = `# atsym  z   nc\nH 1.00 0\n#   l,   rc,      ep\n0   1.35000  -0.8\n1   1.45000  -0.3\n#\n# lloc\n4 5 1.2`
    const oncvpsp = parse_upf(upf_v2({ extra: `<PP_INPUTFILE>\n${input}\n</PP_INPUTFILE>` }))
    for (const { cutoff_radius } of [...oncvpsp.orbitals, ...oncvpsp.projectors])
      expect(cutoff_radius).toBe(1.45)
    // symbols and orbitals in either case
    const other_case = upf_v2().replace(`"H "`, `"SI"`).replaceAll(`"2P"`, `"2p"`)
    expect(find_pseudopotentials(other_case, `Si.upf`)[0].element).toBe(`Si`)
    expect(parse_upf(other_case)).toMatchObject({
      element: `Si`,
      orbitals: [{ label: `2P j=3/2` }],
    })
    // unlabeled orbitals, of which the unoccupied ones are unbound partial waves
    const unlabeled = upf_v2().replace(`<PP_CHI.1 label="2P"`, `<PP_CHI.1`)
    expect(parse_upf(unlabeled).orbitals[0].label).toBe(`l=1 j=3/2`)
    const unbound = unlabeled.replace(`occupation="0.5"`, `occupation=" 0.0000"`)
    expect(parse_upf(unbound).orbitals).toStrictEqual([])
  })

  test(`reads version 1, padding shorter projectors`, () => {
    const { projectors, orbitals, core_density, ...pseudo } = parse_upf(upf_v1)
    expect(pseudo).toMatchObject({ element: `H`, type: `NC`, z_valence: 1 })
    expect(pseudo.functional).toBe(`SLA PZ NOGX NOGC PZ`)
    expect([core_density, pseudo.wfc_cutoff]).toStrictEqual([undefined, undefined])
    expect(orbitals.map(({ label, l }) => [label, l])).toStrictEqual([
      [`1S`, 0],
      [`2P`, 1],
    ])
    expect(orbitals[1].values[600]).toBeCloseTo(wave_2p[600], 13)
    // version 2 names the number of values in an attribute
    const short_v2 = upf_v2()
      .replace(`<PP_BETA.1`, `<PP_BETA.1 size=" 3"`)
      .replace(`cutoff_radius="1.8">${numbers(wave_2p)}`, `cutoff_radius="1.8">1 2.5-103 3`)
    for (const [{ values }] of [projectors, parse_upf(short_v2).projectors]) {
      expect(values).toHaveLength(1201)
      expect(Array.from(values.slice(0, 4))).toStrictEqual([1, 2.5e-103, 3, 0])
    }
    // one name for all orbitals would mix up their shapes
    const nameless = upf_v1.replaceAll(/\d[sp](?=.*Wavefunction)/g, `NL`)
    expect(nameless).not.toBe(upf_v1)
    expect(parse_upf(nameless).orbitals.map(({ label }) => label)).toStrictEqual([
      `l=0`,
      `l=1`,
    ])
  })

  test.each([
    [`<qe_pp:pseudo></qe_pp:pseudo>`, `Schema-based UPF`],
    [`POTCAR`, `no PP_HEADER section`],
    [upf_v2().replace(`element="H "`, `element=""`), `UPF header names no element`],
    [
      upf_v2().replace(`mesh_size="1000"`, `mesh_size="3"`).replace(numbers(radii), `1 2 3`),
      `UPF mesh needs 4 points, got 3`,
    ],
    [upf_v2().replace(`USPP`, `1/r`), `Unsupported UPF pseudopotential type 1/r`],
    [upf_v2({ chi: `1 2 3` }), `PP_CHI.1: expected 1201 of 1201 values, got 3`],
    [upf_v2({ chi: numbers(wave_2p).replace(/^\S+/, `NaN`) }), `expected a number, got NaN`],
    [upf_v2().replace(`</PP_RHOATOM>`, ``), `PP_RHOATOM is not closed`],
  ])(`rejects input %#`, (text, message) => {
    expect(() => parse_upf(text)).toThrow(message)
  })
})

describe(`POTCAR`, () => {
  const read_potcar = (text: string) => find_pseudopotentials(text, `POTCAR`)[0].read()

  test(`converts VASP's tables to Bohr and Rydberg`, () => {
    const [{ read, wfc_cutoff }] = find_pseudopotentials(potcar(), `POTCAR`)
    const data = read()
    expect(read()).toBe(data) // parsed once
    expect(data).toMatchObject({ element: `H`, type: `PAW`, functional: `PBE`, z_valence: 3 })
    expect(data.wfc_cutoff).toBeCloseTo((2 * 250) / HARTREE_TO_EV, 12)
    expect(wfc_cutoff).toBe(data.wfc_cutoff)
    // the table's trailing zero has no place on the plot's log axis, but stays
    expect(data.cutoff_errors?.errors).toStrictEqual([5770, 925, 98.8, 0])
    expect(data.cutoff_errors?.cutoffs[2]).toBeCloseTo(
      (2 * 20 * 1.05 ** 2) / HARTREE_TO_EV,
      12,
    )

    // densities and potential go on past the partial waves, which end at 1.5 Å
    expect(data.radii.at(-1)).toBeGreaterThan(10)
    const charge = integrate_radial(data.valence_density, data.weights)
    expect(charge).toBeCloseTo(POTCAR_Z, 4)
    const width = SMEARING / BOHR_TO_ANGSTROM
    for (const [idx, radius] of data.radii.entries()) {
      if (radius < 0.01 || radius > 8) continue
      const gaussian = Math.exp(-((radius / width) ** 2)) / (Math.sqrt(Math.PI) * width) ** 3
      expect(Math.abs((data.core_density?.[idx] ?? NaN) - gaussian)).toBeLessThan(1e-6)
    }
    const at = (radius: number) => data.radii.findIndex((value) => value >= radius)
    const [center, far] = [data.local[0], data.local[at(6)] * data.radii[at(6)]]
    expect(center).toBeCloseTo((-4 * POTCAR_Z) / (Math.sqrt(Math.PI) * width), 2) // erf(r/a)/r
    expect(far).toBeCloseTo(-2 * POTCAR_Z, 2)

    // one of two partial waves is a shell of the atom
    expect(data.orbitals).toHaveLength(1)
    const [orbital] = data.orbitals
    expect(orbital).toMatchObject({ label: `1S`, l: 0, occupation: 1, cutoff_radius: 1.3 })
    expect(orbital.values).toHaveLength(300)
    for (const [idx, value] of orbital.values.entries()) {
      const radius = data.radii[idx]
      expect(Math.abs(value - 2 * radius * Math.exp(-radius))).toBeLessThan(1e-9)
      expect(Math.abs((orbital.all_electron?.[idx] ?? NaN) - 2 * value)).toBeLessThan(1e-9)
    }
    expect(amplitude_radius(data.radii, orbital.values, 0.01)).toBeCloseTo(
      1.5 / BOHR_TO_ANGSTROM,
      9,
    )
    expect(data.projectors.map(({ l, cutoff_radius }) => [l, cutoff_radius])).toStrictEqual([
      [0, 1.3],
      [0, 1.1],
    ])
    // partial waves that reach past the 10 Bohr of the densities get a mesh as long
    const wide = read_potcar(potcar({ grid_end: 8 }))
    expect(wide.radii).toHaveLength(300)
    expect(radial_norm(wide.orbitals[0].values, wide.weights)).toBeCloseTo(1, 6)
    const middle = at(EXTENT / 2 / BOHR_TO_ANGSTROM)
    const expected =
      data.radii[middle] *
      BOHR_TO_ANGSTROM ** 1.5 *
      Math.cos((Math.PI / 2) * ((data.radii[middle] * BOHR_TO_ANGSTROM) / EXTENT)) ** 2
    expect(data.projectors[0].values[middle]).toBeCloseTo(expected, 6)
  })

  test(`plots all-electron orbitals as thin companions`, () => {
    const [entry] = read_pseudopotentials([{ filename: `POTCAR`, text: potcar() }])
    const options = {
      units: { length_unit: `Bohr`, energy_unit: `Ry` } as const,
      r_max: 2,
      all_electron: true,
    }
    const panes = [{ ...entry, color: `red` }]
    const [pseudo, truth] = radial_series(panes, `orbitals`, options)
    expect(truth.label).toBe(`${pseudo.label} all-electron`)
    expect([pseudo, truth].map(({ line_style }) => line_style?.width)).toStrictEqual([2, 1])
    // same distance on 4 times finer steps, twice the fixture's pseudo-orbital
    expect(truth.x[200]).toBeCloseTo(pseudo.x[50], 12)
    expect(truth.y[200]).toBeCloseTo(2 * pseudo.y[50], 6)
    // another file's orbitals of the same name share its dashes, whatever their order
    const [orbital] = entry.data.orbitals
    const other = { ...orbital, label: `other` }
    const more = { ...entry.data, orbitals: [other, orbital] }
    const pair = [...panes, { data: more, label: `more`, color: `blue` }]
    const dashes = radial_series(pair, `orbitals`, options).map(({ line_style, curve }) => [
      curve,
      line_style?.dash,
    ])
    const [same, dashed] = [
      [orbital.label, undefined],
      [`other`, `6 4`],
    ]
    expect(dashes).toStrictEqual([same, same, dashed, dashed, same, same])
    const without = radial_series(panes, `orbitals`, { ...options, all_electron: false })
    expect(without.map(({ label }) => label)).toStrictEqual([pseudo.label])
    // VASP's table in the file's 5% steps, without its trailing zero
    const [{ x, y }] = radial_series(panes, `cutoff`, options)
    const per_rydberg = HARTREE_TO_EV / 2
    expect(Array.from(x, (cutoff) => cutoff * per_rydberg)).toStrictEqual(
      [20, 21, 22.05].map((cutoff) => expect.closeTo(cutoff, 9)),
    )
    expect(y[0] * per_rydberg).toBeCloseTo(5770, 9)
    // the same file twice is one, another of its name is numbered
    const again = potcar().replace(`ZVAL`, ` ZVAL`)
    const files = [potcar(), potcar(), again].map((text) => ({ filename: `POTCAR`, text }))
    expect(read_pseudopotentials(files).map(({ label }) => label)).toStrictEqual([
      entry.label,
      `${entry.label} (2)`,
    ])
    expect(() => read_pseudopotentials([{ filename: `INCAR`, text: `ENCUT = 520` }])).toThrow(
      `INCAR is no UPF or POTCAR`,
    )
  })

  test(`lists each dataset of a compound, and what other files hold`, () => {
    const both = potcar() + potcar({ element: `Li`, title: `PAW_PBE Li_sv 01Jan2000` })
    const listed = find_pseudopotentials(both, `POTCAR`)
    expect(listed.map(({ label, element }) => [label, element])).toStrictEqual([
      [`PAW_PBE H 01Jan2000`, `H`],
      [`PAW_PBE Li_sv 01Jan2000`, `Li`],
    ])
    expect(listed[1].read().element).toBe(`Li`)
    for (const upf of [upf_v1, upf_v2()]) {
      const { wfc_cutoff } = parse_upf(upf)
      expect(find_pseudopotentials(upf, `H.upf`)).toStrictEqual([
        { label: `H.upf`, element: `H`, wfc_cutoff, text: upf, read: expect.any(Function) },
      ])
    }
    const header_only = potcar().split(`END of PSCTR`)[0] // the PSCTR file beside each POTCAR
    expect(find_pseudopotentials(header_only, `PSCTR`)).toStrictEqual([])
    expect(find_pseudopotentials(`<UPFOLDER><PP_HEADERS>`, `notes.xml`)).toStrictEqual([])
    // an overflowing Fortran field, not a number, must not hang the parser either
    const overflow = potcar().replace(` grid\n `, ` grid\n ******`)
    expect(() => read_potcar(overflow)).toThrow(`bad number in grid`)
    const bare = potcar().replace(`atomic pseudo charge-density`, `other`)
    const no_density = `POTCAR PAW_PBE H 01Jan2000: no valence density`
    expect(() => read_potcar(bare)).toThrow(no_density)
  })
})

describe(`marked_lines`, () => {
  const { data } = read_pseudopotentials([{ filename: `POTCAR`, text: potcar() }])[0]
  const lines_of = (...core_radii: number[]) => {
    const panes = core_radii.map((cutoff_radius, idx) => {
      const shown = { ...data.orbitals[0], cutoff_radius }
      return { label: `file ${idx}`, data, color: `color ${idx}`, shown }
    })
    const units = { length_unit: `Bohr`, energy_unit: `eV` } as const
    return marked_lines(panes, `orbitals`, units).map(({ annotation, style }) => [
      annotation?.text,
      annotation?.offset?.y,
      style?.color,
    ])
  }
  const shared = `var(--text-color, currentColor)`

  test(`names up to three files, those with one radius on one line`, () => {
    expect(lines_of(1.5, 2, 1.5)).toStrictEqual([
      [`file 1\nr<sub>core</sub>`, 16, `color 1`],
      [`file 0\nfile 2\nr<sub>core</sub>`, 61, shared],
    ])
  })

  test.each([
    [90, `right`],
    [132, `left`], // Hf stringent: no room for a label on phones
  ])(`a cutoff of %d Ry is labeled on the %s`, (normal, side) => {
    const tests = { cutoffs: { low: normal, normal, high: normal } }
    const panes = [{ label: `file`, data, color: `red`, tests }]
    const units = { length_unit: `Å`, energy_unit: `Ry` } as const
    expect(marked_lines(panes, `cutoff`, units)[0].annotation?.side).toBe(side)
  })

  test(`labels each line with its value for more files`, () => {
    expect(lines_of(1.5, 2, 1.5, 1.1)).toStrictEqual([
      [`r<sub>core</sub> = 2 Bohr`, 7, `color 1`],
      [`1.5 Bohr (2 files)`, 25, shared],
      [`1.1 Bohr`, 43, `color 3`],
    ])
  })
})

describe(`radial functions`, () => {
  test(`integrates and resamples hydrogen orbitals`, () => {
    expect(radial_norm(wave_1s, weights)).toBeCloseTo(1, 7)
    expect(integrate_radial([1, 1, 1, 1], [1, 1, 1, 1])).toBeCloseTo(3, 12) // even count
    // 1s falls as e^-r
    expect(amplitude_radius(radii, wave_1s, Math.exp(-3))).toBeCloseTo(3, 1)
    const { step, values } = resample_radial(radii, wave_1s, 10)
    expect(values).toHaveLength(501)
    const errors = values.map((value, idx) =>
      Math.abs(value - 2 * idx * step * Math.exp(-idx * step)),
    )
    expect(Math.max(...errors)).toBeLessThan(1e-7)
  })

  test.each([0, 1, 2, 3])(`spherical_bessel(%i) solves its recurrence for all x`, (order) => {
    expect(spherical_bessel(order, 0)).toBe(order === 0 ? 1 : 0)
    // across the switch from series to recurrence: j_l + j_l+2 = (2l + 3)/x j_l+1
    for (const x of [0.01, 0.9, order + 0.99, order + 1.01, order + 2.5, 30]) {
      const sum = spherical_bessel(order, x) + spherical_bessel(order + 2, x)
      expect(sum).toBeCloseTo(((2 * order + 3) / x) * spherical_bessel(order + 1, x), 12)
    }
  })

  // |χ(q)|² of hydrogen's 1s and 2p in atomic units
  test.each([
    [0, wave_1s, (q_sq: number) => 32 / Math.PI / (1 + q_sq) ** 4],
    [1, wave_2p, (q_sq: number) => ((4 / 3 / Math.PI) * q_sq) / (0.25 + q_sq) ** 6],
  ] as const)(`missed_kinetic_energy matches l=%i analytically`, (l, values, momentum) => {
    const cutoffs = [1, 10, 40]
    const missed = missed_kinetic_energy(radii, { l, values }, cutoffs)
    const q_max = 2 * Math.sqrt(40)
    const integral = (q_min: number, power: number) => {
      const dq = (q_max - q_min) / 20_000
      let sum = 0
      for (let idx = 0; idx < 20_000; idx++) {
        const wave_number = q_min + (idx + 0.5) * dq
        sum += wave_number ** power * momentum(wave_number ** 2) * dq
      }
      return sum
    }
    expect(integral(0, 2)).toBeCloseTo(1, 3) // the reference is normalized
    for (const [idx, cutoff] of cutoffs.entries()) {
      const expected = integral(Math.sqrt(cutoff), 4) * (HARTREE_TO_EV / 2) * 1000
      expect(Math.abs(missed[idx] / expected - 1)).toBeLessThan(0.005)
    }
  })
})

describe(`volumes`, () => {
  test.each([0, 1, 2, 3])(`real harmonics of l=%i are orthonormal`, (l) => {
    const [n_theta, n_phi] = [200, 24]
    const directions = Array.from({ length: n_theta * n_phi }, (_, idx) => {
      const z = (2 * (Math.floor(idx / n_phi) + 0.5)) / n_theta - 1
      const [radius, phi] = [Math.sqrt(1 - z * z), (2 * Math.PI * (idx % n_phi)) / n_phi]
      return [radius * Math.cos(phi), radius * Math.sin(phi), z] as const
    })
    const shapes = REAL_HARMONICS[l]
    expect(shapes).toHaveLength(2 * l + 1)
    for (const shape of shapes) {
      for (const other of shapes) {
        const sum = directions.reduce(
          (acc, dir) => acc + shape.at(...dir) * other.at(...dir),
          0,
        )
        const overlap = (sum * 4 * Math.PI) / directions.length
        expect(overlap).toBeCloseTo(shape === other ? 1 : 0, 3)
      }
    }
  })

  test(`orbital_volume samples f(r)·Y on a cube in Å`, () => {
    const options = { half_width: 3, n_grid: 7, id: `1s` }
    const volume = orbital_volume(radii, { values: wave_1s, l: 0 }, options)
    const at = (x: number, y: number, z: number) => volume.values[(x * 7 + y) * 7 + z]
    const exact = (radius: number) =>
      Math.exp(-radius) / Math.sqrt(Math.PI * BOHR_TO_ANGSTROM ** 3)
    expect(at(3, 3, 3) / exact(0)).toBeCloseTo(1, 3) // finite at the nucleus
    expect(at(3, 5, 3)).toBeCloseTo(exact(2), 5)
    expect(volume.lattice[0][0]).toBeCloseTo(6 * 0.529177, 5)
    expect(volume.origin[0]).toBeCloseTo(-3 * 0.529177, 5)
    // p_z: odd in z only, zero at the nucleus
    const p_options = { ...options, shape_idx: 2 }
    const p_z = orbital_volume(radii, { values: wave_2p, l: 1 }, p_options).values
    expect(p_z[(3 * 7 + 3) * 7 + 3]).toBe(0)
    expect(p_z[(3 * 7 + 3) * 7 + 5]).toBeCloseTo(-p_z[(3 * 7 + 3) * 7 + 1], 12)
    expect(p_z[(3 * 7 + 5) * 7 + 3]).toBeCloseTo(0, 12)
    expect(() => orbital_volume(radii, { values: wave_1s, l: 4 }, options)).toThrow(`l=4`)
    for (const [half_width, n_grid] of [
      [3, 1],
      [3, 2.5],
      [0, 7],
      [NaN, 7],
    ])
      expect(() => core_sphere_volume(half_width, n_grid)).toThrow(`got ${n_grid} and`)
  })

  test(`amplitudes in Å^-3/2 stay normalized`, () => {
    const volume = orbital_volume(
      radii,
      { values: wave_2p, l: 1 },
      { half_width: 12, id: `2p` },
    )
    expect(volume.units).toBe(`Å^-3/2`)
    const spacing = (24 / 71) * 0.529177210544
    const norm = volume.values.reduce((sum, value) => sum + value ** 2 * spacing ** 3, 0)
    expect(norm).toBeCloseTo(1, 2)
  })

  test(`core_sphere_volume is half_width - r`, () => {
    const { values } = core_sphere_volume(2, 5)
    const depths = [values[62], values[52], values[0]].map((depth) => depth / BOHR_TO_ANGSTROM)
    for (const [idx, depth] of [2, 0, 2 - Math.sqrt(12)].entries())
      expect(depths[idx]).toBeCloseTo(depth, 12)
  })
})
