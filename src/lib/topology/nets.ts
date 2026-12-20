// Naming a net by its coordination sequence

import type { BondGraph } from '#lib/structure/bond-graph.ts'
import { node_sites } from '#lib/structure/bond-graph.ts'
import { coordination_sequences } from './shells.ts'

// Common nets with one kind of vertex, by their ten-shell coordination sequence: RCSR symbols
const NETS = new Map([
  [`3,6,9,12,15,18,21,24,27,30`, `hcb`], // honeycomb: graphene, h-BN layers
  [`4,8,12,16,20,24,28,32,36,40`, `sql`], // square lattice
  [`6,12,18,24,30,36,42,48,54,60`, `hxl`], // hexagonal lattice
  [`4,12,24,42,64,92,124,162,204,252`, `dia`], // diamond, zincblende, cristobalite
  [`4,12,25,44,67,96,130,170,214,264`, `lon`], // lonsdaleite, wurtzite, tridymite
  [`4,12,30,52,80,116,156,204,258,318`, `qtz`], // quartz
  [`4,10,20,34,52,74,100,130,164,202`, `sod`], // sodalite
  [`4,12,28,50,76,110,148,194,244,302`, `nbo`], // NbO
  [`6,18,38,66,102,146,198,258,326,402`, `pcu`], // simple cubic, rocksalt, ReO3
  [`8,26,56,98,152,218,296,386,488,602`, `bcu`], // body-centered cubic, CsCl
  [`12,42,92,162,252,362,492,642,812,1002`, `fcu`], // face-centered cubic
  [`12,44,96,170,264,380,516,674,852,1052`, `hcp`], // hexagonal close packing
])

// The RCSR symbol of the listed net whose coordination sequence every node of `graph` has,
// undefined when its nodes differ or match none. A sequence tells the listed nets apart, not
// every net there is, and several interpenetrating copies of a net walk like one: read the
// name as "walks like", not as proof. Throws as coordination_sequences does for a graph too
// large to walk.
export function net_name(graph: BondGraph): string | undefined {
  const nodes = node_sites(graph)
  // ten shells, as the table lists them: one walk rules out most unlisted nets
  const [first] = coordination_sequences(graph, 10, nodes.slice(0, 1)).map(String)
  if (!NETS.has(first)) return undefined
  const shared = coordination_sequences(graph, 10, nodes).every(
    (sequence) => String(sequence) === first,
  )
  return shared ? NETS.get(first) : undefined
}
