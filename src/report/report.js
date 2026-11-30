// The bug report form. It only collects the note and email and shows how the
// send went: the log is put together and sent by the main process (see
// electron/lib/report.cjs).
import { icon } from '../shared/icons.js';
import { followSystemAccent } from '../shared/accent.js';

const el = (id) => document.getElementById(id);
const message = el('message');
const contact = el('contact');
const status = el('status');
const send = el('send');
const cancel = el('cancel');

let limits = { message: 4000, contact: 200 };
let sending = false;
let sent = false;

const length = (text) => [...text].length;

function say(text, tone = '') {
  status.textContent = text;
  status.className = `status${tone ? ` ${tone}` : ''}`;
}

// Too-long fields are a note, not an error, and are said before sending.
function overLimit() {
  if (length(message.value.trim()) > limits.message) return `The note is too long (limit ${limits.message} characters).`;
  if (length(contact.value.trim()) > limits.contact) return `The email is too long (limit ${limits.contact} characters).`;
  return null;
}

function refresh() {
  if (sending || sent) return;
  const limit = overLimit();
  if (limit) say(limit, 'limit');
  else if (status.classList.contains('limit')) say('');
}

async function submit() {
  if (sending || sent) return;
  const limit = overLimit();
  if (limit) {
    say(limit, 'limit');
    return;
  }
  sending = true;
  send.disabled = true;
  say('Sending…');
  let result;
  try {
    result = await window.snapture.report.send({ message: message.value, contact: contact.value });
  } catch {
    result = { ok: false, error: 'Something went wrong while sending the report.' };
  }
  sending = false;
  if (result?.ok) {
    sent = true;
    message.disabled = true;
    contact.disabled = true;
    say('✓  Report sent. Thank you!', 'ok');
    cancel.textContent = 'Close';
    cancel.focus();
    return;
  }
  // Whatever was typed stays, so trying again is one click.
  send.disabled = false;
  say(result?.error ?? 'The report could not be sent.', result?.kind === 'limit' ? 'limit' : 'error');
}

const close = () => window.snapture.window.close();

el('win-close').innerHTML = icon('close', 14);
el('win-close').onclick = close;
cancel.onclick = close;
send.onclick = submit;
message.addEventListener('input', refresh);
contact.addEventListener('input', refresh);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') close();
  else if (event.key === 'Enter' && (event.ctrlKey || event.target === contact)) {
    event.preventDefault();
    submit();
  }
});

followSystemAccent();
window.snapture.report.info().then((info) => {
  if (info?.limits) limits = info.limits;
  el('fine').textContent =
    `Sends your note and email, if you add them, to ${info?.host ?? 'the developer'}, ` +
    'with a log: the Snapture and Windows versions, your displays and the app log, ' +
    'with your user and PC names removed.';
});
message.focus();
