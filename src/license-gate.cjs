'use strict';

const { app, BrowserWindow, clipboard, ipcMain, powerMonitor } = require('electron');
const { createExpiryTimer } = require('./license-store.cjs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const messages = require('./ui/messages-zh-cn.js').license;

const gateFile = path.join(__dirname, 'ui', 'license.html');
const gateUrl = pathToFileURL(gateFile).href;

function createLicenseGate({ store, dialogs, show, workbenchPage }) {
  let workspace;
  let gate;
  let checkInProgress = false;
  let restricted = true;
  let initialStatus;
  let reason = 'missing';
  const expiry = createExpiryTimer(recheck);

  function restrict(status) {
    restricted = true;
    reason = status.reason;
    expiry.cancel();
    void displayGate();
  }

  async function recheck() {
    const status = await store.check();
    if (!workspace || workspace.isDestroyed()) return;
    if (status.ok) authorize(status);
    else restrict(status);
  }

  function closeGate() {
    if (gate && !gate.window.isDestroyed()) gate.window.destroy();
  }

  function displayGate() {
    if (gate) {
      if (show) gate.window.focus();
      return gate.ready;
    }
    const window = new BrowserWindow({
      width: 500, height: 390, minWidth: 420, minHeight: 340, show: false,
      title: messages.title, autoHideMenuBar: true,
      ...(workspace && { parent: workspace, modal: true }),
      webPreferences: { preload: path.join(__dirname, 'license-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    let finish;
    const ready = new Promise(resolve => { finish = resolve; });
    gate = { window, ready, finish };
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.on('will-attach-webview', event => event.preventDefault());
    window.once('closed', () => {
      gate = undefined;
      finish(null);
      // Keep the editor's existing save/close handshake when activation is cancelled.
      if (restricted && workspace && !workspace.isDestroyed()) workspace.close();
    });
    window.once('ready-to-show', () => { if (show && !window.isDestroyed()) window.show(); });
    window.loadFile(gateFile).catch(() => { if (!window.isDestroyed()) window.destroy(); });
    return ready;
  }

  function authorize(result) {
    restricted = false;
    if (workspace) expiry.schedule(result.expiresAt);
    if (!gate) return;
    gate.finish(result);
    // During initial launch keep one window alive until the workbench is ready.
    if (workspace) closeGate();
  }

  function register(channel, action) {
    ipcMain.handle(channel, async event => {
      const frame = event.senderFrame;
      const fromGate = gate && event.sender === gate.window.webContents && frame?.url === gateUrl;
      const fromWorkspace = workspace && !workspace.isDestroyed() && event.sender === workspace.webContents && frame?.url === workbenchPage;
      if ((!fromGate && !fromWorkspace) || frame.parent) return { ok: false, error: messages.reasons['storage-error'] };
      try {
        return { ok: true, value: await action(fromGate ? gate.window : workspace) };
      } catch {
        return { ok: false, error: messages.reasons['storage-error'] };
      }
    });
  }

  register('license:status', async owner => {
    const status = await store.check();
    if (status.ok) authorize(status);
    else if (owner === workspace) restrict(status);
    return status;
  });
  register('license:copy-machine-code', async () => {
    const { machineCode } = await store.check();
    if (!machineCode) throw Error(messages.machineUnavailable);
    clipboard.writeText(machineCode);
    return true;
  });
  register('license:import', async owner => {
    if (checkInProgress) return null;
    checkInProgress = true;
    try {
      const selection = await dialogs.showOpenDialog(owner, {
        title: messages.importFile, filters: [{ name: messages.fileType, extensions: ['jjlicense'] }], properties: ['openFile'],
      });
      if (selection.canceled || !selection.filePaths[0] || owner.isDestroyed()) return null;
      const status = await store.importFile(selection.filePaths[0]);
      if (status.ok) authorize(status);
      return status;
    } finally {
      checkInProgress = false;
    }
  });

  const focusGate = () => {
    if (gate && !gate.window.isDestroyed()) {
      if (gate.window.isMinimized()) gate.window.restore();
      gate.window.focus();
    }
  };
  app.on('second-instance', focusGate);

  return {
    async start() {
      initialStatus = await store.check();
      if (!initialStatus.ok) initialStatus = await displayGate();
      if (!initialStatus) return false;
      restricted = false;
      return true;
    },
    attach(window) {
      workspace = window;
      expiry.schedule(initialStatus.expiresAt);
      powerMonitor.on('resume', recheck);
      window.on('focus', () => { if (expiry.due()) void recheck(); });
      window.once('closed', () => {
        workspace = undefined;
        expiry.cancel();
        powerMonitor.off('resume', recheck);
        app.off('second-instance', focusGate);
        closeGate();
      });
    },
    ready() {
      if (restricted || !workspace || workspace.isDestroyed()) return;
      closeGate();
      if (show && initialStatus.daysLeft <= 14) {
        void dialogs.showMessageBox(workspace, { type: 'info', title: messages.info, message: messages.expirySoon(initialStatus.daysLeft) });
      }
    },
    async beforeExport() {
      const status = await store.check();
      if (status.ok) { authorize(status); return; }
      restrict(status);
      throw Error(messages.reasons[status.reason]);
    },
    requireWorkspace() {
      if (!restricted) return;
      void displayGate();
      throw Error(messages.reasons[reason]);
    },
  };
}

module.exports = { createLicenseGate };
