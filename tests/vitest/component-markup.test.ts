import { globSync, readFileSync } from 'node:fs'
import { parse } from 'svelte/compiler'
import { beforeAll, expect, test } from 'vite-plus/test'

type Node = Record<string, unknown>
const walk = (node: unknown, visit: (node: Node) => void): void => {
  if (!node || typeof node !== `object`) return
  if (Array.isArray(node)) return node.forEach((item) => walk(item, visit))
  visit(node as Node)
  for (const [key, value] of Object.entries(node)) {
    if (key !== `parent` && key !== `metadata`) walk(value, visit)
  }
}
// Every class name that can appear in a class attribute value: text, string literals,
// template quasis and the keys of `{ class_name: condition }` objects
const class_tokens = (attr: Node): string[] => {
  const tokens: string[] = []
  const add = (text: string) => tokens.push(...text.split(/\s+/).filter(Boolean))
  walk(attr.value, (node) => {
    if (node.type === `Text`) add(String(node.data))
    if (node.type === `Literal` && typeof node.value === `string`) add(node.value)
    if (node.type === `TemplateLiteral`) {
      for (const quasi of node.quasis as { value: { cooked: string } }[])
        add(quasi.value.cooked)
    }
    if (node.type === `Property`) {
      const key = node.key as Node
      if (key.type === `Identifier`) tokens.push(String(key.name))
      if (key.type === `Literal`) tokens.push(String(key.value))
    }
  })
  return tokens
}

// Share the parse and template walk across checks.
const untyped_buttons = new Set<string>()
const html_users = new Set<string>()
const scoped_classes = new Set<string>()
const files = globSync(`src/**/*.svelte`)
function check_component(file: string) {
  const ast = parse(readFileSync(file, `utf8`), { modern: true })
  const library = file.startsWith(`src/lib/`)
  const on_elements = new Set<string>()
  const on_components = new Set<string>()
  walk(ast.fragment, (node) => {
    const type = String(node.type)
    if (![`RegularElement`, `SvelteElement`, `Component`, `SvelteComponent`].includes(type))
      return
    const attrs = node.attributes as Node[]
    if (
      library &&
      type === `RegularElement` &&
      node.name === `button` &&
      !attrs.some((attr) => attr.name === `type`)
    )
      untyped_buttons.add(file)
    if (library && type === `Component` && /^(?:extras\.)?HTML$/.test(String(node.name)))
      html_users.add(file)
    if (!ast.css) return
    const target = type.endsWith(`Component`) ? on_components : on_elements
    for (const attr of attrs) {
      if (attr.type === `Attribute` && attr.name === `class`)
        for (const cls of class_tokens(attr)) target.add(cls)
      if (attr.type === `ClassDirective`) target.add(String(attr.name))
    }
  })
  if (!ast.css) return
  // Only the selectors Svelte scopes count: class selectors outside any :global(...) argument,
  // including those nested in :is()/:not()/:has()/:where()
  const visit_selector_list = (list: Node[]): void => {
    for (const complex of list) {
      for (const relative of complex.children as Node[]) {
        for (const selector of relative.selectors as Node[]) {
          const name = String(selector.name)
          if (selector.type === `PseudoClassSelector` && name !== `global`) {
            visit_selector_list(((selector.args as Node | null)?.children as Node[]) ?? [])
          } else if (
            selector.type === `ClassSelector` &&
            !on_elements.has(name) &&
            on_components.has(name)
          ) {
            scoped_classes.add(`${file}: .${name}`)
          }
        }
      }
    }
  }
  const visit_rule = (rule: Node): void => {
    const block = rule.block as Node | null
    if (rule.type === `Rule`) visit_selector_list((rule.prelude as Node).children as Node[])
    for (const child of (block?.children as Node[] | undefined) ?? []) visit_rule(child)
  }
  for (const rule of ast.css.children) visit_rule(rule as unknown as Node)
}

beforeAll(() => {
  for (const file of files) check_component(file.replaceAll(`\\`, `/`))
})

// Svelte scopes the rule to this component's elements. Child classes need :global(...).
test(`no scoped CSS rule targets a class that only reaches a child component as a prop`, () => {
  expect(files.length).toBeGreaterThan(100)
  expect([...scoped_classes]).toEqual([])
})

test(`library buttons declare a type to avoid submitting a host form`, () => {
  expect([...untyped_buttons]).toEqual([])
})

// Threlte's HTML wrapper intercepts pointer events over a 3D object. SceneLabel only
// intercepts them for interactive labels.
test(`threlte <HTML> is only used through SceneLabel`, () => {
  expect([...html_users]).toEqual([`src/lib/scene/SceneLabel.svelte`])
})
