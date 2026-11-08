// Reads the text out of a capture with the OCR engine that ships with Windows
// (Windows.Media.Ocr), reached through PowerShell so the app stays free of
// native modules. Measured at ~0.7s for a 2560x1440 capture, nearly all of it
// PowerShell starting up; nothing waits on it but the confirmation card.
//
// That start-up is paid once however many pictures there are, so the library's
// search index hands them over several at a time: see indexer.cjs.
const { app } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// Printed after each file, so one run can answer for many.
const MARK = '<<<snapture-ocr>>>';

// The engine refuses anything larger than this on a side.
const MAX_SIDE = 10000;
// Screen text is small for an engine tuned on scanned pages, and reads
// noticeably better doubled. Past this size the capture is big enough as it is.
const UPSCALE_BELOW = 2000;

// The files to read arrive in an environment variable rather than in the
// script, so no path ever has to be quoted into PowerShell. They are scaled
// here, as they are decoded, rather than by us beforehand: that kept the main
// process busy resizing and re-encoding a picture it had no other use for.
//
// A file that cannot be read gives no text; it does not stop the others.
const script = (emit) => String.raw`
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapTransform, Windows.Graphics, ContentType=WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -match '^IAsyncOperation.1$'
})[0]
function Await($op, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $task.Wait(-1) | Out-Null
  $task.Result
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { exit 3 }
foreach ($path in ($env:SNAPTURE_OCR_FILES -split '\|')) {
  try {
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $longest = [Math]::Max($decoder.PixelWidth, $decoder.PixelHeight)
    $scale = 1.0
    if ($longest -gt ${MAX_SIDE}) { $scale = ${MAX_SIDE} / $longest } elseif ($longest -le ${UPSCALE_BELOW}) { $scale = 2.0 }
    $transform = New-Object Windows.Graphics.Imaging.BitmapTransform
    $transform.ScaledWidth = [uint32][Math]::Max(1, [Math]::Floor($decoder.PixelWidth * $scale))
    $transform.ScaledHeight = [uint32][Math]::Max(1, [Math]::Floor($decoder.PixelHeight * $scale))
    $transform.InterpolationMode = [Windows.Graphics.Imaging.BitmapInterpolationMode]::Fant
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync(
      [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
      [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied,
      $transform,
      [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation,
      [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
${emit}
  } catch { }
  '${MARK}'
}
`;

// One line of text per line read.
const SCRIPT = script(String.raw`    $result.Lines | ForEach-Object { $_.Text }`);

// One row per word: the line it is on, its box in the picture's own pixels and
// its text, tab-separated. The engine reports boxes in the scaled picture it
// was handed, so they are divided back down here.
const WORDS_SCRIPT = script(String.raw`    $tab = [char]9
    $inv = [Globalization.CultureInfo]::InvariantCulture
    $n = 0
    foreach ($line in $result.Lines) {
      foreach ($word in $line.Words) {
        $r = $word.BoundingRect
        @($n, ($r.X / $scale).ToString('0.#', $inv), ($r.Y / $scale).ToString('0.#', $inv),
          ($r.Width / $scale).ToString('0.#', $inv), ($r.Height / $scale).ToString('0.#', $inv), $word.Text) -join $tab
      }
      $n++
    }`);

// Resolves with { texts } - one string per file, empty where there was nothing
// to read - or { error } when the engine could not be run at all.
function recognizeFiles(files, source = SCRIPT) {
  if (process.platform !== 'win32') return Promise.resolve({ error: 'Text recognition needs Windows.' });
  if (!files.length) return Promise.resolve({ texts: [] });

  return new Promise((resolve) => {
    const encoded = Buffer.from(source, 'utf16le').toString('base64');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        timeout: 15_000 + 5_000 * files.length,
        windowsHide: true,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, SNAPTURE_OCR_FILES: files.join('|') },
      },
      (err, stdout) => {
        if (err) {
          const missing = err.code === 3;
          if (!missing) console.error('[ocr] failed', err.message);
          return resolve({
            error: missing ? 'No OCR language is installed in Windows.' : 'Windows could not read this capture.',
          });
        }
        const parts = stdout.replace(/\r\n/g, '\n').split(MARK);
        resolve({ texts: files.map((_file, index) => (parts[index] ?? '').trim()) });
      },
    );
  });
}

// Resolves with { text } - an empty string when there is nothing to read - or
// { error } when the engine could not be run at all.
async function recognize(image) {
  const file = path.join(app.getPath('temp'), `snapture-ocr-${process.pid}-${Date.now()}.png`);
  try {
    fs.writeFileSync(file, image.toPNG());
  } catch (err) {
    return { error: err.message };
  }
  const { texts, error } = await recognizeFiles([file]);
  fs.rm(file, { force: true }, () => {});
  return error ? { error } : { text: texts[0] };
}

// Every word the engine found, with where it is: [{ line, x, y, width, height,
// text }] in the picture's pixels. Resolves with { words } or { error }.
async function recognizeWords(image) {
  const file = path.join(app.getPath('temp'), `snapture-ocr-${process.pid}-${Date.now()}-w.png`);
  try {
    fs.writeFileSync(file, image.toPNG());
  } catch (err) {
    return { error: err.message };
  }
  const { texts, error } = await recognizeFiles([file], WORDS_SCRIPT);
  fs.rm(file, { force: true }, () => {});
  if (error) return { error };
  const words = [];
  for (const row of (texts[0] ?? '').split('\n')) {
    const [line, x, y, width, height, ...text] = row.split('\t');
    if (!text.length) continue;
    words.push({ line: Number(line), x: Number(x), y: Number(y), width: Number(width), height: Number(height), text: text.join('\t') });
  }
  return { words };
}

module.exports = { recognize, recognizeFiles, recognizeWords };
