import type { ComponentProps } from 'svelte'
import type { ScatterPlotOptions } from '#lib/plot/index.ts'
import type Bands from './Bands.svelte'
import type Dos from './Dos.svelte'

// Spectral visualization components (band structure, density of states, etc.)

export { default as Bands } from './Bands.svelte'
export { default as BandsAndDos } from './BandsAndDos.svelte'
export { default as Cohp } from './Cohp.svelte'
export { default as Dos } from './Dos.svelte'
export { default as ElectronicStructure } from './ElectronicStructure.svelte'
export type { ModelDeviation, RmsDeviation } from './experimental.ts'
export * from './frequency-units.ts'
export * from './helpers.ts'
export * from './ir-raman.ts'
export * from './lobster.ts'
export * from './mode-values.ts'
export { default as IrRamanSpectrum } from './IrRamanSpectrum.svelte'
export { default as PhononModeExplorer } from './PhononModeExplorer.svelte'
export { default as PhononThermalPlot } from './PhononThermalPlot.svelte'
export { default as TrajectorySpectroscopyPane } from './TrajectorySpectroscopyPane.svelte'
export { default as TrajectorySpectrumPlot } from './TrajectorySpectrumPlot.svelte'
export * from './parse-phonon-modes.ts'
export * from './phonon-modes.ts'
export * from './sweep.ts'
export { default as SweepTrends } from './SweepTrends.svelte'
export * from './thermal.ts'
export {
  compute_trajectory_spectroscopy,
  standard_masses_for_elements,
  validate_trajectory_signal,
  type InfraredSignal,
  type RamanChannel,
  type RamanSignal,
  type SpectroscopyPreprocessing,
  type TrajectoryFrequencyUnit,
  type TrajectorySpectroscopyInput,
  type TrajectorySpectroscopyOptions,
  type TrajectorySpectroscopyResult,
  type TrajectorySpectrumCurve,
} from './trajectory-spectroscopy.ts'
export { compute_trajectory_spectroscopy_async } from './trajectory-spectroscopy-async.svelte.ts'
export type * from './types.ts'

// Paired viewers own data, hover markers and synchronized view state.
type SpectralPlotOptions = Omit<
  ScatterPlotOptions,
  'view' | 'resolved_padding' | 'tooltip' | 'controls_extra' | 'children'
>
export type BandsOptions = SpectralPlotOptions &
  Pick<
    ComponentProps<typeof Bands>,
    | 'line_kwargs'
    | 'path_mode'
    | 'ribbon_config'
    | 'band_spin_mode'
    | 'highlight_regions'
    | 'shade_imaginary_modes'
    | 'show_gap_annotation'
    | 'bz_popup_props'
    | 'mode_values'
    | 'experimental'
    | 'experimental_mode'
    | 'path_length'
  >
export type DosOptions = SpectralPlotOptions &
  Pick<
    ComponentProps<typeof Dos>,
    | 'stack'
    | 'sigma'
    | 'show_raw'
    | 'normalize'
    | 'spin_mode'
    | 'show_normalize_control'
    | 'show_units_control'
    | 'sigma_range'
  >
