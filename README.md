# NanoCapture

A ShareX-style screen capture and annotation tool for Windows, without the bloat.
Electron shell, vanilla JS renderers, no UI framework — the whole front end is
about 50 KB of JavaScript.

## What it does

**Capture**

| Action | Default hotkey |
| --- | --- |
| Capture region | `PrintScreen` |
| Capture entire screen | `Ctrl+PrintScreen` |
| Capture active window | `Alt+PrintScreen` |
| Capture last region again | `Ctrl+Shift+PrintScreen` |

The region selector freezes every monitor into one overlay and gives you the
things ShareX gives you:

- dimmed backdrop with a live selection cut out, plus rule-of-thirds guides
- pixel magnifier sampling the screenshot at true device resolution
- crosshair guides and a position / size / colour readout that follows the cursor
- **window detection** — hover any window to highlight it, click to grab it
- selection that spans multiple monitors, stitched back together at native resolution
- the selection is **adjustable before you commit**: drag the handles, drag the middle
  to move it, nudge with the arrow keys. (Prefer ShareX's instant grab? Turn on
  *Capture as soon as the mouse is released* in Settings.)
- two buttons then sit under the selection: **✓ capture** (`Enter`) sends it straight
  to the clipboard and disk, and **✎ edit** (`E`) does the same but also opens the
  annotation editor. There is no close button — **right-click anywhere cancels**
  (mid-drag it just drops the rectangle you were pulling).
- `Shift` square selection, `Ctrl+A` to take the whole monitor, `C` to copy the colour
  under the cursor as hex, `Esc` also cancels

**Annotate** — press **✎ edit** on the overlay (or turn on *Always open the
annotation editor* in Settings):

| Tool | Key | Tool | Key |
| --- | --- | --- | --- |
| Select / move | `1` | Step counter | `9` |
| Rectangle | `2` | Blur | `B` |
| Ellipse | `3` | Pixelate | `P` |
| Arrow | `4` | Spotlight | `L` |
| Line | `5` | Crop | `R` |
| Freehand pen | `6` | | |
| Highlighter | `7` | | |
| Text | `8` | | |

Every shape stays editable: click to select, drag to move, handles to resize,
double-click text to retype. Colour, fill, stroke width, corner radius, opacity,
font size and drop shadow are all live. Blur and pixelate sample whatever is
underneath them, annotations included. Full undo/redo (`Ctrl+Z` / `Ctrl+Y`),
`Ctrl+D` duplicate, `Delete` to remove, arrows to nudge, `Ctrl+scroll` to zoom.

Finish with **Copy** (`Ctrl+C`), **Save as** (`Ctrl+Shift+S`), **Print**, or
**Done** (`Ctrl+S`) which runs the after-capture pipeline.

The window wraps tightly around the picture: everything lives in one floating
dock centred at the top, and the window opens at the image's own size with its
aspect ratio locked and its maximum size pinned, so it can never be dragged out
to leave empty space around the image. The dock wraps onto extra rows rather
than forcing a narrow capture into a wider window.

**After capture** — every shot is committed the instant it is taken: copied to
the clipboard, written to disk and added to the library. The editor is not part
of that path; it opens only when asked for, and closing it never loses a capture.
Finishing in the editor rewrites that same file and library entry instead of
piling up duplicates. Files are named with a pattern (`%Y-%M-%D_%h-%m-%s`,
`%width`, `%height`, `%rn`, `%un`, …).

**Confirmation** — every capture answers back with a small card in the corner
saying what actually happened ("Copied to clipboard - saved as ….png"), plus a
short chime. Clicking the card reveals the file in Explorer. Both the card and
the sound can be turned off in Settings. This is drawn by the app rather than
handed to Windows: native toasts are silently dropped for apps without an
installed Start Menu shortcut, so they cannot be relied on.

**Accent colour** — the UI follows the accent colour chosen in Windows
personalisation and re-reads it when it changes. Very dark or very pale accents
are nudged into a legible range, and the text drawn on top of them flips between
light and dark to stay readable. Settings can override it with a fixed colour.

**Library** — the Captures tab keeps every shot with its thumbnail: copy it
again, reopen it in the editor (edits go straight back into the same file),
reveal it in Explorer, or delete it.

**Everything else** — tray icon with the full capture menu, rebindable hotkeys,
close-to-tray, start with Windows.

## Running it

```bash
npm install
```

```bash
npm run dev
```

`npm run dev` starts Vite and Electron together with live reload.

## Building the installer

Natively on Windows:

```bash
npm run dist
```

The NSIS installer lands in `dist_electron/`.

### Reproducible build in Docker

The app itself cannot run in a container — it needs the real Windows desktop for
screen pixels, global hotkeys, the clipboard and the tray. The container is the
*build environment*: a pinned Node + electron-builder + Wine toolchain that
produces the Windows installer from a Linux host or CI runner.

```bash
docker compose run --rm build
```

`dist/` and `dist_electron/` are written back to the working tree. Container
dependencies live in a named volume, so the Linux `node_modules` never clobbers
the Windows-native one used by `npm run dev`. For a shell inside the toolchain:

```bash
docker compose run --rm shell
```

## Layout

```
electron/
  main.cjs           app lifecycle, tray, hotkeys, IPC
  preload.cjs        the contextBridge surface (window.nano)
  lib/
    capture.cjs      desktopCapturer, multi-monitor grabs, native-res cropping
    winapi.cjs       window rectangles via PowerShell + user32/dwmapi
    flow.cjs         capture orchestration and the after-capture pipeline
    tasks.cjs        filename patterns, saving, clipboard, notifications
    windows.cjs      window factory (main / region overlay / editor)
    settings.cjs     JSON settings in userData (versioned, migrates on load)
    history.cjs      capture history
    theme.cjs        Windows accent colour, watched for changes
    toast.cjs        the confirmation card window
src/
  main/              dashboard: history grid + settings
  region/            fullscreen region selector
  editor/            annotation editor (scene.js is the shape model + renderer)
  toast/             the capture confirmation card
  shared/            theme, accent handling and inline icons
```

## Notes

- **`PrintScreen` may refuse to bind.** Windows can reserve the bare key for the
  built-in Snipping Tool. When that happens the Settings tab says so and offers a
  button straight to *Settings → Accessibility → Keyboard*, where *"Use the Print
  screen key to open screen capture"* has to be turned off.
- Window detection shells out to PowerShell, which costs about half a second.
  That never blocks the overlay: the previous list is used immediately and the
  fresh one is pushed in when it arrives.
- The overlay window is built once at launch and kept hidden between captures,
  and screenshots cross to the renderer as raw pixels rather than PNG data URLs.
  Both exist purely so the region selector appears instantly.
- The overlay never repaints the screenshot. It goes into one canvas per monitor
  at that monitor's native resolution and is left alone; the dim is four solid
  bands, and the selection frame, crosshair and readout are separate layers moved
  with transforms. Dragging therefore costs a fixed ~0.3 ms per frame no matter
  how large the desktop is, instead of re-blitting every pixel on screen.
- Video and GIF recording are deliberately out of scope; that is where ShareX's
  bulk (and its ffmpeg dependency) lives.
