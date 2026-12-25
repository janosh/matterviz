import type { OptimadeProvider, OptimadeStructure } from '#lib/api/optimade.ts'

// Structure in a cubic cell (edge in Å) with one site per element along the diagonal
const mock_structure = (
  id: string,
  cell_length: number,
  elements: string[],
): OptimadeStructure => ({
  id,
  type: `structures`,
  attributes: {
    chemical_formula_descriptive: elements.join(``),
    lattice_vectors: [
      [cell_length, 0, 0],
      [0, cell_length, 0],
      [0, 0, cell_length],
    ],
    species: elements.map((name) => ({ name, chemical_symbols: [name], concentration: [1] })),
    species_at_sites: elements,
    cartesian_site_positions: elements.map((_, idx) => [idx, idx, idx]),
  },
})

export const MOCK_STRUCTURES: Record<string, OptimadeStructure> = {
  'mp-1': mock_structure(`mp-1`, 1, [`H`]),
  'mp-149': mock_structure(`mp-149`, 1, [`Si`]),
  'mp-1226325': mock_structure(`mp-1226325`, 5, [`Li`, `Fe`, `P`, `O`]),
  'cod-456': mock_structure(`cod-456`, 3, [`Fe`, `O`]),
  'odbx-9.1': mock_structure(`odbx-9.1`, 2.5, [`Cu`]),
  'oqmd-1234': mock_structure(`oqmd-1234`, 2.87, [`Fe`]),
}

// Mock providers data shared across tests
export const MOCK_PROVIDERS: OptimadeProvider[] = [
  {
    id: `mp`,
    type: `links`,
    attributes: {
      name: `Materials Project`,
      base_url: `https://optimade.materialsproject.org`,
      description: `The Materials Project`,
      homepage: `https://materialsproject.org`,
    },
  },
  {
    id: `cod`,
    type: `links`,
    attributes: {
      name: `Crystallography Open Database`,
      description: `Crystallography Open Database`,
      base_url: `https://www.crystallography.net/cod/optimade`,
      homepage: `https://www.crystallography.net/cod`,
    },
  },
  {
    id: `oqmd`,
    type: `links`,
    attributes: {
      name: `OQMD`,
      description: `The OQMD is a database of DFT calculated thermodynamic and structural properties.`,
      base_url: `https://oqmd.org/optimade`,
      homepage: `https://oqmd.org`,
    },
  },
  {
    id: `odbx`,
    type: `links`,
    attributes: {
      name: `Open Database of Xtals`,
      base_url: `https://odbx.io`,
      description: `Open Database of Xtals`,
    },
  },
]

// Suggested structures for testing
export const MOCK_SUGGESTIONS: OptimadeStructure[] = [
  { id: `mp-149`, type: `structures`, attributes: { chemical_formula_descriptive: `Si` } },
  { id: `oqmd-1234`, type: `structures`, attributes: { chemical_formula_descriptive: `Fe` } },
]
