// Inlines the element table into svelte-package's dist/ for consumers (`vp run package:dist`)
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { element_table_path, json_rows_expression } from '../vite-plugins.ts'

// svelte-package keeps the `data.json.gz` imports of src/lib/element/{data,core}.ts, which
// consumers can't load. Inline the table in their place as vite_plugin_json_gz serves it
// (every key, or a `?keys=` pick), so the shipped modules derive from the one table.
const dist_dir = resolve(import.meta.dirname, `../../dist/src`)
const elements = JSON.parse(gunzipSync(readFileSync(element_table_path)).toString(`utf8`))
for (const [file, from, to] of [
  [
    `data.js`,
    /import element_data from '\.\/data\.json\.gz';/,
    `const element_data = ${json_rows_expression(elements)};`,
  ],
  [
    `data.js`,
    /export \{ default \} from '\.\/data\.json\.gz';/,
    `export default element_data;`,
  ],
  [
    `core.js`,
    /import core_data from '\.\/data\.json\.gz\?keys=(?<keys>[\w,]+)';/,
    (...match) =>
      `const core_data = ${json_rows_expression(elements, match.at(-1).keys.split(`,`))};`,
  ],
]) {
  const path = `${dist_dir}/element/${file}`
  const source = readFileSync(path, `utf8`)
  if (!from.test(source))
    throw new Error(`${path}: expected svelte-package output to match ${from}`)
  writeFileSync(path, source.replace(from, to))
}
