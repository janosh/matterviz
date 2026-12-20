import type { AnyStructure } from '#lib/structure/index.ts'
import {
  type BondGraph,
  atom_nodes,
  bond_graph,
  contract_bridges,
} from '#lib/structure/bond-graph.ts'
import type { BondingOptions, BondingStrategy } from '#lib/structure/bonding.ts'
import { get_bond_data } from '#lib/structure/bonding.ts'
import { lattice_pbc_or_throw } from '#lib/structure/neighbor-list.ts'
import { memo_by_identity, value_key } from 'svelte-widgets/utils'

export interface TopologyOptions {
  strategy?: BondingStrategy
  // The strategy's options (max_distance_ratio, pair_cutoffs, ...), as the scene's bonds use.
  // Their pbc is replaced by the lattice's: topology walks the periodic crystal, not the drawn sites.
  bonding_options?: BondingOptions
  // Replace two-bonded bridges (the O of Si-O-Si) by a bond between their neighbors
  contract_bridges?: boolean
}

const graph_of = memo_by_identity<BondGraph>()
// A structure's periodic bond graph under the given bonding strategy. Split partial sites at
// one position are one node, as the viewer draws them as one atom: the group's first site
// carries every bond, the others none. The latest graph is kept with the structure, so
// callers asking with equal options share one graph and what the analyses keep with it (see
// site_rings): a structure edited in place needs a new object.
export function structure_bond_graph(
  structure: AnyStructure,
  {
    strategy = `electroneg_ratio`,
    bonding_options,
    contract_bridges: contract = false,
  }: TopologyOptions = {},
): BondGraph {
  return graph_of(structure, value_key({ strategy, bonding_options, contract }), () => {
    const bonds = get_bond_data(structure, strategy, {
      ...bonding_options,
      pbc: lattice_pbc_or_throw(structure),
    })
    const graph = bond_graph(bonds, structure.sites.length, atom_nodes(structure.sites))
    return contract ? contract_bridges(graph) : graph
  })
}
