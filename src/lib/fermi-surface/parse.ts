// Parsers for Fermi surface file formats (BXSF, FRMSF, JSON)
import { checked_grid_points, parse_float_block } from '#lib/isosurface/parse.ts'
import { flatten_grid } from '#lib/isosurface/grid.ts'
import { compute_vertex_normals } from '#lib/marching-cubes.ts'
import type { Matrix3x3, Vec3 } from '#lib/math.ts'
import * as math from '#lib/math.ts'
import { read_text_line } from '#lib/structure/parsers/vasp-header.ts'
import { normalize_scientific_notation } from '#lib/utils.ts'
import type { ElectronEnergyUnit } from '#lib/spectral/frequency-units.ts'
import { parse_electron_energy_unit } from '#lib/spectral/frequency-units.ts'
import { is_plain_object, to_error } from 'svelte-widgets/utils'
import { DEFAULT_PROPERTY_NAME } from './constants.ts'
import type {
  BandEnergyGrid,
  BandGridData,
  FermiSurfaceData,
  FermiIsosurface,
  SpinChannel,
  VertexProperties,
} from './types.ts'

// Parse whitespace-separated floats from a line. Normalizes Fortran D-exponents
// (`0.1234D+01`) which Fortran codes emit in BXSF/FRMSF and Number() rejects
const parse_floats = (line: string): number[] =>
  normalize_scientific_notation(line).split(/\s+/).filter(Boolean).map(Number)

// Parse whitespace-separated integers from a line
const parse_ints = (line: string): number[] =>
  line
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => Math.trunc(Number(part)))

const make_band_grid = (values: Float64Array, dims: Vec3): BandEnergyGrid => ({
  values,
  dims,
  order: `z_fastest`,
})

// Cursor over the text that hands out trimmed non-empty (optionally non-comment) lines
// without splitting the whole file — BXSF/FRMSF bodies are hundreds of thousands of lines
function line_reader(content: string, start = 0) {
  let pos = start
  return {
    position: () => pos,
    // Next trimmed non-empty line, skipping `#` comments; throws at end of input
    next: (): string => {
      while (pos < content.length) {
        const { line, next } = read_text_line(content, pos)
        pos = next
        const trimmed = line.trim()
        if (trimmed && !trimmed.startsWith(`#`)) return trimmed
      }
      throw new Error(`Unexpected end of file`)
    },
    // The next `count` numbers, read straight off the string (parse_float_block stops at the
    // next line starting with a letter)
    floats: (count: number, label: string): Float64Array => {
      const values = new Float64Array(count)
      const block = parse_float_block(content, pos, count, values)
      pos = block.end_pos
      if (block.count < count) {
        throw new Error(`${label}: expected ${count} values, got ${block.count}`)
      }
      return values
    },
  }
}

// Units a header line may name its Fermi energy in (`Fermi Energy: 7.6 eV`, `(Ry)`), keyed
// by their first two letters
const HEADER_ENERGY_UNITS: Record<string, ElectronEnergyUnit> = {
  ev: `eV`,
  ry: `Ry`,
  ha: `Ha`,
}
const HEADER_UNIT_REGEX = /\b(?<unit>ev|ryd?|rydberg|ha|hartree)\b/i

// Parse BXSF (Band-XSF) format used by XCrySDen, Quantum ESPRESSO, etc.
// Format specification: http://www.xcrysden.org/doc/XSF.html. It names no energy unit, so the
// unit is the one the Fermi energy's header line names, else the caller's, else null (unknown).
function parse_bxsf(content: string, energy_unit: ElectronEnergyUnit | null): BandGridData {
  const block_start = content.indexOf(`BEGIN_BLOCK_BANDGRID_3D`)
  if (block_start === -1) throw new Error(`BXSF file missing BEGIN_BLOCK_BANDGRID_3D`)

  // The Fermi energy lives in the header (BEGIN_INFO block or a comment) before the band
  // grid, e.g. "Fermi Energy: 19.0343" — only that slice is scanned, not the data body. The
  // format requires it: without it the surface's energy reference is unknown
  const fermi_match =
    /fermi[\s_]*energy[^\n=:]*(?:=|:)\s*(?<value>[-+]?\d*\.?\d+(?:[eEdD][-+]?\d+)?)[^\n]*/i.exec(
      content.slice(0, block_start),
    )
  const fermi_value = fermi_match?.groups?.value
  if (fermi_value === undefined) {
    throw new Error(
      `BXSF header before BEGIN_BLOCK_BANDGRID_3D has no 'Fermi Energy: <value>'`,
    )
  }
  // Fortran codes write `0.7D+01` here too, which Number() reads as NaN (and the regex as 0.7)
  const fermi_energy = Number(normalize_scientific_notation(fermi_value))
  const fermi_line = fermi_match?.[0].trim()
  const named_unit = HEADER_UNIT_REGEX.exec(fermi_line ?? ``)?.groups?.unit.slice(0, 2)

  const reader = line_reader(content, block_start)
  reader.next() // BEGIN_BLOCK_BANDGRID_3D
  reader.next() // block identifier (e.g. "band_energies")

  // BEGIN_BANDGRID_3D or BANDGRID_3D_BANDS (both variants exist)
  const bandgrid_line = reader.next()
  if (!bandgrid_line.includes(`BANDGRID_3D`)) {
    throw new Error(`Expected BANDGRID_3D header, got: ${bandgrid_line}`)
  }

  const n_bands = Math.trunc(Number(reader.next()))
  if (!Number.isFinite(n_bands) || n_bands <= 0) {
    throw new Error(`Invalid number of bands in BXSF file`)
  }

  const grid_dims = parse_ints(reader.next())
  if (grid_dims.length !== 3) {
    throw new Error(`Expected 3 grid dimensions, got ${grid_dims.length}`)
  }
  const k_grid: Vec3 = [grid_dims[0], grid_dims[1], grid_dims[2]]

  const origin_vals = parse_floats(reader.next())
  if (origin_vals.length !== 3) {
    throw new Error(`Expected 3 origin values, got ${origin_vals.length}`)
  }
  // The origin was never applied: extract_fermi_surface re-centres on Γ unconditionally, so a
  // header encoding that shift would apply it twice, landing the surface a half-diagonal off.
  // Negated comparison, so NaN and Infinity are rejected too (NaN > 1e-8 is false)
  if (!origin_vals.every((val) => Math.abs(val) <= 1e-8)) {
    throw new Error(
      `BXSF grid origin [${origin_vals.join(`, `)}] is not supported: only Γ-centred grids ` +
        `(origin 0 0 0) can be rendered, since the surface is re-centred on Γ internally.`,
    )
  }

  // 3 spanning vectors (reciprocal lattice)
  const spanning_vectors = [0, 1, 2].map(() => parse_floats(reader.next()).slice(0, 3))
  if (spanning_vectors.some((vec) => vec.length !== 3 || vec.some(Number.isNaN))) {
    throw new Error(`Invalid spanning vector in BXSF file`)
  }

  // Band data: "BAND: n" followed by energies in z-fastest order, which is exactly the flat
  // BandEnergyGrid layout, up to the next BAND: or END_BANDGRID_3D
  const energies: BandEnergyGrid[][] = [[]] // [spin=1][band]
  const total_points = checked_grid_points(
    k_grid,
    content.length - reader.position(),
    `BXSF`,
    n_bands,
  )

  const band_numbers: number[] = []
  for (let band_idx = 0; band_idx < n_bands; band_idx++) {
    let band_line = reader.next()
    while (!band_line.startsWith(`BAND:`)) band_line = reader.next()
    // `BAND: n` keeps the band's 1-based number in the full calculation
    const band_number = Number(band_line.slice(`BAND:`.length))
    if (!Number.isInteger(band_number) || band_number < 1) {
      throw new Error(`BXSF band ${band_idx}: invalid band number in '${band_line}'`)
    }
    band_numbers.push(band_number)
    energies[0].push(make_band_grid(reader.floats(total_points, `Band ${band_idx}`), k_grid))
  }

  const grid: BandGridData = {
    energies,
    k_grid,
    k_lattice: spanning_vectors as Matrix3x3,
    fermi_energy,
    energy_unit:
      named_unit === undefined ? null : HEADER_ENERGY_UNITS[named_unit.toLowerCase()],
    n_bands,
    n_spins: 1,
    // numbers repeated (each spin channel counted from 1) cannot identify bands: keep positions
    ...(new Set(band_numbers).size === n_bands && {
      band_indices: band_numbers.map((band_number) => band_number - 1),
    }),
  }
  return with_energy_unit(grid, energy_unit, `BXSF header '${fermi_line}'`)
}

// Parse FRMSF format used by FermiSurfer
// Format: https://mitsuaki1987.github.io/fermisurfer/en/_build/html/ops.html
function parse_frmsf(content: string, energy_unit: ElectronEnergyUnit | null): BandGridData {
  const reader = line_reader(content)

  // Line 1: grid dimensions (ng[0] ng[1] ng[2])
  const grid_dims = parse_ints(reader.next())
  if (grid_dims.length !== 3) throw new Error(`FRMSF: Expected 3 grid dimensions`)
  const k_grid: Vec3 = [grid_dims[0], grid_dims[1], grid_dims[2]]

  // Line 2: lshift. lshift=1 is Γ-centred (point i at i/n), lshift=2 is Γ + half step
  // ((i + ½)/n). lshift=0 is a Monkhorst-Pack mesh whose file order starts at the most
  // negative k: point i sits at (2i − n + 1)/(2n) = (i + ½)/n − ½ for any n (FermiSurfer's
  // read_file.cpp rotates the indices by ⌊(n+1)/2⌋ and adds ((n+1) mod 2)/(2n), which is the
  // same position modulo a reciprocal lattice vector), so its shift is also ½.
  const lshift = Math.trunc(Number(reader.next()))
  if (![0, 1, 2].includes(lshift)) {
    throw new Error(`FRMSF: Invalid lshift value ${lshift} (expected 0, 1, or 2)`)
  }
  // grid_shift is index 0's position in grid steps: lshift=0's (i + ½)/n − ½ gives ½ − n/2
  const grid_shift = k_grid.map((count) =>
    lshift === 1 ? 0 : lshift === 2 ? 0.5 : 0.5 - count / 2,
  ) as Vec3

  // Line 3: number of bands
  const n_bands = Math.trunc(Number(reader.next()))
  if (!Number.isFinite(n_bands) || n_bands <= 0) {
    throw new Error(`FRMSF: Invalid number of bands`)
  }

  // Lines 4-6: reciprocal lattice vectors. The format leaves their unit arbitrary (FermiSurfer's
  // own MgB2 sample is in 2π/a), so they are kept as written rather than assumed to be Bohr⁻¹
  const k_lattice = [0, 1, 2].map(() => parse_floats(reader.next()).slice(0, 3)) as Matrix3x3
  if (k_lattice.some((row) => row.length !== 3 || row.some(Number.isNaN))) {
    throw new Error(`FRMSF: Invalid reciprocal lattice vector`)
  }

  // Band energies in z-fastest order, read as whitespace-separated tokens like FermiSurfer's
  // fscanf (any number per line; the optional colour block follows), kept as written: the
  // format's energy unit is arbitrary with the Fermi level at 0 (producers write Ry, Ha or
  // eV), so any fixed factor would rescale most files wrongly and the unit is the caller's
  // `energy_unit` (null: unknown). FRMSF has a single spin channel.
  const total_points = checked_grid_points(
    k_grid,
    content.length - reader.position(),
    `FRMSF`,
    n_bands,
  )
  const energies: BandEnergyGrid[][] = [[]]
  for (let band_idx = 0; band_idx < n_bands; band_idx++) {
    const values = reader.floats(total_points, `FRMSF band ${band_idx}`)
    energies[0].push(make_band_grid(values, k_grid))
  }

  return {
    energies,
    k_grid,
    k_lattice,
    fermi_energy: 0, // FRMSF typically expects Fermi level at 0
    energy_unit,
    n_bands,
    n_spins: 1,
    periodic: true, // FRMSF stores k=i/n with no duplicated endpoint (unlike BXSF)
    grid_shift,
    properties: parse_frmsf_colors(content, reader.position(), k_grid, n_bands),
  }
}

// Property names of a real, complex or 3D-vector FRMSF colour block, then its magnitude
const FRMSF_NAMES = [[DEFAULT_PROPERTY_NAME], [`Re`, `Im`, `|z|`], [`x`, `y`, `z`, `|v|`]]

// FermiSurfer's optional colour block after the energies: 1-3 values per grid point stored
// component-major, [component][band][k] (checked on the Pb velocity sample, whose components
// match the band-energy gradients); `nan` marks a missing value. A partial block or a fourth
// component throws.
function parse_frmsf_colors(
  content: string,
  start: number,
  k_grid: Vec3,
  n_bands: number,
): BandGridData[`properties`] {
  const n_points = k_grid[0] * k_grid[1] * k_grid[2]
  const block_size = n_bands * n_points
  const next_token = (pos: number) => content.slice(pos).trim().split(/\s/, 1)[0]
  const blocks: Float64Array[] = []
  // Each block parses from the whitespace before it, so a text line there ends it as in
  // parse_float_block rather than reading as an unreadable number
  let pos = start
  while (next_token(pos)) {
    if (blocks.length === 3) {
      throw new Error(
        `FRMSF colour block: more than 3 values per grid point at '${next_token(pos)}'`,
      )
    }
    const block = new Float64Array(block_size)
    const { count, end_pos } = parse_float_block(content, pos, block_size, block, 0, true)
    if (count < block_size) {
      const after = next_token(end_pos)
      const followed_by = after ? ` followed by '${after}'` : ``
      throw new Error(
        `FRMSF colour block component ${blocks.length + 1}: expected ${block_size} values ` +
          `(${n_bands} bands on ${k_grid.join(`×`)}), got ${count}${followed_by}`,
      )
    }
    blocks.push(block)
    pos = end_pos
  }
  if (blocks.length === 0) return undefined

  // Band b of component c is a view into its block; only the magnitude is computed
  const band_grids = (block: Float64Array) =>
    Array.from({ length: n_bands }, (_, band_idx) =>
      make_band_grid(block.subarray(band_idx * n_points, (band_idx + 1) * n_points), k_grid),
    )
  const names = FRMSF_NAMES[blocks.length - 1]
  const properties = Object.fromEntries(
    blocks.map((block, comp_idx) => [names[comp_idx], [band_grids(block)]]),
  )
  if (blocks.length > 1) {
    const magnitude = Float64Array.from({ length: block_size }, (_, idx) =>
      Math.sqrt(blocks.reduce((sum_sq, block) => sum_sq + block[idx] ** 2, 0)),
    )
    properties[names[blocks.length]] = [band_grids(magnitude)]
  }
  return properties
}

// === JSON ===

// Mesh fields as JSON producers (IFermi, the Python package, our own exports) emit them. `properties`
// is one value per vertex, either a single unnamed array or arrays keyed by name (null for a
// vertex without a value, as JSON has no NaN)
interface JsonMesh {
  vertices: number[][]
  faces: number[][]
  normals?: number[][]
  properties?: (number | null)[] | Record<string, (number | null)[]>
}

// Typed per-vertex properties of a JSON mesh; arrays of the wrong length throw rather than
// colour the wrong vertices
function vertex_properties_from_json(
  properties: JsonMesh[`properties`],
  n_vertices: number,
): VertexProperties | undefined {
  if (properties == null) return undefined
  const named = Array.isArray(properties)
    ? { [DEFAULT_PROPERTY_NAME]: properties }
    : properties
  return Object.fromEntries(
    Object.entries(named).map(([name, values]) => {
      if (!Array.isArray(values) || values.length !== n_vertices) {
        throw new Error(
          `Property '${name}' must hold one value per vertex (${n_vertices}), got ${Array.isArray(values) ? values.length : typeof values}`,
        )
      }
      return [name, Float32Array.from(values, (value) => value ?? NaN)]
    }),
  )
}

const is_number_rows = (value: unknown, width: number): value is number[][] =>
  Array.isArray(value) &&
  value.every(
    (row) => Array.isArray(row) && row.length === width && row.every(Number.isFinite),
  )

// Pack a JSON mesh into typed arrays: xyz vertices flatten to Float32 positions, faces (any
// polygon size) fan-triangulate into a Uint32 index, normals are taken when present for
// every vertex and recomputed otherwise. Faces referencing missing vertices throw.
function isosurface_from_json(
  mesh: JsonMesh,
  band_index: number,
  spin: SpinChannel,
): FermiIsosurface {
  const { vertices, faces } = mesh
  const n_vertices = vertices.length
  const positions = new Float32Array(3 * n_vertices)
  for (let idx = 0; idx < n_vertices; idx++) positions.set(vertices[idx], 3 * idx)

  let n_triangles = 0
  for (const face of faces) n_triangles += Math.max(face.length - 2, 0)
  const indices = new Uint32Array(3 * n_triangles)
  let n_indices = 0
  for (const face of faces) {
    for (const idx of face) {
      if (!math.is_valid_index(idx, n_vertices)) {
        throw new RangeError(`Face references vertex ${idx} of a ${n_vertices}-vertex mesh`)
      }
    }
    // Fan triangulation: (0,1,2), (0,2,3), ...
    for (let fan_idx = 1; fan_idx < face.length - 1; fan_idx++) {
      indices[n_indices++] = face[0]
      indices[n_indices++] = face[fan_idx]
      indices[n_indices++] = face[fan_idx + 1]
    }
  }

  const normals =
    mesh.normals?.length === n_vertices
      ? Float32Array.from(mesh.normals.flat())
      : compute_vertex_normals(positions, indices)
  const properties = vertex_properties_from_json(mesh.properties, n_vertices)

  return { positions, indices, normals, properties, band_index, spin }
}

// Validate that an object has the JSON FermiIsosurface shape
function is_valid_json_isosurface(obj: unknown): obj is JsonIsosurface {
  if (!is_plain_object(obj)) return false
  const { vertices, faces, band_index, spin } = obj
  if (!is_number_rows(vertices, 3) || vertices.length === 0) return false
  if (!Array.isArray(faces)) return false
  if (typeof band_index !== `number` || !Number.isFinite(band_index)) return false
  return spin === null || spin === `up` || spin === `down`
}

// FermiSurfaceData as it appears in JSON: same fields with plain-array meshes
export type JsonIsosurface = JsonMesh & { band_index: number; spin: SpinChannel }
// `energy_unit` left out (older exports, other producers) reads as null: unknown, not eV
export type FermiSurfaceJson = Omit<FermiSurfaceData, `isosurfaces` | `energy_unit`> & {
  isosurfaces: JsonIsosurface[]
  energy_unit?: ElectronEnergyUnit | null
}

function is_valid_fermi_surface_json(obj: unknown): obj is FermiSurfaceJson {
  if (!is_plain_object(obj)) return false
  if (!Array.isArray(obj.isosurfaces)) return false
  if (!math.is_finite_matrix3x3(obj.k_lattice)) return false
  if (typeof obj.fermi_energy !== `number`) return false
  if (obj.reciprocal_cell !== `wigner_seitz` && obj.reciprocal_cell !== `parallelepiped`) {
    return false
  }
  if (!is_plain_object(obj.metadata)) return false
  return obj.isosurfaces.every(is_valid_json_isosurface)
}

const fermi_surface_from_json = (json: FermiSurfaceJson): FermiSurfaceData => ({
  ...json,
  energy_unit: parse_electron_energy_unit(json.energy_unit ?? null),
  isosurfaces: json.isosurfaces.map((iso) =>
    isosurface_from_json(iso, iso.band_index, iso.spin),
  ),
})

// A Float32 as a decimal that reads back as the same Float32: 9 significant digits always do,
// where the double it widens to prints up to 17
const float32_json = (value: number): number => Number(value.toPrecision(9))
const rows_of_3 = (flat: ArrayLike<number>, cell = (value: number) => value): number[][] =>
  Array.from({ length: flat.length / 3 }, (_, row) => [
    cell(flat[3 * row]),
    cell(flat[3 * row + 1]),
    cell(flat[3 * row + 2]),
  ])

// Inverse of fermi_surface_from_json: the typed-array meshes as the JSON form this module
// (and so the viewer) reads back, a property's NaN as null
export const fermi_surface_to_json = (data: FermiSurfaceData): FermiSurfaceJson => ({
  ...data,
  isosurfaces: data.isosurfaces.map(
    ({ positions, indices, normals, properties, band_index, spin }) => ({
      band_index,
      spin,
      vertices: rows_of_3(positions, float32_json),
      faces: rows_of_3(indices),
      // extraction's normals follow the band grid's gradient, which the mesh cannot give back
      ...(normals.length === positions.length && {
        normals: rows_of_3(normals, float32_json),
      }),
      ...(properties && {
        properties: Object.fromEntries(
          Object.entries(properties).map(([name, values]) => [
            name,
            Array.from(values, (value) => (Number.isNaN(value) ? null : float32_json(value))),
          ]),
        ),
      }),
    }),
  ),
})

// BandGridData as it appears in JSON: energies are nested [spin][band][kx][ky][kz] arrays,
// properties the same per name with null for a missing value (JSON has no NaN). An
// `energy_unit` left out reads as null: unknown, not eV.
export type BandGridJson = Omit<BandGridData, `energies` | `properties` | `energy_unit`> & {
  energies: number[][][][][]
  properties?: Record<string, (number | null)[][][][][]>
  energy_unit?: ElectronEnergyUnit | null
}

// Validate the JSON BandGridData shape: non-empty energies grid, 3 k-grid dims, 3x3 k-lattice
function is_valid_band_grid_json(obj: unknown): obj is BandGridJson {
  if (!is_plain_object(obj)) return false
  const { energies, k_grid, k_lattice } = obj
  if (!Array.isArray(energies) || energies.length === 0) return false
  if (
    !Array.isArray(k_grid) ||
    k_grid.length !== 3 ||
    !k_grid.every((dim) => Number.isInteger(dim) && dim > 0)
  )
    return false
  return math.is_finite_matrix3x3(k_lattice)
}

// Flatten nested JSON band grids into BandEnergyGrid storage, checking that every band
// matches k_grid (a ragged or mis-sized band would otherwise read garbage in marching cubes).
// `source` names the offending input in the error for a malformed shape.
function band_grid_from_json(json: unknown, source: string): BandGridData {
  if (!is_valid_band_grid_json(json)) {
    throw new Error(
      `Invalid ${source}: expected non-empty 'energies' grid, 3 'k_grid' dims, and 3x3 'k_lattice'`,
    )
  }
  const { k_grid } = json
  // Flatten one [spin][band][kx][ky][kz] field, null (JSON's NaN: no value) to NaN, which
  // Float64Array.set would turn into 0
  const flatten_bands = (field: unknown, label: string): BandEnergyGrid[][] => {
    if (!Array.isArray(field))
      throw new TypeError(`BandGridData JSON: ${label} is not an array`)
    return field.map((bands, spin_idx) => {
      if (!Array.isArray(bands)) {
        throw new TypeError(
          `BandGridData JSON: ${label}[${spin_idx}] is not an array of bands`,
        )
      }
      return bands.map((band, band_idx) => {
        const at = `${label}[${spin_idx}][${band_idx}]`
        if (!Array.isArray(band)) {
          throw new TypeError(`BandGridData JSON: ${at} is not a [kx][ky][kz] grid`)
        }
        const grid = flatten_grid(
          band.map((plane: (number | null)[][]) =>
            plane.map((row) => row.map((val) => val ?? NaN)),
          ),
        )
        if (grid.dims.some((dim, axis) => dim !== k_grid[axis])) {
          throw new Error(
            `BandGridData JSON: ${at} has shape ${grid.dims.join(`×`)} but k_grid is ${k_grid.join(`×`)}`,
          )
        }
        return grid
      })
    })
  }
  const energies = flatten_bands(json.energies, `energies`)
  const layout = (field: BandEnergyGrid[][]) => field.map((bands) => bands.length).join(`/`)
  const properties =
    json.properties &&
    Object.fromEntries(
      Object.entries(json.properties).map(([name, field]) => {
        const bands = flatten_bands(field, `properties.${name}`)
        if (layout(bands) !== layout(energies)) {
          throw new Error(
            `BandGridData JSON: properties.${name} needs the [spin][band] layout of energies`,
          )
        }
        return [name, bands]
      }),
    )
  const band_indices = json.band_indices ?? []
  if (json.band_indices && energies.some((bands) => bands.length !== band_indices.length)) {
    throw new Error(
      `BandGridData JSON: band_indices lists ${band_indices.length} bands but energies hold ${layout(energies)}`,
    )
  }
  const valid = band_indices.every(
    (band_index) => Number.isInteger(band_index) && band_index >= 0,
  )
  if (!valid || new Set(band_indices).size !== band_indices.length) {
    throw new Error(
      `BandGridData JSON: band_indices must be distinct non-negative integers, got [${band_indices.join(`, `)}]`,
    )
  }
  // the isovalue is E_F + mu, so a missing E_F would extract no surface without a word
  if (!Number.isFinite(json.fermi_energy)) {
    throw new TypeError(
      `BandGridData JSON: fermi_energy must be a finite number, got ${JSON.stringify(json.fermi_energy)}`,
    )
  }
  // counts left out follow the energies: n_spins decides spin labels and electrons per state
  const n_spins = typeof json.n_spins === `number` ? json.n_spins : energies.length
  const n_bands = typeof json.n_bands === `number` ? json.n_bands : energies[0].length
  const energy_unit = parse_electron_energy_unit(json.energy_unit ?? null)
  return { ...json, energies, properties, n_spins, n_bands, energy_unit }
}

// First non-zero number in a fallback chain (an explicit 0 falls through like undefined)
const first_nonzero = (...values: unknown[]): number | undefined =>
  values.find((val): val is number => typeof val === `number` && val !== 0)

// Parse Matterviz/IFermi JSON format for Fermi surface data. A declared `energy_unit` fills in
// for JSON naming none and must match one that names one. Throws on invalid input.
function parse_fermi_json(
  content: string,
  energy_unit: ElectronEnergyUnit | null,
): FermiSurfaceData | BandGridData {
  const data: unknown = JSON.parse(content)
  if (!is_plain_object(data)) throw new Error(`Unrecognized JSON format: expected an object`)
  return with_energy_unit(fermi_data_from_json(data), energy_unit, `JSON`)
}

// Data with a caller's declared energy unit (null: none) filling in for one its format left
// unnamed, e.g. the unit a BXSF/FRMSF producer is known to write. Declaring a different unit
// for data that names one throws: that would be a conversion, not a label.
export function with_energy_unit<T extends BandGridData | FermiSurfaceData>(
  data: T,
  energy_unit: ElectronEnergyUnit | null,
  source = `Band grid`,
): T {
  if (data.energy_unit && energy_unit && data.energy_unit !== energy_unit) {
    throw new Error(
      `${source} names energy unit ${data.energy_unit} but ${energy_unit} was declared for it`,
    )
  }
  return data.energy_unit || !energy_unit ? data : { ...data, energy_unit }
}

// Typed-array FermiSurfaceData (every sheet already a packed mesh; an empty surface counts)
const is_typed_fermi_surface = (data: unknown): data is FermiSurfaceData =>
  is_plain_object(data) &&
  Array.isArray(data.isosurfaces) &&
  data.isosurfaces.every(
    (iso) => is_plain_object(iso) && iso.positions instanceof Float32Array,
  )

// Typed BandGridData: every band is a flat ScalarGrid3D rather than a nested JSON grid
const is_typed_band_grid = (data: unknown): data is BandGridData =>
  is_plain_object(data) &&
  Array.isArray(data.energies) &&
  data.energies.length > 0 &&
  data.energies.every(
    (bands) =>
      Array.isArray(bands) &&
      bands.every((band) => is_plain_object(band) && band.values instanceof Float64Array),
  )

// Typed data states its unit, null included: a missing one would leave labels to guess
function with_stated_unit<T extends { energy_unit: unknown }>(data: T, prop: string): T {
  if (!(`energy_unit` in data)) {
    throw new Error(`${prop} needs an energy_unit (one of eV, Ry, Ha, or null when unknown)`)
  }
  parse_electron_energy_unit(data.energy_unit)
  return data
}

// Bring a `fermi_data` prop into the typed-array form the renderer consumes. Typed data passes
// through untouched (identity preserved); the JSON mesh form (`vertices`/`faces`/`normals`
// rows as IFermi's `as_dict()` and the Python package's `FermiSurfaceWidget(fermi_data=...)` emit,
// which can only travel as JSON) is packed into typed arrays. Throws on anything else.
export function normalize_fermi_surface(
  data: FermiSurfaceData | FermiSurfaceJson | Record<string, unknown>,
): FermiSurfaceData {
  if (is_typed_fermi_surface(data)) return with_stated_unit(data, `fermi_data`)
  const parsed = fermi_data_from_json(data)
  if (!(`isosurfaces` in parsed)) {
    throw new Error(`fermi_data holds a band grid, pass it as band_data instead`)
  }
  return parsed
}

// Same for a `band_data` prop: flat Float64Array grids pass through, nested JSON
// [spin][band][kx][ky][kz] energies are flattened and shape-checked against k_grid
export function normalize_band_grid(
  data: BandGridData | BandGridJson | Record<string, unknown>,
): BandGridData {
  return is_typed_band_grid(data)
    ? with_stated_unit(data, `band_data`)
    : band_grid_from_json(data, `band_data`)
}

// Route an already-parsed JSON object to the matching Fermi surface / band grid shape
function fermi_data_from_json(data: Record<string, unknown>): FermiSurfaceData | BandGridData {
  // Check if it's already in our FermiSurfaceData format with full validation
  if (Array.isArray(data.isosurfaces)) {
    if (is_valid_fermi_surface_json(data)) return fermi_surface_from_json(data)
    throw new Error(
      `Invalid FermiSurfaceData JSON: isosurfaces array present but missing required fields`,
    )
  }

  // Check if it's IFermi format (isosurfaces is an object keyed by spin)
  if (data[`@class`] === `FermiSurface` && is_plain_object(data.isosurfaces)) {
    return parse_ifermi_surface(data)
  }

  // Check if it's BandGridData (raw grid data)
  if (data.energies && data.k_grid && data.k_lattice) {
    return band_grid_from_json(data, `BandGridData JSON`)
  }

  // Try to extract from nested structure (e.g. IFermi output)
  if (data.fermi_surface) {
    if (!is_valid_fermi_surface_json(data.fermi_surface)) {
      throw new Error(
        `Invalid nested 'fermi_surface' JSON: expected isosurfaces array, 3x3 k_lattice, numeric fermi_energy, reciprocal_cell, and metadata`,
      )
    }
    return fermi_surface_from_json(data.fermi_surface)
  }

  const band_structure = [data.band_structure, data.bands].find(
    (cand): cand is Record<string, unknown> & { energies: unknown[] } =>
      is_plain_object(cand) && Array.isArray(cand.energies),
  )
  if (band_structure) {
    const first_spin = band_structure.energies[0]
    return band_grid_from_json(
      {
        energies: band_structure.energies,
        band_indices: band_structure.band_indices,
        k_grid: band_structure.k_grid ?? band_structure.kgrid,
        k_lattice: band_structure.k_lattice ?? band_structure.reciprocal_lattice,
        fermi_energy: band_structure.fermi_energy ?? band_structure.efermi ?? 0,
        energy_unit: band_structure.energy_unit,
        n_bands:
          first_nonzero(
            band_structure.n_bands,
            band_structure.nbands,
            Array.isArray(first_spin) ? first_spin.length : undefined,
          ) ?? 0,
        n_spins:
          first_nonzero(
            band_structure.n_spins,
            band_structure.nspins,
            band_structure.energies.length,
          ) ?? 1,
      },
      `band_structure JSON`,
    )
  }

  // Check for pymatgen BandStructure format (k-path, not k-grid)
  // These files cannot be used for Fermi surface visualization directly
  const bs_class = is_plain_object(data.bs) ? data.bs[`@class`] : undefined
  if (bs_class === `BandStructure` || data[`@class`] === `BandStructure`) {
    throw new Error(
      `This is a pymatgen BandStructure file (band data along k-path). ` +
        `Fermi surface visualization requires a uniform 3D k-grid of eigenvalues. ` +
        `Use IFermi or a BXSF/FRMSF file instead.`,
    )
  }

  throw new Error(`Unrecognized JSON format: missing required fields for Fermi surface data`)
}

// IFermi Isosurface.as_dict(): `properties` holds one value per face, scalar or vector
// (e.g. Fermi velocity)
interface IFermiIsosurface {
  vertices: number[][]
  faces: number[][]
  band_idx: number
  properties?: (number | number[])[] | null
}

// IFermi keys isosurfaces by spin (str(Spin.up) = "1", str(Spin.down) = "-1"); the band lives
// in each surface's band_idx
const IFERMI_SPIN_KEYS = new Map<string, SpinChannel>([
  [`1`, `up`],
  [`-1`, `down`],
])

// Face values (vectors by magnitude) averaged onto each face's vertices for vertex colouring
function ifermi_vertex_properties(
  { properties, faces, vertices }: IFermiIsosurface,
  label: string,
): number[] | undefined {
  if (properties == null) return undefined
  if (properties.length !== faces.length) {
    throw new Error(
      `${label}: properties must hold one value per face (${faces.length}), got ${properties.length}`,
    )
  }
  const sums = new Float64Array(vertices.length)
  const counts = new Uint32Array(vertices.length)
  for (const [face_idx, face] of faces.entries()) {
    const raw = properties[face_idx]
    const value = Array.isArray(raw) ? Math.hypot(...raw) : raw
    if (!Number.isFinite(value)) {
      throw new TypeError(
        `${label}: face ${face_idx} has non-numeric property ${JSON.stringify(raw)}`,
      )
    }
    for (const vert_idx of face) {
      sums[vert_idx] += value
      counts[vert_idx]++
    }
  }
  // NaN marks a vertex no face touches: it has no value
  return Array.from(sums, (sum, vert_idx) => (counts[vert_idx] ? sum / counts[vert_idx] : NaN))
}

// Parse IFermi's JSON output format
function parse_ifermi_surface(data: Record<string, unknown>): FermiSurfaceData {
  const isosurfaces_obj = data.isosurfaces as Record<string, IFermiIsosurface[]>
  const reciprocal_space = data.reciprocal_space as
    | { reciprocal_lattice?: number[][]; '@class'?: string }
    | undefined

  // No identity default: a made-up 1 Å⁻¹ cube would misplace the zone, tiling and slices
  const k_lattice = reciprocal_space?.reciprocal_lattice
  if (!math.is_finite_matrix3x3(k_lattice)) {
    throw new Error(
      `IFermi JSON needs a finite 3x3 'reciprocal_space.reciprocal_lattice', got ${JSON.stringify(k_lattice)}`,
    )
  }

  const isosurfaces: FermiIsosurface[] = []
  const band_indices = new Set<number>()

  for (const [spin_key, iso_list] of Object.entries(isosurfaces_obj)) {
    const spin = IFERMI_SPIN_KEYS.get(spin_key)
    if (!spin)
      throw new Error(`IFermi isosurfaces must be keyed by spin "1"/"-1", got "${spin_key}"`)
    for (const [iso_idx, ifermi_iso] of iso_list.entries()) {
      const label = `IFermi ${spin} surface ${iso_idx}`
      const { band_idx } = ifermi_iso
      if (!Number.isInteger(band_idx) || band_idx < 0) {
        throw new Error(`${label}: band_idx must be a non-negative integer, got ${band_idx}`)
      }
      band_indices.add(band_idx)
      const properties = ifermi_vertex_properties(ifermi_iso, label)
      isosurfaces.push(isosurface_from_json({ ...ifermi_iso, properties }, band_idx, spin))
    }
  }

  return {
    isosurfaces,
    k_lattice,
    fermi_energy: 0, // IFermi surfaces are typically relative to Fermi level
    energy_unit: `eV`, // IFermi works on pymatgen band structures, in eV
    // IFermi's ReciprocalCell is the Γ-centred parallelepiped, its WignerSeitzCell the zone
    reciprocal_cell:
      reciprocal_space?.[`@class`] === `ReciprocalCell` ? `parallelepiped` : `wigner_seitz`,
    metadata: {
      n_bands: band_indices.size,
      n_surfaces: isosurfaces.length,
      source_format: `ifermi-json`,
    },
  }
}

// Ordered by content-detection priority; a recognized filename selects exactly one parser.
const FERMI_PARSERS = [
  {
    format: `BXSF`,
    parse: parse_bxsf,
    matches: (text: string) =>
      text.includes(`BEGIN_BLOCK_BANDGRID_3D`) || text.includes(`BEGIN_BANDGRID_3D`),
  },
  {
    format: `JSON`,
    parse: parse_fermi_json,
    matches: (text: string) => text.startsWith(`{`) || text.startsWith(`[`),
  },
  {
    format: `FRMSF`,
    parse: parse_frmsf,
    matches: (text: string) => {
      const tokens = text.split(/\r?\n/, 1)[0].split(/\s+/).filter(Boolean)
      return tokens.length === 3 && tokens.every((token) => /^\d+$/.test(token))
    },
  },
]

// Auto-detect file format and parse; throws an Error aggregating per-format failure reasons
// when nothing parses. `energy_unit` declares the unit of data naming none (else null).
export function parse_fermi_file(
  content: string,
  filename?: string,
  { energy_unit = null }: { energy_unit?: ElectronEnergyUnit | null } = {},
): BandGridData | FermiSurfaceData {
  const lower_name = filename?.toLowerCase().replace(/\.gz$/, ``) ?? ``
  const named_parser = FERMI_PARSERS.find(({ format }) =>
    lower_name.endsWith(`.${format.toLowerCase()}`),
  )
  const trimmed = content.trim()
  const errors: string[] = []
  for (const parser of FERMI_PARSERS) {
    if (named_parser ? parser !== named_parser : !parser.matches(trimmed)) continue
    const { format, parse } = parser
    try {
      return parse(content, energy_unit)
    } catch (error) {
      errors.push(`${format}: ${to_error(error).message}`)
      console.error(`${format} parse error:`, error)
    }
  }
  const detail = errors.length ? errors.join(`; `) : `unrecognized format`
  throw new Error(
    `Failed to parse Fermi surface file${filename ? ` '${filename}'` : ``}: ${detail}`,
  )
}
