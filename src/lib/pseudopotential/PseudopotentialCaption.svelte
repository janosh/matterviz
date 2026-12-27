<script lang="ts">
  // What is above a 3D pane: the file's name, key numbers and test results, and the atom's shells
  import SubshellDiagram from '#lib/element/SubshellDiagram.svelte'
  import { plural } from '#lib/labels.ts'
  import { NUCLEON_COLORS } from '#lib/nucleus/index.ts'
  import { format_num } from 'svelte-widgets/format'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { Close, Pin } from 'svelte-widgets/icons'
  import { sanitize_label } from 'svelte-widgets/sanitize'
  import { atom_of, subshell_of } from './compare.ts'
  import { ENERGY_UNITS, type Pane, type Units } from './curves.ts'
  import type { PseudopotentialTests, PseudopotentialView } from './index.ts'
  import { amplitude_radius, LENGTH_UNITS, radial_norm } from './radial.ts'

  let {
    pane,
    view,
    units,
    selected,
    pinned,
    on_pin,
    on_remove,
    on_select,
  }: {
    pane: Pane & { title: string }
    view: PseudopotentialView
    units: Units
    selected: string // label of the compared function
    pinned: boolean
    on_pin?: () => void // unset where files never change
    on_remove: () => void
    on_select: (label: string) => void // of an orbital
  } = $props()

  const atom = $derived(atom_of(pane.data))
  const configuration = $derived(atom?.electron_configuration ?? ``)
  const subshells = $derived(
    pane.data.orbitals.map((orbital) => subshell_of(orbital, configuration)),
  )
  const bold = (value: string | number) => `<strong>${value}</strong>`
  const energies = (...values: number[]) => {
    const numbers = values.map((energy) =>
      bold(format_num(energy * ENERGY_UNITS[units.energy_unit], `.3~r`)),
    )
    return `${numbers.join(` / `)} ${units.energy_unit}`
  }
  const length = (radius: number) =>
    `${bold(format_num(radius * LENGTH_UNITS[units.length_unit], `.3~g`))} ${units.length_unit}`

  const facts = $derived.by(() => {
    const { data, shown } = pane
    const { type, functional, z_valence, wfc_cutoff, rho_cutoff, radii, weights } = data
    const table_end = shown && radii[shown.values.length - 1]
    return [
      shown && shown.label !== selected && shown.label,
      { NC: `Norm-conserving`, US: `Ultrasoft`, PAW: `PAW` }[type],
      functional,
      `Z<sub>val</sub> = ${bold(z_valence)}`,
      shown?.cutoff_radius && `r<sub>core</sub> = ${length(shown.cutoff_radius)}`,
      shown &&
        view !== `projectors` &&
        `norm ${bold(format_num(radial_norm(shown.values, weights), `.3~f`))}`,
      table_end &&
        amplitude_radius(radii, shown.values, 0.008) === table_end &&
        `cut off at ${length(table_end)}, where its table ends`,
      wfc_cutoff &&
        (rho_cutoff
          ? `suggested cutoffs ${energies(wfc_cutoff, rho_cutoff)}`
          : `suggested cutoff ${energies(wfc_cutoff)}`),
    ]
      .filter(Boolean)
      .join(` · `)
  })
  // Published test results, each with what it means
  const test_facts = ({ cutoffs, delta, delta_norm, lattice_error }: PseudopotentialTests) =>
    [
      cutoffs && {
        text: `cutoff ${energies(cutoffs.low, cutoffs.normal, cutoffs.high)}`,
        title: `Suggested plane-wave cutoffs. Low: quick tests. Normal: most calculations. High: more should no longer change the results.`,
      },
      delta !== undefined && {
        text: `Δ = ${bold(format_num(delta, `.2~g`))} meV`,
        title: `Delta gauge: how far the solid's energy per atom is from an all-electron calculation, averaged over volumes near equilibrium. Lower is more accurate.`,
      },
      delta_norm !== undefined && {
        text: `Δ<sub>norm</sub> = ${bold(format_num(delta_norm, `.2~g`))} meV`,
        title: `Delta gauge rescaled as if all elements were equally stiff and large, which makes soft and hard elements comparable. Lower is more accurate.`,
      },
      lattice_error !== undefined && {
        text: `lattice ${bold(format_num(lattice_error, lattice_error ? `+.1~f` : `~f`))}%`,
        title: `Error of the lattice constant against an all-electron calculation, averaged over the fcc and bcc crystal.`,
      },
    ].flatMap((fact) => fact || [])
</script>

<div class="caption">
  <div class="title">
    <strong style:--dot={pane.color}>{pane.title}</strong>
    <span class="actions">
      {#if on_pin}
        <button
          type="button"
          class="icon-btn"
          aria-pressed={pinned}
          aria-label="Pin {pane.title}"
          title={
            pinned
              ? `Stays on display when you pick another element. Click to unpin.`
              : `Keep on display when you pick another element`
          }
          onclick={on_pin}>
          <Icon icon={Pin} />
        </button>
      {/if}
      <button
        type="button"
        class="icon-btn"
        aria-label="Remove {pane.title}"
        title="Remove from display"
        onclick={on_remove}>
        <Icon icon={Close} />
      </button>
    </span>
  </div>
  <small>{@html sanitize_label(facts)}</small>
  {#if pane.tests}
    <small class="tests">
      {#each test_facts(pane.tests) as { text, title } (title)}
        <span {title}>{@html sanitize_label(text)}</span>
      {/each}
    </small>
  {/if}
  {#if atom}
    {const { number: protons, neutrons, n_core } = $derived(atom)}
    <div class="atom">
      <SubshellDiagram
        {configuration}
        {n_core}
        color={pane.color}
        selected={pane.shown && subshell_of(pane.shown, configuration)}
        explicit={subshells}
        on_select={
          view === `projectors`
            ? undefined
            : (name) => on_select(pane.data.orbitals[subshells.indexOf(name)].label)
        } />
      <small>
        <span class="valence" style:--series-color={pane.color}>
          {protons - n_core} valence
        </span>
        + {n_core} core electrons<br />
        <sup>{protons + neutrons}</sup>{atom.symbol}:
        <span style:--dot={NUCLEON_COLORS.proton}>{plural(protons, `proton`)}</span>,
        <span style:--dot={NUCLEON_COLORS.neutron}>
          {plural(neutrons, `neutron`)}
        </span>
      </small>
    </div>
  {/if}
</div>

<style>
  button[aria-pressed='true'] {
    background: var(--accent-color, cornflowerblue);
    color: var(--accent-text-color, white);
  }
  .caption {
    container-type: inline-size;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 2pt;
    [style*='--dot']::before {
      content: '';
      display: inline-block;
      width: 0.7em;
      height: 0.7em;
      margin-right: 0.3em;
      border: 1px solid color-mix(in srgb, currentColor 40%, transparent);
      border-radius: 50%;
      background: var(--dot);
    }
  }
  /* fits s, p, d and f boxes on phones */
  @container (max-width: 385px) {
    .atom > :global(.subshells) {
      font-size: 10px;
    }
  }
  .title {
    position: relative;
    display: flex;
    align-items: start;
    gap: 4pt;
    strong {
      flex: 1;
    }
  }
  .actions {
    display: flex;
    gap: 4pt;
    /* over the title, which so gets the full width. Touch screens can't hover. */
    @media (hover: hover) {
      position: absolute;
      inset: 0 0 auto auto;
      padding-left: 4pt;
      background: var(--page-bg, light-dark(white, black));
      opacity: 0;
      &:focus-within,
      :global(figure:hover) & {
        opacity: 1;
      }
    }
  }
  .tests {
    display: flex;
    flex-wrap: wrap;
    gap: 0 10pt;
  }
  .tests span {
    cursor: pointer;
    text-decoration: underline dotted;
    text-underline-offset: 0.3em;
  }
  .atom {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: 4pt 10pt;
    .valence {
      color: light-dark(
        oklch(from var(--series-color) 0.45 c h),
        oklch(from var(--series-color) 0.8 c h)
      );
    }
  }
</style>
