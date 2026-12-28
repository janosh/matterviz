<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import { page } from '$app/state'
  import {
    BohrAtom,
    element_data,
    ElementHeading,
    ElementPhoto,
    ElementTile,
  } from '#lib/element/index.ts'
  import type { ChemicalElement } from '#lib/element/index.ts'
  import { ColorScaleSelect, ElementScatter } from '#lib/plot/index.ts'
  import { PeriodicTable, PropertySelect } from '#lib/periodic-table/index.ts'
  import type { D3InterpolateName } from '#lib/colors/index.ts'
  import { ELEM_PROPERTY_LABELS } from '#lib/labels.ts'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { label_to_text } from 'svelte-widgets/utils'
  import { selected } from '#lib/state.svelte.ts'
  import pkg from '#root/package.json'
  import { normalize_static_url } from '#site/state.svelte.ts'
  import LazyMount from 'svelte-widgets/LazyMount.svelte'
  import { error } from '@sveltejs/kit'
  import Icon from 'svelte-widgets/Icon.svelte'
  import PrevNext from 'svelte-widgets/PrevNext.svelte'
  import {
    ArrowUp,
    Atom,
    AtomVariant,
    Circle,
    Gas,
    Info,
    Liquid,
    Orbit,
    Scale,
    Solid,
    Weight,
  } from 'svelte-widgets/icons'

  // static/elements has photos for elements 1-111 only; null shows the no-image note without
  // a request that 404s (hydrogen's previous-element tile is oganesson)
  const LAST_PHOTOGRAPHED_ELEMENT = 111
  const photo_src = (elem: ChemicalElement) =>
    elem.number <= LAST_PHOTOGRAPHED_ELEMENT
      ? `/elements/${elem.number}-${elem.name.toLowerCase()}.avif`
      : null

  let element = $derived.by(() => {
    const data = element_data.find((elem) => elem.name.toLowerCase() === page.params.slug)
    if (!data) throw error(404, `Page '${page.params.slug}' not found`)
    return data
  })
  $effect(() => {
    selected.element = element
  })

  const icon_property_map = {
    'Atomic Mass': Weight,
    'Atomic Number': Info,
    'Atomic Radius': Atom,
    'Atomic Volume': Solid,
    'Boiling Point': Gas,
    'Covalent Radius': Orbit,
    'Electron Affinity': Atom,
    'Electron Valency': Atom,
    'First Ionization Energy': ArrowUp,
    'Ionization Energies': ArrowUp,
    'Melting Point': Liquid,
    'Number of Shells': AtomVariant,
    'Specific Heat': ArrowUp,
    Density: Scale,
    Electronegativity: Atom,
  } as const

  let key_vals = $derived(
    Object.entries(ELEM_PROPERTY_LABELS).flatMap(([key, [label, unit]]) => {
      let value = element[key as keyof ChemicalElement]
      // Empty arrays would otherwise render as a unit-only row; retain numeric zero.
      if (value == null || value === `` || (Array.isArray(value) && !value.length)) return []
      if (typeof value === `number`) value = format_num(value)
      else if (Array.isArray(value)) value = value.join(`, `)
      const icon = icon_property_map[label as keyof typeof icon_property_map] ?? Info
      return [[label, unit ? `${value} &thinsp;${unit}` : value, icon] as const]
    }),
  )

  // set atomic radius as default heatmap_key
  $effect(() => {
    selected.heatmap_key ??= `atomic_radius`
  })

  let head_title = $derived(`${element.name} • ${pkg.name}`)
  // `unknown…` and ancient dates (`5000 BC`, `before 3500 BC`) name no discoverer
  let discoverer = $derived(
    /^unknown|\bBCE?$/.test(element.discoverer) ? undefined : element.discoverer,
  )
  // a year (never 0) or a free-text date like `~5000 BC`; C and Au list `unknown`
  let year = $derived(element.year === `unknown` ? undefined : element.year)

  let orbiting = $state(true)
  let active_shell: number | null = $state(null)

  let scatter_plot_values = $derived(
    element_data.map((element_info) => {
      const value = selected.heatmap_key ? element_info[selected.heatmap_key] : null
      return typeof value === `number` ? value : null
    }),
  )
  let [y_label, y_unit] = $derived(
    selected.heatmap_key ? (ELEM_PROPERTY_LABELS[selected.heatmap_key] ?? []) : [],
  )
  let color_scale: D3InterpolateName = $state(`interpolateCividis`)

  export const snapshot = {
    capture: () => ({ color_scale }),
    restore: (values: { color_scale: D3InterpolateName }) => ({ color_scale } = values),
  }
</script>

<svelte:head>
  <title>{head_title}</title>
  <meta property="og:title" content={head_title} />
</svelte:head>

<ElementHeading {element} />

{#if discoverer || year}
  <p style="text-align: center">
    Discovered
    {#if discoverer}
      by <strong>{discoverer}</strong>
    {/if}
    {#if year}
      in <strong>{year}</strong>
    {/if}
  </p>
{/if}

<form>
  <PropertySelect min_select={1} bind:key={selected.heatmap_key} />
  <ColorScaleSelect bind:value={color_scale} min_select={1} />
</form>
<section class="viz">
  <ElementPhoto {element} src={photo_src(element)} fetchpriority="high" />

  <!-- onmouseleave makes ElementScatter always show current element unless user actively hovers another element -->
  <ElementScatter
    y={scatter_plot_values}
    y_axis={{ label: y_label, range: [0, null], format: `.2~f` }}
    {y_unit}
    {color_scale}
    onmouseleave={() => (selected.element = element)}
    style="--scatter-intrinsic-height: 0" />
</section>

<p>{@html sanitize_label(element.summary)}</p>

<section class="flex-wrap">
  <LazyMount label="Periodic table" height="180px">
    <PeriodicTable
      tile_props={{ show_name: false, show_number: false }}
      show_photo={false}
      disabled
      export_formats={[]}
      style="--ptable-min-tile-size: 0"
      links="name"
      active_element={element} />
  </LazyMount>

  <table>
    <thead>
      <tr>
        <th><Icon icon={Circle} />&nbsp;Shell</th>
        <th><Icon icon={Atom} />&nbsp;Electrons</th>
        <th><Icon icon={Orbit} />&nbsp;Orbitals</th>
      </tr>
    </thead>

    <tbody>
      {#each element.shells as shell_occu, shell_idx (shell_idx)}
        {const shell_orbitals = $derived(
          element.electron_configuration
            .split(` `)
            .filter((orbital) => orbital.startsWith(`${shell_idx + 1}`))
            .map((orbital) => `${orbital.substring(2)} in ${orbital.substring(0, 2)}`),
        )}
        <tr
          onmouseenter={() => (active_shell = shell_idx + 1)}
          onmouseleave={() => (active_shell = null)}>
          <td>{shell_idx + 1}</td>
          <td>{shell_occu}</td>
          <td>{shell_orbitals.join(` + `)}</td>
        </tr>
      {/each}
    </tbody>
  </table>

  <LazyMount label="Electron shells" height="300px">
    <BohrAtom
      symbol={element.symbol}
      shells={element.shells}
      name={element.name}
      adapt_size
      orbital_period={orbiting ? 3 : 0}
      highlight_shell={active_shell}
      onclick={() => (orbiting = !orbiting)} />
  </LazyMount>
</section>

<section class="properties">
  <!-- keyed by label: an array literal is a new identity every render and trips each_key_volatile -->
  {#each key_vals as [label, value, icon], idx (label)}
    <!-- skip last item if index is uneven to avoid single dangling item on last row -->
    {#if idx % 2 === 1 || idx < key_vals.length - 1}
      <!-- long lists (ionization energies, heavy-element configurations) get a row of their
      own instead of stretching their row's height for every neighbor -->
      <div class={{ wide: label_to_text(String(value)).length > 60 }}>
        <strong>
          <Icon {icon} />
          {@html sanitize_label(value)}
        </strong>
        <small>{label}</small>
      </div>
    {/if}
  {/each}
</section>

<PrevNext
  items={element_data.map((element) => ({
    href: element.name.toLowerCase(),
    label: element.name,
    element,
  }))}
  current={normalize_static_url(page.url.pathname).slice(1)}>
  {#snippet children({ item, kind })}
    {const { element } = $derived(item)}
    <a href={element.name.toLowerCase()} class="neighbor">
      <h3>
        {kind == `next` ? `Next →` : `← Previous`}
      </h3>
      <ElementPhoto
        {element}
        src={photo_src(element)}
        loading="lazy"
        decoding="async"
        style="aspect-ratio: auto 1; border-radius: 4pt" />
      <ElementTile {element} style="width: 70px; position: absolute; bottom: 0" />
    </a>
  {/snippet}
</PrevNext>

<style>
  section.viz {
    margin: 2em auto;
    display: grid;
    gap: 1em;
    grid-template-columns: 1fr 2fr;
  }
  /* phones: a 1/3 + 2/3 split leaves the scatter ~240px wide with its axis title over the
     ticks; stack the photo above the plot instead (main is the inline-size container) */
  @container (max-width: 500px) {
    section.viz {
      grid-template-columns: 1fr;
      /* the scatter's height comes from stretching beside the photo; stacked, its row would
         otherwise collapse to zero (its intrinsic height is 0) */
      grid-template-rows: auto 15rem;
    }
    section.viz :global(img) {
      max-width: 60%;
      margin: 0 auto;
    }
  }
  section.flex-wrap {
    margin: 3em auto;
    display: flex;
    flex-wrap: wrap;
    gap: 1em;
    place-items: center;
    place-content: center space-around;
    > :global(.lazy-mount) {
      width: 100%;
      max-width: 300px;
    }
  }
  a.neighbor {
    display: flex;
    flex-direction: column;
    position: relative;
    width: min(200px, 40cqw);
  }
  section.properties {
    display: grid;
    gap: min(3em, 6cqw);
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    grid-auto-flow: dense; /* pull later stats into the gap a .wide one leaves */
    background-color: rgba(150, 150, 180, 0.2);
    margin: 3em 0;
    padding: 2em 1em;
    border-radius: 4pt;
  }
  section.properties div {
    text-align: center;
    display: grid;
    place-content: center;
    &.wide {
      grid-column: 1 / -1;
    }
  }
  section.properties strong {
    font-size: 12pt;
  }
  section.properties small {
    display: block;
    font-size: 10pt;
    font-weight: lighter;
    opacity: 0.8;
    margin-top: 1ex;
  }
  table {
    border-collapse: collapse;
    text-align: center;
    font-size: clamp(9pt, 1.5vw, 12pt);
  }
  table thead th,
  table td {
    padding: 4pt 1ex;
  }
  table tr:nth-child(even) {
    background-color: rgba(255, 255, 255, 0.1);
  }
  table tr:hover {
    background-color: rgba(150, 150, 255, 0.2);
  }
  form {
    display: flex;
    /* two ~20em selects side by side overflow a phone; let the second drop to its own row */
    flex-wrap: wrap;
    place-content: center;
    gap: 1em;
  }
</style>
