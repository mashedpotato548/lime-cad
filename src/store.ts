// Local library: files the user opened are copied into IndexedDB so they stay
// available offline and can be reopened without going through the Files app.

export interface LibraryFile {
  id: string
  name: string
  size: number
  addedAt: number
  openedAt: number
  blob: Blob
}

export type LibraryEntry = Omit<LibraryFile, 'blob'>

const DB_NAME = 'limecad'
let dbPromise: Promise<IDBDatabase> | null = null

function db(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const d = req.result
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' })
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'id' })
        if (!d.objectStoreNames.contains('markups')) d.createObjectStore('markups')
        if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings')
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  }
  return dbPromise
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('Storage transaction aborted'))
  })
}

export async function addFile(file: File | Blob, name: string, opts: { replaceSameName?: boolean } = {}): Promise<LibraryEntry> {
  // Copy the bytes now: a File handed over by the iOS picker can become unreadable later.
  const buf = await file.arrayBuffer()
  const blob = new Blob([buf], { type: file.type || 'application/octet-stream' })
  const d = await db()
  // Re-opening the same file replaces the earlier copy instead of duplicating it.
  // A file LimeCAD generates again (an edited copy, say) replaces the earlier one of that name.
  const all = await listFiles()
  const existing = all.find((f) => f.name === name && (opts.replaceSameName || f.size === blob.size))
  const now = Date.now()
  const entry: LibraryEntry = { id: existing?.id ?? crypto.randomUUID(), name, size: blob.size, addedAt: existing?.addedAt ?? now, openedAt: now }
  const tx = d.transaction(['files', 'meta'], 'readwrite')
  if (opts.replaceSameName)
    for (const f of all)
      if (f.name === name && f.id !== entry.id) {
        tx.objectStore('files').delete(f.id)
        tx.objectStore('meta').delete(f.id)
      }
  tx.objectStore('files').put({ id: entry.id, blob })
  tx.objectStore('meta').put(entry)
  await done(tx)
  return entry
}

export async function listFiles(): Promise<LibraryEntry[]> {
  const d = await db()
  const all = await wrap(d.transaction('meta').objectStore('meta').getAll() as IDBRequest<LibraryEntry[]>)
  return all.sort((a, b) => b.openedAt - a.openedAt)
}

export async function getFileBlob(id: string): Promise<Blob | null> {
  const d = await db()
  const rec = await wrap(d.transaction('files').objectStore('files').get(id))
  return rec?.blob ?? null
}

export async function touchFile(id: string): Promise<void> {
  const d = await db()
  const tx = d.transaction('meta', 'readwrite')
  const store = tx.objectStore('meta')
  const rec = await wrap(store.get(id))
  if (rec) {
    rec.openedAt = Date.now()
    store.put(rec)
  }
  await done(tx)
}

export async function deleteFile(id: string): Promise<void> {
  const d = await db()
  const tx = d.transaction(['files', 'meta'], 'readwrite')
  tx.objectStore('files').delete(id)
  tx.objectStore('meta').delete(id)
  await done(tx)
}

export async function saveMarkups(key: string, data: unknown): Promise<void> {
  const d = await db()
  const tx = d.transaction('markups', 'readwrite')
  tx.objectStore('markups').put(data, key)
  await done(tx)
}

export async function loadMarkups<T>(key: string): Promise<T | null> {
  const d = await db()
  return (await wrap(d.transaction('markups').objectStore('markups').get(key))) ?? null
}

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  try {
    const d = await db()
    const v = await wrap(d.transaction('settings').objectStore('settings').get(key))
    return v === undefined ? fallback : (v as T)
  } catch {
    return fallback
  }
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  const d = await db()
  const tx = d.transaction('settings', 'readwrite')
  tx.objectStore('settings').put(value, key)
  await done(tx)
}

/** Ask the browser not to evict our data under storage pressure. */
export function requestPersistence() {
  navigator.storage?.persist?.().catch(() => {})
}
