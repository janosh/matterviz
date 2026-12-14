// The widget styles: constructed sheets adopted into the root each widget renders in, the
// document (Jupyter, VS Code, exported HTML) or its own shadow root (marimo). One parse however
// many widgets and roots, styles in place before mount and the same cascade in every host, which
// <style>/<link> injection and anywidget's _css don't give (readme).
// Each component's CSS registers here as its module evaluates (vite.config.ts' register_css), so
// before the widget it styles mounts: all of it as the single file loads, in the split build each
// chunk's as that loads

// app.css scoped to WIDGET_CLASS, inlined by vite.config.ts
declare const SCOPED_APP_CSS: string
// app.css reaches only into elements of this class, so it leaves the notebook page alone. Its
// tokens are all light-dark(), resolved against each widget element's own color-scheme
const WIDGET_CLASS = `matterviz-widget`

const component_sheets: CSSStyleSheet[] = []
let app_sheet: CSSStyleSheet | undefined
// the styled roots, to adopt sheets of chunks loaded later (weakly: marimo makes one per widget)
const root_refs = new Set<WeakRef<Document | ShadowRoot>>()

// Our sheets end the root's own, component sheets in registration order and the app sheet last
// (it overrides them), each once
const adopt_sheets = (root: Document | ShadowRoot, app: CSSStyleSheet): void => {
  const ours = [...component_sheets, app]
  const adopted = root.adoptedStyleSheets
  const offset = adopted.length - ours.length
  if (offset >= 0 && ours.every((sheet, idx) => adopted[offset + idx] === sheet)) return
  root.adoptedStyleSheets = [...adopted.filter((sheet) => !ours.includes(sheet)), ...ours]
}

export const widget_css = {
  // a component's CSS, into every root styled so far
  register(css: string): void {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(css)
    component_sheets.push(sheet)
    if (!app_sheet) return
    for (const ref of root_refs) {
      const root = ref.deref()
      if (root) adopt_sheets(root, app_sheet)
      else root_refs.delete(ref)
    }
  },
  // gives the element the widget class and styles the root it renders in
  style(element: HTMLElement): void {
    element.classList.add(WIDGET_CLASS)
    const root_node = element.getRootNode()
    const root = root_node instanceof ShadowRoot ? root_node : document
    if (!app_sheet) {
      app_sheet = new CSSStyleSheet()
      // VS Code's opaque notebook output background cleared behind the widget
      app_sheet.replaceSync(`.cell-output-ipywidget-background:has(.${WIDGET_CLASS}) { background: transparent !important; }
${SCOPED_APP_CSS}`)
    }
    // a root seen first (adoption below makes it hold the app sheet)
    if (!root.adoptedStyleSheets.includes(app_sheet)) root_refs.add(new WeakRef(root))
    adopt_sheets(root, app_sheet)
  },
}
