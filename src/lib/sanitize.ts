import { sanitize_html } from 'svelte-widgets/sanitize'
import { format_formula_html } from './composition/formula-markup.ts'

// A chemical formula as sanitized HTML, its amounts as subscripts. The general sanitizers
// (sanitize_html, sanitize_html_ssr, sanitize_svg) live in svelte-widgets/sanitize.
export const sanitize_formula = (formula: string, use_subscripts = true): string =>
  sanitize_html(format_formula_html(formula, use_subscripts))
