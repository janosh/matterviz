// Side-by-side plots (bands + DOS) that share a frequency / energy axis: one y_axis config per
// panel and the live view of each, linked so a zoom in either panel moves the other while a
// reset returns both to the shared range.
import type { Sides } from '#lib/plot/core/layout.ts'
import type { Vec2 } from '#lib/math.ts'
import { vec2_equal } from '#lib/plot/core/interactions.ts'
import { tick_font_size } from '#lib/plot/core/tick-layout.ts'
import {
  axis_with_range,
  is_valid_range,
  max_side_padding,
} from '#lib/plot/core/shared-axes.ts'
import type { AxisConfig, AxisRanges } from '#lib/plot/core/types.ts'
import {
  compute_frequency_range,
  electronic_energy_unit,
  extract_efermi,
  spectral_type,
} from './helpers.ts'
import { frequency_unit_per_thz, parse_frequency_unit } from './frequency-units.ts'
import type { BaseBandStructure, DosData, FrequencyUnit } from './types.ts'

// Narrowest row (px) a DOS sits beside its bands in (BandsAndDos, ElectronicStructure); below
// it stacks under them
export const MIN_SIDE_BY_SIDE_WIDTH = 520
// Width (px) of a DOS beside its bands: room for its legend to the right of the plot, and one
// column for the electronic and phonon DOS stacked in an ElectronicStructure
export const SIDE_DOS_WIDTH = 200

// Floor for the vertical padding two side-by-side panels share. A panel that moves its
// legend/colorbar outside widens its own bottom margin, and the other panel must follow or the
// shared frequency axis drifts; the panels report what they settled on and the floor is only
// ever raised (half-pixel tolerance), so the feedback through the plot solver cannot oscillate.
// It starts over at each new panels size, where the margins settle anew (one raised in a short
// stacked pane, or while a layout switch briefly squeezed the DOS and wrapped its title, would
// otherwise shrink the plots for good).
export function shared_resolved_padding_floor(size: () => Vec2) {
  let floor = $state<{ size: Vec2; value: Sides }>({ size: [0, 0], value: {} })
  const current = (): Sides => (vec2_equal(floor.size, size()) ? floor.value : {})
  return {
    get value(): Sides {
      return current()
    },
    raise(resolved: Required<Sides> | undefined): void {
      if (!resolved) return
      const { t = 0, b = 0 } = current()
      const next = { t: Math.max(t, resolved.t), b: Math.max(b, resolved.b) }
      const rises = next.t > t + 0.5 || next.b > b + 0.5
      if (rises || !vec2_equal(floor.size, size())) floor = { size: size(), value: next }
    },
  }
}

interface BandsDosSyncInputs {
  band_structs: () => Record<string, BaseBandStructure>
  doses?: () => Record<string, DosData> // none: the panel beside the bands is not a DOS
  units: () => FrequencyUnit
  fermi_level?: () => number | undefined
  // the panels' caller props whose axes and padding the sync extends
  bands_props?: () => { y_axis?: AxisConfig; padding?: Sides }
  dos_props?: () => { x_axis?: AxisConfig; y_axis?: AxisConfig; padding?: Sides }
  // DOS horizontal beside the bands (frequency on both y axes); false stacks it below with
  // density on y, where only the bands axis takes part in the link
  side_by_side: () => boolean
  size: () => Vec2 // the panels' [width, height] (px), at each new one their shared padding resets
  // the frequency extent (data units) to span instead of the shown data's, e.g. a sweep's
  // frames' so the axis holds still while stepping through them
  data_range?: () => Vec2 | undefined
  // further values (data units) the data's extent spans, e.g. measured points on the bands
  measured?: () => readonly number[]
  // false keeps the two frequency axes independent (no shared range, no zoom link)
  shared_axis?: () => boolean
  sync_zoom?: () => boolean // default true
  // Top/bottom padding both side-by-side panels start from
  base_padding: Sides
}

// Everything a bands panel and a DOS panel need to share one frequency / energy axis: the
// data range both span, the Fermi level, a y_axis config per panel, the two panels' live views
// linked on y, and the vertical padding that keeps their y scales pixel-aligned (BandsAndDos).
export function create_bands_dos_sync(inputs: BandsDosSyncInputs) {
  const shared = () => inputs.shared_axis?.() ?? true
  const doses = () => inputs.doses?.() ?? {}
  const bands_props = () => inputs.bands_props?.() ?? {}
  const dos_props = () => inputs.dos_props?.() ?? {}
  const unit_factor = $derived.by(() => {
    if (spectral_type(inputs.band_structs(), doses()) !== `phonon`) {
      // bands are eV: a DOS on their axis must be too
      const beside_bands = Object.keys(inputs.band_structs()).length > 0
      electronic_energy_unit(Object.values(doses()), beside_bands)
      return 1
    }
    const unit = inputs.units()
    return frequency_unit_per_thz(parse_frequency_unit(unit) ?? unit)
  })
  // A caller's valid frequency range (the bands', else the DOS's frequency axis, both in
  // display units) is the shared one, else data_range, else the data's padded extent
  const shared_range = $derived.by(() => {
    if (!shared()) return undefined
    const dos_axis = inputs.side_by_side() ? dos_props().y_axis : dos_props().x_axis
    const caller = [bands_props().y_axis?.range, dos_axis?.range].find(is_valid_range)
    if (caller) return caller
    const range =
      inputs.data_range?.() ??
      compute_frequency_range(inputs.band_structs(), doses(), 0.02, inputs.measured?.())
    return range ? ([range[0] * unit_factor, range[1] * unit_factor] as Vec2) : undefined
  })
  const fermi_level = $derived(
    inputs.fermi_level?.() ?? extract_efermi(inputs.band_structs()) ?? extract_efermi(doses()),
  )
  // Side by side, the DOS axis label defaults to empty since the bands axis already names
  // the quantity; a caller's label still wins
  const y_axes = $derived<AxisConfig[]>([
    axis_with_range(bands_props().y_axis, shared_range),
    inputs.side_by_side()
      ? axis_with_range({ label: ``, ...dos_props().y_axis }, shared_range)
      : { ...dos_props().y_axis },
  ])
  // Stacked, a vertical DOS plots frequency along x, so the shared range moves to its x axis
  const dos_x_axis = $derived<AxisConfig>({
    ...axis_with_range(undefined, inputs.side_by_side() ? undefined : shared_range),
    ...dos_props().x_axis,
  })
  // Each panel's `view` (bind:view). Side by side both y axes carry the frequency, so the
  // panel whose y view moved since the last agreed range leads and the other follows; a
  // reset in one panel shows up as a move back to the shared range and resets the other too.
  // Until the panels agree on a zoom (mount, link re-enabled) the shared range is the
  // baseline, so a panel left zoomed while the link was off leads once it is back on.
  // The DOS's view belongs to the orientation it was taken in: turning the DOS swaps its axes,
  // so in the other one it reads as unset and the plot starts over from its new ranges (else
  // the stacked density range would lead the bands' energy axis once side by side).
  const panel_views = $state<{
    bands?: Partial<AxisRanges>
    dos?: { side: boolean; view?: Partial<AxisRanges> }
  }>({})
  const views: Record<0 | 1, Partial<AxisRanges> | undefined> = {
    get 0() {
      return panel_views.bands
    },
    set 0(view) {
      panel_views.bands = view
    },
    get 1() {
      const { dos } = panel_views
      return dos?.side === inputs.side_by_side() ? dos.view : undefined
    },
    set 1(view) {
      panel_views.dos = { side: inputs.side_by_side(), view }
    },
  }
  let synced_y: Vec2 | undefined
  let previous_unit_factor: number | undefined
  let previous_range: Vec2 | undefined
  $effect(() => {
    const side = inputs.side_by_side()
    const unit_changed =
      previous_unit_factor !== undefined && previous_unit_factor !== unit_factor
    // a new shared range is the new view, not a zoom of the old one to carry over: from the
    // first run on, since one can move during mount (Bands binding its measured points' extent)
    // while a panel's view still holds the old one
    const range_moved =
      shared_range !== undefined &&
      !(previous_range !== undefined && vec2_equal(previous_range, shared_range))
    if (unit_changed || range_moved) {
      // A unit change resets frequency zoom; child plots may already have updated their
      // bound view, so scaling that view here could convert it twice.
      const reset = (): Vec2 | undefined => shared_range && [shared_range[0], shared_range[1]]
      views[0] = { ...views[0], y: reset() }
      views[1] = { ...views[1], [side ? `y` : `x`]: reset() }
      synced_y = shared_range
    }
    previous_unit_factor = unit_factor
    previous_range = shared_range
    if (!(inputs.sync_zoom?.() ?? true) || !side || !shared_range) {
      synced_y = undefined
      return
    }
    const baseline = synced_y ?? shared_range
    const panel_y = [views[0]?.y, views[1]?.y]
    const lead = panel_y.find((range) => range && !vec2_equal(range, baseline))
    if (!lead) return
    synced_y = [...lead]
    for (const idx of [0, 1] as const) {
      const range = panel_y[idx]
      if (!range || !vec2_equal(range, lead)) views[idx] = { ...views[idx], y: [...lead] }
    }
  })
  // Side-wise maxima preserve caller padding while keeping y-scale pixel spans identical. The
  // padding each panel settled on is fed back in: a DOS legend pushed below its plot widens
  // that panel's bottom margin, which must reach the bands panel too or the shared energy
  // axis drifts. ScatterPlot stacks outside reservations on the axis pad with max(), so this
  // converges after one round instead of ratcheting.
  const floor = shared_resolved_padding_floor(inputs.size)
  const shared_padding = $derived(
    inputs.side_by_side()
      ? max_side_padding(
          [inputs.base_padding, bands_props().padding, dos_props().padding, floor.value],
          [`t`, `b`],
        )
      : {},
  )
  // Frequency (data unit) under each panel's own pointer. Each panel reports only its own,
  // never the shared line it is drawn, so the two directions cannot feed back into each other
  const hovered = $state({ bands: null as number | null, dos: null as number | null })
  return {
    get shared_range() {
      return shared_range
    },
    get fermi_level() {
      return fermi_level
    },
    get y_axes() {
      return y_axes
    },
    get dos_x_axis() {
      return dos_x_axis
    },
    views,
    hovered, // bind:hovered_frequency targets
    // the line both panels draw: the DOS pointer, else the bands pointer
    get hovered_frequency() {
      return hovered.dos ?? hovered.bands
    },
    get shared_padding() {
      return shared_padding
    },
    // One --linked-tick-font-size for both panels, from their joint size: sized per plot, a
    // narrow side DOS fell to the 9px floor beside the bands' 0.8em, putting its tick row (and
    // x-axis title) out of line. Undefined until measured, leaving PlotAxis's own default.
    get tick_font_size() {
      const [width, height] = inputs.size()
      return width && height ? tick_font_size(`${Math.min(width, height)}px`) : undefined
    },
    // bind:resolved_padding setter for both panels. Only side-by-side reports count: stacked
    // panels share no padding, and their (larger) margins would otherwise stay in the floor
    // and shrink both plots once they sit side by side again.
    raise_padding: (resolved: Required<Sides> | undefined) => {
      if (inputs.side_by_side()) floor.raise(resolved)
    },
  }
}
