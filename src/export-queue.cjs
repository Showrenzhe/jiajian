'use strict';
const { exportQueue: queueMessages } = require('./ui/messages-zh-cn.js');

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { planAssets, estimatedBytes, checkExportSpace } = require('./export-preflight.cjs');
const { materialPathKey } = require('./material-path.cjs');
const {
  uuid,
  absent,
  settings,
  serial,
  json,
  writeJSON,
  fingerprint,
  equal,
  directoryIdentity,
  canonicalDirectory,
  noReplace,
  fileIdentity,
} = require('./export-queue-files.cjs');

const maxPlanBytes = 64 * 1024 * 1024;
function outputStem(plan, stamp, selection) {
  const label = plan.subproject?.name
    ?.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 60);
  const prefix =
    plan.kind === 'audio'
      ? queueMessages.audioPrefix
      : label
        ? queueMessages.videoPrefix + '-' + label
        : queueMessages.videoPrefix;
  return prefix + '-' + stamp + '-' + String(selection + 1).padStart(2, '0');
}
function sidecarOf(plan, selection, batchRandom, appVersion) {
  // The manifest travels with a video. Rebuild every nested field from numbers
  // and fixed enums; never serialize assets, display names, subtitles or paths.
  const n = (value) => (Number.isSafeInteger(value) && value > 0 ? value : null);
  const choice = plan.manifestChoice ?? {};
  const seed = choice.seed ?? batchRandom?.seed;
  return {
    version: appVersion,
    index: selection,
    seed: typeof seed === 'string' && /^[a-f0-9]{32}$/.test(seed) ? seed : null,
    algorithm: n(choice.algorithm ?? batchRandom?.algorithm),
    candidates: (choice.shots ?? []).map((row) => ({
      shot: n(row.shot),
      candidate: n(row.candidate),
      mirror: row.mirror === true,
      narration: n(row.narration),
    })),
    music: n(choice.music),
    wholeNarration: n(choice.wholeNarration),
    subtitleTracks: (choice.subtitleTracks ?? []).filter((v) => [1, 2, 3].includes(v)),
    subtitleStyle: n(choice.subtitleStyle),
  };
}
function createExportQueue(
  dataDirectory,
  {
    render,
    origin = () => null,
    authorize = async () => {},
    relocate,
    remember = async () => {},
    appVersion,
    publish = noReplace,
    chooseSidecar,
    identifyDirectory = directoryIdentity,
  } = {},
) {
  const root = path.join(dataDirectory, 'export-queue');
  const preference = path.join(dataDirectory, 'export-settings.json');
  const preferences = serial(),
    active = new Set();
  const folder = (id) => {
    if (!uuid.test(id)) throw Error(queueMessages.invalidBatch);
    return path.join(root, id);
  };
  const stateFile = (id) => path.join(folder(id), 'state.json');
  const planFile = (id, item) => path.join(folder(id), item.id + '.json');
  const renameFile = (batchId, entryId) => path.join(folder(batchId), entryId + '.rename.json');
  async function recordRenames(changes) {
    for (const { row, name } of changes) {
      if (!uuid.test(row.batchId) || !uuid.test(row.entryId)) continue;
      // Only unfinished items have a private snapshot. Never create a new batch
      // or persist a path supplied by history.
      const pending = await fs.lstat(planFile(row.batchId, { id: row.entryId })).catch(absent);
      if (pending?.isFile()) await writeJSON(renameFile(row.batchId, row.entryId), [row.name, name]);
    }
  }
  const save = (batch) => writeJSON(stateFile(batch.id), batch);
  const getSettings = async () => settings((await json(preference, 4096).catch(absent)) ?? {});
  const saveSettings = (input) =>
    preferences(async () => {
      const value = settings(input, await getSettings());
      await writeJSON(preference, value);
      return value;
    });
  async function load(id) {
    const batch = await json(stateFile(id));
    if (
      batch.id !== id ||
      batch.version !== 1 ||
      !Array.isArray(batch.items) ||
      batch.items.length > 1000 ||
      batch.items.some(
        (i) =>
          !uuid.test(i.id) ||
          !uuid.test(i.proof) ||
          typeof i.stem !== 'string' ||
          path.basename(i.stem) !== i.stem ||
          (i.renamedName &&
            (path.basename(i.renamedName) !== i.renamedName ||
              path.extname(i.renamedName).toLowerCase() !== '.' + i.extension)) ||
          !['mp3', 'mp4'].includes(i.extension) ||
          !Number.isInteger(i.suffix) ||
          i.suffix < 1 ||
          i.suffix > 10000,
      )
    )
      throw Error(queueMessages.invalidRecord);
    return batch;
  }
  const markerPath = (batch) => path.join(batch.directory, '.jj-export-volume-' + batch.id);
  async function removeBatch(batch) {
    if (batch.volumeProof && (await ownsVolumeMarker(batch))) await fs.unlink(markerPath(batch));
    await fs.rm(folder(batch.id), { recursive: true, force: true });
  }
  async function ownsVolumeMarker(batch) {
    const marker = markerPath(batch);
    const info = await fs.lstat(marker).catch(absent);
    return info?.isFile() && info.size === 36 && (await fs.readFile(marker, 'utf8')) === batch.volumeProof;
  }
  async function create(plans, directory, { exportSettings, indices, batchRandom, signal } = {}) {
    const id = randomUUID(),
      config = settings(exportSettings),
      stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
    if (!plans.length || plans.length > 1000) throw Error(queueMessages.invalidCount);
    const batch = {
      id,
      version: 1,
      createdAt: Date.now(),
      directory: path.resolve(directory),
      identity: await identifyDirectory(directory),
      config,
      items: [],
    };
    await fs.mkdir(root, { recursive: true });
    await fs.mkdir(folder(id), { mode: 0o700 });
    const sources = new Map();
    try {
      // Some SMB servers return zero directory file IDs. Pin the selected
      // directory using an exclusive random receipt for the lifetime of the batch.
      if (batch.identity.needsMarker) {
        batch.volumeProof = randomUUID();
        await fs.writeFile(markerPath(batch), batch.volumeProof, { flag: 'wx', mode: 0o600, flush: true });
      }
      for (const [index, plan] of plans.entries()) {
        signal?.throwIfAborted();
        const selection = indices?.[index] ?? index;
        const item = {
          id: randomUUID(),
          proof: randomUUID(),
          index,
          selection,
          stem: outputStem(plan, stamp, selection),
          extension: plan.kind === 'montage' ? 'mp4' : 'mp3',
          estimatedBytes: estimatedBytes(plan),
          suffix: 1,
          status: 'pending',
        };
        for (const asset of planAssets(plan)) {
          const key = materialPathKey(asset.path);
          if (sources.has(key)) continue;
          const record = { path: asset.path, kind: asset.kind, origin: origin(asset) };
          await authorize(record);
          record.digest = await fingerprint(asset.path, signal);
          sources.set(key, record);
        }
        const sidecar =
          config.sidecar && plan.kind === 'montage' ? sidecarOf(plan, selection, batchRandom, appVersion) : null;
        await writeJSON(
          planFile(id, item),
          { plan, sidecar, selection, seed: batchRandom?.seed, algorithm: batchRandom?.algorithm },
          maxPlanBytes,
        );
        batch.items.push(item);
      }
      await writeJSON(path.join(folder(id), 'sources.json'), [...sources.values()]);
      await save(batch);
      return id;
    } catch (error) {
      await removeBatch(batch);
      throw error;
    }
  }
  const output = (batch, item) =>
    path.join(
      batch.directory,
      item.renamedName ?? item.stem + (item.suffix === 1 ? '' : '-' + item.suffix) + '.' + item.extension,
    );
  const work = (batch, item) => path.join(batch.directory, '.jj-export-' + batch.id + '-' + item.id);
  async function stage(batch, item, createNew) {
    const directory = work(batch, item),
      marker = path.join(directory, 'owner');
    if (createNew) {
      try {
        await fs.mkdir(directory, { mode: 0o700 });
        await fs.writeFile(marker, item.proof, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    await canonicalDirectory(directory);
    if (
      !(await fs.lstat(directory)).isDirectory() ||
      !(await fs.lstat(marker)).isFile() ||
      (await fs.readFile(marker, 'utf8')) !== item.proof
    )
      throw Error(queueMessages.invalidOwner);
    return directory;
  }
  async function cleanup(batch, item) {
    let directory;
    try {
      directory = await stage(batch, item, false);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
  const targetJson = (file) => file.replace(/\.(?:mp3|mp4)$/i, '.json');
  async function matches(file, digest) {
    const info = await fs.lstat(file).catch(absent);
    return Boolean(info?.isFile() && info.size === digest.size && equal(await fingerprint(file), digest));
  }
  const result = (batch, item) => ({
    index: item.index,
    batchId: batch.id,
    entryId: item.id,
    name: path.basename(output(batch, item)),
    path: output(batch, item),
    ...item.renderInfo,
  });
  // Only called inside the single publication writer, including recovery.
  async function settle(batch, item, { interactive = false } = {}) {
    if (item.status === 'done' || item.status === 'pending') return;
    if (interactive) await checkDestination(batch);
    const directory = work(batch, item),
      media = path.join(directory, 'encoded.' + item.extension);
    const intent = await json(planFile(batch.id, item), maxPlanBytes);
    if (item.status === 'staged') {
      while (item.suffix <= 10000) {
        const destination = output(batch, item);
        if (item.reserved && (await matches(destination, item.digest))) break;
        if (!interactive) return;
        const occupied =
          (await fs.lstat(destination).catch(absent)) ||
          (intent.sidecar && (await fs.lstat(targetJson(destination)).catch(absent)));
        if (occupied) {
          item.suffix++;
          item.reserved = false;
          await save(batch);
          continue;
        }
        await stage(batch, item, false);
        if (!(await matches(media, item.digest))) throw Error(queueMessages.invalidStaging);
        item.reserved = true;
        await save(batch);
        try {
          await publish(media, destination, directory);
          break;
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          item.suffix++;
          item.reserved = false;
          await save(batch);
        }
      }
      if (item.suffix > 10000) throw Error(queueMessages.tooManyNames);
      item.status = 'published';
      await save(batch);
    }
    if (!(await matches(output(batch, item), item.digest))) {
      const names = await json(renameFile(batch.id, item.id), 4096).catch(absent);
      for (const name of Array.isArray(names) ? names : []) {
        if (
          typeof name === 'string' &&
          path.basename(name) === name &&
          !/[<>:"/\\|?*\x00-\x1f]/.test(name) &&
          path.extname(name).toLowerCase() === '.' + item.extension &&
          (await matches(path.join(batch.directory, name), item.digest))
        ) {
          item.renamedName = name;
          await save(batch);
          return settle(batch, item, { interactive });
        }
      }
      item.status = 'staged';
      item.recorded = false;
      delete item.renamedName;
      await save(batch);
      return settle(batch, item, { interactive });
    }
    if (!item.recorded) {
      try {
        await remember([result(batch, item)]);
      } catch {
        throw Error(queueMessages.historyWarning);
      }
      item.recorded = true;
      await save(batch);
    }
    if (intent.sidecar) {
      const sidecar = { ...intent.sidecar, encoder: item.renderInfo?.actualEncoder };
      const temporary = path.join(directory, 'sidecar.json');
      const bytes = Buffer.from(JSON.stringify(sidecar));
      const digest = { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
      let destination = item.sidecarName
        ? path.join(batch.directory, item.sidecarName)
        : targetJson(output(batch, item));
      if (item.sidecarName && path.basename(item.sidecarName) !== item.sidecarName)
        throw Error(queueMessages.invalidSidecarName);
      if (!interactive && !(await matches(destination, digest))) return;
      while (!(await matches(destination, digest))) {
        await stage(batch, item, true);
        await writeJSON(temporary, sidecar);
        try {
          await publish(temporary, destination, directory);
          item.sidecarIdentity = await fileIdentity(destination);
          await save(batch);
          break;
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          if (await matches(destination, digest)) break;
          if (!interactive || !chooseSidecar) throw Error(queueMessages.sidecarExists);
          const next = await chooseSidecar(destination);
          if (
            !next ||
            path.extname(next).toLowerCase() !== '.json' ||
            !(await sameDestination(batch, path.dirname(next)))
          )
            throw Error(queueMessages.sidecarDirectory);
          item.sidecarName = path.basename(next);
          destination = path.join(batch.directory, item.sidecarName);
          await save(batch);
        }
      }
      // A byte-identical third-party JSON is never claimed for renaming.
      if (destination === targetJson(output(batch, item))) {
        const identity = await fileIdentity(destination);
        const sourceIdentity = await fileIdentity(temporary).catch(absent);
        if (identity && (item.sidecarIdentity === identity || sourceIdentity === identity)) {
          try {
            await remember([{ ...result(batch, item), pairedSidecar: { ...digest, identity } }]);
          } catch {
            throw Error(queueMessages.historyWarning);
          }
        }
      }
    }
    item.status = 'done';
    await save(batch);
    await cleanup(batch, item);
  }
  async function sameDestination(batch, directory) {
    const current = await identifyDirectory(directory);
    return (
      current.canonical === batch.identity.canonical &&
      (batch.volumeProof ? await ownsVolumeMarker({ ...batch, directory }) : current.key === batch.identity.key)
    );
  }
  async function checkDestination(batch) {
    if (!(await sameDestination(batch, batch.directory))) throw Error(queueMessages.outputReplaced);
  }
  async function reconcile(batch, interactive) {
    await checkDestination(batch);
    const errors = new Map();
    for (const item of batch.items) {
      if (item.status === 'done') {
        await cleanup(batch, item);
        continue;
      }
      if (item.status === 'pending') continue;
      try {
        await settle(batch, item, { interactive });
      } catch (error) {
        errors.set(item.index, error.message);
      }
    }
    return errors;
  }
  async function run(id, { signal, onUpdate = () => {}, initial = false } = {}) {
    if (active.size) throw Error(queueMessages.running);
    active.add(id);
    try {
      const batch = await load(id),
        failures = await reconcile(batch, true);
      const sources = await json(path.join(folder(id), 'sources.json'));
      const byPath = new Map(sources.map((r) => [materialPathKey(r.path), r]));
      const checked = new Map();
      async function resolveSource(asset) {
        const key = materialPathKey(asset.path),
          record = byPath.get(key);
        if (!record) throw Error(queueMessages.missingGrant);
        if (!checked.has(key))
          checked.set(
            key,
            (async () => {
              let current = record.replacement ?? record;
              try {
                await authorize(current);
                if (initial || equal(await fingerprint(current.path, signal), record.digest)) return current.path;
              } catch (error) {
                signal?.throwIfAborted();
              }
              if (!relocate) throw Error(queueMessages.inputMoved);
              const choice = await relocate(record);
              if (!choice) throw Error(queueMessages.inputNotLocated);
              await authorize(choice);
              if (!equal(await fingerprint(choice.path, signal), record.digest))
                throw Error(queueMessages.inputMismatch);
              record.replacement = choice;
              await writeJSON(path.join(folder(id), 'sources.json'), sources);
              return choice.path;
            })(),
          );
        asset.path = await checked.get(key);
      }
      const pending = batch.items.filter((i) => i.status === 'pending');
      const concurrency = Math.min(2, batch.config.concurrency);
      if (pending.length && !signal?.aborted)
        await checkExportSpace(
          batch.directory,
          pending.map((item) => item.estimatedBytes),
          concurrency,
        );
      const sourceGate = serial();
      async function loadPlan(item) {
        const { plan } = await json(planFile(id, item), maxPlanBytes);
        // Serialize relocation dialogs and grants while the other worker can keep encoding.
        await sourceGate(async () => {
          for (const asset of planAssets(plan)) {
            signal?.throwIfAborted();
            await resolveSource(asset);
          }
        });
        return plan;
      }
      const writer = serial();
      let cursor = 0;
      const results = () =>
        batch.items.filter((i) => ['published', 'done'].includes(i.status)).map((i) => result(batch, i));
      const fractions = batch.items.map((i) => (i.recorded ? 1 : 0));
      const failed = () => [...failures].sort((a, b) => a[0] - b[0]).map(([index, message]) => ({ index, message }));
      async function worker() {
        while (!signal?.aborted && cursor < pending.length) {
          const item = pending[cursor++];
          const progress = (fraction) => {
            fractions[item.index] = fraction;
            onUpdate({
              index: item.index,
              count: batch.items.length,
              fraction,
              overallFraction: fractions.reduce((a, b) => a + b, 0) / fractions.length,
              results: results(),
              failures: failed(),
            });
          };
          try {
            progress(0);
            const plan = await loadPlan(item);
            await cleanup(batch, item);
            const directory = await stage(batch, item, true);
            const temporary = path.join(directory, 'encoded.' + item.extension);
            const rendered = await render(plan, temporary, {
              encoder: batch.config.encoder,
              signal,
              onProgress: (seconds) => progress(Math.min(0.99, seconds / plan.duration)),
            });
            const { actualEncoder, fallbackReason, normalizationNotice } = rendered;
            const digest = await fingerprint(temporary, signal);
            signal?.throwIfAborted();
            await writer(async () => {
              item.renderInfo = { actualEncoder, fallbackReason, normalizationNotice };
              item.digest = digest;
              item.status = 'staged';
              await save(batch);
              await settle(batch, item, { interactive: true });
            });
          } catch (error) {
            if (!signal?.aborted) failures.set(item.index, error.message);
            if (item.status === 'pending') await cleanup(batch, item);
          }
          progress(1);
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, worker));
      const response = { results: results(), failures: failed(), cancelled: Boolean(signal?.aborted) };
      if (response.failures.some((f) => f.message === queueMessages.historyWarning))
        response.historyWarning = queueMessages.historyWarning;
      if (batch.items.every((i) => i.status === 'done')) await removeBatch(batch);
      return response;
    } finally {
      active.delete(id);
    }
  }
  function summary(batch) {
    const completed = batch.items.filter((i) => i.status === 'done').length;
    return {
      id: batch.id,
      count: batch.items.length,
      completed,
      remaining: batch.items.length - completed,
      createdAt: batch.createdAt,
    };
  }
  async function list() {
    const entries = await fs.readdir(root, { withFileTypes: true }).catch((error) => absent(error) ?? []);
    const batches = [];
    let unreadable = 0;
    for (const entry of entries.filter((e) => e.isDirectory() && uuid.test(e.name))) {
      const id = entry.name;
      let batch;
      try {
        batch = await load(id);
      } catch (error) {
        if (error.code !== 'ENOENT') unreadable++;
        continue;
      }
      if (!active.size) {
        active.add(id);
        try {
          // Reload after acquiring the guard; a worker may have finished during the initial read.
          batch = await load(id);
          try {
            await reconcile(batch, false);
          } catch {
            batches.push(summary(batch));
            continue;
          }
          if (batch.items.every((i) => i.status === 'done')) {
            await removeBatch(batch);
            continue;
          }
        } catch (error) {
          if (error.code === 'ENOENT') continue;
        } finally {
          active.delete(id);
        }
      }
      batches.push(summary(batch));
    }
    return { batches: batches.sort((a, b) => b.createdAt - a.createdAt), unreadable };
  }
  return { create, run, list, recordRenames, getSettings, saveSettings };
}
module.exports = { createExportQueue, settings, sidecarOf };
