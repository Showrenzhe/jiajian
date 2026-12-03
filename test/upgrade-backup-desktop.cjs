'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { app, nativeTheme } = require('electron');
const { launchDesktop } = require('../src/desktop.cjs');
const { projectSpeedFormat } = require('../src/ui/messages-zh-cn.js');
const { clickVisible, followSystemTheme } = require('./desktop-input.cjs');

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.setVersion(require('../package.json').version);

async function run() {
  const root = process.env.JIAJIAN_BACKUP_TEST_ROOT || await fs.mkdtemp(path.join(os.tmpdir(), 'jiajian-backup-'));
  const profile = path.join(root, 'profile'), drafts = path.join(profile, 'drafts');
  const id = randomUUID(), file = path.join(drafts, id + '.sdworkbench');
  const backup = path.join(drafts, id + '.pre-v8.sdworkbench');
  const original = Buffer.from(JSON.stringify({
    format:'sdworkbench', version:2, assets:[],
    config:{shots:[[]], ratio:'16:9', resolution:720, fps:30, fit:'fit', count:1, keepAudio:false,
      unordered:false, useOriginal:true, useMirrors:false, musicIds:[], musicVolume:37},
    draft:{id, name:'自动保存回归', revision:4, updatedAt:'2025-01-01T00:00:00Z'},
  }, null, 2) + '\r\n');
  await fs.mkdir(drafts, {recursive:true});
  await fs.writeFile(file, original);
  const win = await launchDesktop({show:false, dataDirectory:profile});
  win.setContentSize(1366, 768);
  const wc = win.webContents;
  await followSystemTheme(wc);
  wc.setBackgroundThrottling(false);
  const read = expr => wc.executeJavaScript(expr, true);
  const click = selector => clickVisible(wc, selector);
  async function wait(expr) {
    for (const end = Date.now() + 12000; Date.now() < end;) {
      if (await read(expr)) return;
      await delay(30);
    }
    throw Error('等待界面状态超时 ' + expr);
  }
  const open = fs.open;
  let denyBackup = true;
  fs.open = async (name, ...args) => {
    if (denyBackup && typeof name === 'string' && path.dirname(name) === drafts && path.basename(name).startsWith('.backup-')) {
      throw Object.assign(Error('simulated read-only backup'), {code:'EROFS'});
    }
    return open(name, ...args);
  };
  try {
    await wait('document.querySelector(".draft-open")?.checkVisibility()');
    await click('.draft-open');
    await wait('mode === "montage" && !operation');
    assert.deepEqual(await fs.readFile(file), original);
    await assert.rejects(fs.stat(backup), {code:'ENOENT'});
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await wait('document.documentElement.dataset.theme === ' + JSON.stringify(theme));
      await click('#add-shot');
      await wait('document.querySelector("#draft-save-status").dataset.state === "error"');
      assert.equal(await read('document.querySelector("#draft-save-status").title'), projectSpeedFormat.backupFailed);
      assert.equal(await read('document.querySelector("#workspace-toast-message").innerText'), projectSpeedFormat.backupFailed);
      assert.ok(await read('document.querySelector("#workspace-toast").checkVisibility()'));
      assert.deepEqual(await fs.readFile(file), original);
      await assert.rejects(fs.stat(backup), {code:'ENOENT'});
      if (process.env.JIAJIAN_TEST_SCREENSHOT) {
        const png = process.env.JIAJIAN_TEST_SCREENSHOT.replace(/\.png$/, '-' + theme + '.png');
        await fs.writeFile(png, (await wc.capturePage()).toPNG());
      }
    }
    denyBackup = false;
    wc.debugger.attach();
    for (const type of ['rawKeyDown', 'keyUp']) {
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', {type, key:'s', code:'KeyS', windowsVirtualKeyCode:83, modifiers:2});
    }
    wc.debugger.detach();
    await wait('document.querySelector("#draft-save-status").dataset.state === "saved"');
    assert.ok(await read('document.querySelector("#workspace-toast").hidden'));
    assert.deepEqual(await fs.readFile(backup), original);
    const saved = JSON.parse(await fs.readFile(file));
    assert.equal(saved.version, 8);
    assert.equal(saved.draft.revision, 5);
    assert.equal(saved.config.shots.length, 3);
    assert.equal(saved.config.musicVolume, 37);
    assert.equal((await read('workbench.listDrafts()')).length, 1);
    console.log('旧草稿自动备份失败提示、保留修改、重试升级、逐字节备份及明暗紧凑窗口均通过。');
  } finally {
    fs.open = open;
    win.destroy();
  }
}
run().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
