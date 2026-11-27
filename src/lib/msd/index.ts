export { compute_msd_async } from './async-compute.svelte.ts'
export * from './compute-msd.ts'
export * from './collect.ts'
export { default as MsdPlot } from './MsdPlot.svelte'
export { default as TrajectoryMsdPane } from './TrajectoryMsdPane.svelte'

export interface EinsteinFitOptions {
  // Fit window as a fraction of the largest lag. Defaults exclude the ballistic
  // short-time region and the noisy long-lag tail (few time origins).
  start_fraction?: number
  end_fraction?: number
  // Spatial dimensionality; D = slope / (2 * dimensionality)
  dimensionality?: number
}

export interface EinsteinFit {
  // D = slope / (2 * dimensionality), in Å²/<time_unit>
  diffusion_coefficient: number
  // The same D in the unit diffusion coefficients are quoted in; null when the time unit is
  // `frame` or not one of fs / ps / ns
  diffusion_coefficient_cm2_s: number | null
  slope: number
  intercept: number
  r_squared: number
  // Inclusive lag window (in frames) the fit actually used
  lag_window: [number, number]
  n_points: number
  dimensionality: number
  // e.g. `Å²/ps` or `Å²/frame` when no dt was supplied
  units: string
}

export interface MsdCurve {
  // `Total` for the all-atom curve, otherwise the element symbol
  label: string
  n_atoms: number
  // Mean squared displacement in Å², one entry per lag
  msd: number[]
  // Number of time origins averaged at each lag: n_frames - lag, so the tail is thin
  n_origins: number[]
}

export interface MsdOptions {
  // Time per collected frame. Left unset the x axis is labelled in frames, because
  // a run may not record a timestep and frame spacing is not guaranteed uniform.
  dt?: number
  // Required with dt and rejected without it (e.g. `ps`, `fs`)
  time_unit?: string
  // Largest lag as a fraction of the trajectory length (longer lags have too few origins)
  max_lag_fraction?: number
  // Cap on the number of lags reported; longer runs sub-sample lags evenly. Every lag is
  // still averaged over all of its time origins.
  max_lags?: number
  // Subtract each frame's centre of mass (standard atomic masses of the stream's elements)
  // before taking displacements, so a cell translating as a whole (thermostat momentum,
  // unconstrained run) does not read as diffusion. Off by default.
  remove_com_drift?: boolean
}

export interface MsdResult {
  // Lags in frames (of the collected, possibly strided, frame series)
  lags: number[]
  // lags * dt — identical to `lags` when no dt was supplied
  times: number[]
  curves: MsdCurve[]
  dt: number
  // `frame` when no dt was supplied
  time_unit: string
  x_label: string
  n_frames: number
  n_atoms: number
  // False when the input was already unwrapped or had no lattice
  unwrapped: boolean
  // Whether displacements were taken relative to the centre of mass (`remove_com_drift`)
  com_drift_removed: boolean
  // Every `lag_stride`-th lag was reported (from `max_lags`)
  lag_stride: number
  frame_stride: number
}
