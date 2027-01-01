import {
  DOJO_SETS,
  type DojoSetName,
  dojo_file,
  dojo_files,
} from '#site/pseudopotentials/pseudo-dojo.ts'
import { expect, test } from 'vite-plus/test'

test.each([
  [`PBE`, `Fe`, [`Fe_std`, `Fe_str`], [82, 90, 106]],
  [`PBEsol`, `Fe`, [`PBEsol.Fe_std`, `PBEsol.Fe_str`], [82, 90, 106]],
  [`PBE-SO`, `Pt`, [`PBE-SO.Pt_std`, `PBE-SO.Pt_str`], [72, 84, 96]], // unlike PBE's
  [`PBE-SO`, `Li`, [`PBE-SO.Li_std`, `PBE-SO.Li_str`], [66, 74, 82]],
  [`PBE-SO`, `La`, [`PBE-SO.La_str`], undefined], // no standard file
  [`PBEsol-SO`, `Lu`, [], undefined],
  [`PBE`, `Eu`, [`Eu-sp`], undefined],
  [`PBEsol`, `Eu`, [], undefined], // semicore files are in the PBE set alone
] as const)(`%s files of %s`, (set, symbol, ids, cutoffs) => {
  const files = dojo_files(set, symbol)
  expect(files.map(({ id }) => id)).toStrictEqual(ids)
  for (const file of files) expect(dojo_file(file.id)).toStrictEqual(file)
  if (cutoffs) {
    const [low, normal, high] = cutoffs
    expect(files[0].tests.cutoffs).toStrictEqual({ low, normal, high })
  }
  // only the PBE files were tested
  if (set !== `PBE`) expect(files.every(({ tests }) => tests.delta === undefined)).toBe(true)
})

test(`untested cutoffs and unknown ids`, () => {
  expect(dojo_files(`PBE-SO`, `Li`)[1].tests.cutoffs).toBeUndefined()
  for (const id of [``, `Fe`, `Fe_xyz`, `Xx_std`, `LDA.Fe_std`, `toString.Fe_std`])
    expect(dojo_file(id), id).toBeUndefined()
  for (const set of Object.keys(DOJO_SETS) as DojoSetName[])
    expect(dojo_files(set, `O`)).toHaveLength(2)
})
