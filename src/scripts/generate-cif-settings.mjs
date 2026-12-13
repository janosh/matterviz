// Run node src/scripts/generate-cif-settings.mjs after updating @spglib/moyo-wasm.
// The synchronous CIF parser needs the conventional operations without instantiating WASM.
// Intern the operations as ordinary CIF expressions so explicit and inferred loops share a parser.
import { hall_symbol_entry, initSync, operations_from_number } from '@spglib/moyo-wasm'
import { readFileSync, writeFileSync } from 'node:fs'

const wasm = import.meta.resolve(`@spglib/moyo-wasm`).replace(/\.js$/, `_bg.wasm`)
initSync({ module: readFileSync(new URL(wasm)) })
const operations = new Map()
const settings = Array.from({ length: 530 }, (_, idx) => {
  const hall_number = idx + 1
  const { number, hall_symbol, hm_short, hm_full, setting } = hall_symbol_entry(hall_number)
  const ops = operations_from_number(number, { type: `HallNumber`, value: hall_number }, false)
  const indices = ops.map(({ rotation, translation }) => {
    const xyz = translation
      .map((shift, row) => {
        // Moyo's matrices are column-major. All conventional translations are multiples of 1/12.
        const terms = [`x`, `y`, `z`].map((axis, col) => {
          const coef = rotation[row + 3 * col]
          if (![0, 1, -1].includes(coef)) throw new Error(`Unexpected rotation ${rotation}`)
          return coef === 0 ? `` : (coef < 0 ? `-` : `+`) + axis
        })
        const numerator = Math.round(shift * 12)
        if (Math.abs(numerator / 12 - shift) > Number.EPSILON)
          throw new Error(`Unexpected translation ${shift}`)
        return terms.join(``).replace(/^\+/, ``) + (numerator ? `+${numerator}/12` : ``)
      })
      .join(`,`)
    if (!operations.has(xyz)) operations.set(xyz, operations.size)
    return operations.get(xyz)
  })
  return {
    number,
    hall: hall_symbol.replaceAll(`=`, `"`),
    // Moyo's monoclinic short name is group-wide, e.g. C2 even on A-centered axes.
    short: number >= 3 && number <= 15 ? hm_full.replaceAll(/ 1\b/g, ``) : hm_short,
    full: hm_full,
    setting,
    indices,
  }
})
const output = new URL(`../lib/structure/parsers/cif-settings.json`, import.meta.url)
writeFileSync(output, `${JSON.stringify({ operations: [...operations.keys()], settings })}\n`)
