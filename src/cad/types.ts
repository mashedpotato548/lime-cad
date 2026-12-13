// The display list produced from a drawing. It is built in a worker and handed
// to the main thread, which only has to replay it onto a canvas or into a PDF.

/** Colour marker for AutoCAD colour 7: white on a dark background, black on paper. */
export const FG = -1

// Path command opcodes stored in Float64Arrays.
export const OP_M = 0 // x, y
export const OP_L = 1 // x, y
export const OP_A = 2 // cx, cy, r, a0, a1 (a1 > a0 means counter-clockwise)
export const OP_Z = 3
export const OP_N = 5 // start of a new fill item

export interface SceneLayer {
  name: string
  color: number
  /** Visible right now (user can toggle). */
  on: boolean
  /** Number of primitives drawn on this layer. */
  count: number
}

export interface StrokeBatch {
  layer: number
  color: number
  /** Plot lineweight in 1/100 mm. */
  lw: number
  /** Constant world-space width (wide polylines), 0 for hairlines. */
  width: number
  /** Dash pattern in world units, or null for continuous. */
  dash: number[] | null
  cmds: Float64Array
  bbox: [number, number, number, number]
}

export interface FillBatch {
  layer: number
  color: number
  alpha: number
  cmds: Float64Array
  bbox: [number, number, number, number]
}

export interface PatternLine {
  angle: number
  bx: number
  by: number
  ox: number
  oy: number
  dashes: number[]
}

export interface PatternHatch {
  layer: number
  color: number
  cmds: Float64Array
  bbox: [number, number, number, number]
  lines: PatternLine[]
}

export interface TextItem {
  layer: number
  color: number
  x: number
  y: number
  /** Cap height in world units. */
  h: number
  rot: number
  /** Width factor. */
  wf: number
  /** 0 left, 1 centre, 2 right. */
  ha: number
  /** 0 baseline, 1 bottom, 2 middle, 3 top. */
  va: number
  /** When set, the text is stretched or squeezed to this width (fit / aligned). */
  fit?: number
  text: string
}

export interface Scene {
  layers: SceneLayer[]
  strokes: StrokeBatch[]
  fills: FillBatch[]
  patterns: PatternHatch[]
  texts: TextItem[]
  /** All coordinates above are relative to this point to keep precision on huge coordinates. */
  origin: [number, number]
  /** Drawing extents in local coordinates. */
  extents: [number, number, number, number]
  /** $INSUNITS code: 1 in, 2 ft, 4 mm, 5 cm, 6 m; 0 unknown. */
  units: number
  /** Typical text height in the drawing, used to size new annotations. */
  textHeight: number
  /** Number of sheets (paper-space layouts) that are not shown. */
  layoutCount: number
  truncated: boolean
  version: string
  stats: { entities: number; skipped: Record<string, number> }
}
