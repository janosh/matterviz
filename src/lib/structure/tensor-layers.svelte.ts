import { format_num } from 'svelte-widgets/format'
import type { AnyStructure } from './index.ts'
import { quadrupolar_coupling_mhz, resolve_isotopes, tensor_units } from './tensor-units.ts'
import {
  default_tensor_convention,
  site_tensor_axes,
  scale_site_tensors,
  tensor_axis_color,
  tensor_parameters,
  tensor_visible,
  type TensorEllipsoid,
  type TensorLayer,
  type TensorQuantity,
} from './site-tensors.ts'

// Track each property separately: a color or opacity edit can replace the settings object
// without invalidating the diagonalization, geometry, or camera fit.
export function create_tensor_layer(
  source: () => AnyStructure | undefined,
  settings: () => TensorLayer,
  radius_scale: () => number,
) {
  const structure = $derived(source())
  const {
    key,
    convention: order,
    anisotropy_only = false,
    scale,
    normalize_sites,
    element_scales: scales,
    hidden_elements: hidden,
    color,
    element_colors,
    axis_color: mode,
    unit: input_unit,
    efg_unit,
    isotopes,
    quadrupole_moments,
    label,
  } = $derived(settings())
  const convention = $derived(order ?? default_tensor_convention(key))
  const axes = $derived(
    structure && site_tensor_axes(structure.sites, { key, anisotropy_only, convention }),
  )
  const ellipsoids = $derived(
    structure &&
      axes &&
      scale_site_tensors(axes, scale, {
        sites: structure.sites,
        normalize_sites,
        scales,
        hidden,
        radius_scale: radius_scale(),
      }),
  )
  const units = $derived(tensor_units({ key, unit: input_unit, efg_unit }, structure))
  const nuclei = $derived(resolve_isotopes({ isotopes, quadrupole_moments }).selected)
  const axis_color = (idx: number, value: number) => tensor_axis_color(idx, value, mode)
  const render = $derived({ ellipsoids, color, element_colors })
  const visible = $derived(tensor_visible(settings()))
  return {
    get render() {
      return render
    },
    get label() {
      return label
    },
    // Keep hidden meshes ready, but only visible shells, rings or axes contribute to fit.
    get ellipsoids() {
      return visible ? ellipsoids : []
    },
    readout(site_idx: number) {
      const frame = axes?.[site_idx]
      const element = structure?.sites[site_idx]?.species[0].element
      if (!frame || !element || hidden?.includes(element)) return
      const { values } = frame
      const { factor, unit, efg, efg_unit: display, source: original } = units
      const parameters = tensor_parameters(frame)
      const nucleus = display && nuclei[element]
      return {
        key,
        values: factor === 1 ? values : values.map((value) => value * factor),
        axis_color,
        convention,
        anisotropy_only,
        unit,
        efg,
        isotope: nucleus?.name,
        format(name: TensorQuantity, context: 'label' | 'tooltip' = 'tooltip') {
          if (name === `coupling`) {
            if (!nucleus || !display) return
            // Use the original signed Vzz so changing display units cannot affect C_Q.
            const coupling = quadrupolar_coupling_mhz(
              parameters.reduced_anisotropy,
              original,
              nucleus.moment,
            )
            return `${format_num(coupling, `.4~g`)} MHz`
          }
          const value = parameters[name]
          if (value === null) return `—`
          if (name === `asymmetry` || name === `skew`) return format_num(value, `.4~g`)
          // The tooltip header already names the unit for all tensor components.
          if (context === `tooltip`) return format_num(value * factor, `.5~g`)
          return format_num(value * factor, `.4~g`) + (unit ? ` ${unit}` : ``)
        },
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
