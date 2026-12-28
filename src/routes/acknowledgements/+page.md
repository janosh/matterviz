<script>
  import img_sources from '#lib/element-image-urls.json'
</script>

# 🙏 &thinsp; Acknowledgements

- Element properties in `src/lib/element/data.ts` were combined from [`Bowserinator/Periodic-Table-JSON`](https://github.com/Bowserinator/Periodic-Table-JSON/blob/master/PeriodicTableJSON.json) under Creative Commons license and [`robertwb/Periodic Table of Elements.csv`](https://gist.github.com/robertwb/22aa4dbfb6bcecd94f2176caa912b952) (unlicensed).
- Thanks to [Images of Elements](https://images-of-elements.com) for providing photos of elemental crystals and glowing excited gases.
- Thanks to [@kadinzhang](https://github.com/kadinzhang) and their [Periodicity project](https://ptable.netlify.app) [[code](https://github.com/kadinzhang/Periodicity)] for the idea to display animated Bohr model atoms and inset a scatter plot into the periodic table to visualize the periodic nature of elemental properties.
- Thanks to [@henriquemiranda](https://github.com/henriquemiranda) and their [phononwebsite](https://henriquemiranda.github.io/phononwebsite/) [[code](https://github.com/henriquemiranda/phononwebsite)], which inspired the [Phonon Mode Explorer](/spectral/phonon-mode-explorer): click a point on the phonon bands to animate that mode's atomic displacements in a 3D supercell.
- Thanks to [@ixxie](https://github.com/ixxie) ([shenhav.fyi](https://shenhav.fyi)) for a lot of great suggestions, UX ideas, helping me learn [`threlte`](https://threlte.xyz) and contributing to the bond rendering components.

This project would not have been possible as a one-person side project without many fine open-source projects. 🙏 To name just a few:

|           3D graphics           |               2D graphics                |                         Docs                         |               Bundler               |               Testing                |
| :-----------------------------: | :--------------------------------------: | :--------------------------------------------------: | :---------------------------------: | :----------------------------------: |
| [three.js](https://threejs.org) |          [d3](https://d3js.org)          | [svelte-widgets](https://svelte-widgets.janosh.dev/) |     [vite](https://vitejs.dev)      | [playwright](https://playwright.dev) |
| [threlte](https://threlte.xyz)  | [sharp](https://sharp.pixelplumbing.com) |     [rehype](https://github.com/rehypejs/rehype)     | [sveltekit](https://kit.svelte.dev) |     [vitest](https://vitest.dev)     |

## Element Images

Big thanks to the element image providers listed below. Each image caption links back to the source website. See [`fetch-elem-images.mjs`](https://github.com/janosh/matterviz/blob/main/src/scripts/fetch-elem-images.mjs) for details.

<ul class="elem-img">
    {#each Object.entries(img_sources) as [key, href] (key)}
      {const [number, name] = $derived(key.split(`-`))}
      <li>
        <a {href}>{number} {name}</a>
        <a href="/{name}">
          <img src="/elements/{key}.avif" alt={name} />
        </a>
      </li>
    {/each}
  </ul>

<style>
  h1 {
    text-align: center;
    margin: 1em 0;
  }
  ul:first-of-type > li {
    margin: 1em 0;
  }
  ul.elem-img {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(9em, 1fr));
    gap: 1em;
    list-style: none;
    padding: 0;
  }
  ul.elem-img > li {
    text-transform: capitalize;
    text-align: center;
  }
  ul.elem-img > li > a > img {
    width: 100%;
    border-radius: 3pt;
  }
</style>
