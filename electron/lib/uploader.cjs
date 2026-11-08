// Uploading a capture and getting a link back. Destinations are described in
// ShareX's own custom-uploader format (.sxcu), so anyone coming from ShareX can
// import the uploaders they already use - their own server, an image host with
// an API key, a company endpoint - and get the same links they always did.
//
// Both the current syntax ({json:data.link}, {response}, {header:Location},
// {regex:...}, {filename}, {random:a|b}) and the older $json:data.link$ form
// are understood. XML responses and the interactive {input}/{select} prompts
// are not.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const settings = require('./settings.cjs');

// Hosts that need no account, offered out of the box. Both belong to
// catbox.moe: Catbox keeps files for good, Litterbox for three days.
const BUILT_IN = {
  catbox: {
    Name: 'Catbox',
    RequestMethod: 'POST',
    RequestURL: 'https://catbox.moe/user/api.php',
    Body: 'MultipartFormData',
    Arguments: { reqtype: 'fileupload' },
    FileFormName: 'fileToUpload',
    URL: '{response}',
  },
  litterbox: {
    Name: 'Litterbox (3 days)',
    RequestMethod: 'POST',
    RequestURL: 'https://litterbox.catbox.moe/resources/internals/api.php',
    Body: 'MultipartFormData',
    Arguments: { reqtype: 'fileupload', time: '72h' },
    FileFormName: 'fileToUpload',
    URL: '{response}',
  },
};

const MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
};

const TIMEOUT_MS = 60_000;

/* -------------------------------------------------------- destinations */

// Every destination the user can pick: { id, name, builtIn }.
function list() {
  const custom = settings.load().upload.uploaders ?? [];
  return [
    ...Object.entries(BUILT_IN).map(([id, def]) => ({ id, name: def.Name, builtIn: true })),
    ...custom.map((def) => ({ id: def.id, name: def.Name || 'Custom uploader', builtIn: false })),
  ];
}

function definition(id) {
  if (BUILT_IN[id]) return BUILT_IN[id];
  return (settings.load().upload.uploaders ?? []).find((def) => def.id === id) ?? null;
}

const configured = () => {
  const id = settings.load().upload.destination;
  return id && id !== 'none' && !!definition(id);
};

// Reads .sxcu files and adds them. Resolves with { added, errors }.
function importFiles(files) {
  const added = [];
  const errors = [];
  const current = [...(settings.load().upload.uploaders ?? [])];
  for (const file of files) {
    try {
      // Some exporters write a byte-order mark.
      const def = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
      if (!def || typeof def !== 'object' || !def.RequestURL) throw new Error('no RequestURL in it');
      const type = String(def.DestinationType ?? 'ImageUploader');
      if (!/Image|File|None/i.test(type)) throw new Error(`it is a ${type}, not an image or file uploader`);
      const entry = { ...def, id: `sxcu-${crypto.randomBytes(4).toString('hex')}`, Name: def.Name || path.basename(file, '.sxcu') };
      // The same uploader imported twice replaces itself rather than doubling up.
      const same = current.findIndex((item) => item.Name === entry.Name && item.RequestURL === entry.RequestURL);
      if (same >= 0) {
        entry.id = current[same].id;
        current[same] = entry;
      } else {
        current.push(entry);
      }
      added.push({ id: entry.id, name: entry.Name });
    } catch (err) {
      errors.push(`${path.basename(file)}: ${err.message}`);
    }
  }
  const patch = { upload: { uploaders: current } };
  // The first uploader anyone imports is plainly the one they mean to use.
  if (added.length && settings.load().upload.destination === 'none') patch.upload.destination = added[0].id;
  settings.save(patch);
  return { added, errors };
}

function remove(id) {
  const cfg = settings.load().upload;
  const uploaders = (cfg.uploaders ?? []).filter((def) => def.id !== id);
  settings.save({ upload: { uploaders, destination: cfg.destination === id ? 'none' : cfg.destination } });
}

/* ------------------------------------------------------- the template */

// A ShareX template, with `context` supplying what each function reads.
// Unknown functions are left in place rather than silently dropped, so a
// broken link says what went wrong.
function expand(template, context) {
  if (template == null) return '';
  let text = String(template);
  // Older uploaders: $json:data.link$ and friends.
  text = text.replace(/\$(json|xml|regex|response|responseurl|header|filename|random)(?::([^$]*))?\$/gi, '{$1:$2}');
  return text.replace(/\{(\w+)(?::((?:[^{}]|\{[^{}]*\})*))?\}/g, (whole, name, arg = '') => {
    const value = run(name.toLowerCase(), expand(arg, context), context);
    return value === undefined ? whole : value;
  });
}

function run(name, arg, ctx) {
  switch (name) {
    case 'filename':
      return ctx.fileName ?? '';
    case 'random': {
      const options = arg.split('|');
      return options[Math.floor(Math.random() * options.length)];
    }
    case 'response':
      return ctx.response ?? '';
    case 'responseurl':
      return ctx.responseURL ?? '';
    case 'header':
      return ctx.headers?.get?.(arg) ?? '';
    case 'json':
      return jsonPath(ctx.json, arg);
    case 'regex': {
      if (ctx.response == null) return '';
      const [pattern, group = '0'] = splitLast(arg, '|');
      const match = new RegExp(pattern).exec(ctx.response);
      if (!match) return '';
      return (/^\d+$/.test(group) ? match[Number(group)] : match.groups?.[group]) ?? '';
    }
    case 'base64':
      return Buffer.from(arg).toString('base64');
    default:
      return undefined;
  }
}

function splitLast(text, separator) {
  const at = text.lastIndexOf(separator);
  return at < 0 ? [text] : [text.slice(0, at), text.slice(at + 1)];
}

// data.link, files[0].url, $.data.link, data["link"].
function jsonPath(json, query) {
  if (json == null) return '';
  const parts = String(query)
    .replace(/^\$\.?/, '')
    .replace(/\[["']?([^\]"']+)["']?\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  let value = json;
  for (const part of parts) {
    if (value == null) return '';
    value = value[part];
  }
  if (value == null) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/* ------------------------------------------------------------ the request */

function buildRequest(def, file) {
  const ctx = { fileName: file.name };
  const method = String(def.RequestMethod || 'POST').toUpperCase();
  const url = new URL(expand(def.RequestURL, ctx));
  for (const [key, value] of Object.entries(def.Parameters ?? {})) url.searchParams.set(key, expand(value, ctx));
  const headers = new Headers();
  for (const [key, value] of Object.entries(def.Headers ?? {})) headers.set(key, expand(value, ctx));
  const args = Object.entries(def.Arguments ?? {}).map(([key, value]) => [key, expand(value, ctx)]);
  const blob = () => new Blob([file.bytes], { type: file.type });

  let body;
  // Before ShareX 13 the body type was RequestType + a missing Body field:
  // files went as multipart unless said otherwise.
  const kind = String(def.Body ?? (def.FileFormName ? 'MultipartFormData' : 'None'));
  if (/^MultipartFormData$/i.test(kind)) {
    body = new FormData();
    for (const [key, value] of args) body.append(key, value);
    if (def.FileFormName) body.append(expand(def.FileFormName, ctx), blob(), file.name);
  } else if (/^Binary$/i.test(kind)) {
    body = file.bytes;
    if (!headers.has('content-type')) headers.set('content-type', file.type);
  } else if (/^FormURLEncoded$/i.test(kind)) {
    body = new URLSearchParams(args);
  } else if (/^JSON$/i.test(kind)) {
    body = expand(def.Data ?? JSON.stringify(Object.fromEntries(args)), ctx);
    if (!headers.has('content-type')) headers.set('content-type', 'application/json');
  } else if (!/^None$/i.test(kind)) {
    throw new Error(`Body "${kind}" is not supported`);
  }
  return { url: url.toString(), init: { method, headers, body: method === 'GET' ? undefined : body } };
}

// Uploads `bytes` as `name` to the configured destination, or the one named.
// Resolves with { url, thumbnailURL, deletionURL } or throws with a message
// fit for the confirmation card.
async function upload(bytes, name, destination = settings.load().upload.destination) {
  const def = definition(destination);
  if (!def) throw new Error('No upload destination is set up.');
  const ext = path.extname(name).slice(1).toLowerCase();
  const file = { bytes, name, type: MIME[ext] ?? 'application/octet-stream' };
  const { url, init } = buildRequest(def, file);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let response;
  try {
    response = await fetch(url, { ...init, signal: controller.signal, redirect: 'follow' });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? `${def.Name} did not answer in time.` : `Could not reach ${new URL(url).host}.`);
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not every host answers in JSON */
  }
  const ctx = { response: text, responseURL: response.url, headers: response.headers, json, fileName: name };

  if (!response.ok) {
    const said = def.ErrorMessage ? expand(def.ErrorMessage, ctx) : text.trim().slice(0, 140);
    throw new Error(`${def.Name} refused the upload (${response.status})${said ? `: ${said}` : ''}`);
  }
  const link = (def.URL ? expand(def.URL, ctx) : text).trim();
  if (!/^https?:\/\//i.test(link)) {
    throw new Error(`${def.Name} did not send back a link${link ? `: ${link.slice(0, 120)}` : '.'}`);
  }
  return {
    url: link,
    thumbnailURL: def.ThumbnailURL ? expand(def.ThumbnailURL, ctx).trim() : null,
    deletionURL: def.DeletionURL ? expand(def.DeletionURL, ctx).trim() : null,
  };
}

module.exports = { list, definition, configured, importFiles, remove, upload, expand, BUILT_IN };
