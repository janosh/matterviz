// PseudoDojo's norm-conserving potentials, fetched from its GitHub repositories, which other
// sites may read. pseudo-dojo.org itself does not allow that.
import { as_text, load_from_url } from '#lib/io/index.ts'
import { parse_upf } from '#lib/pseudopotential/parse.ts'
import type { PseudopotentialEntry, PseudopotentialTests } from '#lib/pseudopotential/index.ts'
import scores from './scores.json'

type Cutoffs = [low: number, normal: number, high: number]
type DojoSet = {
  label: string
  name: string // in file labels, none for the default set
  repo: string // at a fixed commit
  // where its files differ from the PBE set: other cutoffs, [] for none and null for no file
  exceptions?: Record<string, Cutoffs | [] | null>
}
export const DOJO_SETS = {
  PBE: {
    label: `PBE`,
    name: ``,
    repo: `ONCVPSP-PBE-SR/823b18f7701b6303e0e69114eaa645173f706600`,
  },
  PBEsol: {
    label: `PBEsol`,
    name: `PBEsol `,
    repo: `ONCVPSP-PBEsol-SR/a548e87ee70237ee42caa602abef395edead1d8b`,
  },
  'PBE-SO': {
    label: `PBE with spin-orbit coupling`,
    name: `PBE spin-orbit `,
    repo: `ONCVPSP-PBE-FR/777dce9786644b83e6c3686f1a24e06c21f141d5`,
    exceptions: {
      Li_str: [],
      Ni_std: [94, 98, 114],
      Ge_str: [],
      Pd_std: [74, 82, 94],
      Pd_str: [74, 82, 94],
      Sb_str: [],
      Te_str: [],
      La_std: null,
      Lu_std: null,
      Pt_std: [72, 84, 96],
      Pt_str: [72, 84, 96],
    },
  },
  'PBEsol-SO': {
    label: `PBEsol with spin-orbit coupling`,
    name: `PBEsol spin-orbit `,
    repo: `ONCVPSP-PBEsol-FR/5fe7c8b2d4e5824053a35f1e20b3de2982474354`,
    exceptions: { Lu_std: null, Lu_str: null },
  },
} satisfies Record<string, DojoSet>
export type DojoSetName = keyof typeof DOJO_SETS

// semicore: also treats the s and p electrons of the shell below explicitly
const LABELS: Record<string, string> = {
  _std: `standard`,
  _str: `stringent`,
  '-sp': `semicore`,
}
// By element and file name suffix: the low, normal and high cutoff, delta gauge, normalized
// delta gauge and lattice error, null where untested. From the .djson and .djrepo files beside
// the PBE potentials, lattice errors from pseudo-dojo.org, which lists the same potentials. The
// other sets suggest the same cutoffs, with the exceptions above, and publish no scores.
const by_element: Partial<Record<string, Record<string, (number | null)[]>>> = scores

export type DojoFile = { id: string; label: string; url: string; tests: PseudopotentialTests }

// Standard before stringent. `id` names a file in links: `Fe_std`, or `PBEsol.Fe_std`.
export const dojo_files = (set: DojoSetName, symbol: string): DojoFile[] => {
  const { name, repo, exceptions }: DojoSet = DOJO_SETS[set]
  return Object.entries(by_element[symbol] ?? {}).flatMap(([suffix, values]) => {
    const filename = `${symbol}${suffix}`
    const exception = exceptions?.[filename]
    if (exception === null || (set !== `PBE` && suffix === `-sp`)) return []
    const [low, normal, high, ...rest] = values.map((value) => value ?? undefined)
    const [delta, delta_norm, lattice_error] = set === `PBE` ? rest : []
    const [ecut_low, ecut, ecut_high] = exception ?? [low, normal, high]
    const cutoffs = ecut_low &&
      ecut &&
      ecut_high && { low: ecut_low, normal: ecut, high: ecut_high }
    // static/pseudopotentials bundles the default element
    const is_bundled = set === `PBE` && symbol === `O`
    return {
      id: set === `PBE` ? filename : `${set}.${filename}`,
      label: `${name}${LABELS[suffix]}`,
      url: is_bundled
        ? `/pseudopotentials/${filename}.upf.gz`
        : `https://raw.githubusercontent.com/PseudoDojo/${repo}/${symbol}/${filename}.upf`,
      tests: { ...(cutoffs && { cutoffs }), delta, delta_norm, lattice_error },
    }
  })
}

export const dojo_file = (id: string): DojoFile | undefined => {
  const { set = `PBE`, symbol = `` } =
    /^(?:(?<set>[\w-]+)\.)?(?<symbol>[A-Z][a-z]?)[_-]/.exec(id)?.groups ?? {}
  if (!Object.hasOwn(DOJO_SETS, set)) return undefined
  return dojo_files(set as DojoSetName, symbol).find((file) => file.id === id)
}

const loaded = new Map<string, Promise<PseudopotentialEntry>>()
// Each file is fetched and parsed once, again only if that failed
export const load_dojo_file = ({ id, label, url, tests }: DojoFile) => {
  const known = loaded.get(id)
  if (known) return known
  const loading = (async (): Promise<PseudopotentialEntry> => {
    let text = ``
    await load_from_url(url, (content) => void (text = as_text(content)))
    return { id, label, tests, data: parse_upf(text) }
  })()
  loaded.set(id, loading)
  loading.catch(() => loaded.delete(id))
  return loading
}
