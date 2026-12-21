<p align="center">
  <img src="assets/icon.png" width="88" alt="Snapture">
</p>

<h1 align="center">Snapture</h1>

<p align="center">
  A fast screen capture and annotation tool for Windows, in the spirit of ShareX but without the bloat.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-111111?style=flat-square" alt="Windows 10 | 11">
  <img src="https://img.shields.io/badge/Electron-39-111111?style=flat-square" alt="Electron 39">
</p>

<p align="center">
  <img src="marketing/screenshots/01-library.png" alt="The Snapture library, with captures grouped by day">
</p>

Press `PrintScreen`, drag over what you want, and it's copied and saved before you let go. From there you can mark it up, hide anything private, record the area instead, or upload it and get a link. Snapture keeps every capture and can find one by the text that was on screen.

## Getting started

Download from the [latest release](https://github.com/Nvnx/Snapture/releases/latest). You need Windows 10 or 11.

- **`Snapture-Setup.exe`** installs it for your account, no admin rights needed, and keeps itself up to date. Remove it from **Settings > Apps**.
- **`Snapture-Portable.exe`** runs from any folder and tells you when there's an update.

> **SmartScreen warning?** The builds aren't code-signed yet. Click **More info**, then **Run anyway**.
>
> **`PrintScreen` opens the Snipping Tool?** Turn off **Use the Print screen key to open screen capture** in Windows settings. Snapture's Hotkeys page links to it.

## Capturing

| Capture | Hotkey |
| --- | --- |
| A region | `PrintScreen` |
| The whole screen | `Ctrl+PrintScreen` |
| The active window | `Alt+PrintScreen` |
| The last region again | `Ctrl+Shift+PrintScreen` |

Every monitor at once, scrolling and timed captures are in the tray menu, and every hotkey can be changed in Settings.

While picking a region, hover over a window and click to take just that window. Once it's drawn:

| Key | Does |
| --- | --- |
| `Enter` | Copy and save |
| `E` | Open in the editor |
| `T` | Copy the text in it |
| `Q` | Read a QR code |
| `F` | Float it on top of everything |
| `R` | Record the area as MP4 or GIF |
| `S` | Scrolling capture |
| `C` | Copy the colour under the cursor |
| `Esc` | Cancel |

A small card in the corner confirms each capture. Click it to open the folder, drag it into a chat, or press **Edit**.

## Editing

<p align="center">
  <img src="marketing/screenshots/03-editor.png" alt="The editor, with its toolbar along the top">
</p>

Boxes, arrows, lines, pen, highlighter, text, numbered steps, blur, pixelate, spotlight and crop, all still editable after you draw them. **Backdrop** puts the capture on a background with padding, rounded corners and a shadow.

**Hide secrets** (`H`) covers emails, phone numbers, IP addresses, card numbers, API keys and passwords with solid bars. Turn it on in Settings to check every capture automatically.

## Recording

Press `R` on a selection to record it. A small bar shows the time, with pause, trim and stop. Recordings can show your clicks, your keys and your webcam. Right-click a video in the library to turn it into a GIF.

## Uploading

Turn on **Upload it** in Settings to upload each capture and copy its link, or upload one from the library. Catbox (permanent) and Litterbox (three days) need no account, and ShareX custom uploaders (`.sxcu`) can be imported. Anyone with the link can open an upload.

## The library

Every capture is kept, grouped by day. Search (`Ctrl+F`) finds captures by any word that was on screen. Pin a capture to keep it forever. Deleted captures go to the Recycle Bin.

<p align="center">
  <img src="marketing/screenshots/02-search-by-text.png" alt="Searching captures by their text">
</p>

**Report a bug** is in Settings > General and the tray's Help menu. Settings and captures are kept in `%APPDATA%\Snapture`.

## Building it yourself

Needs [Node.js](https://nodejs.org) 22. Run `npm install`, then `npm run dev` to start it or `npm run dist` to build the setup and portable exe. `npm test` runs the tests. More detail is in [docs/internals.md](docs/internals.md).

## License

[MIT](LICENSE). QR codes are read with [jsQR](https://github.com/cozmo/jsQR) (Apache-2.0).
