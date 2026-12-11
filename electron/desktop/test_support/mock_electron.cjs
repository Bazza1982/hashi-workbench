'use strict';
// Shared mock Electron surface for the desktop host tests: only the members
// host.cjs touches while installing desktop features and serving its IPC
// channels. No real window, tray or network is involved.
function createMockElectron(userDataDir) {
  const handlers = new Map();
  let trayInstance = null;
  const appListeners = new Map();

  const mockApp = {
    getPath: () => userDataDir,
    getVersion: () => '2.0.0-test',
    isPackaged: false,
    quit() {},
    relaunch() {},
    on(name, listener) {
      const listeners = appListeners.get(name) || new Set();
      listeners.add(listener);
      appListeners.set(name, listeners);
    },
    removeListener(name, listener) { appListeners.get(name)?.delete(listener); },
  };

  const mockIpcMain = {
    handle(channel, fn) { handlers.set(channel, fn); },
    removeHandler(channel) { handlers.delete(channel); },
    on() {},
  };

  class MockTray {
    constructor() { trayInstance = this; }
    setToolTip() {}
    on() {}
    setContextMenu() {}
    destroy() {}
  }

  // Records what the main process pushes to the renderer, so tests can prove the
  // Settings page is told about browser state changes instead of polling.
  const sent = [];
  // Desktop notifications and external protocol opens are side effects of user
  // actions, so the tests record them instead of letting them escape.
  const notifications = [];
  const openedExternal = [];
  let notificationSupported = false;
  const webContents = {
    reload() {},
    send(channel, payload) { sent.push({ channel, payload }); },
    mainFrame: { url: 'http://127.0.0.1:5173/index.html' },
  };
  webContents.sender = webContents;
  const mainWindow = {
    isDestroyed: () => false,
    isMinimized: () => false,
    restore() {},
    show() {},
    hide() {},
    focus() {},
    isVisible: () => true,
    on() {},
    webContents,
  };

  class MockBrowserWindow {
    constructor() {
      this.bounds = { x: 0, y: 0, width: 100, height: 100 };
      this.webContents = { id: 1, isDestroyed: () => false, send() {}, on() {}, once() {}, setWindowOpenHandler() {} };
    }
    isDestroyed() { return false; }
    isMinimized() { return false; }
    isMaximized() { return false; }
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    showInactive() {}
    show() {}
    hide() {}
    focus() {}
    restore() {}
    destroy() {}
    close() {}
    getBounds() { return this.bounds; }
    setBounds(bounds) { Object.assign(this.bounds, bounds); }
    loadURL() { return Promise.resolve(); }
    loadFile() { return Promise.resolve(); }
    isVisible() { return true; }
    isFocused() { return false; }
    on() {}
    once() {}
    removeListener() {}
  }

  return {
    electron: {
      app: mockApp,
      BrowserWindow: MockBrowserWindow,
      WebContentsView: class {},
      ipcMain: mockIpcMain,
      session: {},
      dialog: { async showOpenDialog() { return { canceled: true }; } },
      Menu: { buildFromTemplate: (template) => ({ template }), setApplicationMenu() {} },
      Tray: MockTray,
      Notification: class {
        static isSupported() { return notificationSupported; }
        constructor(options) { this.options = options; this.handlers = new Map(); }
        on(event, listener) { this.handlers.set(event, listener); return this; }
        show() { notifications.push(this.options); }
      },
      clipboard: { text: '', writeText(value) { this.text = value; } },
      shell: {
        async openPath() { return null; },
        async openExternal(target) { openedExternal.push(target); return true; },
      },
      screen: {
        getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
        getCursorScreenPoint: () => ({ x: 0, y: 0 }),
        getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
        on() {},
        removeListener() {},
      },
    },
    handlers,
    mainWindow,
    sent,
    notifications,
    openedExternal,
    setNotificationSupported: value => { notificationSupported = value; },
    trustedEvent: { sender: webContents, senderFrame: webContents.mainFrame },
    getTrayInstance: () => trayInstance,
  };
}


module.exports = { createMockElectron };
