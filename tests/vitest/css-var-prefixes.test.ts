// One prefix family per component: reading both `--traj-*` and `--trajectory-*` makes users
// guess which spelling a knob takes. Another component's family (`--struct-*`) is fine.
import { globSync, readFileSync } from 'node:fs'
import { expect, test } from 'vite-plus/test'

test(`no component reads two CSS variable prefixes where one extends the other`, () => {
  const offenders = globSync(`src/lib/**/*.svelte`).flatMap((file) => {
    const source = readFileSync(file, `utf8`)
    const matches = source.matchAll(/\bvar\(\s*--(?<prefix>[a-z0-9]+)-[\w-]/gu)
    const prefixes = [...new Set([...matches].map(({ groups }) => groups?.prefix ?? ``))]
    return prefixes.flatMap((short) =>
      prefixes
        .filter((long) => long !== short && long.startsWith(short))
        .map((long) => `${file}: --${short}-* and --${long}-*`),
    )
  })
  expect(offenders).toStrictEqual([])
})
