import type { FileInfo } from '#lib/io/types.ts'

export const glob_basename = (path: string): string => path.split(`/`).pop() ?? path

// Lower-case last dot-segment of a fixture name or path after stripping a trailing .gz
// (`pb_vf3D.frmsf.gz` -> `frmsf`); extension-less names return the whole stem
// (`Si-CHGCAR.gz` -> `si-chgcar`)
export const fixture_ext = (path: string): string =>
  glob_basename(path).replace(/\.gz$/i, ``).split(`.`).pop()?.toLowerCase() ?? ``

// FileInfo for an import.meta.glob key under #site: static/<dir> symlinks src/site/<dir>, so
// the fixture is served at the path with the /src/site prefix dropped
export const site_file_info = (path: string, extra: Partial<FileInfo> = {}): FileInfo => ({
  name: glob_basename(path),
  url: path.replace(`/src/site`, ``),
  ...extra,
})
