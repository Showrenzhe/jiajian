'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
require('./without-zscale.cjs').loadWithoutZscale();
const { inspectAsset, planMontage, renderExportFile, supportsHdrToneMap } = require('../src/media.cjs');
const { normalizationFixture } = require('./fixtures.cjs');

test('缺少 zscale 时，默认 SDR 导出实际保留 10 位 PQ 画面', async t => {
  assert.equal(await supportsHdrToneMap(), false);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jj-no-zscale-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const asset = await inspectAsset(await normalizationFixture(root, 'pq'), 'video');
  const [plan] = planMontage({
    shots: [[{ id: 'source', start: 0, end: 1 }]], ratio: '16:9', resolution: 720,
    fps: 25, fit: 'fit', keepAudio: false, unordered: false, useOriginal: true,
    useMirrors: false, musicIds: [], musicVolume: 50, count: 1, hdrMode: 'sdr',
  }, new Map([['source', asset]]));
  const file = path.join(root, 'preserved.mp4');
  await renderExportFile(plan, file);
  const actual = await inspectAsset(file, 'video');
  assert.deepEqual([actual.hdr, actual.pixelFormat], ['smpte2084', 'yuv420p10le']);
});
