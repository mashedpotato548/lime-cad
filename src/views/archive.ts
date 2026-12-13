import { openArchive, PasswordError, type Archive, type ArchiveEntry } from '../archive'
import { goBack, type View } from '../nav'
import { openBlob, type OpenContext } from '../open'
import { actionSheet, busy, clear, formatBytes, formatDate, h, icon, iconButton, promptDialog, toast } from '../ui/dom'
import { iconFor, kindOf } from '../util/filetypes'
import { shareFiles } from '../util/share'

const baseName = (p: string) => p.split('/').pop() ?? p
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

export async function createArchiveView(blob: Blob, name: string, ctx: OpenContext): Promise<View> {
  let archive: Archive
  try {
    archive = await openArchive(blob)
  } catch (e: any) {
    if (e instanceof PasswordError) throw Object.assign(new Error('encrypted'), { userMessage: 'This archive hides its file list behind a password, which LimeCAD cannot open yet.' })
    throw Object.assign(new Error(e?.message), { userMessage: `"${name}" could not be read. The archive may be damaged or incomplete.` })
  }

  let cwd = ''
  let query = ''
  let password: string | undefined
  const files = archive.entries.filter((e) => !e.isDir)
  const totalSize = files.reduce((s, e) => s + e.size, 0)

  // If the archive is a single wrapping folder, start inside it.
  for (;;) {
    const top = archive.entries.filter((e) => parentOf(e.path) === cwd)
    if (top.length === 1 && top[0].isDir) cwd = top[0].path
    else break
  }

  const crumbs = h('nav', { class: 'crumbs', 'aria-label': 'Folder path' })
  const list = h('div', { class: 'file-list' })
  const footer = h('div', { class: 'list-footer' })
  const scroll = h('div', { class: 'list-scroll' }, list, footer)
  const searchInput = h('input', { class: 'field', id: 'archive-search', type: 'search', placeholder: 'Search this archive', autocomplete: 'off', 'aria-label': 'Search this archive' })
  const searchBar = h('div', { class: 'search-bar', hidden: true }, searchInput)
  searchInput.addEventListener('input', () => {
    query = searchInput.value.trim().toLowerCase()
    render()
  })

  async function extract(entry: ArchiveEntry): Promise<Blob | null> {
    for (;;) {
      const b = busy(`Extracting ${baseName(entry.path)}`)
      try {
        return await archive.extract(entry.path, password)
      } catch (e: any) {
        b.done()
        if (e instanceof PasswordError) {
          const pw = await promptDialog(e.wrong ? 'Wrong password' : 'Password required', {
            label: `"${baseName(entry.path)}" is protected. Enter the archive password.`,
            type: 'password',
            okLabel: 'Unlock',
          })
          if (pw == null) return null
          password = pw
          continue
        }
        console.error(e)
        toast(`Could not extract ${baseName(entry.path)}. The archive may be damaged.`, 5000)
        return null
      } finally {
        b.done()
      }
    }
  }

  async function open(entry: ArchiveEntry) {
    const data = await extract(entry)
    if (data) await openBlob(data, baseName(entry.path), { docKey: `${ctx.docKey}!${entry.path}` })
  }

  async function share(entries: ArchiveEntry[]) {
    const out: { blob: Blob; name: string }[] = []
    for (const e of entries) {
      const data = await extract(e)
      if (!data) return
      out.push({ blob: data, name: baseName(e.path) })
    }
    // Extraction is slow, so ask for a fresh tap before opening the share sheet.
    actionSheet(out.length === 1 ? out[0].name : `${out.length} files ready`, [
      { label: 'Share or save to Files', icon: 'share', action: () => shareFiles(out) },
    ])
  }

  function entryMenu(entry: ArchiveEntry) {
    actionSheet(baseName(entry.path), [
      { label: 'Open', icon: iconFor(entry.path), action: () => open(entry) },
      { label: 'Share or save to Files', icon: 'share', action: () => share([entry]) },
    ])
  }

  function row(entry: ArchiveEntry, showPath: boolean): HTMLElement {
    const nm = baseName(entry.path)
    const meta = entry.isDir
      ? `${plural(archive.entries.filter((e) => parentOf(e.path) === entry.path).length, 'item')}`
      : [formatBytes(entry.size), formatDate(entry.date), entry.encrypted ? 'Protected' : ''].filter(Boolean).join(' · ')
    return h(
      'div',
      { class: 'file-row' },
      h(
        'button',
        {
          class: 'file-main',
          type: 'button',
          onclick: () => {
            if (entry.isDir) {
              cwd = entry.path
              query = ''
              searchInput.value = ''
              searchBar.hidden = true
              render()
              scroll.scrollTop = 0
            } else open(entry)
          },
        },
        h('span', { class: `file-icon kind-${entry.isDir ? 'folder' : kindOf(nm)}` }, icon(iconFor(nm, entry.isDir), 24)),
        h('span', { class: 'file-text' }, h('span', { class: 'file-name' }, nm), h('span', { class: 'file-meta' }, showPath && parentOf(entry.path) ? `${parentOf(entry.path)} · ${meta}` : meta)),
      ),
      entry.isDir ? h('span', { class: 'icon-btn muted' }, icon('chevron', 20)) : iconButton('more', `Actions for ${nm}`, () => entryMenu(entry)),
    )
  }

  function render() {
    list.classList.toggle('searching', !!query)
    clear(crumbs)
    const parts = cwd ? cwd.split('/') : []
    const crumb = (label: string, path: string, current: boolean) =>
      h(
        'button',
        {
          class: `crumb${current ? ' current' : ''}`,
          type: 'button',
          onclick: () => {
            cwd = path
            render()
          },
        },
        path === '' ? icon('archive', 16) : null,
        label,
      )
    crumbs.appendChild(crumb(name, '', parts.length === 0))
    parts.forEach((p, i) => {
      crumbs.appendChild(h('span', { class: 'crumb-sep' }, icon('chevron', 14)))
      crumbs.appendChild(crumb(p, parts.slice(0, i + 1).join('/'), i === parts.length - 1))
    })
    crumbs.scrollLeft = crumbs.scrollWidth

    clear(list)
    let shown: ArchiveEntry[]
    if (query) shown = archive.entries.filter((e) => baseName(e.path).toLowerCase().includes(query))
    else shown = archive.entries.filter((e) => parentOf(e.path) === cwd)
    shown.sort((a, b) => Number(b.isDir) - Number(a.isDir) || collator.compare(baseName(a.path), baseName(b.path)))
    for (const e of shown.slice(0, 2000)) list.appendChild(row(e, !!query))
    if (!shown.length) list.appendChild(h('div', { class: 'list-note' }, query ? 'No file matches your search.' : 'This folder is empty.'))
    footer.textContent = query
      ? `${shown.length} result${shown.length === 1 ? '' : 's'}`
      : `${archive.format} archive · ${files.length} file${files.length === 1 ? '' : 's'} · ${formatBytes(totalSize)}`
  }

  function menu() {
    const here = archive.entries.filter((e) => !e.isDir && parentOf(e.path) === cwd)
    actionSheet(name, [
      {
        label: `Share the ${here.length} file${here.length === 1 ? '' : 's'} in this folder`,
        icon: 'share',
        hint: 'Save them to Files or send them to another app',
        action: () => {
          if (!here.length) toast('There are no files directly in this folder.')
          else if (here.length > 40) toast('Too many files to share at once. Share them one by one.')
          else share(here)
        },
      },
      { label: 'Share the whole archive', icon: 'archive', action: () => shareFiles([{ blob, name }]) },
    ])
  }

  const el = h(
    'div',
    { class: 'view archive-view' },
    h(
      'header',
      { class: 'topbar' },
      iconButton('back', 'Back', () => {
        // Back climbs the folder tree before leaving the archive.
        if (query) {
          query = ''
          searchInput.value = ''
          searchBar.hidden = true
          render()
        } else goBack()
      }),
      h('div', { class: 'topbar-title' }, h('strong', null, name), h('small', null, `${archive.format} · ${files.length} file${files.length === 1 ? '' : 's'}`)),
      iconButton('search', 'Search this archive', () => {
        searchBar.hidden = !searchBar.hidden
        if (!searchBar.hidden) searchInput.focus()
        else if (query) {
          query = ''
          searchInput.value = ''
          render()
        }
      }),
      iconButton('more', 'Archive actions', menu),
    ),
    crumbs,
    searchBar,
    scroll,
  )
  render()
  return { el, destroy: () => archive.close() }
}
