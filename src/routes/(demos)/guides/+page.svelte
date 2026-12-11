<script lang="ts">
  import SubpageGrid from 'svelte-widgets/SubpageGrid.svelte'
  import { Article, Code, Globe, Heart, Jupyter, VSCode } from 'svelte-widgets/icons'
  import { to_subpages } from '#site/overview.ts'

  // oxfmt-ignore
  const subpages = to_subpages([
    [`/guides/notebooks`, `Notebooks`, Jupyter, `Interactive widgets for pymatgen and ASE objects in Jupyter, marimo and VS Code notebooks.`],
    [`/guides/custom-elements`, `Custom Elements`, Code, `Embed MatterViz in React, Vue, and plain HTML without Svelte.`],
    [`/guides/vscode`, `VS Code`, VSCode, `Open structure, trajectory and volumetric files in an editor tab, locally or over Remote SSH.`],
    [`/guides/external-apis`, `External APIs`, Globe, `Fetch and visualize crystal structures from materials databases using OPTIMADE.`],
    [`/papers`, `Papers`, Article, `Publications that used MatterViz or its Python predecessor pymatviz for figures.`],
    [`/acknowledgements`, `Acknowledgements`, Heart, `The open-source projects, data sources, and contributors behind MatterViz.`],
  ])
</script>

<SubpageGrid
  title="Guides"
  subtitle="Integrate MatterViz into your projects and connect it to your data."
  {subpages}
/>
