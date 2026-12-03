'use strict';

const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {setTimeout: delay} = require('node:timers/promises');
const {app, nativeTheme} = require('electron');
const {launchDesktop} = require('../src/desktop.cjs');
const { clickVisible, followSystemTheme, clickStudioCommand } = require('./desktop-input.cjs');

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.setVersion(require('../package.json').version);
app.on('before-quit', event => event.preventDefault());

async function run() {
  const root = process.env.JIAJIAN_NEWER_TEST_ROOT || await fs.mkdtemp(path.join(os.tmpdir(), 'jiajian-newer-'));
  const profile = path.join(root, 'profile'), drafts = path.join(profile, 'drafts');
  const id = randomUUID(), draftFile = path.join(drafts, id + '.sdworkbench');
  const unknownId = randomUUID(), unknownDraft = path.join(drafts, unknownId + '.sdworkbench');
  const unknownBytes = Buffer.from(JSON.stringify({format:'sdworkbench', version:10, projectInfo:{}}));
  const newer = path.join(root, '新版工程.jiajian'), older = path.join(root, '原剪辑.jiajian');
  const future = Buffer.from(JSON.stringify({format:'sdworkbench', version:9, config:{future:true},
    draft:{id, name:'协作剪辑草稿', revision:7, updatedAt:'2025-01-01T00:00:00Z'}}, null, 2));
  const legacy = Buffer.from(JSON.stringify({format:'sdworkbench', version:2, assets:[],
    config:{shots:[[]], ratio:'16:9', resolution:720, fps:30, fit:'fit', count:1, keepAudio:false,
      unordered:false, useOriginal:true, useMirrors:false, musicIds:[], musicVolume:37}}));
  await fs.mkdir(drafts, {recursive:true});
  await fs.writeFile(draftFile, future);
  await fs.writeFile(unknownDraft, unknownBytes);
  await fs.writeFile(newer, future);
  await fs.writeFile(older, legacy);
  const selections = [null, newer, older, newer];
  const win = await launchDesktop({show:false, dataDirectory:profile, dialogs:{
    showOpenDialog(_win, options) {
      assert.equal(options.title, '打开工程');
      assert.ok(selections.length);
      const file = selections.shift();
      return {canceled:!file, filePaths:file ? [file] : []};
    },
  }});
  win.setContentSize(1366, 768);
  const wc = win.webContents;
  await followSystemTheme(wc);
  wc.setBackgroundThrottling(false);
  const read = expr => wc.executeJavaScript(expr, true);
  const click = selector => clickVisible(wc, selector);
  async function wait(expr) {
    for (const end = Date.now() + 15000; Date.now() < end;) {
      if (await read(expr)) return;
      await delay(40);
    }
    throw Error('等待界面状态超时 ' + expr);
  }
  const message = JSON.stringify('此工程由更高版本的佳剪保存，请升级佳剪后再打开');
  const homeError = 'mode === "home" && !operation && $("#home-project-status").checkVisibility() && $("#home-project-status").innerText === ' + message;
  async function screenshot(theme) {
    nativeTheme.themeSource = theme;
    await wait('!document.documentElement.hasAttribute("data-theme-changing") && document.documentElement.dataset.theme === ' + JSON.stringify(theme));
    if (process.env.JIAJIAN_TEST_SCREENSHOT) {
      const png = process.env.JIAJIAN_TEST_SCREENSHOT.replace(/\.png$/, '-' + theme + '.png');
      await fs.writeFile(png, (await wc.capturePage()).toPNG());
    }
  }
  try {
    await wait('$(".draft-open")?.checkVisibility()');
    const unknownCard = '.draft-open[data-draft-id="' + unknownId + '"]';
    assert.equal(await read('document.querySelector(' + JSON.stringify(unknownCard) + ').title'), '新版草稿');
    await click(unknownCard);
    await wait(homeError);
    await click('.draft-open[data-draft-id="' + id + '"]');
    await wait(homeError);
    await screenshot('dark');
    await click('#home-open-project');
    await wait('!operation && $("#home-project-status").hidden');
    await click('#home-open-project');
    await wait(homeError);
    await screenshot('light');
    await click('#home-open-project');
    await wait('mode === "montage" && !operation && !document.documentElement.classList.contains("workspace-transitioning")');
    assert.equal(await read('projectName'), '原剪辑');
    await click('#add-shot');
    await wait('$("#draft-save-status").dataset.state === "saved"');
    const state = '({name:projectName, token:projectToken, config:montageConfig()})';
    const current = await read(state);
    assert.equal(current.config.shots.length, 2);
    assert.ok(current.token);
    await clickStudioCommand('file','home-open-project',click);
    await wait('!operation && $("#notice").checkVisibility() && $("#notice").innerText === ' + message);
    assert.deepEqual(await read(state), current);
    wc.debugger.attach();
    for (const type of ['rawKeyDown', 'keyUp']) {
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', {type, key:'s', code:'KeyS', windowsVirtualKeyCode:83, modifiers:2});
    }
    wc.debugger.detach();
    await wait('!operation && $("#notice").innerText.includes("工程已保存：原剪辑")');
    assert.equal(JSON.parse(await fs.readFile(older)).config.shots.length, 2);
    assert.deepEqual(await fs.readFile(path.join(root, '原剪辑.pre-v8.jiajian')), legacy);

    const saved = (await read('workbench.listDrafts()')).find(row => row.id !== id && row.id !== unknownId);
    assert.ok(saved);
    const active = path.join(drafts, saved.id + '.sdworkbench');
    const doc = JSON.parse(await fs.readFile(active));
    const upgraded = Buffer.from(JSON.stringify({...doc, version:doc.version + 1}));
    await fs.writeFile(active, upgraded);
    await click('#add-shot');
    await wait('$("#draft-save-status").dataset.state === "error" && $("#draft-save-status").title === ' + message);
    assert.equal(await read('shots.length'), 3);
    assert.deepEqual(await fs.readFile(active), upgraded);
    assert.deepEqual(await fs.readFile(draftFile), future);
    assert.deepEqual(await fs.readFile(unknownDraft), unknownBytes);
    assert.deepEqual(await fs.readFile(newer), future);
    assert.equal(selections.length, 0);
    console.log('高版本工程与草稿提示、取消及重选、原剪辑保存、自动保存冲突和明暗紧凑窗口均通过。');
  } finally {
    win.destroy();
  }
}

run().then(() => app.exit(0), error => {console.error(error); app.exit(1);});
