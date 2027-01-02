import { SETTINGS_CONFIG } from '#lib/settings.ts'
import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vite-plus/test'
import pkg_json from '../package.json' with { type: 'json' }
import {
  build_custom_editor_selectors,
  build_editor_associations,
  build_vscode_settings,
} from '../scripts/sync-config.ts'

describe(`sync-config`, () => {
  const generated = build_vscode_settings()

  test(`package.json carries exactly the generated settings plus the four host settings`, () => {
    // A removed schema setting must disappear from the manifest when it is regenerated.
    const props: Record<string, Record<string, unknown>> = pkg_json.contributes.configuration
      .properties
    expect(Object.keys(generated).length).toBeGreaterThan(100)
    expect(
      Object.keys(props)
        .filter((key) => !(key in generated))
        .toSorted(),
    ).toEqual([
      `matterviz.auto_render`,
      `matterviz.open_beside`,
      `matterviz.telemetry`,
      `matterviz.theme`,
    ])
    for (const [key, config] of Object.entries(generated)) {
      expect(props[key], key).toEqual(config)
      expect(config).not.toHaveProperty(`deprecationMessage`)
    }
    expect(pkg_json.contributes.customEditors[0].selector).toEqual(
      build_custom_editor_selectors(),
    )
    expect(pkg_json.contributes.configurationDefaults).toEqual({
      'workbench.editorAssociations': {
        '*.traj': `matterviz.viewer`,
        '*.h5': `matterviz.viewer`,
        '*.hdf5': `matterviz.viewer`,
      },
    })
    expect(build_editor_associations()).toEqual(
      pkg_json.contributes.configurationDefaults[`workbench.editorAssociations`],
    )
  })

  test(`offers exactly the setting groups the file viewer reads from the host's defaults`, () => {
    const lib_dir = resolve(import.meta.dirname, `../../../src/lib`)
    const source = globSync([`file-viewer/**/*.{ts,svelte}`, `settings.ts`], { cwd: lib_dir })
      .map((file) => readFileSync(resolve(lib_dir, file), `utf-8`))
      .join(`\n`)
    const read = [
      ...[...source.matchAll(/\bdefaults\.(?<group>\w+)/g)].map((match) => match[1]),
      ...[...source.matchAll(/\{(?<groups>[^{}]*)\} = defaults\b/g)].flatMap((match) =>
        match[1].split(`,`).map((name) => name.trim()),
      ),
    ].filter((name) => name in SETTINGS_CONFIG)
    const offered = Object.keys(generated).map((key) => key.split(`.`)[1])
    expect([...new Set(offered)].toSorted()).toEqual([...new Set(read)].toSorted())
  })

  // Object-valued leaves (free-form maps) used to be emitted as `type: string`, so VS Code
  // rejected every value a user could type for them
  test.each([
    [`string values by default`, {}, { type: `string` }],
    [`declared value type`, { additionalProperties: { type: `object` } }, { type: `object` }],
  ])(`an object leaf is a JSON-schema object map with %s`, (_name, extra, additional) => {
    const schema = {
      trajectory: {
        atom_type_mapping: { value: {}, description: `LAMMPS types to elements`, ...extra },
      },
    }
    expect(build_vscode_settings(schema)[`matterviz.trajectory.atom_type_mapping`]).toEqual({
      type: `object`,
      default: {},
      description: `LAMMPS types to elements`,
      additionalProperties: additional,
    })
    expect(generated[`matterviz.trajectory.atom_type_mapping`]).toMatchObject({
      type: `object`,
      additionalProperties: { type: `string` },
    })
    expect(generated[`matterviz.structure.vector_configs`]).toMatchObject({
      type: `object`,
      additionalProperties: { type: `object` },
    })
  })

  // A color scale setting takes a scheme name or a config object, so VS Code must accept both
  test.each([
    `matterviz.structure.atom_color_scale`,
    `matterviz.structure.vector_color_scale`,
  ])(`%s accepts a scheme name or a color scale config`, (key) => {
    expect(generated[key]).toMatchObject({
      type: [`string`, `object`],
      default: `interpolateViridis`,
    })
  })
})
