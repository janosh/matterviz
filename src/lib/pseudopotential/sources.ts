import { element_core } from '#lib/element/core.ts'
import { coerce_elem_symbol } from '#lib/element/helpers.ts'
import type { PseudopotentialEntry, PseudopotentialTests } from './index.ts'
import { parse_upf, type Pseudopotential, upf_header } from './parse.ts'
import { parse_potcar, potcar_header, split_potcar } from './potcar.ts'

// A pseudopotential found in a file. Folders hold hundreds, so each is parsed on first `read`.
export interface PseudopotentialSource {
  label: string
  id?: string // kept on pins, e.g. to name them in a link
  element: string
  wfc_cutoff?: number // suggested plane-wave cutoff in Ry, known without a full `read`
  tests?: PseudopotentialTests
  text?: string // tells files of the same name apart
  read: () => Pseudopotential
}

// Pseudopotentials in a UPF or POTCAR file: none for other files, several for a POTCAR of a
// compound
export function find_pseudopotentials(
  text: string,
  filename: string,
): PseudopotentialSource[] {
  const once = (parse: () => Pseudopotential) => {
    let parsed: Pseudopotential | undefined
    return () => (parsed ??= parse())
  }
  if (/<(?:UPF|PP_HEADER|(?:qe_pp:)?pseudo)\b/.test(text)) {
    return [{ label: filename, ...upf_header(text), text, read: once(() => parse_upf(text)) }]
  }
  return split_potcar(text).map((dataset) => ({
    ...potcar_header(dataset),
    text: dataset,
    read: once(() => parse_potcar(dataset)),
  }))
}

// All pseudopotentials in `files`, parsed. Other files are errors, unlike in a dropped folder.
export function read_pseudopotentials(
  files: { filename: string; text: string }[],
): PseudopotentialEntry[] {
  const found = files.flatMap(({ filename, text }) => {
    const sources = find_pseudopotentials(text, filename)
    if (sources.length > 0) return sources
    throw new Error(`${filename} is no UPF or POTCAR pseudopotential`)
  })
  return Array.from(number_copies(found).values(), ({ label, text, read }) => ({
    label,
    text,
    data: read(),
  }))
}

// The reverse: an already parsed one as an entry of file lists
export const source_of = ({
  data,
  ...entry
}: PseudopotentialEntry): PseudopotentialSource => ({
  ...entry,
  element: data.element,
  read: () => data,
})

// === File lists ===

// `O standard`, but not `O PAW_PBE O_s 07Sep2000`
export const title_of = ({
  element,
  label,
}: Pick<PseudopotentialSource, `element` | `label`>) =>
  new RegExp(`(?<![a-z])${element}(?![a-z])`, `i`).test(label) ? label : `${element} ${label}`

export const by_title = (sources: PseudopotentialSource[]) =>
  new Map(sources.map((source) => [title_of(source), source]))

// `found` by title, numbering other files of a name in `known`, but not the same one found again
export function number_copies(
  found: PseudopotentialSource[],
  known = new Map<string, PseudopotentialSource>(),
): Map<string, PseudopotentialSource> {
  const numbered = new Map<string, PseudopotentialSource>()
  for (const source of found) {
    let named = source
    for (let copy = 2; ; copy++) {
      const other = numbered.get(title_of(named)) ?? known.get(title_of(named))
      // entries without a text always read the same data
      if (!other || (other.text ?? other.read()) === (source.text ?? source.read())) break
      named = { ...source, label: `${source.label} (${copy})` }
    }
    numbered.set(title_of(named), named)
  }
  return numbered
}

// `Iron (Fe)`, the heading of an element's files
export const group_of = (element: string) => {
  const symbol = coerce_elem_symbol(element)
  const atom = symbol && element_core.get(symbol)
  return atom ? `${atom.name} (${element})` : element
}

// `Fe` finds iron, but no `PAW_PBE Al 2Feb2008`. Names count too, except those that merely start
// with a symbol: `Co` finds cobalt, but no copper, and `C` no `PAW_PBE Ca`
const words_of = (text: string) => text.toLowerCase().split(/[^a-z\d]+/)
const OTHER_SPELLINGS: Record<string, string> = { al: `aluminum`, cs: `caesium` }
export const matches_search = (
  { label, group }: { label: string; group: string },
  search: string,
) =>
  words_of(search).every((start) => {
    const is_symbol = coerce_elem_symbol(start.charAt(0).toUpperCase() + start.slice(1))
    return words_of(`${label} ${group}`)
      .flatMap((word) => [word, OTHER_SPELLINGS[word] ?? word])
      .some((word) => (is_symbol ? word === start : word.startsWith(start)))
  })
