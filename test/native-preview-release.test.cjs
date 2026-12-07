'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { assetNames, verifyExpected, verifyRelease } = require('../scripts/verify-native-preview.cjs');
const yaml = createRequire(require.resolve('electron-updater/package.json'))('js-yaml');

test('原生预览校验五项附件的上传状态、大小、完整哈希和发布说明', () => {
  const tag = 'v1.2.3-preview.1';
  const names = assetNames(tag);
  assert.throws(() => assetNames('v1.2.3'));
  const manifest = { tag, assets: Object.fromEntries(names.map((name, index) => [name, {
    size: index + 1, sha256: String(index).repeat(64),
  }])) };
  verifyExpected(tag, manifest);
  const release = { tag_name: tag, prerelease: true, draft: false, body: '一\r\n二',
    assets: Object.entries(manifest.assets).map(([name, asset]) => ({
      name, state: 'uploaded', size: asset.size, digest: 'sha256:' + asset.sha256,
    })) };
  const verify = candidate => verifyRelease(manifest, '一\n二\n', candidate);
  verify(release);
  for (const changes of [{draft: true}, {prerelease: false}, {tag_name: 'v1.2.3'}, {body: '旧说明'},
    {assets: release.assets.slice(1)}, {assets: [...release.assets, release.assets[0]]}]) {
    assert.throws(() => verify({...release, ...changes}));
  }
  for (const changes of [{state: 'new'}, {size: 0}, {digest: 'sha256:' + 'f'.repeat(64)}]) {
    assert.throws(() => verify({...release, assets: [{...release.assets[0], ...changes}, ...release.assets.slice(1)]}));
  }
  const invalid = structuredClone(manifest);
  invalid.assets['latest.yml'] = invalid.assets['preview.yml'];
  delete invalid.assets['preview.yml'];
  assert.throws(() => verifyExpected(tag, invalid));
  invalid.assets = structuredClone(manifest.assets);
  invalid.assets[names[0]].sha256 = 'partial';
  assert.throws(() => verifyExpected(tag, invalid));
});

test('标签内的原生清单只进入只读校验，且提交必须已合入预览分支', async t => {
  const workflow = yaml.load(await fs.readFile(path.join(__dirname, '../.github/workflows/release-windows.yml'), 'utf8'));
  const {route, native, release} = workflow.jobs;
  assert.deepEqual(workflow.permissions, {contents:'read'});
  assert.equal(route.permissions, undefined);
  assert.equal(native.permissions, undefined);
  assert.equal(native.needs, 'route');
  assert.equal(native.if, "needs.route.outputs.kind == 'native'");
  assert.equal(release.if, "needs.route.outputs.kind == 'legacy'");
  assert.equal(route.steps.find(step => step.uses?.startsWith('actions/checkout@')).with.ref, 'refs/tags/${{ env.RELEASE_TAG }}');
  assert.equal(native.steps.find(step => step.uses?.startsWith('actions/checkout@')).with.ref, '${{ needs.route.outputs.sha }}');
  assert.deepEqual(native.steps.filter(step => step.run).map(step => step.run), ['node scripts/verify-native-preview.cjs "$RELEASE_TAG"']);

  if (process.platform !== 'win32') return;
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jiajian-native-route-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const script = path.join(root, 'route.ps1');
  const output = path.join(root, 'outputs.txt');
  await fs.writeFile(script, route.steps.find(step => step.id === 'channel').run);
  const git = (...args) => execFileSync('git', ['-c','user.name=Test','-c','user.email=test@example.invalid',
    '-c','commit.gpgsign=false', ...args], {cwd:root, stdio:'pipe'});
  const check = tag => execFileSync('pwsh', ['-NoProfile', '-File', script], {
    cwd: root, stdio: 'pipe', env: {...process.env, RELEASE_TAG: tag, GITHUB_OUTPUT: output},
  });
  git('init');
  git('commit', '--allow-empty', '-m', 'preview');
  const tag = 'v1.2.3-preview.1';
  check(tag);
  assert.match(await fs.readFile(output, 'utf8'), /kind=legacy/);
  await fs.mkdir(path.join(root, 'release-notes'));
  for (const version of [tag, 'v1.2.3']) await fs.writeFile(path.join(root,'release-notes',version + '.native.json'), '{}');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.throws(() => check(tag));
  git('update-ref', 'refs/remotes/origin/release/preview', 'HEAD');
  check(tag);
  assert.match(await fs.readFile(output, 'utf8'), /kind=native/);
  assert.throws(() => check('v1.2.3'));
});
