export type FileKind = 'archive' | 'pdf' | 'cad' | 'image' | 'text' | 'other'

const EXT: Record<string, FileKind> = {
  zip: 'archive', rar: 'archive', cbz: 'archive', cbr: 'archive',
  pdf: 'pdf',
  dwg: 'cad', dxf: 'cad',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', svg: 'image', heic: 'image', avif: 'image',
  txt: 'text', csv: 'text', log: 'text', md: 'text', json: 'text', xml: 'text', html: 'text', htm: 'text', ini: 'text', rtf: 'text',
}

const MIME: Record<string, string> = {
  zip: 'application/zip', rar: 'application/vnd.rar', pdf: 'application/pdf',
  dwg: 'image/vnd.dwg', dxf: 'image/vnd.dxf',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  heic: 'image/heic', avif: 'image/avif',
  txt: 'text/plain', csv: 'text/csv', json: 'application/json', xml: 'application/xml', html: 'text/html', htm: 'text/html', md: 'text/markdown',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

export function extOf(name: string): string {
  const base = name.split('/').pop() ?? name
  const i = base.lastIndexOf('.')
  return i > 0 ? base.slice(i + 1).toLowerCase() : ''
}

export function kindOf(name: string): FileKind {
  return EXT[extOf(name)] ?? 'other'
}

export function mimeOf(name: string): string {
  return MIME[extOf(name)] ?? 'application/octet-stream'
}

export function iconFor(name: string, isDir = false): string {
  if (isDir) return 'folder'
  const k = kindOf(name)
  return k === 'archive' ? 'archive' : k === 'pdf' ? 'pdf' : k === 'cad' ? 'cad' : k === 'image' ? 'image' : 'file'
}

/** Identify a file from its first bytes when the name has no useful extension. */
export async function sniffKind(blob: Blob, name: string): Promise<{ kind: FileKind; ext: string }> {
  const ext = extOf(name)
  if (EXT[ext]) return { kind: EXT[ext], ext }
  const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
  const s = String.fromCharCode(...head)
  if (s.startsWith('PK\x03\x04') || s.startsWith('PK\x05\x06')) return { kind: 'archive', ext: 'zip' }
  if (s.startsWith('Rar!')) return { kind: 'archive', ext: 'rar' }
  if (s.startsWith('%PDF')) return { kind: 'pdf', ext: 'pdf' }
  if (/^AC1\.?\d/.test(s) || s.startsWith('AC10')) return { kind: 'cad', ext: 'dwg' }
  // Photos and screenshots shared without a usable name.
  if (s.startsWith('\x89PNG')) return { kind: 'image', ext: 'png' }
  if (s.startsWith('\xff\xd8\xff')) return { kind: 'image', ext: 'jpg' }
  if (s.startsWith('GIF8')) return { kind: 'image', ext: 'gif' }
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return { kind: 'image', ext: 'webp' }
  if (s.slice(4, 8) === 'ftyp' && /^(heic|heix|mif1|msf1|avif)/.test(s.slice(8, 12))) return { kind: 'image', ext: 'heic' }
  if (blob.type.startsWith('image/')) return { kind: 'image', ext }
  return { kind: 'other', ext }
}

export async function isRar(blob: Blob): Promise<boolean> {
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer())
  return head[0] === 0x52 && head[1] === 0x61 && head[2] === 0x72 && head[3] === 0x21
}
