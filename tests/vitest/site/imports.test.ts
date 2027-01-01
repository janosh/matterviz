// #site/imports glob helpers and the structure demo picker built from them
import { fermi_surface_files } from '#site/fermi-surfaces.ts'
import { fixture_ext, site_file_info } from '#site/imports.ts'
import { volumetric_files } from '#site/isosurfaces.ts'
import { molecule_files } from '#site/molecules.ts'
import { all_phase_diagram_files } from '#site/phase-diagrams.ts'
import { parse_structure_fixture, structure_files } from '#site/structures.ts'
import { trajectory_files } from '#site/trajectories.ts'
import { existsSync } from 'node:fs'
import { expect, test } from 'vite-plus/test'

// fixture_ext drops a trailing .gz then takes the last dot-segment; site_file_info serves
// #site fixtures from the static symlink (the /src/site prefix is dropped from the URL)
test.each([
  [`/src/site/fermi-surfaces/pb_vf3D.frmsf.gz`, `frmsf`, `/fermi-surfaces/pb_vf3D.frmsf.gz`],
  [`/src/site/isosurfaces/Si-CHGCAR.gz`, `si-chgcar`, `/isosurfaces/Si-CHGCAR.gz`],
  [`/src/site/structures/LiFePO4.cif`, `cif`, `/structures/LiFePO4.cif`],
])(`fixture_ext + site_file_info %s`, (path, ext, url) => {
  expect(fixture_ext(path)).toBe(ext)
  expect(site_file_info(path, { type: ext })).toStrictEqual({
    name: path.split(`/`).pop(),
    url,
    type: ext,
  })
})

// Regression: a prior `typeof content === 'string'` filter dropped every crystal
// in prod (namespace objects aren't strings), leaving only molecules in the picker
test(`structure_files includes crystals`, () => {
  const by_name = new Map(structure_files.map((file) => [file.name, file]))
  expect(by_name.get(`Li4Fe3Mn1(PO4)4.cif`)?.category).toBe(`crystal`)
  expect(by_name.get(`Cu-FCC.json`)?.category).toBe(`crystal`)
  expect(parse_structure_fixture(`Cu-FCC.json`).sites.length).toBeGreaterThan(0)
  expect(() => parse_structure_fixture(`missing.cif`)).toThrow(`Unknown structure fixture`)
  expect(by_name.get(`mp-19017.json.gz`)).toMatchObject({ type: `JSON`, category: `crystal` })
  expect(by_name.get(`AgI-fq978185p-phono3py.yaml.gz`)).toMatchObject({
    type: `YAML`,
    category: `crystal`,
  })
  expect(structure_files.filter((file) => file.category === `crystal`).length).toBeGreaterThan(
    30,
  )
})

// A chip's URL is what any drop zone fetches. Phase diagrams had `builtin:` ones that only
// their own page could resolve, so every other zone failed to load the chip
test.each([
  [`fermi_surface`, fermi_surface_files],
  [`molecule`, molecule_files],
  [`phase_diagram`, all_phase_diagram_files],
  [`structure`, structure_files],
  [`trajectory`, trajectory_files],
  [`volumetric`, volumetric_files],
])(`every %s file has the URL of a file the site serves`, (_kind, files) => {
  expect(files.length).toBeGreaterThan(0)
  const unserved = files.filter(
    ({ url }) => !url.startsWith(`/`) || !existsSync(`static${url}`),
  )
  expect(unserved.map(({ url }) => url)).toStrictEqual([])
})
