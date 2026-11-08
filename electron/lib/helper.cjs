// The app ships no native modules. The few Win32 calls it needs live in scraps
// of C# that Windows' own compiler - the one PowerShell 5.1 carries - turns into
// tiny helper exes the first time they are wanted. This is the part every such
// helper shares: where it lives, and how it gets built.
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('electron');

const psQuote = (value) => `'${String(value).replace(/'/g, "''")}'`;
// Single-quoted here-string: nothing in the C# is expanded by PowerShell.
const typeDefinition = (source) => `@'\n${source}\n'@`;

// The script goes in a file rather than on the command line. -EncodedCommand is
// the obvious way to pass one, and measured here it makes starting PowerShell
// block for four seconds - not PowerShell running, but the call that starts it,
// which in the main process freezes the whole app, hotkeys included. The same
// script from a file starts in ten milliseconds.
let scripts = 0;

function runPowerShell(script, timeout = 4000) {
  return new Promise((resolve) => {
    const file = path.join(app.getPath('temp'), `snapture-${process.pid}-${(scripts += 1)}.ps1`);
    try {
      // With a byte-order mark, or PowerShell 5.1 reads the file as ANSI.
      fs.writeFileSync(file, `﻿${script}`);
    } catch {
      return resolve(null);
    }
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file],
      { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        fs.rm(file, { force: true }, () => {});
        resolve(err ? null : stdout);
      },
    );
  });
}

const helperDir = () => path.join(app.getPath('userData'), 'bin');

// `prefix` names the helper; the rest of the file name comes from its source,
// so an update that changes the C# builds a new exe rather than running a stale
// one.
//
// Add-Type's own switches cannot ask for compiler options, so these go through
// CompilerParameters. Unsafe code is what lets a helper work on pixels where
// they lie, rather than copying them into the managed heap first.
function buildScript(source, output) {
  return [
    '$options = New-Object System.CodeDom.Compiler.CompilerParameters',
    '$options.GenerateExecutable = $true',
    `$options.OutputAssembly = ${psQuote(output)}`,
    "$options.CompilerOptions = '/unsafe /optimize+'",
    "[void]$options.ReferencedAssemblies.Add('System.dll')",
    `Add-Type -TypeDefinition ${typeDefinition(source)} -CompilerParameters $options`,
  ].join('\n');
}

function define(prefix, source) {
  const name = `${prefix}-${crypto.createHash('sha1').update(source).digest('hex').slice(0, 10)}.exe`;
  const exePath = () => path.join(helperDir(), name);
  const stale = new RegExp(`^${prefix}-.*\\.exe$`, 'i');

  async function build() {
    try {
      const dir = helperDir();
      fs.mkdirSync(dir, { recursive: true });
      for (const file of fs.readdirSync(dir)) {
        if (stale.test(file) && file !== name) fs.rmSync(path.join(dir, file), { force: true });
      }
      // Built under another name and moved into place, so a build that is cut
      // short never leaves half an exe where the next launch would run it.
      const staging = path.join(dir, `building-${prefix}-${process.pid}.exe`);
      await runPowerShell(buildScript(source, staging), 20_000);
      if (!fs.existsSync(staging)) return false;
      fs.renameSync(staging, exePath());
      return true;
    } catch (err) {
      console.warn(`[helper] ${prefix} build failed`, err.message);
      return false;
    }
  }

  return { path: exePath, exists: () => fs.existsSync(exePath()), build };
}

module.exports = { define, runPowerShell, psQuote, typeDefinition };
