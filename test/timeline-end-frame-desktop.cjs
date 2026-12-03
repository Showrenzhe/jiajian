'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app } = require('electron');
const { launchDesktop } = require('../src/desktop.cjs');
const { inspectAsset } = require('../src/media.cjs');
const { saveProject } = require('../src/project-format.cjs');
const { clickVisible, clickStudioCommand } = require('./desktop-input.cjs');
const { ffmpeg } = require('./fixtures.cjs');

const fps = 60;
const end = 38.992;
const cut = 38;
const stamp = '00:00:38:59';

async function makeProjects(root) {
  const catalog = new Map();
  for (const [id, filename, input, video] of [
    ['upper', '上轨红色.mp4', 'color=red:s=160x90:r=60:d=39', true],
    ['lower', '下轨青蓝绿.mp4', "color=cyan:s=160x90:r=60:d=39,drawbox=c=blue:t=fill:enable='gte(n,2280)',drawbox=c=lime:t=fill:enable='eq(n,2339)'", true],
    ['voice', '口播.wav', 'sine=frequency=440:duration=38.5', false],
    ['music', '配乐.mp3', 'sine=frequency=660:duration=1', false],
  ]) {
    const file = path.join(root, filename);
    await ffmpeg(['-f', 'lavfi', '-i', input, ...(video ? ['-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast'] : []), file]);
    catalog.set(id, await inspectAsset(file, video ? 'video' : 'audio'));
  }
  const placed = (id, from, until, videoLane) => ({
    id, start: from, end: until, videoStart: from, videoDuration: until - from, videoLane, videoFit: 'hold',
  });
  const projects = [];
  for (const [name, lowerEnd] of [['旧草稿尾帧',38.991], ['一帧纯音频尾',38.967]]) {
    const file = path.join(root, name + '.sdworkbench');
    await saveProject(file, {
      shots: [[placed('upper', 0, cut, 0), placed('lower', 0, cut, 1)],
        [placed('upper', cut, end, 0), placed('lower', cut, lowerEnd, 1)]],
      shotSettings: [{duration:cut}, {duration:end-cut}], trackControls:{vis0:{hidden:true}},
      ratio:'16:9', resolution:720, fps, fit:'fit', keepAudio:false, unordered:false, useOriginal:true,
      useMirrors:false, count:1, priority:'picture', musicIds:['music'], musicVolume:50, narrationId:'voice', narrationTrim:{mode:'legacy'},
    }, catalog);
    // Open through the previous file-format migration, retaining its original placement precision.
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    saved.version = 7;
    await fs.writeFile(file, JSON.stringify(saved));
    projects.push(file);
  }
  return projects;
}

async function check() {
  const artifacts = process.env.JIAJIAN_TEST_SCREENSHOT ? path.dirname(process.env.JIAJIAN_TEST_SCREENSHOT) : path.resolve('run-data/test-artifacts');
  await fs.mkdir(artifacts, {recursive:true});
  const root = await fs.mkdtemp(path.join(artifacts, 'end-frame-'));
  const profile = path.join(root, 'profile');
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  const projects = await makeProjects(root);
  const win = await launchDesktop({show:false, dataDirectory:profile, dialogs:{
    async showOpenDialog(_window, options) {
      assert.equal(options.title, '打开工程');
      return {canceled:false, filePaths:[projects.shift()]};
    },
  }});
  const wc = win.webContents;
  win.setContentSize(1360,900);
  wc.setBackgroundThrottling(false);
  wc.setAudioMuted(true);
  wc.debugger.attach();
  const read = expression => wc.executeJavaScript(expression, true);
  const click = selector => clickVisible(wc, selector);
  const input = (command, args) => wc.debugger.sendCommand('Input.' + command, args);
  const key = async (name, code) => {
    for (const type of ['rawKeyDown','keyUp']) await input('dispatchKeyEvent',{type,key:name,code:name,windowsVirtualKeyCode:code});
  };
  async function waitFor(predicate, description) {
    for (const until = Date.now()+15000; Date.now()<until;) {
      if (await predicate()) return;
      await delay(30);
    }
    throw Error('等待超时 ' + description);
  }
  const results = [];
  const monitor = '.draft-transport-preview:not([hidden])';
  async function sample(name, color, expectedTimecode) {
    const state = () => read(`(() => {
      const m = document.querySelector('${monitor}');
      const v = m?.querySelector('video.draft-main:not([hidden])');
      const box = document.querySelector('.preview-stage').getBoundingClientRect();
      const label = m?.querySelector('span:not([hidden])');
      return {time:document.querySelector('#player-time').textContent, total:document.querySelector('#player-duration').textContent,
        label:label?.textContent || '', video:!!v, ready:!v || v.readyState>=2 && !v.seeking,
        x:Math.round(box.left+box.width*.45), y:Math.round(box.top+box.height*.4)};
    })()`);
    let detail, image, rgb, matches;
    for (const until = Date.now()+2500; Date.now()<until;) {
      detail = await state();
      if (detail.ready && detail.time === expectedTimecode) {
        image = await wc.capturePage({x:detail.x, y:detail.y, width:2, height:2});
        const [b,g,r] = image.toBitmap();
        rgb = [r,g,b];
        const high = ch => ch > 160, low = ch => ch < 85;
        matches = color === 'blank' ? !detail.video && detail.label.includes('配乐.mp3') && Math.max(...rgb)<80 :
          detail.video && !detail.label && (color==='green' ? low(r)&&high(g)&&low(b) :
          color==='blue' ? low(r)&&low(g)&&high(b) : low(r)&&high(g)&&high(b));
        if (matches) break;
      }
      await delay(45);
    }
    const row = {name, color, expectedTimecode, ...detail, rgb, matches:Boolean(matches)};
    results.push(row);
    if (!matches || name.includes('终点')) await fs.writeFile(path.join(root, name+'.png'), (await wc.capturePage()).toPNG());
    console.log(JSON.stringify(row));
  }
  async function timecode(value) {
    await click('#player-time');
    await input('insertText', {text:value});
    await key('Enter',13);
  }
  try {
    await click('#home-open-project');
    await waitFor(()=>read("!!document.querySelector('[data-control-key=\"vis1\"] [data-drop-shot=\"1\"]')"), '两轨时间线');
    await click('#track-more');
    await click('#timeline-fit');
    if (await read("document.querySelector('#track-more-options').matches(':popover-open')")) await key('Escape',27);
    await timecode('00:00:37:59');
    await sample('剪点前', 'cyan', '00:00:37:59');
    await timecode('00:00:38:00');
    await sample('剪点帧', 'blue', '00:00:38:00');
    await timecode('00:00:38:58');
    await sample('倒数第二帧', 'blue', '00:00:38:58');
    await read("document.querySelector('#timeline-clock').focus()");
    await key('ArrowRight',39);
    await sample('键盘末帧', 'green', stamp);
    const ruler = await read(`(() => {
      const ruler = document.querySelector('.sequence-ruler .sequence-content');
      const [a,b] = ruler.querySelectorAll('.sequence-tick');
      const scale = (parseFloat(b.style.left)-parseFloat(a.style.left))/Number(ruler.dataset.step);
      const rect = ruler.getBoundingClientRect();
      return {start:rect.x+scale*37.5,end:rect.x+scale*${end}+2,y:rect.y+rect.height*.5};
    })()`);
    const mouse = (type,x) => input('dispatchMouseEvent',{type,x,y:ruler.y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
    await mouse('mousePressed',ruler.start);
    await mouse('mouseMoved',ruler.end);
    await mouse('mouseReleased',ruler.end);
    await sample('标尺拖至终点', 'green', stamp);
    await timecode('00:00:38:30');
    await click('#timeline-play');
    await waitFor(()=>read("document.querySelector('#timeline-play').ariaPressed==='true'"), '开始播放');
    await waitFor(()=>read("document.querySelector('#timeline-play').ariaPressed==='false'"), '自然停止');
    await sample('自然播放终点', 'green', stamp);
    await clickStudioCommand('file','home-open-project',click);
    await waitFor(()=>read("document.querySelector('#notice').textContent.includes('一帧纯音频尾')"), '纯音频尾工程');
    await timecode(stamp);
    await sample('保留真实纯音频尾', 'blank', stamp);
    await fs.writeFile(path.join(root, 'report.json'),JSON.stringify(results,null,2));
    assert.ok(results.every(row=>row.matches && row.total===stamp),'末帧回归 ' + results.filter(row=>!row.matches || row.total!==stamp).map(row=>row.name).join('、'));
  } finally {
    win.destroy();
  }
}
check().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
