import {
  type PartialSettings,
  build_structure_props_from_settings,
  DEFAULTS,
  get_convex_hull_defaults,
  is_valid_setting_value,
  merge,
  SETTINGS_CONFIG,
} from '#lib/settings.ts'
import type { StructureViewState } from '#lib/settings/viewer-state.ts'
import {
  clear_structure_view_state,
  create_structure_view_state,
  deserialize_structure_view_state,
  load_structure_view_state,
  save_structure_view_state,
  serialize_structure_view_state,
  STRUCTURE_VIEW_STATE_STORAGE_KEY,
  STRUCTURE_VIEW_STATE_VERSION,
} from '#lib/settings/viewer-state.ts'
import type { LegendVisibilityMode } from '#lib/plot/core/utils/series-visibility.ts'
import { legend_mode_to_prop } from '#lib/plot/core/utils/series-visibility.ts'
import { extract_prop_docs } from 'svelte-widgets/prop-docs/vite-plugin'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, test } from 'vite-plus/test'

const settings_module = join(`src`, `lib`, `settings.ts`)
// Schema/DEFAULTS leaf: anything that is not a nested group object
const is_leaf = (value: unknown) =>
  value === null || typeof value !== `object` || Array.isArray(value)
// Leaf-name matching over the sources; `key: _anything` in a destructure discards the setting
// rather than reading it (trajectory.show_parsing_progress hid that way for a release)
const unread_leaves = (paths: string[], sources: string): string[] => {
  const haystack = sources.replaceAll(/\b\w+: _\w+\b/g, ``)
  return paths.filter((path) => !new RegExp(`\\b${path.split(`.`).at(-1)}\\b`).test(haystack))
}

describe(`Settings`, () => {
  test.each([
    [2, 0.1],
    [3, 0.5],
    [4, 0.1],
  ] as const)(
    `%dD convex hull defaults to a %s eV/atom visibility threshold`,
    (element_count, threshold) =>
      expect(get_convex_hull_defaults(element_count).max_hull_dist_show_phases).toBe(
        threshold,
      ),
  )

  // The one admissibility rule behind the persisted viewer state and the VS Code settings reader
  const { structure: struct_cfg, trajectory: traj_cfg, brillouin: bz_cfg } = SETTINGS_CONFIG
  const scale_cfg = struct_cfg.atom_color_scale
  test.each([
    [`enum member`, struct_cfg.show_bonds, `never`, true],
    [`off-enum string`, struct_cfg.show_bonds, `sometimes`, false],
    [`number in range`, struct_cfg.atom_radius, 1.5, true],
    [`number above maximum`, struct_cfg.atom_radius, 99, false],
    [`non-finite number`, struct_cfg.atom_radius, NaN, false],
    [`off-grid multipleOf`, traj_cfg.fps, 7.25, false],
    [`on-grid multipleOf`, traj_cfg.fps, 7.3, true],
    // BrillouinZone throws for orders other than 1, 2, 3
    [`fractional bz_order`, bz_cfg.bz_order, 1.5, false],
    [`bz_order above 3`, bz_cfg.bz_order, 4, false],
    [`bz_order 3`, bz_cfg.bz_order, 3, true],
    [`Vec3 of numbers`, struct_cfg.rotation, [0, 1, 2], true],
    [`Vec3 with a string`, struct_cfg.rotation, [0, `bad`, 0], false],
    [`too-short tuple`, struct_cfg.rotation, [0, 1], false],
    [`items out of bounds`, traj_cfg.fps_range, [-5, 1000], false],
    [`element list`, struct_cfg.polyhedra_excluded_elements, [`Li`, `O`], true],
    [`element list with a number`, struct_cfg.polyhedra_excluded_elements, [8], false],
    [`free-form map`, struct_cfg.vector_configs, { force: { visible: true } }, true],
    [`array for a map`, struct_cfg.vector_configs, [], false],
    [`map with a non-object entry`, struct_cfg.vector_configs, { force: true }, false],
    [`string-valued map`, traj_cfg.atom_type_mapping, { 1: `Si`, 2: `O` }, true],
    [`string map with a number`, traj_cfg.atom_type_mapping, { 1: 14 }, false],
    [`boolean`, struct_cfg.show_atoms, false, true],
    [`string for a boolean`, struct_cfg.show_atoms, `yes`, false],
    // color scales: a scheme name or a ColorScaleConfig object, not just the default's string
    [`color scale name`, scale_cfg, `interpolatePlasma`, true],
    [`unknown scheme`, scale_cfg, `interpolateNope`, false],
    [
      `color scale config`,
      scale_cfg,
      {
        type: { type: `arcsinh`, threshold: 2 },
        scheme: `interpolateMagma`,
        value_range: [null, 2],
        palette_range: [1, 0],
        midpoint: -1,
        symmetric: true,
      },
      true,
    ],
    [`log midpoint of 0`, scale_cfg, { type: `log`, midpoint: 0 }, false],
    [`symmetric log scale`, scale_cfg, { type: `log`, symmetric: true }, false],
    [`symmetric time scale`, scale_cfg, { type: `time`, symmetric: true }, false],
    [`function scheme`, scale_cfg, { scheme: (frac: number) => `rgb(${frac}, 0, 0)` }, true],
    [`config with an unknown key`, scale_cfg, { foo: 1 }, false],
    [`config with a bad value_range`, scale_cfg, { value_range: [0, `1`] }, false],
    [`degenerate palette_range`, scale_cfg, { palette_range: [0.5, 0.5] }, false],
  ] as const)(`is_valid_setting_value: %s`, (_label, setting, value, valid) => {
    expect(is_valid_setting_value(value, setting)).toBe(valid)
  })

  describe(`merge function`, () => {
    test(`returns DEFAULTS for empty inputs`, () => {
      expect(merge()).toStrictEqual(DEFAULTS)
      expect(merge({})).toStrictEqual(DEFAULTS)
      expect(merge({ structure: undefined })).toStrictEqual(DEFAULTS)
    })

    test(`overrides specified values while preserving (and never mutating) defaults`, () => {
      // deep clone: a shallow spread shares the nested objects and would miss an in-place write
      const original = structuredClone(DEFAULTS)
      // PartialSettings is deep-partial, so a single leaf of a nested group type-checks
      const result = merge({
        color_scheme: `Jmol`,
        structure: { atom_radius: 1.5 },
        brillouin: { bz_order: 2 },
        fermi: { mu: 0.25 },
        symmetry: { symprec: 1e-2 },
        trajectory: { auto_play: true },
        scatter: { point: { size: 9 } },
      })

      // Overrides applied
      expect(result.color_scheme).toBe(`Jmol`)
      expect(result.structure.atom_radius).toBe(1.5)
      expect(result.brillouin.bz_order).toBe(2)
      expect(result.fermi.mu).toBe(0.25)
      expect(result.symmetry.symprec).toBe(1e-2)
      expect(result.trajectory.auto_play).toBe(true)
      expect(result.scatter.point.size).toBe(9)

      // Sibling leaves and untouched groups keep their defaults
      expect(result.structure.show_atoms).toBe(DEFAULTS.structure.show_atoms)
      expect(result.brillouin.edge_color).toBe(DEFAULTS.brillouin.edge_color)
      expect(result.fermi.representation).toBe(DEFAULTS.fermi.representation)
      expect(result.symmetry.algo).toBe(DEFAULTS.symmetry.algo)
      expect(result.trajectory.fps).toBe(DEFAULTS.trajectory.fps)
      expect(result.scatter.point.color).toBe(DEFAULTS.scatter.point.color)
      expect(result.scatter.line).toStrictEqual(DEFAULTS.scatter.line)
      expect(result.plot).toStrictEqual(DEFAULTS.plot)
      // groups the user didn't touch are copies too: writing into them leaves DEFAULTS intact
      result.plot.display.x_grid = !result.plot.display.x_grid
      result.scatter.line.width = -1
      result.convex_hull.binary.camera_zoom = -1
      expect(DEFAULTS).toStrictEqual(original)
    })

    // The merge recurses wherever both sides are plain objects: a level-3 leaf override keeps
    // its siblings, an explicit undefined at any depth keeps the default, and a non-object
    // user value (null, array) replaces the default wholesale
    test(`fills gaps from DEFAULTS at every depth`, () => {
      const result = merge({
        convex_hull: { ternary: { camera_zoom: 3 } },
        scatter: { point: undefined, line: { width: undefined, color: `red` } },
        structure: { vector_configs: { force: { visible: false, color: null, scale: null } } },
        trajectory: { fps_range: [1, 5] },
      })
      expect(result.convex_hull.ternary).toStrictEqual({
        ...DEFAULTS.convex_hull.ternary,
        camera_zoom: 3,
      })
      expect(result.convex_hull.binary).toStrictEqual(DEFAULTS.convex_hull.binary)
      expect(result.scatter.point).toStrictEqual(DEFAULTS.scatter.point)
      expect(result.scatter.line).toStrictEqual({ ...DEFAULTS.scatter.line, color: `red` })
      expect(result.structure.vector_configs.force).toStrictEqual({
        visible: false,
        color: null,
        scale: null,
      })
      expect(result.trajectory.fps_range).toStrictEqual([1, 5])
    })

    // Only plain records are groups of settings to recurse into; a Date, Map or typed array
    // the user hands over is a leaf value and must not be flattened into `{}`
    test.each([
      new Map([[`force`, { visible: true }]]),
      new Date(0),
      new Float32Array([1, 2]),
    ])(`keeps a non-plain user value %o as-is`, (value) => {
      const user = { structure: { vector_configs: value } } as unknown as PartialSettings
      expect(merge(user).structure.vector_configs).toBe(value)
    })

    test(`ignores __proto__ keys from host JSON instead of rewiring the prototype`, () => {
      const user = JSON.parse(
        `{"structure":{"__proto__":{"polluted":true}},"__proto__":{"x":1}}`,
      )
      const result = merge(user)
      for (const obj of [result, result.structure]) {
        expect(Object.getPrototypeOf(obj)).toBe(Object.prototype)
        expect(`polluted` in obj || `x` in obj).toBe(false)
      }
      expect(result.structure.atom_radius).toBe(DEFAULTS.structure.atom_radius)
      expect(`polluted` in {}).toBe(false)
    })
  })

  describe(`Edge cases and robustness`, () => {
    // Locks the shipped structure-viewer defaults. The clone test below deliberately does
    // not, since it compares DEFAULTS against values read from DEFAULTS.
    test(`structure viewer ships the intended defaults`, () => {
      expect(DEFAULTS.structure.auto_rotate).toBe(0) // no perpetual spin / render loop
      expect(DEFAULTS.structure.zoom_to_cursor).toBe(false) // wheel zoom stays centered
      expect(DEFAULTS.structure.site_label_bg_color).toBe(`transparent`)
      expect(SETTINGS_CONFIG.structure.fov.minimum).toBe(5) // below the default of 10
    })

    // sync-config turns every editor-context setting into a VS Code `contributes.
    // configuration` entry, so a key nothing reads becomes a documented toggle wired to
    // nothing. Leaf-name matching, so a generic name like `opacity` can still hide, but every
    // distinctive dead key gets caught.
    test(`every setting is read somewhere outside settings.ts`, () => {
      const leaf_paths: string[] = []
      const walk = (node: unknown, path: string[]): void => {
        if (is_leaf(node)) return
        const record = node as Record<string, unknown>
        if (`value` in record) {
          if (`enum` in record) {
            expect(record.enum, `${path.join(`.`)} enum omits its default`).toHaveProperty([
              String(record.value),
            ])
          }
          leaf_paths.push(path.join(`.`))
          return
        }
        for (const [key, child] of Object.entries(record)) walk(child, [...path, key])
      }
      walk(SETTINGS_CONFIG, [])
      expect(leaf_paths.length).toBeGreaterThan(200)

      const sources = globSync(
        [
          `src/lib/**/*.{ts,svelte}`,
          `src/routes/**/*.{ts,svelte}`,
          `extensions/anywidget/**/*.{ts,svelte}`,
          `extensions/vscode/src/**/*.ts`,
        ],
        // node_modules contains built copies of settings.js that would mask every dead key
        { exclude: [`**/node_modules/**`, settings_module] },
      )
        .map((path) => readFileSync(path, `utf8`))
        .join(`\n`)
      expect(unread_leaves(leaf_paths, sources)).toStrictEqual([])
    })

    test.each([
      [`nothing names it`, `const fps = settings.trajectory.fps`, [`trajectory.zzz_unread`]],
      [
        `same-name destructure discard`,
        `const { zzz_unread: _zzz_unread, ...rest } = cfg`,
        [`trajectory.zzz_unread`],
      ],
      [
        `renamed destructure discard`,
        `const { zzz_unread: _unused, ...rest } = cfg`,
        [`trajectory.zzz_unread`],
      ],
      [`bracket access`, `const value = settings[\`zzz_unread\`]`, []],
      [`full-path string read`, `config.get('matterviz.trajectory.zzz_unread')`, []],
      [
        `discard plus a real read elsewhere`,
        `const { zzz_unread: _x } = a\nuse(b.zzz_unread)`,
        [],
      ],
    ])(`unread detection: %s`, (_shape, sources, expected) => {
      expect(unread_leaves([`trajectory.zzz_unread`], sources)).toStrictEqual(expected)
    })
  })

  // For every component that reads DEFAULTS, each $props() default whose name is a leaf of a schema group that component reads must
  // evaluate to that leaf's value. Static evaluation of the default expression rather than a
  // mount: Threlte scenes and components with required props can't mount propless in
  // happy-dom, and it covers every prop either way.
  describe(`component prop defaults match the schema`, () => {
    // one compiler load for the whole table, awaited up front: the first `svelte/compiler`
    // import is the slow step and under a loaded worker pool it alone pushes the first row
    // past its timeout
    const compiler = import(`svelte/compiler`)
    beforeAll(() => compiler.then(() => undefined), 120_000)
    const at_path = (root: unknown, path: string[]): unknown =>
      path.reduce<unknown>(
        (node, key) => (node as Record<string, unknown> | undefined)?.[key],
        root,
      )
    const UNRESOLVED = Symbol(`unresolved`)
    // The slice of ESTree the prop defaults use (@types/estree is not resolvable from here)
    type Node = {
      type: string
      start: number
      end: number
      name?: string
      value?: unknown
      computed?: boolean
      operator?: string
      object?: Node
      property?: Node
      callee?: Node
      arguments?: Node[]
      elements?: Node[]
      expressions?: Node[]
      quasis?: { value: { cooked: string } }[]
      expression?: Node
      argument?: Node
      right?: Node
      key?: Node
      id?: Node
      init?: Node
      declarations?: Node[]
      properties?: Node[]
    }

    // Props whose name collides with a schema leaf but whose default is deliberately not
    // that leaf. Each needs a reason; anything else that differs is drift, and an entry whose
    // prop now matches the schema (or no longer exists) fails as stale.
    const deliberate: Record<string, Record<string, string>> = {
      'convex-hull/ConvexHull': {
        hull_face_opacity: `undefined resolves per dimension through get_convex_hull_defaults (ternary 0.3, quaternary 0.03)`,
        hull_face_color_mode: `undefined resolves per dimension through get_convex_hull_defaults; ConvexHullSelection tests the rendered modes across dimension changes`,
        max_hull_dist_show_phases: `undefined resolves per dimension through get_convex_hull_defaults (binary 0.1, ternary 0.5)`,
        show_stable_labels: `undefined marks the prop as not passed, so large datasets may auto-hide labels; it resolves through get_convex_hull_defaults`,
        show_unstable_labels: `undefined marks the prop as not passed, so large datasets may auto-hide labels; it resolves through get_convex_hull_defaults`,
      },
      'fermi-surface/FermiSurface': {
        color_property: `undefined lets the data choose: the first per-state property when the band grid has one, else the schema value (resolve_color_property)`,
      },
      'fermi-surface/FermiSurfaceControls': {
        color_property: `undefined lets the data choose: the first per-state property when the band grid has one, else the schema value (resolve_color_property)`,
      },
      'scene/SceneCamera': {
        camera_projection: `shared camera primitive; every scene passes its own schema value`,
        gizmo: `shared camera primitive; every scene passes its own schema value`,
      },
      'structure/StructureScene': {
        show_cell_vectors: `undefined selects the atom-count default; explicit booleans override it`,
        sphere_segments: `undefined lets default_sphere_segments choose detail by site count, using the schema value above 512 sites`,
      },
      'trajectory/Trajectory': {
        show_controls: `ShowControlsProp: undefined normalises to the schema's shown state via normalize_show_controls(.., 'always')`,
      },
      'spectral/PhononModeExplorer': {
        vector_color: `null uses element colors for eigenvectors instead of the structure viewer's uniform red`,
        fps: `DEFAULT_PHONON_FPS paces one generated vibration cycle, not a recorded MD trajectory`,
        auto_play: `a picked mode animates at once: the motion is the point of the viewer`,
      },
    }

    // get_convex_hull_defaults is the one helper that hands a component a DEFAULTS group
    // without the component naming DEFAULTS itself (ConvexHull hardcodes every hull prop)
    const hull_helper = /\bget_convex_hull_defaults\b/
    const hull_groups = [`binary`, `ternary`, `quaternary`].map((dim) => `convex_hull.${dim}`)
    const reads_defaults = (source: string) =>
      /\bDEFAULTS\./.test(source) || hull_helper.test(source)

    const components = globSync(`src/lib/**/*.svelte`)
      .filter((path) => reads_defaults(readFileSync(path, `utf8`)))
      .map((path) => path.replace(/^src\/lib\//, ``).replace(/\.svelte$/, ``))
      .toSorted()

    test(`every component reading DEFAULTS is covered`, () => {
      expect(components.length).toBeGreaterThan(30)
      expect(components).toStrictEqual(
        expect.arrayContaining([
          `convex-hull/ConvexHull`,
          `structure/Structure`,
          `trajectory/Trajectory`,
        ]),
      )
      expect(
        Object.keys(deliberate).filter((name) => !components.includes(name)),
      ).toStrictEqual([])
    })

    // Every $props() default of `source` whose name is a leaf of a schema group the file reads,
    // classified as drift (differs or cannot be evaluated), stale (a deliberate entry whose prop
    // is gone or now matches) or fine. Fail-closed: any expression the evaluator cannot reduce
    // to a value is drift, so arithmetic, ternaries or interpolation on a schema value fail.
    const analyze = async (component: string, source: string) => {
      // `const defaults = DEFAULTS.<group>` aliases used by Controls and hull components
      const aliases: Record<string, unknown> = {}
      const alias = /const defaults = DEFAULTS\.(?<path>[\w.]+)/.exec(source)?.groups?.path
      if (alias) aliases.defaults = at_path(DEFAULTS, alias.split(`.`))
      // Every schema group this component reads: DEFAULTS.a.b.leaf contributes group a.b
      const groups = new Set<string>(hull_helper.test(source) ? hull_groups : [])
      for (const { 1: path } of source.matchAll(/\bDEFAULTS\.(?<path>[\w.]+)/g)) {
        const parts = path.split(`.`)
        while (parts.length && is_leaf(at_path(DEFAULTS, parts))) parts.pop()
        if (parts.length) groups.add(parts.join(`.`))
      }
      // DEFAULTS[chart]: the index ranges over whichever top-level groups the file names
      if (/\bDEFAULTS\[\w+\]/.test(source)) {
        for (const [group, value] of Object.entries(DEFAULTS)) {
          if (!is_leaf(value) && new RegExp(`\\b${group}\\b`).test(source)) groups.add(group)
        }
      }
      const group_values = [...groups].map(
        (group) => at_path(DEFAULTS, group.split(`.`)) as Record<string, unknown>,
      )

      const evaluate = (node: Node | null | undefined): unknown => {
        if (!node) return undefined
        if (node.type === `CallExpression` && node.callee?.name === `$bindable`) {
          return evaluate(node.arguments?.[0])
        }
        if (node.type === `CallExpression` && node.callee?.name === `legend_mode_to_prop`) {
          const mode = evaluate(node.arguments?.[0])
          return mode === UNRESOLVED
            ? UNRESOLVED
            : legend_mode_to_prop(mode as LegendVisibilityMode)
        }
        if (node.type === `Literal`) return node.value
        if (node.type === `TemplateLiteral` && node.expressions?.length === 0) {
          return (node.quasis ?? []).map((quasi) => quasi.value.cooked).join(``)
        }
        if (node.type === `TSAsExpression` || node.type === `TSSatisfiesExpression`) {
          return evaluate(node.expression)
        }
        // `scene_props_in?.x ?? DEFAULTS.x`: the fallback is the default without props
        if (node.type === `LogicalExpression` && node.operator === `??`)
          return evaluate(node.right)
        if (node.type === `UnaryExpression` && node.operator === `-`) {
          const value = evaluate(node.argument)
          return typeof value === `number` ? -value : UNRESOLVED
        }
        if (node.type === `ArrayExpression`) {
          const values = (node.elements ?? []).map((element) => evaluate(element))
          return values.includes(UNRESOLVED) ? UNRESOLVED : values
        }
        if (node.type === `MemberExpression` || node.type === `Identifier`) {
          const path: string[] = []
          let current: Node = node
          while (current.type === `MemberExpression`) {
            const { object, property } = current
            if (!object || !property) return UNRESOLVED
            if (current.computed) {
              // DEFAULTS[chart].leaf: valid when every candidate group agrees on the leaf
              if (object.type !== `Identifier` || object.name !== `DEFAULTS`) return UNRESOLVED
              const values = group_values
                .map((group) => at_path(group, path))
                .filter((value) => value !== undefined)
              const [first, ...rest] = values.map((value) => JSON.stringify(value))
              return first !== undefined && rest.every((value) => value === first)
                ? values[0]
                : UNRESOLVED
            }
            if (property.type !== `Identifier` || !property.name) return UNRESOLVED
            path.unshift(property.name)
            current = object
          }
          if (current.type !== `Identifier` || !current.name) return UNRESOLVED
          const root = current.name === `DEFAULTS` ? DEFAULTS : aliases[current.name]
          const value = root === undefined ? undefined : at_path(root, path)
          return value === undefined ? UNRESOLVED : value
        }
        return UNRESOLVED
      }

      const ast = (await compiler).parse(source, { modern: true })
      const props = ((ast.instance?.content.body ?? []) as Node[])
        .flatMap((statement) =>
          statement.type === `VariableDeclaration` ? (statement.declarations ?? []) : [],
        )
        .find(
          (declaration) =>
            declaration.init?.type === `CallExpression` &&
            declaration.init.callee?.name === `$props`,
        )?.id?.properties
      // reads DEFAULTS in markup or helpers only, no props to check
      if (!props) return { drift: [], stale: [] }

      const drift: string[] = []
      const exceptions = deliberate[component] ?? {}
      // a deliberate exception for a prop that no longer exists is stale
      const stale = Object.keys(exceptions).filter(
        (key) => !props.some((prop) => prop.key?.name === key),
      )
      for (const prop of props) {
        const key = prop.key?.name
        if (prop.type === `RestElement` || !key) continue
        const schema_values = group_values
          .filter((group) => key in group && is_leaf(group[key]))
          // tri-state legend settings reach the boolean|undefined prop through
          // legend_mode_to_prop, so compare against what the prop would receive
          .map((group) =>
            key === `show_legend`
              ? legend_mode_to_prop(group[key] as LegendVisibilityMode)
              : group[key],
          )
        if (schema_values.length === 0) continue
        // Property.value is the pattern node (Literal.value above is the primitive)
        const pattern = prop.value as Node | undefined
        const fallback = pattern?.type === `AssignmentPattern` ? pattern.right : undefined
        const value = evaluate(fallback)
        // JSON.stringify(UNRESOLVED) is undefined, so never let it match a schema leaf
        const matches =
          value !== UNRESOLVED &&
          schema_values.some((expected) => JSON.stringify(expected) === JSON.stringify(value))
        // an exception whose prop now matches the schema no longer excuses anything
        if (matches && exceptions[key]) stale.push(key)
        if (matches || exceptions[key]) continue
        const shown =
          value === UNRESOLVED && fallback
            ? source.slice(fallback.start, fallback.end)
            : JSON.stringify(value)
        drift.push(
          `${key} = ${shown} (schema: ${schema_values.map((expected) => JSON.stringify(expected)).join(` | `)})`,
        )
      }
      return { drift, stale }
    }

    test.each(components)(`%s`, async (component) => {
      const source = readFileSync(join(`src`, `lib`, `${component}.svelte`), `utf8`)
      const { drift, stale } = await analyze(component, source)
      expect(drift, `${component} hardcodes defaults that belong to the schema`).toStrictEqual(
        [],
      )
      expect(stale, `${component}: stale deliberate-exception entries`).toStrictEqual([])
    })

    // Drift shapes the evaluator must refuse rather than skip, against a synthetic Trajectory
    // (schema: fps 10, auto_play false, layout "auto", fps_range [0,300])
    const synthetic = (props: string, preamble = ``) =>
      `<script lang="ts">
        import { DEFAULTS } from '#lib/settings.ts'
        ${preamble}
        let { ${props} } = $props()
      </script>`
    test.each([
      [
        `arithmetic`,
        `fps = $bindable(DEFAULTS.trajectory.fps + 1)`,
        `fps = $bindable(DEFAULTS.trajectory.fps + 1) (schema: 10)`,
      ],
      [
        `literal behind as const`,
        `auto_play = true as const`,
        `auto_play = true (schema: false)`,
      ],
      [
        `ternary`,
        `pane_layout = wide ? DEFAULTS.trajectory.pane_layout : DEFAULTS.trajectory.display_mode`,
        `pane_layout = wide ? DEFAULTS.trajectory.pane_layout : DEFAULTS.trajectory.display_mode (schema: "auto")`,
      ],
      [`const destructure with literal`, `fps = 3`, `fps = 3 (schema: 10)`],
      [
        `negated schema value`,
        `fps_range = -DEFAULTS.trajectory.fps`,
        `fps_range = -10 (schema: [0,300])`,
      ],
      [
        `template literal`,
        `auto_play = \`\${DEFAULTS.trajectory.auto_play}\``,
        `auto_play = \`\${DEFAULTS.trajectory.auto_play}\` (schema: false)`,
      ],
      [
        `empty $bindable()`,
        `display_mode = $bindable()`,
        `display_mode = undefined (schema: "auto")`,
      ],
      [`no default`, `fps`, `fps = undefined (schema: 10)`],
      [
        `or-fallback`,
        `fps = fps_in || DEFAULTS.trajectory.fps`,
        `fps = fps_in || DEFAULTS.trajectory.fps (schema: 10)`,
      ],
    ])(`fails on %s`, async (_shape, props, message) => {
      // DEFAULTS.trajectory must appear somewhere for the file to count as a trajectory reader
      const source = synthetic(`${props}, step_labels = DEFAULTS.trajectory.step_labels`)
      expect((await analyze(`synthetic/Trajectory`, source)).drift).toStrictEqual([message])
    })

    test.each([
      [`type assertion`, `fps = DEFAULTS.trajectory.fps as number`, ``],
      [`satisfies`, `auto_play = DEFAULTS.trajectory.auto_play satisfies boolean`, ``],
      [`nullish fallback`, `fps = fps_in ?? DEFAULTS.trajectory.fps`, ``],
      [`group alias`, `fps = defaults.fps`, `const defaults = DEFAULTS.trajectory`],
    ])(`accepts %s`, async (_shape, props, preamble) => {
      const source = synthetic(props, preamble)
      expect((await analyze(`synthetic/Trajectory`, source)).drift).toStrictEqual([])
    })

    test(`a get_convex_hull_defaults consumer is held to every hull group`, async () => {
      const source = synthetic(
        `show_stable = $bindable(false), max_hull_dist_show_labels = $bindable(0.1)`,
        `import { get_convex_hull_defaults } from '#lib/settings.ts'`,
      )
      expect((await analyze(`synthetic/ConvexHull`, source)).drift).toStrictEqual([
        `show_stable = false (schema: true | true | true)`,
      ])
    })

    test(`a deliberate exception whose prop now matches the schema is stale`, async () => {
      const source = synthetic(`show_controls = DEFAULTS.trajectory.show_controls`)
      expect(await analyze(`trajectory/Trajectory`, source)).toStrictEqual({
        drift: [],
        stale: [`show_controls`],
      })
    })
  })
})

test(`settings builder groups structure props`, () => {
  const props = build_structure_props_from_settings(DEFAULTS)

  expect(props.scene_props).toStrictEqual(DEFAULTS.structure)
  expect(props.scene_props).not.toBe(DEFAULTS.structure) // embedders mutate scene_props
  expect(props.show_image_atoms).toBe(DEFAULTS.structure.show_image_atoms)
  // Keys outside Structure's $props() (show_trajectory_lines, which belongs in scene_props)
  // fall into ...rest and land on the wrapper div as HTML attributes
  const { Structure } = extract_prop_docs([`src/lib/structure/Structure.svelte`])
  const declared = new Set(Structure.props.map(({ name }) => name))
  expect(Object.keys(props).filter((key) => !declared.has(key))).toStrictEqual([])
})

describe(`Structure viewer state serialization`, () => {
  const parse_or_throw = (json: string): StructureViewState => {
    const { state, error } = deserialize_structure_view_state(json)
    if (!state) throw new Error(error)
    return state
  }

  test(`keeps themed backgrounds unset and skips non-portable structure state`, () => {
    const scene_props = {
      get camera_position(): never {
        throw new Error(`camera_position must not be read`)
      },
    }
    const state = create_structure_view_state({ scene_props })
    expect(state.settings.background_color).toBeUndefined()
    expect(state.settings.structure).not.toHaveProperty(`camera_position`)
  })

  test.each([undefined, true, false])(
    `round-trips validated settings with lattice-vector choice %s`,
    (show_cell_vectors) => {
      const state = create_structure_view_state({
        scene_props: {
          atom_radius: 1.25,
          show_cell_vectors,
          camera_projection: `perspective`,
          vector_configs: { force: { visible: false } },
          cell_edge_opacity: 0.8,
          depth_cue: 0.35,
          ambient_occlusion: true,
        },
        color_scheme: `Jmol`,
        background_color: `#123456`,
        background_opacity: 0.4,
        show_image_atoms: false,
        image_atom_completion: `boundary`,
        atom_color_config: {
          mode: `coordination`,
          color_scale: { scheme: `interpolatePlasma`, value_range: [0, 12] },
          scale_type: `continuous`,
        },
        supercell_scaling: `2x3x1`,
        cell_type: `conventional`,
        multi_view: true,
        controls_pane_size: { width: 520, height: 640 },
      })

      const round_tripped = parse_or_throw(serialize_structure_view_state(state))
      expect(round_tripped).toMatchObject({
        version: STRUCTURE_VIEW_STATE_VERSION,
        settings: {
          color_scheme: `Jmol`,
          background_color: `#123456`,
          background_opacity: 0.4,
          structure: {
            atom_radius: 1.25,
            camera_projection: `perspective`,
            cell_edge_opacity: 0.8,
            depth_cue: 0.35,
            ambient_occlusion: true,
            show_image_atoms: false,
            image_atom_completion: `boundary`,
            atom_color_mode: `coordination`,
            // a config object survives the round trip instead of falling back to the default
            atom_color_scale: { scheme: `interpolatePlasma`, value_range: [0, 12] },
          },
        },
        viewer: {
          supercell_scaling: `2x3x1`,
          cell_type: `conventional`,
          multi_view: true,
          controls_pane_size: { width: 520, height: 640 },
        },
      })
      const restored = round_tripped.settings.structure
      expect(restored).not.toHaveProperty(`vector_configs`)
      expect(restored.show_cell_vectors).toBe(show_cell_vectors)
      expect(Object.hasOwn(restored, `show_cell_vectors`)).toBe(
        show_cell_vectors !== undefined,
      )
    },
  )

  test(`replaces unknown, wrong-type, and out-of-range values with schema defaults`, () => {
    const { settings, viewer } = parse_or_throw(
      JSON.stringify({
        version: STRUCTURE_VIEW_STATE_VERSION,
        unknown_top_level: true,
        settings: {
          color_scheme: 42,
          background_color: null,
          background_opacity: 2,
          unknown_group: { enabled: true },
          structure: {
            atom_radius: 99,
            show_atoms: `yes`,
            camera_projection: `fisheye`,
            depth_cue: 1.5,
            rotation: [0, `bad`, 0],
            polyhedra_excluded_elements: [8],
            unknown_setting: `ignored`,
          },
        },
        viewer: {
          supercell_scaling: `0x2x2`,
          cell_type: `derived`,
          multi_view: `yes`,
          controls_pane_size: { width: -1, height: `large` },
          unknown_viewer_setting: true,
        },
      }),
    )

    expect(settings).toMatchObject({
      color_scheme: DEFAULTS.color_scheme,
      background_color: DEFAULTS.background_color,
      background_opacity: DEFAULTS.background_opacity,
      structure: {
        atom_radius: DEFAULTS.structure.atom_radius,
        show_atoms: DEFAULTS.structure.show_atoms,
        camera_projection: DEFAULTS.structure.camera_projection,
        depth_cue: DEFAULTS.structure.depth_cue,
        rotation: DEFAULTS.structure.rotation,
        polyhedra_excluded_elements: DEFAULTS.structure.polyhedra_excluded_elements,
      },
    })
    expect(settings.structure).not.toHaveProperty(`unknown_setting`)
    expect(settings).not.toHaveProperty(`unknown_group`)
    expect(viewer).toStrictEqual({
      supercell_scaling: `1x1x1`,
      cell_type: `original`,
      multi_view: false,
    })
  })

  test.each([
    [`corrupt JSON`, `{`, `Invalid JSON`],
    [`non-object JSON`, `[]`, `must be a JSON object`],
    [
      `unsupported version`,
      JSON.stringify({ version: 999 }),
      `Unsupported view-state version`,
    ],
  ])(`rejects %s`, (_description, json, expected_error) => {
    expect(deserialize_structure_view_state(json)).toStrictEqual({
      error: expect.stringContaining(expected_error),
    })
  })

  test(`handles missing and corrupt localStorage without throwing`, () => {
    expect(load_structure_view_state()).toBeNull()

    localStorage.setItem(STRUCTURE_VIEW_STATE_STORAGE_KEY, `{bad json`)
    expect(load_structure_view_state()).toBeNull()
    expect(localStorage.getItem(STRUCTURE_VIEW_STATE_STORAGE_KEY)).toBeNull()
  })

  test(`throws on invalid program-created state`, () => {
    const invalid_state = create_structure_view_state()
    Reflect.set(invalid_state, `version`, 999)

    expect(() => save_structure_view_state(invalid_state)).toThrow(
      `Cannot serialize structure view state version 999`,
    )
  })

  test(`persists non-default state and removes a restored default state`, () => {
    const customized = create_structure_view_state({ scene_props: { atom_radius: 1.5 } })
    save_structure_view_state(customized)
    expect(load_structure_view_state()?.settings.structure.atom_radius).toBe(1.5)

    save_structure_view_state(create_structure_view_state())
    expect(localStorage.getItem(STRUCTURE_VIEW_STATE_STORAGE_KEY)).toBeNull()

    // backs "Reset all" in the controls pane: the next load must not resurrect old settings
    save_structure_view_state(customized)
    expect(localStorage.getItem(STRUCTURE_VIEW_STATE_STORAGE_KEY)).not.toBeNull()
    clear_structure_view_state()
    expect(localStorage.getItem(STRUCTURE_VIEW_STATE_STORAGE_KEY)).toBeNull()
  })
})
