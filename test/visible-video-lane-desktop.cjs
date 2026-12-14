'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {app, nativeImage} = require('electron');
const {launchDesktop} = require('../src/desktop.cjs');
const {inspectAsset} = require('../src/media.cjs');
const {saveProject} = require('../src/project-format.cjs');
const {clickVisible} = require('./desktop-input.cjs');
const {ffmpeg} = require('./fixtures.cjs');

async function run() {
  const artifacts = process.env.JIAJIAN_TEST_SCREENSHOT;
  const dir = await fs.mkdtemp(path.join(artifacts ? path.dirname(artifacts) : os.tmpdir(), 'visible-lane-'));
  app.setPath('userData', dir);
  app.setPath('sessionData', dir);
  const catalog = new Map();
  for (const color of ['magenta', 'blue', 'lime', 'red']) {
    const file = path.join(dir, color + '.mp4');
    await ffmpeg(['-f', 'lavfi', '-i', 'color=' + color + ':s=320x180:r=30:d=1.5', '-c:v', 'libx264', '-threads', '1', file]);
    catalog.set(color, await inspectAsset(file, 'video'));
  }
  const clip = (id, lane, start, follows = true) => ({
    id, start: 0, end: 1.5, videoLane: lane, videoStart: start, videoDuration: 1.5,
    videoFit: 'hold', videoFollowsShot: follows,
  });
  const project = path.join(dir, '双视频轨.sdworkbench');
  await saveProject(project, {
    ratio: '16:9', resolution: 720, fps: 60, fit: 'fit', keepAudio: false,
    count: 1, priority: 'picture', narrationMode: 'segmented', musicIds: [], musicVolume: 50,
    unordered: false, useOriginal: true, useMirrors: false,
    shots: [
      [clip('magenta', 0, 0), clip('blue', 1, 0)],
      // Red was moved independently into the next shot. It still precedes lime in storage.
      [clip('magenta', 0, 1.5), clip('red', 1, 3, false), clip('lime', 1, 1.5)],
      [clip('magenta', 0, 3)],
    ],
    shotSettings: [{duration: 1.5}, {duration: 1.5}, {duration: 1.5}],
  }, catalog);
  const win = await launchDesktop({show: false, dataDirectory: path.join(dir, 'profile'),
    dialogs: {showOpenDialog: async () => ({canceled: false, filePaths: [project]})}});
  const wc = win.webContents;
  wc.setBackgroundThrottling(false);
  win.setContentSize(1400, 860);
  wc.debugger.attach();
  const read = js => wc.executeJavaScript(js, true);
  const click = selector => clickVisible(wc, selector);
  async function waitFor(check, label) {
    for (const end = Date.now() + 5000; Date.now() < end;) {
      if (await check()) return;
      await delay(30);
    }
    throw Error('预览验证超时：' + label);
  }
  const upper = '[data-lane-key="vis0"]';
  const disable = upper + ' [data-track-action="disabled"]';
  async function ruler(shot, fraction) {
    const cell = upper + ' [data-drop-shot="' + shot + '"][data-move-candidate]';
    const at = await read(`(() => {
      const c = document.querySelector(${JSON.stringify(cell)}).getBoundingClientRect();
      const r = document.querySelector('.sequence-ruler .sequence-content').getBoundingClientRect();
      return {x: c.x + c.width * ${fraction}, y: r.y + r.height / 2};
    })()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await wc.debugger.sendCommand('Input.dispatchMouseEvent', {type, ...at, button: 'left', clickCount: 1});
    }
  }
  const colors = {blue: [0, 0, 255], lime: [0, 255, 0], red: [255, 0, 0], magenta: [255, 0, 255]};
  async function expectPicture(color, action) {
    const rect = await read(`(() => {const r = document.querySelector('.preview-stage').getBoundingClientRect();
      return {x: r.x + r.width * .5, y: r.y + r.height * .43, width: 2, height: 2, scale: 1};})()`);
    let last;
    await waitFor(async () => {
      const {data} = await wc.debugger.sendCommand('Page.captureScreenshot', {clip: rect});
      const [b, g, r] = nativeImage.createFromBuffer(Buffer.from(data, 'base64')).toBitmap();
      last = [r, g, b];
      // The Windows compositor can shift saturated colors when it converts the video surface.
      return colors[color].every((target, index) => Math.abs(target - last[index]) < 85);
    }, action).catch(error => { throw Error(error.message + '，可见 RGB=' + last); });
    console.log(action + ' RGB=' + last);
  }
  try {
    await click('#home-open-project');
    await waitFor(() => read('!!document.querySelector(' + JSON.stringify(disable) + ')'), '打开工程');
    await ruler(1, .5);
    await expectPicture('magenta', '上轨开启');
    await click(disable);
    assert.equal(await read('document.querySelector(' + JSON.stringify(disable) + ').ariaPressed'), 'true');
    await ruler(2, .45);
    await expectPicture('red', '跨分镜移动的右侧片段');
    await ruler(1, .5);
    await expectPicture('lime', '向左跳回第二镜时的第二轨');
    await ruler(0, .65);
    await expectPicture('blue', '左侧第二轨');
    await click('#player-play');
    await expectPicture('lime', '连续播放进入中间片段');
    await expectPicture('red', '连续播放进入右侧片段');
  } finally {
    wc.debugger.detach();
  }
}

run().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
