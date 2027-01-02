// Reactive bridge helpers for the MatterViz anywidget. This `.svelte.ts` module
// uses runes ($state/$effect) to make widget props two-way reactive: Python trait
// changes drive the mounted Svelte view (ipywidgets link()/observe()/assignment),
// and component interaction state (selected sites, current step, ...) writes back
// to Python so user actions can drive linked widgets.
//
// Why not @anywidget/svelte: it targets one purpose-built widget with a `bindings`
// prop that binds every trait two-way. We adapt ~20 existing matterviz components,
// each with its own prop API / $bindables, via explicit per-widget contracts:
// drive-generic, writeback-opt-in, plus derived/composed props,
// throttling and click event_ids. Wrapping @anywidget/svelte would mostly
// reimplement it, so we use AFM's model API (on/get/set/save_changes) directly.

import type { AnyModel } from 'anywidget/types'
import { prop_store } from '../../src/elements/prop-store.svelte.ts'

// Read a trait, mapping null to undefined so unset values are simply omitted from the
// component props.
export const get_prop = (model: AnyModel, key: string): unknown => model.get(key) ?? undefined

// Structural equality good enough for JSON-able trait values. Used to skip no-op
// reads/writes and thereby break Python<->JS echo loops. null and undefined are
// treated as equal so an unset trait doesn't trigger a spurious writeback.
// JSON.stringify is key-order-sensitive, but trait payloads are built with stable
// key order by the bridge.
const equal = (val_a: unknown, val_b: unknown): boolean => {
  const norm_a = val_a ?? null
  const norm_b = val_b ?? null
  if (norm_a === norm_b) return true
  if (norm_a === null || norm_b === null) return false
  if (typeof norm_a !== `object` || typeof norm_b !== `object`) return false
  return JSON.stringify(norm_a) === JSON.stringify(norm_b)
}

// Next monotonic event id for a click-style trait (read from the trait's own
// current `event_id`, so it survives re-mounts of the same widget model). Lets
// repeated identical clicks become distinct trait values -- traitlets/Backbone
// skip equal reassignments, so without this a repeat click of the same point
// would not notify Python.
export const next_event_id = (model: AnyModel, key: string): number => {
  const prev = get_prop(model, key) as { event_id?: number } | undefined
  return (prev?.event_id ?? 0) + 1
}

// Set a trait and flush it to Python, but only when the value actually changed
// (guards against echo loops when the same value just arrived from Python).
export const set_model = (model: AnyModel, key: string, value: unknown = null): void => {
  if (equal(get_prop(model, key), value)) return
  model.set(key, value)
  model.save_changes()
}

export interface Throttled<Args extends unknown[]> {
  (...args: Args): void
  // Cancel a pending trailing call (e.g. on widget cleanup) so it can't fire
  // after unmount.
  cancel: () => void
}

// Trailing-edge throttle for high-frequency writebacks (e.g. pointer hover) so
// they don't flood the Jupyter comm channel.
export const throttle = <Args extends unknown[]>(
  callback: (...args: Args) => void,
  milliseconds: number,
): Throttled<Args> => {
  let last = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let queued: Args | null = null
  const clear = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    queued = null
  }
  const invoke = (args: Args): void => {
    last = Date.now()
    callback(...args)
  }
  const throttled = ((...args: Args): void => {
    const elapsed = Date.now() - last
    if (elapsed >= milliseconds) {
      clear() // drop any stale trailing call so it can't fire after this fresher one
      invoke(args)
      return
    }
    queued = args
    timer ??= setTimeout(() => {
      timer = null
      const pending = queued
      queued = null
      if (pending) invoke(pending)
    }, milliseconds - elapsed)
  }) as Throttled<Args>
  throttled.cancel = clear
  return throttled
}

// One reactive component prop, described uniformly so the engine can handle plain
// driven keys and props composed from several traits the same way:
//   - prop:    the component prop name
//   - deps:    model traits to listen on; a `change:<dep>` recomputes this prop
//   - compute: derive the value from the model; undefined => use the component's own
//              fallback (the prop is omitted at mount / deleted on clear)
//   - writeback: also push prop -> trait via set_model ($bindable the component mutates)
//   - fallback:  seed/revert value for a writeback prop whose trait is absent/None
//                (null would crash components that expect [], 0, ...)
//   - targets:   per dep, where its value goes, for build/widget-model-schema.json: the
//                component prop path (prop, then nested keys) it reaches unchanged, or the
//                JSON kinds a compute that transforms it accepts (an output: its own trait's).
//                Deps without one (read by another prop that has one) are left out of the schema
//   - to_model:  makes a writeback prop an output: its trait gets to_model(value), e.g. a compact
//                summary of a computed result, whenever that changes
//   - model_default: the default a wrapper gives the prop's trait where None would not mean
//                unset (see nullable_prop), the schema's `default`
//   - load:      imports what compute reads (a data preprocessor), awaited before mount
export type DrivenProp = {
  prop: string
  deps: readonly string[]
  compute: (model: AnyModel) => unknown
  writeback?: boolean
  fallback?: unknown
  targets?: Readonly<Record<string, ModelKeyTarget>>
  to_model?: (value: unknown) => unknown
  model_default?: unknown
  load?: () => Promise<unknown>
  // Stored on every trait event even when equal, so the component sees an update it can tell
  // from its own write (highlights it would clear for a new structure sent without them)
  refresh?: boolean
}

// JSON kinds of a model value. enum lists the allowed strings when every string the prop
// accepts is a literal (e.g. camera_projection: perspective | orthographic), enum_keys the
// properties of its object form taking those same strings, or a list, with their kinds
// (color_scale's `scheme`: the bare name is short for it). integer (with its minimum) replaces
// number for index and count keys, see integer_keys in model-schema.ts. default is a DrivenProp's
// model_default
export type ModelKind =
  | `string`
  | `number`
  | `integer`
  | `boolean`
  | `object`
  | `array`
  | `null`
export type ModelKeySchema = {
  type: readonly ModelKind[]
  enum?: readonly string[]
  enum_keys?: Readonly<Record<string, readonly ModelKind[]>>
  minimum?: number
  default?: unknown
}
export type ModelKeyTarget = readonly string[] | ModelKeySchema

// Plain driven key (trait name == component prop name).
export const drive_prop = (key: string): DrivenProp => ({
  prop: key,
  deps: [key],
  compute: (model) => get_prop(model, key),
  targets: { [key]: [key] },
})

// Trait/prop names are listed as whitespace-separated words
export const words = (list: string): string[] => list.trim().split(/\s+/)
export const drive_props = (keys: string): DrivenProp[] => words(keys).map(drive_prop)

// Like drive_prop, but a trait set to None reaches the component as null instead of its
// default, for object props where null means off (e.g. color_bar=None hides the bar). {} keeps
// the component's defaults, so that is the trait's default
export const nullable_prop = (key: string): DrivenProp => ({
  prop: key,
  deps: [key],
  compute: (model): unknown => model.get(key),
  targets: { [key]: [key] },
  model_default: {},
})

// Prop composed from several traits; recomputed whenever any dep changes.
export const derived_prop = (
  prop: string,
  deps: readonly string[],
  compute: (model: AnyModel) => unknown,
  targets?: Readonly<Record<string, ModelKeyTarget>>,
  load?: DrivenProp['load'],
): DrivenProp => ({ prop, deps, compute, targets, load })

// Two-way prop: driven from Python AND written back on component mutation. fallback
// seeds/reverts the value when the trait is absent/None.
export const writeback_prop = (prop: string, fallback?: unknown): DrivenProp => ({
  ...drive_prop(prop),
  writeback: true,
  fallback,
})

// Data props the components read but never mutate in place, so they stay unproxied: a deep
// proxy over a 30k-site structure put every read behind proxy traps and mounted the
// Structure widget 10x slower
export const DATA_PROPS = new Set(
  words(`structure structures series surfaces entries patterns x_items y_items values phonons
    band_structs doses fermi_data band_data bz_data trajectory volumetric_data volume_provider paths tile_plots
    reference target cohp wulff_data pseudopotentials`),
)

export interface ReactiveWidget {
  // Reactive props object to pass straight into Svelte's mount().
  props: Record<string, unknown>
  // Unregister model listeners and stop writeback effects (call on cleanup).
  dispose: () => void
}

// Build a reactive $state props object from a list of DrivenProps plus static
// `extra` props (callbacks etc. that aren't synced). Python -> JS: a `change:<dep>`
// recomputes every prop that depends on it. JS -> Python: each writeback prop is
// pushed back via set_model (deduped to avoid echo loops).
export function reactive_widget(
  model: AnyModel,
  driven: readonly DrivenProp[],
  extra: Record<string, unknown> = {},
  // Receives a trait change that fails to compute (else it throws into the model's emitter)
  on_error: (error: unknown) => void = (error) => {
    throw error
  },
): ReactiveWidget {
  // Compute a prop's value, falling back to its writeback default (else undefined).
  const value_of = (spec: DrivenProp): unknown => {
    const value = spec.compute(model)
    if (value !== undefined) return value
    return spec.writeback ? (spec.fallback ?? null) : undefined
  }

  // DATA_PROPS stay unproxied and keep their key while undefined (no widget binds one with a
  // fallback), whose setter lets a component write data it loads itself (a data_url
  // structure) back unproxied
  const { props, store, get } = prop_store(
    [...driven.map(({ prop }) => prop), ...Object.keys(extra)],
    (key) => !DATA_PROPS.has(key),
    (key) => DATA_PROPS.has(key),
  )
  // Writeback props are always seeded (their fallback, never undefined) so the two-way
  // binding is established
  for (const [key, value] of Object.entries(extra)) store(key, value)
  for (const spec of driven) store(spec.prop, value_of(spec))

  // Re-apply one prop after a relevant trait changed. Data props compare by identity (their
  // change event means a new payload; stringifying a 30k-site structure took 12 ms)
  const apply = (spec: DrivenProp): void => {
    const [value, prev] = [value_of(spec), get(spec.prop)]
    const is_same = () => (DATA_PROPS.has(spec.prop) ? prev === value : equal(prev, value))
    // drive-only trait cleared (None): store drops the key so the component falls back
    if (value === undefined || spec.refresh || !is_same()) store(spec.prop, value)
  }

  // Map each trait to the props that depend on it (a trait may feed several props,
  // a prop may have several deps), so one listener per trait recomputes them all.
  const specs_by_dep = new Map<string, DrivenProp[]>()
  for (const spec of driven) {
    for (const dep of spec.deps)
      specs_by_dep.set(dep, [...(specs_by_dep.get(dep) ?? []), spec])
  }

  const unsubs: (() => void)[] = []

  // Python -> JS
  for (const [dep, specs] of specs_by_dep) {
    const handler = (): void => {
      try {
        specs.forEach(apply)
      } catch (error) {
        on_error(error)
      }
    }
    model.on(`change:${dep}`, handler)
    unsubs.push(() => model.off(`change:${dep}`, handler))
  }

  // JS -> Python (one $effect per writeback prop so each tracks only its own key)
  const stop_writebacks = $effect.root(() => {
    for (const spec of driven.filter((driven_spec) => driven_spec.writeback)) {
      $effect(() => {
        const value = $state.snapshot(props[spec.prop])
        // An output's summary goes to Python whenever it differs (set_model skips equal ones).
        // Others write only genuine component mutations: skip values still matching the
        // model-derived value (the mount seed/fallback, or a Python clear/drive
        // echo), so an absent/None trait doesn't save_changes() before interaction.
        if (spec.to_model) set_model(model, spec.prop, spec.to_model(value))
        else if (!equal(value, value_of(spec))) set_model(model, spec.prop, value)
      })
    }
  })
  unsubs.push(stop_writebacks)

  return { props, dispose: () => unsubs.forEach((callback) => callback()) }
}
