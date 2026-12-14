import type { View } from '../nav'
import { openBlob } from '../open'
import { addFile, deleteFile, getFileBlob, listFiles, touchFile, type LibraryEntry } from '../store'
import { actionSheet, busy, clear, confirmDialog, formatBytes, formatDate, h, icon, iconButton, sheet, toast } from '../ui/dom'
import { iconFor, kindOf } from '../util/filetypes'
import { shareFiles } from '../util/share'
import { createHero, createMarquee } from './hero'

const KIND_LABEL: Record<string, string> = { archive: 'Archive', pdf: 'PDF', cad: 'Drawing', image: 'Image', text: 'Text', other: 'File' }

function isStandalone(): boolean {
  return (navigator as any).standalone === true || window.matchMedia('(display-mode: standalone)').matches
}

export function createHomeView(): View {
  const list = h('div', { class: 'file-list' })
  const recentHead = h('div', { class: 'section-head' }, h('h2', null, 'Recent'), h('span', { class: 'muted small', id: 'storage-used' }))
  // No "accept" filter: iOS greys out .rar and .dwg when one is set.
  const input = h('input', { type: 'file', multiple: true, id: 'file-input', class: 'visually-hidden', 'aria-label': 'Choose files' })

  input.addEventListener('change', async () => {
    const files = Array.from(input.files ?? [])
    input.value = ''
    if (!files.length) return
    const b = busy(files.length > 1 ? `Importing ${files.length} files` : `Importing ${files[0].name}`)
    const added: LibraryEntry[] = []
    try {
      for (const f of files) added.push(await addFile(f, f.name))
    } catch (e: any) {
      console.error(e)
      toast(`Could not import the file. ${e?.message ?? ''}`.trim(), 5000)
    } finally {
      b.done()
    }
    await refresh()
    if (added.length === 1) await openEntry(added[0])
  })

  async function openEntry(entry: LibraryEntry) {
    const blob = await getFileBlob(entry.id)
    if (!blob) {
      toast('This file is no longer stored on the device.')
      await deleteFile(entry.id)
      await refresh()
      return
    }
    touchFile(entry.id).catch(() => {})
    await openBlob(blob, entry.name, { docKey: `lib:${entry.name}:${entry.size}` })
  }

  function entryMenu(entry: LibraryEntry) {
    actionSheet(entry.name, [
      { label: 'Open', icon: iconFor(entry.name), action: () => openEntry(entry) },
      {
        label: 'Share or save to Files',
        icon: 'share',
        action: async () => {
          const blob = await getFileBlob(entry.id)
          if (blob) shareFiles([{ blob, name: entry.name }])
        },
      },
      {
        label: 'Remove from LimeCAD',
        icon: 'trash',
        danger: true,
        hint: 'The original in Files is not affected',
        action: async () => {
          if (await confirmDialog('Remove file?', `"${entry.name}" will be removed from LimeCAD. The original in the Files app is not affected.`, 'Remove', true)) {
            await deleteFile(entry.id)
            await refresh()
          }
        },
      },
    ])
  }

  async function refresh() {
    let entries: LibraryEntry[] = []
    try {
      entries = await listFiles()
    } catch (e) {
      console.error(e)
    }
    clear(list)
    list.classList.toggle('is-empty', entries.length === 0)
    recentHead.hidden = entries.length === 0
    if (!entries.length) {
      list.appendChild(
        h(
          'div',
          { class: 'empty' },
          h('p', { class: 'empty-title' }, 'No files yet'),
          h('p', { class: 'empty-lead' }, 'Save the attachment from WhatsApp or Mail to the Files app, then tap Open files.'),
          h(
            'ul',
            { class: 'feature-list' },
            h('li', { class: 'f-zip' }, h('span', { class: 'feature-badge' }, icon('archive', 22)), h('span', null, h('strong', null, 'ZIP and RAR'), 'Browse folders and read the PDFs inside.')),
            h('li', { class: 'f-cad' }, h('span', { class: 'feature-badge' }, icon('cad', 22)), h('span', null, h('strong', null, 'DWG and DXF'), 'View plans, measure, draw and annotate.')),
            h('li', { class: 'f-text' }, h('span', { class: 'feature-badge' }, icon('scantext', 22)), h('span', null, h('strong', null, 'Photos and screenshots'), 'Copy the text out of a picture.')),
            h('li', { class: 'f-lock' }, h('span', { class: 'feature-badge' }, icon('lock', 22)), h('span', null, h('strong', null, 'Private'), 'Files never leave your iPhone.')),
          ),
        ),
      )
    }
    for (const e of entries) {
      list.appendChild(
        h(
          'div',
          { class: 'file-row' },
          h(
            'button',
            { class: 'file-main', type: 'button', onclick: () => openEntry(e) },
            h('span', { class: `file-icon kind-${kindOf(e.name)}` }, icon(iconFor(e.name), 24)),
            h(
              'span',
              { class: 'file-text' },
              h('span', { class: 'file-name' }, e.name),
              h('span', { class: 'file-meta' }, `${KIND_LABEL[kindOf(e.name)]} · ${formatBytes(e.size)} · ${formatDate(e.openedAt)}`),
            ),
          ),
          iconButton('more', `Actions for ${e.name}`, () => entryMenu(e)),
        ),
      )
    }
    const used = entries.reduce((s, e) => s + e.size, 0)
    recentHead.querySelector('#storage-used')!.textContent = entries.length ? `${entries.length} file${entries.length > 1 ? 's' : ''} · ${formatBytes(used)}` : ''
  }

  function showAbout() {
    sheet(
      'About LimeCAD',
      h(
        'div',
        { class: 'dialog prose' },
        h('p', null, 'LimeCAD opens ZIP and RAR archives, reads and edits PDFs, views DWG and DXF drawings with measuring, drawing and annotation tools, and copies the text out of photos and screenshots.'),
        h('h3', null, 'Install on the Home Screen'),
        h('p', null, 'In Safari, tap the Share button, then "Add to Home Screen". LimeCAD then opens full screen and works without a connection.'),
        h('h3', null, 'Your files stay on this iPhone'),
        h('p', null, 'Everything is processed on the device. Nothing is uploaded. Files you open are copied into LimeCAD so they remain available offline; removing them here does not touch the originals.'),
        h('h3', null, 'Saving drawings'),
        h('p', null, 'Edited drawings are exported as DXF, which AutoCAD and other CAD programs open, or as PDF for sharing.'),
        h('p', { class: 'muted small' }, `Version ${__APP_VERSION__}. DWG support by LibreDWG (GPL-3.0), PDF rendering by PDF.js, RAR by UnRAR, text recognition by Tesseract.`),
      ),
      { tall: true },
    )
  }

  const installHint =
    !isStandalone() && /iPhone|iPad|iPod/.test(navigator.userAgent)
      ? h('button', { class: 'install-hint', type: 'button', onclick: showAbout }, icon('plus', 20), h('span', null, 'Add LimeCAD to your Home Screen for full-screen, offline use'), icon('chevron', 18))
      : null

  const el = h(
    'div',
    { class: 'view home' },
    h(
      'div',
      { class: 'home-scroll' },
      createHero(iconButton('info', 'About LimeCAD', showAbout, 'hero-about')),
      createMarquee(),
      h(
        'main',
        { class: 'home-body' },
        h(
          'label',
          { class: 'open-card', for: 'file-input' },
          h('span', { class: 'open-icon' }, icon('plus', 30)),
          h('span', { class: 'open-text' }, h('strong', null, 'Open files'), h('small', null, 'ZIP · RAR · PDF · DWG · DXF · Photos')),
        ),
        input,
        h(
          'button',
          {
            class: 'tool-card',
            type: 'button',
            onclick: async () => {
              const { openMergeSheet } = await import('./pdftools')
              openMergeSheet([])
            },
          },
          h('span', { class: 'tool-card-icon' }, icon('merge', 24)),
          h('span', { class: 'open-text' }, h('strong', null, 'Merge PDFs'), h('small', null, 'Join several PDFs into one')),
          icon('chevron', 20),
        ),
        installHint,
        recentHead,
        list,
        h('footer', { class: 'home-foot' }, h('b', null, 'LimeCAD'), h('span', null, `No account · No cloud · v${__APP_VERSION__}`)),
      ),
    ),
  )

  return { el, onShow: refresh }
}
