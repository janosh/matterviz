import type { TrajectoryRun } from '#lib/trajectory/run.ts'
import {
  FrameView,
  materialize_frame,
  materialize_frame_result,
  raise_vector_maxima,
} from '#lib/trajectory/frame.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import { create_cart_to_frac, create_frac_to_cart, dot } from '#lib/math.ts'
import type {
  Complex,
  PhononModeData,
  PhononModeSelection,
  VibrationalSpectrum,
} from '#lib/spectral/index.ts'
import {
  default_phonon_supercell,
  is_commensurate_phonon_supercell,
  is_imaginary_frequency,
  is_phonon_band_coloring,
  nearest_qpoint_with_eigenvector,
  PHONON_VECTOR_KEY,
  phonon_band_structure_from_modes,
  phonon_mode_character,
  phonon_mode_pattern,
  phonon_mode_run,
  phonon_mode_values,
  phonon_qpoint_labels,
  phonon_supercell,
  qpoint_has_eigenvectors,
} from '#lib/spectral/phonon-modes.ts'
import { parse_phonon_modes } from '#lib/spectral/parse-phonon-modes.ts'
import { get_structure_vector_keys } from '#lib/structure/vectors.ts'
import { compute_bonds, explicit_only, get_bond_key } from '#lib/structure/bonding.ts'
import type { PolyhedraSettings } from '#lib/structure/polyhedra.ts'
import { compute_polyhedra, polyhedra_options_from } from '#lib/structure/polyhedra.ts'
import { describe, expect, it } from 'vite-plus/test'
import cspbi3_band_yaml from '#site/phonons/ir-raman/CsPbI3-Pnma-band.yaml.gz?raw'
import nacl_band_yaml from '#site/phonons/ir-raman/NaCl-Gamma-X-band.yaml?raw'
import { fcc_primitive_matrix, IDENTITY_MATRIX3 } from '../test-fixtures.ts'

const nacl_data = parse_phonon_modes(nacl_band_yaml)
const optical = nacl_data.qpoints[0].modes[3].eigenvector ?? [] // NaCl's first optical mode at Γ

// Every frame of a mode, through the three stages the mode explorer runs
const phonon_mode_trajectory = (
  data: PhononModeData,
  selection: PhononModeSelection,
  options: Parameters<typeof phonon_mode_run>[1] & { supercell?: Vec3 } = {},
) => {
  const { supercell, ...run_options } = options
  const pattern = phonon_mode_pattern(phonon_supercell(data, supercell), data, selection)
  const run = phonon_mode_run(pattern, run_options)
  const frames = Array.from({ length: run.frame_count }, (_unused, frame_idx) => {
    const frame = materialize_frame_result(run.read_frame(frame_idx))
    if (frame instanceof Promise) throw new TypeError(`Phonon mode runs must be synchronous`)
    return frame
  })
  return Object.assign(run, { frames })
}

// one atom's complex (x, y, z) eigenvector block
const cvec3 = (c_x: Complex, c_y: Complex, c_z: Complex): Complex[] => [c_x, c_y, c_z]
const real_x = [cvec3([1, 0], [0, 0], [0, 0])]
const first_mode = { qpoint_idx: 0, mode_idx: 0 }
const run_first_mode = (data: PhononModeData, supercell: Vec3, amplitude = 1, n_frames = 4) =>
  phonon_mode_trajectory(data, first_mode, { amplitude, supercell, n_frames })

function make_mode_data(
  eigenvector: Complex[][] = real_x,
  q_position: Vec3 = [0, 0, 0],
  masses = [1],
): PhononModeData {
  return {
    n_atoms: masses.length,
    atoms: masses.map((mass, atom_idx) => ({
      symbol: atom_idx === 0 ? `H` : `He`,
      mass,
      coordinates: [atom_idx / 2, 0, 0],
    })),
    lattice: IDENTITY_MATRIX3,
    qpoints: [{ q_position, distance: null, modes: [{ frequency: 2, eigenvector }] }],
    path_segments: [],
  }
}

const displacement_at = (data: PhononModeData, frame_idx: number, site_idx: number): Vec3 => {
  const trajectory = run_first_mode(data, [1, 1, 1])
  return trajectory.frames[frame_idx].structure.sites[site_idx].properties
    .phonon_displacement as Vec3
}

describe(`phonon_mode_trajectory`, () => {
  it(`defaults to a 3x3x2 supercell with a 0.3 A excursion`, () => {
    const trajectory = phonon_mode_trajectory(make_mode_data(), first_mode)
    const { sites } = trajectory.frames[0].structure
    const displacement = sites[0].properties.phonon_displacement as Vec3
    expect(trajectory.metadata).toMatchObject({ amplitude: 0.3, supercell: [3, 3, 2] })
    const unit_sites = sites.filter(({ provenance }) => provenance?.image_of === undefined)
    expect(unit_sites).toHaveLength(18)
    expect(Math.hypot(...displacement)).toBeCloseTo(0.3, 14)
  })

  it(`undoes mass weighting while preserving relative eigenvector amplitudes`, () => {
    const block = cvec3([1 / Math.sqrt(2), 0], [0, 0], [0, 0])
    const data = make_mode_data([block, block], [0, 0, 0], [1, 4])
    expect(displacement_at(data, 0, 0)).toStrictEqual([1, 0, 0])
    expect(displacement_at(data, 0, 1)).toStrictEqual([0.5, 0, 0])
  })

  it(`turns complex quadrature components into orthogonal phase motion`, () => {
    const component = 1 / Math.sqrt(2)
    const data = make_mode_data([cvec3([component, 0], [0, component], [0, 0])])
    expect(displacement_at(data, 0, 0)[0]).toBeCloseTo(1, 14)
    expect(displacement_at(data, 0, 0)[1]).toBeCloseTo(0, 14)
    expect(displacement_at(data, 1, 0)[0]).toBeCloseTo(0, 14)
    expect(displacement_at(data, 1, 0)[1]).toBeCloseTo(1, 14)
  })

  it.each([0, -1, 1])(`applies Bloch phase with a basis translated by %s cells`, (shift) => {
    const data = make_mode_data(real_x, [0.5, 0, 0])
    data.atoms[0].coordinates = [shift, 0, 0]
    const sites = run_first_mode(data, [2, 1, 1]).frames[0].structure.sites
    expect(sites[0].properties.phonon_displacement).toStrictEqual([1, 0, 0])
    expect(sites[1].properties.phonon_displacement).toStrictEqual([-1, 0, 0])
  })

  it(`applies Bloch phase to positive-face copies in noncommensurate cells`, () => {
    const trajectory = run_first_mode(make_mode_data(real_x, [0.375, 0, 0]), [3, 1, 1])
    const positive_x_image = trajectory.frames[0].structure.sites.find(
      ({ abc, provenance }) =>
        provenance?.image_of !== undefined &&
        abc[0] > 1 &&
        abc.slice(1).every((coordinate) => coordinate === 0),
    )
    if (!positive_x_image) throw new Error(`Expected a positive x-face image atom`)
    const displacement = positive_x_image.properties.phonon_displacement as Vec3
    expect(displacement[0]).toBeCloseTo(Math.SQRT1_2, 14)
    expect(displacement.slice(1)).toStrictEqual([0, 0])
    expect(get_structure_vector_keys(trajectory.frames[0].structure)).toStrictEqual([
      PHONON_VECTOR_KEY,
    ])
  })

  it(`removes arbitrary global complex phase`, () => {
    const real = phonon_mode_trajectory(make_mode_data(real_x), first_mode)
    const imaginary_x = [cvec3([0, 1], [0, 0], [0, 0])]
    const imaginary = phonon_mode_trajectory(make_mode_data(imaginary_x), first_mode)
    const real_positions = real.frames.flatMap((frame) => frame.structure.sites[0].xyz)
    const imaginary_positions = imaginary.frames.flatMap(
      (frame) => frame.structure.sites[0].xyz,
    )
    const max_abs_error = Math.max(
      ...real_positions.map((value, value_idx) =>
        Math.abs(value - imaginary_positions[value_idx]),
      ),
    )
    expect(max_abs_error).toBeLessThanOrEqual(2 * Number.EPSILON)
  })

  it(`sets the requested excursion and keeps Cartesian/fractional coordinates consistent`, () => {
    const trajectory = run_first_mode(make_mode_data(), [2, 1, 1], 0.3, 8)
    const first_displacement = trajectory.frames[0].structure.sites[0].properties
      .phonon_displacement as Vec3
    expect(Math.hypot(...first_displacement)).toBeCloseTo(0.3, 14)
    const last_displacement = trajectory.frames.at(-1)?.structure.sites[0].properties
      .phonon_displacement as Vec3
    expect(last_displacement).not.toStrictEqual(first_displacement)
    expect(
      trajectory.frames.some(({ structure }) =>
        structure.sites.some(({ abc }) => abc.some((coord) => coord < 0 || coord >= 1)),
      ),
    ).toBe(true)
    for (const { structure } of trajectory.frames) {
      if (!(`lattice` in structure)) throw new Error(`Expected a crystal trajectory frame`)
      expect(structure.lattice.pbc).toStrictEqual([false, false, false])
      const frac_to_cart = create_frac_to_cart(structure.lattice.matrix)
      for (const site of structure.sites)
        site.xyz.forEach((value, axis) =>
          expect(frac_to_cart(site.abc)[axis]).toBeCloseTo(value, 14),
        )
    }
    const cyclic_steps = trajectory.frames.map(({ structure }, frame_idx) => {
      const next_structure =
        trajectory.frames[(frame_idx + 1) % trajectory.frames.length].structure
      return Math.max(
        ...structure.sites.flatMap((site, site_idx) =>
          site.xyz.map((coordinate, axis) =>
            Math.abs(coordinate - next_structure.sites[site_idx].xyz[axis]),
          ),
        ),
      )
    })
    expect(cyclic_steps.at(-1)).toBeLessThanOrEqual(Math.max(...cyclic_steps.slice(0, -1)))
  })

  // TECE mp-22913: the Br partners of the low-face Cu atoms lie outside the cell.
  const cubr_data = (br: number): PhononModeData => ({
    ...make_mode_data([...real_x, ...real_x], [0, 0, 0], [63.546, 79.904]),
    lattice: fcc_primitive_matrix(5.7166),
    atoms: [
      { symbol: `Cu`, mass: 63.546, coordinates: [0, 0, 0] },
      { symbol: `Br`, mass: 79.904, coordinates: [br, br, br] },
    ],
  })
  it.each([
    [`NaCl`, nacl_data, 3, 6],
    ...[-0.25, 0.75, 1.75].map((br) => [`CuBr (Br=${br})`, cubr_data(br), 0, 4] as const),
  ] as const)(
    `completes %s boundary bonds and keeps topology fixed`,
    (_name, data, mode_idx, coordination) => {
      const trajectory = phonon_mode_trajectory(
        data,
        { qpoint_idx: 0, mode_idx },
        { amplitude: 0.6, supercell: [3, 3, 2], n_frames: 12 },
      )
      const frame_bonds = trajectory.frames.map(({ structure }) =>
        compute_bonds(structure, `explicit_only`),
      )
      const first_structure = trajectory.frames[0].structure
      if (!(`lattice` in first_structure)) throw new Error(`Expected a crystal frame`)
      const degrees = new Uint32Array(first_structure.sites.length)
      for (const { site_idx_1, site_idx_2 } of frame_bonds[0]) {
        degrees[site_idx_1]++
        degrees[site_idx_2]++
      }
      const cart_to_frac = create_cart_to_frac(first_structure.lattice.matrix)
      const equilibrium_abc = (site: (typeof first_structure.sites)[number]): Vec3 => {
        const displacement = site.properties.phonon_displacement as Vec3
        return cart_to_frac(
          site.xyz.map((coordinate, axis) => coordinate - displacement[axis]) as Vec3,
        )
      }
      expect(degrees.every((degree) => degree > 0)).toBe(true)
      for (const [site_idx, site] of first_structure.sites.entries()) {
        if (site.provenance?.completion) continue
        expect(degrees[site_idx], `${site.label} coordination`).toBe(coordination)
      }
      const image_sites = first_structure.sites.filter(
        ({ provenance }) => provenance?.image_of !== undefined,
      )
      expect(image_sites.length).toBeGreaterThan(0)
      for (const site of image_sites) {
        const source_idx = site.provenance?.image_of
        if (source_idx === undefined) throw new Error(`Expected an image source`)
        const source_abc = equilibrium_abc(first_structure.sites[source_idx])
        const shift = equilibrium_abc(site).map((coord, axis) => coord - source_abc[axis])
        expect(shift.some((coordinate) => Math.abs(coordinate) > 0.5)).toBe(true)
        shift.forEach((coordinate) =>
          expect(coordinate).toBeCloseTo(Math.round(coordinate), 12),
        )
      }
      const bond_keys = frame_bonds.map((bonds) =>
        bonds.map(({ site_idx_1, site_idx_2, cell_shift }) =>
          get_bond_key(site_idx_1, site_idx_2, cell_shift),
        ),
      )
      expect(bond_keys).toStrictEqual(trajectory.frames.map(() => bond_keys[0]))
      expect(frame_bonds.flat().every(({ cell_shift }) => cell_shift === undefined)).toBe(true)
      expect(frame_bonds[1].map(({ bond_length }) => bond_length)).not.toStrictEqual(
        frame_bonds[0].map(({ bond_length }) => bond_length),
      )
    },
  )

  const no_eigenvector = make_mode_data()
  no_eigenvector.qpoints[0].modes[0].eigenvector = null
  const zero_mass = make_mode_data()
  zero_mass.atoms[0].mass = 0
  type TrajectoryArgs = Parameters<typeof phonon_mode_trajectory>
  // oxfmt-ignore
  it.each<[string, TrajectoryArgs[0], TrajectoryArgs[1], TrajectoryArgs[2], RegExp]>([
    [`zero amplitude`, make_mode_data(), first_mode, { amplitude: 0 }, /amplitude must be a positive/],
    [`one frame`, make_mode_data(), first_mode, { n_frames: 1 }, /at least 2 integer frames/],
    [`invalid supercell`, make_mode_data(), first_mode, { supercell: [1, 0, 1] }, /positive integers/],
    [`oversized supercell`, make_mode_data(), first_mode, { supercell: [500, 500, 1] }, /would display 250000 sites.*exceeding the 200000 limit/],
    [`q-point index out of range`, make_mode_data(), { qpoint_idx: 1, mode_idx: 0 }, {}, /q-point index 1 is outside/],
    [`mode index out of range`, make_mode_data(), { qpoint_idx: 0, mode_idx: 1 }, {}, /mode index 1 is outside/],
    // messages number modes and q-points from 1, like the mode explorer
    [`a missing eigenvector`, no_eigenvector, first_mode, {}, /mode 1 at q-point 1 has no eigenvector/],
    [`a zero mass`, zero_mass, first_mode, {}, /invalid mass 0/],
  ])(`rejects %s`, (_name, data, selection, options, error) => {
    expect(() => phonon_mode_trajectory(data, selection, options)).toThrow(error)
  })

  it.each([
    [[0.5, 0, 0], [2, 1, 1], true],
    [[0.5, 0, 0], [3, 1, 1], false],
    [[1 / 3, 0.25, 0], [3, 4, 1], true],
    [[0.3333333, 0.3333333, 0], [3, 3, 2], true], // band.yaml's 7 decimals
    [[0.0833333, 0.4285714, 0.6666667], [12, 7, 3], true],
    [[0.33333, 0, 0], [3, 1, 1], false], // off by more than that rounding
  ] as [Vec3, Vec3, boolean][])(
    `q-point %j is commensurate with supercell %j: %s`,
    (q_position, supercell, expected) => {
      expect(is_commensurate_phonon_supercell(q_position, supercell)).toBe(expected)
    },
  )
})

// Frames are never imaged again, so the supercell completes the viewer's live polyhedra
// settings itself: each displayed Sr and (bonded mode) O copy gets a whole polyhedron, where
// the default settings' corner copies left one SrO12 and 12 OTi2Sr4
const srtio3_cell = {
  n_atoms: 5,
  // oxfmt-ignore
  lattice: [[3.9, 0, 0], [0, 3.9, 0], [0, 0, 3.9]],
  atoms: [
    { symbol: `Sr`, mass: 87.62, coordinates: [0, 0, 0] },
    { symbol: `Ti`, mass: 47.87, coordinates: [0.5, 0.5, 0.5] },
    { symbol: `O`, mass: 16, coordinates: [0.5, 0.5, 0] },
    { symbol: `O`, mass: 16, coordinates: [0.5, 0, 0.5] },
    { symbol: `O`, mass: 16, coordinates: [0, 0.5, 0.5] },
  ],
} satisfies Pick<PhononModeData, `n_atoms` | `atoms` | `lattice`>
it.each<[PolyhedraSettings, number, Record<string, string>]>([
  [{}, 71, { Ti: `8x6` }],
  [{ polyhedra_included_elements: [`Sr`] }, 179, { Sr: `27x12`, Ti: `8x6` }],
  [{ polyhedra_neighbor_mode: `bonded` }, 95, { O: `36x6`, Ti: `8x6` }],
])(`phonon supercells complete live polyhedra settings %j`, (settings, n_sites, expected) => {
  const options = polyhedra_options_from(settings)
  const { structure } = phonon_supercell(srtio3_cell, [2, 2, 2], options)
  expect(structure.sites).toHaveLength(n_sites)
  expect(
    structure.sites.some((site) => site.provenance?.polyhedron_center !== undefined),
  ).toBe(false)
  // per center element: polyhedron count x vertex counts, as the viewer draws them
  const drawn: Record<string, number[]> = {}
  for (const { center_element, vertex_site_idxs } of compute_polyhedra(
    structure,
    explicit_only(structure),
    options,
  ))
    (drawn[center_element] ??= []).push(vertex_site_idxs.length)
  expect(
    Object.fromEntries(
      Object.entries(drawn).map(([elem, counts]) => [
        elem,
        `${counts.length}x${[...new Set(counts)].join(`,`)}`,
      ]),
    ),
  ).toStrictEqual(expected)
})

describe(`staged phonon runs`, () => {
  it(`shares one supercell across modes and synthesises frames on read`, () => {
    const cell = phonon_supercell(nacl_data, [2, 2, 2])
    const [pattern_a, pattern_b] = [3, 4].map((mode_idx) =>
      phonon_mode_pattern(cell, nacl_data, { qpoint_idx: 0, mode_idx }),
    )
    for (const pattern of [pattern_a, pattern_b]) expect(pattern.supercell).toBe(cell)
    const other_data = { ...nacl_data, n_atoms: nacl_data.n_atoms + 1 }
    expect(() =>
      phonon_mode_pattern(cell, other_data, { qpoint_idx: 0, mode_idx: 3 }),
    ).toThrow(/supercell was built for/)
    expect(pattern_a.displacements).toHaveLength(cell.structure.sites.length * 6)
    // Normalised pattern: the largest cyclic excursion is exactly 1 Å
    const excursions = Array.from({ length: 360 }, (_unused, deg) => {
      const phase = (deg * Math.PI) / 180
      let max_sq = 0
      for (let site = 0; site < cell.structure.sites.length; site++) {
        let norm_sq = 0
        for (let axis = 0; axis < 3; axis++) {
          const re_part = pattern_a.displacements[site * 6 + axis * 2]
          const im_part = pattern_a.displacements[site * 6 + axis * 2 + 1]
          norm_sq += (re_part * Math.cos(phase) + im_part * Math.sin(phase)) ** 2
        }
        max_sq = Math.max(max_sq, norm_sq)
      }
      return Math.sqrt(max_sq)
    })
    expect(Math.max(...excursions)).toBeCloseTo(1, 6)

    const short_run = phonon_mode_run(pattern_a, { amplitude: 0.5, n_frames: 4 })
    const long_run = phonon_mode_run(pattern_a, { amplitude: 0.5, n_frames: 4000 })
    expect(long_run.frame_count).toBe(4000)
    // named for exports by mode and q-point (1-based), under a caller's stem
    expect(short_run.provenance.filename).toBe(
      `phonon-mode-${pattern_a.selection.mode_idx + 1}-q${pattern_a.selection.qpoint_idx + 1}`,
    )
    const named = phonon_mode_run(pattern_a, { n_frames: 4, filename_stem: `NaCl` })
    expect(named.provenance.filename).toMatch(/^NaCl-mode-\d+-q\d+$/)
    expect(long_run.properties.rows).toHaveLength(4000)
    // the run's vector max is the amplitude, the normalized pattern's peak over the continuous
    // cycle: the 4000 sampled frames reach it to 1 - cos(pi / 4000) ~ 3e-7, 4 frames stay below
    const sampled_max = (run: TrajectoryRun, n_frames: number): number => {
      const maxima: Record<string, number> = {}
      for (let frame_idx = 0; frame_idx < n_frames; frame_idx++) {
        const frame = run.read_frame(frame_idx)
        if (frame instanceof Promise) throw new TypeError(`sync`)
        raise_vector_maxima(frame, maxima)
      }
      return maxima[PHONON_VECTOR_KEY]
    }
    for (const run of [short_run, long_run])
      expect(run.properties.vector_max_magnitudes).toStrictEqual({ [PHONON_VECTOR_KEY]: 0.5 })
    const long_gap = 0.5 - sampled_max(long_run, 4000)
    expect(long_gap).toBeGreaterThanOrEqual(-1e-15)
    expect(long_gap).toBeLessThanOrEqual(0.5 * (1 - Math.cos(Math.PI / 4000)))
    expect(sampled_max(short_run, 4)).toBeLessThanOrEqual(0.5 + 1e-15)
    // Frame 1000 of 4000 is a quarter cycle, like frame 1 of 4.
    const quarter_a = materialize_frame_result(short_run.read_frame(1))
    const quarter_b = materialize_frame_result(long_run.read_frame(1000))
    if (quarter_a instanceof Promise || quarter_b instanceof Promise)
      throw new TypeError(`sync`)
    for (const [site_idx, { xyz }] of quarter_b.structure.sites.entries())
      xyz.forEach((coord, axis) =>
        expect(coord).toBeCloseTo(quarter_a.structure.sites[site_idx].xyz[axis], 12),
      )
    expect(quarter_a.structure.sites[0].species).toStrictEqual(cell.structure.sites[0].species)
    expect(
      Math.hypot(
        ...(quarter_a.structure.sites[0].xyz.map(
          (coord, axis) => coord - cell.structure.sites[0].xyz[axis],
        ) as Vec3),
      ),
    ).toBeLessThanOrEqual(0.5 + 1e-12)
    expect(() => materialize_frame_result(short_run.read_frame(4))).toThrow(RangeError)

    // Frames share the source's cell and site records; each decoded frame owns its copies
    const view = new FrameView()
    const [first, second] = [0, 1].map((frame_idx) => {
      const numeric = short_run.read_frame(frame_idx)
      if (numeric instanceof Promise) throw new TypeError(`sync`)
      const decoded = view.update(numeric)
      expect(decoded).toStrictEqual(materialize_frame(numeric))
      return { numeric, decoded }
    })
    expect(second.numeric.sites).toBe(first.numeric.sites)
    expect(second.numeric.structure).toBe(first.numeric.structure)
    const [site_a, site_b] = [first, second].map(({ decoded }) => decoded.structure.sites[0])
    // editing one frame's site or cell must not edit the next frame's
    site_a.species[0].occu = 0.5
    expect(site_b.species[0].occu).toBe(1)
    expect(cell.structure.sites[0].species[0].occu).toBe(1)
    const lattices = [first, second].map(({ decoded }) =>
      `lattice` in decoded.structure ? decoded.structure.lattice : undefined,
    )
    expect(lattices[1]).not.toBe(lattices[0])
    expect(site_b.properties).not.toBe(site_a.properties)
  })

  it(`reports mass-weighted mode character per element`, () => {
    const { element_weights, participation_ratio } = phonon_mode_character(nacl_data, optical)
    expect(element_weights.map(([symbol]) => symbol).toSorted()).toStrictEqual([`Cl`, `Na`])
    expect(element_weights.reduce((sum, [, weight]) => sum + weight, 0)).toBeCloseTo(1, 12)
    expect(element_weights[0][1]).toBeGreaterThanOrEqual(element_weights[1][1])
    expect(participation_ratio).toBeGreaterThan(0.5)
    expect(participation_ratio).toBeLessThanOrEqual(1)
    const lone = phonon_mode_character(make_mode_data(real_x), real_x)
    expect(lone).toStrictEqual({ element_weights: [[`H`, 1]], participation_ratio: 1 })
  })
})

describe(`phonon_mode_values`, () => {
  // every q-point of the NaCl fixture carries eigenvectors for all 6 modes
  it(`gives each element's share and the participation ratio of every mode`, () => {
    const [na, cl, participation] = (
      [`element:Na`, `element:Cl`, `participation`] as const
    ).map((coloring) => phonon_mode_values(nacl_data, coloring))
    expect([na?.label, cl?.label, participation?.label]).toStrictEqual([
      `Na share`,
      `Cl share`,
      `Participation ratio`,
    ])
    expect(na?.qpoints).toStrictEqual(nacl_data.qpoints.map(({ q_position }) => q_position))
    expect(na?.frequencies).toStrictEqual(
      nacl_data.qpoints.map(({ modes }) => modes.map(({ frequency }) => frequency)),
    )
    // the two shares of each mode sum to 1 (to f64 round-off over 6 summed squares)
    const sums = na?.values.flatMap((row, q_idx) =>
      row.map((share, mode_idx) => share + (cl?.values[q_idx][mode_idx] ?? NaN)),
    )
    expect(sums).toHaveLength(30)
    for (const sum of sums ?? []) expect(Math.abs(sum - 1)).toBeLessThan(1e-14)
    expect(participation?.values[0][3]).toBe(
      phonon_mode_character(nacl_data, optical).participation_ratio,
    )
  })

  it(`skips q-points without eigenvectors and marks modes without one NaN`, () => {
    const data = make_mode_data(real_x)
    const bare = (frequency: number) => ({ frequency, eigenvector: null })
    data.qpoints = [
      { ...data.qpoints[0], modes: [...data.qpoints[0].modes, bare(2)] },
      { q_position: [0.5, 0, 0], distance: 0.5, modes: [bare(1), bare(3)] },
    ]
    const values = phonon_mode_values(data, `participation`)
    expect(values?.qpoints).toStrictEqual([[0, 0, 0]])
    expect(values?.values).toStrictEqual([[1, NaN]])
  })

  const spectrum: VibrationalSpectrum = {
    n_atoms: 2,
    q_position: [0, 0, 0],
    has_raman: true,
    // out of mode order, as a spectrum's modes need not be sorted
    modes: [
      { mode_idx: 1, frequency: 5, ir_intensity: 0.2, raman_activity: null },
      { mode_idx: 0, frequency: 0, ir_intensity: 0, raman_activity: 3 },
    ].map((mode) => ({
      ...mode,
      depolarization_ratio: null,
      is_acoustic: false,
      is_imaginary: false,
    })),
  }
  it.each([
    [`ir`, `IR intensity`, [0, 0.2]],
    [`raman`, `Raman activity`, [3, NaN]],
  ] as const)(`draws the spectrum's %s activity at its q-point`, (coloring, label, row) => {
    expect(phonon_mode_values(nacl_data, coloring, spectrum)).toStrictEqual({
      label,
      qpoints: [[0, 0, 0]],
      frequencies: [[0, 5]],
      values: [row],
    })
  })

  it.each([
    [`ir`, undefined],
    [`raman`, { ...spectrum, has_raman: false }],
    [`element:Fe`, spectrum],
  ] as const)(`is null for %s when the data lacks it`, (coloring, maybe_spectrum) => {
    expect(phonon_mode_values(nacl_data, coloring, maybe_spectrum)).toBeNull()
  })

  it.each([
    ...[`participation`, `ir`, `raman`, `element:Na`].map((value) => [value, true] as const),
    ...[`element:`, `element:N a`, `fat`, ``].map((value) => [value, false] as const),
  ])(`is_phonon_band_coloring(%j) is %s`, (value, expected) => {
    expect(is_phonon_band_coloring(value)).toBe(expected)
  })
})

describe(`phonon band helpers`, () => {
  it(`defaults Gamma-only mode data to one cell and q-point paths to a supercell`, () => {
    expect(default_phonon_supercell(nacl_data)).toStrictEqual([3, 3, 2])
    const gamma_only = {
      ...nacl_data,
      qpoints: nacl_data.qpoints.slice(0, 1),
      path_segments: [],
    }
    expect(default_phonon_supercell(gamma_only)).toStrictEqual([1, 1, 1])
  })

  it(`parses the real NaCl Gamma-X demo with complex eigenvectors`, () => {
    expect(nacl_data.qpoints).toHaveLength(5)
    expect(nacl_data.path_segments).toStrictEqual([
      { start_index: 0, end_index: 4, start_label: `GAMMA`, end_label: `X` },
    ])
    expect(nacl_data.qpoints[1].modes[0].eigenvector?.[0][2][1]).not.toBe(0)
    expect(phonon_band_structure_from_modes(nacl_data).bands).toHaveLength(6)
  })

  it(`matches Phonopy 4.4 modulation displacements for a nondegenerate NaCl X mode`, () => {
    const trajectory = phonon_mode_trajectory(
      nacl_data,
      { qpoint_idx: 4, mode_idx: 2 },
      { amplitude: 1, supercell: [2, 1, 2], n_frames: 4 },
    )
    // Reference from phonopy.run_modulations([2,1,2], [[[0.5,0,0.5],2,1,0]]) using
    // the published full-precision phonopy_params.yaml, reordered to MatterViz cell-major
    // site order and scaled so the maximum atomic excursion is one Å.
    const expected = [
      [7.612926876151339e-16, 1, -2.520799638457289e-16],
      [-3.7333168018089856e-16, 0.7797043412834651, -2.203338894676433e-16],
      [-7.612926876151339e-16, -1, 2.520799638457289e-16],
      [3.7333168018089856e-16, -0.7797043412834651, 2.203338894676433e-16],
      [-7.612926876151339e-16, -1, 2.520799638457289e-16],
      [3.7333168018089856e-16, -0.7797043412834651, 2.203338894676433e-16],
      [7.612926876151339e-16, 1, -2.520799638457289e-16],
      [-3.7333168018089856e-16, 0.7797043412834651, -2.203338894676433e-16],
    ]
    const actual = trajectory.frames[0].structure.sites
      .filter(({ provenance }) => provenance?.image_of === undefined)
      .map((site) => site.properties.phonon_displacement as Vec3)
    const absolute_errors = actual.flatMap((vector, site_idx) =>
      vector.map((value, axis) => Math.abs(value - expected[site_idx][axis])),
    )
    const relative_errors = actual.flatMap((vector, site_idx) =>
      vector.flatMap((value, axis) => {
        const reference = expected[site_idx][axis]
        return Math.abs(reference) > 1e-12 ? [Math.abs((value - reference) / reference)] : []
      }),
    )
    // The fixture stores 14 decimal places. Measured errors are 7.66e-15 absolute and
    // 9.82e-15 relative (about 35 and 44 f64 eps), so 1e-12 leaves margin for serialization.
    expect(Math.max(...absolute_errors)).toBeLessThan(1e-12)
    expect(Math.max(...relative_errors)).toBeLessThan(1e-12)
  })

  // oxfmt-ignore
  const skew_lattice: Matrix3x3 = [[2, 0, 0], [1, 3, 0], [0, 0, 4]]
  it.each([IDENTITY_MATRIX3, null, skew_lattice])(
    `preserves band metadata (%j)`,
    (lattice) => {
      const data = make_mode_data()
      data.lattice = lattice
      data.qpoints = [
        { q_position: [0, 0, 0], distance: 0, modes: [{ frequency: 1, eigenvector: real_x }] },
        {
          q_position: [0.5, 0, 0],
          distance: 1,
          modes: [{ frequency: 2, eigenvector: real_x }],
        },
      ]
      data.path_segments = [
        { start_index: 0, end_index: 1, start_label: `GAMMA`, end_label: `X` },
      ]
      const bands = phonon_band_structure_from_modes(data)
      if (lattice) {
        expect(bands.recip_lattice).toHaveLength(3)
        // a_i · b_j = 2π δ_ij, including skew cells; 12 digits allow inversion roundoff.
        lattice.forEach((real_vector, real_idx) =>
          bands.recip_lattice?.forEach((recip_vector, recip_idx) =>
            expect(dot(real_vector, recip_vector)).toBeCloseTo(
              real_idx === recip_idx ? 2 * Math.PI : 0,
              12,
            ),
          ),
        )
      } else expect(bands.recip_lattice).toBeUndefined()
      expect(bands.bands).toStrictEqual([[1, 2]])
      expect(bands.branches).toStrictEqual([{ start_index: 0, end_index: 1, name: `GAMMA-X` }])
      expect(bands.qpoints.map(({ label }) => label)).toStrictEqual([`GAMMA`, `X`])
      expect(bands.labels_dict).toStrictEqual({ GAMMA: [0, 0, 0], X: [0.5, 0, 0] })
    },
  )

  it(`labels only the segment endpoints, last segment winning at shared indices`, () => {
    const data = make_mode_data()
    data.path_segments = [
      { start_index: 0, end_index: 2, start_label: `GAMMA`, end_label: `X` },
      { start_index: 2, end_index: 4, start_label: `X`, end_label: `M` },
      { start_index: 5, end_index: 7, start_label: `R`, end_label: `` },
    ]
    expect(phonon_qpoint_labels(data)).toStrictEqual({ 0: `GAMMA`, 2: `X`, 4: `M`, 5: `R` })
    // without path metadata there are no labels and no band structure
    expect(phonon_qpoint_labels(make_mode_data())).toStrictEqual({})
    expect(() => phonon_band_structure_from_modes(make_mode_data())).toThrow(
      /no band path metadata/,
    )
    // a ragged q-point is named 1-based, like the other messages
    data.qpoints = make_mode_data().qpoints.map((qpoint) => ({ ...qpoint, distance: 0 }))
    data.qpoints.push({ q_position: [0.5, 0, 0], distance: 1, modes: [] })
    data.path_segments = [{ start_index: 0, end_index: 1, start_label: ``, end_label: `` }]
    expect(() => phonon_band_structure_from_modes(data)).toThrow(`Q-point 2 is missing mode 1`)
    // so are a segment and its out-of-range bounds
    data.path_segments = [{ start_index: 0, end_index: 2, start_label: ``, end_label: `` }]
    expect(() => phonon_band_structure_from_modes(data)).toThrow(
      `Phonon path segment 1 has invalid bounds 1–3 for 2 q-points`,
    )
  })

  it.each([
    [-0.6, true] as const,
    ...[-0.5, -1e-7, 0, 3].map((freq) => [freq, false] as const),
  ])(`is_imaginary_frequency(%s) tolerates acoustic sum rule noise`, (freq, expected) => {
    expect(is_imaginary_frequency(freq)).toBe(expected)
  })

  it(`snaps to the nearest q-point carrying an eigenvector for that mode`, () => {
    const data = make_mode_data()
    const sparse = { frequency: 1, eigenvector: null }
    const dense = { frequency: 1, eigenvector: real_x }
    // eigenvectors only at indices 0 and 3; distances are uneven so index and distance differ
    data.qpoints = [
      { q_position: [0, 0, 0], distance: 0, modes: [dense, dense] },
      { q_position: [0.1, 0, 0], distance: 0.1, modes: [sparse, sparse] },
      { q_position: [0.4, 0, 0], distance: 2.9, modes: [sparse, sparse] },
      { q_position: [0.5, 0, 0], distance: 3, modes: [dense, sparse] },
    ]
    expect(nearest_qpoint_with_eigenvector(data, 0, 0)).toBe(0)
    expect(nearest_qpoint_with_eigenvector(data, 1, 0)).toBe(0)
    // index 2 is nearer to 3 by distance even though it is equidistant by index
    expect(nearest_qpoint_with_eigenvector(data, 2, 0)).toBe(3)
    // mode 1 has no eigenvector at index 3, so the snap falls back to Γ
    expect(nearest_qpoint_with_eigenvector(data, 2, 1)).toBe(0)
    expect(nearest_qpoint_with_eigenvector(data, 9, 0)).toBe(-1)
    for (const qpoint of data.qpoints) qpoint.modes = [sparse]
    expect(nearest_qpoint_with_eigenvector(data, 1, 0)).toBe(-1)
    // without path distances the nearest index wins
    for (const qpoint of data.qpoints) qpoint.distance = null
    data.qpoints[3].modes = [dense]
    expect(nearest_qpoint_with_eigenvector(data, 2, 0)).toBe(3)
  })

  it(`parses the sparse-eigenvector CsPbI3 fixture and snaps every q-point`, () => {
    const data = parse_phonon_modes(cspbi3_band_yaml)
    expect(data.n_atoms).toBe(20)
    expect(data.qpoints).toHaveLength(35)
    expect(data.qpoints[0].modes).toHaveLength(60)
    expect(data.qpoints.filter(qpoint_has_eigenvectors)).toHaveLength(15)
    // segment endpoints always carry eigenvectors so labelled points are animatable
    for (const idx of Object.keys(phonon_qpoint_labels(data)).map(Number))
      expect(data.qpoints[idx].modes[0].eigenvector).not.toBeNull()
    for (const [idx, qpoint] of data.qpoints.entries()) {
      const snapped = nearest_qpoint_with_eigenvector(data, idx, 0)
      expect(snapped).toBeGreaterThanOrEqual(0)
      const gap = Math.abs((data.qpoints[snapped].distance ?? 0) - (qpoint.distance ?? 0))
      // stride 3 on 7-point segments: never more than one neighbour away
      expect(gap).toBeLessThan(0.2)
    }
    expect(phonon_band_structure_from_modes(data).bands).toHaveLength(60)
    // all 60 branches lie below 3.6 THz (soft, heavy-atom perovskite)
    const frequencies = data.qpoints.flatMap((qpoint) =>
      qpoint.modes.map((mode) => mode.frequency),
    )
    expect(Math.max(...frequencies)).toBeLessThan(3.6)
  })
})
