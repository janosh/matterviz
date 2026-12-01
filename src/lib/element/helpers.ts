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

// Set-backed O(1) element-symbol guard shared by all parsers
const ELEM_SYMBOL_SET: ReadonlySet<string> = new Set(ELEM_SYMBOLS)

export const is_elem_symbol = (symbol: string): symbol is ElementSymbol =>
  ELEM_SYMBOL_SET.has(symbol)

export const coerce_elem_symbol = (symbol: string): ElementSymbol | undefined =>
  is_elem_symbol(symbol) ? symbol : undefined

// Element symbol of one pymatgen species entry: an Element/Species dict, or the plain string
// `Trajectory(species=["Si", "O"], ...)` serializes to. Undefined for anything else (including
// a blank, null or unknown element), so the caller can reject the whole array with one message.
export const species_symbol = (species: unknown): ElementSymbol | undefined => {
  const symbol = is_plain_object(species) ? species.element : species
  return typeof symbol === `string` && is_elem_symbol(symbol) ? symbol : undefined
}

// Symbol -> atomic number (H = 1); undefined for unknown symbols
const ATOMIC_NUMBER_BY_SYMBOL: ReadonlyMap<string, number> = new Map(
  ELEM_SYMBOLS.map((symbol, idx) => [symbol, idx + 1]),
)
export const symbol_to_atomic_number = (symbol: string): number | undefined =>
  ATOMIC_NUMBER_BY_SYMBOL.get(symbol)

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
