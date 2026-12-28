<script lang="ts">
  // One viewer fusing a material's crystal structure, Fermi surface, band structure and DOS (plus
  // phonon spectra and sweep trends), as Trajectory fuses a structure and its plots: one frame,
  // control row, fullscreen and file drop. 3D scenes on top, spectra below, every split at a
  // draggable divider; the pane menu shows any subset (default: the panes with data). Links:
  // - Real and reciprocal lattice share one Cartesian frame (b_i · a_j = 2π δ_ij), so orbiting
  //   either scene turns the other alike (sync_rotation). Data in different frames is reported
  //   and keeps the rotations apart.
  // - Bands ↔ Fermi surface: hover previews, click pins and isolates a sheet, band lines take
  //   their sheet's colour and E_F crossings are dotted on bands and k-path (FermiBandsLink).
  // - Bands ↔ DOS share zoom and hover lines on the energy axis; hovering the DOS previews the
  //   Fermi surface at that energy too.
  // A `sweep` runs the viewer along one axis, e.g. pressure: a control bar steps through a
  // series' frames, `load_frame` fetches frames on demand (neighbours prefetched), the spectra
  // span every loaded frame so their axes hold still, and the trends pane plots descriptors
  // against the axis (see sweep.ts), loading frames still lacking its values in the background.
  // `compare_series` shows a second series beside the first: every frame pane splits into two
  // sides, the compared series' frame nearest the shown value on the right, sharing spectra
  // axes, one rotation link and the frame cache. A dropped file replaces the data of the panes
  // it fills (see `fill`); while a sweep is shown only sweep JSONs are taken.
  import { format_num } from 'svelte-widgets/format'
  import {
    hide_controls,
    normalize_show_controls,
    shows_fullscreen_toggle,
  } from '#lib/controls.ts'
  import { create_on_screen, create_prop_state } from 'svelte-widgets/effects'
  import type { ShowControlsProp } from '#lib/controls.ts'
  import { open_material, type OpenedMaterial } from '#lib/file-viewer/open.ts'
  import { FermiBandsLink } from '#lib/fermi-surface/fermi-bands-link.svelte.ts'
  import FermiSurface from '#lib/fermi-surface/FermiSurface.svelte'
  import { normalize_band_grid, normalize_fermi_surface } from '#lib/fermi-surface/parse.ts'
  import type { BandGridJson, FermiSurfaceJson } from '#lib/fermi-surface/parse.ts'
  import type { BandGridData, FermiSurfaceData } from '#lib/fermi-surface/types.ts'
  import { is_fermi_surface_data } from '#lib/fermi-surface/types.ts'
  import { chain_callbacks } from '#lib/plot/core/interactions.ts'
  import { union_ranges } from '#lib/plot/core/shared-axes.ts'
  import { observe_size } from '#lib/plot/core/utils.ts'
  import { MIN_PANE_SIZE, pick_pane_orientation } from '#lib/layout/pane-orientation.ts'
  import {
    create_sequence_player,
    is_sequence_key_target,
  } from 'svelte-widgets/sequence-player'
  import SequenceControlBar from '#lib/layout/SequenceControlBar.svelte'
  import SequenceControls from 'svelte-widgets/SequenceControls.svelte'
  import ViewerChrome from '#lib/layout/ViewerChrome.svelte'
  import ViewerError from '#lib/layout/ViewerError.svelte'
  import { raw_file_drop_zone } from '#lib/io/file-drop.ts'
  import ExportPane from '#lib/io/ExportPane.svelte'
  import { figure_sources, type ExportProps } from 'svelte-widgets/export'
  import { array_extent, dot, in_range, inverse_3x3 } from '#lib/math.ts'
  import type { Matrix3x3, Vec2 } from '#lib/math.ts'
  import { SHORTCUTS } from '#lib/shortcuts.ts'
  import { viewer_keydown } from 'svelte-widgets/attachments'
  import { ToolbarMenu } from '#lib/overlays/index.ts'
  import { link_orbits } from '#lib/scene/orbit-link.svelte.ts'
  import type { Crystal } from '#lib/structure/index.ts'
  import Structure from '#lib/structure/Structure.svelte'
  import { is_crystal } from '#lib/structure/validation.ts'
  import { materialize_frame_result } from '#lib/trajectory/frame.ts'
  import { clamp, label_to_text, is_plain_object, to_error } from 'svelte-widgets/utils'
  import { type ComponentProps, type Snippet, untrack } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import type { HTMLAttributes } from 'svelte/elements'
  import Icon from 'svelte-widgets/Icon.svelte'
  import {
    Atom,
    DensityOfStates,
    ChartLine,
    BandStructure,
    Phonons,
    LinkOff,
    LinkVariant,
    FermiSurface as FermiSurfaceIcon,
    ViewGrid,
  } from 'svelte-widgets/icons'
  import SplitPane from 'svelte-widgets/SplitPane.svelte'
  import TaskStatus from 'svelte-widgets/TaskStatus.svelte'
  import Bands from './Bands.svelte'
  import BandsAndDos from './BandsAndDos.svelte'
  import Dos from './Dos.svelte'
  import {
    BANDS_CSS_COLORS,
    compute_frequency_range,
    normalize_band_structure,
    normalize_dos,
  } from './helpers.ts'
  import {
    create_bands_dos_sync,
    MIN_SIDE_BY_SIDE_WIDTH,
    SIDE_DOS_WIDTH,
  } from './synced-axes.svelte.ts'
  import {
    descriptor_lines,
    descriptor_value,
    format_axis_value,
    is_sweep_like,
    nearest_frame,
    normalize_sweep,
    series_spacing,
    validate_sweep,
  } from './sweep.ts'
  import type { Sweep, SweepFrame, SweepSeries } from './sweep.ts'
  import { create_sweep_frames } from './sweep-frames.svelte.ts'
  import type { FrameRef, FrameWindow } from './sweep-frames.svelte.ts'
  import SweepTrends from './SweepTrends.svelte'
  import { DEFAULT_PLOT_PADDING, type Sides } from '#lib/plot/core/layout.ts'
  import type {
    BaseBandStructure,
    DosData,
    ElectronicPane,
    FrequencyUnit,
    ModeValues,
    PhononSpectra,
    SpectraRecords,
  } from './types.ts'

  const PANES = [
    { pane: `structure`, icon: Atom, label: `Structure` },
    { pane: `fermi`, icon: FermiSurfaceIcon, label: `Fermi surface` },
    { pane: `bands`, icon: BandStructure, label: `Band structure` },
    { pane: `dos`, icon: DensityOfStates, label: `Density of states` },
    { pane: `phonon`, icon: Phonons, label: `Phonon spectra` },
    { pane: `trends`, icon: ChartLine, label: `Sweep descriptors` },
  ] as const
  const PANE_IDS = PANES.map(({ pane }) => pane)
  // Beside each other, the divider keeps bands and DOS this wide (px), room for their axes
  const [MIN_BANDS_WIDTH, MIN_DOS_WIDTH] = [300, 120]
  // Below this width (px) the panes stack in one column, each at its own height, rather than
  // share the viewer's height (a chat card's 650x560 squeezed the bands to a strip)
  const STACK_WIDTH = 800
  // Shorter than this (px), a plot's axes and colour bar leave its data a sliver (an 880x850
  // dashboard cell gave the phonon bands 20px, 185px still only 50px), so the side-by-side
  // layout stacks before any plot or scene gets less
  const MIN_PLOT_HEIGHT = 200
  // the DOS's share of the electronic spectra's height under their bands (see .row.stacked)
  const STACKED_DOS_SHARE = 2 / 5
  const SWEEP_FPS_RANGE = [0.25, 5] as const // frames per second while playing a sweep
  // The structure is in the Fermi data's frame when a_i · b_j / 2π is an integer matrix (its
  // cell a supercell of the zone's) or the inverse of one (the zone's cell a supercell of its).
  // Simulation outputs print ~6 significant digits, putting entries within ~1e-5 of integers,
  // while a 0.1° rotation already moves them by ~2e-3.
  const FRAME_TOL = 1e-3

  let {
    structure = $bindable(),
    fermi_data = $bindable(),
    band_data = $bindable(),
    band_structs = $bindable({}),
    doses = $bindable({}),
    phonon = $bindable(),
    sweep = $bindable(),
    series_id = $bindable(),
    frame_idx = $bindable(0),
    compare_series = $bindable(),
    descriptor = $bindable(),
    fps = $bindable(1),
    panes = $bindable(),
    units = $bindable(`THz`),
    mu = $bindable(0),
    selected_bands = $bindable(),
    layout = `auto`,
    pane_ratio = $bindable(0.5),
    row_ratio = $bindable(0.5),
    spectra_ratio = $bindable(),
    trends_ratio = $bindable(0.4),
    phonon_ratio = $bindable(0.5),
    sync_rotation = $bindable(true),
    show_controls,
    export_formats,
    export_filename = `electronic-structure`,
    on_export,
    fullscreen = $bindable(false),
    allow_file_drop = true,
    loading = $bindable(false),
    error_msg = $bindable(),
    on_file_load,
    on_error,
    structure_props = {},
    fermi_props = {},
    bands_props = {},
    dos_props = {},
    phonon_props = {},
    trends_props = {},
    ...rest
  }: HTMLAttributes<HTMLDivElement> & {
    structure?: Crystal // must share the Fermi data's Cartesian frame (same calculation)
    // Extracted Fermi surface (typed arrays or the JSON form). Set alone, or by dropping a Fermi surface file; `band_data` is the alternative source.
    fermi_data?: FermiSurfaceData | FermiSurfaceJson
    band_data?: BandGridData | BandGridJson // band grid: energy previews and band colours
    // the first band structure's k-path is drawn through the Fermi surface's zone
    band_structs?: Record<string, BaseBandStructure>
    // Densities of states keyed by label. Dropped DOS files replace them.
    doses?: Record<string, DosData>
    phonon?: PhononSpectra // phonon bands and DOS, on their own frequency axis
    // A sweep along one axis: while set, the panes show its selected frame, not the props above.
    // Pass it `$state.raw` or frozen: a deep `$state` proxies each frame on its own, so a structure
    // shared by frames reads as new on every step and rebuilds.
    sweep?: Sweep
    series_id?: string // the shown series (default: the first)
    frame_idx?: number // the shown frame of that series
    // a series shown beside it, at its frame nearest the shown frame's axis value (none: unset)
    compare_series?: string
    // the descriptor key the trends pane plots (default: the first), reset when a new sweep
    // has none of that key
    descriptor?: string
    fps?: number // frames per second when playing the sweep
    panes?: ElectronicPane[] // shown panes, default: those with data
    units?: FrequencyUnit // phonon frequency unit of the spectra
    mu?: number // Fermi surface energy relative to E_F
    selected_bands?: number[] // bands whose Fermi sheets are shown (all when unset)
    layout?: `auto` | `horizontal` | `vertical` // the 3D scenes' split, auto by their row's shape
    pane_ratio?: number // the structure's share of the scenes' row
    row_ratio?: number // the scenes' share of the viewer height above the spectra
    // the bands' share of the spectra's row beside the DOS; unset, the DOS takes the phonon
    // pane's DOS width, so the two DOS columns line up and the legend fits beside the plot
    spectra_ratio?: number
    trends_ratio?: number // the trends pane's share of the lower row beside the spectra
    phonon_ratio?: number // the electronic spectra's share of their column above the phonons
    sync_rotation?: boolean // orbiting one scene turns the other alike
    // the viewer's row; `never` also hides the panes' own controls
    show_controls?: ShowControlsProp<
      | `panes`
      | `sync-rotation`
      | `export-pane`
      | `fullscreen`
      | `series`
      | `compare`
      | `nav`
      | `step`
      | `fps`
    >
    // True while the viewer is fullscreen.
    fullscreen?: boolean
    allow_file_drop?: boolean // one drop zone for all panes: theirs are off
    // True while a dropped file is being read.
    loading?: boolean
    // Error text of the last failed drop or invalid data, shown in a dismissible notice.
    error_msg?: string
    on_file_load?: (data: { filename: string; panes: ElectronicPane[] }) => void // panes filled
    // Called with `error_msg` (and the filename for a dropped file) when loading fails.
    on_error?: (data: { error_msg: string; filename?: string }) => void
    // per-pane extras; the fused props (data, links, drop, fullscreen) override them
    structure_props?: Partial<ComponentProps<typeof Structure>>
    // Extra props for the Fermi surface pane; the props this viewer links or fuses (data, drop, fullscreen) override them.
    fermi_props?: Partial<ComponentProps<typeof FermiSurface>>
    // Extra props for the band structure pane; the props this viewer links or fuses (data, hover links, fullscreen) override them.
    bands_props?: Partial<ComponentProps<typeof Bands>>
    // Extra props for the electronic DOS pane; the props this viewer links or fuses (data, units, drop) override them.
    dos_props?: Partial<ComponentProps<typeof Dos>>
    // Extra props for the phonon bands-and-DOS pane, e.g. `{ dos_props: { normalize } }`.
    phonon_props?: Partial<ComponentProps<typeof BandsAndDos>>
    // Extra props for the sweep trends pane; the props this viewer links or fuses (data, fullscreen) override them.
    trends_props?: Partial<ComponentProps<typeof SweepTrends>>
  } & ExportProps = $props()

  link_orbits(() => sync_rotation && !frames_differ)

  const NO_RECORDS: Record<string, never> = Object.freeze({})
  let wrapper = $state<HTMLDivElement>()
  let dragover = $state(false)
  let chrome_width = $state(0)
  let viewer_width = $state(0)
  let panes_height = $state(0)
  // off screen (e.g. one of several viewers down a long page) playback holds its frame, so no
  // pane re-renders until it is scrolled back into view and plays on
  const on_screen = create_on_screen()

  // Touch screens can't hover to hide the control bar, so there it docks above the panes
  // instead of overlaying them
  const no_hover = new MediaQuery(`(hover: none)`)
  const controls_config = $derived(
    normalize_show_controls(show_controls, no_hover.current ? `always` : undefined),
  )
  // Panes drop their own fullscreen button: the viewer's one takes them all
  const pane_controls = <Name extends string>(prop: ShowControlsProp<Name> | undefined) =>
    controls_config.mode === `never`
      ? false
      : hide_controls<Name | `fullscreen`>(prop, `fullscreen`)

  // === sweep ===
  // The shown series and frame. While a sweep is set its frame's data feeds every pane.
  // `picked` is the series the viewer itself selected (series menu, trends click): a new sweep
  // without it opens at its first series, while a caller's series_id must name one.
  let picked: { sweep: Sweep; id: string } | undefined
  // the sweep's series of a prop's id, else throws naming the prop
  const series_of = (active: Sweep, prop: string, id: string): SweepSeries => {
    const match = active.series.find((entry) => entry.id === id)
    if (match) return match
    const ids = active.series.map((entry) => entry.id).join(`, `)
    throw new Error(`${prop} "${id}" is not a series of the sweep (${ids})`)
  }
  // The series, frame and compared series as state (see create_prop_state): each frame step
  // mounts and unmounts plots, whose teardowns left a derived reading the props stale (a
  // compared sweep's frame index froze)
  const nav = {
    series_id: create_prop_state(
      () => series_id,
      (id) => (series_id = id),
    ),
    frame_idx: create_prop_state(
      () => frame_idx,
      (idx) => (frame_idx = idx),
    ),
    compare_series: create_prop_state(
      () => compare_series,
      (id) => (compare_series = id),
    ),
  }
  const series = $derived.by(() => {
    if (!sweep) return undefined
    validate_sweep(sweep)
    const id = nav.series_id.current
    if (id === undefined) return sweep.series[0]
    const stale_pick = picked && picked.sweep !== sweep && picked.id === id
    if (stale_pick && !sweep.series.some((entry) => entry.id === id)) return sweep.series[0]
    return series_of(sweep, `series_id`, id)
  })
  const frame_index = $derived.by(() => {
    if (!series) return 0
    const idx = nav.frame_idx.current
    if (!Number.isFinite(idx)) throw new RangeError(`frame_idx must be finite, got ${idx}`)
    return clamp(Math.round(idx), 0, series.frames.length - 1)
  })
  // the bound series and index follow those shown (a shorter series clamps the index), and a
  // series is not compared with itself
  $effect(() => {
    if (!series) return
    const id = nav.series_id.current
    if (id !== undefined && id !== series.id) nav.series_id.current = series.id
    if (nav.frame_idx.current !== frame_index) nav.frame_idx.current = frame_index
    if (nav.compare_series.current === series.id) nav.compare_series.current = undefined
  })
  // a replaced sweep (also a dropped one), or one whose series or descriptors change in place,
  // keeps the plotted descriptor and the compared series only if it has them
  const sweep_keys = (active?: Sweep): string =>
    [...(active?.series ?? []), ...(active?.descriptors ?? [])]
      .map((entry) => (`id` in entry ? entry.id : entry.key))
      .join(`\n`)
  let kept = untrack(() => ({ sweep, keys: sweep_keys(sweep) }))
  $effect.pre(() => {
    const keys = sweep_keys(sweep)
    if (sweep === kept.sweep && keys === kept.keys) return
    kept = { sweep, keys }
    const [key, compare_id] = untrack(() => [descriptor, nav.compare_series.current])
    if (!sweep?.descriptors?.some((spec) => spec.key === key)) descriptor = undefined
    if (!sweep?.series.some(({ id }) => id === compare_id))
      nav.compare_series.current = undefined
  })
  const frames = create_sweep_frames({
    sweep: () => sweep,
    on_error: (message) => report_error(message),
  })
  const frame = $derived(series && frames.frame(series, frame_index))
  const frame_label = $derived(sweep && frame ? format_axis_value(sweep.axis, frame) : ``)
  // the frame after the shown one, wrapping as playback does
  const next_index = $derived(series ? (frame_index + 1) % series.frames.length : 0)
  // the compared series, at its frames nearest the shown frame's and its neighbours' values
  const compare_target = $derived(
    sweep &&
      series &&
      nav.compare_series.current !== undefined &&
      nav.compare_series.current !== series.id
      ? series_of(sweep, `compare_series`, nav.compare_series.current)
      : undefined,
  )
  const compared = $derived.by(() => {
    if (!compare_target || !series) return undefined
    const at = (idx: number) => nearest_frame(compare_target, series.frames[idx].value)
    return {
      series: compare_target,
      shown: at(frame_index),
      next: at(next_index).idx,
      previous: at(Math.max(0, frame_index - 1)).idx,
    }
  })
  const compare_frame = $derived(compared && frames.frame(compared.series, compared.shown.idx))
  // the compared frame lies off the shown value by more than its series' typical step (the
  // shown series' for a one-frame compared series; none when neither has a step)
  const spacing = $derived(
    compare_target && series ? series_spacing(compare_target) || series_spacing(series) : 0,
  )
  const compare_far = $derived(
    compared !== undefined && spacing > 0 && compared.shown.distance > spacing,
  )
  const with_unit = (value: number): string =>
    `${format_num(value)}${sweep?.axis.unit ? ` ${sweep.axis.unit}` : ``}`
  // the shown frames first, then their neighbours, so a step lands on loaded data
  $effect(() => {
    if (!series) return
    const own: FrameWindow = [series, [frame_index, next_index, frame_index - 1]]
    if (compared) {
      const { series: other, shown, next, previous } = compared
      frames.request(own, [other, [shown.idx, next, previous]])
    } else frames.request(own)
  })
  // the panes' data: the shown frame's in a sweep, else the props' (JSON grids parsed, as
  // sweeps parse theirs)
  const pane_data = $derived<Partial<SweepFrame>>(
    sweep
      ? (frame ?? {})
      : {
          structure,
          fermi_data: fermi_data && normalize_fermi_surface(fermi_data),
          band_data: band_data && normalize_band_grid(band_data),
          band_structs,
          doses,
          phonon,
        },
  )
  const playback = create_sequence_player({
    get count() {
      return series?.frames.length ?? 0
    },
    get index() {
      return frame_index
    },
    set index(idx) {
      nav.frame_idx.current = idx
    },
    get fps() {
      return fps
    },
    set fps(value) {
      fps = value
    },
    fps_range: SWEEP_FPS_RANGE,
    auto_play: false,
    // playback waits for the next frames' data, and while the viewer is off screen
    can_advance: () =>
      on_screen.current &&
      (!series ||
        (frames.is_ready(series, next_index) &&
          (!compared || frames.is_ready(compared.series, compared.next)))),
  })
  // The control bar plays a series of several frames and picks among several series; a single
  // frame of a single series leaves it nothing to show
  const steps = $derived((series?.frames.length ?? 0) > 1)
  const show_bar = $derived(Boolean(sweep && series && (steps || sweep.series.length > 1)))
  // Playback keys work while the viewer is focused or hovered, as in Trajectory, and leave a
  // single frame's Space and PageDown to the page
  const keys = viewer_keydown(
    (event) => steps && is_sequence_key_target(event) && playback.handle_keydown(event),
  )
  let bar_height = $state(0)
  // the hover-revealed control bar overlays the top row, whose controls sit below it
  const bar_offset = $derived(show_bar && controls_config.mode === `hover` ? bar_height : 0)
  // a frame of another series (series menu, trends click) trades places with the compared
  // series when it is that one
  const select_frame = (id: string, idx: number): void => {
    if (series && id === nav.compare_series.current) nav.compare_series.current = series.id
    picked = sweep && { sweep, id }
    nav.series_id.current = id
    nav.frame_idx.current = idx
  }
  // another series opens at its frame nearest the shown frame's axis value
  const select_series = (id: string): void => {
    const target = sweep?.series.find((entry) => entry.id === id)
    select_frame(id, target && frame ? nearest_frame(target, frame.value).idx : 0)
  }

  // === panes and layout ===
  // the panes any of the entries (frames, or the props) has data for
  const panes_with_data = (
    entries: Partial<SweepFrame>[],
    with_trends: boolean,
  ): ElectronicPane[] => {
    const some = (has: (entry: Partial<SweepFrame>) => unknown) => entries.some(has)
    const any_keys = (...records: (object | undefined)[]) =>
      records.some((record) => Object.keys(record ?? {}).length > 0)
    const filled: Record<ElectronicPane, boolean> = {
      structure: some((entry) => entry.structure),
      fermi: some((entry) => entry.fermi_data || entry.band_data),
      bands: some((entry) => any_keys(entry.band_structs)),
      dos: some((entry) => any_keys(entry.doses)),
      phonon: some(({ phonon: data }) => any_keys(data?.band_structs, data?.doses, data?.a2f)),
      trends: with_trends,
    }
    return PANE_IDS.filter((pane) => filled[pane])
  }
  const shown_series = $derived(series ? [series, ...(compared ? [compared.series] : [])] : [])
  // In a sweep, a running value per shown series of what its frames loaded so far: it grows as
  // they load and never shrinks on eviction, so panes stay and axes hold still (also across a
  // swap or a series compared again), reset by a new sweep or loader. `next` returns `prev` while
  // nothing changed and the array stays the last one while every value holds, so a load changing
  // no value re-renders nothing downstream. An effect keeps the values as state, written only on
  // change: each frame cache write would otherwise mark the whole viewer reading them.
  function running<T>(next: (loaded: SweepFrame[], prev?: T) => T): { readonly current: T[] } {
    let seen = { key: [] as unknown[], values: new WeakMap<SweepSeries, T>(), last: [] as T[] }
    const compute = (): T[] => {
      const key = [sweep, sweep?.load_frame]
      if (key.some((part, idx) => part !== seen.key[idx]))
        seen = { key, values: new WeakMap(), last: [] }
      const values = shown_series.map((entry) => {
        const loaded = entry.frames.map((_frame, idx) => frames.frame(entry, idx))
        const value = next(loaded, seen.values.get(entry))
        seen.values.set(entry, value)
        return value
      })
      const { last } = seen
      if (values.length !== last.length || values.some((value, idx) => value !== last[idx]))
        seen.last = values
      return seen.last
    }
    let current = $state.raw(untrack(compute))
    $effect.pre(() => {
      const values = compute()
      if (values !== untrack(() => current)) current = values
    })
    return {
      get current() {
        return current
      },
    }
  }
  const sweep_panes = running<ElectronicPane[]>((loaded, prev = []) => {
    const now = panes_with_data(loaded, Boolean(sweep?.descriptors?.length))
    const grown = PANE_IDS.filter((pane) => prev.includes(pane) || now.includes(pane))
    return grown.length === prev.length ? prev : grown // a superset of prev
  })
  // a pane has data once any frame loaded it, so the default layout neither waits on the shown
  // frame's load nor collapses on a frame without it
  const with_data = $derived(
    sweep
      ? PANE_IDS.filter((pane) => sweep_panes.current.some((filled) => filled.includes(pane)))
      : panes_with_data([pane_data], false),
  )
  // the frequency extent (data units) the shown series' loaded frames span, shared by the
  // sides. Each frame's extent is cached by its records, which a lazily loaded frame keeps
  // across reads, so a load costs that frame's extent, not every frame's.
  const frame_spans = new WeakMap<object, WeakMap<object, Vec2 | undefined>>()
  const frame_span = (records?: SpectraRecords): Vec2 | undefined => {
    const { band_structs: bands = NO_RECORDS, doses: dos = NO_RECORDS } = records ?? {}
    let by_dos = frame_spans.get(bands)
    if (!by_dos) frame_spans.set(bands, (by_dos = new WeakMap()))
    if (!by_dos.has(dos)) by_dos.set(dos, compute_frequency_range(bands, dos))
    return by_dos.get(dos)
  }
  const same_range = (lhs?: Vec2, rhs?: Vec2) => lhs?.[0] === rhs?.[0] && lhs?.[1] === rhs?.[1]
  // the union of the loaded frames' extents, the same range while it holds
  const running_union = (extent: (frame: SweepFrame) => Vec2 | undefined) =>
    running<Vec2 | undefined>((loaded, prev) => {
      const span = union_ranges([prev, ...loaded.map(extent)])
      return same_range(span, prev) ? prev : span
    })
  const electronic_spans = running_union(frame_span)
  const phonon_spans = running_union((entry) => frame_span(entry.phonon))
  // The mode values' (e.g. λ_qν) extent over the loaded frames, the phonon bands' colour and size
  // scale: frames compare on one scale, and the colour bar holds still instead of re-laying out
  // on every frame. Each frame's extent is cached by its mode values.
  const mode_value_extents = new WeakMap<ModeValues, Vec2 | undefined>()
  const mode_value_extent = (mode_values: ModeValues): Vec2 | undefined => {
    if (!mode_value_extents.has(mode_values)) {
      const [lo, hi] = array_extent(mode_values.values.flat())
      mode_value_extents.set(mode_values, lo <= hi ? [lo, hi] : undefined)
    }
    return mode_value_extents.get(mode_values)
  }
  const mode_value_spans = running_union(({ phonon: spectra }) =>
    spectra?.mode_values ? mode_value_extent(spectra.mode_values) : undefined,
  )
  const mode_value_scales = $derived.by((): Partial<ComponentProps<typeof Bands>> => {
    const value_range = sweep ? union_ranges(mode_value_spans.current) : undefined
    return value_range ? { color_scale: { value_range }, size_scale: { value_range } } : {}
  })
  const shown = $derived.by((): Set<ElectronicPane> => {
    if (panes?.length === 0) throw new Error(`ElectronicStructure needs at least one pane`)
    if (panes?.includes(`trends`) && !sweep?.descriptors?.length) {
      throw new Error(`ElectronicStructure's trends pane needs a sweep with descriptors`)
    }
    if (panes) return new Set(panes)
    // nothing loaded yet: the two scenes' empty states invite a drop
    return new Set(with_data.length ? with_data : [`structure`, `fermi`])
  })
  const toggle_pane = (pane: ElectronicPane): void => {
    const next = PANE_IDS.filter((id) => shown.has(id) !== (id === pane))
    if (next.length > 0) panes = next
  }
  const show_scenes = $derived(shown.has(`structure`) || shown.has(`fermi`))
  const show_spectra = $derived(shown.has(`bands`) || shown.has(`dos`))
  const show_phonon = $derived(shown.has(`phonon`))
  const show_trends = $derived(shown.has(`trends`)) // `shown` checks the sweep has descriptors
  // The frames the trends plot lacks a value for (its descriptor's or an overlay's) because
  // they never loaded (a supplied null is a value): while it shows they load in the background
  // one at a time, the shown series first, then the compared one and the rest, in index order
  // (see frames.load_background). A failed frame stays missing (in the note), never reloaded.
  const missing = $derived.by((): FrameRef[] => {
    if (!sweep || !series || !show_trends) return []
    const lines = descriptor_lines(sweep, descriptor)
    const order = new Set([...shown_series, ...sweep.series])
    return [...order].flatMap((entry) =>
      entry.frames.flatMap((_frame, idx): FrameRef[] => {
        const loaded = frames.frame(entry, idx)
        return lines.some((line) => descriptor_value(loaded, line) === undefined)
          ? [[entry, idx]]
          : []
      }),
    )
  })
  const unfilled = $derived(missing.filter(([entry, idx]) => !frames.is_settled(entry, idx)))
  $effect(() => frames.load_background(unfilled[0]))
  // the electronic spectra above the phonons, beside the trends
  const show_column = $derived(show_spectra || show_phonon)
  const column_split = $derived(show_spectra && show_phonon)
  const show_lower = $derived(show_trends || show_column)
  const lower_split = $derived(show_trends && show_column)
  const scenes_split = $derived(shown.has(`structure`) && shown.has(`fermi`))
  const spectra_split = $derived(shown.has(`bands`) && shown.has(`dos`))
  // Narrow, or too short to give each plot of the side-by-side layout MIN_PLOT_HEIGHT, the panes
  // stack in one column, each at its own height. A narrow viewer grows to fit them, a short one
  // keeps its height and scrolls them, so the height measured is the same either way and
  // stacking can't flip it.
  const narrow = $derived(viewer_width > 0 && viewer_width < STACK_WIDTH)
  // Narrower than MIN_SIDE_BY_SIDE_WIDTH, the electronic and the phonon bands each stack over
  // their DOS. The column's width comes from the viewer's rather than a measurement, which
  // stacking would widen and so flip back.
  const bands_over_dos = $derived(
    (viewer_width * (lower_split ? 1 - trends_ratio : 1)) / (compared ? 2 : 1) <
      MIN_SIDE_BY_SIDE_WIDTH,
  )
  // the heights (px) the panes need for each of their plots to get MIN_PLOT_HEIGHT, which the
  // dividers also keep them at. A DOS strip under the electronic bands has one x-axis band and
  // no title above, so the bands' share decides (the strip's 2/5 is then 133px). Comparing, the
  // first row of each side also holds its label.
  let side_label_height = $state(0)
  const label_height = $derived(compared ? side_label_height : 0)
  const scenes_min = $derived(MIN_PLOT_HEIGHT + label_height)
  const spectra_min = $derived(
    MIN_PLOT_HEIGHT / (spectra_split && bands_over_dos ? 1 - STACKED_DOS_SHARE : 1),
  )
  const phonon_min = $derived(MIN_PLOT_HEIGHT * (bands_over_dos ? 2 : 1))
  const lower_min = $derived(
    (column_split
      ? Math.max(spectra_min / phonon_ratio, phonon_min / (1 - phonon_ratio))
      : show_spectra
        ? spectra_min
        : show_phonon
          ? phonon_min
          : MIN_PLOT_HEIGHT) + (show_scenes ? 0 : label_height),
  )
  const panes_min = $derived(
    show_scenes && show_lower
      ? Math.max(scenes_min / row_ratio, lower_min / (1 - row_ratio))
      : show_scenes
        ? scenes_min
        : lower_min,
  )
  const stacked = $derived(narrow || (panes_height > 0 && panes_height < panes_min))
  // The pane in the viewer's top-right corner (on the compared side while comparing) lines its
  // own controls up left of the viewer's
  const corner_pane = $derived.by((): ElectronicPane => {
    if (!show_scenes && !show_spectra) return show_phonon ? `phonon` : `trends`
    const [first, second] = show_scenes
      ? ([`structure`, `fermi`] as const)
      : ([`bands`, `dos`] as const)
    if (!shown.has(first) || !shown.has(second)) return shown.has(first) ? first : second
    const { scene_orientation, spectra_side } = corner_side
    return (show_scenes ? scene_orientation === `horizontal` : spectra_side) ? second : first
  })
  const pane_style = (pane: ElectronicPane, side?: FrameSide): string | undefined => {
    if (pane !== corner_pane || (side && side !== corner_side) || chrome_width === 0)
      return undefined
    const top = `calc(var(--viewer-inset, 1ex) + ${bar_offset}px)`
    // beside the top row's buttons (with the same inset) with the 1px gap they keep between themselves
    const right = `calc(var(--viewer-inset, 1ex) + ${chrome_width + 1}px)`
    return `--viewer-buttons-top: ${top}; --ctrl-btn-top: ${top}; --viewer-buttons-right: ${right}; --ctrl-btn-right: ${right}`
  }
  // the top row's controls clear the overlaid control bar
  const top_row_style = $derived(
    bar_offset > 0
      ? `--viewer-buttons-top: calc(var(--viewer-inset, 1ex) + ${bar_offset}px)`
      : undefined,
  )

  // === sides ===
  // One frame's panes (scenes, spectra, phonons) and the links between them: the shown frame's,
  // and while comparing the compared series' frame beside it. Both sides share mu, units, the
  // spectra's ranges and (one orbit link) the scenes' rotation.
  type SideInputs = {
    series: () => SweepSeries | undefined
    data: () => Partial<SweepFrame> // the shown frame's in a sweep
    // its Fermi surface's shown bands
    bands: { get: () => number[] | undefined; set: (bands?: number[]) => void }
  }
  // reported anew for each structure or zone (e.g. a dropped file) while the frames differ,
  // in a sweep once per series (its frames share one calculation's frame), also when a lazily
  // loaded frame turns frames_differ off and on again
  const reported_series = new WeakSet<SweepSeries>()
  class FrameSide {
    inputs: SideInputs
    constructor(inputs: SideInputs) {
      this.inputs = inputs
      $effect(() => {
        if (!this.frames_differ) return
        const entry = this.series
        if (entry) {
          if (reported_series.has(entry)) return
          reported_series.add(entry)
        } else void [this.structure, this.k_lattice]
        const message = `The structure's lattice and the Fermi data's k_lattice are in different Cartesian frames (a_i · b_j / 2π is no integer matrix), so the scenes rotate apart`
        untrack(() => report_error(message))
      })
    }
    series = $derived.by(() => this.inputs.series())
    // the structure viewer's series: frames of one series share bond edits, a new sweep (even
    // one reusing the series' id) drops them
    structure_series_key = $derived(this.series && [sweep, this.series.id])
    data = $derived.by(() => this.inputs.data())
    // e.g. `fcc Cu · 175 GPa`, plain text (a series label may hold the trends legend's HTML)
    label = $derived.by((): string => {
      const { value, label } = this.data
      if (!sweep || !this.series || value === undefined) return ``
      const { id, label: name = id } = this.series
      return `${label_to_text(name)} · ${format_axis_value(sweep.axis, { value, label })}`
    })
    // each field on its own, so rewriting one (e.g. a pane's bound grid) leaves the others be
    structure = $derived(this.data.structure)
    band_data = $derived(this.data.band_data)
    // the frame's own surface, else what FermiSurface extracts from its band grid
    surface = $derived(this.data.fermi_data)
    // one empty record for every absent field, so a rerun without them changes nothing
    band_structs = $derived(this.data.band_structs ?? NO_RECORDS)
    doses = $derived(this.data.doses ?? NO_RECORDS)
    phonon = $derived(this.data.phonon ?? NO_RECORDS)
    first_band_struct = $derived(Object.values(this.band_structs)[0])
    // the Fermi surface's zone
    k_lattice = $derived((this.band_data ?? this.surface)?.k_lattice)
    frames_differ = $derived.by(() => {
      const { k_lattice, structure: crystal } = this
      if (!crystal || !k_lattice) return false
      const overlap = crystal.lattice.matrix.map((a_vec) =>
        k_lattice.map((b_vec) => dot(a_vec, b_vec) / (2 * Math.PI)),
      ) as Matrix3x3
      const integral = (matrix: Matrix3x3) =>
        matrix.flat().every((val) => Math.abs(val - Math.round(val)) < FRAME_TOL)
      return !integral(overlap) && !integral(inverse_3x3(overlap))
    })
    scenes_size = $state({ width: 0, height: 0 })
    // stacked, the scenes share their row while each keeps a readable width (each row is one
    // pane high, so stacking them too only doubles the scroll)
    scene_orientation = $derived(
      layout !== `auto`
        ? layout
        : stacked
          ? this.scenes_size.width / 2 >= MIN_PANE_SIZE.width
            ? `horizontal`
            : `vertical`
          : pick_pane_orientation(this.scenes_size.width, this.scenes_size.height),
    )
    spectra_width = $state(0)
    spectra_height = $state(0)
    spectra_side = $derived(spectra_split && this.spectra_width >= MIN_SIDE_BY_SIDE_WIDTH)
    // Left padding the DOS settled on beside the bands (its tick labels and their margin),
    // which the bands mirror on their right (room for the E_F label), centring the divider
    dos_left_padding = $state<number>()
    // the density extents its DOS plots drew, shared by both sides while comparing
    dos_density = $state<Vec2>()
    phonon_density = $state<Vec2>()
    a2f_density = $state<Vec2>()
    link = new FermiBandsLink({
      band_data: () => this.band_data,
      band_struct: () => this.first_band_struct,
      k_lattice: () => this.k_lattice,
      mu: { get: () => mu, set: (value) => (mu = value) },
      selected_bands: () => this.inputs.bands.get(),
      bands_props: () => bands_props,
      fermi_props: () => fermi_props,
    })
    sync = create_bands_dos_sync({
      band_structs: () => this.band_structs,
      doses: () => this.doses,
      units: () => units,
      fermi_level: () => this.link.fermi_energy, // the grid's E_F, else the spectra's own
      bands_props: () => bands_props,
      dos_props: () => dos_props,
      side_by_side: () => this.spectra_side,
      size: () => [this.spectra_width, this.spectra_height],
      data_range: () => union_ranges(electronic_spans.current),
      base_padding: DEFAULT_PLOT_PADDING,
    })
    // the energy marked on both spectra: the previewed surface's, else the hovered one
    reference_energy = $derived(this.link.reference_frequency ?? this.sync.hovered_frequency)
  }
  const main_side = new FrameSide({
    series: () => series,
    data: () => pane_data,
    bands: { get: () => selected_bands, set: (bands) => (selected_bands = bands) },
  })
  // the compared side's own band selection (another series numbers its bands its own way),
  // reset with the compared series
  let compare_bands = $derived.by((): number[] | undefined => void compare_target)
  const compare_side = new FrameSide({
    series: () => compared?.series,
    data: () => compare_frame ?? {},
    bands: { get: () => compare_bands, set: (bands) => (compare_bands = bands) },
  })
  const sides = $derived(compared ? [main_side, compare_side] : [main_side])
  const corner_side = $derived(compared ? compare_side : main_side)
  const frames_differ = $derived(sides.some((side) => side.frames_differ))
  // The DOS density (and α²F) axes: in a sweep they grow to the largest value shown so far and hold, as
  // the frequency spans do, so stepping frames moves no axis (no re-laid ticks, padding or band
  // lines) and frames compare on one scale; a new sweep, series, unit or normalization starts
  // over. Without a sweep, compared sides share the union of their extents.
  const running_density = (
    field: `dos_density` | `phonon_density` | `a2f_density`,
    scale_key: () => unknown,
  ) => {
    let held: { key: unknown[]; range?: Vec2 } = { key: [] }
    return (): Vec2 | undefined => {
      if (!sweep && !compared) return undefined
      const extents = sides.map((side) => side[field])
      if (!sweep) return union_ranges(extents)
      const key = [sweep, units, scale_key(), ...shown_series]
      if (key.length !== held.key.length || key.some((part, idx) => part !== held.key[idx]))
        held = { key }
      const next = union_ranges([held.range, ...extents])
      if (!same_range(next, held.range)) held.range = next
      return held.range
    }
  }
  const phonon_normalize = () => phonon_props.dos_props?.normalize
  const dos_range = $derived.by(running_density(`dos_density`, () => dos_props.normalize))
  const phonon_range = $derived.by(running_density(`phonon_density`, phonon_normalize))
  const a2f_range = $derived.by(running_density(`a2f_density`, phonon_normalize))

  // === file drop ===
  const report_error = (message: string, filename?: string): void => {
    error_msg = message
    on_error?.({ error_msg: message, filename })
  }
  // Fill the panes a parsed file has data for (a trajectory: its final frame's structure and a
  // vaspout.h5's DOS, never bands; phonon spectra: the phonon pane), else say why it fills none
  // Written data is frozen: a $bindable deep-proxies what it's assigned, but a proxy must return
  // a frozen object's fields as-is (Proxy invariant), sparing the panes ~1.4 µs per number read
  const fill = async (opened: OpenedMaterial): Promise<ElectronicPane[] | string> => {
    const { filename } = opened
    if (opened.type === `json_browser` && is_sweep_like(opened.data)) {
      let dropped: Sweep
      try {
        dropped = normalize_sweep(opened.data)
      } catch (error) {
        return to_error(error).message
      }
      sweep = Object.freeze(dropped)
      nav.series_id.current = undefined
      nav.frame_idx.current = 0
      const dropped_frames = dropped.series.flatMap((entry) => entry.frames)
      return panes_with_data(dropped_frames, Boolean(dropped.descriptors?.length))
    }
    if (sweep) {
      return `${filename} is no sweep JSON: while a sweep is shown the viewer takes only sweeps`
    }
    if (opened.type === `fermi_surface`) {
      if (is_fermi_surface_data(opened.data))
        [fermi_data, band_data] = [opened.data, undefined]
      else [band_data, fermi_data] = [opened.data, undefined]
      return [`fermi`]
    }
    if (opened.type === `structure` || opened.type === `trajectory`) {
      const run = opened.type === `trajectory` ? opened.data : undefined
      const crystal = run
        ? (await materialize_frame_result(run.read_frame(run.frame_count - 1))).structure
        : opened.data
      if (!is_crystal(crystal))
        return `${filename} holds no periodic structure: its Fermi surface needs a lattice`
      structure = crystal
      const electronic = run?.metadata.electronic
      const dos = is_plain_object(electronic) ? normalize_dos(electronic.dos) : null
      if (dos) doses = Object.freeze({ [filename]: dos })
      return dos ? [`structure`, `dos`] : [`structure`]
    }
    const vasp = opened.type === `vaspout_electronic` ? opened.data : null
    const json = opened.type === `json_browser` ? opened.data : null
    const unwrap = (key: string): unknown =>
      is_plain_object(json) && key in json ? json[key] : json
    const bands = vasp ? vasp.bands : normalize_band_structure(unwrap(`band_structure`))
    const dos = vasp ? vasp.dos : normalize_dos(unwrap(`dos`))
    if (!bands && !dos) {
      const kind = opened.type.replaceAll(`_`, ` `)
      return `${filename} is ${kind} data, not a structure, Fermi surface, band structure or DOS`
    }
    // phonon spectra go to the phonon pane, beside (not into) the electronic ones
    const filled: ElectronicPane[] = []
    if (bands?.type === `electronic`) {
      band_structs = Object.freeze({ [filename]: bands })
      filled.push(`bands`)
    }
    if (dos?.type === `electronic`) {
      doses = Object.freeze({ [filename]: dos })
      filled.push(`dos`)
    }
    if (bands?.type === `phonon` || dos?.type === `phonon`) {
      // mode values are placed on their own band structure's path, so leave with it
      phonon = Object.freeze({
        ...phonon,
        ...(bands?.type === `phonon` && {
          band_structs: { [filename]: bands },
          mode_values: undefined,
        }),
        ...(dos?.type === `phonon` && { doses: { [filename]: dos } }),
      })
      filled.push(`phonon`)
    }
    return filled
  }
  const drop_zone = raw_file_drop_zone({
    allow: () => allow_file_drop,
    set_loading: (value) => (loading = value),
    on_dragover: (over) => (dragover = over),
    on_error: (message) => report_error(message),
    on_drop: async (source) => {
      error_msg = undefined
      const opened = await open_material(source)
      try {
        const filled = await fill(opened)
        if (typeof filled === `string`) return report_error(filled, opened.filename)
        // a pane the file filled shows even when the caller's pane list left it out, trends
        // only while the (dropped) sweep has descriptors
        const has_trends = Boolean(sweep?.descriptors?.length)
        if (panes)
          panes = PANE_IDS.filter(
            (pane) =>
              filled.includes(pane) ||
              (panes?.includes(pane) && (pane !== `trends` || has_trends)),
          )
        on_file_load?.({ filename: opened.filename, panes: filled })
      } finally {
        opened.dispose()
      }
    },
  })
</script>

<div
  bind:this={wrapper}
  bind:contentRect={null, (box: DOMRectReadOnly) => (viewer_width = box.width)}
  role="group"
  aria-label="Electronic structure viewer"
  data-export-backdrop
  aria-keyshortcuts={
    shows_fullscreen_toggle(controls_config) ? SHORTCUTS.fullscreen.keys : undefined
  }
  {...rest}
  class={[
    `electronic-structure`,
    show_scenes && show_lower ? `two-rows` : `one-row`,
    { dragover, stacked, narrow },
    rest.class,
  ]}
  {@attach drop_zone}
  {@attach keys}
  {@attach on_screen.attach}>
  {#if sweep && series && show_bar}
    <SequenceControlBar {controls_config} {fullscreen} bind:height={bar_height}>
      {#if sweep.series.length > 1 && controls_config.visible(`series`)}
        {@render series_menu(`Series`, series.id, sweep.series, select_series, false)}
      {/if}
      {#if sweep.series.length > 1 && controls_config.visible(`compare`)}
        {const others = $derived(sweep.series.filter(({ id }) => id !== series.id))}
        {@render series_menu(
          `Compare with`,
          compared?.series.id ?? ``,
          others,
          (id) => (nav.compare_series.current = id || undefined),
          true,
        )}
      {/if}
      {#if steps}
        <SequenceControls
          visible={controls_config.visible}
          {playback}
          item_name="frame"
          aria_label="{label_to_text(sweep.axis.label)} frame"
          aria_valuetext={frame_label}
          disable_step_while_playing={false} />
      {/if}
      <span class="frame-status" aria-live="polite">
        {frame_label}
        {#if frames.is_loading(series, frame_index)}<small>loading…</small>{/if}
        {#if frame?.status?.unstable}<small class="unstable">unstable</small>{/if}
        {#if frame?.status?.note}<small>{frame.status.note}</small>{/if}
      </span>
    </SequenceControlBar>
  {/if}

  <div class="panes" bind:clientHeight={panes_height}>
    <ViewerChrome
      {controls_config}
      bind:fullscreen
      {wrapper}
      style={top_row_style}
      {@attach observe_size(({ width }) => (chrome_width = width))}>
      {#if
        show_scenes && (scenes_split || compared) && controls_config.visible(`sync-rotation`)
      }
        {const linked = $derived(sync_rotation && !frames_differ)}
        <button
          type="button"
          class="sync-rotation-toggle"
          aria-pressed={linked}
          disabled={frames_differ}
          title={
            frames_differ
              ? `Structure and Fermi data are in different frames: their rotations can't be linked`
              : linked
                ? `Unlink the scenes' rotations`
                : `Link the scenes' rotations`
          }
          onclick={() => (sync_rotation = !sync_rotation)}>
          <Icon icon={linked ? LinkVariant : LinkOff} />
        </button>
      {/if}
      {#if controls_config.visible(`panes`)}
        <ToolbarMenu label="Shown panes" class="panes-menu">
          {#snippet button()}
            <Icon icon={ViewGrid} />
          {/snippet}
          {#each PANES as { pane, icon, label } (pane)}
            {#if pane !== `trends` || sweep?.descriptors?.length}
              <button
                type="button"
                class={[`view-mode-option`, { selected: shown.has(pane) }]}
                aria-pressed={shown.has(pane)}
                disabled={shown.size === 1 && shown.has(pane)}
                title={
                  with_data.includes(pane)
                    ? undefined
                    : `No ${label.toLowerCase()} data loaded`
                }
                onclick={() => toggle_pane(pane)}>
                <Icon {icon} />
                <span>{label}</span>
              </button>
            {/if}
          {/each}
        </ToolbarMenu>
      {/if}
      <!-- each pane exports itself; this one exports the whole viewer as one figure -->
      {#if controls_config.visible(`export-pane`)}
        <ExportPane
          sources={figure_sources(() => wrapper)}
          filename={export_filename}
          {export_formats}
          {on_export}
          toggle_props={{ title: `Export all panes` }} />
      {/if}
    </ViewerChrome>

    {#if show_scenes}
      {@render sided(scenes_row, true)}
    {/if}

    {#if show_scenes && show_lower && !stacked}
      <SplitPane
        orientation="vertical"
        bind:ratio={row_ratio}
        min_px={scenes_min}
        second_min_px={lower_min}
        aria-label="Resize 3D scenes and the plots below" />
    {/if}

    {#if show_lower}
      <div
        class={[`row lower`, lower_split ? `horizontal` : `single`]}
        style={show_scenes ? undefined : top_row_style}>
        {#if show_trends && sweep && series}
          <div class="pane" data-pane="trends" style={pane_style(`trends`)}>
            <SweepTrends
              {...trends_props}
              {sweep}
              frame_of={frames.frame}
              load_state_of={frames.load_state}
              series_id={series.id}
              frame_idx={frame_index}
              compare={
                compared && { series_id: compared.series.id, frame_idx: compared.shown.idx }
              }
              bind:descriptor
              on_frame_select={select_frame}
              show_controls={pane_controls(trends_props.show_controls)} />
            {#if unfilled.length > 0}
              {const trend_frames = $derived(
                sweep.series.flatMap((entry) => entry.frames).length,
              )}
              {const filled = $derived(trend_frames - missing.length)}
              <small
                class="trends-fill"
                role="status"
                title="{filled} of {trend_frames} frames loaded for the trends, loading the rest">
                {filled}/{trend_frames}
              </small>
            {/if}
          </div>
        {/if}
        {#if lower_split && !stacked}
          <SplitPane
            bind:ratio={trends_ratio}
            aria-label="Resize sweep descriptors and spectra" />
        {/if}
        {#if show_column}
          {@render sided(spectra_column, !show_scenes || stacked)}
        {/if}
      </div>
    {/if}
  </div>

  <!-- a series select, with a `none` option (empty value) for the compared series; options are
  plain text, series labels may hold the trends legend's HTML -->
  {#snippet series_menu(
    title: string,
    value: string,
    options: SweepSeries[],
    on_pick: (id: string) => void,
    none: boolean,
  )}
    <label class="series-control">
      {title}
      <select {value} onchange={(event) => on_pick(event.currentTarget.value)}>
        {#if none}<option value="">none</option>{/if}
        {#each options as { id, label = id } (id)}
          <option value={id}>{label_to_text(label)}</option>
        {/each}
      </select>
    </label>
  {/snippet}

  <!-- the frame panes of one side, or while comparing both sides next to each other, each
  labelled by its series and axis value in the first row -->
  {#snippet sided(content: Snippet<[FrameSide]>, labelled: boolean)}
    <!-- keyed by side, so comparing mounts and drops only the compared side's panes -->
    <div class={[`sides`, { compare: compared }]}>
      {#each sides as side (side)}
        <div class="side">
          {#if compared && labelled}
            <div class="side-label" bind:clientHeight={side_label_height}>
              {side.label}
              {#if side === compare_side && compare_far && frame}
                <small class="far" role="status">
                  no frame within {with_unit(spacing)} of {with_unit(frame.value)}
                </small>
              {/if}
            </div>
          {/if}
          {@render content(side)}
        </div>
      {/each}
    </div>
  {/snippet}

  {#snippet scenes_row(side: FrameSide)}
    <div
      class={[`row scenes`, scenes_split ? side.scene_orientation : `single`]}
      style={top_row_style}
      bind:contentRect={
        null,
        (box: DOMRectReadOnly) =>
          ({ width: side.scenes_size.width, height: side.scenes_size.height } = box)
      }>
      {#if shown.has(`structure`)}
        <div class="pane" data-pane="structure" style={pane_style(`structure`, side)}>
          <Structure
            structure_series_key={side.structure_series_key}
            {...structure_props}
            bind:structure={
              () => side.structure,
              (value) => {
                if (!sweep && is_crystal(value)) structure = value
              }
            }
            show_controls={pane_controls(structure_props.show_controls)}
            allow_file_drop={false} />
        </div>
      {/if}
      {#if scenes_split && !stacked}
        <SplitPane
          orientation={side.scene_orientation}
          bind:ratio={pane_ratio}
          aria-label="Resize structure and Fermi surface panes" />
      {/if}
      {#if shown.has(`fermi`)}
        {const { link } = $derived(side)}
        <div class="pane" data-pane="fermi" style={pane_style(`fermi`, side)}>
          <FermiSurface
            {...fermi_props}
            bind:fermi_data={
              () => side.surface,
              (value) => {
                if (sweep) side.surface = value
                else fermi_data = value
              }
            }
            bind:band_data={
              () => side.band_data,
              (value) => {
                if (!sweep) band_data = value
              }
            }
            show_controls={pane_controls(fermi_props.show_controls)}
            allow_file_drop={false}
            wigner_seitz={fermi_props.wigner_seitz ?? Boolean(side.first_band_struct)}
            selected_spins={link.selected_spins}
            previewing={link.previewing}
            bind:color_property={link.color_property}
            bind:mu={link.mu}
            bind:selected_bands={side.inputs.bands.get, side.inputs.bands.set}
            bind:isolated_band={link.isolated_band}
            k_marker={link.path.hovered_k_point}
            k_path={link.k_path}
            on_point_hover={chain_callbacks(link.fermi_hover, fermi_props.on_point_hover)} />
        </div>
      {/if}
    </div>
  {/snippet}

  <!-- the electronic spectra above the phonons -->
  {#snippet spectra_column(side: FrameSide)}
    {const { link, sync } = $derived(side)}
    <div class={[`row column`, column_split ? `vertical` : `single`]}>
      {#if show_spectra}
        <div
          class={[
            `row spectra`,
            spectra_split ? (side.spectra_side ? `side` : `stacked`) : `single`,
          ]}
          style:--linked-tick-font-size={side.sync.tick_font_size}
          bind:contentRect={
            null,
            (box: DOMRectReadOnly) =>
              ({ width: side.spectra_width, height: side.spectra_height } = box)
          }>
          {#if shown.has(`bands`)}
            <div class="pane" data-pane="bands" style={pane_style(`bands`, side)}>
              <Bands
                path_length={sweep ? 1 : undefined}
                {...bands_props}
                band_structs={side.band_structs}
                bind:units
                fermi_level={sync.fermi_level}
                show_controls={pane_controls(bands_props.show_controls)}
                padding={{
                  r: side.spectra_side ? (side.dos_left_padding ?? 20) : 5,
                  ...bands_props.padding,
                  ...sync.shared_padding,
                }}
                y_axis={sync.y_axes[0]}
                bind:view={sync.views[0]}
                bind:resolved_padding={() => undefined, sync.raise_padding}
                bind:hovered_frequency={sync.hovered.bands}
                reference_frequency={side.reference_energy}
                line_kwargs={link.line_kwargs}
                bind:band_spin_mode={link.band_spin_mode}
                bind:x_positions={link.x_positions}
                highlighted_band_index={link.highlighted_band}
                highlighted_qpoint_index={link.path.active_qpoint}
                highlighted_qpoint_range={link.path.highlighted_qpoint_range}
                hover_config={link.bands_hover_config}
                on_point_hover={chain_callbacks(link.band_hover, bands_props.on_point_hover)}
                on_plot_click={chain_callbacks(link.band_click, bands_props.on_plot_click)}>
                {#snippet children(ctx)}
                  {@render bands_props.children?.(ctx)}
                  <!-- E_F (and shown energy) crossings, coloured like the line at that
                  energy; the 3D markers resolve their colours on this node -->
                  <svg
                    bind:this={link.crossings_svg}
                    class="band-crossings"
                    width={ctx.width}
                    height={ctx.height}>
                    {#each link.crossings as { x, energy, level }}
                      {#if in_range(x, ctx.x_range) && in_range(energy, ctx.y_range)}
                        <circle
                          cx={ctx.x_scale_fn(x)}
                          cy={ctx.y_scale_fn(energy)}
                          r="3"
                          fill={BANDS_CSS_COLORS[level]}
                          stroke="var(--page-bg, white)" />
                      {/if}
                    {/each}
                  </svg>
                {/snippet}
              </Bands>
            </div>
          {/if}
          {#if shown.has(`dos`)}
            {#if side.spectra_side}
              <SplitPane
                bind:ratio={
                  () => spectra_ratio ?? 1 - SIDE_DOS_WIDTH / side.spectra_width,
                  (ratio) => (spectra_ratio = ratio)
                }
                max_ratio={1}
                min_px={MIN_BANDS_WIDTH}
                second_min_px={MIN_DOS_WIDTH}
                aria-label="Resize band structure and DOS" />
            {/if}
            <div class="pane" data-pane="dos" style={pane_style(`dos`, side)}>
              <Dos
                {...dos_props}
                doses={side.doses}
                bind:units
                fermi_level={sync.fermi_level}
                show_controls={pane_controls(dos_props.show_controls)}
                orientation={side.spectra_side ? `horizontal` : `vertical`}
                x_axis={sync.dos_x_axis}
                y_axis={sync.y_axes[1]}
                density_range={dos_props.density_range ?? dos_range}
                bind:density_extent={side.dos_density}
                bind:view={sync.views[1]}
                bind:resolved_padding={
                  () => undefined,
                  (padding: Required<Sides> | undefined) => {
                    sync.raise_padding(padding)
                    side.dos_left_padding = padding?.l
                  }
                }
                bind:hovered_frequency={
                  () => sync.hovered.dos,
                  (energy) => {
                    sync.hovered.dos = energy
                    link.hovered_energy = energy
                  }
                }
                reference_frequency={side.reference_energy}
                padding={{ ...dos_props.padding, ...sync.shared_padding }} />
            </div>
          {/if}
        </div>
      {/if}
      {#if column_split && !stacked}
        <SplitPane
          orientation="vertical"
          bind:ratio={phonon_ratio}
          min_px={spectra_min}
          second_min_px={phonon_min}
          aria-label="Resize electronic and phonon spectra" />
      {/if}
      {#if show_phonon}
        {const { phonon: spectra } = $derived(side)}
        <div class="pane" data-pane="phonon" style={pane_style(`phonon`, side)}>
          <BandsAndDos
            {...phonon_props}
            bands_props={{
              mode_values: spectra.mode_values,
              path_length: sweep ? 1 : undefined,
              ...mode_value_scales,
              ...phonon_props.bands_props,
              show_controls: pane_controls(phonon_props.bands_props?.show_controls),
            }}
            dos_props={{
              ...phonon_props.dos_props,
              show_controls: pane_controls(phonon_props.dos_props?.show_controls),
            }}
            bz_props={{ ...phonon_props.bz_props, allow_file_drop: false }}
            band_structs={spectra.band_structs ?? {}}
            doses={spectra.doses ?? {}}
            a2f={spectra.a2f}
            frequency_range={union_ranges(phonon_spans.current)}
            density_range={phonon_props.density_range ?? phonon_range}
            bind:density_extent={side.phonon_density}
            a2f_range={phonon_props.a2f_range ?? a2f_range}
            bind:a2f_extent={side.a2f_density}
            bind:units />
        </div>
      {/if}
    </div>
  {/snippet}

  {#if loading}
    <TaskStatus overlay spinner label="Loading file..." />
  {/if}
  <ViewerError bind:message={error_msg} dismissible />
</div>

<style>
  /* One frame and background for all panes, theirs transparent and filling their cells
     (Structure's root is display: contents, so its viewer sizes through its variables). The
     rows and panes split at --split-pane-size, which each SplitPane sets on its parent. */
  .electronic-structure {
    position: relative;
    display: flex;
    flex-direction: column;
    container-type: inline-size;
    width: var(--electronic-width, 100%);
    height: var(--electronic-height, 500px);
    border-radius: var(--scene-border-radius);
    /* one scene well around every pane: the scenes inside don't tint it again */
    background: var(--scene-bg);
    /* the Structure pane's buttons match the Fermi pane's and the top row's they share a row with */
    --struct-buttons-gap: 1px;
    /* by the screen's width, not each pane's, or the buttons sharing a row would be offset */
    --viewer-inset: clamp(2px, 2vw - 4px, 1ex);
    --struct-buttons-btn-padding: 4px;
    --struct-buttons-align: center;
    /* the control bar spans the viewer's top edge, so it takes the viewer's corners there */
    --sequence-controls-border-radius: var(--scene-border-radius) var(--scene-border-radius) 0
      0;
    --struct-height: 100%;
    --struct-min-width: 0;
    --fermi-height: 100%;
    > :global(*) {
      --scene-bg: transparent;
      --scene-border-radius: 0;
    }
    &.two-rows {
      height: var(--electronic-height, 860px);
      > .panes {
        grid-template-rows: minmax(0, var(--split-pane-size, 50%)) minmax(0, 1fr);
      }
    }
    /* stacked: one column of full-width panes, each its own height. Narrow, the viewer grows to
       fit them (a chat thread or page scrolls it as a whole); a host that must keep it in a
       fixed box sets --electronic-stacked-height, and the panes then scroll inside. Short, it
       keeps its height and scrolls them. */
    &.narrow {
      height: var(--electronic-stacked-height, auto);
    }
    &.stacked {
      --pane-height: var(--electronic-stacked-pane-height, 320px);
      > .panes {
        display: flex;
        flex-direction: column;
        overflow-y: auto;
      }
      .row:not(.side),
      .sides,
      .sides > .side {
        display: flex;
        flex: none;
        flex-direction: column;
      }
      /* a rule between consecutive items of each stacked column, as between compared sides */
      > .panes > * + *,
      :is(.row:not(.side), .sides, .sides > .side) > * + * {
        border-top: var(--pane-rule);
      }
      .sides > .side + .side {
        border-left: none;
      }
      .pane,
      .row.side {
        flex: none;
        height: var(--pane-height);
      }
      .row.side > .pane {
        height: auto;
      }
      .row.scenes.horizontal {
        flex-direction: row;
        > .pane {
          flex: 1;
        }
        > * + * {
          border-top: none;
          border-left: var(--pane-rule);
        }
      }
    }
    /* below MIN_SIDE_BY_SIDE_WIDTH the phonon pane stacks its DOS under its bands */
    @container (width < 520px) {
      &.stacked [data-pane='phonon'] {
        height: calc(2 * var(--pane-height));
      }
    }
    &.dragover {
      outline: var(--electronic-dragover-border, var(--dragover-border));
      outline-offset: -1px;
      background-color: var(--electronic-dragover-bg, var(--dragover-bg));
    }
    &:fullscreen {
      width: 100vw;
      height: 100vh;
      border-radius: 0;
    }
  }
  /* isolated so nothing in the panes (their buttons, a host's tool) stacks above the hover
     control bar overlaying them, also while panes scroll up under it */
  .panes {
    position: relative;
    isolation: isolate;
    display: grid;
    flex: 1;
    min-height: 0;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  }
  /* the same blue ToolbarMenu marks selected options with; .panes outranks ViewerChrome's
     hover color, so the pressed state stays blue under the pointer */
  .panes .sync-rotation-toggle[aria-pressed='true'] {
    color: var(
      --accent-color,
      var(--menu-option-selected-color, light-dark(#2563eb, #6ea8ff))
    );
  }
  /* one cell the content fills (an auto row would size to a plot's default height instead) */
  .row,
  .pane {
    position: relative;
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    min-width: 0;
    min-height: 0;
  }
  .row {
    &.horizontal {
      grid-template-columns: minmax(0, var(--split-pane-size, 50%)) minmax(0, 1fr);
    }
    &.vertical {
      grid-template-rows: minmax(0, var(--split-pane-size, 50%)) minmax(0, 1fr);
    }
    &.lower.horizontal {
      grid-template-columns: minmax(0, var(--split-pane-size, 40%)) minmax(0, 1fr);
    }
    &.side {
      grid-template-columns: minmax(0, var(--split-pane-size, 78%)) minmax(0, 1fr);
    }
    &.stacked {
      grid-template-rows: minmax(0, 3fr) minmax(0, 2fr);
    }
  }
  .pane > :global(:not(.structure-fullscreen-root)) {
    height: 100%;
  }
  .band-crossings {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .series-control {
    display: flex;
    gap: 0.4em;
    align-items: center;
  }
  /* one cell per side: compared sides split their row in half, a hairline between them.
     Direct children only: `.row.side` is the spectra row with bands beside the DOS. */
  .sides {
    display: grid;
    grid-auto-columns: minmax(0, 1fr);
    grid-auto-flow: column;
    grid-template-rows: minmax(0, 1fr);
    min-width: 0;
    min-height: 0;
    > .side {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      > .row {
        flex: 1;
      }
    }
    > .side + .side {
      border-left: var(--pane-rule);
    }
  }
  .side-label,
  .frame-status {
    display: flex;
    gap: 0.5em;
    align-items: baseline;
    white-space: nowrap;
    :is(.far, .unstable) {
      color: var(--warning-color, darkorange);
    }
  }
  .side-label {
    padding: 2px 1ex;
    font-size: 0.85em;
  }
  .trends-fill {
    position: absolute;
    top: 4px;
    left: 50%;
    translate: -50%;
    pointer-events: none;
    color: var(--text-color-muted, currentColor);
    font-size: 0.8em;
  }
  .frame-status small {
    color: var(--text-color-muted, currentColor);
  }
</style>
