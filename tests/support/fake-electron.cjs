// A stand-in for the `electron` module, so the main-process modules can be
// loaded and tested by plain Node. Only what the tested code touches does
// anything; every other export is an inert stub.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'snapture-test-'));

const noop = () => {};
const stub = () =>
  new Proxy(noop, {
    get: (_target, key) => (key === 'then' ? undefined : stub()),
    apply: () => undefined,
    construct: () => stub(),
  });

const app = {
  getPath: (name) => (name === 'userData' ? userData : path.join(userData, name)),
  getName: () => 'Snapture',
  getVersion: () => '0.0.0-test',
  isPackaged: false,
  isReady: () => true,
  on: noop,
  once: noop,
};

// Not real encryption: just enough to prove the plain text never reaches disk.
const safeStorage = {
  available: true,
  isEncryptionAvailable() {
    return this.available;
  },
  encryptString: (text) => Buffer.from(`enc:${Buffer.from(text, 'utf8').toString('hex')}`),
  decryptString: (buffer) => {
    const text = buffer.toString();
    if (!text.startsWith('enc:')) throw new Error('not encrypted by this fake');
    return Buffer.from(text.slice(4), 'hex').toString('utf8');
  },
};

const fake = new Proxy(
  { app, safeStorage, userData },
  { get: (target, key) => (key in target ? target[key] : stub()) },
);

const file = path.join(__dirname, '__electron.cjs');
const resolve = Module._resolveFilename;
Module._resolveFilename = function resolveElectron(request, ...rest) {
  return request === 'electron' ? file : resolve.call(this, request, ...rest);
};
require.cache[file] = { id: file, filename: file, loaded: true, exports: fake };

module.exports = fake;
