import { is_plain_object } from 'svelte-widgets/utils'
import { untrack } from 'svelte'
import { host } from '#lib/host.ts'

// Shared visibility contract for viewer and plot controls.

export type ControlsVisibility = `always` | `hover` | `never`

// Every chart and viewer reveals its controls on hover unless told otherwise. Only the
// sequence viewers (Trajectory, NebViewer) pin theirs to `always`: their bar holds the
// play/step/scrub controls that navigate the content, not optional chrome.
export const DEFAULT_CONTROLS_MODE: ControlsVisibility = `hover`

export type ShowControlsConfig<ControlName extends string = string> = {
  mode?: ControlsVisibility
  hidden?: readonly ControlName[]
  style?: string
}

// `show_controls` of every viewer, plot, table and heatmap: true = `always`, false = `never`
// (hides the toolbar chrome; in-scene inputs like a hull's temperature slider stay), or `{ mode, hidden, style }` where `hidden` drops named controls, e.g.
// `{ mode: 'hover', hidden: ['controls'] }` keeps the fullscreen button but not the settings
// pane. `controls_open` keeps its own state but can't show the pane while controls are hidden.
export type ShowControlsProp<ControlName extends string = string> =
  | ControlsVisibility
  | ShowControlsConfig<ControlName>
  | boolean

// Normalized ShowControlsProp, passed to viewer chrome components
export type ShowControlsState = ReturnType<typeof normalize_show_controls>

export function normalize_show_controls(
  prop: ShowControlsProp | undefined,
  default_mode: ControlsVisibility = DEFAULT_CONTROLS_MODE,
) {
  const config = typeof prop === `object` && prop ? prop : undefined
  let mode = typeof prop === `string` ? prop : (config?.mode ?? default_mode)
  if (typeof prop === `boolean`) mode = prop ? `always` : `never`
  // Plain Set: never mutated, and every caller already wraps this in a $derived
  const hidden = new Set(config?.hidden)
  return {
    mode,
    style: config?.style,
    visible: (name: string) => mode !== `never` && !hidden.has(name),
    // CSS class for visibility mode
    class: mode === `never` ? `` : `${mode}-visible`,
  }
}

// Whether a viewer or plot shows its fullscreen toggle: visible under show_controls and
// possible in the embedding app (host.fullscreen)
export const shows_fullscreen_toggle = (config: ShowControlsState): boolean =>
  host.fullscreen && config.visible(`fullscreen`)

// `prop` with `names` added to its hidden controls, e.g. a composite hiding a child's own
// fullscreen button behind its single one. Keeps false (`never`) as is.
export function hide_controls<Name extends string>(
  prop: ShowControlsProp<Name> | undefined,
  ...names: Name[]
): ShowControlsProp<Name> {
  if (prop === false) return false
  const config: ShowControlsConfig<Name> =
    typeof prop === `object`
      ? prop
      : prop === undefined
        ? {}
        : { mode: prop === true ? `always` : prop }
  return { ...config, hidden: [...new Set([...(config.hidden ?? []), ...names])] }
}

// Settings panes own their reset baseline; SettingsSection only renders changed keys.
// Read through proxies so nested edits cannot mutate the captured baseline.
const copy_setting = (value: unknown): unknown => {
  if (value instanceof Date) return new Date(value)
  if (Array.isArray(value)) return value.map(copy_setting)
  if (value && typeof value === `object`) {
    if (!is_plain_object(value))
      throw new TypeError(`Unsupported setting object: ${value.constructor?.name}`)
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copy_setting(item)]),
    )
  }
  return value
}

const copy_settings = (
  values: object,
  keys: readonly PropertyKey[] = Object.keys(values),
): Record<string, unknown> =>
  Object.fromEntries(
    keys
      .filter((key) => Object.hasOwn(values, key))
      .map((key) => [key, copy_setting(Reflect.get(values, key))]),
  )

const settings_equal = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true
  if (left instanceof Date || right instanceof Date)
    return left instanceof Date && right instanceof Date && left.getTime() === right.getTime()
  if (!left || !right || typeof left !== `object` || typeof right !== `object`) return false
  if (Array.isArray(left) !== Array.isArray(right)) return false
  if (Array.isArray(left) && Array.isArray(right) && left.length !== right.length) return false
  if (!Array.isArray(left) && (!is_plain_object(left) || !is_plain_object(right))) return false
  const entries = Object.entries(left)
  return (
    entries.length === Object.keys(right).length &&
    entries.every(
      ([key, value]) =>
        Object.hasOwn(right, key) && settings_equal(value, Reflect.get(right, key)),
    )
  )
}

export const INITIAL_SETTINGS_LABELS = {
  reset_section: (title: string) => `Restore ${title.toLowerCase()} to initial values`,
  reset_key: (label: string) => `Restore ${label.toLowerCase()} to initial value`,
}

type RequiredKeys<Value> = {
  // The empty object is the probe: it satisfies exactly the optional keys and index
  // signatures (rewrites via Required<> mark index signatures required)
  // oxlint-disable-next-line typescript/no-generated-empty-object-type
  [Key in keyof Value]-?: Record<never, never> extends Pick<Value, Key> ? never : Key
}[keyof Value]
type SnapshotValues<Values, Reference> = {
  [Key in keyof Values]: Values[Key] | (Key extends keyof Reference ? Reference[Key] : never)
}
// A supplied reference guarantees a field only when both records require it.
type SettingsSnapshot<Values, Reference> = Reference extends `initial`
  ? Values
  : Partial<SnapshotValues<Values, Reference>> &
      Pick<SnapshotValues<Values, Reference>, RequiredKeys<Values> & RequiredKeys<Reference>>

// The reset target is explicit: capture mounted values, or compare with a supplied reference.
// A supplied reference is restricted to the fields this section exposes at capture time.
export function track_settings<
  Values extends Record<string, unknown>,
  const Reference extends `initial` | Partial<NoInfer<Values>>,
>(get_values: () => Values, reset_reference: Reference) {
  const initial = untrack(() => {
    const values = get_values()
    return reset_reference === `initial`
      ? (copy_setting(values) as Record<string, unknown>)
      : copy_settings(reset_reference, Object.keys(values))
  })
  return {
    get changed_keys() {
      const values = get_values()
      return [...new Set([...Object.keys(initial), ...Object.keys(values)])].filter(
        (key) =>
          Object.hasOwn(initial, key) !== Object.hasOwn(values, key) ||
          !settings_equal(values[key], initial[key]),
      )
    },
    // Clone only the requested fields; omitted keys remain omitted so resets can delete them.
    snapshot<Key extends keyof Values = keyof Values>(
      keys?: readonly Key[],
    ): Pick<SettingsSnapshot<Values, Reference>, Key> {
      return copy_settings(initial, keys) as Pick<SettingsSnapshot<Values, Reference>, Key>
    },
  }
}
