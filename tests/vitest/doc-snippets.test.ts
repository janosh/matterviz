import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import {
  API,
  flattenDiagnosticMessage,
  JsxEmit,
  ModuleKind,
  ModuleResolutionKind,
  ScriptTarget,
} from 'tsrs/sync'
import { describe, expect, test } from 'vite-plus/test'

// The custom-elements guide's Vue and React snippets, compiled against real vue, react and
// @types/react. CI installs those into a scratch dir (never package.json) next to a symlink to
// this repo as node_modules/matterviz (after building dist/), so imports resolve through the
// package's export map, and points MATTERVIZ_SNIPPET_DEPS at it. Without it this file skips.
const deps_dir = process.env.MATTERVIZ_SNIPPET_DEPS
const guide = readFileSync(`src/routes/(demos)/guides/custom-elements/+page.md`, `utf8`)
const code_blocks = (lang: string): string[] =>
  [...guide.matchAll(new RegExp(`\`\`\`${lang}\\n(?<code>[\\s\\S]*?)\`\`\``, `g`))].map(
    (match) => match.groups?.code ?? ``,
  )

describe.skipIf(!deps_dir)(`custom-elements guide snippets`, () => {
  test(`the Vue SFC compiles with mv-* tags as custom elements`, () => {
    const { parse, compileScript, compileTemplate } = createRequire(`${deps_dir}/`)(
      `vue/compiler-sfc`,
    )
    const [sfc] = code_blocks(`vue`)
    const { descriptor, errors } = parse(sfc)
    expect(errors).toStrictEqual([])
    const { bindings } = compileScript(descriptor, { id: `guide` })
    // the guide's vite.config.js passes this predicate to @vitejs/plugin-vue
    expect(guide).toContain('isCustomElement: (tag) => tag.startsWith(`mv-`)')
    const template = compileTemplate({
      source: descriptor.template.content,
      filename: `guide.vue`,
      id: `guide`,
      compilerOptions: {
        bindingMetadata: bindings,
        isCustomElement: (tag: string) => tag.startsWith(`mv-`),
      },
    })
    expect(template.errors).toStrictEqual([])
    // mv-structure renders as a plain element, not a component Vue would try to resolve
    expect(template.code).not.toContain(`resolveComponent`)
  })

  test(`the React snippet type-checks against the built package`, () => {
    const [tsx] = code_blocks(`tsx`)
    const [tags] = code_blocks(`ts`) // the guide's JSX.IntrinsicElements declaration
    const files = [`${deps_dir}/guide-snippet.tsx`, `${deps_dir}/mv-tags.ts`] // .ts, not .d.ts: skipLibCheck would skip it
    writeFileSync(files[0], tsx)
    writeFileSync(files[1], tags)
    using api = new API()
    const program = api.createProgram(files, {
      jsx: JsxEmit.ReactJSX,
      module: ModuleKind.ESNext,
      moduleResolution: ModuleResolutionKind.Bundler,
      target: ScriptTarget.ES2022,
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      types: [],
    })
    // what tsc's getPreEmitDiagnostics collects (tsrs's global diagnostics include the program's)
    const diagnostics = [
      ...program.getSyntacticDiagnostics(),
      ...program.getGlobalDiagnostics(),
      ...program.getSemanticDiagnostics(),
    ]
    const messages = diagnostics.map((diag) => flattenDiagnosticMessage(diag, `\n`))
    expect(messages).toStrictEqual([])
  })
})
