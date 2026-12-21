<script lang="ts">
  import type { SVGAttributes } from 'svelte/elements'

  let {
    symbol = ``,
    name = ``,
    shells,
    adapt_size = true,
    shell_width = 20,
    size = adapt_size ? (shells.length + 1) * 2 * shell_width + 30 : 270,
    base_fill = `var(--text-color, currentColor)`,
    orbital_period = 3,
    nucleus_props = {},
    shell_props = {},
    electron_props = {},
    highlight_shell = null,
    number_electrons = false,
    electron_label_props = {},
    ...rest
  }: SVGAttributes<SVGSVGElement> & {
    // https://svelte.dev/repl/17d71b590f554b5a9eba6e04023dd41c
    symbol?: string // usually H, He, etc. but can be anything
    name?: string // usually Hydrogen, Helium, etc. but can be anything
    // Electrons per shell from the innermost out, e.g. [2, 8, 1] for sodium.
    shells: number[]
    // Derive the default size from the shell count so every shell fits; false uses a fixed 270.
    adapt_size?: boolean
    // Radial spacing between shells in SVG units.
    shell_width?: number
    // Width and height of the SVG viewBox; defaults per adapt_size.
    size?: number
    // Default color of shell outlines, electron outlines and the nucleus; a CSS color or var.
    base_fill?: string
    orbital_period?: number // time for inner-most electron orbit in seconds, 0 for no motion
    // set properties like size, fill, stroke, stroke-width, for nucleus and electrons here
    nucleus_props?: Record<string, string | number>
    // SVG attributes overriding the shell circles' defaults (stroke, fill, ...).
    shell_props?: Record<string, string | number>
    // SVG attributes overriding the electron circles' defaults (r, stroke, fill, ...).
    electron_props?: Record<string, string | number>
    // Number (counted from 1) of the shell drawn emphasized, null for none.
    highlight_shell?: number | null
    // if function, it'll be called with electron index and should return a string
    number_electrons?: boolean | `hierarchical` | `sequential` | ((idx: number) => string)
    // SVG attributes for the electron number labels, shown when number_electrons is set.
    electron_label_props?: Record<string, string | number>
  } = $props()

  // Bohr atom electron orbital period is given by
  // T = (n^3 h^3) / (4pi^2 m K e^4 Z^2) = 1.52 * 10^-16 * n^3 / Z^2 s
  // with n the shell number, Z the atomic number, m the mass of the electron
  let nucleus_svg_props = $derived({
    r: 20,
    fill: base_fill,
    'fill-opacity': `0.3`,
    ...nucleus_props,
  })
  let shell_svg_props = $derived({
    stroke: base_fill,
    fill: `none`,
    ...shell_props,
  })
  const highlighted = $derived({ ...shell_svg_props, stroke: `yellow`, 'stroke-width': 2 })
  let electron_svg_props = $derived({
    r: 3,
    stroke: base_fill,
    fill: `blue`,
    ...electron_props,
  })
  let view_box = $derived(`-${size / 2}, -${size / 2}, ${size}, ${size}`)
  let aria_label = $derived(name || symbol || undefined)
</script>

<svg
  fill={base_fill}
  viewBox={view_box}
  role={aria_label && `img`}
  aria-label={aria_label}
  aria-hidden={aria_label ? undefined : `true`}
  {...rest}
>
  <!-- nucleus -->
  <circle class="nucleus" {...nucleus_svg_props}>
    {#if name}
      <title>{name}</title>
    {/if}
  </circle>
  {#if symbol}
    <text>{symbol}</text>
  {/if}

  <!-- electron orbitals -->
  {#each shells as electrons, shell_idx (`${shell_idx}-${electrons}`)}
    {const shell_number = $derived(shell_idx + 1)}
    {const shell_radius = $derived(Number(nucleus_svg_props.r) + shell_number * shell_width)}
    <g class="shell" style:animation-duration="{orbital_period * shell_number ** 1.5}s">
      <circle
        r={shell_radius}
        {...shell_number === highlight_shell ? highlighted : shell_svg_props}
      />

      <!-- electrons -->
      {#each Array(electrons) as _, elec_idx (elec_idx)}
        {const elec_x = $derived(
          Math.cos((2 * Math.PI * elec_idx) / electrons) * shell_radius,
        )}
        {const elec_y = $derived(
          Math.sin((2 * Math.PI * elec_idx) / electrons) * shell_radius,
        )}
        <circle class="electron" cx={elec_x} cy={elec_y} {...electron_svg_props}>
          <title>Electron {elec_idx + 1}</title>
        </circle>
        {#if number_electrons}
          <text
            x={elec_x}
            y={elec_y}
            {...electron_label_props}
            transform="rotate({(elec_idx * 360) / electrons} {elec_x} {elec_y})"
          >
            {#if typeof number_electrons === `function`}
              {number_electrons(elec_idx)}
            {:else if number_electrons === `hierarchical`}
              {shell_number}.{elec_idx + 1}
            {:else}
              {shells.slice(0, shell_idx).reduce((sum, count) => sum + count, elec_idx + 1)}
            {/if}
          </text>
        {/if}
      {/each}
    </g>
  {/each}
</svg>

<style>
  svg {
    overflow: visible;
    width: 100%;
    border-radius: var(--border-radius, 3pt);
  }
  g.shell {
    animation: spin-right linear infinite;
    @media (prefers-reduced-motion: reduce) {
      animation: none;
    }
  }
  text {
    text-anchor: middle;
    dominant-baseline: central;
  }
  @keyframes spin-right {
    100% {
      transform: rotate(360deg);
    }
  }
</style>
