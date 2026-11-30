// A file of its own: node --test runs each file in a fresh process, and this
// one needs an old settings.json in place before anything loads it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const electron = require('./support/fake-electron.cjs');

fs.writeFileSync(
  path.join(electron.userData, 'settings.json'),
  JSON.stringify({
    version: 5,
    upload: {
      destination: 'sxcu-old',
      copyLink: true,
      uploaders: [{ id: 'sxcu-old', Name: 'Old', RequestURL: 'https://old.test', Headers: { 'X-Key': 'OLDSECRET' } }],
    },
  }),
);

const settings = require('../electron/lib/settings.cjs');
const uploader = require('../electron/lib/uploader.cjs');
const store = require('../electron/lib/store.cjs');

test('uploaders kept in settings.json by older builds move to the encrypted store', async () => {
  assert.equal(uploader.definition('sxcu-old').Headers['X-Key'], 'OLDSECRET');
  assert.equal(settings.load().upload.uploaders, undefined);
  assert.equal(settings.load().upload.destination, 'sxcu-old', 'the chosen destination survives');
  await store.flush();
  assert.ok(!fs.readFileSync(path.join(electron.userData, 'settings.json'), 'utf8').includes('OLDSECRET'));
  assert.ok(!fs.readFileSync(path.join(electron.userData, 'uploaders.json'), 'utf8').includes('OLDSECRET'));
});
