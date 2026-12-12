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

// d3-shape SymbolType per marker name, kept out of labels.ts so workers skip d3-shape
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
