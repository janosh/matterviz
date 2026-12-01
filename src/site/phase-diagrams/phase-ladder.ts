// Demo phase ladders: experimental transition temperatures at 1 atm (K) for Ti, Fe, Sn and Cu,
// each followed by clearly synthetic "model" rows showing typical failure modes (early melting,
// a missed allotropic transition, melting from the wrong solid, a lower-bound T_m). The model
// numbers are made up for illustration; only the experiment rows are real.

import type { Vec2 } from '#lib/math.ts'
import type { LadderRow, PtPhase, PtPhaseDiagramData } from '#lib/phase-diagram/index.ts'
import { iron_pt_diagram } from './pressure-temperature.ts'

export interface ElementLadder {
  element: string
  phases: PtPhase[]
  rows: LadderRow[] // experiment first
}

const liquid: PtPhase = { id: `liquid`, name: `Liquid` }

// oxfmt-ignore
export const element_ladders: ElementLadder[] = [
  {
    element: `Ti`,
    phases: [{ id: `alpha`, name: `α-Ti`, description: `hcp` }, { id: `beta`, name: `β-Ti`, description: `bcc` }, liquid],
    rows: [
      { label: `Experiment`, transitions: [{ from: `alpha`, to: `beta`, temperature: 1155 }, { from: `beta`, to: `liquid`, temperature: 1941 }] },
      { label: `Model A (synthetic)`, transitions: [{ from: `alpha`, to: `beta`, temperature: 1108, uncertainty: 15 }, { from: `beta`, to: `liquid`, temperature: 1928, uncertainty: 20 }] },
      { label: `Model B (synthetic)`, flag: `misses α → β`, transitions: [{ from: `alpha`, to: `liquid`, temperature: 1790, uncertainty: 25 }] },
      { label: `Model C (synthetic)`, transitions: [{ from: `alpha`, to: `beta`, temperature: 1190, uncertainty: 30 }, { from: `beta`, to: `liquid`, temperature: 2150, lower_bound: true }] },
      { label: `Model D (synthetic)`, flag: `solid phases not sampled`, transitions: [{ to: `liquid`, temperature: 1880, uncertainty: 35 }] },
    ],
  },
  {
    element: `Fe`,
    phases: [{ id: `alpha`, name: `α-Fe`, description: `bcc` }, { id: `gamma`, name: `γ-Fe`, description: `fcc` }, { id: `delta`, name: `δ-Fe`, description: `bcc` }, liquid],
    rows: [
      { label: `Experiment`, transitions: [{ from: `alpha`, to: `gamma`, temperature: 1185 }, { from: `gamma`, to: `delta`, temperature: 1667 }, { from: `delta`, to: `liquid`, temperature: 1811 }] },
      { label: `Model A (synthetic)`, transitions: [{ from: `alpha`, to: `gamma`, temperature: 1060, uncertainty: 20 }, { from: `gamma`, to: `delta`, temperature: 1715, uncertainty: 25 }, { from: `delta`, to: `liquid`, temperature: 1765, uncertainty: 20 }] },
      { label: `Model B (synthetic)`, flag: `no fcc γ range`, transitions: [{ from: `alpha`, to: `liquid`, temperature: 1660, uncertainty: 30 }] },
    ],
  },
  {
    element: `Sn`,
    phases: [{ id: `alpha`, name: `α-Sn`, description: `diamond cubic (grey tin)` }, { id: `beta`, name: `β-Sn`, description: `body-centered tetragonal (white tin)` }, liquid],
    rows: [
      { label: `Experiment`, transitions: [{ from: `alpha`, to: `beta`, temperature: 286 }, { from: `beta`, to: `liquid`, temperature: 505.08 }] },
      { label: `Model A (synthetic)`, flag: `melts from wrong solid`, transitions: [{ from: `alpha`, to: `liquid`, temperature: 612, uncertainty: 18 }] },
      { label: `Model B (synthetic)`, flag: `melts from wrong solid`, transitions: [{ from: `alpha`, to: `liquid`, temperature: 548, uncertainty: 12 }] },
    ],
  },
  {
    element: `Cu`,
    phases: [{ id: `fcc`, name: `fcc Cu` }, liquid],
    rows: [
      { label: `Experiment`, transitions: [{ from: `fcc`, to: `liquid`, temperature: 1357.77 }] },
      { label: `Model A (synthetic)`, transitions: [{ from: `fcc`, to: `liquid`, temperature: 1290, uncertainty: 12 }] },
      { label: `Model B (synthetic)`, transitions: [{ from: `fcc`, to: `liquid`, temperature: 1418, uncertainty: 18 }] },
      { label: `Model C (synthetic)`, transitions: [{ from: `fcc`, to: `liquid`, temperature: 1500, lower_bound: true }] },
    ],
  },
]

// Synthetic "model" version of the illustrative iron P-T diagram: every boundary and triple
// point 4% colder and 50 K lower, with doubled temperature errors, to demo compare_data
const shift = ([pressure, temp]: Vec2): Vec2 => [pressure, Math.round(0.96 * temp - 50)]
export const iron_pt_model: PtPhaseDiagramData = {
  ...iron_pt_diagram,
  title: `Model (synthetic)`,
  boundaries: iron_pt_diagram.boundaries.map((boundary) => ({
    ...boundary,
    points: boundary.points.map(shift),
    sigma_t: boundary.sigma_t?.map((sigma) => 2 * sigma),
  })),
  special_points: iron_pt_diagram.special_points?.map((point) => ({
    ...point,
    position: shift(point.position),
  })),
}
