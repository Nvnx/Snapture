const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel, handler) => {
  const listener = (_event, ...args) => handler(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('nano', {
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
    activeWindow: () => invoke('capture:active-window'),
    lastRegion: () => invoke('capture:last-region'),
  },

  // Region overlay
  region: {
    onBegin: (handler) => on('region:begin', handler),
    onWindows: (handler) => on('region:windows', handler),
    ready: () => ipcRenderer.send('region:ready'),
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
    cancel: () => ipcRenderer.send('win:close'),
  },

  // History
  history: {
    list: () => invoke('history:list'),
    remove: (id, deleteFile) => invoke('history:remove', id, deleteFile),
    clear: () => invoke('history:clear'),
    open: (id) => invoke('history:open', id),
    reveal: (id) => invoke('history:reveal', id),
    copy: (id) => invoke('history:copy', id),
    edit: (id) => invoke('history:edit', id),
    onChanged: (handler) => on('history:changed', handler),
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

  // Capture confirmation card
  toast: {
    onShow: (handler) => on('toast:show', handler),
    done: () => ipcRenderer.send('toast:done'),
    activate: () => ipcRenderer.send('toast:activate'),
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
  },
});
