<script lang="ts">
  import { format_num } from 'svelte-widgets/format'
  import { normalize_show_controls } from '#lib/controls.ts'
  import type { ScatterPlotOptions, DataSeries, RefLine } from '#lib/plot/index.ts'
  import { plot_color } from '#lib/colors/index.ts'
  import { get_electro_neg_formula } from '#lib/composition/index.ts'
  import StatusMessage from 'svelte-widgets/StatusMessage.svelte'
  import ViewerNotices from '#lib/layout/ViewerNotices.svelte'
  import { ScatterPlot } from '#lib/plot/index.ts'
  import type { RadiationType } from '#lib/scattering/index.ts'
  import type { Crystal, Pbc } from '#lib/structure/index.ts'
  import { label_to_text, to_error } from 'svelte-widgets/utils'
  import { create_structure_batch } from '#lib/plot/core/structure-batch.svelte.ts'
  import { compute_rdfs_async, mount_rdf_workers } from './async-compute.svelte.ts'
  import {
    number_density,
    PDF_DEFAULT_CUTOFF,
    PDF_DEFAULT_N_BINS,
    weight_pdf_partials,
  } from './compute-pdf.ts'
  import type { PdfPattern, TotalPdfPattern } from './index.ts'
  import { label_structures, rdf_baseline } from './plotting.ts'
  import { bind_error_report } from './error-report.svelte.ts'

  const RADIATIONS = [
    [`xray`, `X-ray`],
    [`neutron`, `Neutron`],
    [`electron`, `Electron`],
  ] as const

  let {
    structures,
    quantity = $bindable(`reduced_g_r`),
    radiation = $bindable(`xray`),
    cutoff = $bindable(PDF_DEFAULT_CUTOFF),
    n_bins = $bindable(PDF_DEFAULT_N_BINS),
    show_partials = $bindable(false),
    show_controls,
    controls_open = $bindable(false),
    pbc,
    error_msg = $bindable(),
    x_axis = {},
    y_axis = {},
    ...rest
  }: {
    // An edited crystal needs a new object: results are kept per crystal, as in RdfPlot
    structures?: Crystal | Crystal[] | Record<string, Crystal>
    // g(r) is the scattering-weighted total pair distribution function, reduced_g_r is
    // G(r) = 4*pi*r*rho_0*(g(r) - 1), the form PDF refinement codes plot
    quantity?: `g_r` | `reduced_g_r`
    radiation?: RadiationType
    cutoff?: number
    n_bins?: number
    show_partials?: boolean
    pbc?: Pbc
    error_msg?: string
  } & ScatterPlotOptions = $props()

  const controls_config = $derived(normalize_show_controls(show_controls))
  // Slider drafts: the readouts follow a drag live, the neighbour search runs once on release
  let cutoff_draft = $derived(cutoff)
  let n_bins_draft = $derived(n_bins)

  const struct_list = $derived(
    label_structures(structures).map(({ struct, label }) => ({
      structure: struct,
      label: label || get_electro_neg_formula(struct),
    })),
  )
  $effect(() => mount_rdf_workers())
  // Two stages so the radiation buttons never re-run the neighbour search: the partial g_ab(r),
  // searched in the RDF workers, depend only on geometry and binning, the weighting on radiation
  const batch = create_structure_batch(
    () => struct_list,
    async (structure, signal, options) => ({
      // the PDF's own message for a lattice-less or empty structure, before the search
      rho_0: number_density(structure),
      partial_rdfs: await compute_rdfs_async(structure, options, { signal }),
      cutoff: options.cutoff,
    }),
    () => ({ cutoff, n_bins, pbc: $state.snapshot(pbc) }),
  )
  // Errors (e.g. a missing scattering length) ride back with the results instead of blanking the
  // plot, since writing state from inside a $derived is state_unsafe_mutation.
  const computed = $derived.by(() => {
    const totals: { label: string; total: TotalPdfPattern }[] = []
    const failures = [...batch.failures]
    for (const { structure, label, data } of batch.results) {
      try {
        const total = weight_pdf_partials(structure, data.partial_rdfs, {
          radiation,
          rho_0: data.rho_0,
        })
        totals.push({ label, total })
      } catch (exc) {
        // a formula label is <sub> markup for the legend; the notice is plain text
        failures.push(`${label_to_text(label)}: ${to_error(exc).message}`)
      }
    }
    return { totals, failures }
  })
  // ...so the hop from derived value to bindable prop happens in an $effect, joined with
  // (never replacing) whatever message the parent put there
  const error_report = bind_error_report(
    { get: () => error_msg, set: (msg) => (error_msg = msg) },
    () => computed.failures,
  )

  const ref_lines = $derived<RefLine[]>([rdf_baseline(quantity), ...(rest.ref_lines ?? [])])

  // One running colour index across every structure's curves, so no two curves share one
  const series = $derived.by<DataSeries[]>(() => {
    let color_idx = 0
    return computed.totals.flatMap(({ label, total }) => {
      const curves: [string, PdfPattern][] = [
        [label, total],
        ...(show_partials ? total.partials : []).map((partial): [string, PdfPattern] => [
          `${label} ${partial.element_pair?.join(`-`) ?? `partial`}`,
          partial,
        ]),
      ]
      return curves.map(([curve_label, pattern], curve_idx) => ({
        x: pattern.r,
        y: pattern[quantity],
        label: curve_label,
        legend_group: label,
        markers: `line` as const,
        line_style: { color: plot_color(color_idx++), width: curve_idx === 0 ? 2 : 1 },
      }))
    })
  })

  // get_electro_neg_formula returns <sub>-tagged markup, which the legend renders but a plain
  // text caption would show verbatim. label_to_text rather than {@html}, since dictionary keys
  // passed as structure labels are caller-supplied strings.
  const weight_summary = $derived(
    computed.totals
      .map(({ label, total }) =>
        [
          `${label_to_text(label)} ⟨b⟩ = ${format_num(total.mean_scattering_length, `.4~f`)}`,
          ...Object.entries(total.pair_weights).map(
            ([pair, weight]) => `w(${pair}) = ${format_num(weight, `.4~f`)}`,
          ),
        ].join(`, `),
      )
      .join(` | `),
  )
</script>

{#snippet toggle(label: string, active: boolean, onclick: () => void)}
  <button type="button" class={{ active }} aria-pressed={active} {onclick}>{label}</button>
{/snippet}

<!-- one positioned root: the error floats over the plot instead of taking a grid cell
     or pushing it down. A column, so in a box of set height the plot leaves room for the
     controls and the weights -->
<div class="pdf-plot" aria-busy={batch.computing}>
  {#if controls_config.visible(`controls`)}
    <div class={[`pdf-controls`, controls_config.class]} style={controls_config.style}>
      {@render toggle(`g(r)`, quantity === `g_r`, () => (quantity = `g_r`))}
      {@render toggle(`G(r)`, quantity === `reduced_g_r`, () => (quantity = `reduced_g_r`))}
      <span class="separator" aria-hidden="true">|</span>
      {#each RADIATIONS as [key, label] (key)}
        {@render toggle(label, radiation === key, () => (radiation = key))}
      {/each}
      <span class="separator" aria-hidden="true">|</span>
      <label>
        Cutoff:
        <input
          type="range"
          min="5"
          max="40"
          step="1"
          bind:value={cutoff_draft}
          onchange={() => (cutoff = cutoff_draft)} />
        {format_num(cutoff_draft, `.0~f`)} Å
      </label>
      <label>
        Bins:
        <input
          type="range"
          min="100"
          max="3000"
          step="100"
          bind:value={n_bins_draft}
          onchange={() => (n_bins = n_bins_draft)} />
        {n_bins_draft} ({format_num(cutoff_draft / n_bins_draft, `.3~f`)} Å)
      </label>
      <label><input type="checkbox" bind:checked={show_partials} /> Partials</label>
    </div>
  {/if}

  <!-- gated on struct_list, not series: with structures supplied but failing, the error above is
  the whole story and claiming there was nothing to plot would contradict it -->
  {#if struct_list.length === 0}
    <StatusMessage message="No structures to compute a PDF for" style="border: none" />
  {:else if series.length > 0}
    <ScatterPlot
      {...rest}
      {show_controls}
      bind:controls_open
      {series}
      {ref_lines}
      x_axis={{ label: `r (Å)`, range: [0, batch.results[0].data.cutoff], ...x_axis }}
      y_axis={{
        label: quantity === `reduced_g_r` ? `G(r) (Å<sup>−2</sup>)` : `g(r)`,
        ...y_axis,
      }}
      styles={{ show_lines: true, show_points: false, ...rest.styles }}
      style={rest.style ?? `height: 450px;`} />
    <!-- a readout of the controls, off with them: an SVG export holds no text below the plot -->
    {#if weight_summary && controls_config.visible(`controls`)}
      <p class="weights">{weight_summary}</p>
    {/if}
  {:else if batch.computing}
    <StatusMessage message="Computing PDF…" style="border: none" />
  {/if}
  <ViewerNotices>
    <StatusMessage bind:message={error_report.message} type="error" dismissible />
  </ViewerNotices>
</div>

<style>
  .pdf-plot {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    /* the plot starts from its own height, not from none, and shrinks where that won't fit */
    --scatter-flex: 0 1 auto;
  }
  .pdf-controls.hover-visible {
    opacity: 0;
    &:hover,
    &:focus-within {
      opacity: 1;
    }
  }
  @media (hover: none) {
    .pdf-controls.hover-visible {
      opacity: 1;
    }
  }
  .pdf-controls {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    place-content: center;
    margin: 0 0 1ex;
  }
  button {
    padding: 2px 10px;
    border: 1px solid var(--border-color, #999);
    background: transparent;
    border-radius: 4px;
    cursor: pointer;
    &:hover,
    &.active {
      border-color: var(--accent-color, #4e79a7);
    }
    &.active {
      border-width: 2px;
    }
  }
  label {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .separator {
    color: var(--border-color, #ccc);
    user-select: none;
    /* stray at the ends of a phone's wrapped lines */
    @media (max-width: 600px) {
      display: none;
    }
  }
  .weights {
    margin: 0.5ex 0 0;
    font-size: 0.75em;
    text-align: center;
    opacity: 0.85;
  }
</style>
