import type { AnyStructure } from './index.ts'
import {
  default_tensor_convention,
  site_tensor_axes,
  scale_site_tensors,
  tensor_parameters,
  type TensorEllipsoid,
  type TensorLayer,
} from './site-tensors.ts'

// Track each property separately: a color or opacity edit can replace the settings object
// without invalidating the diagonalization, geometry, or camera fit.
export function create_tensor_layer(
  source: () => AnyStructure | undefined,
  settings: () => TensorLayer | undefined,
) {
  const structure = $derived(source())
  const layer = $derived(settings())
  const key = $derived.by(() => {
    if (typeof layer?.key !== `string` || !layer.key.trim())
      throw new Error(`Expected a non-empty site tensor key`)
    return layer.key
  })
  const convention = $derived(layer?.convention ?? default_tensor_convention(key))
  const anisotropy_only = $derived(layer?.anisotropy_only)
  const axes = $derived(
    structure && site_tensor_axes(structure.sites, key, anisotropy_only, convention),
  )
  const scale = $derived(layer?.scale)
  const scales = $derived(layer?.element_scales)
  const hidden = $derived(layer?.hidden_elements)
  const ellipsoids = $derived(
    structure &&
      axes &&
      scale_site_tensors(axes, scale, { sites: structure.sites, scales, hidden }),
  )
  const color = $derived(layer?.color)
  const element_colors = $derived(layer?.element_colors)
  const show_axes = $derived(layer?.show_axes)
  const label = $derived(layer?.label)
  const render = $derived({ ellipsoids, color, element_colors, show_axes })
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
      const { values, isotropic } = frame
      const unit = structure?.properties?.tensor_units?.[key]
      return {
        key,
        values,
        convention,
        anisotropy_only,
        unit,
        parameters: tensor_parameters(values, isotropic, anisotropy_only),
      }
    },
  }
}

export type TensorReadout = NonNullable<
  ReturnType<ReturnType<typeof create_tensor_layer>['readout']>
>

// Each layer can be the largest at a different site. Fit the union, with a single
// selection anchor and a single central atom even when several properties are shown.
export function outer_ellipsoids(layers: ReturnType<typeof create_tensor_layer>[]) {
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
