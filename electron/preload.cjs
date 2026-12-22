const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel, handler) => {
  const listener = (_event, ...args) => handler(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

// The region overlay runs a capture helper of its own, so that a monitor's
// pixels go from the helper into the canvas they are shown on and nowhere else:
// see lib/grab-client.cjs. It is started when the main process says where the
// helper is, which only the overlay is ever told.
let grabber = null;
ipcRenderer.on('region:prime', (_event, payload) => {
  if (grabber || !payload?.helper) return;
  try {
    grabber = require('./lib/grab-client.cjs').connect(payload.helper);
  } catch (err) {
    console.error('[preload] capture helper unavailable', err?.message ?? err);
  }
});

async function freeze(canvas, rect) {
  if (!grabber) return false;
  // Still starting: wait for it, which takes a fraction of the time that
  // opening a capture stream in its place would.
  if (!grabber.ready()) await grabber.started;
  const shot = await grabber.grab(rect, 'rgba');
  if (!shot) return false;
  const { bitmap, width, height } = shot;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const pixels = new Uint8ClampedArray(bitmap.buffer, bitmap.byteOffset, width * height * 4);
  canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
  return true;
}

// The picture of one monitor the main process took the moment the hotkey went
// down, put into `canvas` in place of the overlay's own. Used when the overlay's
// own freeze came too late to trust: see grabOne in the overlay.
async function takeKeypressFrame(canvas, displayId, takenAt) {
  const shot = await ipcRenderer.invoke('region:keypress-frame', displayId, takenAt);
  if (!shot?.bitmap) return false;
  const { bitmap, width, height } = shot;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const pixels = new Uint8ClampedArray(bitmap.buffer, bitmap.byteOffset, width * height * 4);
  canvas.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
  return true;
}

contextBridge.exposeInMainWorld('snapture', {
  // Window chrome
  window: {
    minimize: () => ipcRenderer.send('win:minimize'),
    maximize: () => ipcRenderer.send('win:maximize'),
    close: () => ipcRenderer.send('win:close'),
    hide: () => ipcRenderer.send('win:hide'),
    isMaximized: () => invoke('win:is-maximized'),
    onMaximizeChange: (handler) => on('win:maximize-changed', handler),
  },

  // Payload handed to the region overlay / editor when it loads
  payload: () => invoke('payload:get'),

  // Capture triggers
  capture: {
    region: () => invoke('capture:region'),
    fullscreen: () => invoke('capture:fullscreen'),
    allMonitors: () => invoke('capture:all-monitors'),
    activeWindow: () => invoke('capture:active-window'),
    lastRegion: () => invoke('capture:last-region'),
    record: () => invoke('capture:record'),
    scrolling: () => invoke('capture:scroll'),
    delayed: (kind) => invoke('capture:delayed', kind),
  },

  // Region overlay
  region: {
    onBegin: (handler) => on('region:begin', handler),
    onPrime: (handler) => on('region:prime', handler),
    onWindows: (handler) => on('region:windows', handler),
    // Paints a rectangle of the desktop, given in real pixels, into `canvas`,
    // and says whether it could. See freeze below.
    freeze: (canvas, rect) => freeze(canvas, rect),
    canFreeze: () => !!grabber?.ready(),
    // A capture that needs no selection: one monitor's frame, straight back.
    onGrab: (handler) => on('region:grab', handler),
    grabbed: (payload) => ipcRenderer.send('region:grabbed', payload),
    ready: (info) => ipcRenderer.send('region:ready', info ?? {}),
    takeKeypressFrame: (canvas, displayId, takenAt) => takeKeypressFrame(canvas, displayId, takenAt),
    freezing: () => ipcRenderer.send('region:freezing'),
    releaseKeypressFrames: () => ipcRenderer.send('region:keypress-release'),
    // Drops the overlay before the pixels are encoded and sent.
    dismiss: () => ipcRenderer.send('region:dismiss'),
    confirm: (payload) => invoke('region:confirm', payload),
    cancel: () => ipcRenderer.send('region:cancel'),
    pickColor: (hex) => invoke('region:pick-color', hex),
  },

  // Editor results
  editor: {
    complete: (payload) => invoke('editor:complete', payload),
    fitWindow: (size) => invoke('editor:fit-window', size),
    saveAs: (payload) => invoke('editor:save-as', payload),
    copy: (dataURL) => invoke('editor:copy', dataURL),
    print: (dataURL) => invoke('editor:print', dataURL),
    // Where the secrets are in this picture: [{ x, y, width, height, kind }].
    findSensitive: (dataURL) => invoke('editor:find-sensitive', dataURL),
    pin: (dataURL) => invoke('editor:pin', dataURL),
    saveFrame: (frame) => invoke('editor:save-frame', frame),
    cancel: () => ipcRenderer.send('win:close'),
  },

  // History
  history: {
    list: () => invoke('history:list'),
    remove: (id, deleteFile) => invoke('history:remove', id, deleteFile),
    removeMany: (ids) => invoke('history:remove-many', ids),
    pin: (ids, pinned) => invoke('history:pin', ids, pinned),
    drag: (ids) => ipcRenderer.send('history:drag', ids),
    // Puts up a capture's right-click menu; resolves with what was picked.
    menu: (id) => invoke('history:menu', id),
    open: (id) => invoke('history:open', id),
    reveal: (id) => invoke('history:reveal', id),
    copy: (id) => invoke('history:copy', id),
    edit: (id) => invoke('history:edit', id),
    pinToScreen: (id) => invoke('history:float', id),
    upload: (id) => invoke('history:upload', id),
    makeGif: (id) => invoke('history:make-gif', id),
    copyLink: (id) => invoke('history:copy-link', id),
    onChanged: (handler) => on('history:changed', handler),
    // More captures have had their text read; nothing else about them changed.
    onIndexed: (handler) => on('history:indexed', handler),
  },

  // Settings
  settings: {
    get: () => invoke('settings:get'),
    failedHotkeys: () => invoke('settings:failed-hotkeys'),
    set: (patch) => invoke('settings:set', patch),
    reset: () => invoke('settings:reset'),
    chooseFolder: () => invoke('settings:choose-folder'),
    openFolder: () => invoke('settings:open-folder'),
    onChanged: (handler) => on('settings:changed', handler),
  },

  // A floating capture: see lib/pin.cjs
  pin: {
    payload: () => invoke('pin:payload'),
    moveTo: (point) => ipcRenderer.send('pin:move', point),
    zoom: (options) => invoke('pin:zoom', options),
    fade: (step) => invoke('pin:fade', step),
    copy: () => invoke('pin:copy'),
    saveAs: () => invoke('pin:save-as'),
    edit: () => ipcRenderer.send('pin:edit'),
    menu: () => ipcRenderer.send('pin:menu'),
    close: () => ipcRenderer.send('pin:close'),
  },

  // The recording control bar, which is also the recorder: see lib/recorder.cjs
  recorder: {
    onStart: (handler) => on('recorder:start', handler),
    onStop: (handler) => on('recorder:stop', handler),
    ready: (info) => ipcRenderer.send('recorder:ready', info),
    frame: (data, t) => ipcRenderer.send('recorder:frame', data, t),
    finish: (result) => ipcRenderer.send('recorder:finish', result),
    failed: (message) => ipcRenderer.send('recorder:failed', message),
    warn: (message) => ipcRenderer.send('recorder:warn', message),
    cancel: () => ipcRenderer.send('recorder:cancel'),
    // Clicks and key labels to draw into the recording: see lib/inputwatch.cjs
    onInput: (handler) => on('recorder:input', handler),
  },

  // The trimmer that can open when a recording stops: see lib/trim.cjs
  trim: {
    payload: () => invoke('trim:payload'),
    decide: (action) => invoke('trim:decide', action),
    saveVideo: (result) => invoke('trim:save-video', result),
    gifBegin: (size) => invoke('trim:gif-begin', size),
    gifFrame: (data, t) => invoke('trim:gif-frame', data, t),
    gifEnd: (info) => invoke('trim:gif-end', info),
  },

  upload: {
    destinations: () => invoke('upload:destinations'),
    importFiles: () => invoke('upload:import'),
    remove: (id) => invoke('upload:remove', id),
  },

  // Capture confirmation card
  toast: {
    onShow: (handler) => on('toast:show', handler),
    done: () => ipcRenderer.send('toast:done'),
    activate: () => ipcRenderer.send('toast:activate'),
    edit: () => ipcRenderer.send('toast:edit'),
    drag: () => ipcRenderer.send('toast:drag'),
  },

  // The hidden page that encodes and decodes WebP: see lib/codec.cjs
  codec: {
    onJob: (handler) => on('codec:job', handler),
    done: (payload) => ipcRenderer.send('codec:done', payload),
  },

  theme: {
    get: () => invoke('theme:get'),
    onChanged: (handler) => on('theme:changed', handler),
  },

  system: {
    printScreenOwner: () => invoke('system:printscreen-owner'),
    openPrintScreenSettings: () => invoke('system:open-printscreen-settings'),
  },

  app: {
    version: () => invoke('app:version'),
    quit: () => ipcRenderer.send('app:quit'),
    openExternal: (url) => invoke('app:open-external', url),
    checkForUpdates: () => invoke('app:check-updates'),
    openLogs: () => invoke('app:open-logs'),
    reportProblem: () => invoke('app:report-problem'),
  },

  // The bug report form: see lib/report.cjs
  report: {
    info: () => invoke('report:info'),
    send: (input) => invoke('report:send', input),
  },
});
