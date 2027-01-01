// Pure element-symbol helpers, kept free of Svelte imports so parser modules
// (which may run inside Web Workers) can import them without pulling the
// component re-exports in ./index.ts into the worker graph.
import { is_plain_object } from 'svelte-widgets/utils'
import type { Vec2 } from '#lib/math.ts'
import {
  ELEM_SYMBOLS,
  type ElementSymbol,
  type SplitLayout,
  type TileBadge,
} from '#lib/element/types.ts'

// One lookup for symbol validation and atomic numbers (H = 1).
const ATOMIC_NUMBER_BY_SYMBOL: ReadonlyMap<string, number> = new Map(
  ELEM_SYMBOLS.map((symbol, idx) => [symbol, idx + 1]),
)

export const symbol_to_atomic_number = (symbol: string): number | undefined =>
  ATOMIC_NUMBER_BY_SYMBOL.get(symbol)

export const is_elem_symbol = (symbol: string): symbol is ElementSymbol =>
  ATOMIC_NUMBER_BY_SYMBOL.has(symbol)

export const coerce_elem_symbol = (symbol: string): ElementSymbol | undefined =>
  is_elem_symbol(symbol) ? symbol : undefined

// Element symbol of one pymatgen species entry: an Element/Species dict, or the plain string
// `Trajectory(species=["Si", "O"], ...)` serializes to. Undefined for anything else (including
// a blank, null or unknown element), so the caller can reject the whole array with one message.
export const species_symbol = (species: unknown): ElementSymbol | undefined => {
  const symbol = is_plain_object(species) ? species.element : species
  return typeof symbol === `string` && is_elem_symbol(symbol) ? symbol : undefined
}

// Atomic number -> symbol (1 = H); undefined for a non-integer or out-of-table number
export const element_from_atomic_number = (atomic_number: number): ElementSymbol | undefined =>
  Number.isInteger(atomic_number) ? ELEM_SYMBOLS[atomic_number - 1] : undefined

// LAMMPS atom type -> element by atomic number (type 1 = H), the convention of ASE's
// read_lammps_dump when a file carries no element info. Wraps past the table so any integer
// type resolves to a symbol; types below 1 clamp to H rather than indexing `ELEM_SYMBOLS[-1]`
export const element_from_lammps_type = (atom_type: number): ElementSymbol =>
  ELEM_SYMBOLS[Math.max(0, atom_type - 1) % ELEM_SYMBOLS.length]

// Split layouts an ElementTile renders, by segment count; the first is the count's default.
// Sole source of which (count, layout) pairs exist, shared by ElementTile and SplitLegend.
export const SPLIT_LAYOUTS: Readonly<Record<number, readonly SplitLayout[]>> = {
  2: [`diagonal`],
  3: [`horizontal`, `vertical`],
  4: [`quadrant`, `triangular`],
}
export const MAX_SEGMENTS = Math.max(...Object.keys(SPLIT_LAYOUTS).map(Number))

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
]
// n equal full-width stripes, top first (also SplitLegend's dumbbell lanes)
export const split_stripes = (n_stripes: number): Vec2[][] =>
  Array.from({ length: n_stripes }, (_, idx) =>
    rect(0, (100 * idx) / n_stripes, 100, (100 * (idx + 1)) / n_stripes),
  )
const corners: Vec2[] = rect(0, 0, 100, 100)
// Segment outlines of every split layout as polygon corners in percent of the tile (y down),
// in segment order: ElementTile paints its segments in them, SplitLegend draws them.
// Four-corner shapes are axis-aligned rects (corner 0 top-left, corner 2 bottom-right).
export const SPLIT_SHAPES: Readonly<Record<SplitLayout, readonly Vec2[][]>> = {
  diagonal: [[corners[0], corners[1], corners[3]], corners.slice(1)],
  horizontal: split_stripes(3),
  vertical: split_stripes(3).map((shape) => shape.map(([x, y]): Vec2 => [y, x])),
  quadrant: [0, 50].flatMap((y0) => [0, 50].map((x0) => rect(x0, y0, x0 + 50, y0 + 50))),
  // tips meet in the center
  triangular: corners.map((corner, idx) => [corner, corners[(idx + 1) % 4], [50, 50]]),
}

// Lines between the segments of every split layout, as SVG paths in percent of the tile
export const SPLIT_LINES: Readonly<Record<SplitLayout, string>> = {
  diagonal: `M100 0L0 100`,
  horizontal: `M0 ${100 / 3}L100 ${100 / 3}M0 ${200 / 3}L100 ${200 / 3}`,
  vertical: `M${100 / 3} 0L${100 / 3} 100M${200 / 3} 0L${200 / 3} 100`,
  quadrant: `M50 0L50 100M0 50L100 50`,
  triangular: `M0 0L100 100M100 0L0 100`,
}

// A tile badge as { text, title, color? }: a string is its own text, title defaults to the text
export const resolve_badge = (
  badge: TileBadge | undefined,
): { text: string; title: string; color?: string } | null => {
  if (badge === undefined) return null
  const spec = typeof badge === `string` ? { text: badge } : badge
  if (typeof spec?.text !== `string` || !spec.text.trim())
    throw new Error(`Tile badge needs non-empty text, got ${JSON.stringify(badge)}`)
  return { ...spec, title: spec.title ?? spec.text }
}

export type Subshell = {
  name: string // e.g. `2p`
  shell: number // principal quantum number
  l: number
  electrons: number
  core: number // how many of the electrons are among the innermost `n_core`
}
// Subshells of an electron configuration like `1s2 2s2 2p4`, by shell. Of the `n_core` electrons
// in the core, those of the subshells a pseudopotential lists as `explicit` come last. Before
// them comes 4f, of which rare-earth files freeze all but the one they move to 5d.
export const parse_subshells = (
  configuration: string,
  n_core = 0,
  explicit: readonly string[] = [],
): Subshell[] => {
  const subshells = configuration
    .split(` `)
    .map((token): Subshell => {
      const match = /^(?<shell>\d)(?<letter>[spdf])(?<electrons>\d+)$/.exec(token)?.groups
      if (!match) throw new Error(`Invalid subshell "${token}" in "${configuration}"`)
      const { shell, letter, electrons } = match
      const name = shell + letter
      const l = `spdf`.indexOf(letter)
      return { name, shell: Number(shell), l, electrons: Number(electrons), core: 0 }
    })
    .toSorted((first, second) => first.shell - second.shell || first.l - second.l)
  const rank = ({ name, l }: Subshell) =>
    explicit.includes(name) ? 2 : Number(explicit.length > 0 && l === 3)
  let core_left = n_core
  for (const subshell of subshells.toSorted((first, second) => rank(first) - rank(second))) {
    subshell.core = Math.min(core_left, subshell.electrons)
    core_left -= subshell.core
  }
  return subshells
}
