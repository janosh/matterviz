import { sanitize_formula } from '#lib/sanitize.ts'
import { describe, expect, test } from 'vite-plus/test'

describe(`sanitize_formula`, () => {
  test.each([
    [`Fe2O3`, true, `Fe<sub>2</sub>O<sub>3</sub>`],
    [`Li2O`, true, `Li<sub>2</sub>O`],
    [`CaTiO3`, true, `CaTiO<sub>3</sub>`],
    [`Fe`, true, `Fe`],
    [``, true, ``],
    [`Fe2O3`, false, `Fe2O3`],
  ])(`formats "%s" (subscripts=%s)`, (formula, use_subscripts, expected) => {
    expect(sanitize_formula(formula, use_subscripts)).toBe(expected)
  })

  test.each([`<script>alert(1)</script>`, `Fe<img src=x onerror=alert(1)>2O3`])(
    `strips XSS injected via formula string %s`,
    (formula) => {
      const sanitized = sanitize_formula(formula)
      expect(sanitized).not.toContain(`<script`)
      expect(sanitized).not.toContain(`<img`)
      expect(sanitized).not.toMatch(/on\w+\s*=/i)
    },
  )
})
