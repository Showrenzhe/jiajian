'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { inspectAsset, renderExportFile } = require('../src/media.cjs');
const { prepareMontagePlans } = require('../src/preview-plans.cjs');
const { applyExportPreset } = require('../src/export-presets.cjs');
const { ffmpeg } = require('./fixtures.cjs');

test('an isolated dark source tail at a hard cut is repaired without shifting sound or flattening fades', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jiajian-dark-tail-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const catalog = new Map();
  for (const [id, tail, tone] of [
    ['dip', "eq=brightness=-0.07:enable='eq(n,29)'", 440],
    ['fade', 'fade=t=out:s=22:n=8', 880],
  ]) {
    const file = path.join(directory, id + '.mp4');
    const texture = "nullsrc=s=96x96:r=30:d=1,geq=lum='98+mod(X+2*Y,110)':cb=128:cr=128";
    await ffmpeg(['-f', 'lavfi', '-i', texture + ',' + tail, '-f', 'lavfi', '-i',
      'sine=frequency=' + tone + ':sample_rate=48000:duration=1', '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-crf', '12', '-threads', '1', '-c:a', 'aac', file]);
    catalog.set(id, await inspectAsset(file, 'video'));
  }
  const config = {
    shots: ['dip', 'fade', 'dip'].map((id, index) => [{
      id, start: 0, end: 1, videoStart: index, videoDuration: 1, videoFit: 'hold', videoFollowsShot: true,
    }]),
    ratio: '9:16', resolution: 720, fps: 60, fit: 'fill', keepAudio: true,
    unordered: false, useOriginal: true, useMirrors: false, musicIds: [], count: 1,
  };
  const [plan] = await prepareMontagePlans(config, catalog);
  const output = path.join(directory, 'out.mp4');
  const preset = applyExportPreset(plan, 'portrait1080');
  await renderExportFile({ ...preset, size: [96, 96] }, output);
  const levels = await ffmpeg(['-i', output, '-an', '-vf', 'scale=1:1', '-fps_mode', 'passthrough',
    '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1']);
  await t.test('the last outgoing frame keeps its brightness', () => {
    assert.ok(levels[28] > 100);
    assert.ok(Math.abs(levels[29] - levels[28]) < 4, 'cut luminance: ' + [...levels.subarray(27, 31)]);
  });
  await t.test('a gradual fade and the final frame of the movie remain editable source content', () => {
    assert.ok(levels[53] - levels[56] > 20 && levels[56] - levels[59] > 20, 'the intentional fade survives');
    assert.ok(levels[88] - levels[89] > 15, 'the final shot has no following cut');
  });
  await t.test('the picture length and the audio changes at both cuts stay on the original timeline', async () => {
    assert.equal(levels.length, 90);
    const sampleRate = 12000;
    const pcm = await ffmpeg(['-i', output, '-vn', '-ac', '1', '-ar', String(sampleRate),
      '-f', 's16le', 'pipe:1']);
    const frequencyAt = seconds => {
      const start = Math.round(seconds * sampleRate);
      let cycles = 0;
      for (let i = start; i < start + 480; i++) {
        if (pcm.readInt16LE(2 * i) <= 0 && pcm.readInt16LE(2 * (i + 1)) > 0) cycles++;
      }
      return cycles / .04;
    };
    for (const [seconds, tone] of [[.95, 440], [1.01, 880], [1.95, 880], [2.01, 440], [2.95, 440]]) {
      assert.ok(Math.abs(frequencyAt(seconds) - tone) < 35, 'sound at ' + seconds + ' s');
    }
  });
});
