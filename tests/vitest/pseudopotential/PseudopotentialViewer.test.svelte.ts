import { BOHR_TO_ANGSTROM } from '#lib/constants.ts'
import type { IsosurfaceSettings, VolumetricData } from '#lib/isosurface/types.ts'
import * as radial from '#lib/pseudopotential/radial.ts'
import {
  type LengthUnit,
  type Pseudopotential,
  PseudopotentialViewer,
  read_pseudopotentials,
} from '#lib/pseudopotential/index.ts'
import {
  bind_props,
  create_drop_event,
  doc_query,
  flush_set,
  mount_in_test,
  set_input,
  set_select,
} from '../setup.ts'
import { potcar } from './potcar-fixture.ts'
import { type ComponentProps, flushSync } from 'svelte'
import { beforeEach, expect, test, vi } from 'vite-plus/test'

type PaneProps = { volumetric_data: VolumetricData[]; isosurface_settings: IsosurfaceSettings }
const panes = vi.hoisted(() => [] as unknown[])
vi.mock(`#lib/structure/index.ts`, () => ({
  Structure: (_anchor: Node, props: unknown) => void panes.push(props),
}))
beforeEach(() => void (panes.length = 0))

const radii = Float64Array.from({ length: 1201 }, (_, idx) => Math.exp(-8 + idx * 0.01))
const pseudo = (names: string[], decay: number, core: number): Pseudopotential => {
  const channels = names.map((label) => {
    const l = label.includes(`P`) ? 1 : 0
    const values = radii.map((radius) => radius ** (l + 1) * Math.exp(-decay * radius))
    return { label, l, values, cutoff_radius: core, occupation: 1 }
  })
  return {
    element: `Si`,
    type: `NC`,
    functional: `PBE`,
    z_valence: 4,
    radii,
    weights: radii.map((radius) => radius * 0.01),
    local: radii.map((radius) => -8 / (radius + 1)),
    valence_density: radii.map((radius) => radius ** 2 * Math.exp(-radius)),
    orbitals: channels,
    projectors: channels,
  }
}
const spin_orbit = { label: `so`, data: pseudo([`3S j=1/2`, `3P j=1/2`, `3P j=3/2`], 1, 2) }
const scalar = { label: `scalar`, data: pseudo([`3S`, `3P`], 2, 1.5) }
const only_s = { label: `only s`, data: pseudo([`3S`], 1, 1.5) }

const mount_viewer = (props: ComponentProps<typeof PseudopotentialViewer>) => {
  mount_in_test(PseudopotentialViewer, props)
  flushSync()
}
const select = (controls: `scene` | `plot`) =>
  doc_query<HTMLSelectElement>(`.${controls}-controls select`)
const options_3d = () => [...select(`scene`).options].map(({ text }) => text)
const viewer = () => doc_query(`.pseudopotential-viewer`)
const texts = (selector: string) =>
  [...document.querySelectorAll(selector)].map(({ textContent }) => textContent)
const titles = () => texts(`.title strong`)
const click = (selector: string) => {
  doc_query(selector).click()
  flushSync()
}
// For tests of the file list, which read no volume: sampling 72³ points takes ~10 ms per file
const sample_orbitals_coarsely = () => {
  const { orbital_volume } = radial
  vi.spyOn(radial, `orbital_volume`).mockImplementation((mesh, channel, options) =>
    orbital_volume(mesh, channel, { ...options, n_grid: 12 }),
  )
}
const drop = (...files: File[]) => viewer().dispatchEvent(create_drop_event(files))

test(`compares the same orbital of each potential at one isovalue and scale`, () => {
  mount_viewer({ pseudopotentials: [spin_orbit, scalar, only_s], channel: `3P` })
  // plain 3S and 3P match the split ones
  expect(options_3d()).toStrictEqual([`3S j=1/2`, `3P j=1/2`, `3P j=3/2`])
  expect(select(`scene`).value).toBe(`3P j=1/2`)
  expect(panes).toHaveLength(2)
  expect(doc_query(`.panes`).textContent).toContain(`No 3P j=1/2 orbital`)

  const [first, second] = panes as PaneProps[]
  expect(first.isosurface_settings.interpolation).toBe(`cubic`) // smooth small surfaces
  // the box holds every surface down to the slider's 1%, which a cut would leave open
  for (const { volumetric_data } of [first, second]) {
    const [{ values, dims, data_range }] = volumetric_data
    const face_center = ((dims[1] + 1) * dims[2]) >> 1
    expect(Math.abs(values[face_center])).toBeLessThan(0.01 * data_range.abs_max)
  }
  const [first_layer, first_core] = first.isosurface_settings.layers
  const [second_layer, second_core] = second.isosurface_settings.layers
  expect(second_layer.isovalue).toBe(first_layer.isovalue)
  expect(second.volumetric_data[0].lattice).toStrictEqual(first.volumetric_data[0].lattice)
  // both spheres are levels of one half_width - r field in Å, 2 and 1.5 Bohr in radius
  expect(second_core.isovalue - first_core.isovalue).toBeCloseTo(0.5 * BOHR_TO_ANGSTROM, 12)
  const largest = Math.max(
    ...[first, second].map(({ volumetric_data: [volume] }) => volume.data_range.abs_max),
  )
  expect(first_layer.isovalue).toBeCloseTo(0.2 * largest, 12)
  for (const { volumetric_data } of [first, second])
    expect(volumetric_data[0].color_range).toStrictEqual([-largest, largest])
  // near the largest amplitude only the orbital that has it still shows
  expect(texts(`figure > p`)).toStrictEqual([])
  set_input(doc_query<HTMLInputElement>(`input[type=range]`), `90`)
  flushSync()
  expect(texts(`figure > p`)).toStrictEqual([`Below the isovalue everywhere`])

  // a new scene must not rerun the view mode's prop, which would undo the user's pick
  const read_view_mode = vi.fn(() => void (panes[0] as { display_mode?: string }).display_mode)
  const stop = $effect.root(() => {
    $effect(read_view_mode)
  })
  flushSync()
  click(`input[type=checkbox]`)
  expect(first.isosurface_settings.layers).toHaveLength(1)
  expect(read_view_mode).toHaveBeenCalledOnce()
  stop()
})

test(`resamples only orbitals whose data or cube changed`, () => {
  sample_orbitals_coarsely()
  const state = $state({ pseudopotentials: [spin_orbit] })
  mount_viewer(bind_props({ channel: `3P` }, state))
  const samples = vi.mocked(radial.orbital_volume).mock.calls
  const first_volume = () => (panes[0] as PaneProps).volumetric_data[0]
  const kept = first_volume()
  // another element also changes the pane titles
  const carbon = { label: `C`, data: { ...scalar.data, element: `C` as const } }
  flush_set(state, { pseudopotentials: [spin_orbit, carbon] })
  flush_set(state, { pseudopotentials: [spin_orbit] })
  expect(samples).toHaveLength(2)
  // the isosurface caches its grid by volume, an equal copy would be marched again
  expect(first_volume()).toBe(kept)
  const wide = { label: `wide`, data: pseudo([`3P j=1/2`], 0.5, 2) }
  flush_set(state, { pseudopotentials: [spin_orbit, wide] })
  expect(samples).toHaveLength(4) // on the larger cube both share
  expect(first_volume()).not.toBe(kept)
  const shrunk = { ...spin_orbit.data, radii: radii.map((radius) => 0.98 * radius) }
  flush_set(state, { pseudopotentials: [{ label: `so`, data: shrunk }, wide] })
  expect(samples).toHaveLength(5)
})

test(`numbers projectors, keeps the 3D choice valid and writes bindings back`, () => {
  const state = $state({
    view: `orbitals` as const,
    channel: `3S j=1/2`,
    pseudopotentials: [scalar],
  })
  mount_viewer(bind_props({ allow_file_drop: false }, state))
  expect(select(`scene`).value).toBe(`3S`) // not the default 3P
  expect(document.querySelector(`[aria-label^=Pin]`)).toBeNull() // nothing else to pick
  flush_set(state, { channel: `3P`, pseudopotentials: [spin_orbit] })
  expect(select(`scene`).value).toBe(`3P j=1/2`) // the first of the split 3P
  set_select(select(`plot`), `projectors`)
  expect(state.view).toBe(`projectors`)
  expect(options_3d()).toStrictEqual([`s j=1/2 #1`, `p j=1/2 #1`, `p j=3/2 #1`])
  set_select(select(`scene`), `s j=1/2 #1`)
  expect(state.channel).toBe(`s j=1/2 #1`)
  expect(document.querySelector(`[aria-label="Orbital shape"]`)).toBeNull()
})

// PAW files name orbitals by angular momentum alone
test.each([
  [`l=1`, `3P`],
  [`3P`, `l=1`],
])(`compares %s with %s`, (first, second) => {
  mount_viewer({
    pseudopotentials: [first, second].map((name) => {
      const data = pseudo([`3S`, `3P`], 1, 2)
      const orbitals = data.orbitals.map((orbital) => ({
        ...orbital,
        label: name === `3P` ? orbital.label : `l=${orbital.l}`,
      }))
      return { label: name, data: { ...data, orbitals } }
    }),
  })
  expect(select(`scene`).value).toBe(first)
  expect(panes).toHaveLength(2)
  // both mark the atom's outermost p shell, and pick its s one
  const pressed = () => texts(`.subshells [aria-pressed=true] > span`)
  expect(pressed()).toStrictEqual([`3p`, `3p`])
  click(`.subshells button`)
  expect(select(`scene`).value).toBe(first === `3P` ? `3S` : `l=0`)
  expect(pressed()).toStrictEqual([`3s`, `3s`])
})

test(`numbers different files of one name`, () => {
  mount_viewer({ pseudopotentials: [only_s, { ...scalar, label: only_s.label }, only_s] })
  expect(titles()).toStrictEqual([`Si only s`, `Si only s (2)`])
  expect(document.querySelector(`.multiselect`)).toBeNull()
})

test(`knows a file it was given when that is dropped`, async () => {
  const text = potcar({ element: `Si`, title: `Si` })
  const files = [{ filename: `POTCAR`, text }]
  mount_viewer({ pseudopotentials: read_pseudopotentials(files) })
  const others = [300, 350, 400, 450].map((cutoff) => text.replace(`250.000`, `${cutoff}.000`))
  drop(...[text, ...others].map((content) => new File([content], `POTCAR`)))
  // nor does it take the place of one of the 4 new files shown unasked
  const expected = [`Si`, `Si (2)`, `Si (3)`, `Si (4)`, `Si (5)`]
  await vi.waitFor(() => expect(titles()).toStrictEqual(expected))
})

test(`leaves files beyond 12 to the picker`, () => {
  sample_orbitals_coarsely()
  const labels = Array.from({ length: 14 }, (_, idx) => `file ${idx}`)
  mount_viewer({ pseudopotentials: labels.map((label) => ({ ...only_s, label })) })
  const all = labels.map((label) => `Si ${label}`)
  expect(titles()).toStrictEqual(all.slice(0, 12))
  expect(doc_query(`.multiselect`)).toBeDefined()
  click(`[aria-label="Remove Si file 0"]`)
  expect(titles()).toStrictEqual(all.slice(1, 12)) // no other takes its place
})

// Oxygen (2s 2p) next to gallium (3d 4s 4p, and 3p in one file)
test(`compares elements by their outermost orbital of the same l`, () => {
  const file = (element: string, names: string[]) => ({
    label: `${element} ${names.length}`,
    data: { ...pseudo(names, 1, 2), element },
  })
  const orbitals = file(`Ga`, [`3D`, `4S`, `4P`])
  mount_viewer({
    pseudopotentials: [
      {
        ...orbitals,
        data: {
          ...orbitals.data,
          orbitals: orbitals.data.orbitals.map((orbital) =>
            orbital.label === `3D` ? { ...orbital, l: 2 } : orbital,
          ),
        },
      },
      file(`Ga`, [`3P`, `4S`, `4P`, `5S`]),
      file(`O`, [`2S`, `2P`]),
    ],
  })
  // not gallium's 3D, which oxygen has no counterpart of
  expect(select(`scene`).value).toBe(`4P`)
  expect(panes).toHaveLength(3)
  const figures = document.querySelectorAll(`figure`)
  expect(figures[2].textContent).toContain(`2P · Norm-conserving`)
  expect(figures[0].textContent).not.toContain(`4P`)
  // the other gallium file has its 3P in the core, so its 4P is no stand-in
  set_select(select(`scene`), `3P`)
  expect(figures[0].textContent).toContain(`No 3P orbital, only 3D, 4S, 4P`)
  expect(figures[2].textContent).toContain(`2P · Norm-conserving`)
  set_select(select(`scene`), `3D`)
  expect(figures[2].textContent).toContain(`No 3D orbital`)
})

test(`the plot has a legend entry per file and a checkbox per kind of line`, async () => {
  mount_viewer({ pseudopotentials: [scalar, only_s], view: `orbitals` })
  const legend = [`scalar`, `only s`]
  await vi.waitFor(() => expect(texts(`.legend-label`)).toStrictEqual(legend))
  const kinds = () => texts(`.plot-controls label:has(svg)`).map((text) => text?.trim())
  const lines = () => document.querySelectorAll(`.scatter g[data-series-id]`)
  expect(kinds()).toStrictEqual([`3S`, `3P`])
  expect(lines()).toHaveLength(3)
  click(`.plot-controls label:has(svg) input`)
  await vi.waitFor(() => expect(lines()).toHaveLength(1)) // the 3P of the first file
  expect(kinds()).toStrictEqual([`3S`, `3P`])
  // a single kind needs no key, and can't stay hidden without one
  set_select(select(`plot`), `local`)
  expect(kinds()).toStrictEqual([])
  await vi.waitFor(() => expect(lines()).toHaveLength(3)) // two files and the bare ion
})

test(`converts amplitudes and radii to Å, and back to Bohr on request`, () => {
  const state = $state<{ length_unit: LengthUnit }>({ length_unit: `Å` })
  mount_viewer(bind_props({ pseudopotentials: [scalar], channel: `3S` }, state))
  const read = () => {
    const { textContent: text } = viewer()
    const isovalue = Number(/Isovalue\s*(?<value>[\d.]+)/.exec(text)?.groups?.value)
    return { text, isovalue, volumes: (panes[0] as PaneProps).volumetric_data }
  }
  const angstrom = read()
  expect(angstrom.text).toContain(`rcore = 0.794 Å`) // 1.5 Bohr
  expect(texts(`figcaption small strong`).slice(0, 2)).toStrictEqual([`4`, `0.794`])
  expect(angstrom.text).toContain(`Å−3/2`)
  click(`[aria-label="Distance unit"] [aria-checked=false]`)
  expect(state.length_unit).toBe(`Bohr`)
  const bohr = read()
  expect(bohr.text).toContain(`rcore = 1.5 Bohr`)
  expect(bohr.text).toContain(`Bohr−3/2`)
  expect(bohr.isovalue / angstrom.isovalue).toBeCloseTo(BOHR_TO_ANGSTROM ** 1.5, 1)
  // the 3D scene is always in Å: new volumes would blank its surfaces until they are rebuilt
  for (const [idx, volume] of bohr.volumes.entries())
    expect(volume).toBe(angstrom.volumes[idx])
})

test(`shows cutoffs and the local potential in eV, or Ry on request, shows published tests`, () => {
  const entry = { label: `scalar`, data: { ...scalar.data, wfc_cutoff: 40 } }
  const cutoffs = { low: 72, normal: 84, high: 96 }
  const tested = { ...only_s, tests: { cutoffs, delta: 2.02, lattice_error: -0.2 } }
  const props = $state<ComponentProps<typeof PseudopotentialViewer>>({
    pseudopotentials: [entry, tested],
    view: `cutoff`,
  })
  mount_viewer(props)
  const units = () =>
    [...document.querySelectorAll(`.plot-controls [role=radiogroup]`)].map((group) =>
      group.getAttribute(`aria-label`),
    )
  expect(units()).toStrictEqual([`Energy unit`])
  expect(viewer().textContent).toContain(`suggested cutoff 544 eV`)
  // only what was tested, and nothing for the other file
  expect(texts(`.tests > span`)).toStrictEqual([
    `cutoff 980 / 1140 / 1310 eV`,
    `Δ = 2 meV`,
    `lattice −0.2%`,
  ])
  click(`[aria-label="Energy unit"] [aria-checked=false]`)
  expect(viewer().textContent).toContain(`suggested cutoff 40 Ry`)
  expect(texts(`.tests > span`)[0]).toBe(`cutoff 72 / 84 / 96 Ry`)
  flush_set(props, { view: `local` })
  expect(units()).toStrictEqual([`Distance unit`, `Energy unit`])
  expect(doc_query(`.hint`).title).toMatch(/where the orbital φ equals .*Å⁻³ᐟ²\.$/)
  flush_set(props, { view: `projectors` })
  expect(doc_query(`.hint`).title).toContain(`where the projector β equals`)
  flush_set(props, { view: `density` })
  expect(units()).toStrictEqual([`Distance unit`])
})

test(`keeps a pinned file when the others change`, () => {
  const props = $state<ComponentProps<typeof PseudopotentialViewer>>({
    pseudopotentials: [{ ...scalar, id: `Si-1` }, only_s],
    pinned: [],
  })
  mount_viewer(props)
  const pin = `[aria-label="Pin Si scalar"]`
  click(pin)
  expect(titles()).toStrictEqual([`Si scalar`, `Si only s`])
  // the same labels again, of another element
  const carbon = [scalar, only_s].map(({ label, data }) => ({
    label,
    data: { ...data, element: `C` },
  }))
  flush_set(props, { pseudopotentials: carbon })
  expect(titles()).toStrictEqual([`C scalar`, `C only s`, `Si scalar`])
  // only the pinned file got a new scene, the others keep their view
  expect(panes).toHaveLength(3)
  expect(doc_query(pin).getAttribute(`aria-pressed`)).toBe(`true`)
  expect(props.pinned).toMatchObject([{ id: `Si-1`, element: `Si`, label: `scalar` }])
  click(pin)
  expect(titles()).toStrictEqual([`C scalar`, `C only s`])
  expect(props.pinned).toStrictEqual([])
  // any file can be taken off display, and picked again from the list that then appears
  expect(document.querySelector(`.multiselect`)).toBeNull()
  click(`[aria-label="Remove C scalar"]`)
  expect(titles()).toStrictEqual([`C only s`])
  click(`[aria-label="Remove C only s"]`)
  expect(viewer().textContent).toContain(`No file on display`)
  click(`.multiselect ul.options li[role=option]`)
  expect(titles()).toStrictEqual([`C scalar`])
})

test(`reports a drop without pseudopotentials`, async () => {
  mount_viewer({})
  expect(viewer().textContent).toContain(`Drop UPF or POTCAR pseudopotential files`)
  drop(new File([`TITEL = PAW_PBE Si`], `PSCTR`))
  await vi.waitFor(() =>
    expect(viewer().textContent).toContain(`no UPF or POTCAR pseudopotential in 1 file`),
  )
})

test(`tells dropped files of one name apart, reports broken ones and caps the pins`, async () => {
  sample_orbitals_coarsely()
  const props = $state<ComponentProps<typeof PseudopotentialViewer>>({
    pseudopotentials: [only_s, { label: `empty`, data: { ...scalar.data, orbitals: [] } }],
    dropped: [],
  })
  mount_viewer(props)
  expect(viewer().textContent).toContain(`This file has no orbitals`)
  const labels = () => props.dropped?.map(({ label }) => label)
  const drop_texts = async (contents: string[], expected: string[]) => {
    drop(...contents.map((content, idx) => new File([content], `file-${idx}`)))
    await vi.waitFor(() => expect(labels()).toStrictEqual(expected))
    flushSync()
  }
  const text = potcar({ element: `Si`, title: `Si` })
  const other = text.replace(`250.000`, `300.000`)
  await drop_texts([text], [`Si`])
  await drop_texts([other, text], [`Si`, `Si (2)`])
  await drop_texts([other], [`Si`, `Si (2)`]) // the same file again
  const names = (count: number) => Array.from({ length: count }, (_, idx) => `Fe_${idx}`)
  const iron = (name: string) => potcar({ element: `Fe`, title: name })
  await drop_texts([text.replace(`TITEL`, `TITLE`), iron(`Fe_0`)], [`Si`, `Si (2)`, `Fe_0`])
  expect(doc_query(`.viewer-error`).textContent).toContain(`file-0: POTCAR lacks TITEL`)
  click(`.viewer-error button`)
  expect(document.querySelector(`.viewer-error`)).toBeNull()

  // the element's own files stay beside more pins than fit
  for (const count of [4, 8, 12]) {
    await drop_texts(names(count).slice(-4).map(iron), [`Si`, `Si (2)`, ...names(count)])
  }
  flush_set(props, {
    pseudopotentials: [{ label: `own`, data: { ...scalar.data, element: `C` } }],
  })
  expect(titles()).toStrictEqual([`C own`, ...names(12).slice(1)])
  // so many names would cover the plot, so each line has its value
  await vi.waitFor(() =>
    expect(texts(`.reference-line text`)).toStrictEqual([
      `rcore = 0.794 Å`,
      `0.688 Å (11 files)`,
    ]),
  )
  // pins without room show up once there is some
  click(`[aria-label="Remove C own"]`)
  expect(titles()).toStrictEqual(names(12))
})

test(`shows the files of a dropped folder that fit the other elements`, async () => {
  sample_orbitals_coarsely()
  const props = $state<ComponentProps<typeof PseudopotentialViewer>>({
    pseudopotentials: [scalar],
    element: undefined,
    dropped: [],
  })
  mount_viewer(props)
  const file = (element: string, name: string) =>
    new File([potcar({ element, title: `PAW_PBE ${name}` })], `POTCAR`)
  const folder = [`O`, `Si`, `Si_GW`, `Fe`, `C`].map((name) => file(name.split(`_`)[0], name))
  drop(new File([`notes`], `README`), new File([], `PSCTR`), ...folder)
  await vi.waitFor(() =>
    expect(titles()).toStrictEqual([`Si scalar`, `PAW_PBE Si`, `PAW_PBE Si_GW`]),
  )
  expect(document.querySelector(`.viewer-error`)).toBeNull()
  flush_set(props, {
    pseudopotentials: [{ label: `iron`, data: { ...scalar.data, element: `Fe` } }],
  })
  expect(titles()).toStrictEqual([`Fe iron`, `PAW_PBE Fe`])
  // a single file joins those on display, a broken one is reported by name
  drop(file(`H`, `H`))
  await vi.waitFor(() =>
    expect(titles()).toStrictEqual([`Fe iron`, `PAW_PBE Fe`, `PAW_PBE H`]),
  )
  click(`[aria-label="Remove PAW_PBE Fe"]`)
  const lithium = potcar({ element: `Li`, title: `Li` })
  drop(new File([lithium.replace(`atomic pseudo charge-density`, `gone`)], `POTCAR`))
  await vi.waitFor(() =>
    expect(viewer().textContent).toContain(`POTCAR Li: no valence density`),
  )
  click(`.viewer-error button`)
  expect(document.querySelector(`.viewer-error`)).toBeNull()
  expect(titles()).toStrictEqual([`Fe iron`, `PAW_PBE H`]) // a drop brings no removed file back
  expect(props.element).toBeUndefined()
  // a folder without the current element moves on to one it has
  const magnesium = [``, `_pv`, `_sv`, `_GW`, `_sv_GW`].map((kind) => file(`Mg`, `Mg${kind}`))
  drop(...magnesium)
  await vi.waitFor(() => expect(props.element).toBe(`Mg`))
  expect(props.dropped?.map(({ element }) => element).join(` `)).toMatch(/(?: Mg){5}$/)
  expect(titles()).toStrictEqual([
    `Fe iron`,
    ...[`Mg`, `Mg_pv`, `Mg_sv`, `Mg_GW`, `H`].map((name) => `PAW_PBE ${name}`),
  ])
  // the list is searched by the start of words, not of dates like 2Feb2008
  drop(file(`Al`, `Al 2Feb2008`), file(`Cs`, `Cs`))
  await vi.waitFor(() => expect(titles()).toContain(`PAW_PBE Al 2Feb2008`))
  click(`[aria-label="Remove PAW_PBE Al 2Feb2008"]`)
  const options = (row = `[role=option]`) =>
    texts(`ul.options li${row}`).map((text) => text.trim())
  // grouped by element, that on display first
  expect(options(` .group-label`).join(`, `)).toBe(
    `Magnesium (Mg), Hydrogen (H), Cesium (Cs), Iron (Fe), Oxygen (O), Silicon (Si), Carbon (C), Lithium (Li), Aluminium (Al)`,
  )
  expect(options()).toContain(`PAW_PBE Al 2Feb2008`)
  const search = (text: string) => {
    set_input(doc_query<HTMLInputElement>(`.multiselect input[autocomplete]`), text)
    flushSync()
    return options()
  }
  expect(search(`Magnesium gw`)).toStrictEqual([`PAW_PBE Mg_GW`, `PAW_PBE Mg_sv_GW`])
  expect(search(`lith`)).toStrictEqual([`Li`])
  for (const spelling of [`aluminium`, `aluminum`])
    expect(search(spelling)).toStrictEqual([`PAW_PBE Al 2Feb2008`])
  for (const spelling of [`caesium`, `cesium`])
    expect(search(spelling)).toStrictEqual([`PAW_PBE Cs`])
  // symbols of other elements, not the start of `iron`, `PAW_PBE` or `Cs`
  for (const symbol of [`i`, `p`])
    expect(search(symbol)).toStrictEqual([`No matching options`])
  expect(search(`c`)).toStrictEqual([`PAW_PBE C`])
  expect(search(`fe`)).toStrictEqual([`Fe iron`, `PAW_PBE Fe`])
  // a group is picked and removed as a whole
  click(`.group-select-all`)
  expect(titles()).toStrictEqual(expect.arrayContaining([`Fe iron`, `PAW_PBE Fe`]))
  click(`.group-select-all`)
  expect(titles().filter((title) => title?.includes(`Fe`))).toStrictEqual([])
})

test(`the shell diagram marks core electrons and picks the orbital in 3D`, () => {
  mount_viewer({ pseudopotentials: [scalar, only_s], channel: `3P` })
  const subshells = (idx: number) =>
    [...document.querySelectorAll(`figure`)[idx].querySelectorAll(`.subshells > *`)].map(
      (node) => ({
        text: node.getAttribute(`aria-label`),
        button: node.tagName === `BUTTON`,
        pressed: node.getAttribute(`aria-pressed`),
      }),
    )
  // Si's 4 valence electrons
  const core = `not simulated. Their effect on the valence electrons is built into the pseudopotential.`
  const spin = `the free atom has a net spin, but the solid need not be magnetic.`
  const valence = `2 valence electrons, simulated explicitly.`
  expect(subshells(0)).toStrictEqual([
    { text: `1s: 2 core electrons, ${core}`, button: false, pressed: null },
    { text: `2s: 2 core electrons, ${core}`, button: false, pressed: null },
    { text: `2p: 6 core electrons, ${core}`, button: false, pressed: null },
    { text: `3s: ${valence}`, button: true, pressed: `false` },
    { text: `3p: ${valence} 2 unpaired: ${spin}`, button: true, pressed: `true` },
  ])
  // half-empty subshells carry a magnet
  expect(doc_query(`.subshells > :has(svg)`).title).toMatch(/^3p: /)
  // this file has no 3P orbital to pick
  expect(subshells(1).map(({ button }) => button)).toStrictEqual([
    false,
    false,
    false,
    true,
    false,
  ])
  click(`.subshells button`)
  expect(select(`scene`).value).toBe(`3S`)
  expect(subshells(1)[3].pressed).toBe(`true`)
  expect(doc_query(`.atom small`).textContent.replaceAll(/\s+/g, ` `)).toContain(
    `4 valence + 10 core electrons 28Si: 14 protons, 14 neutrons`,
  )
})
