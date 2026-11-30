'use strict';
const { exportQueue: queueMessages } = require('./ui/messages-zh-cn.js');

const fs = require('node:fs/promises');
const { createReadStream, constants } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const os = require('node:os');
const {
  isMaterialPath,
  isSharedMaterialPath,
  isLocalPath,
  materialPathKey,
  sameWindowsShortPath,
} = require('./material-path.cjs');

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const absent = (error) => {
  if (error.code !== 'ENOENT') throw error;
  return null;
};
const defaults = {
  preset: 'project',
  encoder: 'libx264',
  concurrency: Math.max(1, Math.floor(os.availableParallelism() / 2)),
  sidecar: true,
};
function settings(input = {}, base = defaults) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error(queueMessages.invalidSettings);
  const { preset, encoder, concurrency, sidecar } = { ...base, ...input };
  if (
    !['project', 'portrait1080', 'landscape1080', 'landscape4k', 'square1080'].includes(preset) ||
    !['libx264', 'h264_nvenc', 'h264_qsv', 'h264_amf'].includes(encoder) ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > Math.max(256, defaults.concurrency) ||
    typeof sidecar !== 'boolean'
  )
    throw Error(queueMessages.invalidSettings);
  return { preset, encoder, concurrency, sidecar };
}
function serial() {
  let previous = Promise.resolve();
  return (operation) => {
    const next = previous.then(operation);
    previous = next.catch(() => {});
    return next;
  };
}
async function json(file, max = 16 * 1024 * 1024) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size > max) throw Error(queueMessages.invalidRecord);
  return JSON.parse(await fs.readFile(file, 'utf8'));
}
async function writeJSON(file, value, max = 16 * 1024 * 1024) {
  const bytes = JSON.stringify(value);
  if (Buffer.byteLength(bytes) > max) throw Error(queueMessages.recordTooLarge);
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600, flush: true });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}
async function fingerprint(file, signal) {
  const stat = await fs.lstat(file);
  if (!stat.isFile()) throw Error(queueMessages.fileChanged);
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file, { signal })) hash.update(bytes);
  return { size: stat.size, sha256: hash.digest('hex') };
}
function equal(a, b) {
  return a && b && a.size === b.size && a.sha256 === b.sha256;
}
async function fileIdentity(file) {
  const stat = await fs.lstat(file, { bigint: true });
  return stat.isFile() && stat.ino !== 0n ? [stat.dev, stat.ino, stat.birthtimeNs].join('-') : null;
}
async function canonicalDirectory(directory, io = fs) {
  if (!isMaterialPath(directory)) throw Error(queueMessages.outputChanged);
  const canonical = await io.realpath(directory);
  const samePath = (a, b) => materialPathKey(path.resolve(a)) === materialPathKey(path.resolve(b));
  if (!isMaterialPath(canonical)) throw Error(queueMessages.outputChanged);
  let expected = directory;
  if (isLocalPath(directory) && isSharedMaterialPath(canonical)) {
    // Use the existing drive mapping, never infer the server from the destination.
    const drive = path.parse(directory).root;
    const share = await io.realpath(drive);
    if (!isSharedMaterialPath(share)) throw Error(queueMessages.outputChanged);
    expected = path.join(share, path.relative(drive, directory));
  }
  if (!samePath(canonical, expected) && !(await sameWindowsShortPath(expected, canonical, io)))
    throw Error(queueMessages.outputChanged);
  return materialPathKey(path.resolve(canonical));
}
async function directoryIdentity(directory, io = fs) {
  const canonical = await canonicalDirectory(directory, io);
  const info = await io.lstat(directory, { bigint: true });
  if (!info.isDirectory()) throw Error(queueMessages.outputMissing);
  return { canonical, key: [info.dev, info.ino, info.birthtimeNs].map(String).join('-'), needsMarker: info.ino === 0n };
}
async function noReplace(source, target, copyDirectory, { link = fs.link, copy = fs.copyFile } = {}) {
  try {
    await link(source, target);
    return;
  } catch (error) {
    if (!['ENOTSUP', 'EPERM', 'EACCES', 'ENOSYS', 'EXDEV', 'EINVAL'].includes(error.code)) throw error;
  }
  // Windows File.Move(source,destination) is an atomic same-volume rename that
  // fails if destination exists. Node's fs.rename would replace the winner.
  if (process.platform !== 'win32') throw Error(queueMessages.unsupportedVolume);
  const temporary = path.join(copyDirectory, 'publish-' + randomUUID() + '.tmp');
  try {
    await copy(source, temporary, constants.COPYFILE_EXCL);
    if (!equal(await fingerprint(source), await fingerprint(temporary))) throw Error(queueMessages.copyIncomplete);
    const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script =
      'try { [IO.File]::Move($env:JJ_MOVE_FROM,$env:JJ_MOVE_TO); exit 0 } catch { if ([IO.File]::Exists($env:JJ_MOVE_TO) -or [IO.Directory]::Exists($env:JJ_MOVE_TO)) {exit 17}; exit 1 }';
    try {
      await promisify(execFile)(executable, ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true,
        env: { ...process.env, JJ_MOVE_FROM: temporary, JJ_MOVE_TO: target },
      });
    } catch (error) {
      if (error.code === 17) error.code = 'EEXIST';
      throw error;
    }
  } finally {
    await fs.rm(temporary, { force: true });
  }
}
module.exports = {
  fileIdentity,
  uuid,
  absent,
  settings,
  serial,
  json,
  writeJSON,
  fingerprint,
  equal,
  canonicalDirectory,
  directoryIdentity,
  noReplace,
};
