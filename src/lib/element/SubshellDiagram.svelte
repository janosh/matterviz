<script lang="ts">
  // Box diagram of an atom's electrons: a row per shell n, highest on top, a group of boxes per
  // subshell and a box per orbital, filled by Hund's rule. A magnet marks unpaired electrons.
  import type { HTMLAttributes } from 'svelte/elements'
  import Icon from 'svelte-widgets/Icon.svelte'
  import { plural } from '#lib/labels.ts'
  import { parse_subshells } from './helpers.ts'

  let {
    configuration,
    n_core,
    color = `var(--accent-color, cornflowerblue)`,
    selected,
    explicit = [],
    on_select,
    ...rest
  }: Omit<HTMLAttributes<HTMLDivElement>, `color`> & {
    configuration: string // e.g. `1s2 2s2 2p4`, element_data's electron_configuration
    n_core?: number // innermost electrons, grayed out, that a pseudopotential replaces
    color?: string // of the other electrons
    selected?: string // outlined subshell, e.g. `2p`
    explicit?: readonly string[] // subshells the pseudopotential keeps
    on_select?: (subshell: string) => void // makes the explicit subshells buttons
  } = $props()

  const subshells = $derived(parse_subshells(configuration, n_core, explicit))
  const max_shell = $derived(Math.max(0, ...subshells.map(({ shell }) => shell)))
  const MAGNET = `M4 2h5v4H4zM15 2h5v4h-5zM4 8h5v5a3 3 0 0 0 6 0V8h5v5a8 8 0 0 1-16 0z`
  const unpaired_of = ({ l, electrons }: (typeof subshells)[number]) =>
    Math.min(electrons, 4 * l + 2 - electrons)
  const max_l = $derived(Math.max(0, ...subshells.map(({ l }) => l)))
  // Space after the boxes of each l, see the style block
  const ends = $derived(
    Array.from({ length: max_l + 1 }, (_, l) =>
      subshells.some((sub) => sub.l === l && unpaired_of(sub) > 0)
        ? `var(--magnet-end)`
        : `var(--end)`,
    ),
  )
  const [LABEL_EM, BOX_EM] = [1.3, 1.5] // widest label, narrowest box
  // Grid tracks per l: a label, 2l + 1 equally wide boxes up to 2.5 times their height, the end
  const columns = $derived(
    ends
      .map((end, l) => `max-content repeat(${2 * l + 1}, minmax(${BOX_EM}em, 45px)) ${end}`)
      .join(` `),
  )
  // Shrinks the text if the narrowest boxes don't fit
  const font_size = $derived.by(() => {
    const ems = ends.reduce((sum, _, l) => sum + LABEL_EM + BOX_EM * (2 * l + 1), 0)
    const spaces = ends.map((end) => `var(--start) - ${end}`).join(` - `)
    return `min(11px, (100cqi - ${spaces}) / ${ems})`
  })
  const count_text = ({ electrons, core }: (typeof subshells)[number]) => {
    const valence = electrons - core
    if (n_core === undefined) return plural(electrons, `electron`)
    if (core === 0) return `${plural(valence, `valence electron`)}, simulated explicitly`
    if (valence > 0) {
      return `${core} of ${electrons} electrons built into the pseudopotential, ${valence} simulated explicitly`
    }
    return `${plural(core, `core electron`)}, not simulated. Their effect on the valence electrons is built into the pseudopotential`
  }
  const describe = (subshell: (typeof subshells)[number]) => {
    const unpaired = unpaired_of(subshell)
    const spin = `${unpaired} unpaired: the free atom has a net spin, but the solid need not be magnetic.`
    return `${subshell.name}: ${count_text(subshell)}.${unpaired > 0 ? ` ${spin}` : ``}`
  }
</script>

<!-- the font size is relative to this wrapper -->
<div {...rest} style="container-type: inline-size; width: 100%; {rest.style ?? ``}">
  <div
    class="subshells"
    style:--electron-color={color}
    style:--columns={columns}
    style:font-size={font_size}>
    {#each subshells as subshell (subshell.name)}
      {const { name, shell, l, electrons, core } = $derived(subshell)}
      {const n_orbitals = $derived(2 * l + 1)}
      {const has_spin = $derived(unpaired_of(subshell) > 0)}
      {const can_select = $derived(Boolean(on_select) && explicit.includes(name))}
      <svelte:element
        this={can_select ? `button` : `div`}
        type={can_select ? `button` : undefined}
        role={can_select ? undefined : `img`}
        aria-label={describe(subshell)}
        aria-pressed={can_select ? name === selected : undefined}
        title={describe(subshell)}
        class={{ core: core === electrons, selected: name === selected }}
        style:grid-row={max_shell - shell + 1}
        style:grid-column="{(l + 1) ** 2} / span {n_orbitals + 2}"
        onclick={can_select ? () => on_select?.(name) : undefined}>
        <span>{name}</span>
        {#each { length: n_orbitals } as _, orbital (orbital)}
          <i>
            {#each [orbital, orbital + n_orbitals] as electron, spin (spin)}
              <b class={{ core: electron < core }}>
                {electron < electrons ? [`↑`, `↓`][spin] : ``}
              </b>
            {/each}
          </i>
        {/each}
        {#if has_spin}
          <Icon path={MAGNET} />
        {/if}
      </svelte:element>
    {/each}
  </div>
</div>

<style>
  .subshells {
    --inset: 3px; /* padding and border of a subshell */
    --gap: 5px;
    --label-gap: 2px;
    --magnet: 10px;
    --magnet-gap: 3px;
    /* what a subshell's label and boxes leave free on either side */
    --start: calc(var(--inset) + var(--label-gap));
    --end: calc(var(--inset) + var(--gap));
    --magnet-end: calc(var(--end) + var(--magnet) + var(--magnet-gap));
    display: grid;
    grid-template-columns: var(--columns);
    row-gap: 5px;
    overflow-x: auto;
    line-height: 1;
    > :global(*) {
      display: grid;
      grid-template-columns: subgrid;
      align-items: center;
      margin-right: var(--gap);
      padding: calc(var(--inset) - 1px);
      border: 1px solid transparent;
      border-radius: 3px;
      background: color-mix(in srgb, var(--electron-color) 18%, transparent);
      color: inherit;
      font: inherit;
    }
    > :global(* > svg) {
      width: var(--magnet);
      height: var(--magnet);
      margin-left: var(--magnet-gap);
    }
    > :global(.core) {
      background: none;
    }
    > :global(button:hover) {
      background: color-mix(in srgb, var(--electron-color) 35%, transparent);
    }
    > :global(.selected) {
      border-color: var(--electron-color);
    }
  }
  span {
    margin-right: var(--label-gap);
  }
  i {
    display: flex;
    justify-content: center;
    align-items: center;
    height: 18px;
    border: 1px solid color-mix(in srgb, currentColor 45%, transparent);
    font-style: normal;
    + i {
      margin-left: -1px;
    }
  }
  b {
    display: grid;
    justify-content: center;
    width: 0.65em;
    /* the color's hue, dark or light enough to read on its own tint */
    color: light-dark(
      oklch(from var(--electron-color) 0.45 c h),
      oklch(from var(--electron-color) 0.8 c h)
    );
    &.core {
      color: color-mix(in srgb, currentColor 75%, transparent);
    }
  }
  .core b {
    color: inherit;
    opacity: 0.75;
  }
</style>
