import type { D3SymbolName } from '#lib/labels.ts'
import {
  type SymbolType,
  symbolAsterisk,
  symbolCircle,
  symbolCross,
  symbolDiamond,
  symbolDiamond2,
  symbolPlus,
  symbolSquare,
  symbolSquare2,
  symbolStar,
  symbolTimes,
  symbolTriangle,
  symbolTriangle2,
  symbolWye,
} from 'd3-shape'

// The d3-shape SymbolType each marker name (labels.ts symbol_names) draws. Apart from the
// names, which settings and compute code read: beside them, every bundle that imported
// labels.ts (each web worker's among them) carried d3-shape.
export const symbol_map: Record<D3SymbolName, SymbolType> = {
  Circle: symbolCircle,
  Cross: symbolCross,
  Diamond: symbolDiamond,
  Square: symbolSquare,
  Star: symbolStar,
  Triangle: symbolTriangle,
  Wye: symbolWye,
  Plus: symbolPlus,
  Times: symbolTimes,
  Triangle2: symbolTriangle2,
  Asterisk: symbolAsterisk,
  Square2: symbolSquare2,
  Diamond2: symbolDiamond2,
}
