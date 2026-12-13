# LimeCAD

A free, private iPhone web app that does two things:

1. **Opens ZIP and RAR archives** and shows what is inside, including PDFs.
2. **Opens DWG and DXF drawings**, and lets you measure, draw and annotate on them.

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

Built with Vite and TypeScript. DWG and DXF reading uses
[LibreDWG](https://www.gnu.org/software/libredwg/) through
[@mlightcad/libredwg-web](https://github.com/mlightcad/libredwg-web), PDFs use
[PDF.js](https://mozilla.github.io/pdf.js/), archives use
[zip.js](https://gildas-lormeau.github.io/zip.js/) and
[node-unrar-js](https://github.com/YuJianrong/node-unrar.js).

## Design

The interface is styled after early-90s rave flyers ("acid graphics"): a dusk
sky over a perspective drafting grid, an eye whose iris is a protractor, acid
lime on warm black, fat display type and hard offset shadows. Everything is
CSS and inline SVG; motion is switched off when the phone asks for reduced
motion.

Typefaces, bundled for offline use under the SIL Open Font License: Unbounded,
Shrikhand, Space Grotesk, JetBrains Mono.

## License

GPL-3.0-or-later, because LibreDWG is GPL. The RAR extraction code is under the
unRAR license, which allows free use for extracting archives.
