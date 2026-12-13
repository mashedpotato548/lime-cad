// Formatting of measured lengths and areas in the drawing's units.

export type UnitId = 'none' | 'mm' | 'cm' | 'm' | 'in' | 'ft'

export const UNIT_LABEL: Record<UnitId, string> = { none: 'Unitless', mm: 'Millimetres', cm: 'Centimetres', m: 'Metres', in: 'Inches', ft: 'Feet' }

/** $INSUNITS code to our unit ids. */
export function unitFromCode(code: number): UnitId {
  return code === 1 ? 'in' : code === 2 ? 'ft' : code === 4 ? 'mm' : code === 5 ? 'cm' : code === 6 ? 'm' : 'none'
}

const TO_M: Record<UnitId, number> = { none: 0, mm: 0.001, cm: 0.01, m: 1, in: 0.0254, ft: 0.3048 }

function num(v: number, decimals: number): string {
  const s = v.toFixed(decimals)
  const [int, frac] = s.split('.')
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
  return frac ? `${grouped}.${frac}` : grouped
}

export function formatLength(v: number, unit: UnitId, decimals: number): string {
  if (unit === 'none') return num(v, decimals)
  return `${num(v, decimals)} ${unit}`
}

/** Secondary reading in a more convenient unit (e.g. metres for a drawing in millimetres). */
export function lengthAlt(v: number, unit: UnitId): string {
  if (unit === 'mm' || unit === 'cm') return `${num(v * TO_M[unit], 3)} m`
  if (unit === 'in') {
    const ft = Math.floor(v / 12)
    return `${ft}' ${num(v - ft * 12, 2)}"`
  }
  return ''
}

export function formatArea(v: number, unit: UnitId, decimals: number): string {
  if (unit === 'none') return num(v, decimals)
  if (unit === 'mm' || unit === 'cm' || unit === 'm') return `${num(v * TO_M[unit] * TO_M[unit], unit === 'm' ? decimals : 3)} m²`
  if (unit === 'in') return `${num(v / 144, 2)} ft²`
  return `${num(v, decimals)} ft²`
}

export function formatAngle(rad: number): string {
  return `${num((rad * 180) / Math.PI, 2)}°`
}

/** Plain number for dimension text, in drawing units. */
export function dimText(v: number, decimals: number): string {
  return v.toFixed(decimals)
}
