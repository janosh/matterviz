import { mul_3x3_vec3, subtract, transpose_3x3 } from '#lib/math.ts'
import { compute_frequency_range } from '#lib/spectral/helpers.ts'
import { load_phonon_fixtures, phonon_fixture_groups } from '#site/phonons/fixtures.ts'
import { phonon_bands, phonon_data, phonon_dos } from '#site/phonons/index.ts'
import { describe, expect, it } from 'vite-plus/test'

describe(`Phonon Module Tests`, () => {
  const band_entries = Object.entries(phonon_bands)

  it(`keys every fixture by its file stem and derives bands and DOS for each`, () => {
    const ids = Object.keys(phonon_data)
    expect(ids).toHaveLength(13)
    // one DFT reference per material plus the ML potentials it is compared against
    expect(ids).toContain(`mp-23907-H2-pbe`)
    expect(ids).toContain(`mp-2667-Cs1Au1-mace-y7uhwpje`)
    expect(ids.every((identifier) => /^mp-\d+-[A-Za-z0-9]+-/.test(identifier))).toBe(true)
    expect(Object.keys(phonon_bands)).toStrictEqual(ids)
    expect(Object.keys(phonon_dos)).toStrictEqual(ids)
    expect(compute_frequency_range(phonon_bands, phonon_dos)?.every(Number.isFinite)).toBe(
      true,
    )
  })

  // Minimum qpoints threshold: band structure calculations typically sample 100+ k-points
  // along high-symmetry paths. This catches incomplete or corrupted data files.
  const MIN_QPOINTS = 100

  it.each(band_entries)(
    `%s has valid band structure matching its raw data, with physical frequencies`,
    (identifier, band_struct) => {
      expect(band_struct.type, identifier).toBe(`phonon`)
      expect(band_struct.qpoints.length, identifier).toBeGreaterThan(MIN_QPOINTS)
      expect(band_struct.distance, identifier).toHaveLength(band_struct.qpoints.length)
      expect(band_struct.nb_bands, identifier).toBeGreaterThan(0)
      expect(band_struct.bands, identifier).toHaveLength(band_struct.nb_bands)
      // the transform preserves the raw dimensions, labels and phonon flags
      const raw = phonon_data[identifier].phonon_bandstructure
      if (!raw) throw new Error(`${identifier}: missing raw bands`)
      expect(band_struct.qpoints, identifier).toHaveLength(raw.qpoints.length)
      expect(band_struct.nb_bands, identifier).toBe(raw.bands.length)
      expect(Object.keys(band_struct.labels_dict).toSorted(), identifier).toStrictEqual(
        Object.keys(raw.labels_dict).toSorted(),
      )
      expect(band_struct.has_nac, identifier).toBe(raw.has_nac)
      expect(band_struct.has_imaginary_modes, identifier).toBe(raw.has_imaginary_modes)

      for (const qpt of band_struct.qpoints) {
        expect(qpt.frac_coords, identifier).toHaveLength(3)
        expect(qpt.frac_coords.every(Number.isFinite), identifier).toBe(true)
      }

      // Every band spans all qpoints with finite frequencies
      for (const [band_idx, band] of band_struct.bands.entries()) {
        expect(band, `${identifier}: band ${band_idx}`).toHaveLength(
          band_struct.qpoints.length,
        )
        expect(band.every(Number.isFinite), `${identifier}: band ${band_idx}`).toBe(true)
      }

      // Phonon frequencies in THz: max should be reasonable (< 100 THz even for light
      // elements like H)
      const all_freqs = band_struct.bands.flat()
      expect(Math.max(...all_freqs), `${identifier}: max frequency`).toBeLessThan(100)

      // If has_imaginary_modes is false, all frequencies should be non-negative.
      // Tolerance of -0.1 THz accommodates soft modes near zero (quasi-stable structures)
      if (band_struct.has_imaginary_modes === false) {
        expect(Math.min(...all_freqs), `${identifier}: min frequency`).toBeGreaterThanOrEqual(
          -0.1,
        )
      }
    },
  )

  it.each(band_entries)(
    `%s assigns qpoint labels matching labels_dict`,
    (identifier, band_struct) => {
      const labeled_points = band_struct.qpoints.filter((qpt) => qpt.label !== null)
      const dict_labels = Object.keys(band_struct.labels_dict)
      expect(dict_labels.length, identifier).toBeGreaterThan(0)
      // A label like GAMMA can appear multiple times in the path (e.g. Γ→X→Γ→L)
      expect(labeled_points.length, identifier).toBeGreaterThanOrEqual(dict_labels.length)

      // Labeled qpoints must match labels_dict coordinates (within tolerance)
      for (const qpt of labeled_points) {
        const dict_coords = band_struct.labels_dict[qpt.label as string]
        expect(dict_coords, `${identifier}: label ${qpt.label}`).toBeDefined()
        qpt.frac_coords.forEach((coord, idx) => {
          expect(
            Math.abs(coord - dict_coords[idx]),
            `${identifier}: label ${qpt.label}`,
          ).toBeLessThan(1e-5)
        })
      }

      // All labels in labels_dict should appear at least once in qpoints
      for (const label of dict_labels) {
        expect(
          band_struct.qpoints.some((qpt) => qpt.label === label),
          `${identifier}: label ${label} missing from qpoints`,
        ).toBe(true)
      }
    },
  )

  it.each(band_entries)(`%s has monotonic cumulative distances`, (identifier, band_struct) => {
    expect(band_struct.distance[0], identifier).toBe(0)

    // Distances never decrease (equal for consecutive points at the same location, e.g. the
    // duplicated junction point between two pymatgen branches, and across a path jump)
    band_struct.distance.forEach((dist, idx) => {
      expect(Number.isFinite(dist), identifier).toBe(true)
      if (idx > 0)
        expect(dist, identifier).toBeGreaterThanOrEqual(band_struct.distance[idx - 1])
    })

    // Max distance in reciprocal space should not exceed a few lattice parameters
    const max_distance = Math.max(...band_struct.distance)
    expect(max_distance, identifier).toBeGreaterThan(0)
    expect(max_distance, identifier).toBeLessThan(100)
  })

  it.each(band_entries)(
    `%s measures every branch as its Cartesian reciprocal-space chord`,
    (identifier, band_struct) => {
      // Every branch is a straight line between two high-symmetry points, so the summed
      // step lengths must equal the chord |Mᵀ·Δq| in the fixture's reciprocal lattice. The
      // fixtures store q-points to 7 decimals, which zig-zags the path by up to ~1e-7 and
      // lengthens the H2 M-K leg by 7.3e-11 over its chord, hence the 5e-10 tolerance.
      const raw = phonon_data[identifier].phonon_bandstructure
      if (!raw || !band_struct.recip_lattice)
        throw new Error(`${identifier}: missing recip lattice`)
      // the kept lattice is the fixture's phonopy-convention recip_lattice scaled by the 2π it lacks
      band_struct.recip_lattice.forEach((row, row_idx) =>
        row.forEach((val, col_idx) =>
          expect(val, identifier).toBeCloseTo(
            raw.recip_lattice.matrix[row_idx][col_idx] * 2 * Math.PI,
            12,
          ),
        ),
      )
      const recip_T = transpose_3x3(band_struct.recip_lattice)
      for (const { start_index, end_index, name } of band_struct.branches) {
        const delta_q = subtract(
          band_struct.qpoints[end_index].frac_coords,
          band_struct.qpoints[start_index].frac_coords,
        )
        const chord = Math.hypot(...mul_3x3_vec3(recip_T, delta_q))
        expect(
          band_struct.distance[end_index] - band_struct.distance[start_index],
          `${identifier}: ${name}`,
        ).toBeCloseTo(chord, 9)
      }
    },
  )

  it.each(band_entries)(
    `%s creates contiguous branches covering all labeled points`,
    (identifier, band_struct) => {
      const num_labels = Object.keys(band_struct.labels_dict).length
      expect(band_struct.branches.length, identifier).toBeGreaterThanOrEqual(num_labels - 1)

      for (const branch of band_struct.branches) {
        expect(branch.name.length, `${identifier}: branch name`).toBeGreaterThan(0)
        expect(branch.start_index, identifier).toBeGreaterThanOrEqual(0)
        expect(branch.end_index, identifier).toBeLessThan(band_struct.qpoints.length)
        expect(branch.end_index, identifier).toBeGreaterThanOrEqual(branch.start_index)

        // Branch names follow the "start_label-end_label" convention
        const start_label = band_struct.qpoints[branch.start_index]?.label
        const end_label = band_struct.qpoints[branch.end_index]?.label
        if (start_label && end_label) {
          expect(branch.name, identifier).toBe(`${start_label}-${end_label}`)
        } else if (start_label) expect(branch.name, identifier).toContain(start_label)
        else if (end_label) expect(branch.name, identifier).toContain(end_label)
      }

      // Branches span the path and are contiguous: each starts where the previous ends, or
      // one q-point later where the path jumps (the jump itself is not a branch)
      const sorted_branches = [...band_struct.branches].toSorted(
        (branch_a, branch_b) => branch_a.start_index - branch_b.start_index,
      )
      expect(sorted_branches[0].start_index, identifier).toBe(0)
      expect(sorted_branches.at(-1)?.end_index, identifier).toBe(
        band_struct.qpoints.length - 1,
      )
      const n_jumps = sorted_branches.filter((branch, idx) => {
        const prev_end = sorted_branches[idx - 1]?.end_index
        if (prev_end === undefined) return false
        expect([prev_end, prev_end + 1], identifier).toContain(branch.start_index)
        // the zero-length duplicate at a junction (X, X) also starts the next branch one
        // q-point later, but under the same label; a jump (X|R) changes it
        const { qpoints } = band_struct
        return (
          branch.start_index === prev_end + 1 &&
          qpoints[prev_end].label !== qpoints[branch.start_index].label
        )
      }).length
      // every fixture path has exactly one jump (e.g. X|R, U|K), the hexagonal H2 path two
      expect(n_jumps, identifier).toBe(identifier.startsWith(`mp-23907`) ? 2 : 1)

      // Every labeled point sits on a branch boundary
      band_struct.qpoints.forEach((qpt, qpt_idx) => {
        if (!qpt.label) return
        const is_boundary = sorted_branches.some(
          (branch) => branch.start_index === qpt_idx || branch.end_index === qpt_idx,
        )
        expect(is_boundary, `${identifier}: labeled qpoint ${qpt_idx}`).toBe(true)
      })
    },
  )

  it.each(Object.entries(phonon_dos))(
    `%s DOS has valid frequencies and densities`,
    (identifier, dos) => {
      expect(dos.type, identifier).toBe(`phonon`)
      expect(dos.frequencies, identifier).toHaveLength(dos.densities.length)
      expect(dos.frequencies.length, identifier).toBeGreaterThan(0)

      // Frequencies should be finite and monotonically increasing
      for (let idx = 1; idx < dos.frequencies.length; idx++) {
        expect(dos.frequencies[idx], identifier).toBeGreaterThan(dos.frequencies[idx - 1])
        expect(Number.isFinite(dos.frequencies[idx]), identifier).toBe(true)
      }

      // Densities should be non-negative and finite
      expect(
        dos.densities.every((density) => Number.isFinite(density) && density >= 0),
        identifier,
      ).toBe(true)
    },
  )

  // dynamically imports every fixture file: cold module transforms on a busy CI shard took >5 s
  it(
    `lazy per-material loading groups every fixture and matches the eager maps`,
    { timeout: 30_000 },
    async () => {
      const keys = phonon_fixture_groups.flatMap((group) => group.keys)
      expect(keys.toSorted()).toStrictEqual(Object.keys(phonon_data).toSorted())
      const fixtures = await load_phonon_fixtures(keys)
      expect(fixtures.map(({ bands }) => bands)).toStrictEqual(
        keys.map((key) => phonon_bands[key]),
      )
      expect(fixtures.map(({ dos }) => dos)).toStrictEqual(keys.map((key) => phonon_dos[key]))
      await expect(load_phonon_fixtures([`mp-0-Xx-pbe`])).rejects.toThrow(
        /Unknown phonon fixture mp-0-Xx-pbe/,
      )
    },
  )
})
