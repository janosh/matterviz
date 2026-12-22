import type { IconData } from 'svelte-widgets'
import builders_src from '#root/node_modules/svelte-widgets/dist/src/icons/builders.js?raw'
import custom_src from '#root/node_modules/svelte-widgets/dist/src/icons/custom.js?raw'
import generated_src from '#root/node_modules/svelte-widgets/dist/src/icons/generated.js?raw'

// The gallery needs every glyph, but any namespace import or computed access of
// `svelte-widgets/icons` keeps all ~2000 glyphs in the module the root layout imports for its
// own few icons, adding ~340 KB (gzip) to every route. So the gallery ships the glyph modules'
// source text (its own `?raw` modules) and evaluates them as data: URL modules here. A data:
// module can't resolve relative imports, so the glyphs' `./builders.js` points at its own.
const data_url = (src: string): string =>
  `data:text/javascript;charset=utf-8,${encodeURIComponent(src)}`
const builders_url = data_url(builders_src)
const import_source = (src: string): Promise<Record<string, unknown>> =>
  import(/* @vite-ignore */ data_url(src.replaceAll(`'./builders.js'`, `'${builders_url}'`)))

const is_icon = (value: unknown): value is IconData =>
  typeof value === `object` && value !== null && `viewBox` in value

// each generated glyph line ends `// <iconify-id> aka <alias>, <alias>` when the manifest lists
// what it can stand for (Octahedron: Brillouin zone)
const parse_aliases = (src: string): Record<string, string[]> =>
  Object.fromEntries(
    [...src.matchAll(/^export const (?<name>\w+) = .* \/\/ \S+ aka (?<aliases>.+)$/gm)].map(
      ({ groups }) => [groups?.name ?? ``, groups?.aliases.split(`, `) ?? []],
    ),
  )

export const load = async (): Promise<{
  icons: Record<string, IconData>
  aliases: Record<string, string[]>
}> => {
  const modules = await Promise.all([custom_src, generated_src].map(import_source))
  const icons = Object.fromEntries(
    modules.flatMap((module) =>
      Object.entries(module).filter((entry): entry is [string, IconData] => is_icon(entry[1])),
    ),
  )
  if (!icons.Search) {
    throw new Error(
      `Icon gallery found no svelte-widgets glyphs (${Object.keys(icons).length} exports)`,
    )
  }
  return { icons, aliases: parse_aliases(generated_src) }
}
