# Snapture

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
| Record screen (press again to stop) | `Shift+PrintScreen` |
| Scrolling capture | not set |
| Timed capture | not set |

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

The tools live in one toolbar that hangs from the top edge like a notch, with
the picture centred below it. The window opens at the picture's own size (shrunk
to fit the screen if it has to be) with a little breathing room round it. The
notch never wraps, so it is the same shape for every capture, and its width is
the window's minimum: a small or oddly shaped capture gets a window as wide as
the toolbar, with the picture in the middle. After that the window resizes
freely and can be maximised; the picture is fitted to whatever room it has.

**After capture** — every shot is committed the instant it is taken: copied to
the clipboard, written to disk and added to the library. The editor is not part
of that path; it opens only when asked for, and closing it never loses a capture.
Finishing in the editor rewrites that same file and library entry instead of
piling up duplicates. Files are named with a pattern (`%Y-%M-%D_%h-%m-%s`,
`%width`, `%height`, `%rn`, `%un`, …) and saved as PNG, JPEG or WebP.

**Finishing a selection** — the overlay's toolbar has three buttons. **Extract**
(`T`) reads the words in the selection with the OCR engine built into Windows
and copies those instead of the picture. **Done** (`Enter`) runs the pipeline
above, which copies and saves by default. **Edit** (`E`) goes straight into the
editor. The keys still do more: `Ctrl+C` puts the picture on the clipboard and
nothing else, and **Float** (`F`), **Scroll** (`S`) and **Record** (`R`) are
below. Opened from the record or scrolling hotkey, the overlay adds a button for
that action and makes it the one `Enter` takes.

**Float on screen** — `F` on the overlay freezes the selection in place, on top
of everything, exactly where it was taken (ShareX calls this "pin to screen").
Drag it anywhere, scroll to zoom around the cursor, `Ctrl+scroll` to fade it,
double-click or `Esc` to let it go. Right-click for copy, save, edit and opacity.
Nothing is saved; it is a reference to keep in view while you work. Any capture
in the library, or the picture in the editor, can be floated too.

**Recording, with nothing to install** — `R` on the overlay records the
selection as **MP4** (H.264) or **GIF**. There is no ffmpeg. MP4 is
Chromium's own `MediaRecorder` working on the capture stream the overlay already
knows how to open. GIF is encoded by the app on a worker thread, as the frames
arrive:
- each frame is cut down to the rectangle that changed, and unchanged pixels
  inside it are transparent
- a frame that changed nothing is not written; the one before stays up longer
- frames with 256 colours or fewer keep their colours exactly, and the rest go
  through median cut

A small bar shows the time, with pause, stop and discard. Pressing the hotkey
again also stops, and so does clicking the tray icon. The bar and the dashed
outline round the area are kept out of the recording, even where they overlap
it. When it stops, the file is saved, added to the library and put on the
clipboard **as a file**, so it pastes into a chat as an attachment.

**Scrolling capture** — `S` on the overlay scrolls the window under the
selection with the mouse wheel. It grabs a frame after each step and stitches
them into one tall picture by matching rows between frames. A sticky header or
footer is recognised as fixed and appears once, and the scrollbar is left out of
the matching. It stops at the bottom of the page, or when you press `Esc`.

**Timed capture** — counts down on the confirmation card (3 seconds by default,
1-15 in Settings), then captures a region, the screen or the active window.
Clicking the card cancels it. The card itself never shows up in a capture.

**Hide secrets** — the OCR engine already knows where every word is, so
Snapture can find what should not leave your machine and cover it with a solid
bar. It finds:
- email addresses and phone numbers
- IP addresses (not loopback)
- card numbers that pass the Luhn check
- API keys and tokens from OpenAI, Anthropic, Stripe, GitHub, AWS, Slack,
  Google, GitLab and npm
- JWTs, and any long random-looking token (git commit ids are left alone)
- whatever follows `password:`, `secret=`, `api key:` and similar labels

Press **H** (the shield) in the editor and the bars arrive as ordinary
rectangles you can move, delete or undo in one go. Or turn on *Hide secrets* in
Settings → After capture, and every capture is checked before it reaches the
clipboard or the disk, which takes about a second. The bars are solid on
purpose: pixelated or blurred text can often be reconstructed.

**Backdrop** — `F` (the frame) in the editor puts the capture on a background:
pick a gradient, a dark fill or transparent, and set the padding, the corner
rounding and the drop shadow. You see it live while editing; it is only painted
into the picture on export. The last choice is remembered for next time.

**Upload and share links** — pick a destination in Settings → Upload and turn
on *Upload it* under After capture. Every capture is then uploaded and its link
put on the clipboard. Any capture in the library can also be uploaded from its
right-click menu, which keeps the link and offers *Copy link* afterwards.
[Catbox](https://catbox.moe) (kept for good) and Litterbox (three days) work
without an account. You can also **import ShareX custom uploaders (`.sxcu`)**,
so an existing ShareX setup works unchanged:
- multipart, binary, form and JSON bodies
- query parameters and headers
- `{json:…}`, `{regex:…}`, `{header:…}`, `{response}`, `{filename}` and
  `{random:…}`
- the older `$json:…$` syntax
- deletion URLs and custom error messages

**Confirmation** — every capture answers back with a small card in the corner
saying what actually happened ("Copied to clipboard - saved as ….png"), plus a
short chime. The card stays for five seconds, longer while the pointer is on it,
and carries an **Edit** button for the capture that turned out to need an arrow
on it after all. Clicking the card itself reveals the file in Explorer, and
**dragging its picture drags the file**: straight onto a chat, an upload box or
a folder, without a paste in between. Both the card and
the sound can be turned off in Settings. This is drawn by the app rather than
handed to Windows: native toasts are silently dropped for apps without an
installed Start Menu shortcut, so they cannot be relied on.

**Accent colour** — the UI follows the accent colour chosen in Windows
personalisation and re-reads it when it changes. Very dark or very pale accents
are nudged into a legible range, and the text drawn on top of them flips between
light and dark to stay readable. Settings can override it with a fixed colour.

**Library** — the Captures page keeps every shot with its thumbnail, grouped by
day. Pointing at one brings up **pin** at its top left - a pinned capture is
never dropped by the history limit - and **copy** and **edit** at its top right
(edits go straight back into the same file). **Right-click** for the rest: show
it in its folder, or delete it. Deleting asks first and sends the file to the
Recycle Bin. A capture can also be dragged out of the window as a file. **All / Today / Yesterday** narrows the page to a day.

**Search** — the library can be searched by what was on screen. Every capture
has its text read in the background by the same Windows OCR engine as the
overlay's Extract button, a moment after it is taken and several captures to a
run; captures from before this was added are caught up on when the window is
opened. Type in the search box (`Ctrl+F`) and each result shows the words that
matched. File names are searched too. *Make captures searchable* in Settings
turns the reading off.

**The window** — one **New capture** button with the other kinds of capture
behind its arrow, the library, and a single Settings entry whose groups are tabs
across the top of the page.

**Everything else** — tray icon with the full capture menu (it leads with *Stop
recording* while one runs), rebindable hotkeys, close-to-tray, start with Windows.

## Download

Grab the latest build from the
[Releases page](https://github.com/Nvnx/Snapture/releases). Releases marked
*Pre-release* are betas: newer, less tested, and never installed by the updater.
There are two files:

- **`Snapture-Setup.exe`**: the installer. It installs Snapture for your account
  (no admin rights needed) with a Start Menu entry, and you can remove it from
  **Settings > Apps**. It updates itself: new
  versions download in the background and install when Snapture quits (or
  straight away, from the prompt or *Restart to install* in the tray menu).
- **`Snapture-Portable.exe`**: one exe, nothing to install. Run it
  from anywhere. It cannot update itself, so it tells you when a new version is
  out and links to the download.

The builds are not code-signed yet, so Windows SmartScreen will say it does not
recognise the app the first time. Click *More info*, then *Run anyway*. If you
would rather not trust a binary, build it yourself from this source (below).

Settings > General > *Check for updates automatically* turns the update check
off. *Check for updates* in the tray's Help menu runs one by hand.

### Reporting a problem

Snapture keeps a log at `%APPDATA%\Snapture\logs\main.log`, plus crash dumps in
`logs\crashes` if it ever crashes outright. Nothing leaves your PC unless you send
a report.

*Report a bug* (Settings > General, or the tray's Help menu) opens a small form.
No account is needed. **Send report** sends a log, and a note and an email address
for a reply are optional. The log holds the Snapture and Windows versions, your
displays and the end of `main.log`, with your user folder, user name and PC name
replaced by placeholders. It goes to `https://nvnx.dev/api/bug-report`; set
`SNAPTURE_BUG_API` to send it somewhere else, for example a local test server.
Crash dumps are not sent: *Open log folder* shows where they are.

## Running it from source

```bash
npm install
```

```bash
npm run dev
```

`npm run dev` starts Vite and Electron together with live reload.

```bash
npm test
```

runs the unit tests (Node's built-in test runner, no extra dependencies):
filename patterns, the ShareX uploader templates and the encrypted uploader
store, secret detection, and scrolling-capture stitching. CI runs them and a
packaged build on every push.

## Building the installer

Natively on Windows:

```bash
npm run dist
```

The NSIS installer and the portable exe land in `dist_electron/`.

### Publishing a release

The two branches carry different versions:

- **`main`** is stable. Its `version` in `package.json` has no suffix, e.g. `1.0.0`.
- **`dev`** is the beta. Its version keeps a `-beta.N` suffix, e.g. `1.1.0-beta.1`.

When `dev` is merged into `main`, set the version on `main` back to the plain
number before tagging. To release, commit the version, then push a tag that
matches it from that branch:

```bash
git tag v1.0.0            # on main: a stable release
git push origin v1.0.0
```

The *Release* workflow builds both exes and uploads them, with the `latest.yml`
the updater reads, to a GitHub release. A stable version goes to a **draft**:
publish it to ship it. A `-beta` version is published straight away as a
**pre-release**, for testers to download by hand.

Updates only ever come from stable releases on `main`. Every build, beta
included, checks GitHub's latest release, which skips pre-releases, so no
installed copy moves to a beta by itself. A beta install updates once a stable
version newer than it is out (`1.1.0` is newer than `1.1.0-beta.N`), and is never
downgraded to an older stable one.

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
  preload.cjs        the contextBridge surface (window.snapture)
  icon.png           app icon, generated from logo.png in the repo root
  tray-on-*.png      tray glyphs for light and dark taskbars, 16/24/32px
  lib/
    capture.cjs      desktopCapturer, multi-monitor grabs, native-res cropping
    winapi.cjs       window rectangles via user32/dwmapi (self-built helper exe)
    sources.cjs      capture source ids per monitor, looked up once and cached
    png.cjs          PNG encoding on a worker thread (png-worker.cjs)
    codec.cjs        WebP encoding and decoding, in a hidden page
    ocr.cjs          text out of a capture, via Windows.Media.Ocr
    indexer.cjs      reads every capture's text in the background, for search
    flow.cjs         capture orchestration and the after-capture pipeline
    tasks.cjs        filename patterns, saving, clipboard, notifications
    windows.cjs      window factory (main / region overlay / editor)
    settings.cjs     JSON settings in userData (versioned, migrates on load)
    history.cjs      capture history
    theme.cjs        Windows accent colour, watched for changes
    toast.cjs        the confirmation card window
    pin.cjs          captures floating on screen
    recorder.cjs     screen recording: the control bar, the outline, saving
    gif-worker.cjs   the GIF encoder, on a worker thread
    scroll.cjs       scrolling capture: the wheel helper and the stitcher
    redact.cjs       finding secrets in a capture and covering them
    uploader.cjs     uploads, and ShareX .sxcu custom uploaders (encrypted at rest)
    updater.cjs      update checks against GitHub Releases
    logger.cjs       the log file, crash handlers and local crash dumps
src/
  main/              dashboard: history grid + settings
  region/            fullscreen region selector
  editor/            annotation editor (scene.js is the shape model + renderer)
  toast/             the capture confirmation card
  pin/               a capture floating on screen
  recorder/          the recording bar, which is also the recorder
  codec/             the page codec.cjs hands WebP to; never shown
  shared/            theme, accent handling and inline icons
tests/               unit tests (npm test)
```

## Notes

- **Security.** Every window runs with context isolation and without Node in
  the page. All of them except the region overlay are also sandboxed. The
  overlay's preload starts the capture helper itself, so a monitor's pixels go
  from the helper straight into its canvas, and that needs Node. Imported
  uploaders, which often hold an API key, are kept out of `settings.json` and
  encrypted with your Windows account's key (DPAPI, through Electron's
  `safeStorage`) in `uploaders.json`.

- **`PrintScreen` may refuse to bind.** Windows can reserve the bare key for the
  built-in Snipping Tool. When that happens the Settings tab says so and offers a
  button straight to *Settings → Accessibility → Keyboard*, where *"Use the Print
  screen key to open screen capture"* has to be turned off.
- Window detection runs a tiny helper exe, about 40ms a call. There are no
  native modules: the helper is a scrap of C# that Windows' own compiler builds
  into `%APPDATA%\snapture\bin` the first time the app runs. Until it exists,
  or if policy will not let it run, PowerShell does the same job in about half a
  second. Either way the overlay never waits: the previous list is used
  immediately and the fresh one is pushed in when it arrives.
- **Nothing is kept running that is not needed.** In the tray the app is the
  browser process, the GPU process and the hidden overlay - measured at 4
  processes and ~310MB of working set, against 6 and ~470MB when the main window
  and the confirmation card were kept alive hidden. The main window is built
  when opened and destroyed when closed; the card is built when a capture starts
  and dropped a minute after the last one.
- The PNG for the file on disk is encoded on a worker thread. `toPNG` is
  synchronous and held the main process for ~120ms on a 2560x1440 capture; the
  clipboard and the confirmation never waited on it, but the next hotkey did.
  The filter for each row is chosen by counting rather than by trying them all,
  which takes a monitor from ~215ms to ~65ms for files within 1.4% of the size,
  and the thread is kept for a run of captures, since starting one costs ~90ms.
- History and settings are written beside the old file and renamed over it. On
  this machine overwriting the 2.4MB history in place held the main process for
  ~155ms on every capture; this takes ~5ms off the main thread, and a crash part
  way through can no longer leave a truncated library.
- The overlay waits off every monitor rather than hidden, already composited at
  the size of the desktop, and is moved into place once the frozen picture has
  been presented. One capture is rehearsed out of sight at startup. Measured to
  the first presented frame, the first capture after launch went from ~430ms to
  170-270ms, and one after idling from 90-200ms to ~70ms, or ~26ms on warm
  streams. Timing stops at a presented frame, not at the renderer saying it is
  ready: on a window that has to be woken, those were 270ms apart.
- The confirmation goes out before the clipboard is written, which is the one
  slow step left on the main process: Electron's `clipboard.writeImage`, ~50ms.
- **The first capture is as quick as the tenth.** A small helper process, started
  with the app, copies the screen with a GDI `BitBlt` - what ShareX does - and
  pipes the pixels straight into the overlay: 60-90ms from hotkey to overlay on a
  three-monitor setup, where opening a screen-capture stream cold took 440-640ms
  for the first capture after launch. `desktopCapturer.getSources` was measured
  at 380-730ms there - and still ~300ms asking for no thumbnail at all, so the
  cost is opening the capturers, not copying pixels. The helper is compiled on
  first run by the C# compiler Windows already ships, sits idle at 0% CPU, and
  takes full screen, active window and last region directly, in 50-80ms.
- **No screen-capture streams are held open between captures.** Keeping them
  warm saved a few milliseconds on the next capture, but every open and close
  left the app ~210MB heavier and leaked capture threads (282 in the main
  process after an hour). With the helper running, every capture goes through
  it, cold, in 40-50ms, and the app drops back to its launch footprint
  afterwards. Only a machine that will not build or run the helper falls back
  to streams, and *Stay ready between captures* in Settings then keeps them
  open for 30 seconds.
- **The capture is of the moment the key went down.** If the overlay has not
  started freezing the monitors within 40ms of the hotkey, or is not on screen
  within 250ms, the main process takes its own picture there and then, and the
  overlay uses it in place of its own, later one. Captures where that happened
  are noted in `%APPDATA%\snapture\capture-timing.log`.
- The overlay window is built once at launch and kept hidden between captures,
  with background throttling disabled so its streams keep running while hidden.
- **The overlay no longer sleeps waiting for the desktop to repaint.** Hiding our
  own windows before a shot used to be followed by a flat 120ms sleep. Now the
  overlay watches the streams for the monitors those windows were on and carries
  on the moment two new frames land - roughly 30ms - with the old sleep left only
  as a timeout. Trigger a capture with the app in the tray and there is nothing
  to hide, so the wait is zero. Measured end to end under a software rasteriser,
  overlay-on-screen went from 231ms to 51ms.
  - The capture streams' video elements are deliberately kept out of the
    document. A detached video still reports frames through
    `requestVideoFrameCallback` within ~25ms; a composited one can stall until
    the timeout, because the overlay window is hidden and nothing is drawing it.
- Full screen, active window and last region are served out of the overlay's
  streams too, without the overlay ever showing: one monitor is frozen and the
  pixels handed straight back. Measured on three monitors, a full-screen capture
  is ~110ms end to end with warm streams and ~500ms cold; last region is ~20ms.
  Last region and active window are stitched from every monitor they touch.
  If the overlay cannot answer, they fall back to opening a capturer per shot
  through `desktopCapturer`, which is what they always used to do.
- **WebP goes through a hidden page.** Electron's `nativeImage` reads and
  writes PNG and JPEG only, but Chromium does both for WebP, so the pixels are
  handed to a page that is never shown and the bytes come back: ~300ms for a
  1600x1000 capture including starting the page, none of it on the main
  process. The page is built when first needed and dropped after 30 idle
  seconds; saving PNG or JPEG never starts it. If it cannot encode, the capture
  is written as a PNG instead rather than lost.
- **Lossless WebP is not the small option here.** Quality 100 is lossless, but
  Chromium's lossless encoder is a quick one: on the four captures in
  `example/` it came out 1.1 to 3.6 times the size of the PNG. At the default of
  90 the same captures are 37% to 66% of the PNG.
- Captures cross between renderer and main as raw BGRA pixels rather than PNG
  or base64 data URLs, so the clipboard has the picture without a decode and the
  one encode still needed happens on the way to disk. The overlay is dismissed
  before any of it, so the selection disappears on the click.
- If the overlay renderer ever does die, the capture in flight is abandoned and
  the window is rebuilt warm, up to three times a minute; past that it is left
  down and captures fall back to opening a capturer per shot. Nothing is left
  waiting on a window that will never load.
- The overlay never repaints the screenshot. It goes into one canvas per monitor
  at that monitor's native resolution and is left alone; the dim is four solid
  bands, and the selection frame, crosshair and readout are separate layers moved
  with transforms. Dragging therefore costs a fixed ~0.3 ms per frame no matter
  how large the desktop is, instead of re-blitting every pixel on screen.
- **Recording without ffmpeg.** ShareX downloads ffmpeg the first time you
  record. Snapture records through Chromium, which Electron already ships, so
  there is nothing extra to download. In a test recording of a 480x270 area
  for two seconds, the MP4 came out at 4.8KB and the GIF at 14KB on a mostly
  still screen. The GIF encoder writes only the rectangle that changed in each
  frame, and drops frames that changed nothing.
- A recording covers one monitor: an area that crosses onto a second one is
  cut where the first ends.
- Scrolling capture moves the mouse to the middle of the selection to scroll
  it, and puts it back afterwards. The input helper is another scrap of C#,
  built on first use like the others.
