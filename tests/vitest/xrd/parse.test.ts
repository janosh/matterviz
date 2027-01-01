import {
  is_xrd_data_file,
  parse_block_scan,
  parse_brml_file,
  parse_bruker_raw_file,
  parse_gsas_file,
  parse_ras_file,
  parse_rigaku_asc_file,
  parse_uxd_file,
  parse_xrd_file,
  parse_xrdml_file,
  parse_xy_file,
} from '#lib/xrd/parse.ts'
import { create_zip } from '#lib/io/zip.ts'
import { array_max } from '#lib/math.ts'
import { decimate_pattern } from '#lib/xrd/index.ts'
import file_system from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { describe, expect, test } from 'vite-plus/test'

// Three points normalised to max = 100 (like compute_xrd_pattern, so measured and computed
// patterns overlay at the same scale): 100/200/300 → 33.3/66.7/100. Every point is kept; only
// XrdPlot thins for display.
const rounded = (result: { x: number[]; y: number[] }) => ({
  x: result.x,
  y: result.y.map((val) => Math.round(val * 100) / 100),
})
const THREE_POINTS = { x: [10, 20, 30], y: [33.33, 66.67, 100] }
describe(`parse_xy_file`, () => {
  test.each([
    [`space-separated`, `10.0 100\n20.0 200\n30.0 300`],
    [`tab-separated`, `10.0\t100\n20.0\t200\n30.0\t300`],
    [`comma-separated`, `10.0,100\n20.0,200\n30.0,300`],
    [`CRLF and blank lines`, `10.0 100\r\n\r\n20.0 200\r\n30.0 300`],
    [`comment lines (#, ;, !)`, `# c\n10.0 100\n; c\n20.0 200\n! c\n30.0 300`],
    [`XYE third column ignored`, `10.0 100 5\n20.0 200 10\n30.0 300 15`],
    [
      `rows with fewer than two numbers skipped`,
      `10.0 100\n20.0\nabc def\n20.0 200\n30.0 300`,
    ],
  ])(`parses %s`, (_name, content) =>
    expect(rounded(parse_xy_file(content))).toStrictEqual(THREE_POINTS),
  )

  test(`scientific notation and negative (background-subtracted) intensities`, () => {
    expect(parse_xy_file(`10 1e3\n20 2.5e-2\n30 3E4`).y[0]).toBeCloseTo(100 / 30, 6)
    expect(parse_xy_file(`10 -5\n20 50\n30 100\n40 -10`).y).toStrictEqual([-5, 50, 100, -10])
    expect(parse_xy_file(`10 0\n20 0`).y).toStrictEqual([0, 0]) // all-zero: no division by zero
  })

  // Deterministic pseudo-random counts, so x reverses on roughly every other row
  const noise = (row: number) => (row * 7919) % 100
  // Ascending integer angles 0..n-1 with each listed point pulled back half a step
  const glitched = (n_points: number, glitch_at: number[]) =>
    Array.from({ length: n_points }, (_, idx) => (glitch_at.includes(idx) ? idx - 1.5 : idx))

  // oxfmt-ignore
  test.each([
    [`empty content`, ``, /no rows with two numeric columns/],
    [`only comments`, `# a\n# b`, /no rows with two numeric columns/],
    // five counts per row read as columns: x is the first count of each row
    [`a block of counts`, Array.from({ length: 20 }, (_, row) => `${noise(row)} 2 3 4 5`).join(`\n`),
      /column 1 reverses direction in 3 of 19 steps.* look like a block of bare counts, 5 per row/],
    // a tiny block still alternates: 2 reversals in 4 steps is more than one glitch
    [`a block scan cut short after its first count`, `10 0.5 20\n123`, /1 rows hold a single number and 1 two or more/],
    [`a five-row block of counts`, `10 1 29\n500 1 2 3 4\n1 2 3 4 5\n500 1 2 3 4\n1 2 3 4 5`, /reverses direction in 2 of 4 steps/],
    [`two columns of (intensity, error) pairs`, Array.from({ length: 30 }, (_, row) => `${noise(row)} ${Math.sqrt(noise(row))}`).join(`\n`),
      /column 1 reverses direction in \d+ of 29 steps.*the 30 rows look like \(intensity, error\) pairs/],
    // three numbers per row are one more than a (2theta, intensity) pair or an error pair
    [`a three-column block of counts`, Array.from({ length: 20 }, (_, row) => `${noise(row)} 2 3`).join(`\n`), /look like a block of bare counts, 3 per row/],
    // just over one per ten steps: 3 of 25 (the 10% bound is not rounded up to 3)
    [`a 26-point scan with three glitches`, glitched(26, [5, 12, 20]).map((angle, idx) => `${angle} ${idx + 1}`).join(`\n`), /reverses direction in 3 of 25 steps/],
    // whitespace-separated columns with decimal commas: x = 10, 10, 10, … never reverses
    [`decimal commas`, Array.from({ length: 40 }, (_, idx) => `10,${2 * idx}\t${100 + idx}`).join(`\n`), /'10,0' in row '10,0\t100' uses a decimal comma/],
    [`a decimal-comma intensity`, `10.0 1,5\n20.0 2,5`, /'1,5' .* decimal comma/],
  ])(`throws on %s`, (_name, content, pattern) =>
    expect(() => parse_xy_file(content)).toThrow(pattern),
  )

  // a 12-point range of unit steps from `start`
  const range_12 = (start: number) => Array.from({ length: 12 }, (_, idx) => start + idx)
  test.each([
    // two ranges, the second restarting below the end of the first
    [`a stitched two-range scan`, [...range_12(30), ...range_12(40.5)]],
    // three ranges: 2 restarts in 35 steps are within one per ten
    [`a stitched three-range scan`, [...range_12(10), ...range_12(21.5), ...range_12(33)]],
    // one reversal is a glitch whatever the length: 1 of 8 steps is 12.5%
    [`a 9-point scan with one glitch`, [10, 11, 12, 13, 15, 14, 16, 17, 18]],
    [`a descending scan with one glitch`, [18, 17, 16, 14, 15, 13, 12, 11, 10]],
    // the first and last angle coincide, so the direction has to come from the majority
    [
      `a scan whose restart lands on its first angle`,
      [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 10],
    ],
    // exactly one per ten steps (2 of 20) is still accepted; the bound is strict
    [`a 21-point scan with two glitches`, glitched(21, [5, 12])],
    // a descending scan is returned as read, not flipped
    [`a descending scan`, [30, 29, 28, 27, 26]],
    // no step has a direction: nothing to reverse (and no NaN from an empty majority)
    [`a scan with every angle equal`, [5, 5, 5, 5]],
    [`a single point`, [5]],
  ])(`tolerates %s`, (_name, angles) => {
    const result = parse_xy_file(angles.map((angle, idx) => `${angle} ${idx + 1}`).join(`\n`))
    expect(result.x).toStrictEqual(angles)
  })

  test.each([
    [1000, 1000],
    [1001, 1000],
    // a 0.001° step over 130° (spreading that many values into Math.max overflows the stack)
    [130_000, 1000],
  ])(
    `%i points parse in full and decimate to at most %i, keeping the strongest peaks`,
    (count, max_points) => {
      // 30 peaks off the uniform grid (20–100 tall on a background of 1)
      const peak_indices = Array.from(
        { length: 30 },
        (_, idx) => idx * Math.floor(count / 31) + 7,
      )
      const lines = Array.from({ length: count }, (_, idx) => {
        const peak = peak_indices.indexOf(idx)
        return `${10 + idx * 0.01} ${peak === -1 ? 1 : 20 + (peak * 80) / 29}`
      })
      const parsed = parse_xy_file(lines.join(`\n`))
      expect(parsed.x).toHaveLength(count) // the parser never thins a scan
      const result = decimate_pattern(parsed, max_points)
      expect(result.x.length).toBeLessThanOrEqual(max_points)
      if (count <= max_points) expect(result).toBe(parsed)
      const kept = peak_indices.filter((idx) =>
        result.x.some((x_val) => Math.abs(x_val - (10 + idx * 0.01)) < 1e-9),
      )
      expect(kept.length).toBeGreaterThanOrEqual(count <= max_points ? 30 : 25)
    },
  )

  test(`decimation keeps the strongest peaks when there are too many`, () => {
    const y_vals = Array.from({ length: 2001 }, (_, idx) => (idx % 2 ? 1000 + idx : 0))
    const x_vals = y_vals.map((_, idx) => idx)
    const { x } = decimate_pattern({ x: x_vals, y: y_vals, kind: `profile` }, 100)
    // 30 peak slots go to the 30 highest, which are the last 30 odd samples
    for (let idx = 0; idx < 30; idx++) expect(x).toContain(1999 - 2 * idx)
  })

  // integer counts often top out in equal samples, which a strict local-max test never kept
  test(`decimation keeps a flat-topped peak's maximum`, () => {
    const y_vals = Array.from({ length: 20_000 }, () => 10)
    const top = 10_007 // off the ~20-sample uniform grid
    const plateau = [900, 1000, 1000, 900]
    plateau.forEach((counts, offset) => (y_vals[top + offset - 1] = counts))
    const x_vals = y_vals.map((_, idx) => 10 + idx * 0.004)
    const result = decimate_pattern({ x: x_vals, y: y_vals, kind: `profile` }, 1000)
    expect(result.x.length).toBeLessThanOrEqual(1000)
    expect(array_max(result.y)).toBe(1000)
  })
})

describe(`parse_block_scan (ILL / PSI neutron layouts)`, () => {
  test(`reads n counts after a 'start step stop' line and ignores the trailing sigmas`, () => {
    const content = `title line\nlambda= 1.494, T= 0\n  10.0  0.5  12.0 18000000., sample="x"\n 100. 200. 300. 400. 500.\n 1. 2. 3. 4. 5.\n a4=2.9; Numor=1`
    const result = parse_block_scan(content)
    expect(result.x).toStrictEqual([10, 10.5, 11, 11.5, 12])
    expect(result.y).toStrictEqual([20, 40, 60, 80, 100])
  })

  // oxfmt-ignore
  test.each([
    [`no header line`, `title\n10 -1 5\n7 8`, /no 'start step stop' header/],
    [`too few counts`, `10 0.5 12\n100 200`, /announces 5 points but only 2 follow/],
    // a non-numeric row ends the block; the numbers after it are not counts
    [`a footer inside the block`, `10 0.5 12\n100 200\nNumor=1\n300 400 500`, /announces 5 points but only 2 follow/],
  ])(`throws on %s`, (_name, content, pattern) =>
    expect(() => parse_block_scan(content)).toThrow(pattern),
  )
})

describe(`parse_rigaku_asc_file`, () => {
  const header = `*TYPE = Raw\n*START = 4\n*STOP = 4.03\n*STEP = 0.01\n*COUNT = 4\n*BEGIN\n`
  test(`uses *START/*STEP and the counts between the first *BEGIN and *END`, () => {
    const second_group = `*BEGIN\n*START = 50\n*STEP = 1\n*COUNT = 1\n5\n*END\n*EOF`
    const result = parse_rigaku_asc_file(`${header}10, 20\n30, 40\n*END\n${second_group}`)
    expect(result.x.map((val) => Math.round(val * 100) / 100)).toStrictEqual([
      4, 4.01, 4.02, 4.03,
    ])
    expect(result.y).toStrictEqual([25, 50, 75, 100])
  })
  test.each([
    [`a count mismatch`, `${header}10, 20\n*END`, /header implies 4 points .* but 2 counts/],
    [`missing *STEP`, `*START = 4\n*BEGIN\n1\n*END`, /missing \*START or positive \*STEP/],
  ])(`throws on %s`, (_name, content, pattern) =>
    expect(() => parse_rigaku_asc_file(content)).toThrow(pattern),
  )
})

describe(`parse_ras_file`, () => {
  const wrap = (data: string, header = ``) =>
    `*RAS_HEADER_START\n${header}*RAS_HEADER_END\n*RAS_INT_START\n${data}\n*RAS_INT_END`

  // oxfmt-ignore
  test.each([
    [`three-column rows (2theta, intensity, attenuation) use the row angles`, wrap(`10.0 100 1.0\n20.0 200 1.0\n30.0 300 1.0`)],
    [`single-column counts use the quoted *MEAS_SCAN_START / *MEAS_SCAN_STEP`,
      wrap(`100\n200\n300`, `*MEAS_SCAN_START "10.0000000000"\n*MEAS_SCAN_START_TIME "11/01/12"\n*MEAS_SCAN_STEP "10.0000000000"\n`)],
  ])(`%s`, (_name, content) => expect(rounded(parse_ras_file(content))).toStrictEqual(THREE_POINTS))

  test.each([
    [`no *RAS_INT_START`, `*RAS_HEADER_START\n*RAS_HEADER_END\n100 200`, /no \*RAS_INT_START/],
    [`an empty section`, wrap(``), /empty \*RAS_INT_START section/],
    [`single-column counts without a grid`, wrap(`100\n200`), /need \*MEAS_SCAN_START/],
  ])(`throws on %s`, (_name, content, pattern) =>
    expect(() => parse_ras_file(content)).toThrow(pattern),
  )
})

describe(`parse_uxd_file`, () => {
  // oxfmt-ignore
  test.each([
    [`_2THETACOUNTS two-column section`, `_START=3\n_2THETACOUNTS\n10.0\t100\n20.0\t200\n30.0\t300\n_NEXT=1\n1 2`],
    [`_2THETACPS count rates`, `_2THETACPS\n10 100\n20 200\n30 300`],
    [`_2THETACOUNTSTIME rows`, `_2THETACOUNTSTIME\n10 100 2\n20 200 2\n30 300 2`],
    [`_COUNTS on the _START/_STEPSIZE grid`, `; comment\n_START=10.0\n_STEPSIZE=10.0\n_COUNTS\n100 200\n300`],
    [`_CPS on the _START/_STEPSIZE grid`, `_START=10\n_STEPSIZE=10\n_CPS\n100 200 300`],
    [`_2THETA / _STEPWIDTH aliases`, `_2THETA=10.0\n_STEPWIDTH=10.0\n_COUNTS\n100\n200\n300`],
    // _2THETA is the detector position at the start; _START is the scan start even when listed later
    [`_START over a preceding _2THETA`, `_2THETA=40\n_START=10\n_STEPSIZE=10\n_COUNTS\n100 200 300`],
  ])(`parses %s`, (_name, content) =>
    expect(rounded(parse_uxd_file(content))).toStrictEqual(THREE_POINTS),
  )

  test.each([
    [`no counts section`, `_START=10\n10 100\n20 200`, /no _COUNTS, _CPS, _2THETACOUNTS or/],
    [`_COUNTS without a grid`, `_COUNTS\n100 200`, /needs _START/],
  ])(`throws on %s`, (_name, content, pattern) =>
    expect(() => parse_uxd_file(content)).toThrow(pattern),
  )
})

describe(`parse_gsas_file`, () => {
  // CONST start and step are centidegrees; FXYE banks carry their own centidegree x
  // oxfmt-ignore
  test.each([
    [`CONST`, `BANK 1 3 1 CONST 1000 1000 0 0\n100 200 300`],
    [`CONS (as GSAS-II exports it)`, `BANK 1 3 1 CONS 1000.00 1000.00 0 0 FXYE\n1000 100 5 2000 200 7 3000 300 9`],
    // NCHAN = 3 but the last record is zero-padded to a full line
    [`zero-padded STD`, `title\nBANK 1 3 1 CONST 1000.0 1000.0 0 0 STD\n100 200 300 0 0`],
    [`ESD with interleaved sigmas`, `BANK 1 3 1 CONST 1000 1000 0 0 ESD\n100 5 200 7 300 9`],
    [`FXYE`, `BANK 1 3 1 CONST 0 0 0 0 FXYE\n1000 100 5 2000 200 7 3000 300 9`],
  ])(`%s bank`, (_name, content) =>
    expect(rounded(parse_gsas_file(content))).toStrictEqual(THREE_POINTS),
  )

  test(`fixed-width STD records keep the F6.0 intensity and drop the I2 detector count`, () => {
    // 10(I2,F6.0) with NCTR 1..10 glued to the counts, as multi-detector neutron banks write
    const record = ` 1   100 2   200 3   300 4   400 5   500 6   600 7   700 8   80010   90010  1000`
    const padded = `10   500 0     0                                                                `
    const result = parse_gsas_file(`BANK 1 11 2 CONST 1000 100 0 0\n${record}\n${padded}`)
    expect(result.y).toStrictEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 50])
    expect(result.x[10]).toBeCloseTo(20, 9)
  })

  // oxfmt-ignore
  test.each([
    [`no BANK line`, `100 200 300`, /no BANK header/],
    [`a time-of-flight bank`, `BANK 1 3 1 RALF 1000 2 0 0\n1 2 3`, /BINTYP 'RALF'/],
    [`too few values`, `BANK 1 3 1 CONST 1000 1000 0 0\n1 2`, /declares 3 channels .* but 2 follow/],
  ])(`throws on %s`, (_name, content, pattern) =>
    expect(() => parse_gsas_file(content)).toThrow(pattern),
  )
})

describe(`parse_bruker_raw_file (RAW1.01)`, () => {
  // RAW1.01 byte layout (little-endian), as in the BT86.raw / Cu3Au-1.raw fixtures:
  //   file header, 712 bytes: `RAW1.01` at 0, uint32 range count at 12
  //   per range, one block after another:
  //     range header, 304 bytes: uint32 header length (304) at 0, uint32 step count at 4,
  //       float64 start 2θ at 16, float64 step size at 176, uint32 supplementary size at 256
  //     supplementary header bytes (the size just read)
  //     float32 counts, one per step
  type Range = { counts: number[]; start: number; step: number; supplementary?: number }
  const range_block = ({ counts, start, step, supplementary = 0 }: Range) => {
    const block = new Uint8Array(304 + supplementary + 4 * counts.length)
    const view = new DataView(block.buffer)
    view.setUint32(0, 304, true)
    view.setUint32(4, counts.length, true)
    view.setFloat64(16, start, true)
    view.setFloat64(176, step, true)
    view.setUint32(256, supplementary, true)
    counts.forEach((val, idx) => view.setFloat32(304 + supplementary + 4 * idx, val, true))
    return block
  }
  const make_raw101 = (ranges: Range[]) => {
    const blocks = ranges.map(range_block)
    const bytes = new Uint8Array(712 + blocks.reduce((sum, block) => sum + block.length, 0))
    bytes.set(new TextEncoder().encode(`RAW1.01`), 0)
    new DataView(bytes.buffer).setUint32(12, ranges.length, true)
    let offset = 712
    for (const block of blocks) {
      bytes.set(block, offset)
      offset += block.length
    }
    return bytes.buffer
  }
  const one_range = (counts: number[], start = 10, step = 0.5, supplementary = 40) =>
    make_raw101([{ counts, start, step, supplementary }])
  // a 3-count file with the uint32 at byte `offset` overwritten
  const patched = (offset: number, value: number) => () => {
    const buffer = one_range([1, 2, 3])
    new DataView(buffer).setUint32(offset, value, true)
    return buffer
  }
  const after_valid_range = (range: Range) => () =>
    make_raw101([{ counts: [1], start: 10, step: 1 }, range])

  test.each([0, 40])(
    `decodes the range header with %i supplementary bytes`,
    (supplementary) => {
      const result = parse_bruker_raw_file(one_range([100, 200, 300], 10, 10, supplementary))
      expect(rounded(result)).toStrictEqual(THREE_POINTS)
    },
  )

  test(`concatenates every range in 2theta order, each on its own grid`, () => {
    // stored high range first, with different step sizes; odd supplementary header sizes
    // leave the float32 counts and the second range header at unaligned byte offsets
    const high = { counts: [50, 400], start: 40, step: 10, supplementary: 3 }
    const low = { counts: [100, 200, 300], start: 10, step: 5, supplementary: 1 }
    const result = parse_bruker_raw_file(make_raw101([high, low]))
    expect(result.x).toStrictEqual([10, 15, 20, 40, 50])
    expect(result.y).toStrictEqual([25, 50, 75, 12.5, 100])
  })

  // oxfmt-ignore
  test.each([
    ...[`RAW2.00`, `RAW4.00`].map((version): [string, () => ArrayBuffer, RegExp] => [
      `a ${version} file`,
      () => new TextEncoder().encode(`${version}${`\0`.repeat(2000)}`).buffer,
      new RegExp(`version '${version}' is not supported`),
    ]),
    [`an unrelated binary`, () => new ArrayBuffer(100), /bad magic/],
    [`a truncated header`, () => new TextEncoder().encode(`RAW1.01`).buffer, /shorter than the 1016-byte headers/],
    [`a range that overruns the file`, () => one_range([1, 2, 3]).slice(0, 712 + 304 + 40 + 8), /range 1 of 1 announces 3 float32 counts .* but the file ends/],
    [`a second range header cut off by the end of the file`, patched(12, 2), /range 2 of 2 header at byte 1068 runs past the end of the 1068-byte file/],
    [`a second range with a zero step size`, after_valid_range({ counts: [1], start: 20, step: 0 }), /range 2 of 2 header has steps=1, start=20, step=0/],
    [`a range with no steps`, after_valid_range({ counts: [], start: 20, step: 1 }), /range 2 of 2 header has steps=0, start=20, step=1/],
    [`a negative step size`, () => make_raw101([{ counts: [1, 2], start: 10, step: -1 }]), /range 1 of 1 header has steps=2, start=10, step=-1/],
    // a zero header length would place the counts on top of the header fields
    [`a range header shorter than its own fields`, patched(712, 0), /range 1 of 1 header has steps=3, start=10, step=0.5, length=0/],
    [`a zero range count`, patched(12, 0), /announces 0 ranges/],
  ])(`throws on %s`, (_name, make_buffer, pattern) => {
    expect(() => parse_bruker_raw_file(make_buffer())).toThrow(pattern)
  })
})

describe(`parse_xrdml_file`, () => {
  const start_end = (start: number, end: number) =>
    `<startPosition>${start}</startPosition><endPosition>${end}</endPosition>`
  const xrdml = (intensities: string, positions = start_end(10, 30), tag = `intensities`) =>
    `<?xml version="1.0"?><xrdMeasurements><xrdMeasurement><scan><dataPoints>
      <positions axis="2Theta" unit="deg">${positions}</positions>
      <${tag} unit="counts">${intensities}</${tag}>
    </dataPoints></scan></xrdMeasurement></xrdMeasurements>`

  const listed = `<listPositions>10 20 30</listPositions>`
  // oxfmt-ignore
  test.each([
    [`intensities spread between start and end`, xrdml(`100 200 300`), THREE_POINTS],
    [`newer schemas' <counts>`, xrdml(`100 200 300`, undefined, `counts`), THREE_POINTS],
    [`listPositions`, xrdml(`100 200 300`, listed), THREE_POINTS],
    [`a single point at its start`, xrdml(`500`, start_end(45, 45)), { x: [45], y: [100] }],
    // raw counts times the attenuator factor: 100, 200, 3000, so the attenuated peak dominates
    [`<counts> through <beamAttenuationFactors>`, xrdml(`100 200 300`, undefined, `counts`).replace(`<counts`, `<beamAttenuationFactors>1 1 10</beamAttenuationFactors><counts`), { x: [10, 20, 30], y: [3.33, 6.67, 100] }],
    // <intensities> are already corrected: the factors must not apply twice
    [`<intensities> beside <beamAttenuationFactors>`, xrdml(`100 200 300`).replace(`<intensities`, `<beamAttenuationFactors>1 1 10</beamAttenuationFactors><intensities`), THREE_POINTS],
  ])(`reads %s`, (_name, content, expected) => {
    const pattern = parse_xrdml_file(content)
    expect({ ...rounded(pattern), kind: pattern.kind }).toStrictEqual({ ...expected, kind: `profile` })
  })

  // oxfmt-ignore
  test.each([
    [`invalid XML`, `not xml`, /invalid XML/],
    [`missing dataPoints`, `<?xml version="1.0"?><xrdMeasurements/>`, /no <dataPoints>/],
    [`missing 2Theta positions`, `<xrdMeasurements><scan><dataPoints><intensities>1 2</intensities></dataPoints></scan></xrdMeasurements>`, /needs numeric startPosition and endPosition/],
    [`empty intensities`, xrdml(``), /empty <intensities>/],
    [`listPositions of another length`, xrdml(`1 2`, listed), /3 angles but 2/],
    [`attenuation factors of another length`, xrdml(`1 2 3`, undefined, `counts`).replace(`<counts`, `<beamAttenuationFactors>1 1</beamAttenuationFactors><counts`), /2 <beamAttenuationFactors> for 3 <counts>/],
  ])(`throws on %s`, (_name, content, pattern) =>
    expect(() => parse_xrdml_file(content)).toThrow(pattern),
  )
})

const zip = async (files: Record<string, string>) => {
  const encoded = Object.entries(files).map(([name, text]) => [name, Buffer.from(text)])
  return (await create_zip(Object.fromEntries(encoded))).arrayBuffer()
}
// smallest BRML: an <Intensities> list on a <Start>/<Step> grid
const brml_grid = await zip({
  'RawData0.xml': `<RawData><Start>10</Start><Step>10</Step><Intensities>100 200</Intensities></RawData>`,
})

describe(`parse_brml_file`, () => {
  // <DataViews> as Bruker writes it: `views` are [xsi:type, Start, Length, inner XML]
  const data_views = (views: [string, number, number, string][]) =>
    `<DataViews>${views
      .map(
        ([type, start, length, inner]) =>
          `<RawDataView xsi:type="${type}" Start="${start}" Length="${length}"${type === `FixedRawDataView` && start === 0 ? ` LogicName="MeasuredTime"` : ``}>${inner}</RawDataView>`,
      )
      .join(``)}</DataViews>`
  const scan_axes = (axis_ids: string[]) =>
    `<Varying LogicName="ScanAxes">${axis_ids
      .map((id) => `<FieldDefinitions FieldName="${id}" AxisId="${id}"/>`)
      .join(``)}<BlankingValue>-9999</BlankingValue></Varying>`
  const counts_view = `<Recording LogicName="ScanCounter"><BlankingValue>-9999</BlankingValue></Recording>`
  const raw_data = (views: string, rows: string[], extra = ``) =>
    `<RawData xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${extra}<DataRoutes><DataRoute>${views}${rows
      .map((row) => `<Datum>${row}</Datum>`)
      .join(``)}</DataRoute></DataRoutes></RawData>`

  const advanced_axes = scan_axes([`Chi`, `Phi`, `TwoTheta`, `Theta`])
  const powder_axes = scan_axes([`TwoTheta`, `Theta`])
  test.each([
    // without <DataViews>: the default layout, 2θ in column 3 and the intensity last
    {
      desc: `HRXRD 8-column Datum rows`,
      xml: `<RawData><DataRoutes><DataRoute>
        <Datum>1,1,44,18.028,-0.12937,0,2.63482,3</Datum>
        <Datum>1,1,44.002,18.029,-0.12937,0,2.63493,1</Datum>
        <Datum>1,1,44.004,18.03,-0.12938,0,2.63505,5</Datum></DataRoute></DataRoutes></RawData>`,
      x: [44, 44.002, 44.004],
      y: [60, 20, 100],
    },
    {
      desc: `powder 5-column Datum rows`,
      xml: `<RawData><Datum>19.2,1,5.0,2.5,100</Datum><Datum>19.2,1,5.02,2.51,200</Datum></RawData>`,
      x: [5, 5.02],
      y: [50, 100],
    },
    {
      desc: `an <Intensities> list on the <Start>/<Step> grid`,
      xml: `<RawData><ScanInformation><Start>20</Start><Step>0.05</Step></ScanInformation><Intensities>100 150 200</Intensities></RawData>`,
      x: [20, 20.05, 20.1],
      y: [50, 75, 100],
    },
    {
      desc: `a <Counts> list on the <Start>/<Stop> grid`,
      xml: `<RawData><Start>15</Start><Stop>15.04</Stop><Counts>50 75 100 90 60</Counts></RawData>`,
      x: [15, 15.01, 15.02, 15.03, 15.04],
      y: [50, 75, 100, 90, 60],
    },
    {
      // advanced scan: 2θ is the third scan axis (column 4), not column 2 (Chi)
      desc: `a 7-column advanced scan with 2θ after Chi and Phi`,
      xml: raw_data(
        data_views([
          [`FixedRawDataView`, 0, 1, ``],
          [`FixedRawDataView`, 1, 1, ``],
          [`VaryingRawDataView`, 2, 4, advanced_axes],
          [`RecordedRawDataView`, 6, 1, counts_view],
        ]),
        [`1,1,5,90,30,15,50`, `1,1,5,90,30.1,15.05,100`],
      ),
      x: [30, 30.1],
      y: [50, 100],
    },
    {
      // counts before the scan axes: the last column is θ, not the intensity
      desc: `counts declared before the scan axes`,
      xml: raw_data(
        data_views([
          [`FixedRawDataView`, 0, 1, ``],
          [`RecordedRawDataView`, 1, 1, counts_view],
          [`VaryingRawDataView`, 2, 2, powder_axes],
        ]),
        [`1,40,20,10`, `1,80,20.02,10.01`],
      ),
      x: [20, 20.02],
      y: [50, 100],
    },
    {
      // time + counts only: 2θ comes from the ScanAxisInfo grid, blank steps are dropped
      desc: `time+counts rows on the <ScanAxisInfo> 2θ grid`,
      xml: raw_data(
        data_views([
          [`FixedRawDataView`, 0, 1, ``],
          [`RecordedRawDataView`, 1, 1, counts_view],
        ]),
        [`1,5`, `1,10`, `0,-9999`],
        `<ScanAxisInfo AxisId="TwoTheta"><Start>10</Start><Stop>10.2</Stop><Increment>0.1</Increment></ScanAxisInfo>`,
      ),
      x: [10, 10.1],
      y: [50, 100],
    },
    {
      // measuring time 0 or counts -9999 mark never-measured steps (also without DataViews)
      desc: `default-layout rows with never-measured steps`,
      xml: `<RawData><Datum>19.2,1,5,2.5,100</Datum><Datum>19.2,1,5.02,2.51,200</Datum><Datum>0,0,5.04,2.52,-9999</Datum><Datum>0,0,5.06,2.53,7</Datum><Datum>19.2,1,5.08,2.54,-9999</Datum></RawData>`,
      x: [5, 5.02],
      y: [50, 100],
    },
  ])(`reads $desc`, async ({ xml, x: coord_x, y: coord_y }) => {
    const result = await parse_brml_file(await zip({ 'Experiment0/RawData0.xml': xml }))
    expect(result.x).toHaveLength(coord_x.length)
    result.x.forEach((val, idx) => expect(val).toBeCloseTo(coord_x[idx], 9))
    result.y.forEach((val, idx) => expect(val).toBeCloseTo(coord_y[idx], 9))
  })

  test(`falls back to any XML entry carrying Datum rows when no RawData file exists`, async () => {
    const xml = `<X><Datum>1,1,30,15,100</Datum><Datum>1,1,30.01,15,200</Datum></X>`
    const result = await parse_brml_file(await zip({ 'Experiment0/DataFile.xml': xml }))
    expect(result.x).toStrictEqual([30, 30.01])
  })

  // oxfmt-ignore
  test.each([
    [`invalid ZIP data`, () => new TextEncoder().encode(`not a zip`).buffer, /not a ZIP archive/],
    [`a ZIP without XRD data`, () => zip({ 'readme.txt': `hi` }), /no RawData XML among 1 archive entries/],
    [`RawData without intensities`, () => zip({ 'RawData0.xml': `<RawData/>` }), /neither <Datum> rows nor/],
    [`2θ neither a column nor on a matching ScanAxisInfo grid`, () => zip({
      'RawData0.xml': raw_data(data_views([[`RecordedRawDataView`, 0, 1, counts_view]]), [`5`, `10`, `15`],
        `<ScanAxisInfo AxisId="TwoTheta"><Start>10</Start><Stop>10.1</Stop><Increment>0.1</Increment></ScanAxisInfo>`),
    }), /does not describe the 3 rows/],
    [`a list without a grid`, () => zip({ 'RawData0.xml': `<RawData><Counts>1 2</Counts></RawData>` }), /without a usable <Start>/],
  ])(`throws on %s`, async (_name, make_buffer, pattern) => {
    await expect(parse_brml_file(await make_buffer())).rejects.toThrow(pattern)
  })
})

describe(`parse_xrd_file routing`, () => {
  const coords_xy = `10.0 100\n20.0 200`
  // oxfmt-ignore
  test.each([
    [`data.xy`, coords_xy],
    [`data.xy`, new TextEncoder().encode(coords_xy).buffer], // ArrayBuffer text
    [`data.xye`, `10.0 100 5\n20.0 200 10`],
    [`data.csv`, `10.0,100\n20.0,200`],
    [`data.dat`, coords_xy],
    [`data.txt`, coords_xy],
    [`DATA.XY`, coords_xy], // case-insensitive
    [`data.xy.gz`, coords_xy], // .gz stripped (content already inflated)

    [`rigaku.asc`, `*START = 10\n*STEP = 10\n*BEGIN\n100, 200\n*END`],
    [`scan.ras`, `*RAS_INT_START\n10 100 1\n20 200 1\n*RAS_INT_END`],
    [`scan.uxd`, `_START=10\n_STEPSIZE=10\n_COUNTS\n100 200`],
    [`scan.gsas`, `BANK 1 2 1 CONST 1000 1000 0 0\n100 200`],
    [`scan.xrdml`, `<xrdMeasurements><scan><dataPoints><positions axis="2Theta"><startPosition>10</startPosition><endPosition>20</endPosition></positions><intensities>100 200</intensities></dataPoints></scan></xrdMeasurements>`],
    [`scan.brml`, brml_grid],
  ])(`routes %s to the right parser`, async (filename, content) => {
    const expected = { x: [10, 20], y: [50, 100], kind: `profile` }
    expect(await parse_xrd_file(content, filename)).toStrictEqual(expected)
  })

  // Read as columns the first reverses on every other row; the second has one row (the header),
  // which read as a single point of intensity 1 at 10°
  test.each([
    [5, [`500 1 2 3 4`, `1 2 3 4 5`, `500 1 2 3 4`, `1 2 3 4 5`]],
    [1, [`500`, ...Array.from({ length: 19 }, (_, idx) => `${idx}`)]],
  ])(
    `routes a .dat block of %i counts per row to the block parser`,
    async (_per_row, rows) => {
      const result = await parse_xrd_file([`10 1 29`, ...rows].join(`\n`), `counts.dat`)
      expect([result.x.length, result.x[0], result.x[19], result.y[0]]).toStrictEqual([
        20, 10, 29, 100,
      ])
    },
  )

  test.each([`data.pdf`, `datafile`])(`rejects %s`, async (filename) => {
    await expect(parse_xrd_file(coords_xy, filename)).rejects.toThrow(
      /Unsupported XRD file extension/,
    )
  })
})

describe(`is_xrd_data_file`, () => {
  // .gz alone is not a format
  // oxfmt-ignore
  test.each([
    [`sample.xy`, true], [`SCAN.BRML`, true], [`rigaku.ras.gz`, true], [`bruker.raw`, true],
    [`fullprof.fxye`, true], [`data.cif`, false], [`noextension`, false], [`data.gz`, false],
  ])(`%s → %s`, (filename, expected) => expect(is_xrd_data_file(filename)).toBe(expected))
})

// The site's example files, with the 2θ grid each format encodes. A parser that silently fell
// back to a default start/step (as the .asc, .dat and .raw paths once did) still produced a
// "pattern" with max 100, which is why every row pins the first and last angle.
describe(`real example files`, () => {
  const site_xrd_dir = path.resolve(`src/site/xrd`)
  const load = async (filename: string) => {
    let content = file_system.readFileSync(path.join(site_xrd_dir, filename))
    const base_name = filename.replace(/\.gz$/i, ``)
    if (filename !== base_name) content = zlib.gunzipSync(content)
    const is_binary = /\.(?:brml|raw)$/i.test(base_name)
    return parse_xrd_file(
      is_binary ? new Uint8Array(content).buffer : content.toString(),
      base_name,
    )
  }

  // [file, first 2θ, last 2θ]
  const example_files: [string, number, number][] = [
    [`2Theta.asc.gz`, 4, 80], // Rigaku ASC: *START 4, *STOP 80
    [`BT86-siemens.uxd.gz`, 3, 40], // _2THETACOUNTS rows
    [`BT86_.UXD.gz`, 3, 40],
    [`BT86.raw`, 3, 40.0003], // RAW1.01: 2374 steps of 0.0155922° from 3°
    [`Cu3Au-1.raw`, 22, 100], // RAW1.01: 3901 steps of 0.02° from 22°
    [`D1A5.dat.gz`, -10, 157.9], // ILL block: -10 0.1 157.9
    [`PSI_DMC.dat.gz`, 2.948, 162.898], // PSI block: 2.948 0.050 162.898
    [`FAP-laboratory.gsas.gz`, 15, 130.04], // BANK CONST 1500 2: 5753 channels
    [`garnet-neutron.gsas.gz`, 24, 157.9], // BANK CONST 2400 5: 2679 channels
    [`IKZ-Berlin-Si-substrate-2theta-omega-44-48deg.brml`, 44, 48],
    [`MB120718Si3.ras.gz`, 2, 30],
    [`PANalytical-powder-xrd-3-70deg.xrdml`, 3.0084, 70.0038],
    [`YBCO-A1-HG-600C-950C.brml`, 4.9979, 89.9933],
    [`YBCO-B1-BM-600C-950C-20min.brml`, 7.9979, 89.9901],
    [`YBCO-B1-BM-600C-950C.brml`, 4.9979, 35.277], // 1473 of 4133 steps measured
    [`aimat-powder-xrd-30-110deg.xy.gz`, 30.0031, 110.0656], // stitched two-range scan
    [`synthetic-quartz-xrd.xye`, 20.85, 136.55],
  ]
  test.each(example_files)(`%s spans 2θ = %f … %f`, async (filename, first, last) => {
    const result = await load(filename)
    expect(result.x).toHaveLength(result.y.length)
    expect(result.x.length).toBeGreaterThan(10)
    expect(result.x[0]).toBeCloseTo(first, 3)
    expect(result.x[result.x.length - 1]).toBeCloseTo(last, 3)
    expect(array_max(result.y)).toBeCloseTo(100, 9)
    expect(result.y.every((val) => Number.isFinite(val) && val >= 0)).toBe(true)
  })

  // The aborted scan stops at 35.28°: the 2660 later steps are `0,0,2θ,θ,-9999` blank rows
  // (measuring time 0, counts at the -9999 BlankingValue) and must not be read as intensities
  test(`YBCO-B1-BM-600C-950C.brml keeps only the 1473 measured steps`, async () => {
    const result = await load(`YBCO-B1-BM-600C-950C.brml`)
    expect(result.x).toHaveLength(1473)
    expect(result.y[0]).toBeCloseTo((5360 / 5407) * 100, 9)
    expect(Math.min(...result.y)).toBeCloseTo((112 / 5407) * 100, 9)
  })

  // The garnet bank is 10(I2,F6.0) with 1..10 overlapping detectors per point; split on
  // whitespace, the detector counts interleave with the intensities and the 2664-count peak
  // at 71.75° lands at 157.9° (the last channel)
  test(`garnet-neutron.gsas.gz reads fixed-width STD records field by field`, async () => {
    const result = await load(`garnet-neutron.gsas.gz`)
    expect(result.y[0]).toBeCloseTo((162 / 2664) * 100, 9)
    expect(result.x[result.y.indexOf(100)]).toBeCloseTo(71.75, 9)
  })

  test(`every example file is covered above`, () => {
    const files = file_system.readdirSync(site_xrd_dir).filter(is_xrd_data_file)
    expect(files.toSorted()).toStrictEqual(
      example_files.map(([filename]) => filename).toSorted(),
    )
  })

  // The binary RAW1.01 scan and its UXD text export describe the same measurement, so the
  // decoded layout is checked against an independent rendering of the same numbers. UXD
  // rounds 2θ to three decimals, hence the 5e-3 bound on x; y must agree exactly.
  test(`BT86.raw decodes to the same scan as its UXD export`, async () => {
    const [raw, uxd] = await Promise.all([load(`BT86.raw`), load(`BT86-siemens.uxd.gz`)])
    expect(raw.x).toHaveLength(uxd.x.length)
    const max_dx = Math.max(...raw.x.map((x_val, idx) => Math.abs(x_val - uxd.x[idx])))
    expect(max_dx).toBeLessThan(5e-3)
    expect(raw.y).toStrictEqual(uxd.y)
  })
})
