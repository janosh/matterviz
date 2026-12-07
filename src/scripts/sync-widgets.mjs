// Tries a local svelte-widgets checkout here before it ships: `pnpm sync:widgets [path]`
// (default ../svelte-widgets) packages it and puts the build into node_modules in place of
// the installed release. `pnpm install --force` restores the release.
// Vite serves pre-bundled dependencies as immutable under a hash of the lockfile and config,
// not of the files, so the copy alone leaves browsers on the old bundle: the marker line
// below changes that hash, which makes the next dev server start re-bundle.
import { execSync } from 'node:child_process'
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, `../..`)
const upstream = resolve(root, process.argv[2] ?? `../svelte-widgets`)
if (!existsSync(resolve(upstream, `src/lib`)))
  throw new Error(`No svelte-widgets checkout at ${upstream}`)
const marker = `# local svelte-widgets build synced at `
const lock_path = resolve(root, `node_modules/.pnpm/lock.yaml`)
const lock = readFileSync(lock_path, `utf8`).split(marker)[0].trimEnd()
execSync(`npm run package`, { cwd: upstream, stdio: `inherit` })

// removed first: pnpm may hard-link installed files to its store, which a write in place
// would change for every project (`force`: a run that failed halfway already removed them)
const installed = resolve(root, `node_modules/svelte-widgets`)
for (const entry of [`dist`, `package.json`]) {
  rmSync(resolve(installed, entry), { recursive: true, force: true })
  cpSync(resolve(upstream, entry), resolve(installed, entry), { recursive: true })
}

writeFileSync(lock_path, `${lock}\n${marker}${new Date().toISOString()}\n`)

console.info(`Synced ${upstream} into ${installed}. Restart the dev server to serve it.`)
