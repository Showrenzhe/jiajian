'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { app } = require('electron');
const { launchDesktop } = require('../src/desktop.cjs');
const { saveProject } = require('../src/project-format.cjs');
const { inspectAsset } = require('../src/media.cjs');
const { ffmpeg } = require('./fixtures.cjs');
const { clickVisible, clickStudioCommand } = require('./desktop-input.cjs');

const root = process.env.JIAJIAN_STARTUP_TEST_ROOT;
const phase = process.env.JIAJIAN_STARTUP_TEST_PHASE;
const storage = "JSON.parse(localStorage.getItem('jiajian.startup-project-settings.v1'))";

async function worker() {
  const project = path.join(root, '旧工程.jiajian');
  const win = await launchDesktop({show:false, dataDirectory:path.join(root, 'profile'), dialogs:{
    async showOpenDialog(_window, options) {
      return {canceled:false, filePaths:[options.title === '打开工程' ? project : path.join(root, '样片.mp4')]};
    },
  }});
  const wc = win.webContents;
  wc.debugger.attach();
  await wc.debugger.sendCommand('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion', value:'reduce'}]});
  const click = selector => clickVisible(wc, selector);
  const read = code => wc.executeJavaScript(code, true);
  async function wait(code) {
    for (const end = Date.now() + 12000; Date.now() < end;) {
      if (await read(code)) return;
      await delay(25);
    }
    throw Error('等待失败 ' + code + ' / ' + await read('document.querySelector("#notice").textContent'));
  }
  async function change(id, value) {
    await read(`(() => {
      const field = document.querySelector(${JSON.stringify(id)});
      if (!field.checkVisibility() || field.disabled) throw Error('参数不可用 ' + field.id);
      field.value = ${JSON.stringify(value)};
      field.dispatchEvent(new Event('input', {bubbles:true}));
      field.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
  }
  async function openOld() {
    await click('#home-open-project');
    await wait('!operation && montageConfig().ratio === "1:1" && shots.length === 1');
    if (await read("document.querySelector('#editing-tour button')?.checkVisibility()")) await click('#editing-tour button');
  }
  const home = () => clickStudioCommand('file', 'title-home', click);
  const create = async () => {
    await click('#home-create');
    await wait('mode === "montage" && !operation && !projectName');
  };
  const subset = () => read(`(() => {
    const s = montageConfig();
    return [s.ratio, s.resolution, s.fps, s.subtitleStyle.size, s.narrationMode, s.musicMix.releaseMs, s.batchRandom.avoidSameOpening];
  })()`);
  const defaults = ['9:16', 1080, 60, 29, 'segmented', 330, true];
  if (phase === 'write') {
    await create();
    assert.equal(await read("document.querySelectorAll('#save-startup-settings').length"), 1);
    for (const name of ['narration', 'subtitles', 'music', 'montage', 'visual']) {
      await click('#inspector-tab-' + name);
      const visual = name === 'visual';
      assert.equal(await read("document.querySelector('#save-startup-settings').checkVisibility()"), visual, name);
      // Tab from the preceding control on the visual page, or the last control on another page.
      await read(`(() => {
        const panel = document.querySelector('[data-inspector-panel]:not([hidden])');
        const fields = [...panel.querySelectorAll('button, input, select, textarea, summary, [tabindex]')];
        fields.filter(el => el.id !== 'save-startup-settings' && el.tabIndex >= 0 &&
          !el.matches(':disabled') && el.checkVisibility()).at(-1).focus();
      })()`);
      for (const type of ['rawKeyDown', 'keyUp']) await wc.debugger.sendCommand('Input.dispatchKeyEvent',
        {type, key:'Tab', code:'Tab', windowsVirtualKeyCode:9});
      assert.equal(await read("document.activeElement.id === 'save-startup-settings'"), visual, name + ' Tab');
    }
    await change('#ratio', '9:16');
    await change('#fps', '60');
    await change('#resolution', '1080');
    await click('#inspector-tab-subtitles');
    await change('#caption-size', '29');
    await click('label:has(#caption-italic)');
    await click('#inspector-tab-narration');
    await change('#narration-mode', 'segmented');
    await click('#inspector-tab-music');
    await change('[data-mix-field="releaseMs"]', '330');
    await click('#inspector-tab-montage');
    await click('#batch-avoid-opening');
    assert.deepEqual(await subset(), defaults);
    await home();
    await openOld();
    assert.deepEqual(await subset(), ['1:1',720,24,18,'whole',300,false]);
    await change('#fps', '25');
    const saved = await read(storage);
    assert.deepEqual(Object.keys(saved).sort(), ['ratio','resolution','fps','caption-size','caption-italic','narration-mode','mix.releaseMs','batch-avoid-opening'].sort());
    assert.equal(saved.ratio, '9:16');
    assert.equal(saved.fps, '25');
    await click('#track-undo');
    await wait('montageConfig().fps === 24');
    assert.deepEqual(await read(storage), saved);
    await home();
    const draft = '.draft-open[title="旧工程"]';
    await wait('!!document.querySelector(' + JSON.stringify(draft) + ')');
    await click(draft);
    await wait('!operation && shots.length === 1 && montageConfig().ratio === "1:1"');
    assert.deepEqual(await read(storage), saved);
    await home();
    await create();
    defaults[2] = 25;
    assert.deepEqual(await subset(), defaults);
    assert.equal(await read('montageConfig().subtitleStyle.italic'), true);
    assert.equal(await read('montageConfig().shots.length'), 0);
    await home();
    await openOld();
    await click('#inspector-tab-subtitles');
    await click('#caption-presets button[title="醒目黄字"]');
    await home();
    await create();
    assert.deepEqual(await read('(() => { const {italic,textColor,size} = montageConfig().subtitleStyle; return {italic,textColor,size}; })()'),
      {italic:false,textColor:'#ffe25a',size:29});
    await change('#fps', '30');
    await click('#inspector-tab-subtitles');
    await click('#caption-size');
    for (const type of ['rawKeyDown', 'keyUp']) await wc.debugger.sendCommand('Input.dispatchKeyEvent',
      {type, modifiers:2, key:'a', code:'KeyA', windowsVirtualKeyCode:65});
    await wc.debugger.sendCommand('Input.insertText', {text:'37'});
    assert.deepEqual(await read('[document.activeElement.id, document.activeElement.value]'), ['caption-size', '37']);
  } else if (phase === 'read') {
    defaults[2] = 30;
    defaults[3] = 37;
    assert.deepEqual(await subset(), defaults, '冷启动应恢复单项记忆');
    await openOld();
    const oldSeed = await read('montageConfig().batchRandom.seed');
    await click('#save-startup-settings');
    await wait("document.querySelector('#workspace-toast').textContent.includes('已将当前工程设置保存')");
    const saved = await read(storage);
    assert.equal(saved.ratio, '1:1');
    assert.equal(saved['caption-size'], '18');
    assert.equal(saved.count, '2');
    assert.doesNotMatch(JSON.stringify(saved), /旧工程|样片|字幕内容|batch-seed|\.mp4|script|asset|source|shotIds|license/i);
    await home();
    await create();
    assert.deepEqual(await subset(), ['1:1',720,24,18,'whole',300,false]);
    assert.equal(await read('montageConfig().count'), 1);
    await click('#save-startup-settings');
    assert.equal(await read(storage + '.count'), '2');
    assert.equal(await read('!!montageConfig().timelineCaptions || montageConfig().shots.length > 0'), false);
    assert.notEqual(await read('montageConfig().batchRandom.seed'), oldSeed);
    await click('#empty-import-visual');
    await wait('shots.length === 1 && montageConfig().count === 2');
  } else {
    assert.deepEqual(await subset(), ['1:1',720,24,18,'whole',300,false]);
    assert.equal(await read('montageConfig().shots.length'), 0);
  }
  require('node:fs').writeSync(1, 'startup-settings worker passed ' + phase + '\n');
  app.quit();
}

async function orchestrate() {
  const folder = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'jiajian-startup-settings-'));
  try {
    const assetFile = path.join(folder, '样片.mp4');
    await ffmpeg(['-f','lavfi','-i','color=c=blue:s=160x90:r=24:d=1','-c:v','libx264','-threads','1',assetFile]);
    const asset = await inspectAsset(assetFile, 'video');
    await saveProject(path.join(folder, '旧工程.jiajian'), {
      shots:[[{id:'clip', start:0, end:1}]], ratio:'1:1', resolution:720, fps:24, fit:'fill', keepAudio:false,
      unordered:false, useOriginal:true, useMirrors:true, count:2, musicIds:[], musicVolume:42,
      timelineCaptions:{name:'字幕',cues:[{start:0,end:550,text:'字幕内容'}]},
    }, new Map([['clip', asset]]));
    for (const stage of ['write', 'read', 'cold']) {
      const output = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(__dirname, 'desktop-scenario.cjs')], {
          windowsHide:true, env:{...process.env, JIAJIAN_STARTUP_TEST_ROOT:folder, JIAJIAN_STARTUP_TEST_PHASE:stage},
          stdio:['ignore','pipe','pipe'],
        });
        let output = '';
        for (const stream of [child.stdout, child.stderr]) {
          stream.setEncoding('utf8');
          stream.on('data', text => { output += text; });
        }
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve(output) : reject(Error(output)));
      });
      assert.ok(output.includes('startup-settings worker passed ' + stage), output);
    }
    require('node:fs').writeSync(1, 'startup-settings: all assertions passed\n');
  } finally {
    await fs.rm(folder, {recursive:true, force:true, maxRetries:8, retryDelay:150});
  }
}

if (!root) orchestrate().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
else worker().catch(error => { console.error(error); app.exit(1); });
