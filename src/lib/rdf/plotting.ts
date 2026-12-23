// Inputs shared by RdfPlot and PdfPlot
import type { RefLine } from '#lib/plot/core/types/reference-lines.ts'
import type { Crystal } from '#lib/structure/index.ts'
import { is_crystal } from '#lib/structure/validation.ts'

// Dashed guide every RDF/PDF is read against: g(r) = 1 (ideal gas) or the reduced G(r) = 0
export const rdf_baseline = (quantity: `g_r` | `reduced_g_r`): RefLine => {
  const [y_val, text] = quantity === `g_r` ? [1, `g(r) = 1`] : [0, `G(r) = 0`]
  return {
    type: `horizontal`,
    y: y_val,
    style: { color: `gray`, dash: `4`, opacity: 0.5 },
    annotation: { text, position: `end`, side: `above`, color: `gray` },
  }
}

// Normalize the `structures` prop shared by RdfPlot and PdfPlot (single crystal, array, or
// label->crystal record) into a labelled list. A lone crystal gets an empty label so callers
// can substitute the formula, which is what both components want.
export const label_structures = (
  structures?: Crystal | Crystal[] | Record<string, Crystal>,
): { struct: Crystal; label: string }[] => {
  if (!structures) return []
  if (Array.isArray(structures)) {
    return structures.map((struct, idx) => ({ struct, label: `Crystal ${idx + 1}` }))
  }
  if (is_crystal(structures)) return [{ struct: structures, label: `` }]
  return Object.entries(structures).map(([label, struct]) => ({ struct, label }))
}
