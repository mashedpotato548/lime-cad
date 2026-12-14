# LimeCAD

A private iPhone web app that does four things:

1. **Opens ZIP and RAR archives** and shows what is inside, including PDFs.
2. **Opens DWG and DXF drawings**, and lets you measure, draw and annotate on them.
3. **Edits PDFs**: draw, add, change or remove text, box, highlight and underline, then merge PDFs or extract pages.
4. **Copies the text out of photos and screenshots.**

Files are processed on the phone. Nothing is uploaded.

## Install on an iPhone

1. Open **https://mashedpotato548.github.io/lime-cad/** in **Safari**.
2. Tap **Share**, then **Add to Home Screen**.
3. Open LimeCAD from the Home Screen. After the first launch it also works offline.

## Use

- Save the attachment from WhatsApp or Mail to the **Files** app.
- In LimeCAD tap **Open files** and pick it. Recent files stay in the app until you remove them.

### Archives

- Browse folders, search by name, open PDFs, images, text files, and drawings inside the archive.
- Share or save any file back to the Files app.
- Password-protected files inside an archive are supported. RAR archives that also encrypt their file list are not.

### PDFs

Open a PDF and tap **Edit**.

| Tool | What it does |
| --- | --- |
| Draw | Freehand pen |
| Add text | Tap where the text goes, type it |
| Edit text | Tap a line of text to rewrite it, or empty it to remove the line |
| Erase | Tap a word to remove it, or drag over an area to cover it |
| Box | Drag to frame something |
| Highlight, Underline | Drag across the text; follows the lines like a text selection |
| Select | Move, recolour, change or delete an edit |

Each tool has its own colour, and pen, box, underline and text have three sizes.
Two fingers always scroll and zoom. Undo and redo are on the right.

From the **…** menu:

- **Save PDF with my edits** creates a new PDF and keeps a copy under Recent.
- **Extract pages** makes a new PDF from the pages you pick (tap them or type `1-3, 7`).
- **Merge with other PDFs** joins PDFs in the order you choose. **Merge PDFs** on the home screen does the same.

#### Your work is kept on the phone

Every change is saved on the iPhone as you make it. Close the app, come back
days later, open the same PDF from Recent: your edits are there and still
editable. There is no account, server or database to set up.

The saved work lives in LimeCAD's storage on this iPhone:

- Removing LimeCAD from the Home Screen also deletes it.
- It is not backed up to iCloud and does not move to another phone.
  Save finished PDFs to the Files app to keep a copy.

### Photos and screenshots

1. Tap **Open files** and pick a picture (from Photos or from Files).
2. Tap **Text** at the top. The text is read on the phone, which takes a few seconds.
3. Tap **Copy all**, or press and hold the text to select and copy only a part.
   **Share the text** sends it straight to another app.

English and French are recognised. It works offline.

### Drawings

| Mode | Tools |
| --- | --- |
| View | Pan with one finger, pinch to zoom, double tap to zoom in, layers on/off, white or dark background |
| Measure | Distance (single or chained), area with perimeter, angle |
| Draw | Line, polyline, rectangle, circle, three-point arc, exact segment by length and angle, snap and ortho |
| Annotate | Dimension, text, leader, revision cloud, freehand pen, select and delete |

Your additions are saved on the phone with the file and can be exported:

- **DXF**: the whole drawing plus your additions on a layer named `LimeCAD`. Opens in AutoCAD and other CAD programs.
- **PDF**: vector, A4 to A0, whole drawing or current view.

## Limits

PDFs:

- Erasing covers the text with the colour of the paper. In a saved PDF the
  covered text can still be found by searching or copying, unless you pick
  **Remove erased text for good**, which turns the pages with erased text
  into images.
- Changed and added text uses Helvetica, not the document's own font.
- A password-protected PDF can be edited, but its saved pages are images and
  the saved copy has no password.

Photos and screenshots:

- Printed and on-screen text is read well. Handwriting is not.
- Expect a few wrong characters, mostly accents, symbols and spacing in
  numbers. Check numbers and references before relying on them.
- Blurred, tilted or badly lit photos give poorer results. Text in languages
  other than English and French loses its special characters.

Drawings:

- Editing means adding to a drawing. Existing objects cannot be moved or changed.
- Drawings are saved as DXF, not DWG. CAD programs open DXF directly and can save it as DWG.
- Only model space is shown. Paper-space layouts are not.
- Text uses the phone's font, so line breaks and widths can differ slightly from AutoCAD.
- 3D solids, external references, and embedded images are not drawn.

## Development

```
npm install
npm run dev      # local server
npm run build    # production build into docs/, served by GitHub Pages
npm run icons    # regenerate the app icons (needs Playwright)
```

Built with Vite and TypeScript. PDFs are written with
[pdf-lib](https://pdf-lib.js.org/). DWG and DXF reading uses
[LibreDWG](https://www.gnu.org/software/libredwg/) through
[@mlightcad/libredwg-web](https://github.com/mlightcad/libredwg-web), PDFs use
[PDF.js](https://mozilla.github.io/pdf.js/), archives use
[zip.js](https://gildas-lormeau.github.io/zip.js/) and
[node-unrar-js](https://github.com/YuJianrong/node-unrar.js). Text in pictures
is read by [Tesseract](https://github.com/tesseract-ocr/tesseract) through
[tesseract.js](https://github.com/naptha/tesseract.js) (Apache-2.0), with its
English and French models shipped in the app.

## Design

The interface is styled after early-90s rave flyers ("acid graphics"): a dusk
sky over a perspective drafting grid, a lemon slice turning like a setting sun
with fruit bobbing around it (tap it for juice), acid lime on warm black, fat
display type and hard offset shadows. Everything is
CSS and inline SVG; motion is switched off when the phone asks for reduced
motion.

Typefaces, bundled for offline use under the SIL Open Font License: Unbounded,
Shrikhand, Space Grotesk, JetBrains Mono.

## License

GPL-3.0-or-later, because LibreDWG is GPL. The RAR extraction code is under the
unRAR license, which allows free use for extracting archives.
