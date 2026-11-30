'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createExportQueue } = require('../src/export-queue.cjs');
const { noReplace } = require('../src/export-queue-files.cjs');
const { readHistory, remember, renameOutputs } = require('../src/history.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jj-queue-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const data = path.join(root, 'data'),
    output = path.join(root, 'outputs'),
    input = path.join(root, 'source.bin');
  await Promise.all([fs.mkdir(data), fs.mkdir(output), fs.writeFile(input, 'synthetic')]);
  const plan = {
    kind: 'montage',
    size: [64, 64],
    fps: 30,
    duration: 1,
    clips: [{ asset: { path: input, kind: 'video' } }],
    manifestChoice: {
      seed: 'abcd'.repeat(8),
      algorithm: 1,
      shots: [{ shot: 1, candidate: 2, mirror: true, private: 'redacted' }],
      music: 1,
      wholeNarration: 2,
      subtitleTracks: [1, 2],
      subtitleStyle: 1,
      private: input,
    },
  };
  const calls = [];
  const config = { preset: 'project', encoder: 'libx264', sidecar: true, concurrency: 8 };
  const history = await readHistory(data);
  const create = (options) =>
    createExportQueue(data, {
      appVersion: '0.9.0-test',
      remember: (rows) => remember(data, history, rows),
      async render(p, file) {
        calls.push(file);
        await fs.writeFile(file, 'encoded ' + (p.testIndex ?? 0));
        return { path: file, actualEncoder: 'libx264' };
      },
      ...options,
    });
  return { data, input, output, plan, calls, config, create };
}

test('publishes a frozen selected variant, only whitelisted sidecar fields, clears private state', async (t) => {
  const f = await fixture(t),
    q = f.create();
  assert.deepEqual(await q.getSettings(), {
    ...f.config,
    concurrency: Math.max(1, Math.floor(os.availableParallelism() / 2)),
  });
  await q.saveSettings({ ...f.config, sidecar: false });
  assert.equal((await f.create().getSettings()).sidecar, false);
  await assert.rejects(q.saveSettings({ concurrency: 0 }));
  const id = await q.create([f.plan], f.output, { exportSettings: f.config, indices: [99] });
  const result = await q.run(id);
  assert.deepEqual(result.failures, []);
  assert.match(result.results[0].name, /-100\.mp4$/);
  const sidecar = await fs.readFile(result.results[0].path.replace(/\.mp4$/, '.json'), 'utf8');
  assert.equal(JSON.parse(sidecar).seed, f.plan.manifestChoice.seed);
  assert.equal(JSON.parse(sidecar).candidates[0].candidate, 2);
  assert.ok(!sidecar.includes('redacted') && !sidecar.includes(f.input));
  assert.equal((await readHistory(f.data))[0].entryId, result.results[0].entryId);
  assert.deepEqual((await q.list()).batches, []);
  assert.deepEqual(await fs.readdir(path.join(f.data, 'export-queue')), []);
});

test('after crash between publication and journal commit, reconcile output and history without original source', async (t) => {
  const f = await fixture(t);
  let cut = true;
  const q = f.create({
    publish: async (source, target) => {
      await fs.link(source, target);
      if (cut) {
        cut = false;
        throw Error('simulated process loss');
      }
    },
  });
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  assert.equal((await q.run(id)).failures.length, 1);
  await fs.unlink(f.input);
  const restored = f.create();
  assert.equal((await restored.list()).batches[0].remaining, 1);
  assert.equal((await fs.readdir(f.output)).filter((f) => f.endsWith('.json')).length, 0);
  assert.equal((await readHistory(f.data)).length, 1);
  assert.equal((await restored.run(id)).results.length, 1);
  assert.equal(f.calls.length, 1);
  assert.equal((await readHistory(f.data)).length, 1);
  assert.equal((await fs.readdir(f.output)).filter((f) => f.endsWith('.mp4')).length, 1);
  assert.equal((await fs.readdir(f.output)).filter((f) => f.endsWith('.json')).length, 1);
});

test('overlapping input, cancellation, double resume and same-volume worker limit', async (t) => {
  const f = await fixture(t),
    controller = new AbortController();
  let running = 0,
    peak = 0,
    started = 0;
  const q = f.create({
    async render(p, file, { signal }) {
      running++;
      peak = Math.max(peak, running);
      started++;
      try {
        if (p.testIndex === 1)
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        await fs.writeFile(file, 'encoded ' + p.testIndex);
        signal.throwIfAborted();
        return { path: file };
      } finally {
        running--;
      }
    },
  });
  const plans = Array.from({ length: 5 }, (_, testIndex) => ({ ...f.plan, testIndex }));
  const id = await q.create(plans, f.output, { exportSettings: { ...f.config, sidecar: false } });
  const first = q.run(id, {
    signal: controller.signal,
    onUpdate: ({ results }) => {
      if (results.length) controller.abort();
    },
  });
  await assert.rejects(q.run(id), /正在运行/);
  const interrupted = await first;
  assert.equal(interrupted.results.length, 1);
  assert.equal(interrupted.cancelled, true);
  assert.equal(peak, 2);
  assert.equal(started, 2);
  const original = interrupted.results[0].path;
  const resumed = await f.create().run(id);
  assert.equal(await fs.readFile(original, 'utf8'), 'encoded 0');
  assert.equal(resumed.results.length, 5);
  assert.equal(f.calls.length, 4);
  assert.equal((await fs.readdir(f.output)).filter((f) => f.endsWith('.json')).length, 0);
});

test('relocation checks authorization and content including nested LUT, refuses same-named change', async (t) => {
  const f = await fixture(t),
    alternative = path.join(f.output, 'replacement.bin');
  const look = { lutAsset: { path: f.input, kind: 'lut' } };
  const q = f.create({ origin: () => ({ root: path.dirname(f.input), folder: true }) });
  const plan = { ...f.plan, clips: [{ look, visuals: [{ asset: { path: f.input, kind: 'video' } }] }] };
  const id = await q.create([plan], f.output, { exportSettings: f.config });
  await fs.rename(f.input, alternative);
  await fs.writeFile(f.input, 'different');
  const registrations = [];
  const recovery = f.create({
    authorize: (r) => {
      registrations.push(r);
    },
    relocate: () => ({ path: alternative, kind: 'video' }),
  });
  const wrong = f.create({ relocate: () => ({ path: f.input, kind: 'video' }) });
  assert.match((await wrong.run(id)).failures[0].message, /内容不符/);
  assert.equal((await recovery.run(id)).results.length, 1);
  assert.ok(registrations.some((r) => r.origin?.folder && r.origin.root === path.dirname(f.input)));
});

test('preserves foreign media and sidecar, including a sidecar created between publish steps', async (t) => {
  const f = await fixture(t);
  const chosen = path.join(f.output, '另存.json');
  let raced = false;
  const q = f.create({
    async publish(source, target) {
      await fs.link(source, target);
      if (!raced && target.endsWith('.mp4')) {
        raced = true;
        await fs.writeFile(target.replace(/\.mp4$/, '.json'), 'foreign');
      }
    },
    chooseSidecar: () => chosen,
  });
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  const batch = JSON.parse(await fs.readFile(path.join(f.data, 'export-queue', id, 'state.json')));
  const existing = path.join(f.output, batch.items[0].stem + '.mp4');
  await fs.writeFile(existing, 'foreign movie');
  const res = await q.run(id);
  assert.equal(res.failures.length, 0);
  assert.match(res.results[0].name, /-2\.mp4$/);
  assert.equal(await fs.readFile(existing, 'utf8'), 'foreign movie');
  assert.equal(await fs.readFile(res.results[0].path.replace(/\.mp4$/, '.json'), 'utf8'), 'foreign');
  assert.equal(JSON.parse(await fs.readFile(chosen)).index, 0);
});

test(
  'exclusive copy interruption leaves the public path and foreign files untouched',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const f = await fixture(t),
      target = path.join(f.output, 'final.mp4');
    const unsupported = () => {
      throw Object.assign(Error('links unavailable'), { code: 'ENOTSUP' });
    };
    await assert.rejects(
      noReplace(f.input, target, f.output, {
        link: unsupported,
        copy: async (_, tmp) => {
          await fs.writeFile(tmp, 'partial');
          throw Error('interrupted');
        },
      }),
      /interrupted/,
    );
    assert.deepEqual(await fs.readdir(f.output), []);
    await noReplace(f.input, target, f.output, { link: unsupported });
    await assert.rejects(noReplace(f.input, target, f.output, { link: unsupported }), { code: 'EEXIST' });
    assert.equal(await fs.readFile(target, 'utf8'), 'synthetic');
  },
);

test('startup skips a damaged batch and never publishes staged media until the user resumes', async (t) => {
  const f = await fixture(t);
  const q = f.create({
    publish: async () => {
      throw Error('stopped before publish');
    },
  });
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  await q.run(id);
  const other = await q.create([f.plan], f.output, { exportSettings: f.config });
  await fs.writeFile(path.join(f.data, 'export-queue', other, 'state.json'), 'broken');
  const restart = f.create();
  const listed = await restart.list();
  assert.equal(listed.unreadable, 1);
  assert.deepEqual(
    listed.batches.map((b) => b.id),
    [id],
  );
  assert.deepEqual(
    (await fs.readdir(f.output)).filter((f) => f.endsWith('.mp4')),
    [],
  );
  assert.equal((await restart.run(id)).results.length, 1);
  assert.equal(f.calls.length, 1);
});

test('returns the published file and its history warning when history persistence fails', async (t) => {
  const f = await fixture(t),
    q = f.create({
      remember: async () => {
        throw Error('history volume full');
      },
    });
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  const result = await q.run(id);
  assert.match(result.historyWarning, /成片已保存/);
  assert.equal(result.results.length, 1);
  assert.ok(await fs.stat(result.results[0].path));
  assert.equal((await f.create().run(id)).results.length, 1);
  assert.equal(f.calls.length, 1);
});

test('keeps an offline volume visible in the queue and accepts the same plan limit through publication', async (t) => {
  const f = await fixture(t),
    q = f.create();
  const plan = { ...f.plan, testPayload: 'x'.repeat(17 * 1024 * 1024) };
  const id = await q.create([plan], f.output, { exportSettings: f.config });
  const offline = f.output + '-offline';
  await fs.rename(f.output, offline);
  assert.deepEqual(
    (await q.list()).batches.map((b) => b.id),
    [id],
  );
  await fs.rename(offline, f.output);
  assert.equal((await q.run(id)).results.length, 1);
});

test('renames the authenticated sidecar with the media; foreign and overwritten files stay put', async (t) => {
  const f = await fixture(t),
    q = f.create();
  const exportOne = async () => {
    const id = await q.create([f.plan], f.output, { exportSettings: f.config });
    const { results, failures } = await q.run(id);
    assert.deepEqual(failures, []);
    return results[0].path;
  };
  const original = await exportOne();
  const paired = original.replace(/\.mp4$/, '.json');
  const originalJSON = await fs.readFile(paired);
  const history = await readHistory(f.data);
  const target = path.join(f.output, '新名字.mp4'),
    json = target.replace(/\.mp4$/, '.json');
  await fs.writeFile(json, 'foreign');
  await assert.rejects(renameOutputs(f.data, history, [original], '新名字'), /已存在/);
  assert.equal(await fs.readFile(json, 'utf8'), 'foreign');
  assert.deepEqual(await fs.readFile(paired), originalJSON);
  await fs.unlink(json);
  await renameOutputs(f.data, history, [original], '新名字');
  assert.deepEqual(await fs.readFile(json), originalJSON);
  await assert.rejects(fs.stat(paired), { code: 'ENOENT' });
  // Even a byte-identical replacement belongs to its new creator.
  const foreign = path.join(f.output, 'foreign.json');
  await fs.writeFile(foreign, originalJSON);
  await fs.unlink(json);
  await fs.rename(foreign, json);
  await renameOutputs(f.data, history, [target], '再次改名');
  assert.deepEqual(await fs.readFile(json), originalJSON);
  await assert.rejects(fs.stat(path.join(f.output, '再次改名.json')), { code: 'ENOENT' });
});

test('audio extraction uses MP3, preserves its original asset, and omits video sidecars', async (t) => {
  const f = await fixture(t);
  const { planExtraction } = require('../src/media.cjs');
  const asset = { kind: 'video', path: f.input, audioIndex: 0, duration: 2, name: '输入' };
  const plans = planExtraction(['audio-source'], new Map([['audio-source', asset]]));
  const q = f.create({
    render: async (plan, file) => {
      assert.equal(plan.asset.path, f.input);
      await fs.writeFile(file, 'audio');
      return { path: file };
    },
  });
  const id = await q.create(plans, f.output, { exportSettings: f.config });
  const { results, failures } = await q.run(id);
  assert.deepEqual(failures, []);
  assert.match(results[0].name, /^提取音频-.+\.mp3$/);
  assert.equal((await fs.readdir(f.output)).length, 1);
});

test(
  'checks local, UNC, and mapped-drive identities and rejects device paths and nested redirects',
  { skip: process.platform !== 'win32' },
  async () => {
    const { directoryIdentity } = require('../src/export-queue-files.cjs');
    const share = '\\\\nas\\approved',
      destination = share + '\\exports';
    const files = {
      lstat: async () => ({ isDirectory: () => true, dev: 5n, ino: 6n, birthtimeNs: 7n }),
      realpath: async (input) => (input === 'Z:\\' ? share : input.startsWith('Z:\\') ? share + input.slice(2) : input),
    };
    const direct = await directoryIdentity(destination, files);
    assert.equal((await directoryIdentity('C:\\exports', files)).canonical, 'c:\\exports');
    assert.deepEqual(await directoryIdentity('Z:\\exports', files), direct);
    let accessed = false;
    for (const file of [
      '\\\\.\\C:\\exports',
      '\\\\?\\UNC\\nas\\approved',
      '\\\\nas\\pipe\\queue',
      '\\\\nas\\IPC$\\queue',
    ]) {
      await assert.rejects(
        directoryIdentity(file, {
          ...files,
          realpath: async () => {
            accessed = true;
          },
        }),
      );
    }
    assert.equal(accessed, false);
    await assert.rejects(
      directoryIdentity('Z:\\exports', {
        ...files,
        realpath: async (dir) => (dir === 'Z:\\' ? share : '\\\\other\\redirect\\exports'),
      }),
    );
    const remapped = await directoryIdentity('Z:\\exports', {
      ...files,
      realpath: async (dir) => (dir === 'Z:\\' ? '\\\\other\\approved' : '\\\\other\\approved\\exports'),
    });
    assert.notEqual(direct.canonical, remapped.canonical);
  },
);

test('simulated SMB recovery blocks a remapped or replaced destination and authenticates zero-file-ID shares', async (t) => {
  const f = await fixture(t);
  let identity = { canonical: 'mounted share A', key: 'dev-inode-birth', needsMarker: false };
  const options = { identifyDirectory: async () => ({ ...identity }) };
  let q = f.create(options);
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  identity = { ...identity, canonical: 'mounted share B' };
  await assert.rejects(f.create(options).run(id), /目录已更换/);
  identity = { ...identity, canonical: 'mounted share A', key: 'new-inode' };
  await assert.rejects(f.create(options).run(id), /目录已更换/);
  assert.equal(f.calls.length, 0);
  identity = { ...identity, key: 'dev-inode-birth' };
  assert.equal((await f.create(options).run(id)).results.length, 1);
  identity = { ...identity, key: '0-0-0', needsMarker: true };
  q = f.create(options);
  const weak = await q.create([f.plan], f.output, { exportSettings: f.config });
  const marker = path.join(f.output, '.jj-export-volume-' + weak);
  const token = await fs.readFile(marker);
  await fs.writeFile(marker, 'other');
  await assert.rejects(f.create(options).run(weak), /目录已更换/);
  assert.equal((await f.create(options).list()).batches[0].id, weak);
  await fs.writeFile(marker, token);
  assert.equal((await f.create(options).run(weak)).results.length, 1);
  await assert.rejects(fs.stat(marker), { code: 'ENOENT' });
});

test('a history rename before sidecar recovery uses the verified new media name without rendering again', async (t) => {
  const f = await fixture(t);
  const q = f.create({
    publish: async (source, target) => {
      if (target.endsWith('.json')) throw Error('sidecar interrupted');
      await fs.link(source, target);
    },
  });
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  const initial = await q.run(id);
  const rows = await readHistory(f.data);
  await renameOutputs(f.data, rows, [initial.results[0].path], '已核实的新名称', q.recordRenames);
  // UNC rows are not restored into recent works on restart. Recovery reads
  // only this queue's recorded basename under the already authenticated volume.
  await fs.writeFile(path.join(f.data, 'work-history.json'), '[]');
  const restored = f.create();
  const resume = await restored.run(id);
  assert.equal(resume.failures.length, 0);
  assert.equal(resume.results[0].name, '已核实的新名称.mp4');
  assert.deepEqual((await fs.readdir(f.output)).sort(), ['已核实的新名称.json', '已核实的新名称.mp4']);
  assert.equal(f.calls.length, 1);
});

test(
  'Windows proves real NTFS short names for sources, destination and staging; ancestor junctions stay rejected',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const f = await fixture(t);
    const { directoryIdentity } = require('../src/export-queue-files.cjs');
    const { checkedMaterialPath } = require('../src/material-path.cjs');
    const parent = path.dirname(f.output);
    const long = path.join(parent, 'An output folder with a long name');
    await fs.mkdir(long);
    const link = path.join(parent, 'FAKE~1');
    await fs.symlink(long, link, 'junction');
    await fs.mkdir(path.join(long, 'nested'));
    await assert.rejects(directoryIdentity(path.join(link, 'nested')), /已改变/);
    const { stdout } = await require('node:util').promisify(require('node:child_process').execFile)(
      path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); (New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:JJ_TEST_FOLDER).ShortPath',
      ],
      { env: { ...process.env, JJ_TEST_FOLDER: long }, windowsHide: true },
    );
    const short = stdout.trim();
    if (path.basename(short).toLowerCase() === path.basename(long).toLowerCase())
      return t.skip('volume has no NTFS short names');
    assert.deepEqual(await directoryIdentity(short), await directoryIdentity(long));
    const file = path.join(short, 'source.bin');
    await fs.writeFile(file, 'bytes');
    await checkedMaterialPath({ path: file, root: short, kind: 'video' });
    const alternate = path.join(long, 'long-path-sidecar.json');
    const q = f.create({
      async publish(source, target) {
        await fs.link(source, target);
        if (target.endsWith('.mp4')) await fs.writeFile(target.replace(/\.mp4$/, '.json'), 'foreign');
      },
      chooseSidecar: () => alternate,
    });
    const id = await q.create([f.plan], short, { exportSettings: f.config });
    assert.deepEqual((await q.run(id)).failures, []);
    assert.ok((await fs.readdir(long)).some((name) => name.endsWith('.mp4')));
    assert.equal(JSON.parse(await fs.readFile(alternate, 'utf8')).index, 0);
  },
);

test(
  'short-name expansion needs nonzero matching physical IDs for every differing ancestor',
  { skip: process.platform !== 'win32' },
  async () => {
    const { directoryIdentity } = require('../src/export-queue-files.cjs');
    const selected = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp';
    const expanded = selected.replace('RUNNER~1', 'Runner Administrator');
    let shortId = 21n,
      actualId = 21n,
      reparse = false;
    const io = {
      realpath: async () => expanded,
      lstat: async (name) => ({
        isDirectory: () => true,
        isSymbolicLink: () => name.endsWith('RUNNER~1') && reparse,
        dev: 2n,
        ino: name.endsWith('RUNNER~1') ? shortId : actualId,
        birthtimeNs: 100n,
      }),
    };
    assert.equal((await directoryIdentity(selected, io)).canonical, expanded.toLowerCase());
    reparse = true;
    await assert.rejects(directoryIdentity(selected, io), /已改变/);
    reparse = false;
    shortId = 22n;
    await assert.rejects(directoryIdentity(selected, io), /已改变/);
    shortId = actualId = 0n;
    await assert.rejects(directoryIdentity(selected, io), /已改变/);
  },
);
