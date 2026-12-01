'use strict';

const fs = require('node:fs/promises');

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { exportQueue: queueMessages } = require('./ui/messages-zh-cn.js');
const { mediaTool } = require('./media-tool.cjs');

async function canDecodeVideo(file, signal) {
  // MP4 metadata can survive a truncated mdat. Decode to EOF and require frames.
  try {
    await promisify(execFile)(mediaTool('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-nostdin',
      '-xerror', '-abort_on', 'empty_output_stream', '-protocol_whitelist', 'file', '-f', 'mov',
      '-threads', '2', '-i', file, '-map', '0:v:0', '-map', '0:a:0?', '-f', 'null', '-'],
    { signal, windowsHide: true });
    return true;
  } catch (error) {
    // Cancellation, a missing tool or an inaccessible file cannot prove corruption.
    signal?.throwIfAborted();
    if (Number.isInteger(error.code) &&
        /invalid data|partial file|corrupt|moov atom not found|error (while |during )?decod|invalid nal|empty output|does not contain any stream|matches no streams|does not match any streams/i.test(error.stderr)) return false;
    throw Error(queueMessages.decodeUnavailable, { cause: error });
  }
}

const encoders = Object.freeze(['libx264', 'h264_nvenc', 'h264_qsv', 'h264_amf']);

function videoEncoderArgs(plan, { intermediate = false, cover = false } = {}) {
  const codec = intermediate ? 'libx264' : (plan.exportEncoder ?? 'libx264');
  if (!encoders.includes(codec)) throw Error('无效的 H.264 编码器。');
  const format = plan.colorOutput?.format ?? 'yuv420p';
  if (codec === 'libx264') {
    const quality = intermediate ? '16' : cover && !plan.exportPreset ? '18' : '20';
    return ['-c:v', codec, '-preset', 'veryfast', '-crf', quality, '-threads', cover ? '2' : '4', '-pix_fmt', format];
  }
  // QSV and AMF accept semi-planar input. NVENC also supports NV12 and P010.
  const pixel = format === 'yuv420p10le' ? 'p010le' : 'nv12';
  const bitrate = plan.exportBitrate ?? Math.max(4, Math.round((plan.size[0] * plan.size[1] * plan.fps) / 8000000));
  return ['-c:v', codec, '-b:v', bitrate + 'M', '-pix_fmt', pixel];
}

function hardwareDeviceError(error, codec) {
  const message = String(error?.message ?? '');
  if (
    /no space left|disk (?:is )?full|disk quota|invalid data found|error while decoding|error submitting packet to decoder/i.test(
      message,
    )
  )
    return false;
  return (
    /no (?:nvenc capable |capable )?devices?|unsupported device|device (?:failed|lost|removed|not found)|cannot load (?:nvcuda|libcuda|nvencode|amfrt)|mfx_err_device|mfx session|openencodesession|failed to (?:initiali[sz]e (?:the )?(?:device|encoder|amf)|open nvenc)|amf_(?:fail|no_device|not_supported)|gpu hang/i.test(
      message,
    ) ||
    (message.includes(codec) &&
      /error (?:while )?(?:opening|initializing|submitting|encoding)|encodepicture failed|failed to encode|hardware accelerator failed|driver does not support|not supported|unknown encoder/i.test(
        message,
      ))
  );
}

async function encodeWithFallback(plan, encoder, signal, probe, render) {
  if (!encoders.includes(encoder)) throw Error('无效的 H.264 编码器。');
  signal?.throwIfAborted();
  if (plan.kind !== 'montage') return { ...(await render(plan)), actualEncoder: 'libmp3lame' };
  let fallbackReason;
  if (encoder !== 'libx264') {
    const hardware = { ...plan, exportEncoder: encoder };
    try {
      await probe(hardware);
    } catch (error) {
      signal?.throwIfAborted();
      if (
        error?.code ||
        /找不到 .*ffmpeg|no space left|disk (?:is )?full|permission denied|disk quota/i.test(error.message)
      )
        throw error;
      fallbackReason = 'hardware-unavailable';
    }
    if (!fallbackReason) {
      try {
        return { ...(await render(hardware)), actualEncoder: encoder };
      } catch (error) {
        signal?.throwIfAborted();
        if (!hardwareDeviceError(error, encoder)) throw error;
        fallbackReason = 'hardware-device-error';
      }
    }
  }
  signal?.throwIfAborted();
  if (fallbackReason) require('./diagnostics.cjs').logEncoderFallback(encoder, 'libx264', fallbackReason);
  return {
    ...(await render({ ...plan, exportEncoder: 'libx264' })),
    actualEncoder: 'libx264',
    ...(fallbackReason && { fallbackReason }),
  };
}

async function verifyFastStart(file) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const header = Buffer.alloc(16);
    let moov = false;
    for (let offset = 0; offset + 8 <= size;) {
      const { bytesRead } = await handle.read(header, 0, 16, offset);
      if (bytesRead < 8) break;
      const tag = header.toString('ascii', 4, 8);
      let length = header.readUInt32BE(0);
      const extended = length === 1;
      if (extended && bytesRead < 16) break;
      if (extended) length = Number(header.readBigUInt64BE(8));
      if (!length) length = size - offset;
      if (!Number.isSafeInteger(length) || length < (extended ? 16 : 8) || length > size - offset) break;
      if (tag === 'moov') moov = true;
      if (tag === 'mdat') {
        if (moov) return;
        break;
      }
      offset += length;
    }
    throw Error('MP4 文件没有通过快速播放封装检查。');
  } finally {
    await handle.close();
  }
}

module.exports = { canDecodeVideo, encoders, videoEncoderArgs, encodeWithFallback, verifyFastStart };
