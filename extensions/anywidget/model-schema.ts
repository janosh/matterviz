// Types every widget model key against the props of the component it drives, read with the
// TypeScript 7 checker (tsrs) from the svelte-package declarations in dist/ (what the bundle
// mounts), for build/widget-model-schema.json
import { createFileSystemLayer } from 'tsrs/fs'
import {
  API,
  ElementFlags,
  flattenDiagnosticMessage,
  IndexKind,
  ModuleKind,
  ModuleResolutionKind,
  ScriptTarget,
  SymbolFlags,
  TypeFlags,
  type Checker,
  type Type,
} from 'tsrs/sync'
import type { ModelKeySchema, ModelKeyTarget, ModelKind } from './reactive.svelte.ts'

const kind_order: readonly ModelKind[] = [
  `string`,
  `number`,
  `integer`,
  `boolean`,
  `object`,
  `array`,
  `null`,
]

type Kinds = { kinds: Set<ModelKind>; literals: Set<string>; open_string: boolean }

// JSON kinds of a TS type: undefined (unset) and functions/snippets (can't cross the JSON
// bridge) drop out, any/unknown allow every kind, enum keeps the string literals when no
// plain string is accepted
const type_kinds = (checker: Checker, type: Type, acc: Kinds): Kinds => {
  const { flags } = type
  if (type.isUnionType()) {
    for (const member of type.getTypes()) type_kinds(checker, member, acc)
  } else if (flags & (TypeFlags.Any | TypeFlags.Unknown)) {
    for (const kind of kind_order) acc.kinds.add(kind)
    acc.open_string = true
  } else if (flags & TypeFlags.TypeParameter) {
    const constraint = checker.getBaseConstraintOfType(type)
    type_kinds(checker, constraint ?? checker.getUnknownType(), acc)
  } else if (flags & TypeFlags.Null) acc.kinds.add(`null`)
  else if (type.isStringLiteralType()) {
    acc.kinds.add(`string`)
    acc.literals.add(type.value)
  } else if (flags & TypeFlags.StringLike) {
    acc.kinds.add(`string`)
    acc.open_string = true
  } else if (flags & (TypeFlags.NumberLike | TypeFlags.BigIntLike)) acc.kinds.add(`number`)
  else if (flags & TypeFlags.BooleanLike) acc.kinds.add(`boolean`)
  else if (flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.NonPrimitive)) {
    const kind = object_kind(checker, type)
    if (kind) acc.kinds.add(kind)
  } else if (!(flags & (TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Never))) {
    throw new Error(`no JSON kind for type ${checker.typeToString(type)}`)
  }
  return acc
}

// array for arrays, tuples and typed arrays (numeric index + length), undefined for functions
const object_kind = (checker: Checker, type: Type): ModelKind | undefined => {
  if (checker.isArrayLikeType(type)) return `array`
  const numeric_index = checker.getIndexInfoOfType(type, IndexKind.Number)
  if (numeric_index && type.getProperty(`length`)) return `array`
  const is_function = type.getCallSignatures().length > 0 && type.getProperties().length === 0
  return is_function ? undefined : `object`
}

// The types and the members of the unions among them, each once
const union_members = (types: readonly Type[]): Type[] => [
  ...new Set(types.flatMap((type) => (type.isUnionType() ? type.getTypes() : [type]))),
]

// What a prop's TS type says Python should convert to it: objects of any structure library or
// phase entries. A structure has `sites`, a crystal (periodic) also a `lattice`, and next to
// other object forms (a list, a record of labels) the prop takes several. Read off the shape:
// the checker names no alias of a union or intersection
const input_format = (checker: Checker, types: readonly Type[]): InputFormat | undefined => {
  const members = union_members(types).filter(
    ({ flags }) => flags & (TypeFlags.Object | TypeFlags.Intersection),
  )
  const elements = members.map(
    (type) => checker.getIndexInfoOfType(type, IndexKind.Number)?.valueType,
  )
  if (elements.some((type) => type?.getSymbol()?.name === `PhaseData`)) return `phase_entries`
  const structures = members.filter((type) => type.getProperty(`sites`))
  if (!structures.length) return undefined
  const one = structures.every((type) => type.getProperty(`lattice`)) ? `crystal` : `structure`
  return structures.length < members.length ? `${one}s` : one
}

// Schema of a value any of `types` accepts (one type per object member a prop path ran through)
const schema_of = (
  checker: Checker,
  types: readonly Type[],
  where: string,
): ModelKeySchema => {
  const acc: Kinds = { kinds: new Set(), literals: new Set(), open_string: false }
  for (const type of types) type_kinds(checker, type, acc)
  const { kinds, literals, open_string } = acc
  if (!kinds.size) {
    const type_names = types.map((type) => checker.typeToString(type)).join(` | `)
    throw new Error(`${where} (${type_names}) takes no JSON`)
  }
  const kind_list = kind_order.filter((kind) => kinds.has(kind))
  if (open_string || !literals.size) return { type: kind_list }
  return { type: kind_list, enum: [...literals].toSorted() }
}

// What an option may hold, for the Python wrappers to reject what a component would ignore:
// `kinds` of JSON values, `type` names an object's entry in OptionTypes, `values` are the words
// a string may be, `lengths` those of a list, `items` is the rule of a list's items or a
// record's values. {} is anything
export type OptionRule = {
  kinds?: readonly ModelKind[]
  type?: string
  values?: readonly string[]
  lengths?: readonly number[]
  items?: OptionRule
}
// An object's keys with their rules and, unless it may be empty, the keys it can't do without:
// one list per member of a union (a fill region needs `lower` and `upper`, or `polygon`)
export type OptionType = {
  keys: Record<string, OptionRule>
  required?: readonly (readonly string[])[]
}
// By name: the path an object type was first found at
export type OptionTypes = Record<string, OptionType>

// Whether a type holds more than functions, null and undefined
const takes_json = (type: Type): boolean =>
  union_members([type]).some(
    (member) =>
      !(member.flags & (TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Never)) &&
      !member.getCallSignatures().length,
  )
const is_string = (type: Type): boolean =>
  (type.flags & TypeFlags.StringLike) !== 0 ||
  (type.isIntersectionType() && type.getTypes().some(is_string)) // `string & {}`
// JSON can't hold an object with required methods (a DOM node, Date or Map)
const has_methods = (checker: Checker, type: Type): boolean =>
  checker
    .getPropertiesOfType(type)
    .some((symbol) => checker.getTypeOfSymbol(symbol).getCallSignatures().length)
// of a tuple without optional or rest elements
const fixed_length = (type: Type): number | undefined => {
  if (!type.isTupleType()) return undefined
  const { elementFlags, fixedLength } = type.getTarget()
  return elementFlags.every((flag) => flag === ElementFlags.Required) ? fixedLength : undefined
}

// A reader of option rules adding the object types it meets to `option_types`
const option_rules = (checker: Checker, option_types: OptionTypes) => {
  const names = new Map<string, string>() // by the ids of an object's union members
  // of a list or record: other indexed keys are the `data-*` and symbols of HTML attributes
  const item_of = (type: Type): Type | undefined =>
    [IndexKind.Number, IndexKind.String]
      .map((index) => checker.getIndexInfoOfType(type, index)?.valueType)
      .find(Boolean)
  // around: the lists and records holding these types
  const rule_of = (types: readonly Type[], path: string, around: Type[] = []): OptionRule => {
    const [objects, holders, lists, words]: [Type[], Type[], Type[], string[]] = [
      [],
      [],
      [],
      [],
    ]
    const kinds = new Set<ModelKind>()
    let [any_string, has_record] = [false, false]
    for (const type of union_members(types)) {
      if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) return {}
      if (type.isStringLiteralType()) words.push(type.value)
      else if (is_string(type)) any_string = true
      else if (type.flags & TypeFlags.NumberLike) kinds.add(`number`)
      else if (type.flags & TypeFlags.BooleanLike) kinds.add(`boolean`)
      else if (type.flags & TypeFlags.NonPrimitive) kinds.add(`object`)
      else if (type.flags & (TypeFlags.Object | TypeFlags.Intersection)) {
        const kind = type.getCallSignatures().length ? undefined : object_kind(checker, type)
        if (!kind) continue
        if (kind === `array`) lists.push(type)
        const is_holder = item_of(type) !== undefined
        if (!is_holder && kind === `object` && has_methods(checker, type)) continue
        kinds.add(kind)
        ;(is_holder ? holders : objects).push(type)
        has_record ||= kind === `object` && is_holder
      }
    }
    if (words.length || any_string) kinds.add(`string`)
    // a dict may be either, so neither's rule holds
    if (has_record && objects.length) return {}
    const inner = holders.filter((type) => !around.includes(type))
    const lengths = [...new Set(lists.map(fixed_length))].filter(
      (length) => length !== undefined,
    )
    const item_types = inner.flatMap((holder) => item_of(holder) ?? [])
    const items = item_types.length
      ? rule_of(item_types, `${path}[]`, [...around, ...inner])
      : {}
    // plain numbers are data, which may be long and is checked where it is converted
    const has_data = lists.length && !lengths.length && items.kinds?.join(`,`) === `number`
    const type = object_name(objects, path)
    return {
      ...(kinds.size && { kinds: kind_order.filter((kind) => kinds.has(kind)) }),
      ...(type && { type }),
      ...(words.length && !any_string && { values: words.toSorted() }),
      ...(lengths.length && lists.every(fixed_length) && { lengths }),
      ...(Object.keys(items).length && !has_data && { items }),
    }
  }
  const is_required = (object: Type, key: string): boolean => {
    const symbol = checker.getPropertyOfType(object, key)
    if (!symbol || symbol.flags & SymbolFlags.Optional) return false
    const type = checker.getTypeOfSymbol(symbol)
    const { Undefined, Any, Unknown } = TypeFlags
    return (
      takes_json(type) &&
      !union_members([type]).some(({ flags }) => flags & (Undefined | Any | Unknown))
    )
  }
  // undefined for objects without keys JSON can hold
  const object_name = (objects: readonly Type[], path: string): string | undefined => {
    const fields = new Map<string, Type[]>()
    for (const object of objects) {
      for (const symbol of checker.getPropertiesOfType(object)) {
        const [key, type] = [symbol.name, checker.getTypeOfSymbol(symbol)]
        if (/^(?:aria-|bind:)/.test(key) || !takes_json(type)) continue
        fields.set(key, [...(fields.get(key) ?? []), type])
      }
    }
    if (!fields.size) return undefined
    const id = JSON.stringify(objects.map((type) => String(type.id)).toSorted())
    const known = names.get(id)
    if (known) return known
    names.set(id, path) // before its fields, which may hold the type again
    const sorted_keys = [...fields.keys()].toSorted()
    const needs = objects.map((object) =>
      sorted_keys.filter((key) => is_required(object, key)),
    )
    // without repeats and lists holding all of another
    const required = needs.filter(
      (own, idx) =>
        !needs.some(
          (other, other_idx) =>
            other.every((key) => own.includes(key)) &&
            (other.length < own.length || other_idx < idx),
        ),
    )
    const keys: Record<string, OptionRule> = {}
    option_types[path] = { keys, ...(required[0].length && { required }) }
    for (const key of sorted_keys) keys[key] = rule_of(fields.get(key) ?? [], `${path}.${key}`)
    return path
  }
  return rule_of
}

// What a value must be to suit every target: kinds and enum intersected
const intersect = (schemas: ModelKeySchema[], where: string): ModelKeySchema => {
  const [first, ...rest] = schemas
  let type = first.type
  let values = first.enum
  for (const schema of rest) {
    type = type.filter((kind) => schema.type.includes(kind))
    if (schema.enum)
      values = values ? values.filter((val) => schema.enum?.includes(val)) : schema.enum
  }
  if (!type.length || values?.length === 0) {
    throw new Error(`${where} has no JSON kind all its targets accept`)
  }
  return values && type.includes(`string`) ? { type, enum: values } : { type }
}

// Model keys holding an index or a count, with their least valid value (max_* = 0 shows all).
// TS types them `number`, so the schema marks them integers for the Python traits. Another key
// named like an index or count fails the build until listed here
const integer_keys = new Map(
  Object.entries({
    active_image_idx: 0,
    current_step_idx: 0,
    hovered_site_idx: 0,
    selected_idx: 0,
    selected_series_idx: 0,
    shape_idx: 0,
    iterations: 0,
    max_children: 0,
    max_depth: 0,
    max_links: 0,
    max_size: 3,
    depth: 1,
    metric_labels: 1,
    value_labels: 1,
    n_bins: 1,
    n_frames: 1,
    n_points: 1,
    n_samples: 1,
  }),
)

const with_integer = (key: string, schema: ModelKeySchema, where: string): ModelKeySchema => {
  const minimum = integer_keys.get(key)
  const takes_number = schema.type.includes(`number`)
  if (minimum === undefined) {
    if (takes_number && /_idx$|^n_[a-z]/.test(key)) {
      throw new Error(`${where} names an index or count: list it in integer_keys`)
    }
    return schema
  }
  if (!takes_number) throw new Error(`${where} is in integer_keys but takes no number`)
  const type = schema.type.map((kind) => (kind === `number` ? `integer` : kind))
  return { ...schema, type, minimum }
}

// A model key in build/widget-model-schema.json. output marks a trait only the frontend writes
// (a computed result, the hovered point): read-only in a wrapper. format names the Python
// conversion of the key's values (_FORMAT_TRAITS in extensions/python's _generate.py)
export type WidgetKeySchema = ModelKeySchema & {
  output?: true
  format?: InputFormat
  options?: Omit<OptionRule, `values`>
}
type InputFormat = `structure` | `structures` | `crystal` | `crystals` | `phase_entries`

// A widget in build/widget-model-schema.json: its docstring if it has one, its data keys in
// positional order, and each model key's schema
export type WidgetModelSchema = {
  doc?: string
  data_keys: readonly string[]
  keys: Record<string, WidgetKeySchema>
}

// widget_type -> WidgetModelSchema. components maps widget_type to its path under types_dir
// (src/elements/components.ts), targets is the bundle's WIDGET_MODEL_TARGETS, model_keys its
// WIDGET_MODEL_KEYS and meta its WIDGET_MODEL_META. Throws listing every key without a target,
// stale prop path, type with no JSON kind and data key, default or output that names no model
// key
export function widget_model_schema(
  types_dir: string,
  components: Readonly<Record<string, string>>,
  targets: Readonly<Record<string, Readonly<Record<string, readonly ModelKeyTarget[]>>>>,
  model_keys: Readonly<Record<string, readonly string[]>>,
  meta: Readonly<
    Record<
      string,
      {
        doc?: string
        data_keys: readonly string[]
        defaults: Readonly<Record<string, unknown>>
        outputs: readonly string[]
      }
    >
  >,
): { schema: Record<string, WidgetModelSchema>; option_types: OptionTypes } {
  const virtual_file = `${types_dir}/__widget_model_schema.ts`
  const props_aliases = Object.entries(components).map(
    ([widget_type, path]) =>
      `import type C_${widget_type} from './${path}.svelte'
export type ${widget_type} = ComponentProps<typeof C_${widget_type}>`,
  )
  const source = `import type { ComponentProps } from 'svelte'\n${props_aliases.join(`\n`)}`
  // the tsrs process (and every type handle) lives until this function returns
  using api = new API()
  const [program] = api.createSnapshot({
    fileSystem: createFileSystemLayer([[virtual_file, source]]),
    createPrograms: [
      {
        rootFiles: [virtual_file],
        compilerOptions: {
          strict: true,
          target: ScriptTarget.ESNext,
          module: ModuleKind.ESNext,
          moduleResolution: ModuleResolutionKind.Bundler,
          lib: [`lib.esnext.d.ts`, `lib.dom.d.ts`, `lib.dom.iterable.d.ts`],
          types: [],
          skipLibCheck: true,
          noEmit: true,
          allowArbitraryExtensions: true, // Foo.d.svelte.ts declares Foo.svelte
        },
      },
    ],
  }).operation.createdPrograms
  // global diagnostics catch a bad lib or option, which tsrs reports only there
  const diagnostics = [
    ...program.getGlobalDiagnostics(),
    ...program.getSemanticDiagnostics(virtual_file),
  ]
  if (diagnostics.length) {
    const messages = diagnostics.map((diag) => flattenDiagnosticMessage(diag, `\n`))
    throw new Error(`can't read component props: ${messages.join(`; `)}`)
  }
  const { checker } = program.getProject()
  const module_symbol = checker.getSymbolOfSourceFile(virtual_file)
  if (!module_symbol) throw new Error(`can't read component props: no module ${virtual_file}`)
  const props_types = new Map(
    checker
      .getExportsOfModule(module_symbol)
      .map((symbol) => [symbol.name, checker.getDeclaredTypeOfSymbol(symbol)]),
  )

  // Types at a prop path: the prop, then a key of its object members at each step (one type
  // per member that has the key)
  const types_at = (widget_type: string, path: readonly string[]): Type[] => {
    const props_type = props_types.get(widget_type)
    if (!props_type) throw new Error(`no props type for ${widget_type}`)
    let types = [props_type]
    for (const [depth, key] of path.entries()) {
      const members = types
        .flatMap((type) => (type.isUnionType() ? type.getTypes() : [type]))
        .filter((member) => object_kind(checker, member) === `object`)
      types = members.flatMap((member) => {
        const symbol = checker.getPropertyOfType(member, key)
        return symbol ? [checker.getTypeOfSymbol(symbol)] : []
      })
      if (!types.length) {
        throw new Error(`${widget_type}.${path.slice(0, depth + 1).join(`.`)} is not a prop`)
      }
    }
    return types
  }

  // every problem at once, so one build lists all stale specs
  const errors: string[] = []
  const option_types: OptionTypes = {}
  const rule_of = option_rules(checker, option_types)
  const schema = Object.fromEntries(
    Object.entries(model_keys).map(([widget_type, keys]) => {
      const { doc, data_keys, defaults, outputs } = meta[widget_type]
      for (const key of [...data_keys, ...Object.keys(defaults), ...outputs]) {
        if (!keys.includes(key)) errors.push(`${widget_type}.${key} is not a model key`)
      }
      const key_schemas = Object.fromEntries(
        keys.flatMap((key) => {
          const where = `${widget_type}.${key}`
          try {
            const key_targets = targets[widget_type]?.[key] ?? []
            if (!key_targets.length) {
              throw new Error(`${where} has no target (DrivenProp.targets)`)
            }
            const schemas = key_targets.map((target) =>
              `type` in target
                ? target
                : schema_of(
                    checker,
                    types_at(widget_type, target),
                    `${widget_type}.${target.join(`.`)}`,
                  ),
            )
            const key_schema = with_integer(key, intersect(schemas, where), where)
            const [target] = key_targets
            const format =
              `type` in target
                ? undefined
                : input_format(checker, types_at(widget_type, target))
            const target_types = key_targets.flatMap((path) =>
              `type` in path ? [] : types_at(widget_type, path),
            )
            // converted input has its own checks
            const { kinds, ...rule } = format ? {} : rule_of(target_types, where)
            delete rule.values // the schema has its words
            const widget_key_schema: WidgetKeySchema = {
              ...key_schema,
              ...(Object.keys(rule).length && { options: { kinds, ...rule } }),
              ...(format && { format }),
              ...(Object.hasOwn(defaults, key) && { default: defaults[key] }),
              ...(outputs.includes(key) && { output: true }),
            }
            return [[key, widget_key_schema]]
          } catch (error) {
            errors.push(error instanceof Error ? error.message : String(error))
            return []
          }
        }),
      )
      return [widget_type, { ...(doc ? { doc } : {}), data_keys, keys: key_schemas }]
    }),
  )
  if (errors.length) throw new Error(`widget-model-schema:\n  ${errors.join(`\n  `)}`)
  return { schema, option_types }
}
