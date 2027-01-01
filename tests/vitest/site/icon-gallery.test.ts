import { load } from '#root/src/routes/(demos)/(hide)/icon/+page.ts'
import * as icons_module from 'svelte-widgets/icons'
import { expect, test } from 'vite-plus/test'

// the gallery evaluates svelte-widgets' glyph modules as data: URLs, whose `./builders.js`
// import only resolves once it is re-pointed at a data: URL of its own
test(`icon gallery loads every svelte-widgets glyph, builder-made ones included, and aliases`, async () => {
  const { icons, aliases } = await load()
  const expected = Object.keys(icons_module).filter((name) => name !== `default`)
  expect(Object.keys(icons).toSorted()).toStrictEqual(expected.toSorted())
  for (const name of [`Search`, `AreaPlot`, `BrillouinZone`])
    expect(icons[name]).toHaveProperty(`viewBox`)
  // aliases come from the `aka` part of each glyph's generated trailing comment
  expect(aliases.Octahedron).toStrictEqual([`Brillouin zone`, `BZ`, `polyhedron`])
  expect(aliases.Search).toBeUndefined()
  expect(Object.keys(aliases).every((name) => name in icons)).toBe(true)
})
