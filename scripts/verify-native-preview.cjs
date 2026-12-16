'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

function isPreviewTag(tag) {
  return /-preview\.(0|[1-9]\d*)$/.test(tag);
}

function assetNames(tag) {
  assert.match(tag, /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-preview\.(0|[1-9]\d*))?$/, '版本标签格式有误');
  const version = tag.slice(1);
  const setup = `Jiajian-Setup-${version}-x64.exe`;
  const manifest = isPreviewTag(tag) ? 'preview.yml' : 'latest.yml';
  return [setup, setup + '.blockmap', manifest, 'SHA256SUMS.txt', `Jiajian-Source-${version}.zip`].sort();
}

function verifyExpected(tag, manifest) {
  const names = assetNames(tag);
  assert.equal(manifest.tag, tag, '原生清单与标签不一致');
  assert.deepEqual(Object.keys(manifest.assets).sort(), names, '原生清单必须包含此版本的五项标准附件');
  for (const name of names) {
    const { size, sha256 } = manifest.assets[name];
    assert.ok(Number.isSafeInteger(size) && size > 0, `${name} 的预期大小无效`);
    assert.match(sha256, /^[a-f0-9]{64}$/, `${name} 的预期 SHA-256 无效`);
  }
}

function normalizedNotes(notes) {
  assert.equal(typeof notes, 'string', '缺少发布说明');
  return notes.replace(/\r\n/g, '\n').trim();
}

function verifyRelease(manifest, expectedNotes, release) {
  assert.equal(release.tag_name, manifest.tag, 'GitHub 发布标签不符');
  assert.equal(release.prerelease, isPreviewTag(manifest.tag), 'GitHub 发布通道类型不符');
  assert.equal(release.draft, false, 'GitHub 发布尚未公开');
  const notes = normalizedNotes(expectedNotes);
  assert.ok(notes, '标签内的发布说明为空');
  assert.equal(normalizedNotes(release.body), notes, 'GitHub 发布说明与标签内的说明不同');
  assert.deepEqual(release.assets.map(asset => asset.name).sort(), Object.keys(manifest.assets).sort(),
    'GitHub 附件清单与标签内的清单不同');
  for (const asset of release.assets) {
    const expected = manifest.assets[asset.name];
    assert.equal(asset.state, 'uploaded', `${asset.name} 未完成上传`);
    assert.equal(asset.size, expected.size, `${asset.name} 的大小不同`);
    assert.equal(asset.digest, 'sha256:' + expected.sha256, `${asset.name} 的 GitHub SHA-256 不同`);
  }
}

async function publishedRelease(tag) {
  const headers = { Accept: 'application/vnd.github+json', 'Cache-Control': 'no-cache' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN;
  const url = new URL('https://api.github.com/repos/Showrenzhe/jiajian/releases/tags/' + tag);
  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    url.searchParams.set('check', String(Date.now()));
    const response = await fetch(url, { headers, cache: 'no-store', signal: AbortSignal.timeout(30_000) });
    if (response.ok) {
      const release = await response.json();
      if (!release.draft) return release;
    } else if (response.status !== 404 && response.status < 500) {
      throw Error(`读取 GitHub 发布失败（HTTP ${response.status}）`);
    }
    await delay(15_000);
  }
  throw Error(`等待 ${tag} 公开发布超时`);
}

async function main(tag) {
  assetNames(tag);
  const prefix = path.join('release-notes', tag);
  const manifest = JSON.parse(await fs.readFile(prefix + '.native.json', 'utf8'));
  const notes = await fs.readFile(prefix + '.md', 'utf8');
  verifyExpected(tag, manifest);
  assert.ok(normalizedNotes(notes), '标签内的发布说明为空');
  verifyRelease(manifest, notes, await publishedRelease(tag));
  console.log(`${tag} 发布说明及五项附件的大小和 SHA-256 均已通过校验。`);
}

if (require.main === module) {
  main(process.argv[2]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { assetNames, verifyExpected, verifyRelease };
