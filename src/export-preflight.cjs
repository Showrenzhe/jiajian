'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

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

async function checkExportSpace(directory, sizes, concurrency) {
  let probe;
  try {
    probe = await fs.mkdtemp(path.join(directory, '.jj-check-'));
    await fs.writeFile(path.join(probe, 'write'), '1');
  } catch {
    throw Error('输出目录不可写，请选择其他目录。');
  } finally {
    if (probe) await fs.rm(probe, { recursive: true, force: true });
  }
  const temp = sizes.sort((a,b) => b-a).slice(0, concurrency);
  const required = [...sizes, ...temp].reduce((sum, n) => sum + n, 0);
  const stats = await fs.statfs(directory, { bigint: true });
  const free = Number(stats.bavail * stats.bsize);
  if (free < required)
    throw Error(
      `预计导出和临时文件需要 ${Math.ceil(required / 1048576)} MiB，目录剩余 ${Math.floor(free / 1048576)} MiB。请选择其他目录。`,
    );
}
module.exports = { estimatedBytes, checkExportDirectory, checkExportSpace, planAssets };
