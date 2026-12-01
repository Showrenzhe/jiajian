'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function estimatedBytes(plan) {
  // H.264 CRF output varies with motion and detail. Use a resolution / fps
  // estimate for the UI and reserve an additional working copy of the largest item.
  if (plan.kind !== 'montage') return Math.ceil(plan.duration * 24000);
  const [width, height] = plan.size;
  return Math.ceil(plan.duration * (20000 + (width * height * plan.fps * 0.09) / 8));
}

// Walk nested visual cycles, LUTs and packaging as well as the primary tracks.
function planAssets(plan) {
  const assets = [];
  const seen = new Set();
  function visit(value) {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (typeof value.path === 'string') assets.push(value);
    for (const child of Object.values(value)) visit(child);
  }
  visit(plan);
  return assets;
}

async function checkExportDirectory(directory, plans, signal, concurrency = 1) {
  if (!path.isAbsolute(directory)) throw Error('导出目录无效。');
  const files = new Set(plans.flatMap(planAssets).map(asset => asset.path));
  const missing = [];
  const paths = [...files];
  for (let i = 0; i < paths.length; i += 12) {
    signal?.throwIfAborted();
    await Promise.all(
      paths.slice(i, i + 12).map(async (file) => {
        if (!(await fs.stat(file).catch(() => null))?.isFile()) missing.push(path.basename(file));
      }),
    );
  }
  if (missing.length) throw Error('导出素材缺失，请重新定位：\n' + missing.join('\n'));
  await checkExportSpace(directory,plans.map(estimatedBytes),concurrency);
}

async function checkExportSpace(directory, sizes, concurrency, workingDirectory = directory) {
  // W_OK does not check Windows ACLs. Probe file creation before encoding.
  const probe = path.join(directory, '.jj-check-' + randomUUID());
  const { O_WRONLY, O_CREAT, O_EXCL, UV_FS_O_TEMPORARY } = fs.constants;
  const autoDelete = process.platform === 'win32' ? UV_FS_O_TEMPORARY : 0;
  const handle = await fs.open(probe, O_WRONLY | O_CREAT | O_EXCL | autoDelete, 0o600)
    .catch(() => { throw Error('输出目录不可写，请选择其他目录。'); });
  try {
    if (!autoDelete) await fs.unlink(probe);
  } finally {
    await handle.close();
  }
  const outputs = sizes.reduce((total, size) => total + size, 0);
  const working = sizes.toSorted((a,b) => b-a).slice(0, concurrency).reduce((total, size) => total + size, 0);
  const sameVolume = (await fs.stat(directory, { bigint: true })).dev ===
    (await fs.stat(workingDirectory, { bigint: true })).dev;
  await requireSpace(directory, outputs + (sameVolume ? working : 0));
  if (!sameVolume) await requireSpace(workingDirectory, working);
}
async function requireSpace(directory, required) {
  const stats = await fs.statfs(directory, { bigint: true });
  const free = Number(stats.bavail * stats.bsize);
  if (free < required)
    throw Error(
      `预计导出和临时文件需要 ${Math.ceil(required / 1048576)} MiB，目录剩余 ${Math.floor(free / 1048576)} MiB。请选择其他目录。`,
    );
}
module.exports = { estimatedBytes, checkExportDirectory, checkExportSpace, planAssets };
