'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, powerMonitor } = require('electron');
const { createLicenseGate } = require('../src/license-gate.cjs');

// The desktop runner gives each run a separate artifact directory.
const profile = path.join(path.dirname(process.env.JIAJIAN_TEST_SCREENSHOT), 'startup-expiry-profile');
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.disableHardwareAcceleration();

async function run() {
  await app.whenReady();
  const expiresAt = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  let status = { ok: true, daysLeft: 1, expiresAt };
  const gate = createLicenseGate({ store: { check: async () => status }, show: false });
  assert.equal(await gate.start(), true);
  const workspace = new BrowserWindow({ show: false });
  gate.attach(workspace);

  // The machine wakes across expiry before the workspace finishes its initial load.
  status = { ok: false, reason: 'expired' };
  const opened = once(app, 'browser-window-created');
  powerMonitor.emit('resume');
  const [, modal] = await opened;
  const loaded = once(modal.webContents, 'did-finish-load');
  assert.equal(modal.getParentWindow(), workspace);
  assert.equal(modal.isModal(), true);
  gate.ready();
  assert.equal(modal.isDestroyed(), false, '初始加载完成时关闭了刚打开的到期授权页');
  assert.equal(workspace.isDestroyed(), false, '授权过期时丢失了原工作台');
  assert.throws(() => gate.requireWorkspace());
  // Keep the startup assertions above in the loading window. On Windows, exiting
  // while the modal's first navigation is in flight can crash Chromium teardown.
  await loaded;
  const closed = once(workspace, 'closed');
  modal.close();
  await closed;
}

const watchdog = setTimeout(() => { console.error('启动中授权到期测试超时'); app.exit(1); }, 15_000);
run().then(() => { console.log('启动中到期时保留授权页和原工作台。'); app.exit(0); },
  error => { console.error(error); app.exit(1); }).finally(() => clearTimeout(watchdog));
