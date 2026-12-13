// Decoding of AutoCAD text: control codes in TEXT and the inline formatting language of MTEXT.

import { aciToColor } from './aci'

const SPECIAL: Record<string, string> = { d: '°', D: '°', c: 'Ø', C: 'Ø', p: '±', P: '±', '%': '%' }

/** Decode %%-codes and \U+XXXX escapes used in single-line text. */
export function plainText(s: string): string {
  if (!s) return ''
  if (s.indexOf('%%') >= 0) {
    s = s.replace(/%%(\d{3})/g, (_, n) => String.fromCharCode(parseInt(n, 10))).replace(/%%([dDcCpP%])/g, (_, c) => SPECIAL[c]).replace(/%%[uUoOkK]/g, '')
  }
  if (s.indexOf('\\U+') >= 0 || s.indexOf('\\u+') >= 0) s = s.replace(/\\[Uu]\+([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  if (s.indexOf('\\M+') >= 0) s = s.replace(/\\M\+[0-9A-Fa-f]{5}/g, '?')
  return s.replace(/[\u0000-\u001f]/g, ' ')
}

export interface MTextLine {
  text: string
  h: number
  color?: number
}

let measureCtx: { measureText(s: string): { width: number }; font: string } | null | undefined

/** Approximate rendered width of a string at cap height 1. */
export function textWidth(s: string): number {
  if (measureCtx === undefined) {
    try {
      measureCtx = new OffscreenCanvas(4, 4).getContext('2d') as any
      if (measureCtx) measureCtx.font = '100px Helvetica, Arial, sans-serif'
    } catch {
      measureCtx = null
    }
  }
  if (measureCtx) return measureCtx.measureText(s).width / 72
  return s.length * 0.68
}

/**
 * Parse MTEXT content into plain lines. Font, underline and tracking codes are
 * dropped; height and colour changes are kept per line; long lines are wrapped
 * to the text box width.
 */
export function parseMText(raw: string, baseHeight: number, boxWidth: number): MTextLine[] {
  const lines: MTextLine[] = []
  let cur = ''
  let h = baseHeight
  let lineH = 0
  let color: number | undefined
  let lineColor: number | undefined
  const stack: { h: number; color: number | undefined }[] = []
  const push = (s: string) => {
    if (!s) return
    if (!cur) lineColor = color
    cur += s
    if (h > lineH) lineH = h
  }
  const newline = () => {
    lines.push({ text: cur, h: lineH || h, color: lineColor })
    cur = ''
    lineH = 0
    lineColor = undefined
  }
  const s = raw
  let i = 0
  const readArg = (): string => {
    const end = s.indexOf(';', i)
    if (end < 0) {
      const rest = s.slice(i)
      i = s.length
      return rest
    }
    const arg = s.slice(i, end)
    i = end + 1
    return arg
  }
  while (i < s.length) {
    const ch = s[i]
    if (ch === '\\') {
      const c = s[i + 1]
      i += 2
      if (c === undefined) break
      if (c === 'P' || c === 'N') newline()
      else if (c === '~') push('\u00a0')
      else if (c === '\\' || c === '{' || c === '}') push(c)
      else if (c === 'U' && s[i] === '+') {
        push(String.fromCharCode(parseInt(s.slice(i + 1, i + 5), 16) || 63))
        i += 5
      } else if (c === 'M' && s[i] === '+') {
        push('?')
        i += 6
      } else if (c === 'H') {
        const arg = readArg()
        const v = parseFloat(arg)
        if (v > 0) h = /x$/i.test(arg) ? h * v : v
      } else if (c === 'C') {
        const v = parseInt(readArg(), 10)
        if (v >= 1 && v <= 255) color = aciToColor(v)
        else color = undefined
      } else if (c === 'c') {
        const v = parseInt(readArg(), 10)
        if (isFinite(v)) color = ((v & 0xff) << 16) | (v & 0xff00) | ((v >> 16) & 0xff)
      } else if (c === 'S') {
        const arg = readArg()
        push(arg.replace(/\^\s?/, '/').replace('#', '/'))
      } else if ('fFAWTQp'.includes(c)) readArg()
      else if ('LlOoKkX'.includes(c)) {
        // toggles without arguments
      } else push(c)
    } else if (ch === '{') {
      stack.push({ h, color })
      i++
    } else if (ch === '}') {
      const st = stack.pop()
      if (st) {
        h = st.h
        color = st.color
      }
      i++
    } else if (ch === '^' && (s[i + 1] === 'I' || s[i + 1] === 'J' || s[i + 1] === 'M')) {
      if (s[i + 1] === 'J') newline()
      else if (s[i + 1] === 'I') push('    ')
      i += 2
    } else if (ch === '\n') {
      newline()
      i++
    } else if (ch === '\r' || ch === '\t') {
      push(ch === '\t' ? '    ' : '')
      i++
    } else {
      // Plain run up to the next special character.
      let j = i + 1
      while (j < s.length && !'\\{}^\n\r\t'.includes(s[j])) j++
      push(s.slice(i, j))
      i = j
    }
  }
  if (cur || !lines.length) newline()
  for (const ln of lines) ln.text = plainText(ln.text)

  if (!(boxWidth > 0)) return lines
  // Word-wrap. Our font is not the drawing's font, so allow some slack before wrapping.
  const out: MTextLine[] = []
  for (const ln of lines) {
    const limit = (boxWidth * 1.12) / ln.h
    if (ln.text.length < 3 || textWidth(ln.text) <= limit) {
      out.push(ln)
      continue
    }
    const words = ln.text.split(' ')
    let acc = ''
    for (const w of words) {
      const next = acc ? acc + ' ' + w : w
      if (acc && textWidth(next) > limit) {
        out.push({ text: acc, h: ln.h, color: ln.color })
        acc = w
      } else acc = next
    }
    out.push({ text: acc, h: ln.h, color: ln.color })
  }
  return out
}
