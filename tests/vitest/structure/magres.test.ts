import { detect_structure_type, parse_structure_file } from '#lib/structure/parse.ts'
import {
  is_magres_json,
  parse_magres,
  parse_magres_json,
} from '#lib/structure/parsers/magres.ts'
import { expect, test } from 'vite-plus/test'
import { load_json, read_maybe_gz } from '../test-fixtures.ts'

const ethanol = read_maybe_gz(`src/site/tensors/ethanol.magres.gz`)
const muon = load_json<{ atoms: { atom: unknown[] }; magres: { hf: { A: unknown }[] } }>(
  `src/site/tensors/muon.magres.json.gz`,
)

test(`CASTEP ethanol keeps nonsymmetric shielding and EFG contributions with their units`, () => {
  expect(detect_structure_type(`ethanol.magres`, ethanol)).toBe(`crystal`)
  const { sites, properties } = parse_structure_file(ethanol)
  expect(sites).toHaveLength(9)
  expect(properties?.tensor_units).toEqual({
    shielding: `ppm`,
    electric_field_gradient: `au`,
    electric_field_gradient_local: `au`,
    electric_field_gradient_nonlocal: `au`,
  })
  expect(sites[8]).toMatchObject({
    label: `O`,
    xyz: [3.895314, 4.458074, 4.741964],
    properties: {
      magres_index: 1,
      shielding: [
        [246.617726076, 4.67835886314, 23.439961146],
        [-25.5598430959, 289.39716395, -21.152670085],
        [18.297484257, -4.25541343242, 268.070670505],
      ],
    },
  })
})

test(`ZnO gradients use atomic units in Magres JSON`, () => {
  const { sites, properties } = parse_structure_file(
    read_maybe_gz(`src/site/tensors/ZnO.magres.json.gz`),
  )
  expect(properties?.tensor_units).toEqual({ electric_field_gradient: `au` })
  // JVASP-1195 lists V/A^2. Divide by the CODATA 2022 atomic unit of EFG.
  const atomic_unit = 97.173624424
  const zinc = [-1.7, -1.703, 3.403]
  const oxygen = [0.319, 0.317, -0.635]
  expect(sites.map((site) => site.properties.electric_field_gradient)).toEqual(
    [zinc, zinc, oxygen, oxygen].map(([xx, yy, zz]) => [
      [xx / atomic_unit, 0, 0],
      [0, yy / atomic_unit, 0],
      [0, 0, zz / atomic_unit],
    ]),
  )
})

test(`Magres JSON keeps the muon distinct from ordinary hydrogen with the same index`, () => {
  expect(is_magres_json({ atoms: [{ symbol: `H` }] })).toBe(false)
  expect(is_magres_json({ atoms: { atom: [`H`] } })).toBe(false)
  expect(is_magres_json({ atoms: muon.atoms })).toBe(true)
  const { sites, properties } = parse_structure_file(JSON.stringify(muon), `muon.magres.json`)
  expect(sites).toHaveLength(69)
  expect(properties?.tensor_units).toEqual({ hyperfine: `MHz` })
  expect(sites[0].properties.hyperfine).toEqual(muon.magres.hf[0].A)
  expect(sites.at(-1)).toMatchObject({
    species: [{ element: `H`, occu: 1 }],
    label: `H:Mu`,
    properties: {
      magres_species: `H:Mu`,
      magres_index: 1,
      hyperfine: [
        [-442.9169, -0.6934, 5.864],
        [-0.6934, -417.322, 3.8139],
        [5.864, 3.8139, -434.4749],
      ],
    },
  })
})

const magres = `#$magres-abinitio-v1.0
[atoms]
units atom Angstrom
units lattice Angstrom
lattice 2 0 0 -1 4 0 0 0 8
atom O apical 0 0 2 4
atom O basal 0 0 0 0
atom O apical 2 1 1 1
[/atoms]
[magres]
units ms ppm
ms apical 2 1D1 0 0 0 20 0 0 0 30
ms basal 0 4 0 0 0 5 0 0 0 6 # reported before apical 0
units efg_local au
efg_local apical 0 1 0 0 0 1 0 0 0 -2
[/magres]`

test(`label and index identify sparse out-of-order tensors in a skew cell`, () => {
  const { sites } = parse_magres(magres)
  expect(sites[0].abc).toEqual([0.25, 0.5, 0.5])
  expect(sites.map(({ properties }) => properties.shielding)).toEqual([
    undefined,
    [
      [4, 0, 0],
      [0, 5, 0],
      [0, 0, 6],
    ],
    [
      [10, 0, 0],
      [0, 20, 0],
      [0, 0, 30],
    ],
  ])
  expect(sites[0].properties.electric_field_gradient_local).toEqual([
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, -2],
  ])
})

test(`CASTEP free-text totals in MHz populate hyperfine on the matching site only`, () => {
  const molecule = `#$magres-abinitio-v1.0
[atoms]
units atom Angstrom
atom H H 1 0 0 0
atom H H 2 0 0 1
[/atoms]
[magres_old]
Atom: H 1
TOTAL tensor
1 0 0
0 1 0
0 0 1
H 1 Iso: 1.0 (ppm)
Atom: H 2
TOTAL tensor

2 0 0
0 2 0
0 0 2
H 2 Iso: 2.0 (MHz)
[/magres_old]`
  expect(detect_structure_type(`pair.magres`, molecule)).toBe(`molecule`)
  const structure = parse_structure_file(molecule, `pair.magres`)
  expect(structure).not.toHaveProperty(`lattice`)
  expect(structure.sites[0].properties.hyperfine).toBeUndefined()
  expect(structure.sites[1].properties.hyperfine).toEqual([
    [2, 0, 0],
    [0, 2, 0],
    [0, 0, 2],
  ])
})

test.each([
  [`v1.0`, `v2.0`, /header/],
  [`atom Angstrom`, `atom bohr`, /units atom/],
  [`units ms ppm`, ``, /units ms/],
  [`units ms ppm`, `units ms ppm\nunits ms au`, /conflicting units/],
  [`atom O basal 0`, `atom O apical 0`, /duplicate atom/],
  [`atom O basal 0`, `atom O basal -1`, /index/],
  [`atom O basal 0`, `atom Q basal 0`, /species/],
  [`ms apical 2`, `ms apical 3`, /unknown atom/],
  [`ms apical 2`, `ms basal 0`, /duplicate ms/],
  [`1D1`, `1D1extra`, /finite/],
  [`1D1`, ``, /9-element/],
  [`[/magres]`, ``, /unclosed/],
])('rejects invalid MAGRES record %s changed to %s', (before, after, error) =>
  expect(() => parse_magres(magres.replace(before, after))).toThrow(error),
)

test.each([
  [{ version: `1.1` }, /version/],
  [{ atoms: { ...muon.atoms, lattice: [] } }, /lattice/],
  [{ atoms: { ...muon.atoms, atom: [] } }, /no atoms/],
  [
    { magres: { units: [[`hf`, `MHz`]], hf: [{ atom: muon.atoms.atom[0], A: null }] } },
    /finite/,
  ],
])('rejects invalid Magres JSON %#', (patch, error) =>
  expect(() => parse_magres_json({ ...muon, ...patch })).toThrow(error),
)
