import { is_finite_number } from '#lib/utils.ts'
import { is_plain_object } from 'svelte-widgets/utils'
import { type DefaultSettings, SETTINGS_CONFIG, validate_setting_value } from '../settings.ts'
import { storage_get, storage_remove, storage_set } from 'svelte-widgets/browser'

export const STRUCTURE_VIEW_STATE_VERSION = 1 as const
export const STRUCTURE_VIEW_STATE_STORAGE_KEY = `matterviz:structure-view:v1`

type StructureSettings = DefaultSettings[`structure`] & { atom_color_property_key?: string }
type StructureSettingKey = keyof StructureSettings

// A resized pane: the width it was dragged to and the height its scrolling content was
// capped at (a pane is otherwise as tall as its content)
export type StructurePaneSize = { width?: number; height?: number }

export type StructureViewState = {
  version: typeof STRUCTURE_VIEW_STATE_VERSION
  settings: {
    color_scheme: DefaultSettings[`color_scheme`]
    background_color?: DefaultSettings[`background_color`]
    background_opacity: DefaultSettings[`background_opacity`]
    structure: Partial<StructureSettings>
  }
  viewer: {
    supercell_scaling: string
    cell_type: `original` | `conventional` | `primitive`
    multi_view: boolean
    controls_pane_size?: StructurePaneSize
  }
}

type StructureViewStateSource = {
  scene_props?: object
  color_scheme?: unknown
  background_color?: unknown
  background_opacity?: unknown
  show_image_atoms?: unknown
  image_atom_completion?: unknown
  keep_molecules_whole?: unknown
  atom_color_config?: object
  supercell_scaling?: unknown
  cell_type?: unknown
  multi_view?: unknown
  controls_pane_size?: unknown
}

type StructureViewStateParseResult =
  | { state: StructureViewState; error?: never }
  | { state?: never; error: string }

const object_value = (source: object | undefined, key: PropertyKey): unknown =>
  source && Reflect.has(source, key) ? Reflect.get(source, key) : undefined

const in_range = (value: unknown, min: number, max: number): value is number =>
  is_finite_number(value) && value >= min && value <= max

const normalize_pane_size = (value: unknown): StructurePaneSize | undefined => {
  if (!is_plain_object(value)) return undefined
  const width = in_range(value.width, 200, 10000) ? value.width : undefined
  const height = in_range(value.height, 100, 10000) ? value.height : undefined
  return width || height ? { width, height } : undefined
}

const normalize_supercell_scaling = (value: unknown): string => {
  if (typeof value !== `string` || !/^\d+(?:x\d+x\d+)?$/.test(value)) return `1x1x1`
  return value.split(`x`).every((factor) => Number(factor) > 0) ? value : `1x1x1`
}

const normalize_cell_type = (value: unknown): `original` | `conventional` | `primitive` =>
  value === `conventional` || value === `primitive` ? value : `original`

const structure_setting_source = (
  key: StructureSettingKey,
  source: StructureViewStateSource,
): unknown => {
  const own_props = [`show_image_atoms`, `image_atom_completion`, `keep_molecules_whole`]
  if (own_props.includes(key)) return object_value(source, key)
  // atom_color_scale persists AtomColorConfig.color_scale, the other atom_color_* keys the
  // field named by their suffix (mode, scale_type, property_key)
  if (key === `atom_color_scale`) return object_value(source.atom_color_config, `color_scale`)
  if (key.startsWith(`atom_color_`))
    return object_value(source.atom_color_config, key.slice(`atom_color_`.length))
  return object_value(source.scene_props, key)
}

const normalize_structure_settings = (
  setting_value: (key: StructureSettingKey) => unknown,
): Partial<StructureSettings> => {
  const settings: Partial<StructureSettings> = {}
  const property_key = setting_value(`atom_color_property_key`)
  if (typeof property_key === `string` && property_key)
    settings.atom_color_property_key = property_key
  for (const [key, setting] of Object.entries(SETTINGS_CONFIG.structure)) {
    // Vector keys belong to one structure; restoring them can suppress vector discovery.
    if (key === `vector_configs`) continue
    const value = setting_value(key as StructureSettingKey)
    // Omission keeps the atom-count default instead of saving it as an explicit choice.
    if (key === `show_cell_vectors` && typeof value !== `boolean`) continue
    Reflect.set(settings, key, validate_setting_value<unknown>(value, setting))
  }
  return settings
}

// Normalize flat live props and nested stored records into the same persisted shape.
const build_view_state = (
  settings: Record<string, unknown>,
  viewer: Record<string, unknown>,
  structure_setting: (key: StructureSettingKey) => unknown,
): StructureViewState => {
  const controls_pane_size = normalize_pane_size(viewer.controls_pane_size)
  const background_color =
    settings.background_color === undefined
      ? undefined
      : validate_setting_value(settings.background_color, SETTINGS_CONFIG.background_color)
  return {
    version: STRUCTURE_VIEW_STATE_VERSION,
    settings: {
      color_scheme: validate_setting_value(
        settings.color_scheme,
        SETTINGS_CONFIG.color_scheme,
      ),
      background_color,
      background_opacity: validate_setting_value(
        settings.background_opacity,
        SETTINGS_CONFIG.background_opacity,
      ),
      structure: normalize_structure_settings(structure_setting),
    },
    viewer: {
      supercell_scaling: normalize_supercell_scaling(viewer.supercell_scaling),
      cell_type: normalize_cell_type(viewer.cell_type),
      multi_view: viewer.multi_view === true,
      ...(controls_pane_size && { controls_pane_size }),
    },
  }
}

export const create_structure_view_state = (
  source: StructureViewStateSource = {},
): StructureViewState =>
  build_view_state(source, source, (key) => structure_setting_source(key, source))

const normalize_structure_view_state = (
  value: StructureViewState | Record<string, unknown>,
): StructureViewState => {
  const settings = is_plain_object(value.settings) ? value.settings : {}
  const structure = is_plain_object(settings.structure) ? settings.structure : {}
  return build_view_state(
    settings,
    is_plain_object(value.viewer) ? value.viewer : {},
    (key) => structure[key],
  )
}

export const deserialize_structure_view_state = (
  json: string,
): StructureViewStateParseResult => {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return { error: `Invalid JSON` }
  }
  if (!is_plain_object(parsed)) return { error: `View state must be a JSON object` }
  if (parsed.version !== STRUCTURE_VIEW_STATE_VERSION) {
    return {
      error: `Unsupported view-state version ${String(parsed.version)}; expected ${STRUCTURE_VIEW_STATE_VERSION}`,
    }
  }
  return { state: normalize_structure_view_state(parsed) }
}

export const serialize_structure_view_state = (state: StructureViewState): string => {
  if (state.version !== STRUCTURE_VIEW_STATE_VERSION) {
    throw new Error(`Cannot serialize structure view state version ${String(state.version)}`)
  }
  return JSON.stringify(normalize_structure_view_state(state), null, 2)
}

// Storage is untrusted browser input (and best-effort: the svelte-widgets helpers swallow
// disabled/full stores), so a failure never breaks the viewer.
export const clear_structure_view_state = (): void =>
  storage_remove(STRUCTURE_VIEW_STATE_STORAGE_KEY)

export const load_structure_view_state = (): StructureViewState | null => {
  const stored = storage_get(STRUCTURE_VIEW_STATE_STORAGE_KEY)
  if (stored === null) return null
  const { state } = deserialize_structure_view_state(stored)
  if (!state) clear_structure_view_state() // purge what we could not read back
  return state ?? null
}

export const save_structure_view_state = (state: StructureViewState): void => {
  const serialized = serialize_structure_view_state(state)
  // Storing a state identical to the defaults would pin today's defaults for good, so drop it.
  if (serialized === DEFAULT_VIEW_STATE_JSON) clear_structure_view_state()
  else storage_set(STRUCTURE_VIEW_STATE_STORAGE_KEY, serialized)
}

export const DEFAULT_STRUCTURE_VIEW_STATE = create_structure_view_state()

// every save compares against this, so serialize the defaults once rather than per keystroke
const DEFAULT_VIEW_STATE_JSON = serialize_structure_view_state(DEFAULT_STRUCTURE_VIEW_STATE)
