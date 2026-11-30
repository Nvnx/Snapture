const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const electron = require('./support/fake-electron.cjs');

const settings = require('../electron/lib/settings.cjs');
const uploader = require('../electron/lib/uploader.cjs');
const store = require('../electron/lib/store.cjs');

const storeFile = () => path.join(electron.userData, 'uploaders.json');

test('expand: response, json paths, headers and the old $...$ syntax', () => {
  const ctx = {
    response: 'https://x.test/abc',
    json: { data: { link: 'https://i.test/1.png', files: [{ url: 'u0' }] } },
    headers: new Headers({ Location: 'https://loc.test/' }),
    fileName: 'shot.png',
  };
  assert.equal(uploader.expand('{response}', ctx), 'https://x.test/abc');
  assert.equal(uploader.expand('{json:data.link}', ctx), 'https://i.test/1.png');
  assert.equal(uploader.expand('{json:$.data.files[0].url}', ctx), 'u0');
  assert.equal(uploader.expand('$json:data.link$', ctx), 'https://i.test/1.png');
  assert.equal(uploader.expand('{header:location}', ctx), 'https://loc.test/');
  assert.equal(uploader.expand('name={filename}', ctx), 'name=shot.png');
  assert.equal(uploader.expand('{regex:x\\.test/(\\w+)|1}', ctx), 'abc');
  assert.equal(uploader.expand('{nope:keep}', ctx), '{nope:keep}', 'unknown functions are left in place');
  assert.equal(uploader.expand('{random:a|a}', ctx), 'a');
});

test('jsonPath returns objects as JSON and missing keys as empty', () => {
  assert.equal(uploader.jsonPath({ a: { b: 1 } }, 'a'), '{"b":1}');
  assert.equal(uploader.jsonPath({ a: 1 }, 'a.b.c'), '');
  assert.equal(uploader.jsonPath(null, 'a'), '');
});

test('buildRequest: multipart with arguments, headers and query parameters', () => {
  const file = { bytes: Buffer.from('png'), name: 'a.png', type: 'image/png' };
  const { url, init } = uploader.buildRequest(
    {
      RequestURL: 'https://up.test/api',
      Parameters: { name: '{filename}' },
      Headers: { Authorization: 'Bearer KEY' },
      Arguments: { reqtype: 'fileupload' },
      FileFormName: 'file',
    },
    file,
  );
  assert.equal(url, 'https://up.test/api?name=a.png');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.get('authorization'), 'Bearer KEY');
  assert.ok(init.body instanceof FormData);
  assert.equal(init.body.get('reqtype'), 'fileupload');
  assert.equal(init.body.get('file').name, 'a.png');
});

test('buildRequest: binary, JSON and unsupported bodies', () => {
  const file = { bytes: Buffer.from('x'), name: 'a.png', type: 'image/png' };
  const binary = uploader.buildRequest({ RequestURL: 'https://b.test', Body: 'Binary' }, file);
  assert.equal(binary.init.headers.get('content-type'), 'image/png');
  const json = uploader.buildRequest({ RequestURL: 'https://j.test', Body: 'JSON', Arguments: { a: '{filename}' } }, file);
  assert.equal(json.init.body, '{"a":"a.png"}');
  assert.throws(() => uploader.buildRequest({ RequestURL: 'https://x.test', Body: 'XML' }, file), /not supported/);
});

test('captures never go to a plain http address, except this PC', () => {
  const file = { bytes: Buffer.from('x'), name: 'a.png', type: 'image/png' };
  assert.throws(() => uploader.buildRequest({ Name: 'Open', RequestURL: 'http://up.test/api' }, file), /unencrypted http/);
  assert.ok(uploader.buildRequest({ RequestURL: 'http://127.0.0.1:8080/up' }, file).url);
  assert.ok(uploader.buildRequest({ RequestURL: 'http://localhost/up' }, file).url);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sxcu-'));
  const plain = path.join(dir, 'plain.sxcu');
  fs.writeFileSync(plain, JSON.stringify({ Name: 'Plain', RequestURL: 'http://up.test/api' }));
  const { added, errors } = uploader.importFiles([plain]);
  assert.equal(added.length, 0);
  assert.match(errors[0], /unencrypted http/);
});

test('imported uploaders are stored encrypted, never in settings.json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sxcu-'));
  const sxcu = path.join(dir, 'mine.sxcu');
  const def = { Name: 'Mine', RequestURL: 'https://mine.test/up', Headers: { Authorization: 'Bearer SUPERSECRET' }, FileFormName: 'f' };
  // Some exporters write a byte-order mark.
  fs.writeFileSync(sxcu, `﻿${JSON.stringify(def)}`);

  const { added, errors } = uploader.importFiles([sxcu]);
  assert.deepEqual(errors, []);
  assert.equal(added.length, 1);
  assert.equal(settings.load().upload.destination, added[0].id, 'the first import becomes the destination');
  assert.equal(uploader.definition(added[0].id).Headers.Authorization, 'Bearer SUPERSECRET');

  await store.flush();
  const onDisk = fs.readFileSync(storeFile(), 'utf8');
  assert.ok(!onDisk.includes('SUPERSECRET'), 'the key is not written in plain text');
  assert.equal(JSON.parse(onDisk).encrypted, true);
  assert.ok(!JSON.stringify(settings.load()).includes('SUPERSECRET'), 'settings never see it');

  // Importing the same uploader again replaces it.
  uploader.importFiles([sxcu]);
  assert.equal(uploader.list().filter((d) => !d.builtIn).length, 1);

  uploader.remove(added[0].id);
  assert.equal(settings.load().upload.destination, 'none');
  assert.equal(uploader.definition(added[0].id), null);
});

test('rejects files that are not image or file uploaders', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sxcu-'));
  const text = path.join(dir, 'text.sxcu');
  fs.writeFileSync(text, JSON.stringify({ RequestURL: 'https://t.test', DestinationType: 'TextUploader' }));
  const empty = path.join(dir, 'empty.sxcu');
  fs.writeFileSync(empty, '{}');
  const { added, errors } = uploader.importFiles([text, empty]);
  assert.equal(added.length, 0);
  assert.equal(errors.length, 2);
});
