'use strict';

const { execFile } = require('node:child_process');
const { stat } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { mediaTool } = require('./media-tool.cjs');

const execute = promisify(execFile);
const side = 32;
const pixels = side * side;
const bytes = pixels * 3;
const maxFrames = 96;
const cache = new Map();
const pending = new Map();

// Compare four actual decoded pictures. A short fade, new scene, moving
// object or black frame without identifiable texture is ambiguous: leave it alone.
function isolatedDarkTail(frames) {
  if (frames.length !== 4 || frames.some(frame => frame.length !== bytes)) return false;
  const luma = frames.map(frame => {
    const values = new Float32Array(pixels);
    for (let i = 0; i < pixels; i++) {
      const j = 3 * i;
      values[i] = (frame[j] + 2 * frame[j + 1] + frame[j + 2]) / 4;
    }
    return values;
  });
  const means = luma.map(frame => frame.reduce((sum, value) => sum + value, 0) / pixels);
  const drop = means[2] - means[3];
  if (drop < 12 || drop < means[2] * .075) return false;
  for (let t = 1; t < 3; t++) {
    const motion = luma[t].reduce((sum, v, i) => sum + Math.abs(v - luma[t-1][i]), 0) / pixels;
    if (Math.abs(means[t] - means[t-1]) > 2.5 || motion > Math.min(8, drop * .4)) return false;
  }

  let xx = 0, yy = 0, xy = 0;
  const tiles = new Float32Array(16);
  const visible = new Uint16Array(16);
  for (let i = 0; i < pixels; i++) {
    const a = luma[2][i], b = luma[3][i];
    xx += (a - means[2]) ** 2;
    yy += (b - means[3]) ** 2;
    xy += (a - means[2]) * (b - means[3]);
    if (a < 24 || a > 245) continue;
    const tile = Math.floor(i / (side * 8)) * 4 + Math.floor((i % side) / 8);
    tiles[tile] += a - b;
    visible[tile]++;
  }
  if (xx < 100 * pixels || yy < 36 * pixels || xy / Math.sqrt(xx * yy) < .985) return false;
  let eligible = 0, darker = 0;
  for (let i = 0; i < tiles.length; i++) {
    if (visible[i] < 12) continue;
    eligible++;
    if (tiles[i] / visible[i] >= 5) darker++;
  }
  if (eligible < 8 || darker < .85 * eligible) return false;

  // The same scene should have nearly the same chroma after compensating
  // for the change in contrast. This also rejects similarly shaped color cuts.
  const contrast = xy / xx;
  let chromaError = 0;
  for (let i = 0; i < pixels; i++) {
    for (let c = 0; c < 3; c++) {
      const a = frames[2][3*i + c] - luma[2][i];
      const b = frames[3][3*i + c] - luma[3][i];
      chromaError += Math.abs(b - contrast * a);
    }
  }
  return chromaError / bytes < 8;
}

async function sampleTail(asset, signal) {
  const lookback = Math.max(.2, Math.min(3, 8 / asset.fps));
  const { stdout, stderr } = await execute(mediaTool('ffmpeg'), [
    '-hide_banner', '-nostats', '-nostdin', '-loglevel', 'info', '-copyts', '-start_at_zero',
    '-ss', String(Math.max(0, asset.duration - lookback)), '-protocol_whitelist', 'file,pipe',
    '-format_whitelist', 'mov,matroska,webm,avi,mpegts,mpeg,mp3,wav,aac,flac,ogg',
    '-threads', '1', '-i', asset.path, '-map', '0:' + asset.videoIndex, '-an', '-sn', '-dn',
    '-filter_threads', '1', '-vf', 'scale=32:32:flags=area,format=rgb24,showinfo=checksum=0',
    '-fps_mode', 'passthrough', '-frames:v', String(maxFrames), '-threads', '1', '-f', 'rawvideo', 'pipe:1',
  ], { signal, windowsHide: true, timeout: 12000, maxBuffer: 1024*1024, encoding: 'buffer' });
  const count = stdout.length / bytes;
  if (!Number.isInteger(count) || count < 4 || count >= maxFrames) return null;
  const frames = Array.from({length:4}, (_, i) => stdout.subarray((count-4+i)*bytes, (count-3+i)*bytes));
  if (!isolatedDarkTail(frames)) return null;
  // Preserve stream PTS (also for variable-rate sources) instead of guessing a
  // frame index from duration * fps. -start_at_zero uses the same origin as input seeking.
  const log = stderr.toString();
  const base = /config in time_base:\s*(\d+)\/(\d+)/.exec(log);
  const pts = Array.from(log.matchAll(/\bn:\s*\d+\s+pts:\s*(-?\d+)\s+pts_time:/g), match => Number(match[1]));
  if (!base || !Number(base[2]) || pts.length !== count) return null;
  const tick = Number(base[1]) / Number(base[2]);
  const previousStart = pts[count-2] * tick, badStart = pts[count-1] * tick;
  const maxSpan = Math.min(.12, 1.75 / asset.fps);
  if (!(previousStart >= 0 && badStart > previousStart && badStart - previousStart <= maxSpan
        && asset.duration > badStart && asset.duration - badStart <= maxSpan)) return null;
  return { badStart, previousStart };
}

async function detectDarkTail(asset, { signal } = {}) {
  signal?.throwIfAborted();
  if (asset?.kind !== 'video' || asset.alpha || typeof asset.path !== 'string' || !path.isAbsolute(asset.path)
      || !Number.isInteger(asset.videoIndex) || asset.videoIndex < 0 || !Number.isFinite(asset.duration)
      || !Number.isFinite(asset.fps) || !(asset.duration > 0 && asset.fps > 0)) return null;
  try {
    const info = await stat(asset.path);
    signal?.throwIfAborted();
    if (!info.isFile()) return null;
    const key = JSON.stringify([asset.path, asset.videoIndex, asset.duration, asset.fps, info.size, info.mtimeMs]);
    if (cache.has(key)) return cache.get(key);
    const active = pending.get(key);
    if (active && active.signal === signal) return await active.job;
    const job = sampleTail(asset, signal);
    pending.set(key, { job, signal });
    try {
      const result = await job;
      if (cache.size >= 512) cache.delete(cache.keys().next().value);
      cache.set(key, result);
      return result;
    } finally {
      if (pending.get(key)?.job === job) pending.delete(key);
    }
  } catch {
    signal?.throwIfAborted();
    // A source the optional diagnostic can't decode still follows the usual export path.
    return null;
  }
}

module.exports = { detectDarkTail, isolatedDarkTail };
