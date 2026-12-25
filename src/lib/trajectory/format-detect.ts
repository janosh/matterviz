// Format detection for trajectory files
import {
  ext_regex,
  filename_token_regex,
  HDF5_EXT_REGEX,
  MD_SIM_EXCLUDE_REGEX,
  TRAJ_EXTENSIONS_REGEX,
  TRAJ_FALLBACK_EXTENSIONS_REGEX,
  TRAJ_KEYWORDS_REGEX,
  VASP_TRAJECTORY_REGEX,
  VASPRUN_REGEX,
  XYZ_EXTENSIONS,
  XYZ_EXTXYZ_REGEX,
} from '#lib/constants.ts'
import {
  detect_compression_format,
  is_browser_decompressible_format,
  strip_compression_extensions,
} from '#lib/io/decompress.ts'
import {
  has_ase_traj_magic,
  has_hdf5_magic,
  is_binary,
  magic_head,
} from '#lib/io/is-binary.ts'
import { is_lammps_data_content } from '#lib/structure/format-detect.ts'
import { parse_leading_num } from '#lib/utils.ts'
import { has_multiple_xyz_frames, starts_with_xyz_frame } from './helpers.ts'

export const is_trajectory_filename = (filename: string): boolean => {
  const base_name = strip_compression_extensions(filename)

  if (XYZ_EXTXYZ_REGEX.test(base_name)) return TRAJ_KEYWORDS_REGEX.test(base_name)
  if (
    TRAJ_EXTENSIONS_REGEX.test(base_name) ||
    VASP_TRAJECTORY_REGEX.test(base_name) ||
    VASPRUN_REGEX.test(base_name)
  ) {
    return true
  }
  if (MD_SIM_EXCLUDE_REGEX.test(base_name)) return false
  if (HDF5_EXT_REGEX.test(base_name)) {
    return /vaspout/i.test(base_name) || TRAJ_KEYWORDS_REGEX.test(base_name)
  }
  return TRAJ_KEYWORDS_REGEX.test(base_name) && TRAJ_FALLBACK_EXTENSIONS_REGEX.test(base_name)
}

// Extensions that explicitly identify a format — when present, format detection trusts
// the extension instead of sniffing content
// oxfmt-ignore
export const KNOWN_FORMAT_EXT_REGEX = ext_regex([
  ...XYZ_EXTENSIONS, `traj`, `h5`, `hdf5`, `lammpstrj`, `json`, `cif`, `poscar`, `vasp`, `yaml`,
  `yml`, `xml`, `csv`,
])
const INDEXABLE_EXT_REGEX = ext_regex([...XYZ_EXTENSIONS, `traj`, `lammpstrj`])
// XDATCAR / OUTCAR as a token of the file's own name (XDATCAR_nvt, nvt.XDATCAR, XDATCAR.1,
// relax.outcar): the same names is_trajectory_filename accepts
const XDATCAR_NAME_REGEX = filename_token_regex([`xdatcar`])
const OUTCAR_NAME_REGEX = filename_token_regex([`outcar`])

// Classify the filename hint for a format whose extensions match ext_regex:
// true = filename matches, false = filename names a different known format,
// null = no usable hint (missing filename or unrecognized extension, e.g. the UUID
// basenames of blob: object URLs) — callers should fall back to content detection
function ext_hint(filename: string | undefined, format_regex: RegExp): boolean | null {
  if (!filename) return null
  const base = strip_compression_extensions(filename)
  if (format_regex.test(base)) return true
  return KNOWN_FORMAT_EXT_REGEX.test(base) ? false : null
}

// ext_hint for a basename pattern (XDATCAR*, *OUTCAR*), which a known extension overrules
const name_hint = (filename: string | undefined, name_regex: RegExp): boolean | null =>
  ext_hint(filename, KNOWN_FORMAT_EXT_REGEX) ? false : ext_hint(filename, name_regex)

export const xyz_ext_hint = (filename: string | undefined): boolean | null =>
  ext_hint(filename, XYZ_EXTXYZ_REGEX)

// Large-file frame indexing covers binary ASE .traj and text XYZ/EXTXYZ, LAMMPS dumps and
// XDATCAR; which text format it is gets detected from the content once loaded.
export const indexed_trajectory_format = (filename: string): `ase` | `text` =>
  /\.traj$/i.test(strip_compression_extensions(filename)) ? `ase` : `text`

export const is_indexable_trajectory_filename = (filename: string): boolean => {
  const base = strip_compression_extensions(filename)
  return INDEXABLE_EXT_REGEX.test(base) || name_hint(base, XDATCAR_NAME_REGEX) === true
}

// Unified format detection. Each pattern trusts a matching file extension when present
// but falls back to content/magic-byte detection when the filename gives no hint
// (e.g. blob: object URLs, extensionless API endpoints).
export const FORMAT_PATTERNS = {
  ase: (data: unknown, filename?: string) => {
    if (ext_hint(filename, /\.traj$/i) === false || !(data instanceof ArrayBuffer)) {
      return false
    }
    return has_ase_traj_magic(magic_head(data))
  },

  hdf5: (data: unknown, filename?: string) => {
    if (ext_hint(filename, HDF5_EXT_REGEX) === false || !(data instanceof ArrayBuffer)) {
      return false
    }
    return has_hdf5_magic(magic_head(data))
  },

  // Only the header lines are split: a whole-file split would scan every coordinate line
  // of a multi-hundred-MB MD run just to read five lines.
  vasp: (data: string, filename?: string) => {
    if (name_hint(filename, XDATCAR_NAME_REGEX)) return true
    // frame markers of VASP 5.3+ and of older builds; a blank-line separated XDATCAR reads
    // exactly like a POSCAR, so only its name tells it apart
    if (!data.includes(`Direct configuration=`) && !data.includes(`Konfig=`)) return false
    // 9 lines from the title: a 1-ion, 1-frame XDATCAR (see index_xdatcar_frames). The header
    // starts at the first non-blank line, or the line before it when the title is blank
    const lines = data.split(/\r?\n/, 64)
    const first = lines.findIndex((line) => line.trim())
    const header_at = (start: number): boolean =>
      start >= 0 &&
      lines.length >= start + 9 &&
      !Number.isNaN(parse_leading_num(lines[start + 1])) &&
      lines.slice(start + 2, start + 5).every((line) => line.trim().split(/\s+/).length === 3)
    return header_at(first) || header_at(first - 1)
  },

  // <modeling> is vasprun.xml's root element; any other .xml (phonopy, XRDML) lacks it, so a
  // renamed run still sniffs as one while a foreign .xml does not
  vasprun: (data: string, filename?: string) => {
    if (ext_hint(filename, VASPRUN_REGEX)) return true
    if (ext_hint(filename, /\.xml$/i) === false) return false
    return data.slice(0, 4096).includes(`<modeling>`)
  },

  // OUTCARs open with the `vasp.6.4.2 ...` build banner; the position table proves the run
  // got as far as one ionic step, without which there is nothing to show
  outcar: (data: string, filename?: string) =>
    name_hint(filename, OUTCAR_NAME_REGEX) ??
    (/^\s*vasp\.\d/.test(data.slice(0, 256)) &&
      data.includes(`POSITION`) &&
      data.includes(`TOTAL-FORCE`)),

  lammpstrj: (data: string, filename?: string) => {
    if (ext_hint(filename, /\.lammpstrj$/i) === false) return false
    return data.includes(`ITEM: TIMESTEP`) && data.includes(`ITEM: ATOMS`)
  },
} as const

// Whether `marker` occurs at least twice, without counting every frame of a long run
const occurs_twice = (content: string, marker: string): boolean => {
  const first = content.indexOf(marker)
  return first !== -1 && content.includes(marker, first + marker.length)
}

// Check if file is a trajectory (supports both filename-only and content-based detection)
export function is_trajectory_file(filename: string, content?: string): boolean {
  if (content === undefined) return is_trajectory_filename(filename)
  const base_name = strip_compression_extensions(filename)

  // Several LAMMPS dump or XDATCAR frames make a trajectory whatever the file is called
  // (md.dump, Si_run): the structure parsers would keep the first frame and drop the rest
  if (
    occurs_twice(content, `ITEM: TIMESTEP`) ||
    occurs_twice(content, `Direct configuration=`) ||
    occurs_twice(content, `Konfig=`)
  )
    return true

  // An XYZ-named file is a trajectory iff it holds several frames; a name that gives no hint
  // (blob: URLs, extensionless endpoints) may still be recognized by its frames
  const xyz_hint = xyz_ext_hint(base_name)
  if (xyz_hint !== false) {
    if (has_multiple_xyz_frames(content)) return true
    if (xyz_hint) return false
  }

  // `.data` is a fallback trajectory extension but also the LAMMPS structure extension,
  // and md.data/nvt.data/nve.data are among the most common LAMMPS names — so a real
  // data file must not be claimed here just because its name carries a trajectory keyword
  if (/\.data$/i.test(base_name) && is_lammps_data_content(content)) return false
  return is_trajectory_filename(filename)
}

// One frame of a format open_trajectory reads (XYZ, XDATCAR, LAMMPS dump). The file viewer opens
// it as a structure; the trajectory viewer reads it as the run it would be with more frames.
// XDATCAR and dumps go by their header sniffers, not a bare marker (a CIF comment quoting
// `Direct configuration=`); a hint-less XYZ frame must open the text. Sniffs a 64 KB head.
export function is_single_frame_trajectory(filename: string, content: string): boolean {
  const head = content.slice(0, 65_536)
  if (FORMAT_PATTERNS.vasp(head, filename) || FORMAT_PATTERNS.lammpstrj(head, filename))
    return true
  const xyz_hint = xyz_ext_hint(filename)
  return xyz_hint === true || (xyz_hint === null && starts_with_xyz_frame(head))
}

export function get_unsupported_format_message(
  filename: string,
  content: string,
): string | null {
  const base_name = strip_compression_extensions(filename)
  const compression = detect_compression_format(filename)
  if (compression && !is_browser_decompressible_format(compression)) {
    return `${compression.toUpperCase()} decompression is not supported in the browser\nPlease decompress the file first`
  }

  const formats = [
    { extensions: [`.nc`, `.netcdf`], name: `NetCDF`, tool: `MDAnalysis` },
    { extensions: [`.dcd`], name: `DCD`, tool: `MDAnalysis` },
  ]

  for (const { extensions, name, tool } of formats) {
    if (extensions.some((ext) => base_name.endsWith(ext))) {
      return `${name} format not supported\nConvert with ${tool} first`
    }
  }

  return is_binary(content)
    ? `Binary format not supported${filename ? `: ${filename}` : ``}`
    : null
}
