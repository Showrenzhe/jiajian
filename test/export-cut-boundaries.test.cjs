'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { inspectAsset, planMontage, renderExportFile } = require('../src/media.cjs');
const { applyExportPreset } = require('../src/export-presets.cjs');
const { ffmpeg } = require('./fixtures.cjs');

test('60 fps placements touching on a half-frame cut stay continuous at 30 fps and preserve an explicit one-frame gap', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jiajian-cut-boundary-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const catalog = new Map();
  for (const [id, color] of [['a', 'red'], ['b', 'lime']]) {
    const file = path.join(directory, id + '.mp4');
    await ffmpeg(['-f', 'lavfi', '-i', 'color=c=' + color + ':s=64x64:r=60:d=2',
      '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', file]);
    catalog.set(id, await inspectAsset(file, 'video'));
  }
  const shot = (id, startFrame, spanFrames) => [{
    id, start: 0, end: spanFrames / 60, videoStart: startFrame / 60, videoWindow: spanFrames / 60,
  }];
  // 1006/60 + 73/60 and 1079/60 describe the same cut, with opposite binary rounding errors.
  const [plan] = planMontage({
    shots: [shot('a', 1006, 73), shot('b', 1079, 60), shot('a', 1141, 30)],
    ratio: '9:16', resolution: 720, fps: 60, fit: 'fill', keepAudio: false,
    unordered: false, useOriginal: true, useMirrors: false, musicIds: [], count: 1,
  }, catalog);
  const preset = applyExportPreset(plan, 'portrait1080');
  assert.equal(preset.fps, 30);
  assert.deepEqual(preset.size, [1080, 1920]);
  const output = path.join(directory, 'cut.mp4');
  // Scaling the portrait canvas down keeps the same timestamps and makes the render inexpensive.
  await renderExportFile({ ...preset, size: [72, 128] }, output);
  const encoded = await inspectAsset(output, 'video');
  assert.ok(Math.abs(encoded.fps - 30) < .001, 'encoded video frame rate: ' + encoded.fps);
  const rgb = await ffmpeg(['-i', output, '-map', '0:v:0', '-vf', 'scale=1:1', '-fps_mode', 'passthrough',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
  const colors = [];
  for (let i = 0; i < rgb.length; i += 3) {
    const [r, g, b] = rgb.subarray(i, i + 3);
    colors.push(r > 200 && g < 30 && b < 30 ? 'red' : g > 200 && r < 30 && b < 30 ? 'green' :
      Math.max(r, g, b) < 20 ? 'black' : [r, g, b].join(','));
  }
  await t.test('adjacent clips cover frames 537–541', () => {
    assert.deepEqual(colors.slice(537, 542), ['red', 'red', 'red', 'green', 'green']);
  });
  await t.test('a deliberate gap leaves only frame 570 empty', () => {
    assert.deepEqual(colors.slice(568, 573), ['green', 'green', 'black', 'red', 'red']);
  });
});
