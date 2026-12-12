# How Snapture works inside

Notes for anyone reading or changing the code: where things live, how the windows are secured, and why the capture path is built the way it is. The measurements were taken on the developer's machine.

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
    qr.cjs           reading a QR code out of a selection (jsQR)
    inputwatch.cjs   clicks and keys while recording, via low-level hooks in a helper exe
    trim.cjs         the trimmer window's main-process side: payload, replacing the file;
                     its 'gif' mode makes a GIF beside a library video instead
    uploader.cjs     uploads, and ShareX .sxcu custom uploaders (encrypted at rest)
    updater.cjs      update checks against GitHub Releases
    logger.cjs       the log file, crash handlers and local crash dumps
    report.cjs       the in-app bug report: builds the log and sends it
src/
  main/              dashboard: history grid + settings
  region/            fullscreen region selector
  editor/            annotation editor (scene.js is the shape model + renderer)
  toast/             the capture confirmation card
  pin/               a capture floating on screen
  recorder/          the recording bar, which is also the recorder (extras.js: clicks, keys, webcam)
  trim/              the trimmer that can open when a recording stops
  codec/             the page codec.cjs hands WebP to; never shown
  report/            the bug report form
  shared/            theme, accent handling and inline icons
tests/               unit tests (npm test)
```


## Security

Every window runs with context isolation and without Node in
the page. All of them except the region overlay are also sandboxed. The
overlay's preload starts the capture helper itself, so a monitor's pixels go
from the helper straight into its canvas, and that needs Node. Imported
uploaders, which often hold an API key, are kept out of `settings.json` and
encrypted with your Windows account's key (DPAPI, through Electron's
`safeStorage`) in `uploaders.json`.

## Performance and design notes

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
- **Clicks, keys and the webcam are drawn into the frames**, after the screen,
  by the recording bar. They are never on the user's screen. A webcam or a
  fading ring changes the picture while the screen is still, so with any of
  them on, MP4 frames are drawn on a clock instead of only when the monitor
  sends one.
- Clicks and keys come from a third helper exe holding `WH_MOUSE_LL` and
  `WH_KEYBOARD_LL` hooks. It runs only while a recording that wants them is
  running, and exits when its stdin closes. Its events are drawn and dropped:
  nothing is logged. In *Shortcuts* mode a key is shown only with Ctrl, Alt or
  Win held, or when it is a command key (Esc, Enter, arrows, F-keys), so text
  being typed never appears. Windows does not pass input aimed at an elevated
  window to a hook in a normal one, so clicks in such a window are not shown.
- **Trimming without ffmpeg.** The recording is written to its final path
  first, so nothing is lost however the trimmer closes. A trimmed GIF is
  decoded frame by frame with `ImageDecoder` and fed back through the same
  encoder, which acknowledges each frame so the page cannot run ahead of it. A
  trimmed MP4 is the kept part played back into a canvas and recorded again with
  `MediaRecorder`, in real time. Either is written beside the file and renamed
  over it.
- **QR codes** are read by jsQR on the main process, only when `Q` is pressed.
  A small selection is also tried at two and three times the size, since a
  code drawn one pixel per module is too fine for jsQR to find.
- Scrolling capture moves the mouse to the middle of the selection to scroll
  it, and puts it back afterwards. The input helper is another scrap of C#,
  built on first use like the others.

## Releases

`main` holds stable versions (`1.0.0`) and `dev` holds betas (`1.1.0-beta.1`).
Pushing a tag that matches the version in `package.json` builds a release: a
stable tag goes to a draft to review and publish, and a beta tag is published
as a pre-release.

```bash
git tag v1.0.0
git push origin v1.0.0
```
