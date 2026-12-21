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

Taking a screenshot to share usually means the Snipping Tool, then Paint to add an arrow, then a hunt through Downloads a week later when you need it again. Snapture does all of it in one place: press `PrintScreen`, drag over what you want, and it's on your clipboard and saved to disk before you've let go of the mouse.

From there you can mark it up, hide anything private, record the area instead, or upload it and get a link. Snapture remembers every capture and can find one by the text that was on screen.

## Getting started

You need Windows 10 or 11. There's nothing to configure.

The easiest way is to download **`Snapture-Setup.exe`** from the [latest release](https://github.com/Nvnx/Snapture/releases/latest) and run it. It installs Snapture for your account (no admin rights needed) with a Start Menu entry and an option to start it when you sign in. It keeps itself up to date, and you can remove it from **Settings > Apps**.

**Portable version:** download **`Snapture-Portable.exe`** instead if you don't want anything installed. Run it from any folder. Your settings and library still go in `%APPDATA%\Snapture`, the same place as the installed version. It can't update itself, so it tells you when a new version is out.

To build it from source instead, see [Building it yourself](#building-it-yourself).

> **Windows SmartScreen says it doesn't recognise the app?** The builds aren't code-signed yet. Click **More info**, then **Run anyway**. If you'd rather not trust a download, [build it yourself](#building-it-yourself).

Snapture lives in the tray. Press `PrintScreen` to take your first capture.

> **`PrintScreen` opens the Snipping Tool instead?** Windows can keep that key for itself. Snapture's Hotkeys settings will say so, with a button to the Windows setting to turn off (**Use the Print screen key to open screen capture**).

## Capturing

| Capture | Default hotkey |
| --- | --- |
| A region | `PrintScreen` |
| The whole screen | `Ctrl+PrintScreen` |
| Every monitor in one picture | not set |
| The active window | `Alt+PrintScreen` |
| The last region again | `Ctrl+Shift+PrintScreen` |
| A scrolling capture | not set |
| A timed capture | not set |

Every hotkey can be changed in Settings. All of them are also in the tray menu, and behind the arrow on the **New capture** button.

**Picking a region.** The screen freezes and you drag out a rectangle. Hover over a window to highlight it and click to take just that window. A magnifier and a size readout follow the cursor, and a selection can span several monitors. Once it's drawn, drag the handles or the arrow keys to adjust it.

| Key | What it does |
| --- | --- |
| `Enter` | Done: copy and save it |
| `E` | Open it in the editor |
| `T` | Copy the text in it instead of the picture |
| `Q` | Read the QR code in it and copy its link or text |
| `F` | Float it on top of everything |
| `R` | Record the area |
| `S` | Scrolling capture |
| `Ctrl+C` | Copy the picture only, without saving |
| `C` | Copy the colour under the cursor as hex |
| `Shift` while dragging | Make it square |
| `Ctrl+A` | Take the whole monitor |
| Right-click or `Esc` | Cancel |

If you'd rather it capture the moment you let go of the mouse, turn on **Capture on release** in Settings > Capture > Selecting.

**After every capture** a small card in the corner says what happened, for example "Copied to clipboard - saved as ….png". Click it to show the file in Explorer, drag its picture straight into a chat or a folder, or press **Edit** to add an arrow after all.

![The confirmation card after a capture](marketing/screenshots/13-card-saved.png)

## Editing

Press `E` on a selection, **Edit** on the card, or the pencil on any capture in the library.

![The editor, with its toolbar along the top](marketing/screenshots/03-editor.png)

| Tool | Key | Tool | Key |
| --- | --- | --- | --- |
| Select and move | `1` | Step counter | `9` |
| Rectangle | `2` | Blur | `B` |
| Ellipse | `3` | Pixelate | `P` |
| Arrow | `4` | Spotlight | `L` |
| Line | `5` | Crop | `R` |
| Pen | `6` | Hide secrets | `H` |
| Highlighter | `7` | Backdrop | `F` |
| Text | `8` | | |

Everything you draw stays editable: click it to move, resize or restyle it, and double-click text to retype it. `Ctrl+Z` and `Ctrl+Y` undo and redo, and `Ctrl+scroll` zooms.

When you're done, **Done** (`Ctrl+S`) saves over the same file, **Copy** (`Ctrl+C`) copies it, and **Save as** (`Ctrl+Shift+S`) saves a copy somewhere else. You can also print it.

**Backdrop** puts the capture on a gradient or solid background, with padding, rounded corners and a shadow.

![A capture on a backdrop](marketing/screenshots/04-editor-backdrop.png)

## Hiding secrets

Snapture reads the text in a capture and covers anything that shouldn't leave your machine with a solid bar:

- email addresses and phone numbers
- IP addresses
- card numbers
- API keys and tokens (OpenAI, Anthropic, Stripe, GitHub, AWS, Slack, Google, GitLab, npm and more)
- whatever follows a label like `password:` or `api key:`

Press `H` in the editor to add the bars, which you can then move or delete. Or turn on **Hide secrets** in Settings > Capture > After capture to check every capture before it's copied or saved. That takes about a second. The bars are solid on purpose: blurred or pixelated text can often be read back.

## More ways to capture

**Float on screen.** `F` keeps the selection on top of everything, exactly where it was, as a reference while you work. Drag it around, scroll to zoom, `Ctrl+scroll` to fade it, and double-click or `Esc` to close it. Right-click it to copy, save or edit it. Nothing is saved unless you ask.

**Read a QR code.** `Q` reads the QR code in the selection and copies what it says. A link is only copied, never opened. Nothing is saved.

**Record.** Select an area as for a screenshot, then click **Record** or press `R`. It records as an MP4 or a GIF, whichever is chosen in Settings > Capture > Recording, with nothing extra to install. A small bar shows the time, with pause, trim, stop and discard buttons. Clicking the tray icon also stops it. The file is saved and copied to the clipboard as a file, so it pastes into a chat as an attachment. A recording covers one monitor.

**Trim or crop a recording.** The scissors on the recording bar stop it and open the trimmer, or turn on **Trim or crop before saving** in Settings > Capture > Recording to have it open every time. Drag the two handles, or press `I` and `O` at the playhead, then **Save trimmed**. To crop, click **Crop** or press `C`, draw a box over the picture, adjust it by its handles, then **Save changes**. **Save whole** and closing the window keep everything. A GIF is quick to save; an MP4 is played through once, so it takes as long as the part you keep.

**Make a GIF from a video.** Right-click an MP4 in the library and choose **Make a GIF**. Keep all of it, or drag the handles to the part you want and crop it if you like, then **Make GIF**. The video plays through once, and the GIF is saved next to it at the GIF frame rate and size limit, and added to the library. The video is left as it is.

**Clicks, keys and webcam.** Settings > Capture > Recording can draw a ring wherever you click, show the keys you press, and put your webcam in a round bubble in a corner. They go into the recording only, not on your screen. Keys can show shortcuts only, which never shows what you type, or every key, which would also show a password typed while recording. Clicks and keys use another small helper, built the first time you need it, that watches input only while such a recording runs.

**Scrolling capture.** `S` scrolls the window under the selection and stitches the page into one tall picture. A sticky header or footer appears only once. It stops at the bottom of the page, or when you press `Esc`.

**Timed capture.** Counts down from 3 seconds (1 to 15 in Settings > Capture > Selecting), then captures a region, the screen, every monitor or the active window. Click the countdown to cancel it.

## Uploading

Turn on **Upload it** in Settings > Capture > After capture and pick a destination just below it. Each capture is then uploaded and its link copied. You can also upload any capture from its right-click menu in the library.

| Destination | Account | Kept for |
| --- | --- | --- |
| [Catbox](https://catbox.moe) | Not needed | Permanently |
| Litterbox | Not needed | Three days |
| Your own ShareX custom uploader (`.sxcu`) | Whatever it needs | Whatever it does |

Anyone with an upload's link can open it, so don't upload anything private to Catbox or Litterbox.

Coming from ShareX? **Import** your `.sxcu` files in Settings > Capture > After capture, under Uploading, and they work as before. Their keys are stored encrypted with your Windows account.

## The library

The Captures page keeps every capture, grouped by day. Hover over one to copy, edit or pin it. Pinned captures are never removed by the history limit. Right-click for the rest: upload, copy the link, show in folder or delete. Deleted captures go to the Recycle Bin.

**Search by what was on screen.** Snapture reads the text in each capture in the background, so typing in the search box (`Ctrl+F`) finds a capture by any word that was in it, as well as by file name.

![Searching captures by their text](marketing/screenshots/02-search-by-text.png)

## Settings

Open **Settings** at the bottom left of the window.

| Tab | What's there |
| --- | --- |
| Capture > After capture | Copy, save, upload (destination and ShareX uploaders), hide secrets, the confirmation card and its sound, always open the editor |
| Capture > Selecting | Window detection, capture on release, the magnifier, crosshair, readout, icon-only buttons and dimming, the timed capture countdown |
| Capture > Recording | MP4 or GIF and its frame rate, clicks, keys and webcam, trim or crop before saving, copy the file |
| Files | Where captures are saved, the file name pattern, and PNG, JPEG or WebP |
| Hotkeys | Change any hotkey |
| General | Start with Windows, the tray, the accent colour, history limit, search, updates and bug reports |

File names use a pattern such as `%Y-%M-%D_%h-%m-%s`. Click a token in Settings > Files to add it.

## Updates

Snapture checks [GitHub releases](https://github.com/Nvnx/Snapture/releases) shortly after it starts and every six hours after that.

- **The installed version** downloads a new version in the background. It installs when Snapture quits, or straight away if you choose **Restart now**.
- **The portable version** can't replace itself. It tells you a new version is out and opens the download page.
- **A copy built from source** never checks. Pull the latest code and build it again.

**Check for updates** in the tray's Help menu checks straight away and tells you the result either way. To stop the automatic checks, turn off **Check for updates automatically** in Settings > General.

Updates only come from stable releases. Releases marked **Pre-release** are betas: newer and less tested, and you have to download them yourself.

## Bug reports

Choose **Report a bug** in Settings > General or in the tray's Help menu. A small window opens where you can say what happened and leave an email if you'd like a reply. Both are optional, so **Send** works with nothing typed. No account is needed.

The report goes to nvnx.dev and includes a short log:

- Snapture's version, and whether it's the installed or portable version
- Your Windows version, and each display's resolution and scale
- The end of Snapture's log, where it notes errors such as a failed update check

Your profile folder, user name and PC name are replaced with placeholders before anything is sent. If sending fails, the window shows why and keeps what you typed so you can try again.

The log is at `%APPDATA%\Snapture\logs\main.log`. If Snapture ever crashes outright, a crash dump is kept in `logs\crashes` next to it. Crash dumps aren't sent: **Open log folder** shows where they are.

## Good to know

- **Window detection uses a small helper.** The first time Snapture runs, it builds a tiny helper program with the C# compiler built into Windows. Until that's done, or if your PC won't let it run, Snapture uses PowerShell instead, which is slower.
- **One copy at a time.** Starting Snapture while it's already running just opens its window.
- **To quit**, right-click the tray icon and choose **Quit**. Closing the window only hides it.
- **To uninstall** the installed version, remove Snapture in **Settings > Apps**. For the portable version, quit it and delete the exe. Your settings and library are in `%APPDATA%\Snapture`.

## Building it yourself

You need [Node.js](https://nodejs.org) 22.

1. Clone this repo.
2. Run `npm install`.
3. Run `npm run dev` to start it with live reload, or `npm run dist` to build the installer and portable exe into `dist_electron/`.

`npm test` runs the unit tests. No Node on your PC? `docker compose run --rm build` builds the same exes in a container.

How the code is laid out, how releases are made, how the windows are secured, and why the capture path is built the way it is: [docs/internals.md](docs/internals.md).

## License

[MIT](LICENSE). QR codes are read with [jsQR](https://github.com/cozmo/jsQR) (Apache-2.0).
