// One row per site with its coordinates and every per-site property the parsers keep (forces,
// magmoms, charges, velocities, selective dynamics, …), shared by the trajectory data inspector
// and the structure viewer's site sidebar.
import { is_finite_number } from '#lib/utils.ts'
import type { CellVal, IndexedRows, RowData } from 'svelte-widgets/table'
import { trajectory_property_config } from '#lib/labels.ts'
import type { TrajPropertyConfig } from '#lib/labels.ts'
import type { Column } from '#lib/table/index.ts'
import type { Site } from './index.ts'
import { NumericSites } from './site.ts'

export type TableSites = readonly Site[] | NumericSites

const VEC3_AXES = [`x`, `y`, `z`] as const
const FRAC_AXES = [`a`, `b`, `c`] as const

// Units for per-atom properties the parsers emit. trajectory_property_config covers per-frame
// scalars only (force_max, energy, …), never the per-site arrays. Velocities have no fixed unit
// (Å/fs in ASE-derived files, Å/ps in LAMMPS metal dumps), so none is shown.
const SITE_PROPERTY_UNITS: Record<string, string> = {
  force: `eV/Å`,
  forces: `eV/Å`,
  magmom: `μB`,
  magmoms: `μB`,
  charge: `e`,
  charges: `e`,
  displacement: `Å`,
}

// Short symbols for vector site properties, used as column headers
const SITE_PROPERTY_SYMBOLS: Record<string, string> = { displacement: `Δ` }

// Property row keys are namespaced so a property literally named `site` or `element` cannot
// overwrite an identity column. Headers use the display label, so the prefix never reaches the
// UI or the CSV/JSON export.
export const PROP_PREFIX = `prop_`

const is_vec3_like = (value: unknown): value is (number | boolean)[] =>
  Array.isArray(value) &&
  value.length === 3 &&
  value.every((entry) => typeof entry === `number` || typeof entry === `boolean`)

const vec3_norm = (vec: readonly (number | boolean)[]): number =>
  Math.hypot(Number(vec[0]), Number(vec[1]), Number(vec[2]))

// Own keys only: a site property named `constructor` or `toString` must not read Object's
const own = <Value>(record: Record<string, Value>, key: string): Value | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

// Label and unit of a property from the config that labels the plot axes
export const property_config = (key: string): TrajPropertyConfig | undefined =>
  own(trajectory_property_config, key) ?? own(trajectory_property_config, key.toLowerCase())

// The site table (DataTable and its menus) loads on demand, not with every Structure
export const load_site_table = async () => (await import(`./SiteTable.svelte`)).default

// Shared by the site table and the trajectory inspector's other tables: virtualized plain
// tables (no heatmap) with column toggles, numbers to 6 significant digits
export const DATA_TABLE_PROPS = {
  virtual: true,
  show_column_toggle: true,
  show_controls: true,
  show_heatmap: false,
  default_num_format: `.6~g`,
  style: `text-align: left; width: 100%`,
} as const

// A docked sidebar is a flex column: its table scrolls within the height under the header
// rather than a viewport-tied cap
export const DOCKED_SCROLL_STYLE = `flex: 1; min-height: 0`

// Scalars pass through; tensors and nested objects are stringified so the cell shows the real
// value rather than [object Object]
const to_cell_value = (value: unknown): CellVal =>
  typeof value === `number` || typeof value === `string` || typeof value === `boolean`
    ? value
    : JSON.stringify(value)

// scalar: one column; vec3: three; numeric_vec3 (force, velocity) also gets its magnitude
type SitePropertyShape = `scalar` | `vec3` | `numeric_vec3`

const shape_of = (value: unknown): SitePropertyShape =>
  !is_vec3_like(value)
    ? `scalar`
    : value.every((entry) => typeof entry === `number`)
      ? `numeric_vec3`
      : `vec3`

// Enumerated from the sites rather than hardcoded, in first-seen order: parsers keep growing
// the set of per-site entries they retain
export const site_property_specs = (sites: TableSites): [string, SitePropertyShape][] => {
  // Packed snapshots have the same columns on every row (including NaN entries).
  if (sites instanceof NumericSites) {
    const first = sites.get(0)
    return first ? site_property_specs([first]) : []
  }
  const specs = new Map<string, SitePropertyShape>()
  for (const { properties } of sites) {
    if (!properties) continue
    for (const key in properties) {
      if (specs.has(key) || !Object.hasOwn(properties, key)) continue
      const value = properties[key]
      if (value != null) specs.set(key, shape_of(value))
    }
  }
  return [...specs]
}

// Worth a table beside the 3D view: a site property with numbers in it (predicted forces,
// magnetic moments, charges, velocities). Flags like selective_dynamics or text tags alone are not.
export const has_site_data = (sites: readonly Site[] | undefined): boolean =>
  (sites ?? []).some(({ properties }) =>
    Object.values(properties ?? {}).some(
      (value) => is_finite_number(value) || shape_of(value) === `numeric_vec3`,
    ),
  )

// Column for one property, label and unit from the config that labels plot axes, else
// SITE_PROPERTY_UNITS. `axis` splits a vec3 into one column per axis, `norm` is its magnitude.
export const property_column = (prop_name: string, axis?: string): Column => {
  const config = property_config(prop_name)
  // a symbol heads the columns (displacement: |Δr|, Δx), the description spells the name out
  const symbol = own(SITE_PROPERTY_SYMBOLS, prop_name)
  const label =
    axis === `norm`
      ? `|${symbol ? `${symbol}r` : prop_name}|`
      : axis
        ? `${symbol ?? `${prop_name} `}${axis}`
        : (config?.label ?? prop_name)
  const unit = own(SITE_PROPERTY_UNITS, prop_name) ?? config?.unit
  const part = axis === `norm` ? `Magnitude of ` : axis ? `${axis} component of ` : ``
  return {
    id: `${PROP_PREFIX}${prop_name}${axis ? `_${axis}` : ``}`,
    label: unit ? `${label} (${unit})` : label,
    description: `${part}site property ${prop_name}${unit ? ` in ${unit}` : ``}`,
    // lengths get fixed decimals like the Cartesian columns, so sub-1e-4 Å noise reads as 0
    format: unit === `Å` ? `.4~f` : undefined,
  }
}

// Descriptions show as header tooltips
export const site_columns = (specs: [string, SitePropertyShape][]): Column[] => [
  {
    id: `site`,
    label: `Site`,
    format: `d`,
    color_scale: null,
    pin: `left`,
    description: `Site index (1-based)`,
  },
  {
    id: `element`,
    label: `Element`,
    color_scale: null,
    description: `Element(s) on the site, slash-separated for a disordered site`,
  },
  // Fractional coordinates start hidden (the column toggle shows them) so the per-site
  // properties come right after the Cartesian ones in a narrow sidebar
  ...FRAC_AXES.map((axis) => ({
    id: `frac_${axis}`,
    label: `${axis}<sub>frac</sub>`,
    format: `.4~f`,
    visible: false,
    description: `Fractional coordinate along lattice vector ${axis} (unitless)`,
  })),
  ...VEC3_AXES.map((axis) => ({
    id: `cart_${axis}`,
    label: `${axis} (Å)`,
    format: `.4~f`,
    description: `Cartesian ${axis} coordinate in Å`,
  })),
  ...specs.flatMap(([key, shape]) =>
    shape === `scalar`
      ? [property_column(key)]
      : [...VEC3_AXES, ...(shape === `numeric_vec3` ? [`norm`] : [])].map((axis) =>
          property_column(key, axis),
        ),
  ),
]

// Keep source ids across frames. The table reads just its viewport on playback
// and can still evaluate the full dataset for sorting, search, coloring or export.
export const site_rows = (
  sites: TableSites,
  specs: [string, SitePropertyShape][],
  ids: readonly number[],
): IndexedRows<RowData> => ({
  ids,
  row_at(site_idx) {
    const site = sites instanceof NumericSites ? sites.get(site_idx) : sites[site_idx]
    if (!site) throw new RangeError(`Missing site at index ${site_idx}`)
    const { species, abc, xyz, properties } = site
    const row: RowData = {
      site: ids[site_idx],
      element: species.map(({ element }) => element).join(`/`),
      frac_a: abc[0],
      frac_b: abc[1],
      frac_c: abc[2],
      cart_x: xyz[0],
      cart_y: xyz[1],
      cart_z: xyz[2],
    }
    for (const [key, shape] of specs) {
      const value = properties?.[key]
      if (value == null) continue
      if (shape === `scalar`) row[`${PROP_PREFIX}${key}`] = to_cell_value(value)
      // a site whose value does not match the column's vec3 shape leaves its cells empty
      // (rendered "n/a") instead of silently misaligning components
      else if (is_vec3_like(value)) {
        VEC3_AXES.forEach((axis, axis_idx) => {
          row[`${PROP_PREFIX}${key}_${axis}`] = value[axis_idx]
        })
        if (shape === `numeric_vec3`) row[`${PROP_PREFIX}${key}_norm`] = vec3_norm(value)
      }
    }
    return row
  },
})
