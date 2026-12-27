// Which orbital or projector of each pseudopotential to compare, and with which atom
import { element_core } from '#lib/element/core.ts'
import { coerce_elem_symbol, parse_subshells } from '#lib/element/helpers.ts'
import type { PseudopotentialView } from './index.ts'
import type { Pseudopotential, RadialChannel } from './parse.ts'

// The orbitals, or the projectors in their view. Labels of those repeat when a potential has
// several per angular momentum, so they are numbered: `p #2`. Ones that only differ in j stay
// apart by their label.
export const channels_of = (
  data: Pseudopotential,
  view: PseudopotentialView,
): RadialChannel[] => {
  if (view !== `projectors`) return data.orbitals
  const counts: Record<string, number> = {}
  return data.projectors.map((projector) => {
    const total_j = / j=.*/.exec(projector.label)?.[0] ?? ``
    const name = `${`spdf`[projector.l] ?? `l=${projector.l}`}${total_j}`
    counts[name] = (counts[name] ?? 0) + 1
    return { ...projector, label: `${name} #${counts[name]}` }
  })
}

const without_j = (label: string) => label.replace(/ j=\d+\/2/, ``)
// Subshell like `3p` of an orbital, of which PAW files may name only the l. Then it is the
// atom's outermost of that l, if it has any.
export const subshell_of = (
  { label, l }: Pick<RadialChannel, `label` | `l`>,
  configuration: string,
) => {
  const name = without_j(label).toLowerCase()
  if (name !== `l=${l}`) return name
  return parse_subshells(configuration).findLast((subshell) => subshell.l === l)?.name ?? name
}

// All that can be compared, by label with their l, the one `wanted` or else the one most
// potentials have, and the potentials with their own version of it.
export function match_channels<Entry extends { data: Pseudopotential }>(
  entries: Entry[],
  view: PseudopotentialView,
  wanted: string,
) {
  const candidates = entries.map(({ data }) => ({
    element: data.element,
    channels: channels_of(data, view),
  }))
  type Candidate = (typeof candidates)[number]
  // Potentials with spin-orbit coupling split `3P` into `3P j=1/2` and `3P j=3/2`, both of
  // which compare with a plain `3P`
  const all = candidates.flatMap(({ channels }) => channels)
  const split = new Set(
    all.flatMap(({ label }) => (label === without_j(label) ? [] : [without_j(label)])),
  )
  const options = new Map(
    all.flatMap(({ label, l }) => (split.has(label) ? [] : [[label, l]])),
  )
  // Other elements fill other shells and PAW files may name only the angular momentum, so those
  // show their outermost orbital of the same l
  const match = ({ element, channels }: Candidate, name: string) => {
    const l = options.get(name)
    const same_l = channels.filter((candidate) => candidate.l === l)
    const owners = candidates.filter((other) =>
      other.channels.some(({ label }) => label === name),
    )
    const comparable =
      name === `l=${l}` ||
      same_l.some(({ label }) => label === `l=${l}`) ||
      owners.every((owner) => owner.element !== element)
    return (
      channels.find(({ label }) => label === name) ??
      channels.find(({ label }) => without_j(label) === without_j(name)) ??
      (comparable ? same_l.at(-1) : undefined)
    )
  }
  const labels = [...options.keys()]
  // prefers those that are not a mere sphere
  const score = (label: string) =>
    2 * candidates.filter((candidate) => match(candidate, label)).length +
    (options.get(label) ? 1 : 0)
  const selected =
    labels.find((label) => label === wanted) ??
    labels.find((label) => wanted && without_j(label) === without_j(wanted)) ??
    labels.toSorted((first, second) => score(second) - score(first))[0] ??
    ``
  return {
    options,
    selected,
    panes: entries.map((entry, idx) => ({
      ...entry,
      shown: match(candidates[idx], selected),
    })),
  }
}

// The all-electron atom a potential stands for: undefined for unknown elements. Files with
// fractional charges, like VASP's pseudo-hydrogens, replace no whole electron.
export const atom_of = ({ element, z_valence }: Pseudopotential) => {
  const symbol = coerce_elem_symbol(element)
  const atom = symbol && element_core.get(symbol)
  return atom && { ...atom, n_core: Math.max(0, Math.floor(atom.number - z_valence)) }
}
