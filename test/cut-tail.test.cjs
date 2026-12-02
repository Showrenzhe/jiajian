'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { detectDarkTail, isolatedDarkTail } = require('../src/cut-tail.cjs');
const { ffmpeg } = require('./fixtures.cjs');

function picture({ dim = 0, shift = 0, tint = 0, patch = false } = {}) {
  const rgb = Buffer.alloc(32 * 32 * 3);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const value = 70 + (((x + shift) % 32) * 17 + y * 9) % 130 - (patch && x >= 22 ? 0 : dim);
    const i = (y * 32 + x) * 3;
    rgb[i] = Math.max(0, Math.min(255, value + 12 + tint));
    rgb[i+1] = value;
    rgb[i+2] = Math.max(0, Math.min(255, value - 12 - tint));
  }
  return rgb;
}

test('only an isolated exposure drop with the original image still identifiable qualifies', () => {
  const a = picture(), dark = picture({dim:25}), base = [a, a, a];
  assert.equal(isolatedDarkTail([...base, dark]), true);
  assert.equal(isolatedDarkTail([...base, a]), false);
  assert.equal(isolatedDarkTail([a, picture({dim:7}), picture({dim:14}), dark]), false, 'deliberate fade');
  assert.equal(isolatedDarkTail([a, a, dark, dark]), false, 'dark scene held for two frames');
  assert.equal(isolatedDarkTail([...base, picture({dim:25,shift:3})]), false, 'different picture at the cut');
  assert.equal(isolatedDarkTail([...base, picture({dim:25,tint:30})]), false, 'luminance matches but colors change');
  assert.equal(isolatedDarkTail([...base, picture({dim:35,patch:true})]), false, 'only part of the frame dims');
  assert.equal(isolatedDarkTail([...base, Buffer.alloc(a.length)]), false, 'intentional black with no texture');
  assert.equal(isolatedDarkTail([a, dark]), false);
});

test('source probe returns actual last two timestamps, refreshes replaced footage and respects cancellation', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jiajian-cut-tail-'));
  t.after(() => fs.rm(root, {recursive:true, force:true}));
  const raw = path.join(root, 'frames.rgb'), file = path.join(root, 'source.mkv');
  async function writeSource(dim) {
    await fs.writeFile(raw, Buffer.concat([...Array(9).fill(picture()), picture({dim})]));
    await ffmpeg(['-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '32x32', '-framerate', '20', '-i', raw,
      '-c:v', 'ffv1', '-threads', '1', file]);
  }
  await writeSource(25);
  const asset = {kind:'video', path:file, videoIndex:0, duration:.5, fps:20};
  const result = await detectDarkTail(asset);
  assert.ok(Math.abs(result.previousStart - .4) < 1e-8 && Math.abs(result.badStart - .45) < 1e-8);
  assert.deepEqual(await detectDarkTail(asset), result);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(detectDarkTail(asset, {signal:abort.signal}), {name:'AbortError'});
  await writeSource(0);
  assert.equal(await detectDarkTail(asset), null);
});
