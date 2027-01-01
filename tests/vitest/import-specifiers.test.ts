import { globSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { expect, test } from 'vite-plus/test'

// Local imports name the file they load (`#lib/math.ts`, `#lib/state.svelte.ts`), so nothing
// probes extensions and `#lib/state.svelte` can't mean a component or a runes module. oxlint's
// import/extensions (vite.config.ts) checks static imports as you type; this also covers
// import(), vi.mock() & co., .md files and extensions/, and that each names an existing file.
const LOCAL_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bvi\.(?:mock|doMock|unmock|doUnmock|importActual|importMock)\s*(?:<[^;]*?>)?\s*\(\s*)[`'"](?<specifier>(?:#lib|#site|#root|\.{1,2})\/[^`'"?\n]*)/g
// source-code fixtures that only look like imports
const FIXTURES = new Set([`tests/vitest/anywidget-renderers.test.ts ./b.js`])

test(`local imports name an existing file, extension included`, () => {
  const offenders: string[] = []
  const exclude = [`**/node_modules/**`, `extensions/*/{build,data,dist,lib,out}/**`]
  for (const file of globSync(`{src,tests,extensions}/**/*.{ts,svelte,md}`, { exclude })) {
    const text = readFileSync(file, `utf8`)
    for (const { groups, index } of text.matchAll(LOCAL_SPECIFIER)) {
      const specifier = groups?.specifier ?? ``
      // template-literal imports resolve at runtime
      if (specifier.includes(`\${`) || FIXTURES.has(`${file} ${specifier}`)) continue
      const path = specifier.startsWith(`#`)
        ? specifier.replace(/^#root\//, ``).replace(/^#(?<dir>lib|site)\//, `src/$<dir>/`)
        : resolve(dirname(file), specifier)
      if (!statSync(path, { throwIfNoEntry: false })?.isFile())
        offenders.push(`${file}:${text.slice(0, index).split(`\n`).length}: ${specifier}`)
    }
  }
  expect(offenders).toStrictEqual([])
})
