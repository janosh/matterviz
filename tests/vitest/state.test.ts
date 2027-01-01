import { DEFAULT_CATEGORY_COLORS, default_element_colors } from '#lib/colors/index.ts'
import { colors } from '#lib/state.svelte.ts'
import { expect, test } from 'vite-plus/test'

test(`colors state starts from the default palettes as independent copies`, () => {
  expect(colors).toStrictEqual({
    category: DEFAULT_CATEGORY_COLORS,
    element: default_element_colors,
  })
  expect(colors.element).not.toBe(default_element_colors)
})
