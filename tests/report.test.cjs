const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const electron = require('./support/fake-electron.cjs');

const report = require('../electron/lib/report.cjs');

const env = { USERNAME: 'jdoe', COMPUTERNAME: 'DESKTOP-ABC123', USERDOMAIN: 'DESKTOP-ABC123', USERPROFILE: 'C:\\Users\\jdoe' };
const home = 'C:\\Users\\jdoe';

function logDir(text, old) {
  const dir = fs.mkdtempSync(path.join(electron.userData, 'logs-'));
  if (text !== undefined) fs.writeFileSync(path.join(dir, 'main.log'), text);
  if (old !== undefined) fs.writeFileSync(path.join(dir, 'main.old.log'), old);
  return dir;
}

test('scrub: profile paths in every spelling, other users, user and PC names', () => {
  const text = [
    'saved C:\\Users\\jdoe\\Pictures\\a.png',
    'url file:///c:/users/JDOE/AppData/x',
    'json "C:\\\\Users\\\\jdoe\\\\x"',
    'short C:\\Users\\JOHNDO~1\\AppData',
    'user jdoe on DESKTOP-ABC123',
    'not a name: jdoes, xjdoe',
  ].join('\n');
  const out = report.scrub(text, env, home);
  assert.match(out, /saved <profile>\\Pictures\\a\.png/);
  assert.match(out, /file:\/\/\/<profile>\/AppData\/x/);
  assert.match(out, /json "<profile>\\\\x"/);
  assert.match(out, /short C:\\Users\\<user>\\AppData/);
  assert.match(out, /user <user> on <computer>/);
  assert.match(out, /not a name: jdoes, xjdoe/);
  assert.doesNotMatch(out, /DESKTOP-ABC123/);
});

test('buildLog: header first, "no errors logged" with no log, scrubbed text', () => {
  const empty = report.buildLog({ logDir: logDir(), env, home });
  assert.match(empty, /^Snapture 0\.0\.0-test \(source\)\n/);
  assert.match(empty, /Windows/);
  assert.match(empty, /--- log ---\n\s*no errors logged$/);

  const log = report.buildLog({ logDir: logDir('2026 info [app] started from C:\\Users\\jdoe\\app\n'), env, home });
  assert.match(log, /started from <profile>\\app/);
  assert.doesNotMatch(log, /jdoe/);
});

test('buildLog: keeps the newest text within the limit, falling back to the last run', () => {
  const big = `${'old line\n'.repeat(20000)}NEWEST`;
  const log = report.buildLog({ logDir: logDir(big), env, home });
  assert.ok([...log].length <= report.LIMITS.log);
  assert.match(log, /NEWEST$/);
  assert.match(log, /^Snapture /);

  const both = report.buildLog({ logDir: logDir('now\n', 'before\n'), env, home });
  assert.match(both, /before\n\n--- current run ---\nnow/);
});

test('buildBody: stays under the size limit, dropping the oldest log text first', () => {
  const message = '\u{1F600}'.repeat(report.LIMITS.message);
  const log = `Snapture 1 (source)\n--- log ---\n${'\u00e9\\"'.repeat(19000)}END`;
  const body = report.buildBody({ message, contact: 'a@b.c', log });
  assert.ok(Buffer.byteLength(body) <= report.MAX_BODY);
  const parsed = JSON.parse(body);
  assert.equal(parsed.app, 'Snapture');
  assert.equal(parsed.message, message);
  assert.match(parsed.log, /^Snapture 1 \(source\)\n--- log ---\n/);
  assert.match(parsed.log, /END$/);
});

test('tooLong: counts characters, not UTF-16 units', () => {
  assert.equal(report.tooLong({ message: '\u{1F600}'.repeat(4000) }), null);
  assert.match(report.tooLong({ message: 'x'.repeat(4001) }), /note is too long/);
  assert.match(report.tooLong({ contact: 'x'.repeat(201) }), /email is too long/);
});

async function withServer(handler, run) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => {
      seen.push({ method: req.method, type: req.headers['content-type'], body: data });
      handler(req, res, data);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.SNAPTURE_BUG_API = `http://127.0.0.1:${server.address().port}/api/bug-report`;
  try {
    await run(seen);
  } finally {
    delete process.env.SNAPTURE_BUG_API;
    await new Promise((resolve) => server.close(resolve));
  }
}

const options = { fetchImpl: fetch, logOptions: { logDir: logDir('a line\n'), env, home } };

test('send: posts the report and reads success', async () => {
  await withServer(
    (_req, res) => res.writeHead(201, { 'Content-Type': 'application/json' }).end('{"ok":true}'),
    async (seen) => {
      assert.deepEqual(await report.send({ message: '  it froze  ', contact: '' }, options), { ok: true });
      assert.deepEqual(await report.send({}, options), { ok: true }, 'nothing typed is fine');
      assert.equal(seen[0].method, 'POST');
      assert.equal(seen[0].type, 'application/json');
      const body = JSON.parse(seen[0].body);
      assert.equal(body.app, 'Snapture');
      assert.equal(body.message, 'it froze');
      assert.match(body.log, /a line/);
      assert.equal(JSON.parse(seen[1].body).message, '');
    },
  );
});

test('send: shows the server error, or a plain one when there is none', async () => {
  await withServer(
    (_req, res) => res.writeHead(429, { 'Content-Type': 'application/json' }).end('{"ok":false,"error":"Too many reports."}'),
    async () => {
      assert.deepEqual(await report.send({}, options), { ok: false, kind: 'server', error: 'Too many reports.' });
    },
  );
  await withServer(
    (_req, res) => res.writeHead(502).end('<html>bad gateway</html>'),
    async () => {
      const result = await report.send({}, options);
      assert.equal(result.ok, false);
      assert.match(result.error, /error 502/);
    },
  );
});

test('send: too-long fields and an unreachable server never throw', async () => {
  const limit = await report.send({ message: 'x'.repeat(4001) }, options);
  assert.equal(limit.kind, 'limit');

  process.env.SNAPTURE_BUG_API = 'http://127.0.0.1:9/api/bug-report';
  try {
    const result = await report.send({}, options);
    assert.equal(result.kind, 'network');
    assert.match(result.error, /Couldn't reach the server/);
  } finally {
    delete process.env.SNAPTURE_BUG_API;
  }
});
