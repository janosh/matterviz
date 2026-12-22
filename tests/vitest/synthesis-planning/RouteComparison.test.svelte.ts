import type { PhaseData } from '#lib/convex-hull/index.ts'
import ReactionSlicePlot from '#lib/synthesis-planning/ReactionSlicePlot.svelte'
import RouteComparison from '#lib/synthesis-planning/RouteComparison.svelte'
import RouteTable from '#lib/synthesis-planning/RouteTable.svelte'
import { plan_synthesis } from '#lib/synthesis-planning/plan.ts'
import type { SynthesisRoute } from '#lib/synthesis-planning/types.ts'
import { tick } from 'svelte'
import { expect, onTestFinished, test, vi } from 'vite-plus/test'
import {
  bind_props,
  doc_query,
  mount_in_test,
  set_select,
  trigger_resize_observer,
} from '../setup.ts'
import { load_json } from '../test-fixtures.ts'

const base = plan_synthesis({
  entries: load_json<PhaseData[]>(`src/site/synthesis-planning/Ba-Ti-C-O.json.gz`),
  target: `BaTiO3`,
  max_routes: 1,
}).routes[0]
const routes: SynthesisRoute[] = Array.from({ length: 5 }, (_, idx) => ({
  ...base,
  id: `route-${idx}`,
  reaction: { ...base.reaction, equation: `Route ${idx}` },
}))

test(`shortlisting is limited to four, independent of the viewed route, and survives stale ids`, async () => {
  const state = $state({
    routes,
    shortlist_ids: [`stale`, routes[0].id],
    selected_route_id: routes[4].id,
    comparison_options: {},
  })
  mount_in_test(RouteComparison, bind_props({}, state))
  await tick()
  const comparison = doc_query(`.cell-preview`)
  expect(comparison.style.getPropertyValue(`--max-cell-lines`)).toBe(`8`)
  state.comparison_options = { max_cell_lines: 3 }
  await tick()
  expect(comparison.style.getPropertyValue(`--max-cell-lines`)).toBe(`3`)
  const select = doc_query<HTMLSelectElement>(`select`)
  for (const route of routes.slice(1, 4)) {
    set_select(select, route.id)
    await tick()
  }
  expect(state.shortlist_ids).toEqual(
    routes.slice(0, 4).map(({ id: identifier }) => identifier),
  )
  expect(state.selected_route_id).toBe(routes[4].id)
  expect(select.disabled).toBe(true)
  expect(
    document.querySelector(`[id="${select.getAttribute(`aria-describedby`)}"]`)?.textContent,
  ).toContain(`Remove a route`)
  doc_query<HTMLButtonElement>(`button[aria-pressed]`).click()
  await tick()
  expect(state.selected_route_id).toBe(routes[0].id)
  doc_query<HTMLButtonElement>(`button[aria-label^="Remove"]`).click()
  await tick()
  expect(select.disabled).toBe(false)
  expect(state.selected_route_id).toBe(routes[0].id)
  expect(state.shortlist_ids).toHaveLength(3)
  state.routes = routes.slice(4)
  await tick()
  expect(document.querySelector(`table`)).toBeNull()
  expect(select.options).toHaveLength(2)
})

test(`comparison explains weighted tradeoffs, two-step adjustments, downhill windows and missing guidance`, async () => {
  const better: SynthesisRoute = {
    ...routes[0],
    score: 4,
    score_breakdown: {
      selectivity: 3,
      inverse_hull: 0,
      driving_force: 0,
      competition: 0,
      practicality: 1,
      simplicity: 0,
    },
    thermodynamics: { ...base.thermodynamics, downhill_windows: [[0, 1480]] },
  }
  const alternative: SynthesisRoute = {
    ...routes[1],
    kind: `two_step`,
    reaction: { ...base.reaction, energy_per_atom: -0.02 },
    intermediate_step: {
      recipe: base.recipe,
      selectivity: base.selectivity,
      reaction: {
        ...base.reaction,
        reactants: [],
        equation: `Intermediate synthesis`,
        energy_per_atom: 0.01,
      },
      thermodynamics: {
        ...base.thermodynamics,
        temperature: 300,
        partial_pressures: { O2: 0.2 },
        downhill_windows: [[0, 2000]],
      },
    },
    score: 2,
    score_breakdown: { ...better.score_breakdown, practicality: 2 },
    thermodynamics: {
      ...base.thermodynamics,
      temperature: 1000,
      partial_pressures: { CO2: 0.01 },
      downhill_windows: [],
    },
  }
  mount_in_test(RouteComparison, {
    routes: [better, alternative],
    shortlist_ids: [better.id, alternative.id],
  })
  await tick()
  const row_values = (label: string) =>
    [...document.querySelectorAll(`tbody tr`)].find((row) =>
      row.querySelector(`th`)?.textContent?.startsWith(label),
    )?.textContent
  expect(row_values(`Weighted score`)).toContain(`Practicality adds 1 to the weighted score.`)
  expect(row_values(`Weighted score`)).toContain(
    `Multi-step adjustment subtracts 3 from the weighted score.`,
  )
  expect(row_values(`Multi-step adjustment`)).toContain(`−3.00`)
  // wiring only: describe_downhill_windows' wording is tested in synthesis-planning.test
  expect(row_values(`Downhill window`)).toContain(`downhill up to 1480 K`)
  expect(document.querySelector(`thead`)?.textContent).toContain(
    `Step 1: Intermediate synthesis`,
  )
  expect(row_values(`Reaction energy`)).toContain(
    `Step 1: 10 — uphill\nStep 2: −20 — downhill`,
  )
  expect(row_values(`Model conditions`)).toContain(
    `Step 1: 300 K; O2: 0.2 bar\nStep 2: 1000 K; CO2: 0.01 bar`,
  )
  expect(row_values(`Handling`)).toContain(`Step 1: No handling notes in the available data.`)
  expect(row_values(`Handling`)).toContain(base.practicality.notes[0])
  expect(row_values(`Firings`)).toContain(`adjustment accounts for the first firing`)
  expect(document.querySelector(`button.cell-preview`)).toBeNull()
  const scroll_height = vi
    .spyOn(HTMLElement.prototype, `scrollHeight`, `get`)
    .mockReturnValue(200)
  const client_height = vi
    .spyOn(HTMLElement.prototype, `clientHeight`, `get`)
    .mockReturnValue(80)
  onTestFinished(() => {
    scroll_height.mockRestore()
    client_height.mockRestore()
  })
  trigger_resize_observer(doc_query(`.cell-preview`))
  await tick()
  const preview = doc_query<HTMLButtonElement>(`button.cell-preview`)
  preview.focus()
  await vi.waitFor(() => {
    const popup = document.querySelector(`[role="dialog"]`)
    expect(popup?.textContent).toBe(preview.textContent)
    expect(preview.getAttribute(`aria-expanded`)).toBe(`true`)
  })
  expect(document.querySelectorAll(`tbody tr`)).toHaveLength(16)
})

test.each([0, -2])(
  `equal %s scores identify ties even with zero or negative weighted contributions`,
  async (contribution) => {
    const tied = routes
      .slice(0, 2)
      .map((route) => ({
        ...route,
        score: contribution,
        score_breakdown: {
          selectivity: contribution,
          inverse_hull: 0,
          driving_force: 0,
          competition: 0,
          practicality: 0,
          simplicity: 0,
        },
      }))
    mount_in_test(RouteComparison, {
      routes: tied,
      shortlist_ids: tied.map(({ id: identifier }) => identifier),
    })
    await tick()
    const cells = [...document.querySelectorAll(`tbody tr:first-child td`)]
    expect(cells).toHaveLength(2)
    for (const cell of cells) expect(cell.textContent).toContain(`Tied for highest score`)
  },
)

test(`route table sorts downhill windows by their lowest temperature, never-downhill last`, async () => {
  const windows: [number, number][][] = [[[1105, 2000]], [], [[300, 2000]], [[0, 1480]]]
  mount_in_test(RouteTable, {
    routes: windows.map((downhill_windows, idx) => ({
      ...routes[idx],
      thermodynamics: { ...base.thermodynamics, downhill_windows },
    })),
  })
  const header = doc_query(`th[data-col-id="downhill"]`)
  const cell_texts = () =>
    [...document.querySelectorAll(`td[data-col="Downhill window"]`)].map((cell) =>
      cell.textContent?.trim(),
    )
  // alphabetically `downhill up to 1480 K` would come right after `downhill from 300 K`
  const downhill = [`downhill up to 1480 K`, `downhill from 300 K`, `downhill from 1105 K`]
  // no `better` direction: the first click sorts descending, the second ascending
  for (const order of [downhill.toReversed(), downhill]) {
    header.click()
    await tick()
    expect(cell_texts()).toEqual([...order, `never downhill between 0 and 2000 K`])
  }
})

test(`route table selects a clicked row without remounting the others`, async () => {
  mount_in_test(RouteTable, { routes })
  const rows_before = [...document.querySelectorAll<HTMLElement>(`tbody tr`)]
  expect(rows_before).toHaveLength(routes.length)
  rows_before[2].click()
  await tick()
  for (const [idx, row] of [...document.querySelectorAll(`tbody tr`)].entries()) {
    expect(row).toBe(rows_before[idx])
    expect(row.classList.contains(`selected`)).toBe(idx === 2)
  }
})

// The slice is a pseudo-binary to -quaternary hull over 2 to 4 solid precursors (gases are no
// corners); with fewer there's no hull to draw
const solids = base.reaction.reactants.filter(({ phase }) => !phase.is_gas)
test.each([
  [`all precursors`, base.reaction.reactants, 1],
  [`one solid precursor`, solids.slice(0, 1), 0],
])(`reaction slice plot with %s draws %i hulls`, async (_name, reactants, n_hulls) => {
  mount_in_test(ReactionSlicePlot, {
    route: { ...base, reaction: { ...base.reaction, reactants } },
  })
  await tick()
  const hulls = `.convex-hull-2d, .convex-hull-3d, .convex-hull-4d`
  if (n_hulls) await vi.waitFor(() => doc_query(hulls))
  expect(document.querySelectorAll(hulls)).toHaveLength(n_hulls)
})

// The x axis is the fraction of the hull's second element, in code-unit order (NH4H2PO4 before
// Na2CO3) rather than the reaction's localeCompare order (Na2CO3 first)
test.each([
  [[`Na2CO3`, `NH4H2PO4`], `Na2CO3`],
  [[`BaCO3`, `TiO2`], `TiO2`],
])(`reaction slice of %o labels its x axis with %s`, async (formulas, x_formula) => {
  const reactants = solids.map((species, idx) => ({
    ...species,
    phase: { ...species.phase, formula: formulas[idx] },
  }))
  mount_in_test(ReactionSlicePlot, {
    route: {
      ...base,
      reaction: { ...base.reaction, reactants },
      selectivity: { ...base.selectivity, competitors: [] },
    },
  })
  await vi.waitFor(() => doc_query(`.x-label`))
  expect(doc_query(`.x-label`).textContent).toContain(`Atom fraction of ${x_formula} in`)
})

// The slice's hull hides its info pane on top of whatever controls the caller hides
test.each([
  [undefined, [`.hull-export-toggle`, `.legend-controls-btn`]],
  [{ hidden: [`export-pane` as const] }, [`.legend-controls-btn`]],
])(`reaction slice with show_controls=%j shows only %j`, async (show_controls, shown) => {
  mount_in_test(ReactionSlicePlot, { route: base, show_controls })
  await vi.waitFor(() => doc_query(`.legend-controls-btn`))
  const toggles = [`.info-btn`, `.hull-export-toggle`, `.legend-controls-btn`]
  expect(toggles.filter((sel) => document.querySelector(sel))).toEqual(shown)
})
