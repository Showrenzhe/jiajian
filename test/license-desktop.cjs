'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow } = require('electron');
const { launchDesktop } = require('../src/desktop.cjs');
const messages = require('../src/ui/messages-zh-cn.js').license;

app.disableHardwareAcceleration();

async function until(probe, failure) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const result = await probe();
    if (result) return result;
    await delay(30);
  }
  throw Error(failure);
}

async function run() {
  const root = process.env.JIAJIAN_LICENSE_TEST_ROOT;
  assert.ok(root && path.isAbsolute(root), '请使用 test/run-desktop.cjs --scenario license-desktop.cjs');
  const valid = process.env.JIAJIAN_TEST_LICENSE;
  assert.ok(valid && process.env.JIAJIAN_TEST_PUBLIC_KEY, '测试授权夹具缺失');
  delete process.env.JIAJIAN_TEST_LICENSE;
  const profile = path.join(root, 'profile');
  const stored = path.join(profile, 'license.jjlicense');
  const validFile = path.join(root, '有效.jjlicense');
  const invalidFile = path.join(root, '签名损坏.jjlicense');
  const changed = JSON.parse(valid);
  changed.sig = (changed.sig[0] === 'A' ? 'B' : 'A') + changed.sig.slice(1);
  await fs.writeFile(validFile, valid);
  await fs.writeFile(invalidFile, JSON.stringify(changed));

  const choices = [null, invalidFile, validFile];
  const desktop = launchDesktop({ show: false, checkOnStartup: false, dataDirectory: profile,
    dialogs: { async showOpenDialog() {
      assert.ok(choices.length, '意外重复请求导入');
      const file = choices.shift();
      return file ? { canceled: false, filePaths: [file] } : { canceled: true, filePaths: [] };
    } },
  });
  const gate = await until(() => BrowserWindow.getAllWindows().find(w =>
    w.webContents.getURL().endsWith('/license.html')), '未出现授权窗口');
  const read = js => gate.webContents.executeJavaScript(js, true);
  await until(() => read("!!document.querySelector('#license-import:enabled')"), '未显示可操作的导入入口');
  assert.ok(await read("!!document.querySelector('#license-machine-code').value && !!document.querySelector('#license-gate')"));
  assert.ok(await read("!document.querySelector('#app-settings') && !window.workbench"));
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  const clickImport = () => read("document.querySelector('#license-import').click()");
  await clickImport();
  await until(() => read("!document.querySelector('#license-import').disabled"), '取消后无法重新导入');
  await clickImport();
  await until(async () => await read("document.querySelector('#license-status').textContent") === messages.reasons['bad-signature'],
    '篡改的授权没有被明确拒绝');
  await assert.rejects(fs.access(stored), { code: 'ENOENT' });
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  await clickImport();
  const win = await desktop;
  const edit = js => win.webContents.executeJavaScript(js, true);
  await until(() => edit("!!window.workbench && !!document.querySelector('#app-settings')"), '有效授权未打开工作台');
  assert.ok(!await edit("!!document.querySelector('#license-gate')"));
  assert.ok((await fs.readFile(stored, 'utf8')).trim() === valid.trim(), '导入文件未保存至隔离配置目录');
  await edit("document.querySelector('#app-settings').click()");
  await until(() => edit("!!document.querySelector('#license-settings:not([hidden])')"), '设置中未显示授权信息');
  await edit("document.querySelector('#license-settings > summary').click()");
  await until(() => edit("document.querySelector('#license-employee').textContent === 'TEST101'"), '设置中工号不正确');
  assert.equal(choices.length, 0);
  console.log('无授权时仅显示授权页；取消和无效签名均可重试，有效文件进入工作台并显示工号。');
}

const watchdog = setTimeout(() => { console.error('授权桌面测试超时'); app.exit(1); }, 45000);
run().then(() => app.exit(0), error => { console.error(error); app.exit(1); }).finally(() => clearTimeout(watchdog));
