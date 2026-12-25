import Bands from '#lib/spectral/Bands.svelte'
import BandsAndDos from '#lib/spectral/BandsAndDos.svelte'
import Dos from '#lib/spectral/Dos.svelte'
import type { BaseBandStructure, DosData } from '#lib/spectral/types.ts'
import { mount } from 'svelte'

// Bands, DOS or both side by side, whichever is given, padded to fit their axes
export function mount_spectral(
  target: HTMLElement,
  { bands, dos }: { bands: BaseBandStructure | null; dos: DosData | null },
  props: { style: string; class?: string },
): ReturnType<typeof mount> {
  if (bands && dos) {
    const both = { band_structs: { '': bands }, doses: { '': dos }, ...props }
    return mount(BandsAndDos, { target, props: both })
  }
  if (bands) return mount(Bands, { target, props: { band_structs: { '': bands }, ...props } })
  if (dos) return mount(Dos, { target, props: { doses: { '': dos }, ...props } })
  throw new Error(`No bands or DOS to plot`)
}
