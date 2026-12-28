<script lang="ts">
  import { dev } from '$app/env'
  import { goto } from '$app/navigation'
  import { page } from '$app/state'
  // oxlint-disable-next-line import/no-unassigned-import -- global app styles
  import '#lib/app.css'
  // oxlint-disable-next-line import/no-unassigned-import -- reveals heading anchors on hover/focus
  import 'svelte-widgets/heading-anchors.css'
  // oxlint-disable-next-line import/no-unassigned-import -- global syntax-highlight styles
  import 'svelte-widgets/highlight/theme.css'
  import { theme_state } from '#lib/state.svelte.ts'
  import {
    apply_theme_to_dom,
    get_theme_preference,
    THEME_OPTIONS,
    THEME_STORAGE_KEY,
  } from '#lib/theme/index.ts'
  import ThemeControl from '#lib/theme/ThemeControl.svelte'
  import pkg from '#root/package.json'
  import Footer from '#site/Footer.svelte'
  import { nav_routes, routes } from '#site/state.svelte.ts'
  import type { Snippet } from 'svelte'
  import type { Attachment } from 'svelte/attachments'
  import { MediaQuery } from 'svelte/reactivity'
  import type { CmdAction } from 'svelte-widgets'
  import CopyButton from 'svelte-widgets/CopyButton.svelte'
  import GitHubCorner from 'svelte-widgets/GitHubCorner.svelte'
  import Icon from 'svelte-widgets/Icon.svelte'
  import Nav from 'svelte-widgets/Nav.svelte'
  import PageSearch from 'svelte-widgets/PageSearch.svelte'
  import { Search } from 'svelte-widgets/icons'
  import { tooltip } from 'svelte-widgets/attachments'
  import { heading_anchors } from 'svelte-widgets/heading-anchors'

  let { children }: { children?: Snippet<[]> } = $props()
  let cmd_palette_open = $state(false)
  let theme_mode = $derived(theme_state.mode)

  // Apply the chosen mode, re-resolving `auto` when the OS preference flips; a preference saved
  // by another tab is followed below. Everything else reads the root's resulting color-scheme.
  const prefers_dark = new MediaQuery(`(prefers-color-scheme: dark)`)
  $effect(() => {
    void prefers_dark.current
    apply_theme_to_dom(theme_state.mode)
  })

  // Matched locally by the palette, so page navigation works in dev where the Pagefind index
  // (generated after production builds) is absent.
  const route_action = (url: string): CmdAction => ({
    id: `route:${url}`,
    label: url,
    description: `Open page`,
    action: () => void goto(url),
  })
  const route_actions: CmdAction[] = routes
    .filter(
      ({ filename, route }) =>
        !filename.includes(`/test/`) && route !== `/404` && route !== `/[slug]`,
    )
    .map(({ route }) => route_action(route))
  // The element pages' slugs need the full element dataset, which most demo pages never
  // load, so it is fetched when the palette first opens rather than in front of every route
  // (a failed fetch is retried on the next open)
  let element_actions = $state<CmdAction[]>([])
  $effect(() => {
    if (!cmd_palette_open || element_actions.length) return
    import(`#lib/element/data.ts`).then(
      ({ default: element_data }) => {
        element_actions = element_data.map(({ name }) =>
          route_action(`/${name.toLowerCase()}`),
        )
      },
      (exc: unknown) => console.error(`Search palette: element pages failed to load`, exc),
    )
  })
  const theme_actions: CmdAction[] = THEME_OPTIONS.map(({ icon, label, value }) => ({
    id: `theme:${value}`,
    label: `${icon} ${label} color theme`,
    keywords: [`mode`, `colour`, `appearance`],
    action: () => (theme_mode = value),
  }))

  // `vp run build:site` writes the Pagefind index next to the static build, so the dev server
  // has none to import: report no index hits there instead of requesting a 404 per search
  // (routes and commands in fallback_actions still match locally)
  const load_pagefind = dev ? async () => ({ search: async () => null }) : undefined

  const pagefind_enabled = $derived(
    !page.url.pathname.startsWith(`/test`) && page.url.pathname !== `/404`,
  )

  // Source links need the ~1 MB symbol table, which no page needs to render, so it loads after
  // the page instead of in front of every route
  const link_sources: Attachment<HTMLElement> = (node) => {
    let stop: (() => void) | undefined
    let detached = false
    void import('#site/source-links.ts').then(({ link_source_mentions }) => {
      if (!detached) stop = link_source_mentions(node) ?? undefined
    })
    return () => {
      detached = true
      stop?.()
    }
  }
  // every titled icon and control on the site gets the styled tooltip, not the browser's slow
  // native one (body, so panes portaled out of a viewer are covered too)
  $effect(() => tooltip({ delegate: `[title]` })(document.body))
</script>

<svelte:window
  onstorage={(event) => {
    if (event.key === THEME_STORAGE_KEY) theme_state.mode = get_theme_preference()
  }}
  ondragstart={({ target }) => {
    const is_chip = target instanceof Element && target.matches(`.file-picker .file-item`)
    document.documentElement.toggleAttribute(`data-file-dragging`, is_chip)
  }}
  ondragend={() => document.documentElement.removeAttribute(`data-file-dragging`)} />

<!-- z-index: above nav dropdown and Structure control toggles -->
<PageSearch
  bind:open={cmd_palette_open}
  fallback_actions={[...route_actions, ...element_actions, ...theme_actions]}
  {load_pagefind}
  navigate={(url) => goto(url)}
  strip_html_suffix
  labels={{
    menu: `Search the MatterViz site`,
    search: `Search the MatterViz site`,
    search_placeholder: `Search pages and commands...`,
    no_matches: `No matches`,
  }}
  max_options={12}
  dialog_props={{
    class: `site-search-dialog`,
    style: `left: 50%; margin: 0; transform: translateX(-50%); z-index: var(--z-index-overlay-dialog); --sms-width: min(42em, 90vw); --sms-options-li-padding: 2pt 1ex`,
  }} />
<GitHubCorner id="github-corner" href={pkg.repository} />
<CopyButton
  global
  style="top: 3px; inset-inline-end: 3px; background: var(--btn-bg); color: inherit" />

<ThemeControl bind:theme_mode />

<Nav
  routes={[{ href: `/`, label: `Home` }, ...nav_routes]}
  aria-label="Main navigation"
  pathname={page.url.pathname}
  --nav-dropdown-z-index="var(--z-index-overlay-nav)"
  --nav-mobile-inset="1rem auto">
  <!-- Nav dropdown uses --z-index-overlay-nav to sit above overlay controls; the mobile
       panel hugs its widest entry beside the burger instead of spanning the viewport (drop
       --nav-mobile-inset once svelte-widgets' Nav hugs by default). -->
  <button
    onclick={(event: MouseEvent) => {
      event.stopPropagation()
      cmd_palette_open = true
    }}
    aria-label="Open search"
    class="site-search-btn"
    {@attach tooltip({ content: `Search (⌘K)` })}>
    <Icon icon={Search} />
    <!-- Only the mobile menu has room to spell it out; the desktop nav keeps the bare icon -->
    <span class="search-label">Search</span>
  </button>
</Nav>

<main
  data-pagefind-body={pagefind_enabled ? `` : undefined}
  {@attach heading_anchors({
    selector: `:scope > :is(h2, h3, h4, h5, h6), :scope > * > :is(h2, h3, h4, h5, h6)`,
  })}
  {@attach link_sources}>
  {@render children?.()}
</main>

<Footer />

<style>
  /* while a FilePicker chip drags, every outermost drop zone says it takes one. :where() adds no
     specificity, so a zone's own position wins over the one that anchors its label */
  :global(:where(html[data-file-dragging] [data-file-drop-zone])) {
    position: relative;
  }
  :global(html[data-file-dragging] [data-file-drop-zone]:not([data-file-drop-zone] *)) {
    outline: 2px dashed var(--accent-color);
    outline-offset: 3px;
    &::after {
      content: 'Drop here';
      position: absolute;
      top: 1em;
      left: 50%;
      translate: -50%;
      z-index: 10;
      pointer-events: none;
      padding: 3pt 10pt;
      border-radius: 99px;
      background: var(--accent-color);
      color: var(--page-bg);
      font-size: 0.85rem;
      font-weight: 600;
    }
  }
  /* the docs site rounds every scene well more than the library's 4px (render pages reset it) */
  :global(:root) {
    --scene-border-radius: 8pt;
  }
  .site-search-btn {
    background: transparent;
    --icon-size: 1.4em;
  }
  .search-label {
    display: none;
  }
  /* In the menu the icon-only button reads as a stray glyph, so it gets a labelled row in
     the entries' own font and color (it opens the command palette, which owns the input) */
  :global(nav.mobile) .site-search-btn {
    display: flex;
    align-items: center;
    gap: 0.4em;
    width: 100%;
    padding: 1pt 4pt;
    border: none;
    border-radius: var(--nav-radius);
    background: var(--nav-link-bg);
    font: inherit;
    line-height: 1.3; /* Nav's entries' */
    color: inherit;
    text-align: start;
    --icon-size: 1em;
  }
  :global(nav.mobile) .search-label {
    display: inline;
  }
  /* iOS Safari zooms the page when a focused input's font is under 16px; phones get a
     finger-sized field, the desktop palette keeps the widget's compact size */
  @media (pointer: coarse) {
    :global(dialog.site-search-dialog input) {
      font-size: 16px;
    }
  }
  /* The fixed corner sits exactly where viewers put their fullscreen/controls toggles; on a
     phone, held upright or sideways, a tap there opens GitHub instead. The footer still links
     to the repo. */
  @media (max-width: 600px), (max-height: 480px) {
    :global(#github-corner) {
      display: none;
    }
  }
  /* On phones the fixed theme select covers demo content (treemap tiles, hover readouts);
     `auto` follows the OS there and the control returns on wider screens. A landscape phone
     is wide but only ~390px tall, so the select sits on whatever is on screen there too. */
  @media (max-width: 480px), (max-height: 480px) {
    :global(.theme-control) {
      display: none;
    }
  }
  /* A phone held sideways is ~375px tall: viewers sized for taller screens, most by inline
     styles, shrink to be seen whole. Touch screens only: small images are rendered in windows
     as small (vp run snapshot) */
  @media (max-height: 480px) and (orientation: landscape) and (pointer: coarse) {
    :global(
      main
        :is(
          .structure,
          .trajectory,
          .plot-frame,
          .chart-shell,
          .bands-and-dos,
          .convex-hull-canvas,
          .chempot-diagram-3d,
          .binary-phase-diagram,
          .brillouin-zone,
          .fermi-surface
        ):not(:fullscreen *)
    ) {
      min-height: 0 !important;
      max-height: calc(100svh - 1em) !important;
    }
  }
  :global(dialog.site-search-dialog :is(.cmd-label, .cmd-description)) {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
  }
  :global(dialog.site-search-dialog .cmd-label) {
    display: flex;
    align-items: baseline;
    gap: 0.5em;
  }
  :global(dialog.site-search-dialog .cmd-description) {
    text-overflow: ellipsis;
  }
</style>
