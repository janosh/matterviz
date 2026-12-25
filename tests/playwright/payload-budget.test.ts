import { type Browser, expect, type Request, test } from '@playwright/test'
import { globSync } from 'node:fs'
import process from 'node:process'
import { load_all_demos } from './helpers.ts'

// Payload budget per demo route: bytes and requests a visitor downloads on load plus scrolling
// to the bottom so every LazyMount mounts. Catches demos that ship far more data than they need
// (/convex-hull downloaded 192 MB before its hull datasets were compacted in #494).
// Bytes are encoded response bodies: `vp preview` gzips like GitHub Pages does, so they track
// what users download. Data only fetched on a click (e.g. the quinary stats dataset) is excluded.

// The dev server serves unbundled, uncompressed modules, so its numbers mean nothing here
test.skip(
  process.env.MATTERVIZ_E2E_MODE !== `preview`,
  `payload budgets apply to the production build (MATTERVIZ_E2E_MODE=preview)`,
)

// Every demo route, from the same +page files src/site/state.svelte.ts globs for the nav:
// (hide) routes and group segments dropped; /test, /404 and the [slug] element pages aren't demos.
const demo_routes = globSync(`**/+page.{svelte,md}`, {
  cwd: `${import.meta.dirname}/../../src/routes`,
})
  .filter((file) => !file.includes(`(hide)`))
  .map((file) => {
    const segments = file.split(`/`).slice(0, -1)
    return `/${segments.filter((segment) => !segment.startsWith(`(`)).join(`/`)}`
  })
  .filter((route) => !/^\/(?:test|404|\[slug\])(?:\/|$)/.test(route))
  .toSorted()

// Budget = HEADROOM x MB measured after #496 made symmetry analysis on-demand (production build,
// Chromium, 1280x720). Routes not listed measured at most 1 MB and get BASELINE. When a
// deliberate change outgrows its budget, re-measure (the failure prints the numbers) and update. Bytes only: request counts
// swing with the environment (/acknowledgements made 162 requests locally, 255 in CI, mostly
// element photos loading as the page scrolls), so the failure lists them but they don't gate.
const HEADROOM = 1.5
const BASELINE = 1
// oxfmt-ignore
const measured: Record<string, number> = {
  '/': 2.35,
  '/acknowledgements': 1.59,
  '/convex-hull': 2.52,
  '/convex-hull/chempot-diagram': 1.53,
  '/convex-hull/synthesis-planning': 1.26,
  '/guides/external-apis': 1.65,
  '/neb': 1.18,
  '/plot/binned-scatter': 1.17,
  '/spectral/bands': 1.41,
  '/spectral/bands-and-dos': 1.42,
  '/spectral/brillouin-bands-dos': 1.5,
  '/spectral/brillouin-zone': 1.76,
  '/spectral/electronic-structure': 1.51,
  '/spectral/fermi-surface': 1.09,
  '/spectral/ir-raman': 1.34,
  '/spectral/phonon-mode-explorer': 1.33,
  '/structure': 1.28,
  '/structure/bond-angles': 1.24,
  '/structure/coordination': 1.24,
  '/structure/gallery': 1.26,
  '/structure/host-tool': 1.27,
  '/structure/interface': 1.17,
  '/structure/isosurface': 1.19,
  '/structure/multi-volume': 1.67,
  '/structure/polyhedra': 1.24,
  '/structure/rdf': 1.25,
  '/structure/slab': 1.17,
  '/structure/symmetry': 2.07,
  '/structure/vectors': 1.17,
  '/structure/wulff': 1.62,
  '/structure/xrd': 2.1,
  '/trajectory': 2.65,
  '/trajectory/render': 1.26,
}

test(`payload: demo routes are enumerated and every measurement names one`, () => {
  expect(demo_routes).toContain(`/convex-hull`)
  expect(demo_routes.length).toBeGreaterThan(50)
  expect(Object.keys(measured).filter((route) => !demo_routes.includes(route))).toEqual([])
})

// Loads and scrolls a route in a browser context of its own, so nothing is cached yet
async function check_budget(browser: Browser, route: string): Promise<void> {
  const context = await browser.newContext()
  const in_flight = new Set<Request>()
  let last_activity = performance.now()
  const responses: Promise<{ url: string; bytes: number }>[] = []
  const settle = (request: Request) => {
    in_flight.delete(request)
    last_activity = performance.now()
  }
  // context-level events also cover requests from web workers
  context.on(`request`, (request) => {
    in_flight.add(request)
    last_activity = performance.now()
  })
  context.on(`requestfailed`, settle)
  // Stops before the totals are summed: a request finishing after that would ask for its
  // size as the browser closes, an unhandled rejection that fails the run outside any test
  let collecting = true
  context.on(`requestfinished`, (request) => {
    settle(request)
    const url = request.url()
    if (!collecting || !url.startsWith(`http`)) return // data: and blob: download nothing
    responses.push(request.sizes().then((sizes) => ({ url, bytes: sizes.responseBodySize })))
  })
  // nothing in flight for a full second
  const network_quiet = () =>
    expect
      .poll(() => in_flight.size === 0 && performance.now() - last_activity > 1000, {
        intervals: [250],
        timeout: 60_000,
      })
      .toBe(true)

  const page = await context.newPage()
  // a route missing from the build would pass on its small 404 page
  const response = await page.goto(route)
  expect(response?.ok(), `${route} answered ${response?.status()}`).toBe(true)
  // A cursor resting mid-page, as under CI's Xvfb: scrolling demos under it fires hover
  // events, which must not pull in data meant for interaction (the symmetry WASM)
  await page.mouse.move(640, 360)
  await network_quiet()
  await load_all_demos(page)
  await network_quiet()
  // a demo whose import failed swaps its placeholder for this alert and downloads nothing
  await expect(page.locator(`.lazy-mount > p[role="alert"]`), route).toHaveCount(0)

  collecting = false
  const finished = await Promise.all(responses)
  const total_mb = finished.reduce((sum, { bytes }) => sum + bytes, 0) / 1e6
  const measured_mb = measured[route] ?? BASELINE
  const largest = finished
    .toSorted((resp_a, resp_b) => resp_b.bytes - resp_a.bytes)
    .slice(0, 10)
    .map(({ url, bytes }) => `${(bytes / 1e6).toFixed(2)} MB ${url}`)
    .join(`\n`)
  const summary = `${route}: ${total_mb.toFixed(2)} MB in ${finished.length} requests. Largest:\n${largest}`
  // soft: the test goes on to report the other routes it loads
  expect.soft(total_mb, summary).toBeLessThanOrEqual(HEADROOM * measured_mb)
  await context.close()
}

// A route's load is mostly the 2 quiet seconds it waits for stragglers, so each test loads a
// few at once
const ROUTES_PER_TEST = 5
for (let start = 0; start < demo_routes.length; start += ROUTES_PER_TEST) {
  const routes = demo_routes.slice(start, start + ROUTES_PER_TEST)
  test(`payload: ${routes.join(` `)}`, async ({ browser }) => {
    await Promise.all(routes.map((route) => check_budget(browser, route)))
  })
}
