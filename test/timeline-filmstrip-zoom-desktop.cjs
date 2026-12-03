'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, realpathSync } = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app, ipcMain } = require('electron');
const { mock } = require('node:test');
const media = require('../src/media.cjs');
const { saveProject } = require('../src/project-format.cjs');
const { ffmpeg } = require('./fixtures.cjs');
const { clickVisible } = require('./desktop-input.cjs');

const colors = [
  [[255,0,0], [0,255,0], [0,0,255]],
  [[255,255,0], [255,0,255], [0,255,255]],
];
const shotSeconds = 6;
const initialShot = 17;

async function makeProject(root,project) {
  const catalog = new Map();
  for (const [lane, names] of [['red','lime','blue'],['yellow','magenta','cyan']].entries()) {
    const file = path.join(root, '轨道' + (lane + 1) + '.mp4');
    const inputs = names.flatMap(color => ['-f','lavfi','-i','color=c=' + color + ':s=192x108:r=24:d=2']);
    await ffmpeg([...inputs, '-filter_complex','[0:v][1:v][2:v]concat=n=3:v=1:a=0[out]',
      '-map','[out]','-threads','1','-c:v','libx264','-pix_fmt','yuv420p',file]);
    catalog.set('v' + lane, await media.inspectAsset(file,'video'));
  }
  const shots = Array.from({length:29}, () => [0,1].map(videoLane => ({
    id:'v' + videoLane, start:0, end:shotSeconds, videoLane,
  })));
  await saveProject(project, {shots, ratio:'16:9', resolution:720, fps:24, priority:'picture',
    fit:'fit', keepAudio:false, unordered:false, useOriginal:true, useMirrors:false,
    count:1, musicIds:[], musicVolume:50}, catalog);
}

// Use capturePage so the checks include clipping, backgrounds and compositing.
// A muted/unchosen track can be dimmer than the source video.
function matches(rgb, expected) {
  const peak = Math.max(...rgb);
  return peak > 60 && rgb.every((value, i) => Math.abs(value / peak - expected[i] / 255) < .26);
}

async function until(check, label, timeout = 15000) {
  const stop = Date.now() + timeout;
  do {
    if (await check()) return;
    await delay(45);
  } while (Date.now() < stop);
  throw Error(label);
}

async function run() {
  const root = process.env.JIAJIAN_TIMELINE_TEST_ROOT ||
    mkdtempSync(path.join(realpathSync(os.tmpdir()), 'jiajian-timeline-filmstrip-'));
  const project = path.join(root,'29镜双轨.jiajian');
  let gate, queued = 0, transientFrame, retryCount = 0;
  // A slow thumbnail service must not blank an already visible filmstrip.
  // Only the timing and one transient miss change. All image bytes, including
  // the recovered JPEG, come from the real FFmpeg / asset protocol path.
  const register = ipcMain.handle.bind(ipcMain);
  mock.method(ipcMain,'handle',(name,handle) => {
    if (name!=='workbench:clip-thumbnail') return register(name,handle);
    return register(name,async (event, request) => {
      if (gate) {queued++; await gate.promise;}
      if (transientFrame && request.id===transientFrame.id && request.time===transientFrame.time) {
        retryCount++;
        if (retryCount===1) return null;
      }
      return handle(event,request);
    });
  });
  const { launchDesktop } = require('../src/desktop.cjs');
  const win = await launchDesktop({show:false, dataDirectory:path.join(root,'profile'),
    dialogs:{showOpenDialog:async () => ({canceled:false,filePaths:[project]})}});
  mock.restoreAll();
  await makeProject(root,project);
  win.setContentSize(1400,900);
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  wc.debugger.attach();
  const read = code => wc.executeJavaScript(code,true);
  const settled = () => read('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
  const wheel = (point, deltaY) => wc.debugger.sendCommand('Input.dispatchMouseEvent',
    {type:'mouseWheel', x:point.x, y:point.y, deltaX:0, deltaY, modifiers:2});
  const geometry = shot => read(`(() => {
    const view = document.querySelector('#timeline-clock');
    const ruler = view.querySelector('.sequence-ruler .sequence-content').getBoundingClientRect();
    const bounds = view.getBoundingClientRect();
    const rows = [0,1].map(lane => {
      const block=view.querySelector('[data-lane-key="vis'+lane+'"] [data-drop-shot="${shot}"][data-move-candidate]');
      const r=block.getBoundingClientRect();
      const strip=block.querySelector('.sequence-frames').getBoundingClientRect();
      const images=[...block.querySelectorAll('.sequence-frames img[data-time]')];
      return {left:r.left, width:r.width, points:images.map((img, i) => {
        return {x:Math.round(strip.left + (i+.5)*strip.width/images.length),
          y:Math.floor(strip.top+strip.height*.67), id:img.dataset.thumb, time:Number(img.dataset.time), decoded:img.naturalWidth>0};
      })};
    });
    const next=view.querySelector('[data-lane-key="vis0"] [data-drop-shot="${shot+1}"][data-move-candidate]').getBoundingClientRect();
    return {rows, scale:(next.left-rows[0].left)/${shotSeconds}, rulerY:Math.round(ruler.top+8),
      left:bounds.left+view.querySelector('.sequence-ruler .sequence-head').getBoundingClientRect().width, right:bounds.right};
  })()`);
  async function painted(state) {
    const capture = await wc.capturePage();
    const {width,height} = capture.getSize();
    const viewport = await read('[innerWidth, innerHeight]');
    const bytes = capture.toBitmap();
    return state.rows.map(row => row.points.map(({x,y}) => {
      const col = Math.floor(x*width/viewport[0]), line = Math.floor(y*height/viewport[1]);
      const i = (line*width + col)*4;
      assert.ok(x>state.left && x<state.right && i>=0 && i+3<bytes.length,'待检测的胶片帧应在可见区域内');
      return [bytes[i+2],bytes[i+1],bytes[i]];
    }));
  }
  async function waitColors(shot, label, exact) {
    let last;
    await until(async () => {
      const state = await geometry(shot);
      last = await painted(state);
      return last.every((line,lane) => line.length>0 && line.every((rgb, index) => {
        const expectedIndex = exact ? Math.min(2, Math.floor((index + .5)*3/line.length)) : 1;
        return matches(rgb,colors[lane][expectedIndex]);
      }));
    }, label).catch(error => {throw Error(label + ' ' + JSON.stringify(last),{cause:error});});
  }
  try {
    await clickVisible(wc,'#home-open-project');
    await until(() => read("document.querySelectorAll('.sequence-video [data-move-candidate]').length===58"),'打开29镜双轨工程');

    await settled();
    await read("document.querySelector('#timeline-fit').click()");
    await settled();
    await waitColors(initialShot,'两轨最初均绘制各自的中间帧',false);
    const before = await geometry(initialShot);
    const point = {x:Math.round(before.rows[0].left+before.rows[0].width/2), y:before.rulerY};
    const anchor = (point.x-before.rows[0].left)/before.scale;
    gate = Promise.withResolvers();
    for (let turns=0; turns<12; turns++) {
      await wheel(point,-120);
      await settled();
      if ((await geometry(initialShot)).rows[0].width > 285) break;
    }
    await until(async () => (await geometry(initialShot)).rows.every(row=>row.points.length>=3) && queued>0,
      '放大两条轨道并触发实际新帧解码');
    const expanded=await geometry(initialShot);
    assert.ok(Math.abs(point.x-expanded.rows[0].left-anchor*expanded.scale)<2.1,'滚轮放大须保持鼠标下的时间');
    const pending=await painted(expanded);
    for(const [lane,line] of pending.entries()){
      assert.ok(line.every(rgb=>colors[lane].some(color=>matches(rgb,color))),
        '新画面解码期间应铺满本候选已显示的视频帧；第'+(lane+1)+'轨 '+JSON.stringify(line));
    }
    const late=expanded.rows[1].points.find(p=>!p.decoded && p.time < 2);
    assert.ok(late, '慢解码下第二轨应存在尚未加载的早期画面');
    transientFrame=late;
    gate.resolve();
    gate=undefined;
    await waitColors(initialShot,'放大后两轨应显示各自的早、中、晚源帧',true);
    await until(()=>retryCount>=2,'一次暂时提取失败后，停住鼠标也会自动重取');
    const destination=initialShot+6;
    const scrollDelta=(destination-initialShot)*shotSeconds*expanded.scale;
    await wc.debugger.sendCommand('Input.dispatchMouseEvent',
      {type:'mouseWheel',x:point.x,y:point.y,deltaX:scrollDelta,deltaY:0});
    await until(async()=>Math.abs((await geometry(destination)).rows[0].left-expanded.rows[0].left)<3,'横向滚到后面的分镜');
    await wheel(point,120); await settled();
    await wheel(point,-120); await settled();
    await until(async()=>(await geometry(destination)).rows.every(row=>row.points.length>=3),'来回缩放后两轨重新铺满');
    await waitColors(destination,'新露出的两条轨道应分别绘出正确时序的源帧',true);
    if (process.env.JIAJIAN_FILMSTRIP_SCREENSHOT) {
      await fs.writeFile(process.env.JIAJIAN_FILMSTRIP_SCREENSHOT,(await wc.capturePage()).toPNG());
    }
    console.log('29 镜双轨实窗通过，缩放等待期间保留原视频画面，瞬时提取失败后自动恢复，横滚及反向缩放后核对两轨各时间点的成像。');
  } finally {
    gate?.resolve();
    wc.debugger.detach();
  }
}
run().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
