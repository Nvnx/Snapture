# Snapture

A fast screen capture and annotation tool for Windows, in the spirit of ShareX but without the bloat.

![The Snapture library, with captures grouped by day](marketing/screenshots/01-library.png)

Press `PrintScreen`, drag over what you want, and it's on your clipboard and saved to disk before you've let go of the mouse. From there you can mark it up, hide anything private, record the area instead, or upload it and get a link. Snapture remembers every capture and can find one by the text that was on screen.

## Getting started

You need Windows 10 or 11.

Download **`Snapture-Setup.exe`** from the [latest release](https://github.com/Nvnx/Snapture/releases/latest) and run it. It installs Snapture for your account (no admin rights needed) with a Start Menu entry, keeps itself up to date, and can be removed from **Settings > Apps**.

**Portable version:** download **`Snapture-Portable.exe`** instead if you don't want anything installed. Run it from any folder. It can't update itself, so it tells you when a new version is out.

> **Windows SmartScreen says it doesn't recognise the app?** The builds aren't code-signed yet. Click **More info**, then **Run anyway**. If you'd rather not trust a download, [build it yourself](#building-it-yourself).

Snapture lives in the tray. Press `PrintScreen` to take your first capture.

> **`PrintScreen` opens the Snipping Tool instead?** Windows can keep that key for itself. Snapture's Hotkeys settings will say so, with a button to the Windows setting to turn off (**Use the Print screen key to open screen capture**).

## Capturing

| Capture | Default hotkey |
| --- | --- |
| A region | `PrintScreen` |
| The whole screen | `Ctrl+PrintScreen` |
| The active window | `Alt+PrintScreen` |
| The last region again | `Ctrl+Shift+PrintScreen` |
| A recording (press again to stop) | `Shift+PrintScreen` |
| A scrolling capture | not set |
| A timed capture | not set |

Every hotkey can be changed in Settings. All of them are also in the tray menu, and behind the arrow on the **New capture** button.

**Picking a region.** The screen freezes and you drag out a rectangle. Hover over a window to highlight it and click to take just that window. A magnifier and a size readout follow the cursor, and a selection can span several monitors. Once it's drawn, drag the handles or the arrow keys to adjust it.

| Key | What it does |
| --- | --- |
| `Enter` | Done: copy and save it |
| `E` | Open it in the editor |
| `T` | Copy the text in it instead of the picture |
| `F` | Float it on top of everything |
| `R` | Record the area |
| `S` | Scrolling capture |
| `Ctrl+C` | Copy the picture only, without saving |
| `C` | Copy the colour under the cursor as hex |
| `Shift` while dragging | Make it square |
| `Ctrl+A` | Take the whole monitor |
| Right-click or `Esc` | Cancel |

If you'd rather it capture the moment you let go of the mouse, turn on **Capture on release** in Settings > Region.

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

Press `H` in the editor to add the bars, which you can then move or delete. Or turn on **Hide secrets** in Settings > After capture to check every capture before it's copied or saved. That takes about a second. The bars are solid on purpose: blurred or pixelated text can often be read back.

## More ways to capture

**Float on screen.** `F` keeps the selection on top of everything, exactly where it was, as a reference while you work. Drag it around, scroll to zoom, `Ctrl+scroll` to fade it, and double-click or `Esc` to close it. Right-click it to copy, save or edit it. Nothing is saved unless you ask.

**Record.** `R` records the area as an MP4 or a GIF, with nothing extra to install. A small bar shows the time, with pause, stop and discard buttons. Pressing the hotkey again or clicking the tray icon also stops it. The file is saved and copied to the clipboard as a file, so it pastes into a chat as an attachment. A recording covers one monitor.

**Scrolling capture.** `S` scrolls the window under the selection and stitches the page into one tall picture. A sticky header or footer appears only once. It stops at the bottom of the page, or when you press `Esc`.

**Timed capture.** Counts down from 3 seconds (1 to 15 in Settings), then captures a region, the screen or the active window. Click the countdown to cancel it.

## Uploading

Pick where captures go in Settings > Upload, then turn on **Upload it** in Settings > After capture. Each capture is then uploaded and its link copied. You can also upload any capture from its right-click menu in the library.

| Destination | Account | Kept for |
| --- | --- | --- |
| [Catbox](https://catbox.moe) | Not needed | Permanently |
| Litterbox | Not needed | Three days |
| Your own ShareX custom uploader (`.sxcu`) | Whatever it needs | Whatever it does |

Anyone with an upload's link can open it, so don't upload anything private to Catbox or Litterbox.

Coming from ShareX? **Import** your `.sxcu` files in Settings > Upload and they work as before. Their keys are stored encrypted with your Windows account.

## The library

The Captures page keeps every capture, grouped by day. Hover over one to copy, edit or pin it. Pinned captures are never removed by the history limit. Right-click for the rest: upload, copy the link, show in folder or delete. Deleted captures go to the Recycle Bin.

**Search by what was on screen.** Snapture reads the text in each capture in the background, so typing in the search box (`Ctrl+F`) finds a capture by any word that was in it, as well as by file name.

![Searching captures by their text](marketing/screenshots/02-search-by-text.png)

## Settings

Open **Settings** at the bottom left of the window.

| Tab | What's there |
| --- | --- |
| Saving | Where captures are saved, the file name pattern, and PNG, JPEG or WebP |
| After capture | Copy, save, upload, hide secrets, the confirmation card and its sound, always open the editor |
| Region | The magnifier, crosshair, window detection, capture on release, the timed capture countdown |
| Recording | MP4 or GIF, frame rate |
| Upload | The destination, and importing ShareX uploaders |
| Appearance | Follow the Windows accent colour, or pick your own |
| Hotkeys | Change any hotkey |
| General | Start with Windows, close to tray, history limit, search, updates and bug reports |

File names use a pattern such as `%Y-%M-%D_%h-%m-%s`. Click a token in Settings > Saving to add it.

## Updates

The installed version checks for updates when it starts and every few hours. A new version downloads in the background and installs when Snapture quits, or straight away if you choose **Restart now**. The portable version tells you a new version is out and links to the download.

Turn **Check for updates automatically** off in Settings > General. **Check for updates** in the tray's Help menu checks straight away.

Updates only come from stable releases. Releases marked **Pre-release** are betas: newer and less tested, and you have to download them yourself.

## Bug reports

Choose **Report a bug** in Settings > General or in the tray's Help menu. A small window opens where you can say what happened and leave an email if you'd like a reply. Both are optional, and no account is needed.

The report goes to nvnx.dev with a short log: the Snapture and Windows versions, your displays, and the end of Snapture's log. Your user folder, user name and PC name are replaced with placeholders before anything is sent.

The log is at `%APPDATA%\Snapture\logs\main.log`. If Snapture ever crashes outright, a crash dump is kept in `logs\crashes` next to it. Crash dumps aren't sent: **Open log folder** shows where they are.

## Good to know

- **Window detection uses a small helper.** The first time Snapture runs, it builds a tiny helper program with the C# compiler built into Windows. Until that's done, or if your PC won't let it run, Snapture uses PowerShell instead, which is slower.
- **To quit**, right-click the tray icon and choose **Quit**. Closing the window only hides it.
- **To uninstall** the installed version, remove Snapture in **Settings > Apps**. For the portable version, quit it and delete the exe. Your settings and library are in `%APPDATA%\Snapture`.

## Building it yourself

You need [Node.js](https://nodejs.org) 22.

```bash
npm install
npm run dev      # run it with live reload
npm test         # run the unit tests
npm run dist     # build the installer and portable exe into dist_electron/
```

No Node on your PC? `docker compose run --rm build` builds the same exes in a container.

**Releases.** `main` holds stable versions (`1.0.0`) and `dev` holds betas (`1.1.0-beta.1`). Pushing a tag that matches the version in `package.json` builds a release: a stable tag goes to a draft to review and publish, and a beta tag is published as a pre-release.

```bash
git tag v1.0.0
git push origin v1.0.0
```

How the code is laid out, how the windows are secured, and why the capture path is built the way it is: [docs/internals.md](docs/internals.md).

## License

[MIT](LICENSE)
