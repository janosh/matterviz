import { parse_yaml } from 'svelte-widgets/yaml'
import { spawnSync } from 'node:child_process'
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { expect, onTestFinished, test, vi } from 'vite-plus/test'

type Step = {
  run: string
  uses?: string
  with?: Record<string, unknown>
  env: { RESULT: string; MATTERVIZ_PERF?: string; SLOW_TESTS?: string }
}
type Gate = { if: string; needs: string[] | string; steps: Step[] }
const { jobs, concurrency } = parse_yaml(readFileSync(`.github/workflows/ci.yml`, `utf8`)) as {
  jobs: Record<string, Gate>
  concurrency: { group: string; 'cancel-in-progress': string }
}
const setup_action = parse_yaml(readFileSync(`.github/actions/setup/action.yml`, `utf8`)) as {
  runs: { steps: Step[] }
}

// Workflow expressions here use only property access, (in)equality, parentheses and &&/||,
// which JS and Actions evaluate alike (single-quoted strings, `needs.job-name` aside).
const eval_expr = (expression: string, context: Record<string, unknown>) =>
  runInNewContext(
    expression.replaceAll(/needs\.(?<job>[\w-]+)/g, (_, name: string) => `needs["${name}"]`),
    context,
  )

test.each([
  [`CI`, 465, `opened`, `CI-465`, true],
  [`CI`, 465, `synchronize`, `CI-465-sync`, true],
  [`CI`, undefined, undefined, `CI-refs/heads/feature`, true],
  [`Publish`, undefined, undefined, `Publish-123`, false],
])(
  `%s cancellation with PR %s (%s) respects the caller`,
  (workflow, pr_number, action, group, cancel) => {
    // workflow_dispatch is also the event inside a manually dispatched reusable release gate.
    // Synchronize runs get their own group so they never cancel an opened/reopened E2E run.
    const github = {
      workflow,
      event_name: `workflow_dispatch`,
      event: { action, pull_request: { number: pr_number } },
      ref: `refs/heads/feature`,
      run_id: 123,
    }
    const evaluate = (template: string) =>
      template.replaceAll(/\$\{\{(?<expression>.+?)\}\}/g, (_match, expression: string) =>
        String(eval_expr(expression, { github })),
      )
    expect(evaluate(concurrency.group)).toBe(group)
    expect(evaluate(concurrency[`cancel-in-progress`])).toBe(String(cancel))
    github.run_id = 456
    expect(evaluate(concurrency.group)).toBe(workflow === `CI` ? group : `Publish-456`)
  },
)

test.each([
  [`unit-tests`, [`unit-test-shards`, `publint`, `performance`, `python`], []],
  [`e2e-tests`, [`e2e-test-shards`, `e2e-source`], [`e2e-gate`]],
])(`%s requires every test job to succeed`, (gate_name, dependencies, deciders) => {
  const gate = jobs[gate_name]
  expect(gate.if).toBe(`always()`)
  expect(gate.needs).toStrictEqual([...deciders, ...dependencies])
  const [step] = gate.steps
  const gate_status = (
    results: Record<string, string>,
    run_e2e: string,
    event_name = `pull_request`,
  ) => {
    const needs = Object.fromEntries([
      [`e2e-gate`, { result: `success`, outputs: { run: run_e2e } }],
      ...dependencies.map((name) => [name, { result: results[name] ?? `success` }]),
    ])
    const result = eval_expr(step.env.RESULT.slice(3, -2), { needs, github: { event_name } })
    return spawnSync(`bash`, [`-e`, `-c`, step.run], {
      env: { ...process.env, RESULT: String(result) },
    }).status
  }
  if (gate_name === `unit-tests`) {
    expect(gate_status({ performance: `failure` }, `true`, `push`)).toBe(0)
    expect(gate_status({ performance: `skipped` }, `true`, `release`)).toBe(0)
  }
  // a failed e2e-gate leaves its output empty (``): skipped E2E must fail then too
  for (const run_e2e of [`true`, `false`, ``]) {
    for (const dependency of dependencies) {
      for (const result of [`success`, `failure`, `cancelled`, `skipped`, ``]) {
        const status = gate_status({ [dependency]: result }, run_e2e)
        expect(status, `run=${run_e2e} ${dependency}: ${result}`).toBe(
          result === `success` ? 0 : 1,
        )
      }
    }
    // E2E is skipped on purpose only where e2e-gate says so; anywhere else skipping means a
    // failed upstream job (e.g. build-site) and must fail the required check.
    const all_skipped = Object.fromEntries(dependencies.map((name) => [name, `skipped`]))
    const skip_ok = gate_name === `e2e-tests` && run_e2e === `false`
    expect(gate_status(all_skipped, run_e2e), `run=${run_e2e}: all skipped`).toBe(
      skip_ok ? 0 : 1,
    )
  }
})

test(`E2E shards run every test once, spread slow ones and keep the bundle suite whole`, () => {
  const scratch = mkdtempSync(join(tmpdir(), `matterviz-e2e-shards-`))
  onTestFinished(() => rmSync(scratch, { recursive: true, force: true }))
  const step = jobs[`e2e-test-shards`].steps.find(({ run }) => run?.includes(`--list`))
  const pick = (suites: object[], shard: number, exit_code = 0) => {
    writeFileSync(join(scratch, `all`), JSON.stringify({ suites }))
    const script = `vp() { cat all; return ${exit_code}; }\n${step?.run.replace(`\${{ matrix.shard }}`, `${shard}`)}`
    const args = [`-eo`, `pipefail`, `-c`, script]
    const env = {
      ...process.env,
      ...step?.env,
      GITHUB_OUTPUT: join(scratch, `output-${shard}`),
    }
    const { status, stdout } = spawnSync(`bash`, args, { cwd: scratch, encoding: `utf8`, env })
    return { status, tests: stdout.split(`\n`).filter(Boolean) }
  }
  // Playwright's --list JSON: a suite per file, nested ones per describe
  const file_suite = (file: string, titles: string[]) => ({
    title: file,
    suites: [{ title: `group`, specs: titles.map((title) => ({ title, file })) }],
  })
  const lines = ({ title: file, suites: [{ title, specs }] }: ReturnType<typeof file_suite>) =>
    specs.map((spec) => `${file} › ${title} › ${spec.title}`)
  const movie = file_suite(`camera-flight.test.ts`, [
    `movie CLI cancellation stops an encoder`,
  ])
  const bundle = file_suite(`custom-elements.test.ts`, [`one`, `two`, `three`])
  const quick = file_suite(
    `plot/quick.test.ts`,
    Array.from({ length: 60 }, (_, idx) => `test ${idx}`),
  )
  const listed = [movie, bundle, quick]
  const shards = Array.from({ length: 12 }, (_, idx) => pick(listed, idx + 1).tests)
  expect(shards.flat().toSorted()).toStrictEqual(listed.flatMap(lines).toSorted())
  // the other 11 shards share 126 s, so none reaches the movie test's 18 s
  const movie_idx = shards.findIndex((tests) => tests.includes(lines(movie)[0]))
  expect(shards[movie_idx]).toStrictEqual(lines(movie))
  const others = shards.filter((_, idx) => idx !== movie_idx).map((tests) => tests.length)
  expect([Math.min(...others), Math.max(...others)]).toStrictEqual([5, 6])
  expect(
    shards.filter((tests) => tests.some((name) => lines(bundle).includes(name))),
  ).toStrictEqual([expect.arrayContaining(lines(bundle))])
  expect(readFileSync(join(scratch, `output-${movie_idx + 1}`), `utf8`)).toBe(`ffmpeg=true\n`)
  // a renamed test would silently count as a quick one again (templates build two kinds of title)
  const slow_titles = (step?.env.SLOW_TESTS ?? ``)
    .trim()
    .split(`\n`)
    .map((line) => line.replace(/^\d+ /, ``))
  const sources = globSync(`tests/playwright/**/*.test.ts`)
    .map((file) => readFileSync(file, `utf8`))
    .join(`\n`)
  expect(
    slow_titles.filter(
      (title) => !/^payload|exports as/.test(title) && !sources.includes(title),
    ),
  ).toStrictEqual([])
  // Playwright exits 0 on an empty test list, so these must fail before it runs
  expect(pick([], 1).status).not.toBe(0)
  expect(pick(listed, 1, 1).status).not.toBe(0)
})

test.each([`true`, `false`, ``])(`E2E jobs run only when e2e-gate outputs run=%j`, (run) => {
  const needs = { 'e2e-gate': { outputs: { run } } }
  for (const job of [`e2e-source`, `e2e-test-shards`]) {
    expect([jobs[job].needs].flat(), job).toContain(`e2e-gate`)
    expect(eval_expr(jobs[job].if, { needs }), job).toBe(run === `true`)
  }
  // Every PR push builds the site: gh-pages.yml no longer does, so the gate must not skip it
  expect([jobs[`build-site`].needs, jobs[`build-site`].if]).toStrictEqual([
    undefined,
    undefined,
  ])
  expect(jobs[`e2e-test-shards`].needs).toContain(`build-site`)
})

// PRs run the isolated timing suite. The 333k-atom E2E takes ~10 min on CI's CPU renderer.
test.each([
  [`pull_request`, ``],
  [`push`, `1`],
  [`workflow_dispatch`, `1`],
])(`performance jobs on %s set source E2E MATTERVIZ_PERF=%j`, (event_name, expected) => {
  for (const workflow of [`CI`, `Publish`]) {
    expect(eval_expr(jobs.performance.if, { github: { event_name, workflow } })).toBe(
      workflow === `CI`,
    )
  }
  const env = jobs[`e2e-source`].steps.find(({ run }) => run?.includes(`playwright test`))?.env
  const expression = env?.MATTERVIZ_PERF?.slice(3, -2) ?? ``
  expect(eval_expr(expression, { github: { event_name } })).toBe(expected)
})

// Past CI runs (newest first) as [run id, head repo, E2E gate conclusion, event (default
// pull_request)]; run 100 is this one. `shard failed` is a still-running run whose E2E shard
// already failed, `running` one without a failure yet, `skipped` one whose gate skipped E2E
// (its aggregator still reports success). `changed` lists the files changed since the passing
// run's head (sha-<id>): only unit tests and root docs let a push skip E2E
const fork = `someone/matterviz`
const own = `janosh/matterviz`
type PastRun = [number, string, string, string?]
const tests_only = [`tests/vitest/a.test.ts`, `readme.md`]
// oxfmt-ignore
test.each<[string, string | undefined, PastRun[], boolean, (string[] | `fail`)?]>([
  [`opened`, `opened`, [[3, own, `success`]], true],
  [`merge to main`, undefined, [[3, own, `success`]], true],
  [`first push, nothing decided yet`, `synchronize`, [], true],
  [`last decided gate passed`, `synchronize`, [[3, own, `success`], [2, own, `failure`]], false],
  [`last decided gate failed`, `synchronize`, [[3, own, `failure`], [2, own, `success`]], true],
  // cancelled runs, this run and a fork's same-named branch decide nothing; older runs do
  [`cancelled after a pass`, `synchronize`, [[9, own, `cancelled`], [3, own, `success`]], false],
  [`cancelled after a failure`, `synchronize`, [[9, own, `cancelled`], [3, own, `failure`]], true],
  [`only the current run`, `synchronize`, [[100, own, `success`]], true],
  [`a fork's same-named branch`, `synchronize`, [[4, fork, `success`], [3, own, `failure`]], true],
  // a manually dispatched full run decides like a PR run; other events (push) decide nothing
  [`a dispatched run failed`, `synchronize`, [[5, own, `failure`, `workflow_dispatch`], [3, own, `success`]], true],
  [`a dispatched run passed`, `synchronize`, [[5, own, `success`, `workflow_dispatch`], [3, own, `failure`]], false],
  [`a push run`, `synchronize`, [[5, own, `failure`, `push`], [3, own, `success`]], false],
  // a failed E2E shard decides before the run completes; a running run without one doesn't
  [`a running run whose shard failed`, `synchronize`, [[9, own, `shard failed`], [3, own, `success`]], true],
  [`a running run without failures`, `synchronize`, [[9, own, `running`], [3, own, `success`]], false],
  // a run that skipped E2E passed nothing: look past it to the last run that really ran it
  [`skipped after a pass`, `synchronize`, [[9, own, `skipped`], [3, own, `success`]], false],
  [`skipped after a failure`, `synchronize`, [[9, own, `skipped`], [3, own, `failure`]], true],
  [`only skipped runs`, `synchronize`, [[9, own, `skipped`]], true],
  // a pass only covers its own head: anything a browser test can see reruns E2E
  [`source changed since the pass`, `synchronize`, [[3, own, `success`]], true, [...tests_only, `src/lib/x.ts`]],
  [`e2e tests changed since the pass`, `synchronize`, [[3, own, `success`]], true, [`tests/playwright/x.test.ts`]],
  [`a demo page changed since the pass`, `synchronize`, [[3, own, `success`]], true, [`src/routes/x/+page.md`]],
  [`over 300 changed files`, `synchronize`, [[3, own, `success`]], true, [`TRUNCATED`]],
  [`the pass's head was force-pushed away`, `synchronize`, [[3, own, `success`]], true, `fail`],
])(`e2e-gate decides whether E2E runs: %s`, (_label, action, runs, expected, changed = tests_only) => {
  const [step] = jobs[`e2e-gate`].steps
  const scratch = mkdtempSync(join(tmpdir(), `matterviz-e2e-gate-`))
  onTestFinished(() => rmSync(scratch, { recursive: true, force: true }))
  // GitHub's API as JSON files, filtered by the workflow's own --jq expressions via real jq
  const workflow_runs = runs.map(([id, full_name, , event = `pull_request`]) => ({
    id,
    event,
    head_sha: `sha-${id}`,
    head_repository: { full_name },
  }))
  writeFileSync(join(scratch, `runs.json`), JSON.stringify({ workflow_runs }))
  for (const [id, , conclusion] of runs) {
    const running = conclusion === `shard failed` || conclusion === `running`
    const shards = running ? null : conclusion
    const jobs_json = [
      { name: `Unit tests`, conclusion: `failure` }, // non-E2E failures decide nothing
      { name: `E2E production (shard 8/8)`, conclusion: shards },
      { name: `E2E source inspection`, conclusion: shards },
      // the aggregator passes when E2E was skipped on purpose
      { name: `E2E tests (shard 1/4)`, conclusion: conclusion === `skipped` ? `success` : shards },
    ]
    if (conclusion === `shard failed`) jobs_json[1].conclusion = `failure`
    writeFileSync(join(scratch, `jobs-${id}.json`), JSON.stringify({ jobs: jobs_json }))
  }
  const files = changed === `fail` ? [] : changed.map((filename) => ({ filename }))
  // TRUNCATED stands in for GitHub's 300-file cap
  const padded = changed !== `fail` && changed.includes(`TRUNCATED`) ? Array(300).fill(files[0]) : files
  writeFileSync(join(scratch, `compare.json`), JSON.stringify({ files: padded }))
  // logs each call's endpoint, then answers with jq over the matching file
  const gh_stub = `gh() {
    echo "$1 $2 $3" >> "${scratch}/calls"
    if [[ "$2" == */jobs?per_page=100 ]]; then id="\${2%/jobs?per_page=100}"; jq -r "$4" "${scratch}/jobs-\${id##*/}.json"; return; fi
    if [[ "$2" == */compare/* ]]; then ${changed === `fail` ? `return 1` : `jq -r "$4" "${scratch}/compare.json"; return`}; fi
    jq -r "$4" "${scratch}/runs.json"
  }`
  const output_file = join(scratch, `output`)
  writeFileSync(output_file, ``)
  const { status, stderr } = spawnSync(`bash`, [`-e`, `-c`, `${gh_stub}\n${step.run}`], {
    encoding: `utf8`,
    env: {
      ...process.env,
      ACTION: action ?? ``,
      HEAD_REPO: own,
      HEAD_REF: `feature`,
      GITHUB_REPOSITORY: own,
      GITHUB_RUN_ID: `100`,
      HEAD_SHA: `head`,
      GITHUB_OUTPUT: output_file,
    },
  })
  expect(status, stderr).toBe(0)
  expect(readFileSync(output_file, `utf8`)).toBe(`run=${expected}\n`)
  // only pushes ask the API: runs of this branch, then the jobs of each PR or
  // dispatched run until one decides
  const calls = action === `synchronize` ? readFileSync(join(scratch, `calls`), `utf8`) : ``
  const listed = runs.filter(
    ([id, repo, , event = `pull_request`]) =>
      id !== 100 && repo === own && [`pull_request`, `workflow_dispatch`].includes(event),
  )
  const decided = listed.findIndex(([, , gate]) =>
    [`success`, `failure`, `shard failed`].includes(gate),
  )
  const queried = listed.slice(0, decided === -1 ? listed.length : decided + 1)
  const passed = decided !== -1 && listed[decided][2] === `success`
  expect(calls.trim().split(`\n`).filter(Boolean)).toStrictEqual(
    action === `synchronize`
      ? [
          `api repos/${own}/actions/workflows/ci.yml/runs?branch=feature&per_page=30 --jq`,
          ...queried.map(([id]) => `api repos/${own}/actions/runs/${id}/jobs?per_page=100 --jq`),
          // a pass then asks what changed since its head
          ...(passed ? [`api repos/${own}/compare/sha-${listed[decided][0]}...head --jq`] : []),
        ]
      : [],
  )
})

test.each([
  [`preview`, true],
  [`source`, true],
  [undefined, false],
] as const)(
  `browser mode %s preserves source-inspection coverage and renderer selection (CI=%s)`,
  async (mode, is_ci) => {
    vi.stubEnv(`MATTERVIZ_E2E_MODE`, mode)
    vi.stubEnv(`CI`, String(is_ci))
    vi.resetModules()
    const { default: config } = await import(`../../playwright.config.ts`)
    expect(config.use.channel).toBe(`chromium`)
    if (is_ci)
      expect(config.workers, `software GPU tests must not overlap on a CI runner`).toBe(1)
    const install_args = setup_action.runs.steps
      .find(({ run }) => run?.includes(`playwright install`))
      ?.run.split(/\s+/)
    // The selected channel needs full Chromium, which --only-shell omits.
    expect(install_args).toContain(`chromium`)
    expect(install_args).not.toContain(`--only-shell`)
    for (const job of [`e2e-source`, `e2e-test-shards`]) {
      const setup = jobs[job].steps.find(({ uses }) => uses === `./.github/actions/setup`)
      expect(setup?.with?.chromium).toBe(true)
      // the last one: a `--list` step before it only picks the shard's tests
      const test_command = jobs[job].steps.findLast(({ run }) =>
        run?.includes(`playwright test`),
      )?.run
      expect(test_command).toMatch(/^xvfb-run -a /)
      expect(test_command?.split(/\s+/)).toContain(`--headed`)
    }
    for (const argument of [
      `--use-webgpu-adapter=swiftshader`,
      `--use-vulkan=swiftshader`,
      `--use-angle=swiftshader`,
      `--disable-vulkan-surface`,
    ])
      expect(config.use.launchOptions.args.includes(argument), argument).toBe(is_ci)
    // These suites import /src/ modules directly or inspect live scene registries through helpers.
    const source_files = [`structure/host-tool`]
    for (const file of source_files) {
      const filename = `tests/playwright/${file}.test.ts`
      expect(config.grepInvert?.test(`${filename} example test`) ?? false).toBe(
        mode === `preview`,
      )
      expect(config.grep?.test(`${filename} example test`) ?? false).toBe(mode === `source`)
    }
    const module_request_test = `spectral/phonon-mode-explorer.test.ts fixture loading race @source`
    expect(config.grepInvert?.test(module_request_test) ?? false).toBe(mode === `preview`)
    expect(config.grep?.test(module_request_test) ?? false).toBe(mode === `source`)
    expect(
      config.grep?.test(`spectral/phonon-mode-explorer.test.ts renders controls`) ?? false,
    ).toBe(false)
    expect(config.grepInvert?.test(`tests/playwright/plot/bar-plot.test.ts`) ?? false).toBe(
      false,
    )
    expect(config.webServer.command).toContain(mode === `preview` ? `vp preview` : `vp dev`)
  },
)

const { jobs: release_jobs } = parse_yaml(
  readFileSync(`.github/workflows/publish.yml`, `utf8`),
) as {
  jobs: Record<
    string,
    {
      if?: string
      needs?: string | string[]
      environment?: string
      steps: { run?: string; env?: { PASSED: string } }[]
    }
  >
}

test(`release builds overlap CI while every publisher waits for CI and all artifacts`, () => {
  const packages = Object.keys(release_jobs).filter((name) => name.startsWith(`package_`))
  expect(packages).toHaveLength(5)
  for (const name of packages) expect(release_jobs[name].needs).toBe(`prepare`)
  const publishers = Object.keys(release_jobs).filter((name) => name.startsWith(`publish_`))
  expect(publishers).toHaveLength(3)
  // publishers wait on release_gate, which fails unless CI passed (reused from main or run
  // here) and every artifact built: gating on ci directly would publish when ci is skipped by
  // a cancelled ci_status
  const gate = release_jobs.release_gate
  expect(new Set(gate.needs)).toStrictEqual(new Set([`ci_status`, `ci`, ...packages]))
  for (const name of publishers) {
    // the matterviz wheel loads its own matterviz-anywidget version from npm, so PyPI waits
    // for publish_npm, which waits for release_gate
    const upstream = name === `publish_pypi` ? `publish_npm` : `release_gate`
    expect(release_jobs[name].needs).toStrictEqual([`prepare`, upstream])
    const if_gate = (result: string) =>
      eval_expr(release_jobs[name].if?.slice(3, -2) ?? ``, {
        needs: { [upstream]: { result } },
        cancelled: () => false,
      })
    expect([`success`, `failure`, `skipped`].map(if_gate), name).toStrictEqual([
      true,
      false,
      false,
    ])
  }
  expect(new Set(release_jobs.finalize.needs)).toStrictEqual(
    new Set([`prepare`, ...publishers]),
  )
  // only PyPI's token is minted in an environment, whose rules say which refs may publish
  expect(publishers.map((name) => release_jobs[name].environment)).toStrictEqual(
    publishers.map((name) => (name === `publish_pypi` ? `pypi` : undefined)),
  )
  // the wheel is imported from a clean install before it is uploaded as an artifact
  const python_steps = release_jobs.package_python.steps.map((step) => step.run ?? ``)
  expect(
    python_steps.some((run) => /uv run --isolated --no-project .*--with "\$wheel"/.test(run)),
  ).toBe(true)

  // CI counts as passed when it ran here, or ci_status reused a passing run and skipped it
  const expression = gate.steps[0].env?.PASSED.slice(3, -2) ?? ``
  const passed = (results: Record<string, string>, reused = `false`) =>
    eval_expr(expression, {
      needs: {
        ci_status: { result: `success`, outputs: { passed: reused } },
        ci: { result: `success` },
        ...Object.fromEntries(packages.map((name) => [name, { result: `success` }])),
        ...Object.fromEntries(
          Object.entries(results).map(([name, result]) => [name, { result }]),
        ),
      },
    })
  expect(passed({})).toBe(true)
  expect(passed({ ci: `skipped` }, `true`)).toBe(true)
  expect(passed({ ci: `skipped` })).toBe(false)
  for (const name of [`ci_status`, `ci`, ...packages])
    for (const result of [`failure`, `cancelled`, `skipped`])
      expect(passed({ [name]: result }), `${name}: ${result}`).toBe(false)
})

test.each(
  [`publish_npm`, `publish_pypi`].flatMap((job) =>
    [true, false].map((dry_run) => [job, dry_run] as const),
  ),
)(`%s dry_run=%s keeps version-conflict overrides out of real releases`, (job, dry_run) => {
  const script = release_jobs[job].steps.find((step) => step.run)?.run
  if (!script) throw new Error(`Missing publish script: ${job}`)
  const scratch = mkdtempSync(join(tmpdir(), `matterviz-publish-`))
  onTestFinished(() => rmSync(scratch, { recursive: true, force: true }))
  mkdirSync(join(scratch, `release`))
  for (const dist of [
    `matterviz_jupyterlab-0.7.0-py3-none-any.whl`,
    `matterviz-0.7.0-py3-none-any.whl`,
    `matterviz-0.7.0.tar.gz`,
  ])
    writeFileSync(join(scratch, `release`, dist), `dist`)
  // Stub network commands, then execute the actual workflow shell and inspect its arguments.
  const { status, stdout, stderr } = spawnSync(
    `bash`,
    [
      `-e`,
      `-c`,
      `vp() { if [ "$1" = dlx ]; then printf '%s\\n' "$@"; fi; }; uv() { printf '%s\\n' "$@"; };\n${script}`,
    ],
    {
      cwd: scratch,
      encoding: `utf8`,
      env: {
        ...process.env,
        DRY_RUN: String(dry_run),
        RELEASE_VERSION: `0.7.0`,
        PACKAGE_NAME: `matterviz`,
      },
    },
  )
  expect(status, stderr).toBe(0)
  const args = stdout.trim().split(`\n`)
  expect(args.includes(`--dry-run`)).toBe(dry_run)
  expect(args.includes(`--force`)).toBe(job === `publish_npm` && dry_run)
  expect(args.includes(`--check-url`)).toBe(job === `publish_pypi` && !dry_run)
  if (job === `publish_pypi`) {
    // both Python packages upload together: the labextension wheel and matterviz wheel + sdist
    expect(args).toStrictEqual(
      expect.arrayContaining([
        `--trusted-publishing`,
        `always`,
        `release/matterviz_jupyterlab-0.7.0-py3-none-any.whl`,
        `release/matterviz-0.7.0-py3-none-any.whl`,
        `release/matterviz-0.7.0.tar.gz`,
      ]),
    )
  }
})

test(`PLAYWRIGHT_PORT moves the e2e server off the default port`, async () => {
  vi.stubEnv(`PLAYWRIGHT_PORT`, `3123`)
  vi.resetModules()
  const { default: config } = await import(`../../playwright.config.ts`)
  expect(config.webServer.port).toBe(3123)
  expect(config.webServer.command).toMatch(/--port 3123$/)
})

// A reused server on the port may be another repo's dev server.
test.each([
  [`<script src="https://analytics.re4vive.com/js/pa-_7uDJA7FDA4qVgnsG2pFc.js">`, false],
  [`<script data-domain="svelte-widgets.janosh.dev">`, true],
])(`e2e global setup rejects a server serving %s: %s`, async (html, rejects) => {
  vi.stubGlobal(`fetch`, async () => new Response(html))
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const { default: global_setup } = await import(`../playwright/global-setup.ts`)
  const setup = global_setup({ webServer: { port: 3005 } })
  if (rejects) await expect(setup).rejects.toThrow(`serves another app, not matterviz`)
  else await expect(setup).resolves.toBeUndefined()
})
