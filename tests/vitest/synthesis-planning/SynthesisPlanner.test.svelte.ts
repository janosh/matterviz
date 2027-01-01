import type { PhaseData } from '#lib/convex-hull/index.ts'
import RecipeCard from '#lib/synthesis-planning/RecipeCard.svelte'
import * as hull_thermo from '#lib/convex-hull/thermodynamics.ts'
import * as hull_helpers from '#lib/convex-hull/helpers.ts'
import SynthesisPlanner from '#lib/synthesis-planning/SynthesisPlanner.svelte'
import { plan_synthesis } from '#lib/synthesis-planning/plan.ts'
import type {
  SynthesisConditions,
  SynthesisPlan,
  SynthesisPlanRequest,
} from '#lib/synthesis-planning/types.ts'
import { type ComponentProps, mount, tick, unmount } from 'svelte'
import { expect, onTestFinished, test, vi } from 'vite-plus/test'
import { type_into, bind_props, doc_query, install_stub_worker, set_input } from '../setup.ts'
import { load_json } from '../test-fixtures.ts'

const entries = load_json<PhaseData[]>(`src/site/synthesis-planning/Ba-Ti-C-O.json.gz`)
type PlanMessage = { id: number; input: SynthesisPlanRequest; options: undefined }
const mount_planner = (props: Partial<ComponentProps<typeof SynthesisPlanner>> = {}): void => {
  const component = mount(SynthesisPlanner, {
    target: document.body,
    props: bind_props({ entries, target: `BaTiO3` }, props),
  })
  onTestFinished(() => unmount(component))
}
// Stubbed clipboard; `deny` clicks `button` with writeText rejected, which must show on the
// button instead of rejecting unhandled (it used to keep reading `Copied`)
const stub_clipboard = () => {
  const write_text = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal(`navigator`, { clipboard: { writeText: write_text } })
  onTestFinished(() => void vi.unstubAllGlobals())
  const deny = async (button: HTMLButtonElement): Promise<void> => {
    write_text.mockRejectedValueOnce(new DOMException(`denied`, `NotAllowedError`))
    const error_spy = vi.spyOn(console, `error`).mockImplementation(() => {})
    button.click()
    await vi.waitFor(() => expect(button.textContent?.trim()).toBe(`Copy failed`))
    error_spy.mockRestore()
  }
  return { write_text, deny }
}

// First mount pays for planning plus the 3D hull's threlte setup: ~1.3 s locally but ~5 s on
// a loaded CI runner
test(`opens the system hull on demand and keeps the reaction title above its plot`, async () => {
  const hull_compute = vi.spyOn(hull_thermo, `compute_lower_hull_nd`)
  const build_overlay = vi.spyOn(hull_helpers, `build_hull_overlay`)
  const process_entries = vi.spyOn(hull_thermo, `process_hull_entries`)
  mount_planner({
    entries: entries.map((entry) => ({ ...entry, correction: -1 })),
    comparison_options: { max_cell_lines: 5 },
  })
  await vi.waitFor(() => expect(document.querySelector(`.system-hull`)).not.toBeNull())
  expect(doc_query(`.cell-preview`).style.getPropertyValue(`--max-cell-lines`)).toBe(`5`)
  expect(document.querySelector(`.system-hull > [role="application"]`)).toBeNull()
  const details = doc_query<HTMLDetailsElement>(`.system-hull`)
  details.open = true
  details.dispatchEvent(new Event(`toggle`))
  await vi.waitFor(
    () => {
      const hull = document.querySelector<HTMLElement>(`.system-hull > [role="application"]`)
      expect(hull).not.toBeNull()
      const slice = document.querySelector<HTMLElement>(`.detail-left .convex-hull-2d`)
      expect(slice?.style.getPropertyValue(`--hull-title-top`)).toBe(`0`)
    },
    { timeout: 8000 }, // below the 10 s test timeout, so a miss reports its assertion
  )
  // the selected route's reaction slice is drawn on the system hull: one line between its
  // two solid precursors
  await vi.waitFor(() => {
    const lines = build_overlay.mock.lastCall?.[2]?.lines ?? []
    expect(lines.map(({ from, to }) => [from.label, to.label])).toStrictEqual([
      [`BaO`, `TiO2`],
    ])
  })
  // the hull's energies are the plan's formation energies, never corrected a second time
  // (which its on-the-fly energy source would read)
  const plotted = process_entries.mock.calls.flatMap(([hull_entries]) => hull_entries)
  expect(plotted.some(({ composition }) => composition.C)).toBe(true)
  for (const entry of plotted)
    expect(hull_thermo.get_energy_per_atom(entry)).toBeCloseTo(
      entry.e_form_per_atom ?? NaN,
      12,
    )
  const calls = hull_compute.mock.calls.length
  expect(calls).toBeGreaterThan(0)
  const choice = doc_query<HTMLInputElement>(`.recipe-card fieldset input`)
  await type_into(choice, `1100`)
  expect(hull_compute).toHaveBeenCalledTimes(calls)
})

test(`shows the shared empty state until entries and a target are given`, () => {
  mount_planner({ entries: [], target: `` })
  expect(document.querySelector(`.empty-state[role="status"]`)?.textContent).toMatch(
    /Provide thermodynamic entries and a target/,
  )
})

test.each([
  [{ max_routes: 0 }, `max_routes`],
  [{ target_mass_g: 0 }, `target_mass_g`],
] as const)(`renders %s validation errors instead of throwing`, async (props, message) => {
  mount_planner({ ...props, show_hull: false })

  await vi.waitFor(() =>
    expect(document.querySelector(`.error`)?.textContent).toContain(message),
  )
})

test(`preserves experiment choices and shortlist through rescaling and replanning`, async () => {
  const stub = install_stub_worker<PlanMessage>(({ input }) => plan_synthesis(input))
  const state = $state({
    target: `BaTiO3`,
    plan: null as SynthesisPlan | null,
    conditions: { temperature: 0, open_species: [`CO2`, `O2`] } satisfies SynthesisConditions,
    shortlist_ids: [] as string[],
    selected_route_id: null as string | null,
  })
  mount_planner(
    bind_props({ show_hull: false, show_opportunity_map: false, max_routes: 1 }, state),
  )
  await vi.waitFor(() => {
    expect(stub.posted).toHaveLength(1)
    expect(document.querySelector(`.detail`)).not.toBeNull()
  })
  expect(document.body.textContent).toMatch(/Atmosphere: CO2 = \S+ bar, O2 = \S+ bar/)
  const { write_text, deny } = stub_clipboard()
  for (const [title, content] of [
    [`Copy the agent-style text summary`, `BaTiO3`],
    [`Copy the full plan as JSON`, `"routes"`],
  ]) {
    const button = doc_query<HTMLButtonElement>(`.copy button[title="${title}"]`)
    button.click()
    await vi.waitFor(() => expect(button.textContent?.trim()).toBe(`Copied`))
    expect(write_text).toHaveBeenLastCalledWith(expect.stringContaining(content))
    await deny(button)
  }
  const temperature = doc_query<HTMLInputElement>(`.recipe-card fieldset input`)
  await type_into(temperature, `1100`)
  const route_id = state.plan?.routes[0].id
  expect(state.plan?.routes[0].recipe.assumptions.temperature_K).toBe(`1100`)
  await type_into(doc_query<HTMLInputElement>(`.recipe-card header input`), `2`)

  expect(stub.posted).toHaveLength(1)
  const detail = doc_query(`.detail`)
  expect(document.querySelector(`.recipe-card tr.target td:nth-child(3)`)?.textContent).toBe(
    `2`,
  )
  const alternative = plan_synthesis({
    entries,
    target: `BaTiO3`,
    conditions: state.conditions,
  }).routes[1]
  const shortlist = [alternative.id, ...state.shortlist_ids]
  state.shortlist_ids = shortlist
  const slider = doc_query<HTMLInputElement>(`input[type="range"]`)
  await type_into(slider, `1000`)
  // the plan follows the slider while it moves, not once it is released
  expect(state.conditions.temperature).toBe(1000)
  state.selected_route_id = alternative.id
  await vi.waitFor(() => expect(state.plan?.conditions.temperature).toBe(1000))
  expect(stub.posted).toHaveLength(2)
  expect(document.querySelector(`.detail`)).toBe(detail)
  expect(state.shortlist_ids).toStrictEqual(shortlist)
  expect(state.selected_route_id).toBe(alternative.id)
  const route_recipe = () =>
    state.plan?.routes.find(({ id: identifier }) => identifier === route_id)?.recipe
  const recipe = route_recipe()
  expect(recipe?.assumptions.temperature_K).toBe(`1100`)
  expect(recipe?.target_mass_g).toBe(2)
  expect(JSON.stringify(state.plan)).toContain(`"temperature_K":"1100"`)

  state.target = `BaCO3`
  await vi.waitFor(() => expect(state.plan?.target.formula).toBe(`BaCO3`))
  expect(state.shortlist_ids).toStrictEqual(
    state.plan?.routes.slice(0, 2).map(({ id: identifier }) => identifier),
  )
  state.target = `BaTiO3`
  state.conditions = { temperature: 0, open_species: [`CO2`, `O2`] }
  await vi.waitFor(() => expect(state.plan?.target.formula).toBe(`BaTiO3`))
  expect(slider.value).toBe(`0`)
  expect(route_recipe()?.assumptions.temperature_K).toBe(`1100`)
})

// A temperature drag replans every step: aborting the pending plan each time tore the worker
// down and rebuilt it per step, so plans waiting behind one now replace each other and only the
// latest runs once it lands. A new target still aborts outright.
test(`condition changes queue behind one plan; target changes abort stale work`, async () => {
  const stub = install_stub_worker<PlanMessage>()
  const state = $state({
    target: `BaTiO3`,
    planning: false,
    conditions: {
      temperature: 1000,
      open_species: [`CO2`, `O2`],
    } satisfies SynthesisConditions,
  })
  // bound raw, as the planner hands it out (a deep $state here would proxy it)
  let plan = $state.raw<SynthesisPlan | null>(null)
  const props = { entries, show_hull: false, show_opportunity_map: false }
  const component = mount(SynthesisPlanner, {
    target: document.body,
    // the map's own worker would share the stub's message log
    props: Object.defineProperty(bind_props(props, state), `plan`, {
      get: () => plan,
      set: (value: SynthesisPlan | null) => {
        plan = value
      },
    }),
  })
  await vi.waitFor(() => expect(stub.posted).toHaveLength(1))
  const reply = (idx: number) => {
    const { message } = stub.posted[idx]
    stub.instances[0].emit(`message`, {
      data: { id: message.id, result: plan_synthesis(message.input) },
    })
  }
  for (const temperature of [1025, 1050, 1075]) {
    state.conditions = { ...state.conditions, temperature }
    await tick()
  }
  expect(stub.posted).toHaveLength(1)
  expect(stub.instances.map((worker) => worker.terminated)).toStrictEqual([0])
  reply(0)
  await vi.waitFor(() => expect(stub.posted).toHaveLength(2))
  expect(stub.posted[1].message.input.conditions?.temperature).toBe(1075)
  expect(state.planning).toBe(true)
  reply(1)
  await vi.waitFor(() => expect(plan?.conditions.temperature).toBe(1075))
  expect(state.planning).toBe(false)
  // plain data, so a host can post or store it (the plan used to carry $state proxies, which
  // structuredClone rejects)
  expect(structuredClone(plan)).toStrictEqual(plan)

  state.conditions = { ...state.conditions, temperature: 1100 }
  await vi.waitFor(() => expect(stub.posted).toHaveLength(3))
  const stale_worker = stub.instances[0]
  const stale_request = stub.posted[2].message
  state.target = `BaCO3`
  await vi.waitFor(() => expect(stub.posted).toHaveLength(4))
  expect(stub.instances.map((worker) => worker.terminated)).toStrictEqual([1, 0])
  stale_worker.emit(`message`, {
    data: { id: stale_request.id, result: plan_synthesis(stale_request.input) },
  })
  await tick()
  expect(plan).toBeNull()
  expect(state.planning).toBe(true)

  await unmount(component)
  expect(stub.instances.map((worker) => worker.terminated)).toStrictEqual([1, 1])
})

test(`experiment cards edit and copy each firing without losing quantities or assumptions`, async () => {
  const plan = plan_synthesis({
    entries,
    target: `BaTiO3`,
    two_step: true,
    conditions: { temperature: 1000, open_species: [`CO2`, `O2`] },
  })
  const route = plan.routes.find((candidate) => candidate.intermediate_step)
  if (!route) throw new Error(`No two-step route`)
  const props = $state({
    route,
    target_mass_g: 1,
    on_assumptions_change: (
      step: `final` | `intermediate`,
      assumptions: typeof route.recipe.assumptions,
    ) => {
      const recipe =
        step === `intermediate` ? props.route.intermediate_step?.recipe : props.route.recipe
      if (recipe) recipe.assumptions = assumptions
    },
  })
  const component = mount(RecipeCard, { target: document.body, props: bind_props({}, props) })
  onTestFinished(() => unmount(component))
  await tick()
  expect(document.querySelectorAll(`.recipe-step`)).toHaveLength(2)
  const holds = [...document.querySelectorAll(`fieldset label`)].filter((label) =>
    label.textContent?.includes(`Hold (h)`),
  )
  for (const [idx, label] of holds.entries()) {
    const input = label.querySelector(`input`)
    if (!input) throw new Error(`Missing hold field`)
    set_input(input, `${idx + 4}`)
  }
  await tick()
  expect(props.route.intermediate_step?.recipe.assumptions.hold_hours).toBe(`4`)
  expect(props.route.recipe.assumptions.hold_hours).toBe(`5`)
  const original_mass = Number(doc_query(`.recipe-step tr.target td:nth-child(3)`).textContent)
  const mass_input = doc_query<HTMLInputElement>(`input[aria-label="Target mass (g)"]`)
  for (const value of [``, `0`, `-1`]) {
    await type_into(mass_input, value)
    expect(props.target_mass_g).toBe(1)
    expect(document.querySelectorAll(`.recipe-step`)).toHaveLength(2)
    expect(doc_query(`[role="alert"]`).textContent).toContain(`greater than zero`)
  }
  await type_into(mass_input, `2`)
  expect(Number(doc_query(`.recipe-step tr.target td:nth-child(3)`).textContent)).toBeCloseTo(
    original_mass * 2,
    3,
  )
  expect(props.route.recipe.target_mass_g).toBe(1)
  expect(document.querySelector(`[role="alert"]`)).toBeNull()
  const { write_text, deny } = stub_clipboard()
  const copy_btn = doc_query<HTMLButtonElement>(`button[title="Copy experiment card as text"]`)
  copy_btn.click()
  await tick()
  expect(write_text).toHaveBeenCalledWith(expect.stringContaining(`Hold (h): 4`))
  expect(write_text).toHaveBeenCalledWith(expect.stringContaining(`Hold (h): 5`))
  expect(write_text).toHaveBeenCalledWith(expect.stringContaining(`Step 2:`))
  expect(write_text).toHaveBeenCalledWith(expect.stringContaining(`Calculated recipe for 2 g`))
  await deny(copy_btn)
})
