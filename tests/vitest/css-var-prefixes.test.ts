// One prefix family per component: reading both `--traj-*` and `--trajectory-*` makes users
// guess which spelling a knob takes. Another component's family (`--struct-*`) is fine.
import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vite-plus/test'

const repo_root = resolve(import.meta.dirname, `../..`)

test(`no component reads two CSS variable prefixes where one extends the other`, () => {
  const offenders = globSync(`${repo_root}/src/lib/**/*.svelte`).flatMap((file) => {
    const source = readFileSync(file, `utf8`)
    const prefixes = new Set(
      [...source.matchAll(/\bvar\(\s*--(?<prefix>[a-z0-9]+)-[\w-]/gu)].map(
        ({ groups }) => groups?.prefix ?? ``,
      ),
    )
    return [...prefixes].flatMap((short) =>
      [...prefixes]
        .filter((long) => long !== short && long.startsWith(short))
        .map((long) => `${file.slice(repo_root.length + 1)}: --${short}-* and --${long}-*`),
    )
  })
  expect(offenders).toEqual([])
})
