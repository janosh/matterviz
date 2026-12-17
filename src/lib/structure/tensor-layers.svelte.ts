import type { AnyStructure } from './index.ts'
import { quadrupolar_coupling_mhz, quadrupole_moment, tensor_units } from './tensor-units.ts'
import {
  default_tensor_convention,
  site_tensor_axes,
  scale_site_tensors,
  tensor_axis_color,
  tensor_parameters,
  type TensorEllipsoid,
  type TensorLayer,
} from './site-tensors.ts'

// Track each property separately: a color or opacity edit can replace the settings object
// without invalidating the diagonalization, geometry, or camera fit.
export function create_tensor_layer(
  source: () => AnyStructure | undefined,
  settings: () => TensorLayer,
) {
  const structure = $derived(source())
  const {
    key,
    convention: order,
    anisotropy_only = false,
    scale,
    element_scales: scales,
    hidden_elements: hidden,
    color,
    element_colors,
    axis_color: mode,
    unit,
    efg_unit,
    isotopes,
    quadrupole_moments: moments,
    label,
  } = $derived(settings())
  const convention = $derived(order ?? default_tensor_convention(key))
  const axes = $derived(
    structure && site_tensor_axes(structure.sites, { key, anisotropy_only, convention }),
  )
  const ellipsoids = $derived(
    structure &&
      axes &&
      scale_site_tensors(axes, scale, { sites: structure.sites, scales, hidden }),
  )
  const units = $derived(tensor_units({ key, unit, efg_unit }, structure))
  const axis_color = (idx: number, value: number) => tensor_axis_color(idx, value, mode)
  const render = $derived({ ellipsoids, color, element_colors })
  return {
    get render() {
      return render
    },
    get label() {
      return label
    },
    get ellipsoids() {
      return ellipsoids
    },
    readout(site_idx: number) {
      const frame = axes?.[site_idx]
      const element = structure?.sites[site_idx]?.species[0].element
      if (!frame || !element || hidden?.includes(element)) return
      const { values } = frame
      const { factor, efg } = units
      const parameters = tensor_parameters(frame)
      // Compute signed C_Q from the original EFG. In NQR order the largest
      // signed deviation is Vzz, removing any residual trace in the file.
      const mass = isotopes?.[element]
      const coupling =
        mass !== undefined && units.efg_unit
          ? quadrupolar_coupling_mhz(
              parameters.reduced_anisotropy,
              units.source,
              quadrupole_moment(element, mass, moments),
            )
          : undefined
      // Convert after ordering and computing ratios. Changing display units must
      // never break a PAS tie, resize the ellipsoid or change a dimensionless ratio.
      if (factor !== 1) {
        parameters.isotropic *= factor
        parameters.anisotropy *= factor
        parameters.reduced_anisotropy *= factor
        parameters.span *= factor
      }
      return {
        key,
        values: factor === 1 ? values : values.map((value) => value * factor),
        axis_color,
        convention,
        anisotropy_only,
        unit: units.unit,
        efg,
        isotope: mass !== undefined ? `${mass}${element}` : undefined,
        parameters: { ...parameters, coupling },
      }
    },
  }
}

type TensorView = ReturnType<typeof create_tensor_layer>
export type TensorReadout = NonNullable<ReturnType<TensorView['readout']>>

// Each layer can be the largest at a different site. Fit the union, with a single
// selection anchor and a single central atom even when several properties are shown.
export function outer_ellipsoids(layers: TensorView[]) {
  const [first, ...others] = layers
  const base = first?.ellipsoids
  if (!base || !others.length) return base
  const largest: (TensorEllipsoid | null)[] = [...base]
  for (const layer of others) {
    for (const [idx, shape] of (layer.ellipsoids ?? []).entries()) {
      if (!shape) continue
      const previous = largest[idx]
      if (!previous || Math.max(...shape.semi_axes) > Math.max(...previous.semi_axes))
        largest[idx] = shape
    }
  }
  return largest
}
