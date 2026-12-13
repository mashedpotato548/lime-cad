import { FG } from './types'

// AutoCAD Colour Index. 1-9 and 250-255 are fixed; 10-249 follow a regular
// hue / brightness / saturation scheme, so we generate them.
const table = new Int32Array(256)
const fixed: [number, number][] = [
  [1, 0xff0000], [2, 0xffff00], [3, 0x00ff00], [4, 0x00ffff], [5, 0x0000ff], [6, 0xff00ff], [7, 0xffffff], [8, 0x808080], [9, 0xc0c0c0],
  [250, 0x333333], [251, 0x505050], [252, 0x696969], [253, 0x828282], [254, 0xbebebe], [255, 0xffffff],
]
for (const [i, c] of fixed) table[i] = c
const levels = [1, 0.65, 0.5, 0.3, 0.15]
for (let i = 10; i < 250; i++) {
  const hue = Math.floor((i - 10) / 10) * 15
  const d = i % 10
  const v = levels[d >> 1]
  const half = d % 2 === 1
  const sector = hue / 60
  const x = 1 - Math.abs((sector % 2) - 1)
  const base = sector < 1 ? [1, x, 0] : sector < 2 ? [x, 1, 0] : sector < 3 ? [0, 1, x] : sector < 4 ? [0, x, 1] : sector < 5 ? [x, 0, 1] : [1, 0, x]
  const [r, g, b] = base.map((c) => Math.floor(255 * v * (half ? 0.5 + 0.5 * c : c)))
  table[i] = (r << 16) | (g << 8) | b
}

/** RGB for an AutoCAD colour index. Index 7 is returned as the FG marker. */
export function aciToColor(index: number): number {
  const i = Math.abs(index) | 0
  if (i === 7 || i === 0 || i > 255) return FG
  return table[i]
}

export function aciToRgb(index: number): number {
  return table[Math.abs(index) & 255] || 0xffffff
}

export function cssColor(color: number, fg: string): string {
  if (color === FG) return fg
  return '#' + (color & 0xffffff).toString(16).padStart(6, '0')
}
