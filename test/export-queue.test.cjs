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
  };
  const calls = [];
  const config = { preset: 'project', encoder: 'libx264', concurrency: 8 };
  const history = await readHistory(data);
  const create = (options) =>
    createExportQueue(data, {
      decodeVideo: async () => true, // This fixture exercises queue I/O with synthetic text.
      remember: (rows) => remember(data, history, rows),
      async render(p, file) {
        assert.ok(file.startsWith(path.join(data, 'export-queue') + path.sep));
        calls.push(file);
        await fs.writeFile(file, 'encoded ' + (p.testIndex ?? 0));
        return { path: file, actualEncoder: 'libx264' };
      },
      ...options,
    });
  return { data, input, output, plan, calls, config, create };
}

test('publishes only the frozen selected video, ignores legacy settings and clears private state', async (t) => {
  const f = await fixture(t),
    q = f.create();
  assert.deepEqual(await q.getSettings(), {
    ...f.config,
    concurrency: Math.max(1, Math.floor(os.availableParallelism() / 2)),
  });
  await fs.writeFile(path.join(f.data, 'export-settings.json'), JSON.stringify({ ...f.config, sidecar: true }));
  assert.deepEqual(await f.create().getSettings(), f.config);
  assert.deepEqual(await q.saveSettings({ ...f.config, sidecar: 'obsolete' }), f.config);
  await assert.rejects(q.saveSettings({ concurrency: 0 }));
  const id = await q.create([f.plan], f.output, { exportSettings: f.config, indices: [99] });
  const result = await q.run(id);
  assert.deepEqual(result.failures, []);
  assert.match(result.results[0].name, /-100\.mp4$/);
  assert.deepEqual(await fs.readdir(f.output), [result.results[0].name]);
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
  assert.equal((await restored.list()).batches[0].id, id);
  assert.deepEqual((await restored.run(id)).failures, []);
  assert.deepEqual((await restored.list()).batches, []);
  assert.equal(f.calls.length, 1);
  const [entry] = await readHistory(f.data);
  assert.ok(entry);
  assert.deepEqual(await fs.readdir(f.output), [entry.name]);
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
  const id = await q.create(plans, f.output, { exportSettings: f.config });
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
  assert.deepEqual(await fs.readdir(f.output), [interrupted.results[0].name]);
  const original = interrupted.results[0].path;
  const resumed = await f.create().run(id);
  assert.equal(await fs.readFile(original, 'utf8'), 'encoded 0');
  assert.equal(resumed.results.length, 5);
  assert.equal(f.calls.length, 4);
  assert.deepEqual((await fs.readdir(f.output)).sort(), resumed.results.map((row) => row.name).sort());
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

test('concurrent naming conflicts preserve foreign files and existing JSON never reserves a media name', async (t) => {
  const f = await fixture(t);
  let raced = false;
  const q = f.create({
    async publish(source, target) {
      if (!raced) {
        raced = true;
        await fs.writeFile(target, 'foreign winner', { flag: 'wx' });
      }
      await fs.link(source, target);
    },
  });
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  const batch = JSON.parse(await fs.readFile(path.join(f.data, 'export-queue', id, 'state.json')));
  const stem = batch.items[0].stem;
  const existing = path.join(f.output, stem + '.mp4');
  const userFile = path.join(f.output, stem + '-3.json');
  await fs.writeFile(existing, 'existing movie');
  await fs.writeFile(userFile, 'user data');
  const res = await q.run(id);
  assert.deepEqual(res.failures, []);
  assert.equal(res.results[0].name, stem + '-3.mp4');
  assert.equal(await fs.readFile(existing, 'utf8'), 'existing movie');
  assert.equal(await fs.readFile(path.join(f.output, stem + '-2.mp4'), 'utf8'), 'foreign winner');
  assert.equal(await fs.readFile(userFile, 'utf8'), 'user data');
  assert.deepEqual((await fs.readdir(f.output)).sort(), ['.mp4', '-2.mp4', '-3.mp4', '-3.json'].map(s => stem + s).sort());
});

test('failed batch removes partial renders and resumes only the failed entry', async (t) => {
  const f = await fixture(t);
  const q = f.create({
    async render(plan, file) {
      await fs.writeFile(file, 'partial');
      if (plan.testIndex === 1) throw Error('synthetic encode failure');
      await fs.writeFile(file, 'finished');
      return { path: file };
    },
  });
  const id = await q.create([f.plan, { ...f.plan, testIndex: 1 }], f.output, { exportSettings: f.config });
  const failed = await q.run(id);
  assert.deepEqual(failed.failures, [{ index: 1, message: 'synthetic encode failure' }]);
  assert.deepEqual(await fs.readdir(f.output), [failed.results[0].name]);
  const resumed = await f.create().run(id);
  assert.deepEqual(resumed.failures, []);
  assert.equal(f.calls.length, 1);
  assert.deepEqual((await fs.readdir(f.output)).sort(), resumed.results.map(r => r.name).sort());
  assert.equal(await fs.readFile(failed.results[0].path, 'utf8'), 'finished');
});

test('listing a fully journaled batch never discards it; cancelling verification preserves it for another resume', async t => {
  const f = await fixture(t);
  const q = f.create({ remember: async () => { throw Error('interrupted history'); } });
  const id = await q.create([f.plan], f.output);
  const res = await q.run(id);
  const stateFile = path.join(f.data, 'export-queue', id, 'state.json');
  const state = JSON.parse(await fs.readFile(stateFile));
  state.items[0].status = 'done';
  state.items[0].recorded = true;
  delete state.items[0].decodedSha256; // v0.10.0 queue, before private-file decode checks
  await fs.writeFile(stateFile, JSON.stringify(state));
  const controller = new AbortController();
  const check = f.create({ decodeVideo: async (_file, signal) => {
    assert.equal(signal, controller.signal);
    controller.abort();
    signal.throwIfAborted();
  } });
  const summary = (await check.list()).batches[0];
  assert.equal(summary.completed, 1);
  assert.equal(controller.signal.aborted, false);
  assert.deepEqual(await check.run(id, { signal: controller.signal }), { results: [], failures: [], cancelled: true });
  assert.deepEqual(JSON.parse(await fs.readFile(stateFile)), state);
  const cancelledHash = new AbortController();
  const originalStat = fs.lstat;
  let checks = 0, decodes = 0;
  const stat = t.mock.method(fs, 'lstat', async (file, ...args) => {
    // The first stat checks the journaled size; the next opens the fingerprint pass.
    if (file === res.results[0].path && ++checks === 2) cancelledHash.abort();
    return originalStat(file, ...args);
  });
  const hashCheck = f.create({ decodeVideo: async () => { decodes++; return true; } });
  assert.equal((await hashCheck.run(id, { signal: cancelledHash.signal })).cancelled, true);
  assert.equal(decodes, 0);
  assert.deepEqual(JSON.parse(await fs.readFile(stateFile)), state);
  stat.mock.restore();
  assert.deepEqual((await f.create().run(id)).results[0].name, res.results[0].name);
  assert.equal(f.calls.length, 1);
});

test('a failed remake stays private and retains the queue for retry', async t => {
  const f = await fixture(t);
  const { canDecodeVideo } = require('../src/export-encoding.cjs');
  const q = f.create({ remember: async () => { throw Error('interrupted history'); } });
  const id = await q.create([f.plan], f.output);
  const first = await q.run(id);
  const resumed = f.create({ decodeVideo: canDecodeVideo });
  assert.match((await resumed.run(id)).failures[0].message, /完整解码/);
  assert.deepEqual(await fs.readdir(f.output), [first.results[0].name]);
  assert.equal((await resumed.list()).batches[0].remaining, 1);
});

test('resume cancellation reports only this run’s verified outputs and never trusts a declined volume', async t => {
  const f = await fixture(t);
  const options = {
    identifyDirectory: async dir => ({ canonical: dir, key: 'weak', needsMarker: true }),
    confirmOutput: async dir => dir,
  };
  const queue = f.create({ ...options, render: async (plan, file) => {
    if (plan.stop) throw Error('interrupted');
    await fs.writeFile(file, 'fixture');
    return { path: file };
  } });
  const audio = { kind: 'audio', asset: f.plan.clips[0].asset, duration: 1 };
  const id = await queue.create([f.plan, audio, f.plan, { ...f.plan, stop: true }], f.output,
    { exportSettings: { ...f.config, concurrency: 1 } });
  const first = await queue.run(id, { initial: true });
  assert.equal(first.results.length, 3);
  const denied = await f.create({ ...options, confirmOutput: async () => null }).run(id);
  assert.deepEqual(denied, { results: [], failures: [], cancelled: true });
  const file = path.join(f.data, 'export-queue', id, 'state.json');
  const state = JSON.parse(await fs.readFile(file));
  state.items[0].decodedSha256 = state.items[0].digest.sha256; // earlier verified bytes in this queue
  delete state.items[2].decodedSha256;
  await fs.writeFile(file, JSON.stringify(state));
  const controller = new AbortController();
  const attempt = f.create({ ...options, decodeVideo: async (_file, signal) => {
    controller.abort();
    signal.throwIfAborted();
  } });
  const cancelled = await attempt.run(id, { signal: controller.signal });
  assert.deepEqual(cancelled.results.map(row => row.path), first.results.slice(0, 2).map(row => row.path));
  assert.deepEqual(cancelled.failures, []);
  assert.equal(cancelled.cancelled, true);
  assert.equal((await f.create(options).run(id)).results.length, 4);
});

test('restart checks size and full decode, keeps valid movies and repairs history without replacing changed files', async t => {
  const f = await fixture(t);
  const { ffmpeg } = require('./fixtures.cjs');
  const { canDecodeVideo } = require('../src/export-encoding.cjs');
  const sample = path.join(f.data, 'fixture.mp4');
  await ffmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=64x64:r=30', '-t', '1', '-c:v', 'libx264',
    '-threads', '1', '-movflags', '+faststart', sample]);
  const whole = await fs.readFile(sample);
  const half = whole.subarray(0, Math.floor(whole.length / 2));
  const entries = [0, 1, 2, 3].map(testIndex => ({ ...f.plan, testIndex }));
  const config = { ...f.config, concurrency: 1 };
  // Reproduce an older journal that recorded even a truncated, fast-start MP4 as done.
  const q = f.create({ render: async (plan, file) => {
    if (plan.testIndex === 3) throw Error('interrupted');
    await fs.writeFile(file, plan.testIndex === 2 ? half : whole);
    return { path: file };
  } });
  const id = await q.create(entries, f.output, { exportSettings: config });
  const first = await q.run(id, { initial: true });
  assert.equal(first.results.length, 3);
  const stateFile = path.join(f.data, 'export-queue', id, 'state.json');
  const state = JSON.parse(await fs.readFile(stateFile));
  for (const item of state.items) delete item.decodedSha256; // old journal
  await fs.writeFile(stateFile, JSON.stringify(state));
  const [good, changed, damaged] = first.results;
  await fs.writeFile(changed.path, 'same name, foreign bytes');
  const rerendered = [];
  let inspected = 0;
  const resumed = f.create({ decodeVideo: (file, signal) => { inspected++; return canDecodeVideo(file, signal); }, render: async (plan, file) => {
    rerendered.push(plan.testIndex);
    await fs.writeFile(file, whole);
    return { path: file };
  } });
  const [batch] = (await resumed.list()).batches;
  assert.deepEqual([batch.completed, batch.remaining], [3, 1]); // last journaled progress
  assert.equal(inspected, 0);
  const final = await resumed.run(id);
  assert.deepEqual(final.failures, []);
  assert.deepEqual(rerendered, [1, 2, 3]);
  assert.equal(inspected, 4); // Two matching old outputs and two repaired private renders.
  assert.deepEqual(final.results.map(row => Boolean(row.retainedOutput)), [false, true, true, false]);
  assert.equal(final.results[0].path, good.path);
  assert.equal(await fs.readFile(changed.path, 'utf8'), 'same name, foreign bytes');
  assert.deepEqual(await fs.readFile(damaged.path), half);
  const history = await readHistory(f.data);
  assert.equal(history.length, 4);
  for (const row of final.results) {
    assert.equal(history.find(entry => entry.entryId === row.entryId).path, row.path);
    assert.deepEqual(await fs.readFile(row.path), whole);
  }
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
      noReplace(f.input, target, () => f.output, {
        link: unsupported,
        copy: async (_, tmp) => {
          await fs.writeFile(tmp, 'partial');
          throw Error('interrupted');
        },
      }),
      /interrupted/,
    );
    assert.deepEqual(await fs.readdir(f.output), []);
    await noReplace(f.input, target, () => f.output, { link: unsupported });
    await assert.rejects(noReplace(f.input, target, () => f.output, { link: unsupported }), { code: 'EEXIST' });
    assert.equal(await fs.readFile(target, 'utf8'), 'synthetic');
  },
);

test('failed transfer workspaces are removed before resuming a staged item', { skip: process.platform !== 'win32' }, async (t) => {
  const f = await fixture(t);
  const noLinks = () => { throw Object.assign(Error('different volumes'), { code: 'EXDEV' }); };
  const q = f.create({
    publish: (src, dst, scratch) => noReplace(src, dst, scratch, {
      link: noLinks,
      copy: async (_, temporary) => {
        await fs.writeFile(temporary, 'incomplete');
        throw Error('transfer interrupted');
      },
    }),
  });
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  const state = JSON.parse(await fs.readFile(path.join(f.data, 'export-queue', id, 'state.json')));
  const item = state.items[0];
  const transfer = path.join(f.output, '.jj-transfer-' + item.proof);
  const mkdir = fs.mkdir;
  const full = t.mock.method(fs, 'mkdir', async (name, options) => {
    if (name === path.join(transfer, item.proof)) throw Object.assign(Error('disk full'), { code: 'ENOSPC' });
    return mkdir(name, options);
  });
  assert.match((await q.run(id)).failures[0].message, /disk full/);
  assert.deepEqual(await fs.readdir(f.output), []);
  full.mock.restore();
  assert.match((await q.run(id)).failures[0].message, /transfer interrupted/);
  assert.deepEqual(await fs.readdir(f.output), []);
  // A process may stop before recording ownership or while the copy is in flight.
  const stateFile = path.join(f.data, 'export-queue', id, 'state.json');
  async function journalTransfer() {
    const batch = JSON.parse(await fs.readFile(stateFile));
    batch.items[0].transferring = item.id;
    await fs.writeFile(stateFile, JSON.stringify(batch));
  }
  await journalTransfer();
  await fs.mkdir(transfer);
  await f.create().list();
  assert.deepEqual(await fs.readdir(f.output), []);
  await journalTransfer();
  await fs.mkdir(path.join(transfer, item.proof), { recursive: true });
  await fs.writeFile(path.join(transfer, 'publish-' + item.id + '.tmp'), 'incomplete');
  const result = await f.create().run(id);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(await fs.readdir(f.output), [result.results[0].name]);
  assert.equal(f.calls.length, 1);
});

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
  assert.deepEqual(await fs.readdir(f.output), []);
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

test('renaming a movie leaves all existing JSON documents in place', async (t) => {
  const f = await fixture(t);
  const q = f.create();
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  const { results } = await q.run(id);
  const original = results[0].path;
  const existing = original.replace(/\.mp4$/, '.json');
  await fs.writeFile(existing, 'previous version');
  const destination = path.join(f.output, '新名字.json');
  await fs.writeFile(destination, 'unrelated');
  await renameOutputs(f.data, await readHistory(f.data), [original], '新名字');
  assert.equal(await fs.readFile(existing, 'utf8'), 'previous version');
  assert.equal(await fs.readFile(destination, 'utf8'), 'unrelated');
  assert.deepEqual((await fs.readdir(f.output)).sort(), [path.basename(existing), '新名字.mp4', '新名字.json'].sort());
});

test('recovers the recorded rename of a published item after history persistence failed', async (t) => {
  const f = await fixture(t);
  const rows = await readHistory(f.data);
  const q = f.create({
    async remember(files) {
      await remember(f.data, rows, files);
      throw Error('interrupted history acknowledgement');
    },
  });
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  const initial = await q.run(id);
  assert.equal(initial.failures.length, 1);
  await renameOutputs(f.data, rows, [initial.results[0].path], '新名称', q.recordRenames);
  await fs.unlink(f.input);
  const restored = await f.create().run(id);
  assert.deepEqual(restored.failures, []);
  assert.equal(restored.results[0].name, '新名称.mp4');
  assert.deepEqual(await fs.readdir(f.output), ['新名称.mp4']);
  assert.equal(f.calls.length, 1);
});

test('audio extraction uses MP3, preserves its original asset, and publishes only the requested audio', async (t) => {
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
  assert.deepEqual((await fs.readdir(f.output)).filter(name => !name.endsWith('.mp4')), []);
  assert.equal((await f.create(options).list()).batches[0].id, weak);
  await assert.rejects(f.create(options).run(weak), /目录已更换/);
  const denied = f.create({ ...options, confirmOutput: async () => null });
  assert.equal((await denied.run(weak)).cancelled, true);
  const other = f.create({
    identifyDirectory: async dir => dir === f.output ? identity : { ...identity, canonical: 'other share' },
    confirmOutput: async () => 'different directory',
  });
  await assert.rejects(other.run(weak), /目录已更换/);
  identity = { ...identity, key: 'weak share reconnected' };
  const grant = f.create({ ...options, confirmOutput: async dir => { assert.equal(dir, f.output); return dir; } });
  assert.deepEqual((await grant.run(weak)).failures, []);
  assert.equal((await fs.readdir(f.output)).every(name => name.endsWith('.mp4')), true);
});

test('a reauthorized weak share must still contain the completed video after a new mount identity', async (t) => {
  const f = await fixture(t);
  let key = 'first mount';
  const options = {
    identifyDirectory: async dir => ({ canonical: dir, key, needsMarker: true }),
    confirmOutput: async dir => dir,
  };
  const q = f.create({ ...options, render: async (plan, file) => {
    if (plan.testIndex) throw Error('interrupted');
    await fs.writeFile(file, 'finished');
    return { path: file };
  } });
  const id = await q.create([f.plan, { ...f.plan, testIndex: 1 }], f.output, { exportSettings: f.config });
  const first = await q.run(id, { initial: true });
  assert.equal(first.results.length, 1);
  const completed = first.results[0].path;
  const original = await fs.readFile(completed);
  key = 'new mount';
  await fs.writeFile(completed, 'unrelated');
  await assert.rejects(f.create(options).run(id), /目录已更换/);
  assert.equal(await fs.readFile(completed, 'utf8'), 'unrelated');
  await fs.writeFile(completed, original);
  const resumed = await f.create(options).run(id);
  assert.deepEqual(resumed.failures, []);
  assert.deepEqual((await fs.readdir(f.output)).sort(), resumed.results.map(row => row.name).sort());
  assert.equal(f.calls.length, 1);
});

test('resumes a v1 staged entry from its owned output directory without creating companion files', async (t) => {
  const f = await fixture(t);
  let identity = { canonical: 'legacy share', key: 'current file-id', needsMarker: true };
  const options = { identifyDirectory: async () => identity };
  const q = f.create({ ...options, publish: async () => { throw Error('interrupted'); } });
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  await q.run(id, { initial: true });
  const queueDir = path.join(f.data, 'export-queue', id);
  const stateFile = path.join(queueDir, 'state.json');
  const batch = JSON.parse(await fs.readFile(stateFile));
  const [item] = batch.items;
  batch.version = 1;
  batch.volumeProof = item.proof;
  await fs.writeFile(path.join(f.output, '.jj-export-volume-' + id), batch.volumeProof);
  identity = { ...identity, key: 'reconnected file-id' };
  batch.config.sidecar = true;
  await fs.writeFile(stateFile, JSON.stringify(batch));
  const snapshot = path.join(queueDir, item.id + '.json');
  const previous = JSON.parse(await fs.readFile(snapshot));
  await fs.writeFile(snapshot, JSON.stringify({ ...previous, sidecar: { index: 0 } }));
  const old = path.join(f.output, '.jj-export-' + id + '-' + item.id);
  await fs.rename(path.join(queueDir, item.id), old);
  await fs.rmdir(path.join(old, item.proof));
  await fs.writeFile(path.join(old, 'owner'), item.proof);
  await fs.writeFile(path.join(old, 'sidecar.json'), 'unfinished');
  await fs.unlink(f.input);
  const resumed = await f.create(options).run(id);
  assert.deepEqual(resumed.failures, []);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(await fs.readdir(f.output), [resumed.results[0].name]);
});

test('a v1 entry awaiting its companion completes from verified media without staging another copy', async t => {
  const f = await fixture(t);
  const q = f.create({ remember: async () => { throw Error('interrupted'); } });
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  const first = await q.run(id);
  const file = path.join(f.data, 'export-queue', id, 'state.json');
  const batch = JSON.parse(await fs.readFile(file));
  const [item] = batch.items;
  const old = path.join(f.output, '.jj-export-' + id + '-' + item.id);
  await fs.mkdir(old);
  await fs.writeFile(path.join(old, 'owner'), item.proof);
  await fs.link(first.results[0].path, path.join(old, 'encoded.mp4'));
  batch.version = 1;
  await fs.writeFile(file, JSON.stringify(batch));
  await fs.unlink(f.input);
  t.mock.method(fs, 'copyFile', () => { throw Error('no working space'); });
  const restored = await f.create().run(id);
  assert.deepEqual(restored.failures, []);
  assert.deepEqual(await fs.readdir(f.output), [first.results[0].name]);
  assert.equal(f.calls.length, 1);
});

test('a v1 entry with missing private and original staging is encoded again', async t => {
  const f = await fixture(t);
  const q = f.create({ publish: async () => { throw Error('interrupted'); } });
  const id = await q.create([f.plan], f.output, { exportSettings: f.config });
  await q.run(id);
  const dir = path.join(f.data, 'export-queue', id);
  const file = path.join(dir, 'state.json');
  const batch = JSON.parse(await fs.readFile(file));
  batch.version = 1;
  await fs.writeFile(file, JSON.stringify(batch));
  await fs.rm(path.join(dir, batch.items[0].id), { recursive: true });
  const resumed = await f.create().run(id);
  assert.deepEqual(resumed.failures, []);
  assert.deepEqual(await fs.readdir(f.output), [resumed.results[0].name]);
  assert.equal(f.calls.length, 2);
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
    const q = f.create();
    const id = await q.create([f.plan], short, { exportSettings: f.config });
    assert.deepEqual((await q.run(id)).failures, []);
    assert.ok((await fs.readdir(long)).some((name) => name.endsWith('.mp4')));
    assert.equal((await fs.readdir(long)).length, 3);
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
