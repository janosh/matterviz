import {
  AIMS_GEOMETRY_REGEX,
  HDF5_EXT_REGEX,
  STRUCT_KEYWORDS_REGEX,
  STRUCT_KEYWORDS_STRICT_REGEX,
  STRUCTURE_EXTENSIONS_REGEX,
  TRAJ_EXTENSIONS_REGEX,
  TRAJ_KEYWORDS_REGEX,
  VASP_FILES_REGEX,
  VASP_TRAJECTORY_REGEX,
  VASPRUN_REGEX,
  XYZ_EXTXYZ_REGEX,
} from '#lib/constants.ts'
import { strip_compression_extensions } from '#lib/io/decompress.ts'

// A LAMMPS data file always declares its atom count in the header and holds an `Atoms`
// section; used to tell a real .data file from the many other things called `*.data`
// Horizontal whitespace only, never `\s`: under /m the `^` retries at every line start and
// `\s*` then swallows the whole remaining run of newlines before failing on `\d`, which is
// quadratic. These run on the raw text of any dropped file whose extension is unrecognised, so
// a file of blank lines was a denial of service - 80 kB of them took 826 ms, 1 MB minutes.
export const is_lammps_data_content = (content: string): boolean =>
  /^[ \t]*\d+[ \t]+atoms[ \t\r]*(?:#.*)?$/im.test(content) && /^[ \t]*Atoms\b/im.test(content)

export const is_lammps_dump_content = (content: string): boolean =>
  /^[ \t]*ITEM:[ \t]*TIMESTEP/im.test(content)

// Filename-only detection lives apart from the parsers so lightweight callers
// (desktop recents, file pickers) do not load YAML, structure math, and element
// data just to choose an icon.
export function is_structure_file(filename: string): boolean {
  const name = strip_compression_extensions(filename)

  if (
    TRAJ_EXTENSIONS_REGEX.test(name) ||
    HDF5_EXT_REGEX.test(name) ||
    VASP_TRAJECTORY_REGEX.test(name) ||
    VASPRUN_REGEX.test(name)
  ) {
    return false
  }
  if (
    STRUCTURE_EXTENSIONS_REGEX.test(name) ||
    /\.magres\.json$/i.test(name) ||
    VASP_FILES_REGEX.test(name) ||
    AIMS_GEOMETRY_REGEX.test(name)
  ) {
    return true
  }
  if (XYZ_EXTXYZ_REGEX.test(name)) return !TRAJ_KEYWORDS_REGEX.test(name)
  if (/\.(?:yaml|yml|xml)$/i.test(name) && STRUCT_KEYWORDS_REGEX.test(name)) return true
  return (
    /\.json$/i.test(name) &&
    STRUCT_KEYWORDS_STRICT_REGEX.test(name) &&
    !TRAJ_KEYWORDS_REGEX.test(name)
  )
}
