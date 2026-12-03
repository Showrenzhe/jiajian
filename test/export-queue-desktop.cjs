'use strict';

const assert = require('node:assert/strict');
const { spawn, execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const { mkdirSync, mkdtempSync, realpathSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { app, nativeTheme } = require('electron');
const { launchDesktop } = require('../src/desktop.cjs');
const { saveProject } = require('../src/project-format.cjs');
const { inspectAsset } = require('../src/media.cjs');
const { mediaTool } = require('../src/media-tool.cjs');
const { fixtures, ffmpeg } = require('./fixtures.cjs');
const { clickVisible, openExportSheet, followSystemTheme } = require('./desktop-input.cjs');

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.setVersion(require('../package.json').version);
const temporaryParent = realpathSync(os.tmpdir());
const phase = process.env.JIAJIAN_EXPORT_PHASE;
if (phase && !['start', 'crash', 'resume'].includes(phase)) throw Error('未知的导出验收步骤。');
const root = phase
  ? process.env.JIAJIAN_EXPORT_TEST_ROOT
  : mkdtempSync(path.join(temporaryParent, 'jiajian-export-desktop-'));
const profile = path.join(root, phase ? 'profile' : 'runner');
mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.setPath('sessionData', profile);

async function seedDraft(root) {
  const files = await fixtures(root);
  const assets = new Map(
    await Promise.all(
      ['red', 'blue', 'green', 'still'].map(async (id) => [
        id,
        await inspectAsset(files[id], id === 'still' ? 'image' : 'video'),
      ]),
    ),
  );
  const directory = path.join(root, 'profile', 'drafts');
  await fs.mkdir(directory, { recursive: true });
  const id = randomUUID(),
    file = path.join(directory, id + '.sdworkbench');
  await saveProject(
    file,
    {
      shots: [
        ['red', 'blue', 'still'].map((id) => ({ id, start: 0, end: 0.5 })),
        [{ id: 'green', start: 0, end: 0.5 }],
      ],
      fps: 60,
      ratio: '16:9',
      resolution: 720,
      fit: 'fit',
      count: 3,
      keepAudio: false,
      priority: 'picture',
      useOriginal: true,
      useMirrors: false,
      unordered: false,
      musicIds: [],
      musicVolume: 30,
    },
    assets,
  );
  const doc = JSON.parse(await fs.readFile(file, 'utf8'));
  doc.version = 7;
  doc.draft = { id, name: '三色片段', revision: 1, updatedAt: new Date().toISOString() };
  await fs.writeFile(file, JSON.stringify(doc));
}

async function scenario(root, phase) {
  const output = path.join(root, '成片');
  if (phase === 'crash') {
    require('node:test').mock.method(require('../src/media.cjs'), 'renderExportFile', async (_plan, file) => {
      const { name } = JSON.parse(await fs.readFile(path.join(root, 'first.json'), 'utf8'));
      const bytes = await fs.readFile(path.join(output, name));
      await fs.writeFile(file, bytes.subarray(0, Math.floor(bytes.length / 2)), { flag: 'wx' });
      // The parent terminates this Electron process while a real MP4 prefix is
      // in its owned work directory. No JS cleanup or queue shutdown can run.
      process.send({ partial: true });
      await new Promise(() => {});
    });
  }
  const win = await launchDesktop({
    show: false,
    dataDirectory: path.join(root, 'profile'),
    dialogs: {
      async showOpenDialog(_window, { title }) {
        assert.equal(title, '选择导出目录');
        return { canceled: false, filePaths: [output] };
      },
    },
  });
  win.setContentSize(1366, 768);
  win.show();
  win.focus();
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  wc.debugger.attach();
  const read = (expr) => wc.executeJavaScript(expr, true);
  await read(`window.exportClickTrace={};
    for(const type of ['pointerdown','click']) document.addEventListener(type, event=>{
      if(!event.isTrusted) return;
      const trace=window.exportClickTrace;
      trace[type]={
        matches:event.composedPath().some(node=>node.matches?.(trace.selector || ':not(*)')),
        target:event.target.id || event.target.className || event.target.tagName,
        x:event.clientX, y:event.clientY
      };
    }, true);`);
  async function wait(expr, timeout = 45000) {
    for (const deadline = Date.now() + timeout; Date.now() < deadline;) {
      if (await read('Boolean(' + expr + ')')) return;
      await delay(30);
    }
    const state = await read(
      '["#notice","#draft-status-title","#draft-status-detail","#output-status","#export-settings-status","#results","#export-resume-results"].map(s=>document.querySelector(s)?.textContent).join(" / ")',
    );
    throw Error('等待超时 ' + expr + ' / ' + state);
  }
  async function click(selector) {
    for (const deadline = Date.now() + 5000; ;) {
      try {
        await read(
          'window.exportClickTrace = {selector:' +
            JSON.stringify(selector) +
            ', expectClick:document.querySelector(' +
            JSON.stringify(selector) +
            ')?.matches("button, input[type=checkbox], [role=option]")}',
        );
        await clickVisible(wc, selector, 'left', { stableFrames: 3 });
        const trace = await read('new Promise(resolve=>requestAnimationFrame(()=>resolve(window.exportClickTrace)))');
        assert.ok(trace.pointerdown?.matches, '指针实际按下的控件不符 ' + JSON.stringify(trace));
        if (trace.expectClick) assert.ok(trace.click?.matches, '点击未送达目标控件 ' + JSON.stringify(trace));
        return;
      } catch (error) {
        if (!error.message.includes('无法点击可见的控件') || Date.now() > deadline) throw error;
      }
      await delay(40);
    }
  }
  const movies = async () => {
    const files = await fs.readdir(output);
    assert.ok(files.every(name => name.endsWith('.mp4')), '输出目录只保留最终 MP4');
    return files.sort();
  };
  const hash = async (file) =>
    createHash('sha256')
      .update(await fs.readFile(path.join(output, file)))
      .digest('hex');
  if (phase === 'start') {
    await wait('document.querySelector(".draft-open")');
    await click('.draft-open');
    await wait('mode==="montage" && !operation && !document.querySelector("#prepare-preview").disabled');
    await wait('!document.documentElement.classList.contains("workspace-transitioning")');
    if (await read('document.querySelector("#editing-tour button")?.checkVisibility()'))
      await click('#editing-tour button');
    await followSystemTheme(wc,click);
    await openExportSheet(wc,click);
    await click('#prepare-preview');
    await wait('!operation && previewBatch?.entries.length===3');
    await click('.batch-entry[data-index="0"] .batch-select');
    await wait('previewBatch.selected.size===2 && !previewBatch.selected.has(0)');
    const identity = () =>
      read('({id:previewBatch.id,selected:[...previewBatch.selected],entries:previewBatch.entries})');
    const before = await identity();
    await click('#batch-sort');
    for(const [type,key,code,vk] of [['rawKeyDown','End','End',35],['keyUp','End','End',35],['rawKeyDown','Enter','Enter',13],['keyUp','Enter','Enter',13]]) {
      await wc.debugger.sendCommand('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:vk});
    }
    await wait('document.querySelector("#batch-sort").value==="reuse"');
    const ranks=await read('[...document.querySelectorAll("#preview-batch-list .batch-entry")].map(row=>previewBatch.entries[Number(row.dataset.index)].reuse.percent)');
    assert.deepEqual(ranks,[...ranks].sort((a,b)=>a-b));
    assert.deepEqual(await identity(),before,'排序保留勾选的两个组合和未勾选的一条');
    assert.equal(before.selected.length, 2);
    await click('.batch-entry[data-index="1"] .preview-composition');
    await wait('!operation && document.querySelector("#ce-player").videoWidth===1280');
    await click('#ce-settings');
    await wait('!document.querySelector("#export-preferences").disabled');
    assert.equal(await read('document.querySelector("#export-preset").value'), 'project');
    const options = await read('[...document.querySelector("#export-preset").options].map(o => [o.value, o.text])');
    assert.deepEqual(options, [
      ['project', '沿用工程 · 保持工程帧率'],
      ['portrait1080', '竖屏 1080p · 30 帧/秒'],
      ['landscape1080', '横屏 1080p · 30 帧/秒'],
      ['landscape4k', '横屏 4K · 30 帧/秒'],
      ['square1080', '方形 1080p · 30 帧/秒'],
    ]);
    assert.match(await read('document.querySelector("#export-output-format").textContent'), /1280 × 720 · 60 帧\/秒/);
    await click('#export-preset');
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'End',
      code: 'End',
      windowsVirtualKeyCode: 35,
    });
    await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'End',
      code: 'End',
      windowsVirtualKeyCode: 35,
    });
    for (const type of ['rawKeyDown', 'keyUp'])
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
        type,
        key: 'Enter',
        code: 'Enter',
        windowsVirtualKeyCode: 13,
      });
    await wait('document.querySelector("#export-preset").value==="square1080"');
    assert.match(await read('document.querySelector("#export-output-format").textContent'), /1080 × 1080 · 30 帧\/秒/);
    await click('#export-concurrency');
    await read('document.querySelector("#export-concurrency").select()');
    await wc.debugger.sendCommand('Input.insertText', { text: '1' });
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await wait(
        'document.documentElement.dataset.theme===' +
          JSON.stringify(theme) +
          ' && !document.documentElement.hasAttribute("data-theme-changing")',
      );
      await read(
        'Promise.allSettled(document.querySelector("#export-settings-dialog").getAnimations().map(a => a.finished)).then(() => true)',
      );
      const reachable = await read(
        '[...document.querySelectorAll("#export-preferences :is(input,select), #export-settings-save, #export-settings-preview")].every(el=>{const r=el.getBoundingClientRect();return el.checkVisibility() && r.top>=0 && r.bottom<=768 && r.right<=1366 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})',
      );
      assert.ok(reachable, '设置和操作在 1366 × 768 窗口内可点击');
      if (process.env.JIAJIAN_EXPORT_EVIDENCE) {
        const dir = process.env.JIAJIAN_EXPORT_EVIDENCE;
        await fs.mkdir(dir, { recursive: true });
        await read('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const image = await win.capturePage();
        assert.deepEqual(image.getSize(), { width: 1366, height: 768 });
        await fs.writeFile(path.join(dir, 't22-export-' + theme + '.png'), image.toPNG());
      }
    }
    await click('#export-settings-preview');
    await wait(
      '!operation && document.querySelector("#ce-player").videoWidth===1080 && document.querySelector("#ce-player").videoHeight===1080',
    );
    assert.deepEqual(await identity(), before);
    assert.equal(await read('window.workbench.getExportQueue().then(q=>q.batches.length)'), 0);
    assert.match(await read('document.querySelector("#start-export").textContent'), /导出已选/);
    await click('#start-export');
    await wait('operation==="export" && /已保存 1 条/.test(document.querySelector("#output-status").textContent)');
    await click('#cancel-export');
    await wait('!operation && /已取消.*已保存 1 条/.test(document.querySelector("#output-status").textContent)');
    const first = await movies();
    assert.equal(first.length, 1);
    await fs.writeFile(path.join(root, 'first.json'), JSON.stringify({ name: first[0], hash: await hash(first[0]) }));
    await click('#ce-settings');
    await wait('document.querySelector("#export-queue-list button")?.checkVisibility()');
    assert.match(await read('document.querySelector("#export-queue-list").textContent'), /上次已完成 1 \/ 2 条，继续时复核/);
    if (process.env.JIAJIAN_EXPORT_EVIDENCE) {
      for (const theme of ['light', 'dark']) {
        nativeTheme.themeSource = theme;
        await wait('document.documentElement.dataset.theme===' + JSON.stringify(theme) +
          ' && !document.documentElement.hasAttribute("data-theme-changing")');
        const screenshot = await win.capturePage();
        assert.deepEqual(screenshot.getSize(), { width: 1366, height: 768 });
        await fs.writeFile(path.join(process.env.JIAJIAN_EXPORT_EVIDENCE, 'resume-' + theme + '.png'), screenshot.toPNG());
      }
    }
    await click('#export-settings-close');
  } else if (phase === 'crash') {
    await wait('!document.querySelector("#export-recovery-entry").hidden');
    await click('#export-recovery-entry');
    await wait('document.querySelector("#export-queue-list button:enabled")?.checkVisibility()');
    await click('#export-queue-list button');
    await new Promise(() => {});
  } else {
    await wait('!document.querySelector("#export-recovery-entry").hidden');
    await click('#app-settings');
    await click('#app-export-settings');
    await wait('!document.querySelector("#export-preferences").disabled');
    assert.deepEqual(await read('["#export-preset","#export-concurrency"].map(s=>document.querySelector(s).value)'), [
      'square1080',
      '1',
    ]);
    await click('#export-settings-close');
    await click('.studio-settings-close');
    await click('.studio-home-links [data-command=command-palette-entry]');
    await wait('document.activeElement.id==="palette-query"');
    await wc.debugger.sendCommand('Input.insertText', { text: '继续导出' });
    await wait('document.querySelector("#palette-results [role=option]")?.textContent.includes("导出设置与队列")');
    await click('#palette-results [role=option]');
    await wait('document.querySelector("#export-settings-dialog").open');
    for (const type of ['rawKeyDown', 'keyUp'])
      await wc.debugger.sendCommand('Input.dispatchKeyEvent', {
        type,
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
      });
    await wait('!document.querySelector("#export-settings-dialog").open');
    // The frozen queue can still run when the separate preference record cannot be read.
    await fs.writeFile(path.join(root, 'profile', 'export-settings.json'), '[]');
    // At the instant of reopening, no control from a previous queue read can accept input.
    await read(`document.querySelector('#export-settings-dialog').addEventListener('beforetoggle',event=>{
      if(event.newState==='open') window.staleResumeButton=!!document.querySelector('#export-queue-list button:enabled');
    },{once:true})`);
    await click('#export-recovery-entry');
    assert.equal(await read('window.staleResumeButton'), false);
    await wait(
      'document.querySelector("#export-output-format").textContent.includes("导出设置无效") && document.querySelector("#export-preferences").disabled',
    );
    await wait('document.querySelector("#export-queue-list button:enabled")?.checkVisibility()');
    await read(
      'Promise.allSettled(document.querySelector("#export-settings-dialog").getAnimations().map(a=>a.finished)).then(()=>true)',
    );
    assert.match(await read('document.querySelector("#export-queue-list").textContent'), /已完成 1 \/ 2/);
    await click('#export-queue-list button');
    await wait('!operation && document.querySelector("#export-settings-status").textContent.includes("导出完成")');
    assert.match(await read('document.querySelector("#export-resume-results").textContent'), /软件 x264/);
    await wait(
      'document.querySelector("#export-recovery").hidden && document.querySelector("#export-recovery-entry").hidden',
    );
    const first = JSON.parse(await fs.readFile(path.join(root, 'first.json'), 'utf8'));
    assert.equal(await hash(first.name), first.hash);
    const outputs = await movies();
    assert.equal(outputs.length, 2);
    for (const name of outputs) {
      const file = path.join(output, name);
      const { stdout } = await promisify(execFile)(
        mediaTool('ffprobe'),
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=width,height,r_frame_rate,nb_frames',
          '-of',
          'json',
          file,
        ],
        { windowsHide: true },
      );
      const stream = JSON.parse(stdout).streams[0];
      assert.deepEqual(
        [stream.width, stream.height, stream.r_frame_rate, Number(stream.nb_frames)],
        [1080, 1080, '30/1', 30],
      );
      const frames = await ffmpeg([
        '-i',
        file,
        '-vf',
        "select='eq(n,14)+eq(n,15)',crop=2:2,format=rgb24",
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo',
        'pipe:1',
      ]);
      assert.equal(frames.length, 24);
      assert.ok(frames[1] < Math.max(frames[0], frames[2]), '前段为红、蓝或紫色');
      assert.ok(frames[13] > Math.max(frames[12], frames[14]), '第 16 帧起为绿色');
    }
    await click('#export-settings-close');
    await wait('document.querySelectorAll("#history-list li").length===2');
  }
  process.send({ completed: phase });
  win.destroy();
}

async function run() {
  if (phase) return scenario(root, phase);
  try {
    await fs.mkdir(path.join(root, '成片'));
    await seedDraft(root);
    for (const phase of ['start', 'crash', 'resume']) {
      await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [__filename], {
          env: { ...process.env, JIAJIAN_EXPORT_PHASE: phase, JIAJIAN_EXPORT_TEST_ROOT: root },
          stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
          windowsHide: true,
        });
        let killedWhileWriting = false, completed = false;
        const deadline = setTimeout(() => child.kill('SIGKILL'), 120000);
        child.once('message', message => {
          if (phase === 'crash' && message?.partial === true) killedWhileWriting = child.kill('SIGKILL');
          else completed = message?.completed === phase;
        });
        child.once('error', error => { clearTimeout(deadline); reject(error); });
        child.once('exit', (code, signal) => {
          clearTimeout(deadline);
          const ok = phase === 'crash' ? killedWhileWriting && (signal === 'SIGKILL' || code !== 0) : completed && code === 0;
          if (ok) resolve();
          else reject(Error('导出桌面验收 ' + phase + ' 退出码 ' + code));
        });
      });
    }
  } finally {
    const actual = await fs.realpath(root);
    assert.equal(path.dirname(actual), temporaryParent);
    assert.ok(path.basename(actual).startsWith('jiajian-export-desktop-'));
    await fs.rm(actual, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
}

run().then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
